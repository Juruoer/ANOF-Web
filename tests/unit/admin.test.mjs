import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient } from '../../src/api/client.ts';
import { ApiError } from '../../src/api/errors.ts';
import { AdminApi } from '../../src/setting/api.ts';
import { AdminStore } from '../../src/setting/store.ts';
import {quotaDefaults, quotaDefaultsTag, runtime} from '../../src/setting/overview.ts';
import { adminUser, managedQuota, invite, createdInvite, storage, committedUsage, inputQuantity, inputInteger } from '../../src/setting/protocol.ts';
import { ID, INSTANCE, profile, tag, json, fault } from './support.mjs';
const SPACE = '30000000-0000-4000-8000-000000000001';
const OTHER = '30000000-0000-4000-8000-000000000002';
const administrator = { ...profile, role: 'administrator', instance_id: INSTANCE, etag: tag };
const info = { user: profile, private_space_id: SPACE };
const q = { limit: { bytes: '9007199254740993', nodes: '100' }, used: { bytes: '0', nodes: '1' }, reserved: { bytes: '0', nodes: '0' }, revision: '9007199254740993' };
const managed = { space_id: SPACE, user_id: null, quota: q };
const quotaTag = `"quota-space-${SPACE}-${q.revision}"`;
const invitation = { id: OTHER, created_by: ID, created_at: '2026-10-27T00:00:00.000001Z', expires_at: '2026-10-28T00:00:00.000001Z', max_uses: 2, used_count: 0, revoked_at: null };
const secret = `anof_invite_${'A'.repeat(43)}`;
const record = { instance_id: INSTANCE, content_budget_bytes: '9007199254740993', retained_bytes: '9007199254740990', reserved_bytes: '3',
  pending_gc_bytes: '5', pending_gc_objects: '2', deleting_bytes: '2', deleting_objects: '1', quarantined_bytes: '10', quarantined_objects: '1', unavailable_bytes: '20', unavailable_objects: '1',
  used_nodes: '7', reserved_nodes: '3', node_limit: '100000', disk_status: 'UNAVAILABLE', free_bytes: null, safety_margin_bytes: null, sampled_at: null };
const storageTag = `"storage-${INSTANCE}-9"`;
const headers = value => new Headers({ etag: value });
const detail = () => adminUser(info, headers(tag));

