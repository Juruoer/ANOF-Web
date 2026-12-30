import { ApiError } from '../../src/api/errors.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../../src/api/client.ts';
import { TransferApi, PATCH_TIMEOUT } from '../../src/transfer/api.ts';
import { UploadChunks } from '../../src/transfer/chunks.ts';
import { TransferStore } from '../../src/transfer/store.ts';
import { upload, record, head, matchHead, bindUpload, BLOCK, offsetNumber, now } from '../../src/transfer/protocol.ts';
import { retained } from '../../src/transfer/records.ts';
import { FileDigests } from '../../src/transfer/verification.ts';
import { hashFile } from '../../src/transfer/hash.ts';
import { withRecordLock } from '../../src/transfer/locks.ts';
import { profile, INSTANCE, ID, json, me } from './support.mjs';
const U='30000000-0000-4000-8000-000000000001', C='40000000-0000-4000-8000-000000000001';
const SHA='a'.repeat(64), time=now();
const binding={origin:'https://localhost',instance_id:INSTANCE,user_id:ID};
const base={id:U,instance_id:INSTANCE,client_upload_id:C,space_id:ID,parent_id:ID,name:'test.txt',original_parent_id:ID,original_name:'test.txt',target_path:{status:'available',segments:['test.txt']},length:'3',offset:'0',expected_sha256:SHA,actual_sha256:null,state:'OPEN',result_node_id:null,result_deleted_at:null,created_at:time,last_progress_at:time,expires_at:'2099-01-01T00:00:00.000000Z',terminal_at:null,last_error:null,max_patch_bytes:8*BLOCK};
const rec={...binding,record_version:1,client_upload_id:C,upload_id:U,space_id:ID,parent_id:ID,name:'test.txt',size:'3',sha256:SHA,confirmed_offset:'0',state:'OPEN',created_at:time,updated_at:time};
const h=u=>({offset:u.offset,length:u.length,state:u.state,expires_at:u.expires_at});
function fixture(overrides={}) {
 const calls=[], rows=[];let current={...base};const uploads=new Map();
 const api={binding,policy:async()=>({limit:1,rate:0}),capacity:async()=>null,client:{request:async()=>({...profile,instance_id:INSTANCE})},create:async r=>{uploads.set(current.id,current);calls.push('create');current={...base,id:calls.filter(c=>c==='create').length===1?U:crypto.randomUUID(),client_upload_id:r.client_upload_id,length:r.size,name:r.name,original_name:r.name,target_path:{status:'available',segments:[r.name]}};return current;},get:async id=>{calls.push('get');uploads.set(current.id,current);current=uploads.get(id??current.id)??current;return current;},head:async id=>{calls.push('head');return h(id===current.id?current:uploads.get(id)??current);},list:async()=>({items:[current],next_cursor:null}),patch:async(u,body)=>{calls.push(`patch:${u.offset}:${body.size}`);uploads.set(current.id,current);current={...u,offset:String(Number(u.offset)+body.size)};return current.offset;},complete:async u=>{calls.push('complete');uploads.set(current.id,current);current={...u,state:'COMPLETED',actual_sha256:SHA,result_node_id:U,terminal_at:time};return current;},cancel:async()=>{calls.push('cancel');current={...current,state:'CANCELLED',terminal_at:time};},...overrides};
 const records={list:async()=>rows,put:async r=>{rows.push(structuredClone(r));},remove:async()=>{calls.push('remove');}};
 const store=new TransferStore(api,records,async()=>SHA,async(_r,action)=>action());
 return {store,api,records,calls,rows,set:u=>{current=u;}};
}
test('upload decoder binds state, terminal evidence, offsets, hashes and 1 TiB synthetic limit',()=>{
 assert.equal(upload(base).state,'OPEN');assert.equal(offsetNumber('1099511627776'),1099511627776);
 for(const patch of [{length:'1099511627777'},{offset:'4'},{state:'OTHER'},{state:'COMPLETED'},{state:'READY'},{max_patch_bytes:8*BLOCK+1},{result_deleted_at:time},{terminal_at:time},{last_error:'<script>'}])assert.throws(()=>upload({...base,...patch}));
 assert.throws(()=>bindUpload({...base,length:'2'},rec));assert.throws(()=>bindUpload({...base,instance_id:ID},rec));assert.throws(()=>bindUpload({...base,original_name:'changed.txt'},{...rec,upload_id:null}));
});
test('HEAD has no JSON body and is not a mutation; header disagreement stops recovery',async()=>{
 const client=new ApiClient(binding.origin,async(_p,init)=>{assert.equal(init.method,'HEAD');assert.equal(init.headers.has('X-ANOF-Request'),false);return new Response(null,{headers:{'Upload-Offset':'0','Upload-Length':'3','Upload-State':'OPEN','Upload-Expires':base.expires_at}});});
 const api=new TransferApi(client,binding);matchHead(base,await api.head(U,new AbortController().signal));
 assert.throws(()=>matchHead(base,{...h(base),offset:'1'}));assert.throws(()=>head(new Headers()));
 const denied=new TransferApi(new ApiClient(binding.origin,async()=>new Response(null,{status:404})),binding);
 await assert.rejects(denied.head(U,new AbortController().signal),e=>e.status===404&&e.code==='');
});
test('raw PATCH preserves per-upload write admission, binary type, exact confirmation and finite policy',async()=>{
 let finish;const client=new ApiClient(binding.origin,async(_p,init)=>{assert.equal(init.headers.get('Content-Type'),'application/offset+octet-stream');assert.equal(init.headers.has('Content-Length'),false);assert.equal(init.body.size,3);return new Promise(r=>finish=r);});
 const api=new TransferApi(client,binding);const pending=api.patch(base,new Blob(['abc']),new AbortController().signal);
 await assert.rejects(api.patch(base,new Blob(['abc']),new AbortController().signal),e=>e.kind==='busy');
 finish(new Response(null,{status:204,headers:{'Upload-Offset':'3'}}));assert.equal(await pending,'3');assert.equal(PATCH_TIMEOUT,375000);
 const bad=new TransferApi(new ApiClient(binding.origin,async()=>new Response(null,{status:204,headers:{'Upload-Offset':'2'}})),binding);
 await assert.rejects(bad.patch(base,new Blob(['abc']),new AbortController().signal),e=>e.kind==='unknown');
});
test('records reject extra credential fields, corrupt quantities and unsupported versions; retention preserves uncertainty',()=>{
 assert.equal(record(rec).state,'OPEN');for(const patch of [{record_version:2},{token:'secret'},{sha256:'wrong'},{confirmed_offset:'4'},{size:'01'},{origin:'http://localhost'}])assert.throws(()=>record({...rec,...patch}));
 assert.throws(()=>retained(Array(65).fill(rec)));
 const old={...rec,created_at:'2020-01-01T00:00:00.000000Z',updated_at:'2020-01-01T00:00:00.000000Z'};
 assert.equal(retained([{...old,state:'COMPLETED'},{...old,state:'UNCERTAIN'}]).length,1);
});
test('queue accepts more than sixteen files, files are not hashed eagerly, and the first slice starts at one MiB',async()=>{
 const f=fixture();let hashes=0;const store=new TransferStore(f.api,f.records,async()=>{hashes++;return SHA;},async(_r,a)=>a());
 const files=Array.from({length:16},()=>new File(['abc'],'test.txt'));store.enqueue(files,{space_id:ID,id:ID});assert.equal(hashes,0);
 store.enqueue([files[0]],{space_id:ID,id:ID});assert.equal(store.queue.length,17);store.clearQueue();
 store.enqueue([new File([new Uint8Array(BLOCK+7)],'test.txt')],{space_id:ID,id:ID});await store.start();
 assert.deepEqual(f.calls.filter(c=>c.startsWith('patch')),['patch:0:1048576','patch:1048576:7']);assert.equal(hashes,1);
});
test('zero-byte upload is persisted before create and completes without PATCH',async()=>{
 const f=fixture();f.store.enqueue([new File([],'empty.txt')],{space_id:ID,id:ID});await f.store.start();
 assert.deepEqual(f.calls,['create','get','head','complete']);assert.equal(f.rows[0].state,'INITIAL');assert.equal(f.rows[0].upload_id,null);assert.equal(f.store.phase,'上传已确认');
});
test('initial persistence failure prevents create and later failure prevents more writes',async()=>{
 const f=fixture();f.records.put=async()=>{throw Error('disk failed');};f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await f.store.start();assert.deepEqual(f.calls,[]);
 const g=fixture();let saves=0;g.records.put=async()=>{if(++saves>=4)throw Error('disk failed');};g.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await g.store.start();assert.equal(g.calls.includes('complete'),false);assert.equal(g.calls.some(c=>c.startsWith('patch')),false);
});
test('unknown creation reconciles by key without replay or replacement; absent match stops resume',async()=>{
 const f=fixture({create:async()=>{f.calls.push('create');throw Error('lost');}});f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await f.store.start();assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.store.queue.length,0);
 const g=fixture({list:async()=>({items:[],next_cursor:null})});await assert.rejects(g.store.resume({...rec,upload_id:null},new File(['abc'],'test.txt')),/未找到/);assert.equal(g.calls.length,0);
});
test('a conflicting creation key is queried once and retained without a replacement POST',async()=>{
 const f=fixture({
  create:async r=>{f.calls.push(['create',r.client_upload_id]);throw new ApiError('rejected',409,'UPLOAD_KEY_CONFLICT');},
  list:async(_cursor,_signal,key)=>{f.calls.push(['query',key]);return {items:[],next_cursor:null};}
 });
 f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});
 await f.store.start();
 const key=f.rows[0].client_upload_id;
 assert.deepEqual(f.calls,[['create',key],['query',key]]);
 assert.equal(f.rows.at(-1).state,'UNCERTAIN');
 assert.equal(f.store.queue.length,0);
 f.store.destroy();
});
test('resume rejects wrong source before server writes and uses authoritative offset, not saved hint',async()=>{
 const f=fixture();await assert.rejects(f.store.resume(rec,new File(['longer'],'test.txt')),/长度不同/);assert.equal(f.calls.length,0);
 f.set({...base,offset:'2'});await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();assert.deepEqual(f.calls.filter(c=>c.startsWith('patch')),['patch:2:1']);
 const g=fixture();const bad=new TransferStore(g.api,g.records,async()=> 'b'.repeat(64),async(_r,a)=>a());await assert.rejects(bad.resume(rec,new File(['abc'],'test.txt')),/摘要不同/);assert.equal(g.calls.length,0);
});
test('uncertain PATCH and complete query state without replay; busy rejection cannot advance progress',async()=>{
 for(const operation of ['patch','complete']){
  const f=fixture();f.api[operation]=async()=>{f.calls.push(operation);throw Error('lost');};await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();
  assert.equal(f.calls.filter(c=>c===operation).length,1);assert.ok(f.calls.includes('head'));assert.equal(f.store.busy,false);
 }
});
test('READY requires a decision; terminal/deleted results never restart publication',async()=>{
 for(const state of ['READY','FAILED','EXPIRED','COMPLETED']){
  const f=fixture();f.set({...base,offset:'3',state,last_error:state==='READY'?'NAME_CONFLICT':null,actual_sha256:SHA,result_node_id:state==='COMPLETED'?U:null,result_deleted_at:state==='COMPLETED'?time:null});
  await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();assert.equal(f.calls.includes('complete'),false);assert.equal(f.calls.some(c=>c.startsWith('patch')),false);
  if(state==='COMPLETED')assert.match(f.store.phase,/历史结果已删除/);
 }
});
test('local deletion never cancels server; uncertain cancel reconciles once',async()=>{
 const f=fixture();await f.store.forget(rec);assert.deepEqual(f.calls,['remove']);
 const g=fixture({cancel:async()=>{g.calls.push('cancel');throw Error('lost');}});await g.store.cancel(rec);assert.equal(g.calls.filter(c=>c==='cancel').length,1);assert.ok(g.calls.includes('head'));
});
test('pause retires hashing and prevents create, destroy clears queued files without server cancel',async()=>{
 const f=fixture();let entered;const waiting=new Promise(r=>entered=r);
 const store=new TransferStore(f.api,f.records,async(_file,signal)=>{entered();return new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));},async(_r,a)=>a());
 store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});const work=store.start();await waiting;store.pause();await work;assert.equal(store.busy,false);assert.equal(f.calls.length,0);store.destroy();assert.equal(store.queue.length,0);
});
test('Web Locks unavailable rejects writes, occupied lock never waits or invokes action',async()=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');let called=false;
 try{
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{}});await assert.rejects(withRecordLock(rec,async()=>{called=true;}));
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(_key,options,action)=>{assert.equal(options.ifAvailable,true);return action(null);}}}});await assert.rejects(withRecordLock(rec,async()=>{called=true;}));assert.equal(called,false);
 }finally{if(original)Object.defineProperty(globalThis,'navigator',original);}
});
test('Worker acknowledgements bound progress and cancellation terminates worker',async()=>{
 const original=globalThis.Worker;let worker;
 class FakeWorker {sent=[];terminated=false;constructor(){worker=this;}postMessage(m){this.sent.push(m);}terminate(){this.terminated=true;}}
 globalThis.Worker=FakeWorker;
 try{
  const signal=new AbortController();const work=hashFile(new Blob([new Uint8Array(BLOCK+1)]),signal.signal,()=>{});
  assert.equal(worker.sent.length,1);worker.onmessage({data:{type:'progress',offset:BLOCK}});assert.deepEqual(worker.sent[1],{type:'ack'});
  signal.abort();await assert.rejects(work);assert.equal(worker.terminated,true);
 }finally{globalThis.Worker=original;}
});

