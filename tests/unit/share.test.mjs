import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient} from '../../src/api/client.ts';
import {ShareApi} from '../../src/share/api.ts';
import {creation, link, share, shares} from '../../src/share/protocol.ts';
import {selectionReport} from '../../src/api/batch.ts';
import {ID, INSTANCE, json, fault} from './support.mjs';

const row = {id: ID, node_id: INSTANCE, client_share_id: crypto.randomUUID(), name: 'folder', kind: 'directory',
  password_protected: false, link_available: true, state: 'active', created_at:'2026-10-27T00:00:00.000001Z',
  expires_at:'2026-11-01T00:00:00.000001Z', invalidated_at:null, access_count:'9007199254740993',download_count:'0'};
const token = 'A'.repeat(43);
const api = fetch => new ShareApi(new ApiClient('https://example.test',fetch));
const signal = new AbortController().signal;
test('share metadata rejects credentials, malformed counters, restored links and mismatched token encoding',()=>{
  assert.deepEqual(share(row),row);
  for (const patch of [{token},{password:'x'},{state:'invalid'},{state:'restored'},{access_count:1},
    {download_count:'9223372036854775808'},{kind:'root'},{name:'../folder'}])
    assert.throws(()=>share({...row,...patch}));
  for (const state of ['revoked','expired','restored']) assert.equal(share({...row,state,link_available:false}).state,state);
  assert.throws(()=>link({share:row,token:token.slice(1)+'Z'}));
  assert.throws(()=>shares({items:[row,row],next_cursor:null}));
  assert.throws(()=>shares({items:[row],next_cursor:'abc.xyz'}));
  assert.throws(()=>api(()=>assert.fail()).reveal({...row,link_available:false},signal));
});
test('share creation omits defaults and validates account password rules and day bounds',()=>{
  const first = creation(INSTANCE,'','');
  assert.deepEqual(Object.keys(first),['client_share_id','node_id']);
  assert.notEqual(creation(INSTANCE,'','').client_share_id,first.client_share_id);
  for(const days of ['0','-1','3.1','01','3651']) assert.throws(()=>creation(INSTANCE,days,''));
  assert.throws(()=>creation(INSTANCE,'','short'));
  assert.equal(creation(INSTANCE,'3650','x'.repeat(8)).expiration_days,3650);
});
test('share key conflict and lost receipt look up only the original key and never replay or reveal another node',async()=>{
  for(const mode of ['conflict','missing','other','lost']){
    let calls=0, submitted;
    const client=api(async(path,options)=>{
      calls++;
      if(calls===1){
        submitted=JSON.parse(options.body);
        if(mode==='lost') throw Error();
        return fault(409,'SHARE_KEY_CONFLICT');
      }
      const found={...row,client_share_id:submitted.client_share_id,node_id:mode==='other'?ID:INSTANCE};
      if(calls===2){
        assert.equal(path,'/api/v1/shares?client_share_id='+submitted.client_share_id);
        return json({items:mode==='missing'?[]:[found],next_cursor:null});
      }
      assert.equal(path,'/api/v1/shares/'+ID+'/reveal');
      assert.equal(options.body,'{}');
      return json({share:found,token});
    });
    const result=client.create(INSTANCE,'','',signal);
    if(['missing','other'].includes(mode)){
      await assert.rejects(result,{kind:'unknown'});
      assert.equal(calls,2);
    } else {
      assert.equal((await result).share.id,ID);
      assert.equal(calls,3);
    }
  }
});
test('share batch preserves distinct IDs for a repeated node, verifies order and inspects only unknown outcomes',async()=>{
  const rows=Array.from({length:4},()=>({...row,id:crypto.randomUUID(),client_share_id:crypto.randomUUID()}));
  const outcomes=[{outcome:'SUCCEEDED'},{outcome:'REJECTED',code:'NOT_FOUND'},
    {outcome:'UNKNOWN',code:'COMMIT_OUTCOME_UNKNOWN'},{outcome:'NOT_EXECUTED',code:'COMMIT_OUTCOME_UNKNOWN'}];
  const receipts=rows.map(({id},i)=>({id,...outcomes[i]}));
  let calls=0;
  const client=api(async(path,options)=>{
    calls++;
    assert.equal(path,'/api/v1/shares/batch/delete');
    assert.deepEqual(JSON.parse(options.body),{items:rows.map(r=>({share_id:r.id}))});
    return json({items:receipts});
  });
  const inspected=[];
  const message=await selectionReport('删除分享记录',rows,r=>r.name,new Map(),items=>client.batch(items,'delete'),
    async r=>{inspected.push(r.id);return 'checked';},signal);
  assert.deepEqual(inspected,[rows[2].id]);
  assert.match(message,/删除分享记录：成功 1 项，拒绝 1 项，结果未知 1 项，未执行 1 项。/);
  for(const {id} of rows) assert.ok(!message.includes(id));
  assert.equal(calls,1);
  receipts.reverse();
  await assert.rejects(client.batch(rows,'delete'),{kind:'unknown'});
});

test('deleting a full page of repeated share names produces a single concise notice',async()=>{
  const rows=Array.from({length:100},()=>({...row,id:crypto.randomUUID()}));
  const message=await selectionReport('删除分享记录',rows,r=>r.name,new Map(),
    async items=>items.map(({id})=>({id,outcome:'SUCCEEDED'})),assert.fail,signal);
  assert.equal(message,'删除分享记录：成功 100 项。');
});