test('admin constructor rejects members and disabled identities before networking', () => {
  const client = new ApiClient('https://localhost', () => { throw Error('unexpected fetch'); });
  assert.throws(() => new AdminApi(client, { ...administrator, role: 'member' }), e => e.kind === 'local');
  assert.throws(() => new AdminApi(client, { ...administrator, enabled: false }), e => e.kind === 'local');
});
test('administrator detail remains a user profile plus quota-only private space ID', () => {
  assert.equal(detail().private_space_id, SPACE);
  assert.throws(() => adminUser({ ...info, root_node_id: OTHER }, headers(tag)));
  assert.throws(() => adminUser(info, headers(`"user-${OTHER}-${profile.revision}"`)));
});
test('quota decoders bind scope, both IDs and revision without number coercion', () => {
  assert.equal(managedQuota(managed, headers(quotaTag), { space: SPACE, user: null }).quota.limit.bytes, '9007199254740993');
  const contribution = { ...managed, user_id: ID };
  const contributionTag = `"quota-contribution-${SPACE}-${ID}-${q.revision}"`;
  assert.equal(managedQuota(contribution, headers(contributionTag), { space: SPACE, user: ID }).etag, contributionTag);
  assert.throws(() => managedQuota(contribution, headers(quotaTag), { space: SPACE, user: ID }));
  assert.throws(() => managedQuota(contribution, headers(contributionTag), { space: SPACE, user: OTHER }));
});
test('quantities are canonical decimal strings; invitation integer ranges are explicit', () => {
  assert.equal(inputQuantity('9223372036854775807'), '9223372036854775807');
  for (const value of ['9223372036854775808', '1e3', '01', ' 1', '-1', '', 12]) assert.throws(() => inputQuantity(value));
  assert.equal(inputInteger('10000', 10000), 10000);
  for (const value of ['10001', '0', '1.1', '1e2']) assert.throws(() => inputInteger(value, 10000));
});
test('storage writes reject a previous instance or its conditional tag before sending', () => {
  let writes = 0;
  const api = new AdminApi(new ApiClient('https://localhost', async () => { writes++; }), administrator);
  const value = storage(record, headers(storageTag), INSTANCE);
  assert.throws(() => api.setStorage({...value,instance_id:OTHER}, '100'));
  assert.throws(() => api.setStorage({...value,etag:`"storage-${OTHER}-9"`}, '100'));
  assert.equal(writes,0);
});
test('storage usage adds only retained and reserved, never subsets', () => {
  const value = storage(record, headers(storageTag), INSTANCE);
  assert.equal(committedUsage(value), '9007199254740993');
  assert.equal(value.disk_status, 'UNAVAILABLE'); assert.equal(value.free_bytes, null);
  assert.equal(storage({ ...record, content_budget_bytes: '1' }, headers(storageTag), INSTANCE).content_budget_bytes, '1');
  assert.throws(() => storage(record, headers(storageTag), OTHER));
  assert.throws(() => storage(record, headers(`"storage-${OTHER}-9"`), INSTANCE));
});
test('storage requires all four quarantine/unavailable counters and checks disjoint subsets', () => {
  for (const key of ['quarantined_bytes', 'quarantined_objects', 'unavailable_bytes', 'unavailable_objects']) { const bad = { ...record }; delete bad[key]; assert.throws(() => storage(bad, headers(storageTag), INSTANCE)); }
  for (const change of [{ deleting_bytes: '6' }, { pending_gc_objects: '0' }, { quarantined_bytes: record.retained_bytes }, { unavailable_objects: '0' }, { used_nodes: '99999' }, { node_limit: '100001' }, { free_bytes: '0' }]) assert.throws(() => storage({ ...record, ...change }, headers(storageTag), INSTANCE));
  const disk = { ...record, disk_status: 'AVAILABLE', free_bytes: '0', safety_margin_bytes: '1000', sampled_at: profile.created_at };
  assert.equal(storage(disk, headers(storageTag), INSTANCE).free_bytes, '0');
  assert.throws(() => storage({ ...disk, sampled_at: null }, headers(storageTag), INSTANCE));
});
test('invitation list cannot carry secrets; created secrets and metadata must be valid', () => {
  assert.equal(invite(invitation).used_count, 0);
  assert.throws(() => invite({ ...invitation, token: secret }));
  assert.throws(() => invite({ ...invitation, used_count: 3 }));
  assert.throws(() => invite({ ...invitation, max_uses: '2' }));
  assert.throws(() => invite({ ...invitation, revoked_at: '2026-10-26T00:00:00.000001Z' }));
  assert.equal(createdInvite({ invite: invitation, token: secret }).token, secret);
  assert.throws(() => createdInvite({ invite: invitation, token: 'wrong' }));
  assert.throws(() => createdInvite({ invite: { ...invitation, used_count: 1 }, token: secret }));
});
test('management writes send original strong tags and decimal string limits', async () => {
  const calls = [];
  const api = new AdminApi(new ApiClient('https://localhost', async (path, init) => {
    calls.push([path, init]);
    if (path.includes('/users/')) return json({ ...info, user: { ...profile, enabled: false } }, 200, { etag: tag });
    if (path.includes('/quota')) return json(managed, 200, { etag: quotaTag });
    if (path.endsWith('/storage')) return json(record, 200, { etag: storageTag });
    return new Response(null, { status: 204 });
  }), administrator);
  await api.setEnabled(detail(), false);
  await api.setQuota(managedQuota(managed, headers(quotaTag), { space: SPACE, user: null }), q.limit.bytes, q.limit.nodes);
  await api.setStorage(storage(record, headers(storageTag), INSTANCE), record.content_budget_bytes);
  await api.revoke(OTHER);
  assert.deepEqual(calls.map(([, init]) => init.headers.get('If-Match')), [tag, quotaTag, storageTag, null]);
  assert.equal(JSON.parse(calls[1][1].body).limit.bytes, '9007199254740993');
  assert.deepEqual(JSON.parse(calls[0][1].body), { enabled: false });
  assert.equal(calls[3][0], '/api/v1/admin/invites/' + OTHER + '/revoke');
  assert.equal(calls[3][1].method, 'POST');
  assert.equal(calls[3][1].body, undefined);
});
test('private quota navigation uses admin account metadata, never private node reads', async () => {
  const calls = [];
  const api = new AdminApi(new ApiClient('https://localhost', async path => { calls.push(path); return path.includes('/users/') ? json(info, 200, { etag: tag }) : json(managed, 200, { etag: quotaTag }); }), administrator);
  const store = new AdminStore(api); await store.go({ kind: 'privateQuota', user: ID });
  assert.deepEqual(calls, [`/api/v1/admin/users/${ID}`, `/api/v1/admin/spaces/${SPACE}/quota`]);
  assert.equal(store.quota.space_id, SPACE); store.destroy();
});
function inviteFixture(create = async () => ({ invite: invitation, token: secret })) {
  let reads = 0;
  const api = { invites: async () => { reads++; return { items: [invitation], next_cursor: null }; }, createInvite: create };
  return { store: new AdminStore(api), reads: () => reads };
}
test('new invitation secret is private and cleared by refresh', async () => {
  const { store } = inviteFixture(); await store.go({ kind: 'invites' }); await store.createInvite(2, 86400);
  assert.equal(store.secret, secret); assert.equal(JSON.stringify(store).includes(secret), false);
  await store.refresh(); assert.equal(store.secret, ''); store.destroy();
});
test('secret expires after two minutes even without navigation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store } = inviteFixture(); await store.go({ kind: 'invites' }); await store.createInvite(2, 86400);
  assert.equal(store.secret, secret); t.mock.timers.tick(120001);
  assert.equal(store.secret, ''); store.destroy();
});
test('late secret delivery after hiding or identity destruction is discarded', async () => {
  for (const destroy of [false, true]) {
    let release;
    const { store } = inviteFixture(() => new Promise(done => { release = done; }));
    await store.go({ kind: 'invites' }); const pending = store.createInvite(2, 86400);
    if (destroy) store.destroy(); else store.clearSecret();
    release({ invite: invitation, token: secret }); await pending;
    assert.equal(store.secret, ''); store.destroy();
  }
});
test('unknown invitation creation queries metadata and never recreates or invents a secret', async () => {
  let writes = 0; const { store, reads } = inviteFixture(async () => { writes++; throw new ApiError('unknown'); });
  await store.go({ kind: 'invites' }); await store.createInvite(2, 86400);
  assert.equal(writes, 1); assert.equal(reads(), 2); assert.equal(store.secret, ''); assert.match(store.notice, /操作结果未知/); store.destroy();
});
test('412 refreshes user detail and never automatically resubmits the new version', async () => {
  let reads = 0, writes = 0;
  const api = { user: async () => { reads++; return detail(); }, setEnabled: async () => { writes++; throw new ApiError('rejected', 412, 'PRECONDITION_FAILED'); } };
  const store = new AdminStore(api); await store.go({ kind: 'user', user: ID });
  await store.run(() => api.setEnabled(store.detail, false), 'success');
  assert.equal(reads, 2); assert.equal(writes, 1); assert.match(store.notice, /重新决定/); store.destroy();
});
test('unknown storage update stays unknown after reading back the desired value', async () => {
  let reads = 0, writes = 0; const value = storage(record, headers(storageTag), INSTANCE);
  const api = { publicSpace: async () => SPACE, quota: async () => managed, overview: async () => { reads++; return {storage:value}; } }; const store = new AdminStore(api);
  await store.go({ kind: 'resources' });
  await store.run(async () => { writes++; throw new ApiError('unknown'); }, 'success');
  assert.equal(reads, 2); assert.equal(writes, 1); assert.match(store.notice, /结果未知/); store.destroy();
});
test('admin lists replace pages, retain four return cursors and reject duplicate writes', async () => {
  let reads = 0, release;
  const store = new AdminStore({ users: async () => ({ items: [profile], next_cursor: `cursor${++reads}` }) });
  await store.go({ kind: 'users' }); for (let i = 0; i < 10; i++) await store.nextPage();
  assert.equal(store.previous.length, 4); assert.equal(store.users.length, 1);
  const pending = store.run(() => new Promise(done => { release = done; }), 'success');
  await assert.rejects(store.run(async () => {}, 'bad'), e => e.kind === 'busy');
  release(); await pending; store.destroy();
});
test('a late admin read cannot repopulate state after logout', async () => {
  let release; const store = new AdminStore({ users: () => new Promise(done => { release = done; }) });
  const pending = store.go({ kind: 'users' }); store.destroy(); release({ items: [profile], next_cursor: null }); await pending;
  assert.deepEqual(store.users, []); assert.equal(store.detail, null);
});

