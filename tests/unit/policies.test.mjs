import {test} from 'node:test';
import assert from 'node:assert/strict';
import {concurrency, rates, uploadCapacity} from '../../src/setting/policies.ts';
import {saveResources} from '../../src/setting/resources.ts';
import {ApiError} from '../../src/api/errors.ts';
import {ID, INSTANCE} from './support.mjs';

test('concurrency is capped and strong tags bind instance, direction and user', () => {
  const value = {user_id:ID, default:2, override:12, instance_max:5, effective:5};
  const headers = new Headers({etag:`"uc.${INSTANCE}.${ID}.1.2.5"`});
  assert.equal(concurrency(value,headers,INSTANCE,ID,'upload').effective,5);
  assert.throws(()=>concurrency(value,headers,INSTANCE,ID,'download'));
  assert.throws(()=>concurrency(value,headers,ID,ID,'upload'));
  assert.throws(()=>concurrency({...value,effective:12},headers,INSTANCE,ID,'upload'));
});

test('rate policy accepts online inheritance and preserves explicit zero', () => {
  const headers = new Headers({etag:`"ur.${INSTANCE}.${ID}.3.4.0.0"`});
  const value = {user_id:ID, default:{upload_kib_s:64,download_kib_s:512},
    override:{upload_kib_s:0,download_kib_s:null},effective:{upload_kib_s:0,download_kib_s:512}};
  assert.deepEqual(rates(value,headers,INSTANCE,ID).override,value.override);
  assert.throws(()=>rates({...value,effective:value.default},headers,INSTANCE,ID));
  assert.throws(()=>rates(value,headers,INSTANCE));
});

test('upload capacity preserves decimal counts and checks the protocol limits', () => {
  const data = {active_count:'2',record_count:'9007199254740993',max_active_uploads_per_user:128,
    max_active_uploads_total:0,max_upload_records_per_user:0,max_upload_records_total:0,
    upload_idle_timeout_days:7,upload_max_lifetime_days:30,upload_history_retention_days:7};
  assert.equal(uploadCapacity(data).records,data.record_count);
  assert.throws(()=>uploadCapacity({...data,record_count:'1'}));
  assert.throws(()=>uploadCapacity({...data,active_count:2}));
  assert.throws(()=>uploadCapacity({...data,upload_history_retention_days:0}));
});

for (const error of [new ApiError('rejected',412),new ApiError('unknown')]) {
  test('resource edits stop and reconcile the failed item only: '+error.kind, async () => {
    const calls = [];
    const sections = ['first','second','third'].map(title=>({
      title,kind:'concurrency',current:{etag:'a',values:['1']},draft:['2'],
      async load(change) {
        calls.push([title,change?.etag]);
        if (title==='second' && change?.etag==='a') throw error;
        return {etag:'b',values:change?.values ?? ['3']};
      }
    }));
    const {signal}=new AbortController();
    sections[2].draft=['17'];
    await assert.rejects(saveResources(sections,signal));
    assert.equal(calls.length,0);
    sections[2].draft=['2'];
    assert.match(await saveResources(sections,signal),/second/);
    assert.deepEqual(calls,[['first','a'],['second','a'],['second',undefined]]);
    assert.deepEqual(sections[1].draft,['3']);
    assert.deepEqual(sections[2].draft,['2']);
    sections[1].draft=['4'];
    assert.equal(await saveResources(sections,signal),'');
    assert.deepEqual(calls.slice(3),[['second','b'],['third','a']]);
  });
}
