import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sharedEntry, SharedAccess, visit, sharedNode, accessFailure} from '../../src/share/access.ts';
import {ApiError} from '../../src/api/errors.ts';
import {ID, INSTANCE, json, fault} from './support.mjs';

const root={id:INSTANCE,name:'Root',kind:'directory',size:null};
const data={root, viewer:'anonymous', expires_at:'2026-11-01T00:00:00.000001Z'};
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