test('batch disable reads eligible profiles and reconciles an unknown write without including skipped users', async () => {
    const rows = [profile, {...profile, id: OTHER, enabled: false}, {...administrator, id: SPACE}];
    const reads = [], writes = [];
    const store = new AdminStore({
        users: async () => ({items: rows, next_cursor: null}),
        user: async id => {reads.push(id); return {...info, etag: tag};},
        disableUsers: async targets => {writes.push(targets); throw new ApiError('unknown');}
    });
    await store.go({kind: 'users'});
    await store.disableSelected(rows);
    assert.deepEqual(reads, [ID, ID]);
    assert.deepEqual(writes, [[{...info, etag: tag}]]);
    assert.match(store.notice, /操作结果未知。账户当前已启用/);
    assert.match(store.notice, /用户已禁用/);
    assert.match(store.notice, /禁用用户：结果未知 1 项，跳过 2 项/);
});

test('batch revocation reconciles unknown invites against one page and preserves locally skipped rows', async () => {
    const revoked = {...invitation, id: SPACE, revoked_at: profile.updated_at};
    const active = {...invitation, id: ID};
    const rows = [invitation, active, revoked];
    let reads = 0;
    const writes = [];
    const store = new AdminStore({
        invites: async () => ({items: ++reads === 1 ? rows : [revoked, active], next_cursor: null, as_of: profile.updated_at}),
        revokeInvites: async ids => {writes.push(ids); throw new ApiError('unknown');}
    });
    await store.go({kind: 'invites'});
    await store.revokeSelected(rows);
    assert.deepEqual(writes, [[OTHER, ID]]);
    assert.equal(reads, 3); // Original page, shared reconciliation read, refreshed list.
    assert.match(store.notice, /结果未知。当前页未查到该邀请/);
    assert.match(store.notice, /撤销邀请：结果未知 2 项，跳过 1 项/);
    assert.match(store.notice, /跳过：已撤销/);
});

