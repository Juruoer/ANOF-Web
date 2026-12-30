import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient } from '../../src/api/client.ts';
import { DriveApi } from '../../src/drive/api.ts';
import { DriveStore } from '../../src/drive/store.ts';
import { publicationRefresh } from '../../src/drive/publication.ts';
import { node, spaces, trash, createdDirectory, boundedPage, canEdit, validateName, validateSearch } from '../../src/drive/protocol.ts';
import { ID, INSTANCE, profile, json, fault } from './support.mjs';
const uuid = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const quota = { limit: { bytes: '9007199254740993', nodes: '100' }, used: { bytes: '9007199254740994', nodes: '2' }, reserved: { bytes: '0', nodes: '0' }, revision: '1' };
const privateSpace = { id: uuid(1), kind: 'private', owner_id: ID, root_node_id: uuid(2), quota, my_contribution_quota: null };
const publicSpace = { id: uuid(3), kind: 'public', owner_id: null, root_node_id: uuid(4), quota, my_contribution_quota: quota };
const spaceList = { items: [privateSpace, publicSpace] };
const root = { id: uuid(2), space_id: uuid(1), parent_id: null, name: '', kind: 'directory', created_by: ID, created_at: profile.created_at, updated_at: profile.updated_at, etag: `"node-${uuid(2)}-1"` };
const child = { ...root, id: uuid(5), parent_id: root.id, name: '%_literal', etag: `"node-${uuid(5)}-1"` };
const file = { ...child, kind: 'file', size: '1099511627776', sha256: 'a'.repeat(64) };
const entry = { id: uuid(6), instance_id: INSTANCE, space_id: uuid(1), root_node_id: child.id, original_parent_id: root.id, original_path_segments:[child.name], name: child.name, kind: 'directory', deleted_at: '2026-10-27T00:00:00.000001Z', expires_at: '2026-11-26T00:00:00.000001Z', revision: '1', etag: `"trash-${uuid(6)}-1"`, node_count: '2', logical_bytes: '9007199254740993' };
const user = { ...profile, instance_id: INSTANCE, etag: 'unused' };
const reply = value => json(value, 200, { etag: value.etag });
const directoryRoute = { kind: 'directory', space: root.space_id, node: root.id };

