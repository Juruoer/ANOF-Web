import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ApiError} from '../../src/api/errors.ts';
import {useDeletionTasks} from '../../src/setting/useDeletionTasks.ts';

test('deletion tasks navigate with the same filter and recover an invalid cursor once', async () => {
    const calls = [];
    const tasks = useDeletionTasks({deletions: async (filter, cursor) => {
        calls.push([filter, cursor]);
        if (cursor && calls.length === 4) throw new ApiError('rejected', 400, 'INVALID_ARGUMENT');
        return {items: [{user_id: 'target'}], next_cursor: cursor ? null : 'opaque'};
    }});
    await tasks.refresh();
    await tasks.nextPage();
    await tasks.previousPage();
    await tasks.nextPage();
    assert.deepEqual(calls, [undefined, 'opaque', undefined, 'opaque', undefined].map(cursor => ['PROCESSING', cursor]));
    assert.deepEqual(tasks.previous.value, []);
    assert.equal(tasks.rows.value[0].id, 'target');
    assert.equal(tasks.error.value, '');
});

test('switching the filter or closing discards superseded task reads', async () => {
    const reads = [];
    const tasks = useDeletionTasks({deletions: (filter, cursor, signal) =>
        new Promise(resolve => reads.push({filter, cursor, signal, resolve}))});
    const old = tasks.refresh();
    tasks.filter.value = 'BLOCKED';
    const current = tasks.refresh();
    assert.equal(reads[0].signal.aborted, true);
    assert.deepEqual([reads[1].filter, reads[1].cursor], ['BLOCKED', undefined]);
    reads[1].resolve({items: [{user_id: 'current'}], next_cursor: null});
    await current;
    reads[0].resolve({items: [{user_id: 'old'}], next_cursor: 'stale'});
    await old;
    assert.equal(tasks.rows.value[0].id, 'current');
    assert.equal(tasks.next.value, null);
    const closing = tasks.refresh();
    tasks.cancel();
    reads[2].resolve({items: [{user_id: 'late'}], next_cursor: 'stale'});
    await closing;
    assert.deepEqual(tasks.rows.value, []);
    assert.equal(tasks.next.value, null);
});

test('explicit task reload retains visible rows until a checked response replaces them', async () => {
    let result = Promise.resolve({items:[{user_id:'visible'}], next_cursor:null});
    const tasks = useDeletionTasks({deletions: () => result});
    await tasks.refresh();
    const gate = Promise.withResolvers();
    result = gate.promise;
    const pending = tasks.reload();
    assert.equal(tasks.loading.value,true);
    assert.equal(tasks.rows.value[0].id,'visible');
    gate.resolve({items:[],next_cursor:null});
    await pending;
    assert.deepEqual(tasks.rows.value,[]);
    assert.equal(tasks.loading.value,false);
});