test('pending verification polling has a finite attempt budget and never repeats complete',async()=>{
 const f=fixture();f.set({...base,offset:'3',state:'VERIFYING'});await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();
 assert.equal(f.calls.filter(c=>c==='get').length,22);assert.equal(f.calls.includes('complete'),false);assert.match(f.store.phase,/仍待服务器处理/);
});
test('missing server record and changed identity stop recovery without new writes',async()=>{
 const f=fixture({get:async()=>{throw new Error('missing');}});await assert.rejects(f.store.resume(rec,new File(['abc'],'test.txt')),/missing/);assert.equal(f.calls.some(c=>c.startsWith('patch')||c==='create'||c==='complete'),false);
 const g=fixture();g.api.client.request=async()=>({...profile,id:U,instance_id:INSTANCE});await assert.rejects(g.store.resume(rec,new File(['abc'],'test.txt')),/身份已改变/);assert.equal(g.calls.length,0);
});
test('confirmed complete survives a later persistence failure without another publication',async()=>{
 const f=fixture();const save=f.records.put;f.records.put=async r=>{if(r.state==='COMPLETED')throw Error('controlled final persistence loss');return save(r);};
 await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();assert.equal(f.calls.filter(c=>c==='complete').length,1);assert.equal(f.store.current.state,'COMPLETED');assert.equal(f.store.current.result_node_id,U);
});