test('drive decoders preserve independent quota quantities without rounding', () => {
  assert.equal(spaces(spaceList, ID)[0].quota.used.bytes, '9007199254740994');
  assert.throws(() => spaces(spaceList, INSTANCE));
  assert.throws(() => spaces({ items: [privateSpace, privateSpace] }, ID));
  assert.equal(node(file).size, '1099511627776');
  assert.throws(() => node({ ...file, size: '1099511627777' }));
  assert.throws(() => node({ ...root, name: 'not empty' }));
  assert.throws(() => node({ ...child, etag: root.etag }));
  assert.throws(() => node({ ...child, updated_at: '2026-10-26T00:00:00.000000Z' }));
});
test('mkdir response has header-only ETag; reads require body/header equality', () => {
  const { etag, ...body } = { ...child, updated_at: child.created_at };
  assert.equal(createdDirectory(body, new Headers({ etag, location: `/api/v1/nodes/${child.id}` })).etag, etag);
  assert.throws(() => createdDirectory({ ...body, etag }, new Headers({ etag })));
  assert.throws(() => createdDirectory(body, new Headers({ etag, location: '/wrong' })));
});
test('trash validates instance IDs, exact retention, counts and ETags', () => {
  assert.equal(trash(entry).logical_bytes, '9007199254740993');
  for (const change of [{ node_count: '1001' }, { kind: 'file' }, { expires_at: '2026-11-26T00:00:00.000002Z' }, { original_parent_id: child.id }, { revision: '2' }]) assert.throws(() => trash({ ...entry, ...change }));
});
test('names and literal search have distinct byte and symbol rules', () => {
  assert.equal(validateName('<script>name</script>'.replaceAll('/', '')), '<script>name<script>');
  for (const value of ['', '.', '..', 'a/b', 'a\\b', '\0', '中'.repeat(86)]) assert.throws(() => validateName(value));
  for (const value of ['%_\\/', '.', '..', ' ']) assert.equal(validateSearch(value), value);
  assert.throws(() => validateSearch('中'.repeat(43)));
});
test('pages reject duplicate and excessive entries, permissions never grant private admin access', () => {
  assert.throws(() => boundedPage({ items: [child, child], next_cursor: null }, node));
  assert.throws(() => boundedPage({ items: Array.from({ length: 101 }, (_, i) => ({ ...child, id: uuid(100+i), etag: `"node-${uuid(100+i)}-1"` })), next_cursor: null }, node));
  assert.equal(canEdit(child, privateSpace, { id: INSTANCE, role: 'administrator' }), false);
  assert.equal(canEdit(root, privateSpace, user), false);
  assert.equal(canEdit({ ...child, created_by: INSTANCE }, publicSpace, user), false);
  assert.equal(canEdit({ ...child, created_by: INSTANCE }, publicSpace, { ...user, role: 'administrator' }), true);
});
test('search encodes literal percent/underscore/backslash; directory results remain bound', async () => {
  const calls = [];
  const api = new DriveApi(new ApiClient('https://localhost', async path => { calls.push(path); return json({ items: [child], next_cursor: null }); }), user);
  await api.search(root.space_id, '%_\\/');
  assert.match(calls[0], /q=%25_%5C%2F&limit=100$/);
  await assert.rejects(api.children({ ...root, id: uuid(99) }), e => e.kind === 'protocol');
});
test('copy excludes roots and non-directory targets and preserves full source tag without retries', async () => {
  let calls = 0;
  const api = new DriveApi(new ApiClient('https://localhost', async (_path, init) => { calls++; assert.equal(init.headers.get('if-match'), file.etag); throw Error('fault'); }), user);
  assert.throws(() => api.copy(root, child, 'copy'));
  assert.throws(() => api.copy(child, file, 'copy'));
  await assert.rejects(api.copy(file, root, 'copy'), e => e.kind === 'unknown'); assert.equal(calls, 1);
});
function fixture(write) {
  const calls = [];
  const api = new DriveApi(new ApiClient('https://localhost', async (path, init) => {
    calls.push([path, init.method]);
    if (init.method !== 'GET') return write(path, init);
    if (path === '/api/v1/spaces') return json(spaceList);
    if (path.includes('/children')) return json({ items: path.includes(root.id) ? [child] : [], next_cursor: null });
    return reply(path.endsWith(root.id) ? root : child);
  }), user);
  return { api, calls, store: new DriveStore(api) };
}
test('412 refreshes the source view and requires a new explicit action', async () => {
  const { api, store, calls } = fixture(() => fault(412, 'PRECONDITION_FAILED'));
  await store.go(directoryRoute);
  await store.mutate(() => api.update(child, 'new'), [() => api.node(child.id)], 'success', { kind: 'spaces' });
  assert.deepEqual(store.route, directoryRoute); assert.match(store.notice, /重新决定/);
  assert.equal(calls.filter(([, method]) => method === 'PATCH').length, 1);
});
test('unknown writes reconcile once and never become confirmed from matching reads', async () => {
  const { api, store, calls } = fixture(() => { throw Error('fault'); });
  await store.go(directoryRoute);
  await store.mutate(() => api.update(child, child.name), [() => api.node(child.id)], 'success', directoryRoute);
  assert.match(store.notice, /结果未知/); assert.equal(store.nodes[0].name, child.name);
  assert.equal(calls.filter(([, method]) => method === 'PATCH').length, 1);
});
test('late reads after navigation or identity destruction cannot restore protected data', async () => {
  let resolve;
  const api = { spaces: () => new Promise(done => { resolve = done; }) };
  const store = new DriveStore(api);
  const pending = store.go({ kind: 'spaces' }); store.destroy(); resolve([privateSpace, publicSpace]); await pending;
  assert.deepEqual(store.spaces, []);
});
test('page navigation retains only four return cursors and one current page', async () => {
  let calls = 0;
  const api = { spaces: async () => [privateSpace, publicSpace], node: async () => root,
    children: async () => ({ items: [child], next_cursor: `cursor${++calls}` }) };
  const store = new DriveStore(api); await store.go(directoryRoute);
  for (let i = 0; i < 12; i++) await store.nextPage();
  assert.equal(store.previous.length, 4); assert.equal(store.nodes.length, 1);
  await store.previousPage(); assert.equal(store.previous.length, 3);
  await store.refresh(); assert.equal(store.previous.length, 0); assert.equal(store.cursor, undefined);
});
test('duplicate mutation and navigation are blocked while a write is outstanding', async () => {
  let resolve;
  const { store } = fixture(() => {}); await store.go(directoryRoute);
  const pending = store.mutate(() => new Promise(done => { resolve = done; }), [], 'confirmed', directoryRoute);
  await assert.rejects(store.mutate(async () => {}, [], 'bad', directoryRoute), e => e.kind === 'busy');
  await store.go({ kind: 'spaces' }); assert.deepEqual(store.route, directoryRoute);
  resolve(); await pending; assert.equal(store.writing, false);
});

