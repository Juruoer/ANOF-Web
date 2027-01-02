import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient} from '../../src/api/client.ts';
import {AdminApi} from '../../src/setting/api.ts';
import {storageStatistics} from '../../src/setting/statistics.ts';
import {profile, INSTANCE, tag, ID, json, fault} from './support.mjs';

const admin={...profile,role:'administrator',instance_id:INSTANCE,etag:tag};
const source={
  sampled_at:'2027-01-01T00:00:00.000000Z',
  live:{files:'3',directories:'1',logical_bytes:'65538'},
  trash:{files:'2',directories:'2',logical_bytes:'65538'},
  unique_objects:'3',unique_bytes:'65538',shared_objects:'1',extra_references:'2',saved_bytes:'65538',
  envelope_bytes:'688',index_bytes:'96',active_uploads:'1',confirmed_upload_bytes:'4',unwritten_bytes:'6',
  reserved_bytes:'299',retained_bytes:'66322',pending_objects:'0',pending_bytes:'0',
  unavailable_bytes:'0',quarantined_bytes:'0'
};

test('statistics validate encrypted composition and keep partial upload progress separate from reservation',()=>{
  const snapshot=storageStatistics(source);
  assert.deepEqual(snapshot.total,{files:'5',directories:'3',logical:'131076'});
  assert.equal(snapshot.retained_bytes,'66322');
  assert.equal(snapshot.reserved_bytes,'299');
  assert.equal(snapshot.unwritten_bytes,'6');
  const cleared=storageStatistics({...source,active_uploads:'0',confirmed_upload_bytes:'0',unwritten_bytes:'0'});
  assert.equal(cleared.reserved_bytes,'299');
});

test('statistics add tree values above Number precision without double counting retained subsets',()=>{
  const big='9007199254740993';
  const snapshot=storageStatistics({...source,live:{files:'3',directories:big,logical_bytes:big},
    unique_bytes:big,retained_bytes:'9007199254741800',pending_bytes:'1',pending_objects:'1',
    unavailable_bytes:'5',quarantined_bytes:'9'});
  assert.deepEqual(snapshot.total,{files:'5',directories:'9007199254740995',logical:'9007199254806531'});
  assert.equal(snapshot.retained_bytes,'9007199254741800');
});

test('statistics reject malformed quantities, inconsistent totals, unknown fields and missing timestamps',()=>{
  for(const patch of [
    {sampled_at:null},{extra:true},{live:{...source.live,files:3}},{trash:{...source.trash,directories:'-1'}},
    {retained_bytes:'9223372036854775808'},{active_uploads:'01'},{active_uploads:'0'},{saved_bytes:'0'},
    {unique_objects:'1'},{extra_references:'1'},{shared_objects:'0'},{shared_objects:'3'},
    {retained_bytes:'66321'},{pending_bytes:'66323'},{unavailable_bytes:'66323'},{quarantined_bytes:'66323'}
  ])assert.throws(()=>storageStatistics({...source,...patch}),{kind:'protocol'});
  for(const key of Object.keys(source)){
    const copy={...source};
    delete copy[key];
    assert.throws(()=>storageStatistics(copy),{kind:'protocol'});
  }
});

test('statistics issue one plain GET per call and retain validated request ID for query errors',async()=>{
  let calls=0;
  const client=new ApiClient('https://localhost',async(path,options)=>{
    calls++;
    assert.equal(path,'/api/v1/admin/storage/statistics');
    assert.equal(options.method,'GET');
    assert.equal(options.body,undefined);
    assert.equal(options.headers.has('If-Match'),false);
    if(calls===1)return json(source);
    if(calls===2)return fault(503,'QUERY_LIMIT_EXCEEDED');
    return json({error:{request_id:'invalid',message:'Busy',code:'QUERY_LIMIT_EXCEEDED',details:{}}},503);
  });
  const api=new AdminApi(client,admin);
  const signal=new AbortController().signal;
  assert.equal((await api.statistics(signal)).unique_objects,'3');
  await assert.rejects(api.statistics(signal),{kind:'rejected',status:503,code:'QUERY_LIMIT_EXCEEDED',requestId:ID});
  await assert.rejects(api.statistics(signal),{kind:'protocol',requestId:undefined});
  assert.equal(calls,3);
});