test('202 cannot claim a published result and complete cannot change immutable binding',async()=>{
 for(const [status,body] of [[202,{...base,offset:'3',state:'COMPLETED',actual_sha256:SHA,result_node_id:U,terminal_at:time}],[200,{...base,offset:'3',state:'VERIFYING'}],[202,{...base,offset:'3',state:'VERIFYING',expected_sha256:'b'.repeat(64)}]]){
  const api=new TransferApi(new ApiClient(binding.origin,async()=>json(body,status)),binding);
  await assert.rejects(api.complete({...base,offset:'3'},new AbortController().signal),e=>e.kind==='unknown');
 }
});
test('READY without an error is a publication transition, READY error pauses that task while other files are already admitted',async()=>{
 const f=fixture();f.set({...base,offset:'3',state:'READY',actual_sha256:SHA});let reads=0;
 const get=f.api.get;f.api.get=async()=>{if(++reads===2)f.set({...base,offset:'3',state:'COMPLETED',actual_sha256:SHA,result_node_id:U,terminal_at:time});return get();};
 await f.store.resume(rec,new File(['abc'],'test.txt'));await f.store.start();assert.equal(reads,2);assert.equal(f.store.phase,'上传已确认');assert.equal(f.calls.includes('complete'),false);
 const g=fixture();g.api.complete=async()=>({...base,offset:'3',state:'READY',actual_sha256:SHA,last_error:'NAME_CONFLICT'});
 g.store.enqueue([new File(['abc'],'test.txt'),new File(['abc'],'next.txt')],{space_id:ID,id:ID});await g.store.start();assert.equal(g.calls.filter(c=>c==='create').length,2);assert.equal(g.store.queue.length,2);assert.ok(g.store.queue.every(j=>j.paused));
});
test('control waits for an aborted binary mutation to retire before acquiring shared write slot',async()=>{
 const controller=new AbortController();const calls=[];
 const client=new ApiClient(binding.origin,async(_path,init)=>{
  calls.push(init.method);
  if(init.method==='PATCH')return new Promise((_r,reject)=>init.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
  return new Response(null,{status:204});
 });
 const patch=new TransferApi(client,binding).patch(base,new Blob(['abc']),controller.signal);const rejected=assert.rejects(patch,e=>e.kind==='unknown');
 controller.abort();await client.waitForMutation();await client.request('/api/v1/auth/session',{method:'DELETE',status:204,decode:()=>undefined});await rejected;assert.deepEqual(calls,['PATCH','DELETE']);
});

test('local terminal timestamps tolerate ahead, behind and rollback clocks without renewing retention',async t=>{
 const server=Date.parse(time);
 t.mock.timers.enable({apis:['Date'],now:server});
 for(const offset of [300_000,-300_000]){
  t.mock.timers.setTime(server+offset);
  const f=fixture();let saved;
  f.records.put=async value=>{saved=record(value);};
  f.records.list=async()=>saved?[structuredClone(saved)]:[];
  const complete=f.api.complete;
  f.api.complete=async u=>{t.mock.timers.setTime(server+offset-60_000);return complete(u);};
  f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await f.store.start();
  assert.equal(saved.state,'COMPLETED');assert.equal(f.store.phase,'上传已确认');
  assert.equal(Date.parse(saved.created_at),server+offset);assert.equal(saved.updated_at,saved.created_at);
  const anchor=saved.updated_at;const stale={...saved,state:'OPEN',confirmed_offset:'0'};
  t.mock.timers.setTime(server+offset+86400000);
  await f.store.inspect(stale);assert.equal(saved.updated_at,anchor);
  await f.store.cancel(saved);assert.equal(saved.updated_at,anchor);assert.equal(f.calls.includes('cancel'),false);
  assert.equal(retained([saved],Date.parse(anchor)+7*86400000-1).length,1);
  assert.equal(retained([saved],Date.parse(anchor)+7*86400000).length,0);
  assert.throws(()=>record({...saved,updated_at:'2000-01-01T00:00:00.000000Z'}));
 }
});

test('application transfer ownership is stable for a binding and destroyed on identity change',async()=>{
 const {TransferSession}=await import('../../src/transfer/session.ts');
 const pending=[];
 const owner=new TransferSession(new ApiClient(binding.origin,async()=>{throw Error('unexpected request');}),value=>pending.push(value));
 const first=owner.get({...profile,instance_id:INSTANCE});first.enqueue([new File(['a'],'queued.txt')],{space_id:ID,id:ID});
 assert.equal(owner.get({...profile,instance_id:INSTANCE}),first);owner.pause();assert.equal(first.queue.length,1);assert.equal(owner.pending,true);assert.equal(pending.at(-1),true);
 const second=owner.get({...profile,instance_id:U});assert.notEqual(second,first);assert.equal(first.queue.length,0);
 const third=owner.get({...profile,id:U,instance_id:U});assert.notEqual(third,second);
 owner.clear();assert.equal(owner.pending,false);assert.equal(pending.at(-1),false);assert.notEqual(owner.get({...profile,id:U,instance_id:U}),third);
});


test('progress keeps bounded per-file confirmations after queue removal without retaining Files',async()=>{
 const f=fixture();f.store.enqueue([new File(['abc'],'first.txt'),new File([],'empty.txt')],{space_id:ID,id:ID});
 await f.store.start();assert.equal(f.store.queue.length,0);assert.equal(f.store.progress.length,2);
 assert.deepEqual(f.store.progress.map(p=>[p.name,p.size,p.confirmed,p.state]),[['first.txt','3','3','上传完成'],['empty.txt','0','0','上传完成']]);
 assert.equal(f.store.progress.some(p=>'file' in p),false);
 f.store.enqueue([new File(['x'],'next.txt')],{space_id:ID,id:ID});assert.equal(f.store.progress.length,2);
 f.store.lock=async()=>{throw Error('locked');};await f.store.start();
 assert.equal(f.store.progress.length,2);assert.equal(f.store.pending,false);
 f.store.destroy();assert.equal(f.store.progress.length,0);assert.equal(f.store.queue.length,0);
});

test('same-page continuation reuses the digest of the retained File, reconciles offset and clears File at terminal',async()=>{
 const f=fixture();let saved;f.records.put=async r=>{saved=r;};f.records.list=async()=>saved?[saved]:[];
 let fail=true, hashes=0;f.store.hash=async()=>{hashes++;return SHA;};
 const patch=f.api.patch;f.api.patch=async(...args)=>{if(fail)throw new ApiError('unknown');return patch(...args);};
 f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await f.store.start();
 assert.equal(f.store.retained(saved),true);assert.equal(f.calls.filter(c=>c==='create').length,1);
 fail=false;await f.store.continueRetained(saved);await f.store.start();
 assert.equal(hashes,1);assert.equal(f.store.current.state,'COMPLETED');assert.equal(f.store.retained(saved),false);
 assert.equal(f.calls.filter(c=>c==='create').length,1);
});

test('history deletion uses a bodyless DELETE with no condition and requires 204',async()=>{
 const signal = new AbortController().signal;
 let status=204;
 const api=new TransferApi(new ApiClient(binding.origin,async(path,init)=>{
  assert.equal(path,'/api/v1/uploads/'+U+'/history');
  assert.equal(init.method,'DELETE');
  assert.equal(init.body,undefined);
  assert.equal(init.headers.has('If-Match'),false);
  return status===204?new Response(null,{status}):json({});
 }),binding);
 await api.deleteHistory(U,signal);
 status=200;
 await assert.rejects(api.deleteHistory(U,signal),e=>e.kind==='unknown');
});

test('history deletion reconciles unknown once without treating 404 as success; cancellation racing completion preserves history',async()=>{
 const f=fixture();let deletions=0;f.set({...base,state:'CANCELLED',terminal_at:time});
 f.api.deleteHistory=async()=>{deletions++;f.api.get=async()=>{f.calls.push('missing');throw new ApiError('rejected',404,'NOT_FOUND');};throw new ApiError('unknown');};
 await assert.rejects(f.store.deleteHistory(U),e=>e.kind==='unknown');
 assert.deepEqual(f.calls,['get','missing']);assert.equal(deletions,1);
 const g=fixture();g.api.cancel=async()=>g.set({...base,state:'COMPLETED',offset:'3',actual_sha256:SHA,result_node_id:U,terminal_at:time});
 g.api.deleteHistory=async()=>{deletions++;};await assert.rejects(g.store.deleteHistory(U,true),/取消未确认/);assert.equal(deletions,1);
});

test('upload presentation fields are required and immutable creation target differs from last target',()=>{
 for(const key of ['original_parent_id','original_name','target_path']){const value={...base};delete value[key];assert.throws(()=>upload(value));}
 assert.throws(()=>upload({...base,target_path:{status:'available',segments:[]}}));
 assert.throws(()=>upload({...base,target_path:{status:'unavailable',segments:['secret']}}));
 assert.throws(()=>upload({...base,history_hidden_at:time}));
 assert.doesNotThrow(()=>bindUpload({...base,name:'retargeted.txt'},{...rec,upload_id:null}));
});


test('upload notifications require confirmed publication and do not repeat on inspection',async()=>{
 const f=fixture(),events=[];const unsubscribe=f.store.onOutcome((name,kind)=>events.push({name,kind}));
 f.store.enqueue([new File(['abc'],'notice.txt')],{space_id:ID,id:ID});await f.store.start();
 assert.deepEqual(events,[{name:'notice.txt',kind:'success'}]);
 await f.store.inspect(f.rows.at(-1));assert.equal(events.length,1);
 unsubscribe();await f.store.inspect(f.rows.at(-1));assert.equal(events.length,1);f.store.destroy();
 const uncertain=fixture({patch:async()=>{throw new ApiError('unknown');}}),warnings=[];
 uncertain.store.onOutcome((name,kind)=>warnings.push({name,kind}));
 uncertain.store.enqueue([new File(['abc'],'unknown.txt')],{space_id:ID,id:ID});await uncertain.store.start();
 assert.deepEqual(warnings,[{name:'unknown.txt',kind:'warning'}]);assert.equal(uncertain.calls.includes('complete'),false);uncertain.store.destroy();
});

test('each file is admitted before its payload and a single slot serializes sends',async()=>{
 const f=fixture();let active=0,peak=0;
 const patch=f.api.patch;f.api.patch=async(...args)=>{active++;peak=Math.max(peak,active);assert.ok(f.store.progress.some(p=>p.upload_id===args[0].id));try{return await patch(...args);}finally{active--;}};
 f.store.enqueue(['a','b','c'].map(name=>new File(['abc'],name)),{space_id:ID,id:ID});await f.store.start();
 assert.equal(peak,1);assert.equal(f.store.progress.filter(p=>p.state==='上传完成').length,3);assert.equal(f.store.pending,false);
});

test('pause retains the slot through confirmation and stops before another PATCH or publication', async () => {
 for (const size of [3,5000]) {
  const f=fixture({policy:async()=>({limit:1,rate:1})});
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),patch=f.api.patch;
  const sent=[];
  f.api.patch=async(u,body,signal)=>{
   sent.push(u.name);
   if(u.name==='a'){entered.resolve(signal);await release.promise;}
   return patch(u,body);
  };
  f.store.enqueue([new File([new Uint8Array(size)],'a'),new File(['abc'],'b')],{space_id:ID,id:ID});
  const work=f.store.start();
  const signal=await entered.promise;
  await new Promise(resolve=>setImmediate(resolve));
  const first=f.store.queue.find(j=>j.name==='a');
  f.store.pauseJob(first);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(signal.aborted,false);
  assert.deepEqual(sent,['a']);
  assert.equal(f.store.progress[1].state,'等待上传');
  release.resolve();
  await work;
  assert.deepEqual(sent,['a','b']);
  assert.equal(first.progress.confirmed,String(Math.min(4096,size)));
  assert.equal(first.paused,true);
  assert.equal(first.progress.state,'已暂停');
  assert.equal(f.calls.filter(c=>c==='complete').length,1);
  assert.equal(f.calls.filter(c=>c==='create').length,2);
  f.store.destroy();
 }
});