test('ordinary business rejection keeps the source view without implying deletion', async () => {
  const { api, store } = fixture(() => fault(403, 'FORBIDDEN')); await store.go(directoryRoute);
  await store.mutate(() => api.remove(child), [], 'removed', { kind: 'trash', space: root.space_id });
  assert.deepEqual(store.route, directoryRoute); assert.match(store.notice, /没有执行此操作的权限/);
});
test('unknown purge followed by 404 remains unknown and is never replayed', async () => {
  let writes = 0;
  const api = { spaces: async () => [privateSpace, publicSpace], trashList: async () => ({ items: [], next_cursor: null }) };
  const store = new DriveStore(api); const route = { kind: 'trash', space: root.space_id }; await store.go(route);
  const { ApiError } = await import('../../src/api/errors.ts');
  await store.mutate(async () => { writes++; throw new ApiError('unknown'); }, [async () => { throw new ApiError('rejected', 404, 'NOT_FOUND'); }], 'purged', route);
  assert.equal(writes, 1); assert.match(store.notice, /结果未知/); assert.match(store.notice, /不能据此判断/);
});
test('a stale navigation response cannot replace the new directory', async () => {
  let release; let reads = 0;
  const api = { spaces: () => ++reads === 1 ? new Promise(done => { release = done; }) : Promise.resolve([privateSpace, publicSpace]),
    node: async () => root, children: async () => ({ items: [child], next_cursor: null }) };
  const store = new DriveStore(api); const old = store.go(directoryRoute); await store.go({ kind: 'spaces' });
  release([privateSpace, publicSpace]); await old;
  assert.deepEqual(store.route, { kind: 'spaces' }); assert.deepEqual(store.nodes, []); assert.equal(store.directory, null);
});
test('late writes after identity destruction do not trigger reconciliation or repopulation', async () => {
  let release; let reads = 0;
  const { store } = fixture(() => {}); await store.go(directoryRoute);
  const pending = store.mutate(() => new Promise(done => { release = done; }), [async () => { reads++; }], 'confirmed', directoryRoute);
  store.destroy(); release(); await pending;
  assert.equal(reads, 0); assert.deepEqual(store.spaces, []); assert.deepEqual(store.nodes, []);
});

test('batch operations preserve individual unknown outcomes and reject duplicate or foreign selections',async()=>{
 const second={...child,id:uuid(90),name:'second'};
 const writes=[],checks=[];
 const api={user,spaces:async()=>spaceList.items,node:async()=>root,children:async()=>({items:[child,second],next_cursor:null}),
   trashNodes:async nodes=>{writes.push(nodes);return [{id:child.id,outcome:'SUCCEEDED'},{id:second.id,outcome:'UNKNOWN'}];},
   trashList:async (_space,_cursor,_signal,id)=>{checks.push(id);return {items:[]};}};
 const store=new DriveStore(api);await store.go(directoryRoute);
 await assert.rejects(store.batchNodes([child,child]));
 await assert.rejects(store.batchNodes([root]));
 await store.batchNodes([...store.nodes]);
 assert.deepEqual(writes,[[child,second]]);assert.deepEqual(checks,[second.id]);
 assert.match(store.notice,/移入回收站：成功 1 项，结果未知 1 项/);assert.match(store.notice,/second：操作结果未知/);
 await store.go(directoryRoute);assert.equal(store.notice,'');
});

test('batch admission loss stops writes and directory ancestors reject cycles',async()=>{
 const {ApiError}=await import('../../src/api/errors.ts');
 const second={...child,id:uuid(91),name:'second'};
 let calls=0;
 const api={user,spaces:async()=>spaceList.items,node:async()=>root,children:async()=>({items:[child,second],next_cursor:null}),
   moveNodes:async()=>{calls++;throw new ApiError('busy');}};
 const store=new DriveStore(api);await store.go(directoryRoute);
 await store.batchNodes([...store.nodes],root);
 assert.equal(calls,1);assert.match(store.notice,/移动到所选目录：未发送 2 项/u);
 let reads=0;api.node=async()=>{reads++;return {...child,parent_id:child.id};};
 await store.go({kind:'directory',space:root.space_id,node:child.id});assert.equal(store.error,true);assert.equal(reads,1);
});

