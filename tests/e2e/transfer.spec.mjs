import {countFileDigests,rowAction,closeDialogs} from './actions.mjs';
import { test, expect, login, notice } from './fixture.mjs';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
test.use({ transferDownloads: true });
test.beforeEach(async () => { test.setTimeout(120_000); });
const digest=b=>createHash('sha256').update(b).digest('hex');
const panel=page=>page.locator('.transfers');
const rows=page=>panel(page).locator('.el-table__body-wrapper tr');
const lastName=new WeakMap();
const row = (page,name) => rows(page).filter({has:page.getByText(name,{exact:true})});
const reloadHistory = page => page.getByRole('menuitem',{name:'刷新页面'}).click();
async function completed(page,name=lastName.get(page)) {await expect(rows(page).filter({has:page.getByText(name,{exact:true})}).filter({hasText:'上传完成'}).first()).toBeVisible();}
async function uploadHref(page,name=lastName.get(page)) {const items=(await api(page,'/api/v1/uploads?limit=100')).body.items;return `/api/v1/nodes/${items.find(u=>u.name===name&&u.state==='COMPLETED').result_node_id}/content`;}

async function api(page,path,method='GET',body,etag){
 return page.evaluate(async({path,method,body,etag})=>{
  const r=await fetch(path,{method,credentials:'same-origin',mode:'same-origin',referrerPolicy:'same-origin',headers:{...(method==='GET'?{}:{'X-ANOF-Request':'1'}),...(body===undefined?{}:{'Content-Type':'application/json'}),...(etag?{'If-Match':etag}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,etag:r.headers.get('etag'),body:r.status===204?null:await r.json()};
 },{path,method,body,etag});
}
async function open(page){await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();await expect(page.getByRole('heading',{name:'上传历史',exact:true})).toBeVisible();}
async function target(page){
 await closeDialogs(page);await page.locator('.sidebar').getByRole('menuitem',{name:'上传文件',exact:true}).click();
 await panel(page).getByRole('button',{name:'目标：个人空间',exact:true}).click();await expect(panel(page).getByRole('navigation',{name:'当前目标路径'})).toBeVisible();
}
async function enqueue(page,name,bytes){
 lastName.set(page,name);
 if(new URL(page.url()).hash!=='#/upload')await target(page);
 const uploadPage=panel(page);
 await expect(page.getByRole('heading',{name:'上传文件',exact:true})).toBeVisible();
 await uploadPage.getByLabel('选择上传文件').setInputFiles({name,mimeType:'application/octet-stream',buffer:bytes});
 await uploadPage.getByRole('button',{name:'确认上传',exact:true}).click();
 await page.locator('.sidebar').getByRole('menuitem',{name:'上传历史',exact:true}).click();
 await expect(page.getByRole('heading',{name:'上传历史',exact:true})).toBeVisible();
}
async function publish(page,name,bytes){await enqueue(page,name,bytes);await completed(page,name);}
async function allowance(page){
 const spaces=(await api(page,'/api/v1/spaces')).body.items;const space=spaces.find(s=>s.kind==='private');
 const q=await api(page,`/api/v1/admin/spaces/${space.id}/quota`);expect(q.status).toBe(200);
 expect((await api(page,`/api/v1/admin/spaces/${space.id}/quota`,'PUT',{limit:{bytes:'8388608',nodes:'100'}},q.etag)).status).toBe(200);return space;
}
async function downloaded(page,bytes,name){
 const next=page.waitForEvent('download');await closeDialogs(page);await rows(page).filter({has:page.getByText(name,{exact:true})}).getByRole('button',{name:'下载',exact:true}).click();const download=await next;await expect(page.locator('.el-notification').filter({hasText:'下载请求已交给浏览器'}).last()).toBeVisible();
 expect(await download.failure()).toBeNull();expect([name,name.replace(/[<>:"/\\|?*]/gu,'_')].includes(download.suggestedFilename())).toBe(true);const path=await download.path();const data=await readFile(path);expect(data.length).toBe(bytes.length);expect(digest(data)).toBe(digest(bytes));await download.delete();
}

test('real Worker zero and multi-chunk uploads, native Unicode HTML downloads and content protocol probes',async({page,site})=>{
 await login(page,site.origin);await allowance(page);await open(page);await target(page);
 const observed=[];page.on('request',r=>{if(r.method()==='PATCH')observed.push(r);});
 await publish(page,'空文件.txt',Buffer.alloc(0));const notice=page.locator('.el-notification').filter({hasText:'空文件.txt上传完成'});await expect(notice).toBeVisible();await expect(notice).toBeHidden({timeout:6000});expect(observed.length).toBe(0);await downloaded(page,Buffer.alloc(0),'空文件.txt');
 const emptyHref=await uploadHref(page);
 const emptyProbe=await page.evaluate(async href=>{const h=await fetch(href,{method:'HEAD'});const r=await fetch(href,{headers:{Range:'bytes=1-2'}});return [h.status,h.headers.get('content-length'),r.status,(await r.arrayBuffer()).byteLength];},emptyHref);expect(emptyProbe).toEqual([200,'0',200,0]);
 const bytes=Buffer.alloc(2*1024*1024+17,65);Buffer.from('<script>window.downloadExecuted=true</script>').copy(bytes);
 const name='资料 <img onerror=alert(1)>.html';await publish(page,name,bytes);expect(observed.length).toBe(3);
 for(const [i,r] of observed.entries()){const h=await r.allHeaders();expect(h['content-type']).toBe('application/offset+octet-stream');expect(h['content-length']).toBe(String(i===2?17:1048576));expect(h['transfer-encoding']).toBeUndefined();expect(h['upload-offset']).toBe(String(i*1048576));expect(h['x-anof-request']).toBe('1');}
 await downloaded(page,bytes,name);expect(await page.evaluate(()=>window.downloadExecuted===undefined)).toBe(true);expect(await panel(page).locator('img').count()).toBe(0);
 const href=await uploadHref(page);
 // 以下为通过真实 HTTPS 的内容协议探针，独立于上面的实际浏览器下载。
 const result=await page.evaluate(async href=>{
  const h=await fetch(href,{method:'HEAD'});const etag=h.headers.get('etag');
  const range=await fetch(href,{headers:{Range:'bytes=1-3','If-Range':etag}});
  const conditional=await fetch(href,{headers:{'If-None-Match':etag}});
  const mismatch=await fetch(href,{method:'HEAD',headers:{'If-Match':'"wrong"'}});
  const unsat=await fetch(href,{headers:{Range:'bytes=9999999-'}});
  const fallback=await fetch(href,{headers:{Range:'bytes=1-3','If-Range':'"wrong"'}});await fallback.body.cancel();
  return {head:h.status,length:h.headers.get('content-length'),headSize:(await h.arrayBuffer()).byteLength,etag,range:range.status,rangeLength:(await range.arrayBuffer()).byteLength,contentRange:range.headers.get('content-range'),conditional:conditional.status,mismatch:mismatch.status,unsat:unsat.status,fallback:fallback.status};
 },href);
 expect(result).toEqual({head:200,length:String(bytes.length),headSize:0,etag:`"sha256-${digest(bytes)}"`,range:206,rangeLength:3,contentRange:`bytes 1-3/${bytes.length}`,conditional:304,mismatch:412,unsat:416,fallback:200});
});

test('adaptive PATCH sizes grow after fast confirmations and preserve offsets and content',async({page,site})=>{
 await login(page,site.origin);await allowance(page);await open(page);await target(page);
 // 仅缩放页面单调时钟，稳定触发快速确认。真实 HTTPS 请求和下载不作性能测量。
 await page.evaluate(()=>{
  const now=performance.now.bind(performance), start=now();
  Object.defineProperty(performance,'now',{configurable:true,value:()=>start+(now()-start)/100});
 });
 const observed=[];page.on('request',r=>{if(r.method()==='PATCH')observed.push(r);});
 const mib=1024*1024, bytes=Buffer.alloc(6*mib+17,65), name='adaptive.bin';
 for(let i=0;i<=6;i++)bytes[i*mib]=i;
 await publish(page,name,bytes);
 const headers=await Promise.all(observed.map(r=>r.allHeaders()));
 expect(headers.map(h=>Number(h['content-length']))).toEqual([mib,mib,2*mib,2*mib,17]);
 expect(headers.map(h=>Number(h['upload-offset']))).toEqual([0,mib,2*mib,4*mib,6*mib]);
 await downloaded(page,bytes,name);
});

test('unknown PATCH persists responsibility; reload wrong-file rejection and explicit server-offset recovery publish once',async({page,site})=>{
 await countFileDigests(page);
 await page.addInitScript(()=>{const original=window.fetch;let lost=false;window.fetch=async(...args)=>{const response=await original(...args);if(!window.transferFaultOff&&!lost&&args[1]?.method==='PATCH'&&String(args[0]).includes('/uploads/')){lost=true;await response.arrayBuffer();throw new TypeError('Controlled PATCH response loss');}return response;};});
 await login(page,site.origin);await allowance(page);await open(page);await target(page);const bytes=Buffer.alloc(1048576+31,90);const name='recover.bin';
 await enqueue(page,name,bytes);
 await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');expect((await localRows(page))[0].confirmed_offset).toBe('1048576');
 let writes=0;page.on('request',r=>{if(['PATCH','POST','DELETE'].includes(r.method()))writes++;});
 await page.reload();await page.evaluate(()=>{window.transferFaultOff=true;});await rowAction(page,row(page,name),'继续上传');expect(writes).toBe(0);
 await page.getByRole('dialog',{name:'继续上传'}).getByLabel('重新选择原文件').setInputFiles({name,mimeType:'application/octet-stream',buffer:Buffer.alloc(bytes.length,89)});
 await page.getByRole('dialog',{name:'继续上传'}).getByRole('button',{name:'确认'}).click();await expect(notice(page, '摘要不同')).toContainText('摘要不同');expect(writes).toBe(0);
 await page.getByRole('dialog',{name:'继续上传'}).getByLabel('重新选择原文件').setInputFiles({name,mimeType:'application/octet-stream',buffer:bytes});
 await page.getByRole('dialog',{name:'继续上传'}).getByRole('button',{name:'确认'}).click();try { await completed(page); }
 catch { const status=await page.locator('.anof-notification').allTextContents().then(messages => messages.join(' '));const known=['请重新选择原文件。','重新选择的文件摘要不同，拒绝恢复。','HEAD 与 GET','操作结果未知'];test.info().annotations.push({type:'safe-failure',description:'Recovery diagnostic: '+(known.find(value=>status.includes(value))??'unclassified')+'; writes='+writes});throw Error('Recovery publication not observed'); }expect(writes).toBe(2);
 expect(await page.evaluate(()=>window.hashRuns)).toBe(2);
 await expect(page.getByRole('dialog',{name:'继续上传'})).toBeHidden();await downloaded(page,bytes,name);const uploads=await api(page,'/api/v1/uploads?limit=100');expect(uploads.body.items.length).toBe(1);expect(uploads.body.items[0].state).toBe('COMPLETED');
});

test('controlled lost create and complete responses reconcile without replay or duplicate publication',async({page,site})=>{
 await page.addInitScript(()=>{const original=window.fetch;const lost=new Set();window.fetch=async(...args)=>{const response=await original(...args);const path=String(args[0]),operation=window.lossOperation;if(operation&&!lost.has(operation)&&args[1]?.method==='POST'&&(operation==='create'?path==='/api/v1/uploads':path.endsWith('/complete'))){await response.arrayBuffer();lost.add(operation);window.lastDropped=operation;throw new TypeError('Controlled transfer response loss');}return response;};});
 await login(page,site.origin);await open(page);await target(page);
 for(const operation of ['create','complete']){
  await page.evaluate(operation=>{window.lossOperation=operation;},operation);
  let count=0;const listener=r=>{if(r.method()==='POST'&&(operation==='create'?r.url().endsWith('/uploads'):r.url().endsWith('/complete')))count++;};page.on('request',listener);
  const name=`unknown-${operation}.txt`,bytes=Buffer.from('bounded-content');await enqueue(page,name,bytes);
  await expect.poll(() => page.evaluate(() => window.lastDropped)).toBe(operation);
  await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');await expect(row(page,name)).toBeVisible();expect(count).toBe(1);
  if(operation==='create') {
   // The aggregate warning can overlap the first row while the outcome notice is open.
   const outcome=page.locator('.anof-notification').filter({hasText:/^操作结果未知。/});
   await outcome.locator('.el-notification__closeBtn').click();
   await expect(outcome).toBeHidden();
   await rowAction(page,row(page,name),'继续上传');
  }
  await completed(page);expect(count).toBe(1);page.off('request',listener);
 }
 const uploads=(await api(page,'/api/v1/uploads?limit=100')).body.items;expect(uploads.length).toBe(2);expect(uploads.every(u=>u.state==='COMPLETED')).toBe(true);
});

test('READY conflict needs explicit target decision; deleted result stays historical; server rejects wrong digest',async({page,site})=>{
 await login(page,site.origin);const space=await allowance(page);await open(page);await target(page);
 // Occupy the name after admission so this exercises publication rather than registration.
 const gate=Promise.withResolvers(), reached=Promise.withResolvers();
 await page.route('**/api/v1/uploads/*/complete',async route=>{reached.resolve();await gate.promise;await route.continue();},{times:1});
 await enqueue(page,'conflict.txt',Buffer.from('second'));
 await reached.promise;
 try {
  expect((await api(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name:'conflict.txt'})).status).toBe(201);
 } finally { gate.resolve(); }
 await expect(rows(page).filter({hasText:'conflict.txt'}).filter({hasText:'名称冲突'})).toBeVisible();
 await expect(notice(page,'文件 conflict.txt 名称冲突，请在上传面板中修改')).toBeVisible();
 const ready=row(page,'conflict.txt').filter({hasText:'名称冲突'});
 await expect(ready.locator('.el-link')).toHaveCount(0);
 await ready.getByRole('button',{name:'修改完成目标'}).click();await panel(page).getByLabel('名称',{exact:true}).fill('resolved.txt');await expect(panel(page).getByRole('navigation',{name:'当前目标路径'})).toBeVisible();await panel(page).getByRole('button',{name:'使用所选目录再次完成'}).click();lastName.set(page,'resolved.txt');
 await completed(page);
 const href=await uploadHref(page);const node=href.slice(0,-8);
 const n=await api(page,node);const trash=await api(page,node,'DELETE',undefined,n.etag);expect(trash.status).toBe(200);
 await row(page,'resolved.txt').getByRole('button',{name:'resolved.txt'}).click();
 const preview=page.locator('.preview-dialog');
 await expect(preview).toContainText('文件不存在或已失效');
 await preview.locator('.bar').getByRole('button',{name:'返回'}).click();
 await expect(preview).toHaveCount(0);
 await row(page,'resolved.txt').getByRole('button',{name:'下载'}).click();
 await expect(page.locator('.el-notification').filter({hasText:'请检查回收站'})).toBeVisible();
 const detail=await api(page,`/api/v1/trash/${trash.body.id}`);expect((await api(page,`/api/v1/trash/${trash.body.id}`,'DELETE',undefined,detail.etag)).status).toBe(204);
 await reloadHistory(page);await expect(row(page,'resolved.txt').getByRole('button',{name:'下载'})).toBeDisabled();expect((await api(page,'/api/v1/uploads?limit=100')).body.items.find(u=>u.name==='resolved.txt').result_deleted_at).toBeTruthy();
 await expect(row(page,'resolved.txt').locator('.el-link')).toHaveCount(0);
 const upload=await api(page,'/api/v1/uploads','POST',{client_upload_id:crypto.randomUUID(),space_id:space.id,parent_id:space.root_node_id,name:'bad-checksum.txt',length:'3',sha256:'0'.repeat(64)});expect(upload.status).toBe(201);
 expect(await page.evaluate(async id=>(await fetch(`/api/v1/uploads/${id}`,{method:'PATCH',headers:{'Content-Type':'application/offset+octet-stream','Upload-Offset':'0','X-ANOF-Request':'1'},body:new Blob(['abc'])})).status,upload.body.id)).toBe(204);
 expect((await api(page,`/api/v1/uploads/${upload.body.id}/complete`,'POST',{})).status).toBe(202);
 await expect.poll(async()=>(await api(page,`/api/v1/uploads/${upload.body.id}`)).body.state,{timeout:8000}).toBe('FAILED');
 expect((await api(page,`/api/v1/uploads/${upload.body.id}`)).body.last_error).toBe('CHECKSUM_MISMATCH');
});

async function localRows(page){return page.evaluate(()=>new Promise((resolve,reject)=>{const open=indexedDB.open('anof-transfers',1);open.onerror=()=>reject(Error('fixture database'));open.onsuccess=()=>{const db=open.result;const tx=db.transaction('records');const get=tx.objectStore('records').getAll();get.onsuccess=()=>resolve(get.result);tx.oncomplete=()=>db.close();};}));}

test('real cross-tab exclusion and unavailable Web Locks prohibit recovery writes',async({page,context,site})=>{
 await login(page,site.origin);await open(page);await target(page);await publish(page,'lock.txt',Buffer.from('lock'));
 const [saved]=await localRows(page);
 const historyRow=rows(page).filter({hasText:'lock.txt'});await historyRow.evaluate(row=>{row.dataset.retainedProbe='yes';});
 await historyRow.locator('.el-dropdown__caret-button').click();await expect(page.getByRole('menuitem',{name:'删除记录',exact:true})).toBeVisible();
 const refreshed=page.waitForResponse(r=>r.request().method()==='GET'&&r.url().includes('/api/v1/uploads?'));
 await page.evaluate(saved=>{const channel=new BroadcastChannel(`anof-uploads|${saved.instance_id}|${saved.user_id}`);channel.postMessage('changed');channel.close();},saved);await refreshed;
 await expect(historyRow).toHaveAttribute('data-retained-probe','yes');await expect(page.getByRole('menuitem',{name:'删除记录',exact:true})).toBeVisible();await page.keyboard.press('Escape');
 // 留下一个可恢复的 OPEN，再释放本页 File 所有权，模拟整页重载。
 await target(page);
 let aborted = 0;
 await page.route('**/api/v1/uploads/*', route => {
   if (route.request().method() !== 'PATCH') return route.continue();
   aborted++;
   return route.abort();
 });
 await enqueue(page,'locked-open.txt',Buffer.from('lock'));
 try {
   await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
 } catch (error) {
   const messages = (await page.locator('.anof-notification').allTextContents()).join(' ');
   const match = ['操作结果未知','无法读取','已暂停','上传完成','上传中断','上传失败','服务器响应','记录已满'].filter(t=>messages.includes(t));
   const record = (await localRows(page)).find(r=>r.name==='locked-open.txt');
   test.info().annotations.push({type:'safe-failure',description:`Recovery setup: interrupted=${aborted}, persisted=${record?.state ?? 'none'}, signals=${match.join(',')}`});
   throw error;
 }
 expect(aborted).toBe(1);
 const openRow=(await localRows(page)).find(r=>r.name==='locked-open.txt');
 await page.reload();
 const key=`anof-upload|${saved.origin}|${saved.instance_id}|${saved.user_id}|${openRow.client_upload_id}`;
 await page.evaluate(key=>new Promise(resolve=>{void navigator.locks.request(key,async()=>{resolve();await new Promise(done=>window.releaseTransferLock=done);});}),key);
 const other=await context.newPage();await other.goto(site.origin+'/#/transfers');
 let writes=0;other.on('request',r=>{if(['POST','PATCH','DELETE'].includes(r.method()))writes++;});
 await rowAction(other,row(other,'locked-open.txt'),'继续上传');
 const dialog=other.getByRole('dialog',{name:'继续上传'});
 await dialog.getByLabel('重新选择原文件').setInputFiles({name:'locked-open.txt',mimeType:'text/plain',buffer:Buffer.from('lock')});await dialog.getByRole('button',{name:'确认'}).click();
 await expect(notice(other, '另一标签页')).toContainText('另一标签页');expect(writes).toBe(0);await page.evaluate(()=>window.releaseTransferLock());
 const unsupported=await context.newPage();await unsupported.addInitScript(()=>Object.defineProperty(navigator,'locks',{configurable:true,value:undefined}));await unsupported.goto(site.origin+'/#/transfers');
 await expect(unsupported.locator('.el-notification').getByText('浏览器不支持 Web Locks，已禁用上传写入和恢复。',{exact:true})).toBeVisible();await expect(row(unsupported,'locked-open.txt').getByRole('button',{name:'继续上传'})).toBeDisabled();
});

test('IndexedDB failed insert and capacity block create; corruption is rejected without silent reset',async({page,site})=>{
 await login(page,site.origin);await open(page);await target(page);
 let creates=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/uploads'))creates++;});
 await page.evaluate(()=>{window.originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(){throw new DOMException('Controlled persistence failure','QuotaExceededError');};});
 await enqueue(page,'persist.txt',Buffer.from('abc'));await expect(notice(page, '存储')).toContainText('存储');expect(creates).toBe(0);
 await page.evaluate(()=>{IDBObjectStore.prototype.put=window.originalPut;});await expect(page.locator('.upload-panel')).toHaveCount(0);await publish(page,'persist.txt',Buffer.from('abc'));expect(creates).toBe(1);
 const [saved]=await localRows(page);
 await page.evaluate(saved=>new Promise((resolve,reject)=>{const open=indexedDB.open('anof-transfers',1);open.onsuccess=()=>{const db=open.result;const tx=db.transaction('records','readwrite');tx.objectStore('records').put({...saved,state:'UNCERTAIN'});for(let i=0;i<63;i++)tx.objectStore('records').put({...saved,client_upload_id:crypto.randomUUID(),upload_id:null,state:'UNCERTAIN'});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(Error('fixture capacity'));};}),saved);
 await enqueue(page,'full.txt',Buffer.from('abc'));await expect(notice(page, '记录已满')).toContainText('记录已满');expect(creates).toBe(1);expect((await localRows(page)).length).toBe(64);
 await page.evaluate(saved=>new Promise(resolve=>{const open=indexedDB.open('anof-transfers',1);open.onsuccess=()=>{const db=open.result;const tx=db.transaction('records','readwrite');tx.objectStore('records').put({...saved,record_version:2});tx.oncomplete=()=>{db.close();resolve();};};}),saved);
 await closeDialogs(page);await page.reload();await expect(panel(page)).toBeVisible();await expect(notice(page, '本地恢复记录不可用或损坏；不会清空或创建替代上传。')).toBeVisible();expect((await localRows(page)).length).toBe(64);
});

test('controlled Worker backpressure pauses and logout retires work without automatic resume',async({page,site})=>{
 await login(page,site.origin);await allowance(page);
 await page.evaluate(()=>{
  const NativeWorker=window.Worker;window.hashGate=true;window.workerRetirements=0;
  window.Worker=class extends NativeWorker{postMessage(message,...rest){if(window.hashGate&&message?.type==='ack'){window.hashWaiting=true;return;}super.postMessage(message,...rest);}terminate(){window.workerRetirements++;super.terminate();}};
 });
 await open(page);await target(page);await enqueue(page,'pause.bin',Buffer.alloc(1048576+1,1));let creates=0;
 page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/uploads'))creates++;});
 await expect.poll(()=>page.evaluate(()=>window.hashWaiting)).toBe(true);
 await expect(page.locator('.upload-panel')).toHaveCount(0);expect(creates).toBe(0);
 await page.getByRole('menuitem',{name:'退出登录',exact:true}).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');expect(creates).toBe(0);expect(await page.evaluate(()=>window.workerRetirements)).toBe(1);
 await expect(page.getByRole('button',{name:'重新核对身份'})).toBeHidden();await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
 await login(page,site.origin);await open(page);await expect.poll(()=>localRows(page)).toEqual([]);expect(creates).toBe(0);
});

test('unknown server cancel reconciles without replay and local deletion cannot cancel again',async({page,site})=>{
 await page.addInitScript(()=>{const original=window.fetch;window.fetch=async(...args)=>{if(args[1]?.method==='PATCH')throw new TypeError('Controlled unsent PATCH');if(args[1]?.method==='DELETE'&&String(args[0]).endsWith('/history'))throw new TypeError('Controlled history deletion failure');const response=await original(...args);if(args[1]?.method==='DELETE'&&String(args[0]).includes('/uploads/')){await response.arrayBuffer();throw new TypeError('Controlled cancel response loss');}return response;};});
 await login(page,site.origin);await open(page);await target(page);
 await enqueue(page,'cancel.txt',Buffer.from('cancel'));await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
 let deletes=0;page.on('request',r=>{if(r.method()==='DELETE')deletes++;});
 await rowAction(page,row(page,'cancel.txt'),'取消上传');await page.getByRole('dialog',{name:'取消上传',exact:true}).getByRole('button',{name:'确认',exact:true}).click();
 await expect(row(page,'cancel.txt')).toContainText('已取消');expect(deletes).toBe(1);
 await page.getByRole('button',{name:'移除：cancel.txt'}).click();await expect(page.locator('.upload-panel')).toHaveCount(0);expect(deletes).toBe(1);
 await closeDialogs(page);await page.getByRole('menuitem',{name:'刷新页面'}).click();await expect(panel(page).locator('.el-table__body-wrapper tr').filter({hasText:'cancel.txt'})).toBeVisible();
});

test('native download refuses another private identity and revoked Cookie; disable stops upload recovery',async({page,site})=>{
 await login(page,site.origin);await open(page);await target(page);await publish(page,'private.txt',Buffer.from('private'));
 const href=await uploadHref(page);
 const invite=(await api(page,'/api/v1/admin/invites','POST',{max_uses:1})).body.token;const password='transfer-member-password';site.secrets.push(invite,password);
 const member=(await api(page,'/api/v1/auth/register','POST',{login:'transfer_member',display_name:'Transfer Member',password,invite_token:invite,credential_mode:'cookie'})).body;
 const memberContext=await site.context();const other=await memberContext.newPage();await login(other,site.origin,'transfer_member',password);
 // 原生节点链接激活；拒绝响应本身不构成下载成功。
 let downloads=0;other.on('download',()=>downloads++);
 await other.evaluate(href=>{const a=document.createElement('a');a.href=href;a.textContent='Private content probe';a.id='private-probe';document.body.append(a);},href);
 const refused=other.waitForResponse(r=>r.url()===site.origin+href);await other.locator('#private-probe').click();expect((await refused).status()).toBe(404);expect(downloads).toBe(0);
 await other.addInitScript(()=>{const original=window.fetch;window.fetch=async(...args)=>{if(args[1]?.method==='PATCH')throw new TypeError('Controlled paused upload');return original(...args);};});
 await other.goto(site.origin+'/#/transfers');await target(other);
 await enqueue(other,'disabled.txt',Buffer.from('disable'));await expect(notice(other, '操作结果未知')).toContainText('操作结果未知');
 const detail=await api(page,`/api/v1/admin/users/${member.id}`);expect((await api(page,`/api/v1/admin/users/${member.id}`,'PATCH',{enabled:false},detail.etag)).status).toBe(200);
 await reloadHistory(other);await expect(other.getByRole('heading',{name:'登录',exact:true})).toBeVisible();await expect(panel(other)).toHaveCount(0);
 const old=(await page.context().cookies()).find(c=>c.name==='__Host-anof_session');await page.getByRole('menuitem',{name:'退出登录',exact:true}).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');await page.context().addCookies([old]);
 const revoked=page.waitForResponse(r=>r.url()===site.origin+href);await page.evaluate(href=>{const a=document.createElement('a');a.href=href;a.id='revoked-probe';a.textContent='Revoked probe';document.body.append(a);},href);await page.locator('#revoked-probe').click();expect((await revoked).status()).toBe(401);
});

test('IndexedDB capacity admission is atomic across two real tabs',async({page,context,site})=>{
 await login(page,site.origin);await open(page);await target(page);await publish(page,'seed.txt',Buffer.from('seed'));
 const [saved]=await localRows(page);
 await page.evaluate(saved=>new Promise(resolve=>{const open=indexedDB.open('anof-transfers',1);open.onsuccess=()=>{const db=open.result;const tx=db.transaction('records','readwrite');for(let i=0;i<63;i++)tx.objectStore('records').put({...saved,client_upload_id:crypto.randomUUID(),upload_id:null,state:'UNCERTAIN'});tx.oncomplete=()=>{db.close();resolve();};};}),saved);
 const other=await context.newPage();await other.goto(site.origin+'/#/transfers');await target(other);
 let release;
 const gate=new Promise(resolve=>release=resolve);
 await context.route('**/api/v1/uploads/*',async route=>{
  if(route.request().method()==='PATCH')await gate;
  await route.continue();
 });
 await enqueue(page,'race-a.txt',Buffer.from('a'));await enqueue(other,'race-b.txt',Buffer.from('b'));

 await expect.poll(async()=>[await page.locator('.anof-notification').allTextContents().then(messages => messages.join(' ')),await other.locator('.anof-notification').allTextContents().then(messages => messages.join(' '))].filter(s=>s.includes('记录已满')).length).toBe(1);
 release();
 await expect.poll(async()=>(await api(page,'/api/v1/uploads?limit=100')).body.items.filter(u=>u.state==='COMPLETED').length).toBe(2);
 expect((await localRows(page)).length).toBe(64);
});

test('controlled browser clock skew saves terminal records and inspection never renews local retention',async({page,site})=>{
 await page.addInitScript(()=>{
  const NativeDate=Date;window.clockOffset=300_000;
  window.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:[NativeDate.now()+window.clockOffset]));}static now(){return NativeDate.now()+window.clockOffset;}};
 });
 await login(page,site.origin);await open(page);await target(page);
 for(const [offset,name] of [[300_000,'ahead.txt'],[-300_000,'behind.txt']]){
  await page.evaluate(offset=>{window.clockOffset=offset;},offset);
  await publish(page,name,Buffer.alloc(0));
  const saved=(await localRows(page)).find(r=>r.name===name);expect(saved.state).toBe('COMPLETED');expect(saved.updated_at>=saved.created_at).toBe(true);
  const remote=(await api(page,`/api/v1/uploads/${saved.upload_id}`)).body;
  expect(Math.sign(Date.parse(saved.created_at)-Date.parse(remote.created_at))).toBe(Math.sign(offset));
  await page.evaluate(()=>{window.clockOffset+=86400000;});
  await rowAction(page,row(page,name),'删除记录');await page.getByRole('button',{name:'确认删除记录'}).click();await expect(row(page,name)).toHaveCount(0);
  expect((await localRows(page)).find(r=>r.name===name).updated_at).toBe(saved.updated_at);
 }
 await page.evaluate(()=>{window.clockOffset=8*86400000;});
 await reloadHistory(page);
 await expect.poll(()=>localRows(page)).toEqual([]);
 expect((await api(page,'/api/v1/uploads?limit=100')).body.items.length).toBe(0);
});

test('real IndexedDB rejects wrong keyPath, autoIncrement and missing stores without changing evidence',async({page:authenticated,site})=>{
 await login(authenticated,site.origin);const cookies=await authenticated.context().cookies();
 for(const kind of ['single','increment','missing','reordered']){
  const context=await site.context();await context.addCookies(cookies);const page=await context.newPage();await page.goto(site.origin+'/#/account');await expect(page.getByRole('heading',{name:'账户资料',exact:true})).toBeVisible();
  const snapshot=()=>page.evaluate(()=>new Promise((resolve,reject)=>{
   const request=indexedDB.open('anof-transfers',1);request.onerror=()=>reject(Error('fixture database'));
   request.onsuccess=()=>{const db=request.result;const name=db.objectStoreNames[0];const tx=db.transaction(name);const store=tx.objectStore(name);const get=store.getAll();const keys=store.getAllKeys();tx.oncomplete=()=>{resolve({names:Array.from(db.objectStoreNames),keyPath:store.keyPath,autoIncrement:store.autoIncrement,rows:get.result,keys:keys.result});db.close();};};
  }));
  await page.evaluate(kind=>new Promise((resolve,reject)=>{
   const request=indexedDB.open('anof-transfers',1);request.onerror=()=>reject(Error('fixture schema'));
   request.onupgradeneeded=()=>{const options=kind==='increment'?{autoIncrement:true}:kind==='reordered'?{keyPath:['user_id','origin','instance_id','client_upload_id']}:{keyPath:'client_upload_id'};
    request.result.createObjectStore(kind==='missing'?'evidence':'records',options).put({client_upload_id:'fixture',origin:'origin',instance_id:'instance',user_id:'user',marker:'preserve'});};
   request.onsuccess=()=>{request.result.close();resolve();};
  }),kind);
  const before=await snapshot();let writes=0;page.on('request',r=>{if(['POST','PATCH','DELETE'].includes(r.method()))writes++;});
  await open(page);
  await expect(notice(page, '本地恢复记录不可用或损坏；不会清空或创建替代上传。')).toBeVisible();
  await target(page);
  await enqueue(page,'blocked.txt',Buffer.alloc(0));
  await expect(page.locator('.el-notification').filter({hasText:'本地恢复库结构无效。'})).toBeVisible();await expect(page.locator('.upload-panel')).toHaveCount(0);expect(writes).toBe(0);
  expect(await snapshot()).toEqual(before);await page.close();
 }
});


test('upload panel survives SPA navigation and collapse; close hides only, logout dismissal keeps work',async({page,site},info)=>{
 // 受控 fetch 闸门：保留真实 Worker、服务器及分块，仅延迟首次 PATCH 的发送。
 await page.addInitScript(()=>{
  const original=window.fetch;window.patchWaiting=false;window.patchAborted=false;
  window.fetch=async(...args)=>{
   if(args[1]?.method==='PATCH'&&!window.patchWaiting){
    window.patchWaiting=true;
    await new Promise((resolve,reject)=>{window.releasePatch=resolve;args[1].signal.addEventListener('abort',()=>{window.patchAborted=true;reject(new DOMException('Stopped','AbortError'));},{once:true});});
   }
   return original(...args);
  };
 });
 await login(page,site.origin);await allowance(page);await open(page);await target(page);
 await panel(page).getByLabel('选择上传文件').setInputFiles([
  {name:'navigation-a.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(1024,1)},
  {name:'navigation-b.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(512,2)},
 ]);
 await panel(page).getByRole('button',{name:'确认上传'}).click();

 await expect.poll(()=>page.evaluate(()=>window.patchWaiting)).toBe(true);
 const floating=page.getByRole('complementary',{name:'上传悬浮面板'});
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();await expect(panel(page)).toHaveCount(0);
 await expect(floating.getByText('navigation-a.bin',{exact:true})).toBeVisible();
 await floating.getByRole('button',{name:/收起上传进度/}).click();await expect(floating.locator('ul')).toHaveCount(0);
 await page.getByRole('menuitem',{name:'个人中心',exact:true}).click();
 await page.getByRole('menuitem',{name:'退出登录',exact:true}).click();await page.getByRole('dialog',{name:'退出登录'}).getByRole('button',{name:'取消',exact:true}).click();
 expect(await page.evaluate(()=>window.patchAborted)).toBe(false);
 // beforeunload 的受控事件仅证明提示条件，不宣称真实最后标签关闭已验收。
 expect(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;})).toBe(true);
 await floating.getByRole('button',{name:'关闭上传面板'}).click();await expect(floating).toHaveCount(0);
 await page.getByRole('button',{name:'显示上传面板'}).click();
 await floating.getByRole('button',{name:/展开上传进度/}).focus();await page.keyboard.press('Enter');
 await page.screenshot({animations:'disabled',path:info.outputPath('upload-panel.png')});
 await page.evaluate(()=>window.releasePatch());
 await expect(floating.getByText('上传进度 2/2',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.patchAborted)).toBe(false);
 expect(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;})).toBe(false);
 const uploads=(await api(page,'/api/v1/uploads?limit=100')).body.items;
 expect(uploads.length).toBe(2);expect(uploads.every(u=>u.state==='COMPLETED')).toBe(true);
});

