import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient} from '../../src/api/client.ts';
import {AuthApi} from '../../src/auth/api.ts';
import {AdminApi} from '../../src/setting/api.ts';
import {DriveApi} from '../../src/drive/api.ts';
import {ID, INSTANCE, json, profile, tag} from './support.mjs';

const origin = 'https://test.invalid';
const account = {...profile, etag: tag, instance_id: INSTANCE};
const before = {user: profile, etag: tag};
const task = {user_id: ID, state: 'PROCESSING', phase: 'TRANSFERS', reason: null,
    accepted_at: profile.created_at, updated_at: profile.created_at};
const succeeded = {id: ID, outcome: 'SUCCEEDED'};
const node = {id: ID, etag: `"node-${ID}-1"`};
const trash = {id: ID, etag: `"trash-${ID}-1"`, revision: '1', root_node_id: INSTANCE};

function harness() {
    const calls = [];
    let response;
    const client = new ApiClient(origin, async (path, options) => {
        calls.push({path, headers: options.headers, body: JSON.parse(options.body ?? 'null')});
        return response;
    });
    return {calls, reply: value => {response = value;}, auth: new AuthApi(client),
        admin: new AdminApi(client, {...account, role: 'administrator'}), drive: new DriveApi(client, account)};
}

test('self and delegated deletion bind the accepted task to the conditional target', async () => {
    const h = harness();
    for (const [path, submit] of [
        ['/api/v1/users/me/deletion', () => h.auth.deleteAccount(account, 'pass1234')],
        [`/api/v1/admin/users/${ID}/deletion`, () => h.admin.deleteUser(before, 'pass1234')]
    ]) {
        h.reply(json(task, 202));
        assert.deepEqual(await submit(), task);
        const call = h.calls.at(-1);
        assert.equal(call.path, path);
        assert.equal(call.headers.get('if-match'), tag);
        assert.deepEqual(call.body, {current_password: 'pass1234'});
        h.reply(json({...task, user_id: INSTANCE}, 202));
        await assert.rejects(submit(), {kind: 'unknown'});
    }
});

test('each batch uses its own target key, preconditions and success payload', async () => {
    const h = harness();
    const user = {user_id: ID, if_match: tag};
    const n = {node_id: ID, if_match: node.etag};
    const t = {trash_id: ID, if_match: trash.etag};
    for (const [path, body, extra, submit] of [
        ['admin/user-deletions/batch', {items: [user], current_password: 'pass1234'}, {task}, () => h.admin.deleteUsers([before], 'pass1234')],
        ['admin/users/batch/disable', {items: [user]}, {}, () => h.admin.disableUsers([before])],
        ['admin/invites/batch/revoke', {items: [{invite_id: ID}]}, {}, () => h.admin.revokeInvites([ID])],
        ['nodes/batch/move', {items: [n], parent_id: INSTANCE}, {}, () => h.drive.moveNodes([node], INSTANCE)],
        ['nodes/batch/trash', {items: [n]}, {trash_id: INSTANCE}, () => h.drive.trashNodes([node])],
        ['trash/batch/restore', {items: [t]}, {node_id: INSTANCE}, () => h.drive.restoreItems([trash])],
        ['trash/batch/purge', {items: [t]}, {}, () => h.drive.purgeItems([trash])]
    ]) {
        const items = [{...succeeded, ...extra}];
        h.reply(json({items}));
        assert.deepEqual(await submit(), items);
        const call = h.calls.at(-1);
        assert.equal(call.path, '/api/v1/' + path);
        assert.deepEqual(call.body, body);
        assert.equal(call.headers.has('if-match'), false);
    }
});