test('batch purge and restore keep lost replies unknown even when both resources disappear', async () => {
    const {ApiError} = await import('../../src/api/errors.ts');
    for (const purge of [true, false]) {
        const writes = [], checks = [];
        const store = new DriveStore({
            spaces: async () => spaceList.items,
            trashList: async () => ({items: writes.length ? [] : [entry], next_cursor: null}),
            [purge ? 'purgeItems' : 'restoreItems']: async items => {writes.push(items); throw new ApiError('unknown');},
            trash: async id => {checks.push(id); throw new ApiError('rejected', 404);},
            node: async id => {checks.push(id); throw new ApiError('rejected', 404);}
        });
        await store.go({kind:'trash', space:entry.space_id});
        await store.batchTrash([entry], purge);
        assert.deepEqual(writes, [[entry]]);
        assert.deepEqual(checks, [entry.id, entry.root_node_id]);
        assert.match(store.notice, /操作结果未知。回收站条目当前不可见，原根节点当前不可见/);
    }
});

function publicationFixture(t, overrides = {}) {
    t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 10000});
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed);
    const origin = 'https://localhost';
    const calls = [], errors = [];
    const store = new DriveStore({
        client: {origin}, user,
        children: async (_, cursor) => {
            calls.push(cursor);
            return {items: [file], next_cursor: null};
        },
        ...overrides
    });
    store.route = {...directoryRoute, node: child.id};
    store.directory = child;
    store.ancestors = [root];
    const refresh = publicationRefresh(store, () => errors.push('failed'));
    const publish = (changes = {}) => refresh.published({
        origin, instance_id: INSTANCE, user_id: ID, upload_id: crypto.randomUUID(),
        space_id: root.space_id, parent_id: child.id, ...changes
    });
    async function tick(ms = 1) {
        elapsed += ms;
        t.mock.timers.tick(ms);
        await new Promise(resolve => setImmediate(resolve));
    }
    t.after(refresh.dispose);
    return {store, refresh, publish, calls, errors, tick};
}

test('publication filters identity, space, ancestor, sibling and cyclic paths, and reuses visible directories', async t => {
    const reads = [];
    const visible = {...child, id: uuid(7), parent_id: child.id};
    const {store, publish, calls, tick, errors} = publicationFixture(t, {
        node: async id => {
            reads.push(id);
            return {...child, id, parent_id: id === uuid(8) ? visible.id : id === uuid(9) ? id : root.id};
        }
    });
    store.nodes = [visible];
    for (const changes of [{user_id: INSTANCE}, {instance_id: ID}, {origin: 'https://other'},
        {space_id: publicSpace.id}, {parent_id: root.id}, {parent_id: uuid(9)}, {parent_id: uuid(10)}]) publish(changes);
    await tick();
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, [uuid(9), uuid(10)]);
    publish({parent_id: uuid(8)});
    await tick();
    assert.equal(calls.length, 1);
    assert.deepEqual(reads, [uuid(9), uuid(10), uuid(8)]);
    assert.deepEqual(errors, []);
});

test('publication merges bursts, waits for foreground work and never drops the trailing read', async t => {
    const first = Promise.withResolvers(), starts = [];
    const {store, refresh, publish, tick} = publicationFixture(t, {
        children: async () => {
            starts.push(Date.now());
            if (starts.length === 1) await first.promise;
            return {items: [], next_cursor: null};
        }
    });
    store.loading = true;
    publish(); publish();
    await tick();
    assert.equal(starts.length, 0);
    store.loading = false;
    refresh.schedule();
    await tick();
    publish(); publish();
    await tick(500);
    first.resolve();
    await tick(1);
    await tick(498);
    assert.equal(starts.length, 1);
    await tick(1);
    assert.equal(starts[1] - starts[0], 1000);
    publish();
    refresh.dispose();
    await tick(2000);
    assert.equal(starts.length, 2);
});

test('publication repeats the same search and sort, preserving cursor history until a cursor rejection', async t => {
    const {ApiError} = await import('../../src/api/errors.ts');
    const requests = [];
    const {store, publish, tick, errors} = publicationFixture(t, {
        search: async (space, query, cursor, _signal, sort) => {
            requests.push({space, query, cursor, sort});
            if (requests.length === 2) throw new ApiError('rejected', 400, 'INVALID_ARGUMENT');
            return {items: [file], next_cursor: 'next'};
        }
    });
    store.route = {kind: 'search', space: root.space_id, query: 'needle'};
    store.sort = {by: 'updated_at', order: 'desc'};
    store.previous = [undefined, 'previous'];
    store.cursor = 'opaque';
    publish({parent_id: uuid(10)});
    await tick();
    assert.deepEqual(store.previous, [undefined, 'previous']);
    publish();
    await tick(1000);
    assert.equal(store.cursor, 'opaque');
    await tick(1000);
    assert.deepEqual(requests, ['opaque', 'opaque', undefined].map(cursor =>
        ({space: root.space_id, query: 'needle', cursor, sort: store.sort})));
    assert.deepEqual(store.previous, []);
    assert.equal(store.cursor, undefined);
    assert.deepEqual(errors, []);
});

