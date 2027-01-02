import {test} from 'node:test';
import assert from 'node:assert/strict';
import {effectScope,ref} from 'vue';
import {activityPage,activityQuery,defaultFilters,catalog} from '../../src/setting/activity.ts';
import {useActivity} from '../../src/setting/useActivity.ts';
import {ApiError} from '../../src/api/errors.ts';
import {ID,INSTANCE} from './support.mjs';

const time='2027-01-02T03:04:05.123456Z';
const cursor='opaque.'+'a'.repeat(43);
const audit={actor:'registration',actor_id:null,subject_id:ID};
const login={credential_mode:'cookie',source_ip:'127.0.0.1',client_name:null,platform:'linux'};
const event={event_id:'1-2',occurred_at:time,category:'session',type:'login_succeeded',details:login};
const change=(before,after=before)=>({before,after});
const quota={bytes:'9223372036854775807',nodes:'0'};
const samples={empty:{},invite:{invite_id:INSTANCE},repair:{outcome:'confirmed'},count:{count:1},login,
  quota:change(quota),defaults:change({private:quota,contribution:quota}),budget:change('20'),number:change('0'),
  override:change('0',null),rates:change({upload:null,download:'0'},{upload:'128',download:'42'})};
function result(scope,items,filters={},next_cursor=null){
  return activityPage({items,next_cursor},scope,activityQuery(scope,{...defaultFilters(),...filters})).items;
}

test('activity schemas cover both catalogs and reject unlisted details in each',()=>{
  for(const scope of ['self','audit']){
    const entries=Object.entries(catalog(scope));
    assert.equal(entries.length,scope==='self'?18:25);
    for(const [type,[category,label,kind]] of entries){
      const row={...event,...(scope==='audit'?audit:{}),category,type,details:samples[kind]};
      const [item]=result(scope,[row]);
      assert.equal(item.label,label);
      assert.throws(()=>result(scope,[{...row,details:{...row.details,unexpected:1}}]),{kind:'protocol'});
      assert.throws(()=>result(scope,[{...row,category:'other'}]),{kind:'protocol'});
    }
  }
  const registered={...event,category:'account',type:'user_registered',details:{}};
  assert.throws(()=>result('audit',[{...registered,...audit}]));
  assert.throws(()=>result('self',[{...registered,details:samples.invite}]));
  const [rates,limit]=result('self',[{...event,category:'transfer',type:'rates_changed',details:samples.rates},
    {...event,event_id:'2-1',category:'transfer',type:'upload_limit_changed',details:samples.override}]);
  assert.deepEqual(Object.values(rates.fields),['默认','不限速','128 KiB/s','42 KiB/s']);
  assert.deepEqual(Object.values(limit.fields),['0','默认']);
});

test('activity preserves order at equal timestamps and enforces cursor, identity and redaction boundaries',()=>{
  const hidden={...login,source_ip:null,platform:null};
  const items=result({user:ID},[event,{...event,event_id:'1-1',details:hidden}]);
  assert.deepEqual(items.map(item=>item.id),['1-2','1-1']);
  assert.deepEqual(items[1].fields,{'登录方式':'Cookie'});
  assert.throws(()=>result('self',[{...event,details:{...hidden,client_name:'old'}}]));
  assert.throws(()=>result('self',[event,event]));
  assert.throws(()=>result('self',[event],{},'abc.short'));
  assert.throws(()=>result('self',[{...event,event_id:'1-0'}]));
  assert.throws(()=>result('self',[{...event,type:'constructor'}]));
  assert.throws(()=>result('self',[{...event,category:'quota',type:'private_quota_changed',details:change({...quota,bytes:'9223372036854775808'})}]));
  assert.throws(()=>result('self',[event],{type:'login_failed'}));
  const row={...event,...audit,actor:'user',actor_id:INSTANCE,category:'account',type:'user_disabled',details:{}};
  for(const user of [ID,INSTANCE])assert.equal(result('audit',[row],{user})[0].operator.actor,'用户');
  assert.throws(()=>result('audit',[row],{user:crypto.randomUUID()}));
  assert.throws(()=>result('audit',[{...row,actor:'bad'}]));
});

test('activity converts inclusive local dates to a half-open microsecond UTC range even across DST',()=>{
  const old=process.env.TZ;
  try {
    process.env.TZ='America/New_York';
    const filters={...defaultFilters(),from:'2026-03-08',to:'2026-03-08',type:'login_succeeded'};
    const q=activityQuery('self',filters);
    assert.equal(q.get('from'),'2026-03-08T05:00:00.000000Z');
    assert.equal(q.get('to'),'2026-03-09T04:00:00.000000Z');
    assert.equal(q.get('limit'),'50');
    assert.equal(q.has('category'),false);
    assert.equal(result('self',[{...event,occurred_at:q.get('from')}],filters).length,1);
    assert.throws(()=>result('self',[{...event,occurred_at:q.get('to')}],filters));
    for(const patch of [{category:'account'},{from:'2026-03-09'},{to:'2026-02-29'},{limit:201},{user:ID}])
      assert.throws(()=>activityQuery('self',{...filters,...patch}));
  } finally { if(old===undefined)delete process.env.TZ;else process.env.TZ=old; }
});

test('activity cancels late member reads, resets expired cursors once, and stops on query limit',async()=>{
  const calls=[],scope=effectScope(),target=ref({user:ID});
  const client={request(path,options){
    const pending=Promise.withResolvers();
    calls.push({path,signal:options.signal,...pending});
    return pending.promise.then(options.decode);
  }};
  const state=scope.run(()=>useActivity(client,()=>target.value));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  target.value={user:INSTANCE};
  assert.ok(calls[0].signal.aborted);
  assert.match(calls[1].path,new RegExp('/admin/users/'+INSTANCE+'/security-events'));
  calls[1].resolve({items:[],next_cursor:null});
  calls[0].resolve({items:[event],next_cursor:cursor});
  await tick();
  assert.equal(state.rows.value.length,0);
  assert.equal(state.pagination.value.hasNext,false);
  const pending=state.apply({...defaultFilters(),category:'session',limit:1});
  calls[2].resolve({items:[event],next_cursor:cursor});
  await pending;
  state.pagination.value.nextPage();
  assert.equal(calls[3].path,calls[2].path+'&cursor='+cursor);
  calls[3].reject(new ApiError('rejected',400,'INVALID_ARGUMENT'));
  await tick();
  assert.equal(calls[4].path,calls[2].path);
  calls[4].reject(new ApiError('rejected',503,'QUERY_LIMIT_EXCEEDED'));
  await tick();
  assert.match(state.error.value,/缩小日期范围/);
  assert.equal(calls.length,5);
  void state.refresh();
  scope.stop();
  assert.ok(calls[5].signal.aborted);
});
