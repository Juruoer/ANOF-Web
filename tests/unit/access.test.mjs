import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sharedEntry, SharedAccess, visit, sharedNode, accessFailure} from '../../src/share/access.ts';
import {ApiError} from '../../src/api/errors.ts';
import {ID, INSTANCE, json, fault} from './support.mjs';

import {ApiClient} from '../../src/api/client.ts';
import {saveShared} from '../../src/share/save.ts';

const root={id:INSTANCE,name:'Root',kind:'directory',size:null};
const data={root, sharer_masked_name:'测***', viewer:'anonymous', expires_at:'2026-11-01T00:00:00.000001Z'};
const token='A'.repeat(43), path='#/shared/'+ID;
const signal=new AbortController().signal;
test('guest fragments are consumed once, including malformed secrets; other pages remain untouched',()=>{
  const replaced=[];
  const parse=value=>sharedEntry(value,clean=>replaced.push(clean));
  assert.equal(parse('#/shares'),null);
  assert.equal(parse(path).takeToken(),'');
  assert.deepEqual(replaced,[]);
  const entry=parse(path+'.'+token);
  assert.equal(entry.takeToken()===token,true);
  assert.equal(entry.takeToken(),'');
  assert.deepEqual(replaced,[path]);
  for(const bad of [path+'.',path+'.'+token+'.bad',path+'.'+token+'?',path+'.'+token.slice(1)+'Z','#/shared/invalid.'+token]){
    assert.equal(parse(bad).key,'');
    assert.equal(replaced.at(-1),'#/shared');
  }
});
test('visitor decoders reject credential leaks, extra account data and mismatched file sizes',()=>{
  assert.equal(visit({...data,access_token:null},true).viewer,'anonymous');
  assert.equal(visit({...data,viewer:'member'}).viewer,'member');
  for(const patch of [{access_token:token},{viewer:'admin'},{expires_at:'invalid'},{id:ID}])
    assert.throws(()=>visit({...data,...patch}));
  assert.throws(()=>visit({...data,access_token:token},true));
  assert.throws(()=>visit(data,true));
  for(const patch of [{name:'../etc'},{kind:'file'},{size:'0'},{kind:'file',size:'1099511627777'},{parent_id:ID}])
    assert.throws(()=>sharedNode({...root,...patch}));
  assert.equal(sharedNode({...root,kind:'file',size:'1099511627776'}).size,'1099511627776');
});
test('grant, visit and password challenge accept only one Unicode code point plus three stars',async()=>{
  const challenge=(details,code='SHARE_PASSWORD_REQUIRED',status=403)=>new SharedAccess(ID,'https://example.test',
    async()=>json({error:{code,details,message:'Password required',request_id:ID}},status)).exchange(token,undefined,signal);
  for(const name of ['测***','😀***','A***','****']){
    const details={sharer_masked_name:name};
    assert.equal(visit({...data,...details}).sharerMaskedName,name);
    assert.equal(visit({...data,...details,access_token:null},true).sharerMaskedName,name);
    await assert.rejects(challenge(details),e=>e.kind==='rejected'&&e.sharerMaskedName===name);
    await assert.rejects(challenge(details,'SHARE_PASSWORD_INVALID'),e=>e.sharerMaskedName===undefined);
    await assert.rejects(challenge(details,'SHARE_PASSWORD_REQUIRED',404),e=>e.sharerMaskedName===undefined);
  }
  const {sharer_masked_name,...base}=data;
  for(const details of [{},...['','AB***','A**','A****','A***\n','\ud800***',null,1].map(sharer_masked_name=>({sharer_masked_name}))]){
    assert.throws(()=>visit({...base,...details}));
    assert.throws(()=>visit({...base,...details,access_token:null},true));
    await assert.rejects(challenge(details),e=>e.kind==='unknown'&&e.sharerMaskedName===undefined);
  }
  await assert.rejects(challenge({sharer_masked_name,token}),e=>e.kind==='unknown');
});
test('guest requests isolate Cookie exchange, paginated reads and native content paths',async()=>{
  const requests=[];
  const cursor='abc.'+token;
  const api=new SharedAccess(ID,'https://example.test',async(path,opts)=>{
    requests.push({path,opts});
    if(opts.method==='POST') return json({...data,access_token:null});
    if(opts.method==='HEAD') return new Response(null);
    if(path.includes('/children')) return json({items:[{...root,id:ID}],next_cursor:cursor});
    return json(data);
  });
  await api.exchange(token,undefined,signal);
  await api.exchange(token,'12345678',signal);
  await api.restore(signal);
  await api.children(INSTANCE,cursor,signal);
  await api.check(INSTANCE,signal);
  const prefix='/api/v1/shared/'+ID;
  assert.deepEqual(requests.map(r=>r.path),[prefix+'/access',prefix+'/access',prefix,
    prefix+'/nodes/'+INSTANCE+'/children?limit=100&cursor='+cursor,api.content(INSTANCE)]);
  for(const {opts} of requests){
    assert.equal(opts.credentials,'same-origin');
    assert.equal(opts.headers.has('X-ANOF-Share'),false);
    assert.equal(opts.headers.has('Authorization'),false);
    assert.equal(opts.headers.has('X-ANOF-Request'),opts.method==='POST');
  }
  assert.equal(JSON.parse(requests[0].opts.body).mode,'cookie');
  assert.equal(Object.hasOwn(JSON.parse(requests[0].opts.body),'password'),false);
  assert.equal(Object.hasOwn(JSON.parse(requests[1].opts.body),'password'),true);
  assert.throws(()=>api.content('../file'));
});
test('invalid account and throttled access are not silently retried as anonymous',async()=>{
  for(const [status,code,message] of [[401,'UNAUTHENTICATED','账户'],[429,'RATE_LIMITED','频繁'],
    [429,'SESSION_LIMIT_REACHED','会话已满'],[404,'NOT_FOUND','分享范围']]){
    let calls=0;
    const api=new SharedAccess(ID,'https://example.test',async()=>{calls++;return fault(status,code);});
    await assert.rejects(api.exchange(token,undefined,signal),e=>e instanceof ApiError&&accessFailure(e).includes(message));
    assert.equal(calls,1);
  }
});