test('failed priority verification never aborts the active upload',async()=>{
 const f=fixture();let entered,release;const waiting=new Promise(r=>entered=r);const patch=f.api.patch;
 f.api.patch=async(u,body,signal)=>{if(u.name==='a'){entered();await new Promise(r=>release=r);assert.equal(signal.aborted,false);}return patch(u,body,signal);};
 f.store.enqueue(['a','b'].map(name=>new File(['abc'],name)),{space_id:ID,id:ID});const work=f.store.start();await waiting;
 await new Promise(resolve=>setImmediate(resolve));
 const check=Promise.withResolvers();
 f.store.hash=async()=>check.promise;
 const b=f.store.queue.find(j=>j.name==='b');
 const original=b.file;
 b.file=new File(['xyz'],'b');
 const priority=f.store.prioritize(b);
 assert.equal(f.store.panelQueue[0],b);
 assert.equal(f.store.queue[0].name,'a');
 assert.equal(f.store.canPrioritize(b.progress),false);
 check.resolve('b'.repeat(64));
 await assert.rejects(priority,/验证失败/);
 b.file=original;
 assert.equal(f.store.panelQueue[0].name,'a');
 assert.equal(f.store.canPrioritize(b.progress),true);
 release();await work;assert.equal(f.store.queue.length,0);
});

test('history deletion failure keeps confirmed cancelled state and only reattempts deletion on explicit request',async()=>{
 const f=fixture();f.api.patch=async()=>{throw new ApiError('unknown');};let deletions=0;f.api.deleteHistory=async()=>{deletions++;throw new ApiError('unknown');};
 f.store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});await f.store.start();const item=f.store.progress[0];
 await assert.rejects(f.store.cancelItem(item));assert.equal(item.state,'已取消');assert.equal(item.terminal,true);assert.equal(f.store.queue.length,0);assert.equal(f.calls.filter(c=>c==='cancel').length,1);assert.equal(deletions,1);
 f.api.deleteHistory=async()=>{deletions++;};await f.store.deleteHistory(item.upload_id);assert.equal(deletions,2);assert.equal(f.calls.filter(c=>c==='cancel').length,1);
});

test('identity failure does not automatically retry the scheduler',async()=>{
 const f=fixture();let reads=0;f.api.client.request=async()=>{reads++;throw new ApiError('rejected',401);};f.store.enqueue([new File(['abc'],'a')],{space_id:ID,id:ID});await f.store.start();await Promise.resolve();assert.equal(reads,1);assert.equal(f.calls.length,0);f.store.destroy();
});