test('invite reveal accepts used and revoked records but checks the requested ID and token', async () => {
  let reply;
  const api = new AdminApi(new ApiClient('https://localhost', async (path, init) => {
    assert.equal(path, '/api/v1/admin/invites/' + OTHER + '/reveal');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.has('If-Match'), false);
    assert.equal(init.body, '{}');
    return json(reply);
  }), administrator);
  for (const state of [{used_count: 1}, {used_count: 2}, {revoked_at: invitation.expires_at}]) {
    reply = {invite: {...invitation, ...state}, token: secret};
    assert.deepEqual(await api.revealInvite(OTHER), reply);
    assert.throws(() => createdInvite(reply));
  }
  for (const invalid of [{invite: {...invitation, id: SPACE}, token: secret}, {invite: invitation, token: 'invalid'}]) {
    reply = invalid;
    await assert.rejects(api.revealInvite(OTHER), e => e.kind === 'unknown');
  }
});

test('invite deletion sends a bodyless DELETE, requires 204 and reports missing records', async () => {
  let reply = () => new Response(null, {status:204});
  const api = new AdminApi(new ApiClient('https://localhost', async (path, init) => {
    assert.equal(path, '/api/v1/admin/invites/' + OTHER + '/history');
    assert.equal(init.method, 'DELETE');
    assert.equal(init.body, undefined);
    assert.equal(init.headers.has('If-Match'), false);
    return reply();
  }), administrator);
  await api.deleteInvite(OTHER);
  reply = () => fault(404, 'NOT_FOUND');
  await assert.rejects(api.deleteInvite(OTHER), e => e.kind === 'rejected' && e.code === 'NOT_FOUND');
  reply = () => json({id:OTHER});
  await assert.rejects(api.deleteInvite(OTHER), e => e.kind === 'unknown');
});