const dest={id:crypto.randomUUID()}, source=[root,{...root,id:ID,name:'Empty'}];
function saveFixture(reply) {
  const requests=[];
  const drive={
    client:new ApiClient('https://example.test',async(path,options)=>{
      requests.push({path,options});
      return reply();
    }),
    children:async parent=>{requests.push('children');return {items:[root]};},
    spaces:async()=>{requests.push('spaces');return [{kind:'private',quota:{revision:'2'}}];}
  };
  return {requests,save:(nodes=source)=>saveShared(drive,ID,dest,nodes,signal)};
}
test('share save uses Cookie POST and reconciles a mixed ordered receipt once',async()=>{
  const {save,requests}=saveFixture(()=>json({items:[
    {id:INSTANCE,outcome:'SUCCEEDED',result_node_id:crypto.randomUUID()},
    {id:ID,outcome:'REJECTED',code:'NAME_CONFLICT'}
  ]}));
  const result=await save();
  assert.deepEqual([...result.saved],[INSTANCE]);
  assert.equal(result.quota.revision,'2');
  assert.match(result.message,/成功 1 项，拒绝 1 项.*\nEmpty：.*同名/u);
  assert.deepEqual(requests.slice(1),['children','spaces']);
  const {path,options}=requests[0];
  assert.equal(path,'/api/v1/shared/'+ID+'/save');
  assert.deepEqual(JSON.parse(options.body),{items:source.map(n=>({node_id:n.id})),parent_id:dest.id});
  assert.equal(options.method,'POST');
  assert.equal(options.credentials,'same-origin');
  assert.equal(options.headers.get('X-ANOF-Request'),'1');
  for(const field of ['If-Match','Authorization','X-ANOF-Share']) assert.equal(options.headers.has(field),false);
});
test('share save never infers success from an existing name after lost, malformed or uncertain replies',async()=>{
  const success={id:INSTANCE,outcome:'SUCCEEDED',result_node_id:crypto.randomUUID()};
  const other={...success,id:ID,result_node_id:crypto.randomUUID()};
  const unknown={id:INSTANCE,outcome:'UNKNOWN',code:'COMMIT_OUTCOME_UNKNOWN'};
  for(const reply of [()=>{throw Error('lost');},...[[other,success],[success],
    [success,{...other,result_node_id:ID}],[success,{...other,result_node_id:success.result_node_id}],
    [unknown,other],[success,{id:ID,outcome:'REJECTED',code:'INVALID_NAME'}],
    [unknown,{id:ID,outcome:'NOT_EXECUTED',code:unknown.code}]].map(items=>()=>json({items}))]){
    const {save,requests}=saveFixture(reply);
    const result=await save();
    assert.equal(result.saved.size,0);
    assert.match(result.message,/结果未知/u);
    assert.deepEqual(requests.slice(1),['children','spaces']);
  }
});
test('share save rejects duplicate or oversized selections locally and distinguishes preflight failures',async()=>{
  for(const items of [[],[root,root],Array.from({length:101},()=>({...root,id:crypto.randomUUID()}))]){
    const {save,requests}=saveFixture(()=>json({}));
    assert.equal((await save(items)).successful,false);
    assert.equal(requests.length,0);
  }
  for(const [status,code,expected] of [[404,'NOT_FOUND',/目标目录/],[409,'DIRECTORY_CYCLE',/子目录/],
    [507,'STORAGE_FULL',/存储空间不足/],[409,'TREE_LIMIT_EXCEEDED',/1,000/]]){
    const {save,requests}=saveFixture(()=>fault(status,code));
    assert.match((await save()).message,expected);
    assert.equal(requests.length,1);
  }
});