test('disposal rejects a late background response even if transport ignores abort', async t => {
    const response = Promise.withResolvers();
    const {store, refresh, publish, tick} = publicationFixture(t, {children: () => response.promise});
    publish();
    await tick();
    refresh.dispose();
    response.resolve({items: [file], next_cursor: 'late'});
    await tick();
    assert.deepEqual(store.nodes, []);
    assert.equal(store.next, null);
});

test('wall-clock rollback cannot postpone a new publication after the throttle interval', async t => {
    const {publish, calls, tick} = publicationFixture(t);
    publish();
    await tick();
    await tick(1200);
    t.mock.method(Date, 'now', () => 0);
    publish();
    await tick();
    assert.equal(calls.length, 2);
});

test('directory copy posts once with source tag and validates the new root and its headers', async () => {
    const parent = {...root, id: publicSpace.root_node_id, space_id: publicSpace.id};
    const result = {...child, id: uuid(30), name: 'copy', parent_id: parent.id, space_id: parent.space_id,
        etag: `"node-${uuid(30)}-1"`};
    const calls = [];
    let response = result;
    const api = new DriveApi(new ApiClient('https://localhost', async (path, init) => {
        calls.push([path, init.method, init.headers.get('if-match'), JSON.parse(init.body)]);
        return json(response, 201, {etag: result.etag, location: '/api/v1/nodes/' + result.id});
    }), user);
    assert.deepEqual(await api.copy(child, parent, 'copy'), result);
    assert.deepEqual(calls, [[`/api/v1/nodes/${child.id}/copy`, 'POST', child.etag,
        {space_id: publicSpace.id, parent_id: parent.id, name: 'copy'}]]);
    for (const change of [{kind:'file', size:file.size, sha256:file.sha256}, {name:'other'}, {parent_id:root.id},
        {space_id:privateSpace.id}, {created_by:INSTANCE}, {etag:`"node-${result.id}-2"`}]) {
        response = {...result, ...change};
        await assert.rejects(api.copy(child, parent, 'copy'), e => e.kind === 'unknown');
    }
});

test('lost directory copy receipt reads destination, never treats an existing name as confirmation', async () => {
    const {store, calls} = fixture(() => { throw Error('lost'); });
    await store.go({...directoryRoute, node: child.id});
    calls.length = 0;
    await store.copy(child, root, child.name);
    assert.equal(store.directory.id, root.id);
    assert.equal(store.nodes[0].name, child.name);
    assert.match(store.notice, /复制结果未知/);
    assert.equal(calls.filter(([, method]) => method === 'POST').length, 1);
    assert.equal(calls.filter(([path]) => path.includes('/' + root.id + '/children')).length, 1);
});

test('directory copy refusals keep the source view and explain the server limit', async () => {
    for (const [code, reason] of [['NAME_CONFLICT', /同名/], ['DIRECTORY_CYCLE', /自身/],
        ['DEPTH_LIMIT_EXCEEDED', /层级/], ['TREE_LIMIT_EXCEEDED', /目录树/],
        ['NODE_LIMIT_REACHED', /节点/], ['QUOTA_EXCEEDED', /配额/]]) {
        const {store} = fixture(() => fault(code === 'QUOTA_EXCEEDED' ? 403 : 409, code));
        await store.go(directoryRoute);
        await store.copy(child, child, 'copy');
        assert.equal(store.directory.id, root.id);
        assert.match(store.notice, reason);
    }
});

test('manual refresh retains confirmed rows, sorting keeps only the directory and navigation clears it', async () => {
  const {store} = fixture();
  await store.go(directoryRoute);
  const rows = store.nodes;
  const directory = store.directory;
  const refresh = store.refresh();
  assert.equal(store.refreshing, true);
  assert.equal(store.nodes, rows);
  assert.equal(store.directory, directory);
  await refresh;
  assert.equal(store.refreshing, false);
  const sorted = store.setSort({by:'updated_at', order:'desc'});
  assert.equal(store.loading, true);
  assert.equal(store.refreshing, false);
  assert.deepEqual(store.nodes, []);
  assert.equal(store.directory.id, root.id);
  await sorted;
  const opening = store.go({...directoryRoute, node: child.id});
  assert.equal(store.directory, null);
  assert.deepEqual(store.ancestors, []);
  await opening;
  assert.equal(store.directory.id, child.id);
  store.destroy();
});