test('batch invite deletion enforces target order, count and endpoint-specific rejection codes', async () => {
  const ids = [OTHER, SPACE, ID, INSTANCE];
  const results = [
    {id: OTHER, outcome: 'SUCCEEDED'},
    {id: SPACE, outcome: 'REJECTED', code: 'NOT_FOUND'},
    {id: ID, outcome: 'UNKNOWN', code: 'COMMIT_OUTCOME_UNKNOWN'},
    {id: INSTANCE, outcome: 'NOT_EXECUTED', code: 'COMMIT_OUTCOME_UNKNOWN'},
  ];
  let items = results;
  const api = new AdminApi(new ApiClient('https://localhost', async (path, init) => {
    assert.equal(path, '/api/v1/admin/invites/batch/delete');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.has('If-Match'), false);
    assert.deepEqual(JSON.parse(init.body), {items: ids.map(invite_id => ({invite_id}))});
    return json({items});
  }), administrator);
  assert.deepEqual(await api.deleteInvites(ids), results);
  for (const invalid of [[], [ID, ID], Array(101).fill(ID)]) {
    assert.throws(() => api.deleteInvites(invalid), e => e.kind === 'local');
  }
  for (items of [results.slice(1), results.toReversed(), results.with(1, {...results[1], code: 'NAME_CONFLICT'})]) {
    await assert.rejects(api.deleteInvites(ids), e => e.kind === 'unknown');
  }
});

test('revealing updates metadata and a late response cannot reopen or replace a new dialog', async () => {
  const {store} = inviteFixture();
  await store.go({kind: 'invites'});
  let resolve;
  store.api.revealInvite = () => new Promise(done => { resolve = done; });
  const pending = store.revealInvite(OTHER);
  store.clearSecret();
  store.api.revealInvite = async () => ({invite: {...invitation, used_count: 2}, token: secret});
  await store.revealInvite(OTHER);
  const epoch = store.secretEpoch;
  resolve({invite: invitation, token: 'obsolete'});
  await pending;
  assert.equal(store.secret, secret);
  assert.equal(store.secretEpoch, epoch);
  assert.equal(store.invites[0].used_count, 2);
  assert.equal(JSON.stringify(store).includes(secret), false);
  store.destroy();
  assert.equal(store.secret, '');
});

test('a missing invitation refreshes from page one without exposing a token', async () => {
  const {store, reads} = inviteFixture();
  await store.go({kind: 'invites'});
  store.api.revealInvite = async () => { throw new ApiError('rejected', 404, 'NOT_FOUND'); };
  await store.revealInvite(OTHER);
  assert.equal(reads(), 2);
  assert.equal(store.secret, '');
  assert.equal(store.revealing, false);
  store.destroy();
});