test('panel pause and explicit cancellation preserve server responsibility and require confirmation',async({page,site})=>{
 await page.addInitScript(()=>{const original=window.fetch;window.fetch=async(...args)=>{if(args[1]?.method==='PATCH')throw new TypeError('Controlled unsent PATCH');return original(...args);};});
 await login(page,site.origin);await open(page);await target(page);await enqueue(page,'panel-cancel.txt',Buffer.from('abc'));
 await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
 await page.getByRole('menuitem',{name:'个人中心',exact:true}).click();
 const floating=page.getByRole('complementary',{name:'上传悬浮面板'});const deletes=[];
 page.on('request',r=>{if(r.method()==='DELETE'&&r.url().includes('/uploads/'))deletes.push(r.url().endsWith('/history')?'history':'cancel');});
 await floating.getByRole('button',{name:'移除：panel-cancel.txt',exact:true}).click();await page.getByRole('button',{name:'取消',exact:true}).click();expect(deletes).toEqual([]);
 await floating.getByRole('button',{name:'移除：panel-cancel.txt',exact:true}).click();await page.getByRole('dialog',{name:'取消上传',exact:true}).getByRole('button',{name:'确认',exact:true}).click();
 await expect(floating.getByText('panel-cancel.txt',{exact:true})).toHaveCount(0);expect(deletes).toEqual(['cancel','history']);
 expect((await api(page,'/api/v1/uploads?limit=100')).body.items).toEqual([]);const cancelled=(await localRows(page))[0];expect(cancelled.state).toBe('CANCELLED');expect((await api(page,`/api/v1/uploads/${cancelled.upload_id}`)).status).toBe(404);
 await page.evaluate(()=>{window.Worker=class{postMessage(){} terminate(){}};});await open(page);await target(page);await enqueue(page,'queued-only.txt',Buffer.from('queued'));
 await expect(floating).toHaveCount(0);await expect(row(page,'queued-only.txt')).toHaveCount(0);expect(deletes).toEqual(['cancel','history']);
});

