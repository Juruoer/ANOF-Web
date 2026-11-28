import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pageQuery,sortQuery} from '../../src/api/pagination.ts';
import {page} from '../../src/api/decode.ts';
import {invitePage,inviteStatus} from '../../src/setting/protocol.ts';
import {ID} from './support.mjs';
test('signed cursor is opaque, short pages retain next cursor and sort whitelist rejects paths',()=>{
 const cursor='opaque_payload.signature';assert.equal(pageQuery(100,cursor),'limit=100&cursor=opaque_payload.signature');
 assert.equal(page({items:[1],next_cursor:cursor},Number).next_cursor,cursor);
 for(const invalid of ['legacy','a.b.c','a+b.c'])assert.throws(()=>pageQuery(100,invalid));
 for(const kind of ['nodes','trash','users','invites','uploads'])assert.throws(()=>sortQuery(kind,{by:'path',order:'asc'}));
 assert.equal(sortQuery('uploads',{by:'completed_at',order:'desc'}),'&sort_by=completed_at&sort_order=desc');
});
test('invite expiration uses required server as_of and revoked priority',()=>{
 const created='2026-11-01T00:00:00.000000Z',expires='2026-11-02T00:00:00.000000Z';
 const value={id:ID,created_by:ID,created_at:created,expires_at:expires,max_uses:1,used_count:1,revoked_at:null};
 assert.throws(()=>invitePage({items:[value],next_cursor:null}));
 const p=invitePage({items:[value],next_cursor:null,as_of:created});assert.equal(inviteStatus(p.items[0],p.as_of),'已用完');
 assert.equal(inviteStatus(value,expires),'已过期');assert.equal(inviteStatus({...value,revoked_at:created},expires),'已撤销');
});