test('invalid targets cause no write; receipts must match the request and its size limit', async () => {
    const h = harness();
    for (const ids of [[], [ID, ID], Array(101).fill(ID)]) assert.throws(() => h.admin.revokeInvites(ids));
    assert.equal(h.calls.length, 0);
    const rejected = {id: ID, outcome: 'REJECTED', code: 'NOT_FOUND'};
    const success = {...succeeded, id: INSTANCE};
    for (const items of [[rejected, success], [
        {id: ID, outcome: 'UNKNOWN', code: 'COMMIT_OUTCOME_UNKNOWN'},
        {id: INSTANCE, outcome: 'NOT_EXECUTED', code: 'COMMIT_OUTCOME_UNKNOWN'}
    ]]) {
        h.reply(json({items}));
        assert.deepEqual(await h.admin.revokeInvites([ID, INSTANCE]), items);
    }
    for (const items of [[success, rejected], [rejected], [{...rejected, code: 'BOGUS'}, success]]) {
        h.reply(json({items}));
        await assert.rejects(h.admin.revokeInvites([ID, INSTANCE]), {kind: 'unknown'});
    }
    h.reply(new Response(' '.repeat(65536) + JSON.stringify({items: [succeeded]}), {headers: {'content-type': 'application/json'}}));
    await assert.rejects(h.admin.revokeInvites([ID]), {kind: 'unknown'});
});

test('deletion pages and detail enforce state, identity and completed login redaction', async () => {
    const h = harness();
    const blocked = {...task, state: 'BLOCKED', reason: 'STORAGE_UNAVAILABLE'};
    h.reply(json(blocked));
    assert.deepEqual(await h.admin.deletion(ID), blocked);
    h.reply(json({...blocked, reason: null}));
    await assert.rejects(h.admin.deletion(ID), {kind: 'protocol'});
    const items = [{...blocked, login_name: null}];
    h.reply(json({items, next_cursor: null}));
    assert.deepEqual((await h.admin.deletions('BLOCKED')).items, items);
    assert.match(h.calls.at(-1).path, /state=BLOCKED/);
    h.reply(json({items, next_cursor: null}));
    await assert.rejects(h.admin.deletions('PROCESSING'), {kind: 'protocol'});
    h.reply(json({items: [{...task, state: 'COMPLETED', phase: 'DONE', login_name: 'alice'}], next_cursor: null}));
    await assert.rejects(h.admin.deletions(), {kind: 'protocol'});
});

test('own deletion clears identity on acceptance; rejected and uncertain writes are never replayed', async () => {
    const {IdentityStore} = await import('../../src/auth/store.ts');
    const {me, fault} = await import('./support.mjs');
    for (const outcome of ['accepted', 'password', 'expired', 'still-active']) {
        const calls = [];
        const store = new IdentityStore(new ApiClient(origin, async (_path, init) => {
            calls.push(init.method);
            if (init.method === 'GET') return outcome === 'expired' && calls.length > 1 ? fault(401, 'UNAUTHENTICATED') : me();
            if (outcome === 'accepted') return json(task, 202);
            if (outcome === 'password') return fault(403, 'FORBIDDEN');
            throw Error('disconnected');
        }));
        await store.refresh();
        await store.deleteAccount('pass1234');
        const reconciled = outcome === 'expired' || outcome === 'still-active';
        assert.deepEqual(calls, reconciled ? ['GET', 'POST', 'GET'] : ['GET', 'POST']);
        assert.equal(store.state.phase, outcome === 'accepted' || outcome === 'expired' ? 'anonymous' : 'authenticated');
        assert.match(store.state.notice, reconciled ? /未确认/ : outcome === 'accepted' ? /已受理/ : /密码/);
    }
});

test('delegated deletion reconciles only uncertain and conflicting users without replay', async () => {
    const {submitUserDeletions} = await import('../../src/setting/deleteUsers.ts');
    const calls = [];
    const api = {
        deleteUsers: async () => {
            calls.push('POST');
            return [{outcome: 'REJECTED', code: 'PRECONDITION_FAILED'}, {outcome: 'SUCCEEDED'}];
        },
        deletion: async id => {calls.push(id); return task;}
    };
    const report = await submitUserDeletions(api, [before, {user: {...profile, login: 'bob', id: INSTANCE}}], true, 'pass1234', new AbortController().signal);
    assert.deepEqual(calls, ['POST', ID]);
    assert.match(report, /alice：资料版本已变化，任务正在清理/);
    assert.match(report, /注销用户：已受理 1 项，拒绝 1 项/);
});