test('self deletion releases a retained upload and revokes two independent member sessions',async({page,site})=>{
 await login(page,site.origin);
 const token=(await api(page,'/api/v1/admin/invites','POST',{max_uses:1})).body.token;
 const password='member-deletion-fixture';
 site.secrets.push(token,password);
 const member=(await api(page,'/api/v1/auth/register','POST',{login:'self_delete',display_name:'Self delete',password,invite_token:token,credential_mode:'cookie'})).body;
 const first=await (await site.context()).newPage(), second=await (await site.context()).newPage();
 await login(first,site.origin,'self_delete',password);
 await login(second,site.origin,'self_delete',password);
 // Registration and two logins use this member's authentication burst. One token refills in 12 seconds.
 const nextVerification = performance.now() + 13_000;
 await first.route('**/api/v1/uploads/*',async route=>{
   if(route.request().method()==='PATCH') await route.abort('failed'); else await route.continue();
 });
 await open(first);await target(first);await enqueue(first,'delete-pending.txt',Buffer.from('pending'));
 await expect(notice(first,'操作结果未知')).toBeVisible();
 await first.getByRole('menuitem',{name:'个人中心',exact:true}).click();
 const writes=[], statuses=[];
 first.on('response',r=>{if(r.url().endsWith('/users/me/deletion'))statuses.push(r.status());});
 first.on('request',r=>{if(!['GET','HEAD'].includes(r.method()))writes.push(new URL(r.url()).pathname);});
 await first.getByRole('button',{name:'永久注销账户',exact:true}).click();
 const confirm=first.getByRole('dialog',{name:'永久注销账户'});
 await confirm.getByLabel('当前密码',{exact:true}).fill(password);
 await new Promise(resolve => setTimeout(resolve, Math.max(0, nextVerification - performance.now())));
 await confirm.getByRole('button',{name:'确认注销'}).click();
 try { await expect(first).toHaveURL(site.origin+'/#/login'); }
 catch(error) {
   test.info().annotations.push({type:'safe-failure',description:'Self deletion diagnostic: writes='+writes.length+'; statuses='+statuses.join(',')+'; route='+new URL(first.url()).hash});
   throw error;
 }
 await expect(first.locator('.upload-panel')).toHaveCount(0);
 expect((await api(second,'/api/v1/users/me')).status).toBe(401);
 await second.reload();
 await expect(second.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
 expect((await api(page,'/api/v1/admin/user-deletions')).body.items.some(t=>t.user_id===member.id)).toBe(true);
 expect(writes).toEqual(['/api/v1/users/me/deletion']);
});

test('instance budget rejects only the second file despite available private quota', async ({page,site}) => {
    await login(page,site.origin);
    await allowance(page);
    const path = '/api/v1/admin/storage';
    const storage = await api(page,path);
    expect((await api(page,path,'PUT',{content_budget_bytes:'5'},storage.etag)).status).toBe(200);
    await open(page);
    await target(page);
    const rejected = page.waitForResponse(r => r.url().endsWith('/uploads') && r.status()===409);
    await page.getByLabel('选择上传文件').setInputFiles(['first.txt','second.txt'].map(name => ({
        name,mimeType:'text/plain',buffer:Buffer.from('abc')
    })));
    await page.getByRole('button',{name:'确认上传',exact:true}).click();
    expect(await (await rejected).text()).toContain('STORAGE_BUDGET_EXCEEDED');
    await expect(page.locator('.el-notification').filter({hasText:'second.txt'})).toContainText('实例存储预算不足');
    await expect(page.locator('.upload-panel li')).toHaveCount(1);
    await expect(page.locator('.upload-panel li')).toContainText('first.txt');
    await page.locator('.sidebar').getByRole('menuitem',{name:'上传历史',exact:true}).click();
    await completed(page,'first.txt');
    await expect(rows(page)).toHaveCount(1);
});

test('paused uploads resume after reload and a new login, closing the dialog before sending PATCH', async ({page, context, site}) => {
  await countFileDigests(context);
  await context.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      if (args[1]?.method === 'PATCH' && String(args[0]).includes('/uploads/')) {
        await new Promise(resolve => { window.releasePatch = resolve; });
      }
      if (args[1]?.method === 'HEAD' && window.holdCheck) {
        window.holdCheck = false;
        const reply = await fetch(...args);
        await new Promise(resolve => { window.releaseCheck = resolve; });
        return reply;
      }
      return fetch(...args);
    };
  });
  await login(page,site.origin);
  await allowance(page);
  await open(page);
  const bytes = Buffer.alloc(1048576 + 31, 72);
  for (const name of ['reload.bin', 'relogin.bin']) {
    await page.evaluate(() => { delete window.releasePatch; });
    await enqueue(page, name, bytes);
    await page.waitForFunction(() => !!window.releasePatch);
    await page.getByRole('button', {name:'暂停：' + name, exact:true}).click();
    await page.evaluate(() => window.releasePatch());
    await expect.poll(async () => (await localRows(page)).find(r => r.name === name)?.confirmed_offset).toBe('1048576');
    if (name === 'reload.bin') {
      await page.reload();
    } else {
      await page.getByRole('menuitem',{name:'退出登录',exact:true}).click();
      await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
      await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
      await page.close();
      page = await context.newPage();
      await login(page,site.origin);
      await open(page);
    }
    const dialog = page.getByRole('dialog', {name:'继续上传'});
    const picker = dialog.getByLabel('重新选择原文件');
    const confirm = dialog.getByRole('button', {name:'确认', exact:true});
    await rowAction(page, row(page,name), '继续上传');
    await picker.setInputFiles({name,mimeType:'application/octet-stream',buffer:bytes});
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await expect(dialog).toHaveCount(0);
    await rowAction(page, row(page,name), '继续上传');
    await expect(confirm).toBeDisabled();
    await picker.setInputFiles({name,mimeType:'application/octet-stream',buffer:bytes});
    if (name === 'reload.bin') {
      await page.evaluate(() => { window.holdCheck = true; });
      await confirm.click();
      await page.waitForFunction(() => !!window.releaseCheck);
      await expect(dialog).toContainText('正在核对服务器上传状态');
      await expect(picker).toBeDisabled();
      await expect(confirm).toBeDisabled();
      await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(notice(page, '服务器响应超时')).toBeVisible({timeout:15000});
      await expect(confirm).toBeEnabled();
      await expect(dialog).toContainText(name);
    }
    await confirm.click();
    await page.waitForFunction(() => !!window.releasePatch);
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.hashRuns)).toBe(1);
    await page.evaluate(() => window.releaseCheck?.());
    await page.evaluate(() => window.releasePatch());
    await completed(page, name);
    await downloaded(page, bytes, name);
  }
  expect((await api(page,'/api/v1/uploads?limit=100')).body.items).toHaveLength(2);
});