test('explicit creation rejection releases every File and leaves no phantom panel or recovery lookup',async()=>{
 let creates=0,lookups=0;
 const f=fixture({create:async()=>{creates++;throw new ApiError('rejected',409,'QUOTA_EXCEEDED');},list:async()=>{lookups++;return {items:[],next_cursor:null};}});
 const files=Array.from({length:13},(_,i)=>new File(['x'],`test-${i}.md`));
 f.store.enqueue(files,{space_id:ID,id:ID});
 assert.equal(f.store.progress.length,0);
 await f.store.start();
 assert.equal(creates,13);assert.equal(lookups,0);
 assert.equal(f.calls.filter(x=>x==='remove').length,13);
 assert.equal(f.store.pending,false);assert.deepEqual(f.store.progress,[]);
 f.store.enqueue(files,{space_id:ID,id:ID});
 f.store.destroy();
});

test('two payload slots share a slow account; active capacity defers hashing and refills in order',async()=>{
 const gate=Promise.withResolvers(),started=Promise.withResolvers();
 const hashes=[],active=new Set(),sizes=[];
 let count=0,peak=0,queries=0;
 const f=fixture({policy:async()=>({limit:2,rate:1}),capacity:async()=>{
  queries++;
  return {active:String(count),activeLimit:2,records:'0',recordLimit:0};
 }});
 f.store.hash=async file=>{hashes.push(file.name);return SHA;};
 const {create,complete,patch}=f.api;
 f.api.create=async r=>{count++;return create(r);};
 f.api.complete=async u=>{count--;return complete(u);};
 f.api.patch=async(u,body)=>{
  assert.ok(!active.has(u.id));active.add(u.id);sizes.push(body.size);
  peak=Math.max(peak,active.size);
  if(active.size===2)started.resolve();
  await gate.promise;
  active.delete(u.id);
  return patch(u,body);
 };
 f.store.enqueue(['a','b','c','d'].map(name=>new File([new Uint8Array(32000)],name)),{space_id:ID,id:ID});
 const work=f.store.start();
 await started.promise;
 assert.deepEqual(hashes,['a','b']);
 assert.deepEqual(f.store.progress.slice(2).map(p=>p.state),['待登记','待登记']);
 const third=f.store.progress[2];
 await f.store.cancelItem(f.store.progress[3]);
 gate.resolve();await work;
 assert.equal(peak,2);assert.equal(Math.max(...sizes),2048);
 assert.deepEqual(hashes,['a','b','c']);assert.equal(f.store.progress[2],third);
 assert.equal(queries,3);assert.equal(f.store.progress.filter(p=>p.terminal).length,3);
 assert.equal(f.store.pending,false);
});

test('server admission limits stop the batch and keep only removable local pending entries',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const reason of ['USER_ACTIVE','INSTANCE_ACTIVE','USER_RECORDS','INSTANCE_RECORDS']){
  let attempts=0;
  const f=fixture({create:async()=>{attempts++;throw new ApiError('rejected',429,'UPLOAD_LIMIT_REACHED',reason);}});
  f.store.enqueue(['a','b'].map(name=>new File(['abc'],name)),{space_id:ID,id:ID});
  await f.store.start();
  assert.equal(attempts,1);assert.deepEqual(f.calls,['remove']);
  assert.ok(f.store.progress.every(p=>!p.upload_id&&!p.client_upload_id&&p.state==='待登记'));
  t.mock.timers.tick(reason.endsWith('RECORDS')?59000:2000);
  assert.equal(attempts,1);
  for(const p of [...f.store.progress])await f.store.cancelItem(p);
  t.mock.timers.tick(300000);
  assert.equal(attempts,1);assert.equal(f.store.pending,false);f.store.destroy();
 }
});

test('explicit PATCH saturation checks accepted offset before continuing; unknown outcome never replays',async()=>{
 for(const [status,code] of [[409,'UPLOAD_BUSY'],[429,'UPLOAD_CONCURRENCY_LIMIT_REACHED'],[503,'TEMPORARILY_UNAVAILABLE']]){
  const f=fixture();let calls=0;
  const patch=f.api.patch;
  f.api.patch=async(u,body)=>{
   if(!calls++){f.set({...u,offset:'1'});throw new ApiError(status===503?'unknown':'rejected',status,code);}
   return patch(u,body);
  };
  f.store.enqueue([new File(['abc'],'a')],{space_id:ID,id:ID});
  await f.store.start();
  assert.deepEqual(f.calls.slice(-4),['get','head','patch:1:2','complete']);
 }
});

test('binary admission reserves control capacity and identity teardown waits for all distinct uploads',async()=>{
 const pending=[];
 const client=new ApiClient(binding.origin,async(_path,init)=>{
  if(init.method!=='PATCH')return new Response(null,{status:204});
  const gate=Promise.withResolvers();
  pending.push(gate);
  await gate.promise;
  return new Response(null,{status:204,headers:{'Upload-Offset':'3'}});
 });
 const api=new TransferApi(client,binding);
 const send=()=>api.patch({...base,id:crypto.randomUUID()},new Blob(['abc']),new AbortController().signal);
 const requests=Array.from({length:16},send);
 await assert.rejects(send(),e=>e.kind==='busy');
 await client.request('/api/v1/nodes',{method:'POST',status:204,body:{},decode:()=>undefined});
 let retired=false;
 const barrier=client.waitForMutation().then(()=>{retired=true;});
 for(const gate of pending.slice(1))gate.resolve();
 await Promise.all(requests.slice(1));assert.equal(retired,false);
 pending[0].resolve();await Promise.all(requests);await barrier;assert.equal(retired,true);
});

test('registration rejection exposes only known capacity reasons',async()=>{
 for(const reason of ['USER_ACTIVE','INSTANCE_ACTIVE','USER_RECORDS','INSTANCE_RECORDS','other']){
  const client=new ApiClient(binding.origin,async()=>json({error:{
   code:'UPLOAD_LIMIT_REACHED',message:'limited',request_id:ID,details:{reason}
  }},429));
  await assert.rejects(new TransferApi(client,binding).create(rec,new AbortController().signal),
   e=>e.kind==='rejected'&&e.status===429&&e.reason===(reason==='other'?'':reason));
 }
});

test('a remote active slot is rechecked on backoff; removing the file during deferred hashing aborts preparation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let reads=0;
 const f=fixture({capacity:async()=>({active:++reads===1?'1':'0',activeLimit:1,recordLimit:0,records:'1'})});
 const hashing=Promise.withResolvers();
 f.store.hash=async(_file,signal)=>{
  hashing.resolve(signal);
  return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));
 };
 f.store.enqueue([new File(['abc'],'a')],{space_id:ID,id:ID});
 await f.store.start();assert.equal(reads,1);assert.equal(f.store.progress[0].state,'待登记');
 t.mock.timers.tick(3000);
 const signal=await hashing.promise;
 await f.store.cancelItem(f.store.progress[0]);await f.store.start();
 assert.ok(signal.aborted);assert.equal(f.store.pending,false);
 t.mock.timers.tick(60000);assert.equal(reads,2);assert.deepEqual(f.calls,[]);
});

test('a reconciled publication emits the final parent once; historical inspection and byte progress are silent', async () => {
    const f = fixture();
    let saved = {...rec, state:'UNCERTAIN'};
    f.records.list = async () => [saved];
    f.records.put = async r => { saved = r; };
    const events = [];
    f.store.onPublished(event => events.push(event));
    f.set({...base, offset:'3'});
    await f.store.inspect(saved);
    assert.deepEqual(events, []);
    const completed = {...base, offset:'3', state:'COMPLETED', parent_id:U, actual_sha256:SHA, result_node_id:C, terminal_at:time};
    f.set(completed);
    await f.store.inspect(saved);
    await f.store.inspect(rec);
    await f.store.observeTerminal(completed);
    assert.deepEqual(events, [{...binding, upload_id:U, space_id:ID, parent_id:U}]);
    f.store.destroy();
});

