import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient} from '../../src/api/client.ts';
import {activeSessions, listSessions, revokeSession} from '../../src/setting/sessions.ts';
import {ID, INSTANCE, json} from './support.mjs';

const current={session_id:ID,credential_mode:'cookie',current:true,client_name:null,platform:null,
  created_at:'2027-01-01T04:00:00.000000Z',expires_at:'2027-01-08T04:00:00.000000Z',source_ip:'::1'};
const other={...current,current:false,session_id:INSTANCE,credential_mode:'bearer',client_name:'<Desktop>',platform:'ios',source_ip:'192.0.2.1'};
const list={items:[other,current],max_active_sessions:1};

test('sessions keep server order and both modes above a reduced limit, including unnamed clients',()=>{
  const {items,limit}=activeSessions(list);
  assert.equal(limit,1);
  assert.deepEqual(items.map(row=>[row.id,row.current,row.name,row.platform]),[[INSTANCE,false,'<Desktop>','iOS'],[ID,true,null,null]]);
  assert.equal(items[1].expires,current.expires_at);
  assert.equal(activeSessions({...list,items:[{...other,credential_mode:'cookie',client_name:null},current]}).items.length,2);
});

test('sessions reject ambiguous identities, invalid sources, modes, limits and dates',()=>{
  for(const items of [[],[other],[current,current],[current,{...other,session_id:ID}],[current,{...other,current:true,credential_mode:'cookie'}]])
    assert.throws(()=>activeSessions({...list,items}),{kind:'protocol'});
  for(const patch of [{credential_mode:'token'},{credential_mode:'bearer'},{current:1},{expires_at:current.created_at},
    {platform:'web'},{source_ip:'256.1.1.1'},{source_ip:':::'},{source_ip:null},{client_name:'a\n'},
    {client_name:''},{client_name:'中'.repeat(22)},{access_token:'unexpected'}])
    assert.throws(()=>activeSessions({...list,items:[{...current,...patch}]}),{kind:'protocol'});
  for(const limit of [0,129,1.5,'1'])
    assert.throws(()=>activeSessions({...list,max_active_sessions:limit}),{kind:'protocol'});
});

test('sessions protect current login and send bodyless marked revocations to distinct routes',async()=>{
  const calls=[];
  const client=new ApiClient('https://localhost',async(path,init)=>{
    assert.equal(init.body,undefined);
    calls.push([path,init.method,init.headers.get('X-ANOF-Request')]);
    return init.method==='GET'?json(list):new Response(null,{status:204});
  });
  const {items}=await listSessions(client,new AbortController().signal);
  assert.throws(()=>revokeSession(client,items[1]),{kind:'protocol'});
  await revokeSession(client,items[0]);
  await revokeSession(client,'others');
  const root='/api/v1/auth/sessions';
  assert.deepEqual(calls,[[root,'GET',null],[root+'/'+INSTANCE,'DELETE','1'],[root+'/revoke-others','POST','1']]);
});
