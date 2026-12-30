import {createUploadNotices} from '../../src/transfer/upload-notices.ts';
import {setProtectedAdmission,protectedAction} from '../../src/auth/protected.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatBytes,exactBytes,quotaPercent} from '../../src/components/quantity.ts';
import {registrationErrors} from '../../src/auth/validation.ts';

test('adaptive quantities preserve decimal precision and zero quotas at boundaries',()=>{
 for(const [raw,expected] of [['0','0 B'],['1023','1023 B'],['1024','1.00 KiB'],['1048575','1023.99 KiB'],['1048576','1.00 MiB'],['1099511627776','1.00 TiB']])assert.equal(formatBytes(raw),expected);
 assert.match(exactBytes('9007199254740993'),/9007199254740993 字节/u);
 assert.equal(quotaPercent('0','0'),0);assert.equal(quotaPercent('1','0'),100);assert.equal(quotaPercent('1','3'),33.33);
 assert.equal(quotaPercent('9007199254740993','9007199254740994'),99.99);
 for(const invalid of ['-1','1.1','01','18446744073709551616'])assert.throws(()=>formatBytes(invalid));
});

test('registration collects every local error and uses UTF-8 bytes without trimming secrets',()=>{
 const valid={login:'Alice_1',display_name:'中'.repeat(42)+'ab',password:'Allowed1!',invite_token:'anof_invite_'+'A'.repeat(43)};
 assert.deepEqual(registrationErrors(valid),[]);
 assert.equal(registrationErrors({...valid,login:'1ab',display_name:'中'.repeat(43),password:'中'.repeat(3),invite_token:'anof_invite_'+'A'.repeat(42)+'B'}).length,4);
 assert.equal(registrationErrors({...valid,password:'x'.repeat(64)}).length,0);
 assert.equal(registrationErrors({...valid,password:'x'.repeat(65)}).length,1);
 assert.equal(registrationErrors({...valid,display_name:'\u0085',password:'long\0password-value'}).length,2);
 assert.equal(registrationErrors({...valid,password:'  password  '}).length,1);
});

test('password permits exactly the ASCII whitelist at 8 and 64 bytes',async()=>{
 const {validatePassword}=await import('../../src/auth/protocol.ts');
 const allowed='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.:@$!%*#_-~?&^';
 for(let i=0;i<256;i++){const c=String.fromCharCode(i);if(allowed.includes(c))assert.doesNotThrow(()=>validatePassword(c.repeat(8)));else assert.throws(()=>validatePassword(c.repeat(8)));}
 for(const n of [7,65])assert.throws(()=>validatePassword('x'.repeat(n)));
 for(const n of [8,64])assert.doesNotThrow(()=>validatePassword('x'.repeat(n)));
});


test('upload notices aggregate a bounded fixed window and discard identity-scoped names on clear',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const shown=[];
 const notices=createUploadNotices((message,kind)=>shown.push({message,kind}));
 for(let i=0;i<16;i++)notices.add(`file-${i}.txt`,'success');
 notices.add('failed.txt','error');t.mock.timers.tick(499);assert.equal(shown.length,0);
 t.mock.timers.tick(1);assert.deepEqual(shown,[{message:'file-0.txt 等 16 个文件上传完成',kind:'success'},{message:'failed.txt上传失败',kind:'error'}]);
 notices.add('private.txt','warning');notices.clear();t.mock.timers.tick(500);assert.equal(shown.length,2);
 notices.add('next.txt','success');t.mock.timers.tick(500);assert.equal(shown.length,3);
});
test('teleported row commands recheck current admission at activation',()=>{
 let permitted=false,writes=0;setProtectedAdmission(()=>permitted);
 const click=()=>protectedAction(()=>writes++);
 click();assert.equal(writes,0);permitted=true;click();assert.equal(writes,1);
 permitted=false;click();assert.equal(writes,1);setProtectedAdmission(()=>false);
});

test('upload conflicts are grouped separately from failures and interruptions',t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const shown=[];
 const notices=createUploadNotices((message,kind)=>shown.push({message,kind}));
 notices.add('one.txt','conflict');
 t.mock.timers.tick(500);
 notices.add('two.txt','conflict');
 notices.add('three.txt','conflict');
 t.mock.timers.tick(500);
 assert.deepEqual(shown,[
  {message:'文件 one.txt 名称冲突，请在上传面板中修改',kind:'warning'},
  {message:'two.txt 等多个文件命名冲突，请在上传面板中修改',kind:'warning'}
 ]);
});