test('priority displaces the tail ahead of older waiters while later admission is hashing', async () => {
 const f=fixture({policy:async()=>({limit:2,rate:1})});
 const hashing=Promise.withResolvers(),finishHash=Promise.withResolvers();
 const gates=new Map(['a','b','c','d'].map(name=>[name,Promise.withResolvers()]));
 const patch=f.api.patch,starts=[],hashed=[];
 f.store.hash=async file=>{
  hashed.push(file.name);
  if(file.name==='e'){hashing.resolve();await finishHash.promise;}
  return SHA;
 };
 f.api.patch=async(u,body)=>{
  starts.push(u.name);
  await gates.get(u.name)?.promise;
  return patch(u,body);
 };
 f.store.enqueue(['a','b','c','d','e'].map(name=>new File([new Uint8Array(3000)],name)),{space_id:ID,id:ID});
 const work=f.store.start();
 await hashing.promise;
 await f.store.prioritize(f.store.queue.find(j=>j.name==='d'));
 assert.deepEqual(f.store.queue.map(j=>j.name),['d','a','b','c','e']);
 assert.equal(f.store.canPrioritize(f.store.queue[0].progress),false);
 assert.equal(f.store.canPrioritize(f.store.queue[3].progress),true);
 gates.get('b').resolve();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(starts,['a','b','d']);
 assert.equal(f.store.queue.find(j=>j.name==='b').progress.state,'等待上传');
 gates.get('d').resolve();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(starts.slice(0,6),['a','b','d','d','b','c']);
 for(const gate of gates.values())gate.resolve();
 finishHash.resolve();
 await work;
 assert.deepEqual(hashed,['a','b','c','d','e']);
 assert.equal(f.store.pending,false);
});

test('restoring a second slot wakes a waiting upload while the first is still sending', async t => {
 let elapsed=0, policyReads=0, attempts=0;
 t.mock.method(performance,'now',()=>elapsed);
 const f=fixture({policy:async()=>{policyReads++;return {limit:2,rate:1};}});
 const first=Promise.withResolvers(), finish=Promise.withResolvers(), patch=f.api.patch;
 f.api.patch=async(u,body)=>{
  if(u.name==='a') await (u.offset==='0'?first:finish).promise;
  if(u.name==='b' && ++attempts<=2)throw new ApiError('rejected',429,'UPLOAD_CONCURRENCY_LIMIT_REACHED');
  return patch(u,body);
 };
 const parked=Promise.withResolvers();
 f.store.subscribe(()=>{
  if(attempts===2 && f.store.progress[1]?.state==='等待上传')parked.resolve();
 });
 f.store.enqueue(['a','b'].map(name=>new File([new Uint8Array(3000)],name)),{space_id:ID,id:ID});
 const work=f.store.start();
 await parked.promise;
 elapsed=16000;
 first.resolve();
 await new Promise(resolve=>setImmediate(resolve));
 const beforeCompletion=attempts;
 finish.resolve();
 await work;
 assert.equal(policyReads,2);
 assert.ok(beforeCompletion>2,'a policy increase must dispatch without finishing or pausing a');
});

test('resume hands off before PATCH completion, releases the record lock and survives page disposal', async () => {
  const f = fixture(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  let locked = false, hashes = 0;
  f.store.lock = async (_, action) => {
    assert.equal(locked, false);
    locked = true;
    try { return await action(); } finally { locked = false; }
  };
  f.store.hash = async () => { hashes++; return SHA; };
  const patch = f.api.patch;
  f.api.patch = async (...args) => { entered.resolve(); await release.promise; return patch(...args); };
  const view = new AbortController();
  const result = await f.store.resume(rec, new File(['abc'], rec.name), {signal:view.signal});
  assert.equal(result.state, 'OPEN');
  view.abort();
  await entered.promise;
  assert.equal(f.store.queue.length, 1);
  await assert.rejects(f.store.resume(rec, new File(['abc'], rec.name)), /已在上传队列/);
  release.resolve();
  await f.store.start();
  assert.equal(hashes, 1);
  assert.equal(f.calls.filter(c => c === 'complete').length, 1);
});

test('resume uses one ten-second deadline after hashing, ignores late responses and reuses only the same File', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = fixture(), file = new File(['abc'], rec.name);
  const hashing = Promise.withResolvers(), checking = Promise.withResolvers(), late = Promise.withResolvers();
  let hashes = 0, heads = 0;
  f.store.hash = async () => { hashes++; await hashing.promise; return SHA; };
  const get = f.api.get, head = f.api.head;
  f.api.get = async () => { checking.resolve(); await new Promise(resolve => setTimeout(resolve, 6000)); return base; };
  f.api.head = async () => { heads++; return late.promise; };
  const pending = f.store.resume(rec, file);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(60000);
  hashing.resolve();
  await checking.promise;
  t.mock.timers.tick(6000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(heads, 1);
  t.mock.timers.tick(4000);
  await assert.rejects(pending, /服务器响应超时/);
  assert.equal(f.rows.length, 0);
  assert.equal(f.store.queue.length, 0);
  f.api.get = get; f.api.head = head;
  await f.store.resume(rec, file);
  await f.store.start();
  const saved = f.rows.length;
  late.resolve(h(base));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.rows.length, saved);
  assert.equal(hashes, 1);
  assert.equal(f.calls.filter(c => c === 'complete').length, 1);
});

test('verification shares a pending digest and invalidates on file change, failed reads and release', async () => {
  const cache = new FileDigests(), file = new File(['abc'],rec.name);
  let calls = 0;
  const signal = new AbortController().signal;
  const read = (f, key = C) => cache.read(key, f, async () => { calls++; return SHA; }, signal, () => {});
  await Promise.all([read(file), read(file)]);
  assert.equal(calls, 1);
  await read(new File(['xyz'], rec.name));
  await read(file, U);
  cache.forget(file);
  await assert.rejects(cache.read(C, file, async () => {throw Error('read failed');}, signal, () => {}));
  await read(file);
  assert.equal(calls, 4);
});

test('leaving the page before admission cannot queue the file or accept a late reply', async () => {
  const late = Promise.withResolvers(), entered = Promise.withResolvers();
  const f = fixture({get: async () => { entered.resolve(); return late.promise; }});
  const page = new AbortController(), file = new File(['abc'],rec.name);
  const work = f.store.resume(rec, file, {signal:page.signal});
  await entered.promise;
  page.abort();
  await assert.rejects(work, {name:'AbortError'});
  late.resolve(base);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.rows, []);
  assert.deepEqual(f.store.queue, []);
});

test('local record removal reports its own error regardless of the shared notification', async () => {
  const f = fixture();
  f.records.remove = async () => { f.store.notice = ''; throw Error('remove failed'); };
  await assert.rejects(f.store.forget(rec), /remove failed/);
  f.records.remove = async () => { f.store.notice = 'other upload'; };
  await f.store.forget(rec);
  assert.equal(f.store.notice, 'other upload');
});