test('mixed batch results preserve selected order, skips and observations after uncertainty', async () => {
    const {selectionReport} = await import('../../src/api/batch.ts');
    const rows = ['skip', 'ok', 'reject', 'unknown', 'stop'].map(id => ({id}));
    const checked = [], sent = [];
    const report = await selectionReport('移动', rows, r => r.id, new Map([['skip', '跳过']]), async eligible => {
        sent.push(eligible.map(r => r.id));
        return [{id:'ok',outcome:'SUCCEEDED'},{id:'reject',outcome:'REJECTED',code:'QUOTA_EXCEEDED'},
            {id:'unknown',outcome:'UNKNOWN',code:'COMMIT_OUTCOME_UNKNOWN'},
            {id:'stop',outcome:'NOT_EXECUTED',code:'COMMIT_OUTCOME_UNKNOWN'}];
    }, async row => {checked.push(row.id);return '当前条目不可见。';}, new AbortController().signal);
    assert.deepEqual(sent,[['ok','reject','unknown','stop']]);
    assert.deepEqual(checked,['unknown']);
    assert.match(report,/移动：成功 1 项，拒绝 1 项，结果未知 1 项，未执行 1 项，跳过 1 项。/);
    assert.match(report,/unknown：操作结果未知。当前条目不可见。/);
    assert.match(report,/reject：.*配额不足/);
    assert.equal(report.split('\n').length,3);
});

test('a late deletion receipt cannot override identity invalidation or replay after account change', async () => {
    const {IdentityStore} = await import('../../src/auth/store.ts');
    const {me} = await import('./support.mjs');
    let release, started;
    const sent = new Promise(resolve => {started = resolve;});
    let current = profile;
    const calls = [];
    const store = new IdentityStore(new ApiClient(origin, async (_path, options) => {
        calls.push(options.method);
        if (options.method === 'GET') return me(current);
        started();
        return new Promise(resolve => {release = resolve;});
    }));
    await store.refresh();
    const deleting = store.deleteAccount('pass1234');
    await sent;
    store.invalidate('原身份已失效。');
    release(json(task, 202));
    await deleting;
    assert.equal(store.state.phase, 'anonymous');
    assert.equal(store.state.notice, '原身份已失效。');
    current = {...profile, id: INSTANCE, login: 'another'};
    await store.refresh();
    assert.equal(store.state.user.id, INSTANCE);
    assert.deepEqual(calls, ['GET', 'POST', 'GET']);
});

test('deletion list enforces the 128 KiB boundary and credential rejection stops the entire batch', async () => {
    const {fault} = await import('./support.mjs');
    const h = harness(), body = JSON.stringify({items: [], next_cursor: null});
    for (const offset of [0, 1]) {
        h.reply(new Response(body.padEnd(131072 + offset), {headers: {'content-type': 'application/json'}}));
        if (offset) await assert.rejects(h.admin.deletions(), {kind: 'protocol'});
        else assert.deepEqual((await h.admin.deletions()).items, []);
    }
    const other = {user: {...profile, id: INSTANCE}, etag: `"user-${INSTANCE}-${profile.revision}"`};
    for (const [status, code] of [[403, 'FORBIDDEN'], [429, 'RATE_LIMITED']]) {
        const count = h.calls.length;
        h.reply(fault(status, code));
        await assert.rejects(h.admin.deleteUsers([before, other], 'pass1234'), {kind:'rejected', status, code});
        assert.equal(h.calls.length, count + 1);
        assert.equal(h.calls.at(-1).body.items.length, 2);
    }
});