test('batch deletion refreshes sorted first page and retries only unknown IDs on explicit request', async () => {
  const rows = [OTHER, SPACE, ID, INSTANCE].map(id => ({...invitation, id}));
  const writes = [], reads = [];
  const store = new AdminStore({
    invites: async (cursor, signal, sort) => {
      reads.push([cursor, sort]);
      return {items: writes.length ? [] : rows, next_cursor: 'next', as_of: profile.updated_at};
    },
    deleteInvites: async ids => {
      writes.push(ids);
      return [
        {id:OTHER, outcome:'SUCCEEDED'}, {id:SPACE, outcome:'REJECTED', code:'NOT_FOUND'},
        {id:ID, outcome:'UNKNOWN', code:'COMMIT_OUTCOME_UNKNOWN'},
        {id:INSTANCE, outcome:'NOT_EXECUTED', code:'COMMIT_OUTCOME_UNKNOWN'}
      ];
    },
    deleteInvite: async id => { writes.push(id); }
  });
  await store.go({kind:'invites'});
  await store.setSort({by:'status', order:'asc'});
  await store.nextPage();
  await store.deleteSelected(rows);
  assert.deepEqual(reads.at(-1), [undefined, {by:'status', order:'asc'}]);
  assert.equal(store.previous.length, 0);
  assert.match(store.notice, /已删除 1 项，拒绝 1 项，结果未知 1 项，未执行 1 项/);
  assert.match(store.notice, /资源不可见或已不存在/);
  assert.deepEqual(writes, [[OTHER,SPACE,ID,INSTANCE]]);
  assert.deepEqual(store.pendingDeletes, [ID]);
  assert.throws(() => store.retryDeletes([SPACE]));
  await store.retryDeletes([ID]);
  assert.deepEqual(writes, [[OTHER,SPACE,ID,INSTANCE],ID]);
  assert.deepEqual(store.pendingDeletes, []);
  store.destroy();
});

test('a batch invitation deletion deadline refreshes the list without replaying the write', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const rows = [OTHER, SPACE].map(id => ({...invitation, id}));
  let writes = 0, reads = 0;
  const client = new ApiClient('https://localhost', async (_, init) => {
    writes++;
    return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once:true});
    });
  });
  const api = new AdminApi(client, administrator);
  api.invites = async () => {
    reads++;
    return {items: rows, next_cursor: null, as_of: profile.updated_at};
  };
  const store = new AdminStore(api);
  await store.go({kind:'invites'});
  const work = store.deleteSelected(rows);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(15000);
  await work;
  t.mock.timers.tick(60000);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
  assert.deepEqual(store.pendingDeletes, [OTHER, SPACE]);
  assert.match(store.notice, /删除结果未知/);
  store.destroy();
});

test('default quotas preserve both groups and reject stale instance tags and invalid quantities before I/O',async()=>{
 const limits={private:{bytes:'9223372036854775807',nodes:'1'},contribution:{bytes:'0',nodes:'9007199254740993'}};
 const etag=`"qd.${INSTANCE}.9223372036854775807"`;
 const calls=[];
 const api=new AdminApi(new ApiClient('https://localhost',async(path,init)=>{
  calls.push({path,method:init.method,condition:init.headers.get('If-Match'),body:init.body});
  return json(limits,200,{etag});
 }),administrator);
 const signal=new AbortController().signal;
 const current=await api.quotaDefaults(signal);
 assert.deepEqual(current,{etag,limits});
 await api.quotaDefaults(signal,current);
 assert.deepEqual(calls.map(c=>c.method),['GET','PUT']);
 assert.ok(calls.every(c=>c.path==='/api/v1/admin/quota-defaults'));
 assert.equal(calls[1].condition,etag);
 assert.deepEqual(JSON.parse(calls[1].body),limits);
 for(const invalid of [etag.replace(INSTANCE,OTHER),'W/'+etag,'*',`"qd.${INSTANCE}.0"`,`"qd.${INSTANCE}.9223372036854775808"`]){
  assert.throws(()=>quotaDefaultsTag(invalid,INSTANCE));
  assert.throws(()=>api.quotaDefaults(signal,{limits,etag:invalid}));
 }
 for(const changes of [{nodes:'0'},{bytes:'01'},{nodes:1},{bytes:'9223372036854775808'},{extra:1}])
  assert.throws(()=>quotaDefaults({...limits,private:{...limits.private,...changes}}));
 assert.equal(calls.length,2);
});

test('runtime rejects invalid counts, extra fields and anonymous downloads outside total downloads',()=>{
 const sample={concurrent_uploads:0,concurrent_downloads:3,anonymous_downloads:2,sampled_at:invitation.created_at};
 assert.equal(runtime(sample).downloads,3);
 for(const patch of [{anonymous_downloads:4},{concurrent_downloads:17},{concurrent_uploads:-1},{sampled_at:null},{total:5}])
  assert.throws(()=>runtime({...sample,...patch}));
});