test('ordinary reads and writes share fifteen seconds while PATCH keeps its separate deadline', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const client = new ApiClient(binding.origin, async (_, init) => new Promise((_, reject) =>
    init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true})));
  const api = new TransferApi(client, binding), signal = new AbortController().signal;
  assert.equal(client.timeoutMs, 15000);
  const read = api.get(U, signal), write = api.cancel(U, signal);
  let finished = false;
  const patch = api.patch(base, new Blob(['a']), signal).finally(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(15000);
  await assert.rejects(read, {kind:'transport'});
  await assert.rejects(write, {kind:'unknown'});
  assert.equal(finished, false);
  t.mock.timers.tick(PATCH_TIMEOUT - 15000);
  await assert.rejects(patch, {kind:'unknown'});
});

test('worker inactivity resets on progress but total hashing time is bounded to six hours', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const original = globalThis.Worker;
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage() {}
    terminate() { this.stopped = true; }
  };
  try {
    const signal = new AbortController().signal;
    const idle = hashFile(new Blob(['a']), signal, () => {});
    t.mock.timers.tick(30000);
    await assert.rejects(idle);
    assert.equal(worker.stopped, true);
    const total = hashFile({size: BLOCK * 1000}, signal, () => {});
    for (let n = 1; n < 864; n++) {
      t.mock.timers.tick(25000);
      worker.onmessage({data:{type:'progress', offset: n * BLOCK}});
      assert.equal(worker.stopped, undefined);
    }
    t.mock.timers.tick(25000);
    await assert.rejects(total);
    assert.equal(worker.stopped, true);
  } finally {
    globalThis.Worker = original;
  }
});

test('a new pause invalidates a pending continuation and a subsequent explicit resume reuses its digest', async () => {
  const f = fixture();
  let hashes = 0;
  f.store.hash = async () => { hashes++; return SHA; };
  const patch = f.api.patch, get = f.api.get;
  f.api.patch = async () => { throw new ApiError('unknown'); };
  f.store.enqueue([new File(['abc'],rec.name)], {space_id:ID,id:ID});
  await f.store.start();
  const job = f.store.queue[0], entered = Promise.withResolvers(), late = Promise.withResolvers();
  f.api.get = async id => { entered.resolve(); await late.promise; return get(id); };
  const work = f.store.continueJob(job);
  await entered.promise;
  f.store.pause();
  await assert.rejects(work, {name:'AbortError'});
  late.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(job.paused, true);
  f.api.get = get; f.api.patch = patch;
  await f.store.continueJob(job);
  await f.store.start();
  assert.equal(hashes, 1);
  assert.equal(job.progress.state, '上传完成');
});

test('resume joins an occupied single-slot queue without waiting for the running file or starting a duplicate', async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const f = fixture(), patch = f.api.patch;
  const runningId = '50000000-0000-4000-8000-000000000001';
  const create = f.api.create;
  f.api.create = async r => {
    const u = {...await create(r), id:runningId};
    f.set(u);
    return u;
  };
  const get = f.api.get;
  f.api.get = async id => id === U ? base : get(id);
  const head = f.api.head;
  f.api.head = async id => id === U ? h(base) : head(id);
  f.api.patch = async (u, body, signal) => {
    if (u.id === runningId) { entered.resolve(); await release.promise; }
    return patch(u, body, signal);
  };
  f.store.enqueue([new File(['abc'],'running')],{space_id:ID,id:ID});
  const work = f.store.start();
  await entered.promise;
  await f.store.resume(rec,new File(['abc'],rec.name));
  assert.deepEqual(f.store.queue.map(j => j.name), ['running', rec.name]);
  assert.equal(f.store.queue[1].progress.state, '等待上传');
  release.resolve();
  await work;
  assert.equal(f.calls.filter(c => c === 'create').length, 1);
  assert.equal(f.calls.filter(c => c === 'complete').length, 2);
});

test('adaptive chunks respect both fast thresholds, slow threshold and size bounds independently per file', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const a = new UploadChunks(), b = new UploadChunks();
  function step(chunks, ms, expected) {
    assert.equal(chunks.begin(32 * BLOCK, 8 * BLOCK, Infinity), expected * BLOCK);
    now += ms;
    chunks.confirmed();
  }
  step(a, 1250, 1);
  step(b, 3001, 1);
  step(a, 1251, 1);
  step(a, 1250, 1);
  step(a, 1250, 1);
  step(a, 1200, 2);
  step(a, 1200, 2);
  step(a, 800, 4);
  step(a, 801, 4);
  step(a, 800, 4);
  step(a, 800, 4);
  step(a, 20, 8);
  step(a, 20, 8);
  step(a, 3000, 8);
  step(a, 3001, 8);
  step(a, 3001, 4);
  for (const size of [1/2, 1/4, 1/8, 1/16, 1/16]) step(b, 3001, size);
  step(b, 1250, 1/16);
  step(b, 1250, 1/16);
  step(b, 1000, 1/8);
});

test('clipped blocks, interruptions and background events break the streak and invalidate in-flight samples', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const chunks = new UploadChunks();
  for (const [remaining, server, cap] of [[7, 8*BLOCK, Infinity], [8*BLOCK, 37, Infinity], [8*BLOCK, 8*BLOCK, 256]]) {
    assert.equal(chunks.begin(8*BLOCK, 8*BLOCK, Infinity), BLOCK);
    chunks.confirmed();
    assert.equal(chunks.begin(remaining, server, cap), Math.min(remaining, server, cap));
    chunks.confirmed();
  }
  assert.equal(chunks.begin(8*BLOCK, 8*BLOCK, Infinity), BLOCK);
  chunks.confirmed();
  chunks.begin(8*BLOCK, 8*BLOCK, Infinity);
  chunks.interrupt();
  now += 30000;
  chunks.confirmed();
  for (const expected of [BLOCK, BLOCK, 2*BLOCK]) {
    assert.equal(chunks.begin(8*BLOCK, 8*BLOCK, Infinity), expected);
    chunks.confirmed();
  }
});

// Simulate file slices without allocating the entire payload. Actual bytes are exercised in Playwright.
function sizedFile(size, name = 'adaptive.bin') {
  return {size, name, slice: (from, to) => ({size: to - from})};
}

test('the sampler includes both local writes, skips preparation and resumes exactly at an unaligned offset', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const f = fixture(), put = f.records.put, patch = f.api.patch;
  const size = 6*BLOCK + 29;
  f.set({...base, length:String(size), offset:'11'});
  f.store.hash = async () => { now += 4000; return SHA; };
  const sent = [];
  f.records.put = async r => {
    if ((r.state === 'UNCERTAIN' && sent.length === 2) || (r.state === 'OPEN' && sent.length === 3)) now += 1501;
    return put(r);
  };
  f.api.patch = async (u,body) => {
    sent.push([Number(u.offset),body.size]);
    return patch(u,body);
  };
  await f.store.resume({...rec,size:String(size)}, sizedFile(size));
  await f.store.start();
  assert.deepEqual(sent, [[11,BLOCK],[11+BLOCK,BLOCK],[11+2*BLOCK,2*BLOCK],
    [11+4*BLOCK,BLOCK],[11+5*BLOCK,BLOCK],[11+6*BLOCK,18]]);
  assert.equal(f.calls.filter(c => c === 'complete').length, 1);
});

test('visibility changes discard a slow in-flight sample; hidden pages do not promote', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const doc = new EventTarget();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {value: doc, configurable: true});
  try {
    const f = fixture(), patch = f.api.patch, sizes = [];
    f.api.patch = async (u, body) => {
      sizes.push(body.size / BLOCK);
      if (sizes.length === 2 || sizes.length === 4) {
        doc.hidden = sizes.length === 2;
        doc.dispatchEvent(new Event('visibilitychange'));
        now += 4000;
      }
      return patch(u, body);
    };
    f.store.enqueue([sizedFile(8*BLOCK)], {space_id:ID,id:ID});
    await f.store.start();
    assert.deepEqual(sizes, [1,1,1,1,1,1,2]);
    f.store.destroy();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  }
});