test.describe('record capacity',()=>{
 test.use({admissionLimit:'records'});
 test('deleting a terminal upload releases a record slot and admits the waiting file',async({page,site})=>{
  await login(page,site.origin);await open(page);await target(page);
  await publish(page,'first.txt',Buffer.from('first'));
  const first=(await api(page,'/api/v1/uploads?limit=100')).body.items[0];
  await enqueue(page,'second.txt',Buffer.from('second'));
  await expect(page.locator('.upload-panel li').filter({hasText:'second.txt'})).toContainText('待登记');
  await rowAction(page,row(page,'first.txt'),'删除记录');
  await page.getByRole('button',{name:'确认删除记录'}).click();
  await completed(page,'second.txt');
  expect((await api(page,'/api/v1/uploads?limit=100')).body.items.map(u=>u.name)).toEqual(['second.txt']);
  expect((await api(page,'/api/v1/nodes/'+first.result_node_id)).status).toBe(200);
  expect((await api(page,'/api/v1/users/me/upload-capacity')).body.record_count).toBe('1');
 });
});

test('registration conflicts stay local while a sibling hits READY and another file completes',async({page,site})=>{
 await countFileDigests(page);
 await login(page,site.origin);
 const space=await allowance(page);
 const occupy=async name=>expect((await api(page,'/api/v1/nodes','POST',{
  space_id:space.id,parent_id:space.root_node_id,name
 })).status).toBe(201);
 await occupy('rename.txt');
 await occupy('remove.txt');
 await open(page);
 await target(page);
 const keys=[], writes=[];
 page.on('request',r=>{
  if(r.method()==='POST' && r.url().endsWith('/uploads'))keys.push(r.postDataJSON().client_upload_id);
  if(['DELETE','PATCH'].includes(r.method()))writes.push(r.method());
 });
 const gate=Promise.withResolvers(), reached=Promise.withResolvers();
 await page.route('**/api/v1/uploads/*/complete',async route=>{
  reached.resolve();await gate.promise;await route.continue();
 },{times:1});
 const names=['rename.txt','remove.txt','late.txt','ok.txt'];
 await page.getByLabel('选择上传文件').setInputFiles(names.map(name=>({name,mimeType:'text/plain',buffer:Buffer.from(name)})));
 await page.getByRole('button',{name:'确认上传'}).click();
 await reached.promise;
 try {await occupy('late.txt');}finally{gate.resolve();}
 await open(page);
 await completed(page,'ok.txt');
 await expect(row(page,'late.txt')).toContainText('名称冲突');
 await expect(rows(page)).toHaveCount(2);
 const floating=page.locator('.upload-panel');
 await expect(floating.locator('li').filter({hasText:'名称冲突'})).toHaveCount(3);
 await floating.getByRole('button',{name:'取消：remove.txt'}).click();
 await expect(floating).not.toContainText('remove.txt');
 expect(writes).toEqual(['PATCH','PATCH']);
 const change=async (before,after)=>{
  await floating.getByRole('button',{name:'修改目标：'+before}).click();
  const dialog=page.getByRole('dialog',{name:'修改目标'});
  await expect(dialog.getByRole('navigation',{name:'当前目标路径'})).toBeVisible();
  await expect(dialog.getByLabel('名称',{exact:true})).toHaveValue(before);
  await dialog.getByLabel('名称',{exact:true}).fill(after);
  await dialog.getByRole('button',{name:'确认',exact:true}).click();
  await completed(page,after);
 };
 await change('late.txt','published.txt');
 expect(writes).toHaveLength(2);
 await change('rename.txt','registered.txt');
 expect(writes).toEqual(['PATCH','PATCH','PATCH']);
 expect(keys.length).toBe(5);
 expect(new Set(keys).size).toBe(5);
 expect(await page.evaluate(()=>window.hashRuns)).toBe(4);
 await expect(rows(page)).toHaveCount(3);
});
