import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ApiClient} from '../../src/api/client.ts';
import {IdentityStore} from '../../src/auth/store.ts';
import {readServerInfo} from '../../src/server/api.ts';
import {serverInfo} from '../../src/server/protocol.ts';
import {ID, fault, json, me} from './support.mjs';

const origin='https://localhost';
const metadata={api_version:'v1',capabilities:{cookie_login:true,sharing:false,preview:true,future:true}};

test('server capabilities require v1, ignore future flags and enable only explicit booleans',()=>{
  const flags=serverInfo(metadata);
  assert.equal(flags.cookie_login,true);
  assert.equal(flags.preview,true);
  assert.equal(flags.sharing,false);
  assert.equal(flags.session_management,false);
  assert.equal(Object.hasOwn(flags,'future'),false);
  assert.equal(Object.isFrozen(flags),true);
  for(const input of [{},{...metadata,api_version:'v2'},...[null,[],{preview:1},{cookie_login:'false'}].map(capabilities=>({...metadata,capabilities}))]){
    assert.throws(()=>serverInfo(input),{kind:'protocol'});
  }
});

test('server info is an independent credential-free GET, rejects errors and permits an explicit new query',async()=>{
  const signal=new AbortController().signal;
  let calls=0;
  const fetcher=async(path,init)=>{
    assert.equal(path,'/api/v1/server/info');
    assert.equal(init.method,'GET');
    assert.equal(init.credentials,'omit');
    assert.equal(init.body,undefined);
    assert.equal(init.cache,'no-store');
    assert.equal(init.redirect,'error');
    return ++calls===1?fault(503,'TEMPORARILY_UNAVAILABLE'):json(metadata);
  };
  await assert.rejects(readServerInfo(origin,signal,fetcher),{status:503});
  assert.equal(calls,1);
  assert.equal((await readServerInfo(origin,signal,fetcher)).preview,true);
  assert.equal(calls,2);
});

test('anonymous login POST does not grant session list or revocation access before identity verification',async()=>{
  const api=new ApiClient(origin,async()=>me());
  const identity=new IdentityStore(api);
  const sessions='/api/v1/auth/sessions';
  const options={status:200,decode:value=>value};
  assert.equal(api.canRequest(sessions,{...options,method:'POST'}),true);
  for(const [path,method] of [[sessions,'GET'],[sessions+'/'+ID,'DELETE'],[sessions+'/revoke-others','POST']]){
    await assert.rejects(api.request(path,{...options,method,identity:false}),{kind:'busy'});
  }
  await identity.refresh();
  assert.equal(api.canRequest(sessions,options),true);
  identity.suspend();
  await assert.rejects(api.request(sessions,options),{kind:'busy'});
});