test('rate cap may exceed one MiB or fall below 64 KiB, policy changes break the fast streak', async t => {
  let now = 0, reads = 0;
  t.mock.method(performance, 'now', () => now);
  const f = fixture({policy:async () => ({limit:3, rate: ++reads === 1 ? 0 : 1152})});
  const put = f.records.put, sizes = [], patch = f.api.patch;
  f.store.hash = async () => { now = 14900; return SHA; };
  f.records.put = async r => { if (r.state === 'OPEN' && sizes.length === 1) now = 15001; return put(r); };
  f.api.patch = async (u,body) => { sizes.push(body.size); return patch(u,body); };
  f.store.enqueue([sizedFile(6*BLOCK)],{space_id:ID,id:ID});
  await f.store.start();
  assert.equal(reads, 2);
  assert.deepEqual(sizes,[BLOCK,BLOCK,BLOCK,1.5*BLOCK,1.5*BLOCK]);
  const g = fixture({policy:async () => ({limit:16, rate:1})});
  g.store.enqueue([sizedFile(257)],{space_id:ID,id:ID});
  await g.store.start();
  assert.deepEqual(g.calls.filter(c=>c.startsWith('patch')),['patch:0:256','patch:256:1']);
});

test('explicit continuation starts at one MiB after pausing an expanded in-flight block', async t => {
  t.mock.method(performance, 'now', () => 0);
  const f = fixture(), patch = f.api.patch, sizes = [];
  f.api.patch = async (u,body) => {
    sizes.push(body.size / BLOCK);
    if (sizes.length === 3) f.store.pauseJob(f.store.queue[0]);
    return patch(u,body);
  };
  f.store.enqueue([sizedFile(6*BLOCK)],{space_id:ID,id:ID});
  await f.store.start();
  assert.deepEqual(sizes,[1,1,2]);
  await f.store.continueJob(f.store.queue[0]);
  await f.store.start();
  assert.deepEqual(sizes,[1,1,2,1,1]);
});

test('a rejected PATCH breaks the fast streak, then the retry uses the queried offset', async t => {
  t.mock.method(performance, 'now', () => 0);
  const f = fixture(), patch = f.api.patch, sizes = [];
  f.api.patch = async (u,body) => {
    sizes.push(body.size / BLOCK);
    if (sizes.length === 2) throw new ApiError('rejected',409,'UPLOAD_BUSY');
    return patch(u,body);
  };
  f.store.enqueue([sizedFile(5*BLOCK)],{space_id:ID,id:ID});
  await f.store.start();
  assert.deepEqual(sizes,[1,1,1,1,2]);
  assert.equal(f.calls.filter(c=>c==='head').length,2);
});

test('confirmed deletion wakes registration blocked by user or instance record limits',async()=>{
 for(const reason of ['USER_RECORDS','INSTANCE_RECORDS']){
  let full=true,reads=0;
  const f=fixture();
  f.set({...base,state:'CANCELLED',terminal_at:time});
  const create=f.api.create;
  f.api.capacity=async()=>{reads++;return {active:'0',activeLimit:2,records:full?'1':'0',recordLimit:reason==='USER_RECORDS'?1:0};};
  f.api.create=async r=>{if(full)throw new ApiError('rejected',429,'UPLOAD_LIMIT_REACHED',reason);return create(r);};
  f.api.deleteHistory=async()=>{full=false;};
  f.store.enqueue([new File(['abc'],'new.txt')],{space_id:ID,id:ID});
  await f.store.start();
  assert.equal(f.store.progress[0].state,'待登记');
  await f.store.deleteHistory(U);
  await f.store.start();
  assert.ok(reads>=2);
  assert.equal(f.calls.filter(c=>c==='create').length,1);
  assert.equal(f.calls.filter(c=>c==='complete').length,1);
  f.store.destroy();
 }
});

test('registration conflict keeps only a local file, uses a fresh key and reuses the digest after rename', async () => {
 const f=fixture(), create=f.api.create, keys=[];
 let hashes=0;
 const store=new TransferStore(f.api,f.records,async()=>{hashes++;return SHA;},async(_r,a)=>a());
 const outcomes=[];
 store.onOutcome((name,kind)=>outcomes.push([name,kind]));
 f.api.create=async r=>{
  keys.push(r.client_upload_id);
  assert.equal(f.rows.at(-1).client_upload_id,r.client_upload_id);
  if(r.name==='test.txt')throw new ApiError('rejected',409,'NAME_CONFLICT');
  return create(r);
 };
 store.enqueue([new File(['abc'],'test.txt')],{space_id:ID,id:ID});
 await store.start();
 const job=store.queue[0];
 assert.equal(job.progress.state,'名称冲突');
 assert.deepEqual(outcomes,[['test.txt','conflict']]);
 assert.equal(job.progress.client_upload_id,undefined);
 assert.equal(job.record,undefined);
 assert.deepEqual(f.calls,['remove']);
 await store.start();
 assert.equal(keys.length,1);
 await store.changeTarget(job,{space_id:ID,id:ID},'new.txt');
 await store.start();
 assert.equal(hashes,1);
 assert.equal(new Set(keys).size,2);
 assert.equal(store.queue.length,0);
 assert.equal(job.progress.state,'上传完成');
 store.destroy();
});

test('local conflict cancellation does not send any server write or retry other conflicts', async () => {
 const f=fixture({create:async()=>{throw new ApiError('rejected',409,'NAME_CONFLICT');}});
 f.store.enqueue([new File(['abc'],'a'),new File(['abc'],'b')],{space_id:ID,id:ID});
 await f.store.start();
 assert.equal(f.store.progress.length,2);
 f.store.pause();
 assert.ok(f.store.progress.every(p=>p.state==='名称冲突'));
 for(const item of f.store.progress)await f.store.cancelItem(item);
 assert.deepEqual(f.calls,['remove','remove']);
 assert.equal(f.store.pending,false);
 assert.equal(f.store.progress.length,0);
 f.store.destroy();
});

test('creation key query uses only client_upload_id', async () => {
 const api=new TransferApi(new ApiClient(binding.origin, async path=>{
  assert.equal(path,'/api/v1/uploads?client_upload_id='+C);
  return json({items:[],next_cursor:null});
 }),binding);
 assert.deepEqual((await api.list(undefined,undefined,C)).items,[]);
});

test('a record limit after renaming preserves the verified file until a slot opens',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(), create=f.api.create;
 let hashes=0,attempts=0;
 f.store.hash=async()=>{hashes++;return SHA;};
 f.api.create=async r=>{
  attempts++;
  if(attempts===1)throw new ApiError('rejected',409,'NAME_CONFLICT');
  if(attempts===2)throw new ApiError('rejected',429,'UPLOAD_LIMIT_REACHED','INSTANCE_RECORDS');
  return create(r);
 };
 f.store.enqueue([new File(['abc'],'first.txt')],{space_id:ID,id:ID});
 await f.store.start();
 await f.store.changeTarget(f.store.queue[0],{space_id:ID,id:ID},'second.txt');
 await f.store.start();
 assert.equal(f.store.progress[0].state,'待登记');
 t.mock.timers.tick(60000);
 await f.store.start();
 assert.equal(attempts,3);
 assert.equal(hashes,1);
 assert.equal(f.store.progress[0].state,'上传完成');
 f.store.destroy();
});
