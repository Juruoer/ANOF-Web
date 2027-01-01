import {countFileDigests,rowAction,closeDialogs} from './actions.mjs';
import {test,expect,login, notice } from './fixture.mjs';

async function request(page,path,method='GET',body){
 return page.evaluate(async({path,method,body})=>{
  const response=await fetch(path,{method,headers:{'Content-Type':'application/json','X-ANOF-Request':'1'},...(body?{body:JSON.stringify(body)}:{})});
  if(!response.ok)throw Error('Desktop fixture request failed');return response.json();
 },{path,method,body});
}

test('desktop registration reports all local requirements together without sending invalid registration',async({page,site},info)=>{
 await page.setViewportSize({width:1440,height:900});
 await page.goto(site.origin+'/#/login');await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
 await page.screenshot({animations:'disabled',path:info.outputPath('login.png')});
 await page.getByRole('link',{name:'前往注册',exact:true}).click();
 let writes=0;page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/auth/register'))writes++;});
 await page.getByLabel('登录名',{exact:true}).fill('1invalid');await page.getByLabel('显示名称',{exact:true}).fill('中'.repeat(43));
 await page.getByLabel('邀请码',{exact:true}).fill('invalid');await page.getByLabel('密码',{exact:true}).fill('短');
 await page.getByRole('button',{name:'注册',exact:true}).click();
 const validation = notice(page, '请检查以下内容');
 for (const part of ['登录名须为', '显示名称须为', '密码须为', '请输入完整邀请码', '两次密码不一致']) await expect(validation).toContainText(part);
 expect(writes).toBe(0);
 await expect(page.getByRole('button',{name:'注册',exact:true})).toBeFocused();
 await expect(page.getByText('密码须为 8–64 位，仅含英文字母、数字及 .:@$!%*#_-~?&^。',{exact:true}).first()).toBeVisible();
});

test('desktop file selection, ancestor navigation, partial batch outcomes, capacity and CSP',async({page,site},info)=>{
 await page.setViewportSize({width:1440,height:900});
 await page.addInitScript(()=>{window.desktopCsp=[];document.addEventListener('securitypolicyviolation',event=>{window.desktopCsp.push(event.violatedDirective);});});
 await page.addInitScript(()=>{
   const original=window.fetch;
   window.fetch=async(path,options)=>{
     const betaId=window.batchFaultTarget;
     if(!betaId||path!=='/api/v1/nodes/batch/trash')return original(path,options);
     const body=JSON.parse(options.body);
     body.items.find(i=>i.node_id===betaId).if_match='"node-'+betaId+'-999"';
     const response=await original(path,{...options,body:JSON.stringify(body)});
     const reply=await response.json();
     const second=reply.items.find(i=>i.id===betaId);
     if(second.code!=='PRECONDITION_FAILED')throw Error('Controlled condition was not rejected');
     second.outcome='UNKNOWN';second.code='COMMIT_OUTCOME_UNKNOWN';
     return new Response(JSON.stringify(reply),{status:200,headers:{'Content-Type':'application/json'}});
   };
 });
 await login(page,site.origin);
 const space=(await request(page,'/api/v1/spaces')).items.find(s=>s.kind==='private');
 const make=(name,parent=space.root_node_id)=>request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:parent,name});
 const alpha=await make('Alpha'),beta=await make('Beta');await make('Nested',alpha.id);
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 const drive=page.locator('.drive'),rows=drive.locator('.el-table__body-wrapper tr');
 await expect(rows).toHaveCount(2);
 await page.screenshot({animations:'disabled',path:info.outputPath('selection-before.png')});
 const all=drive.locator('.el-table__header-wrapper').getByRole('checkbox');
 await rows.filter({hasText:'Alpha'}).getByRole('checkbox').check();
 expect(await all.evaluate(input=>input.indeterminate)).toBe(true);
 await all.check();await expect(drive.getByText('已选 2 项（仅当前页）',{exact:true})).toBeVisible();
 await rows.filter({has:page.getByText('Alpha',{exact:true})}).getByRole('button',{name:'打开目录'}).click();
 await expect(drive.getByText('已选 0 项（仅当前页）',{exact:true})).toBeVisible();
 await rows.filter({has:page.getByText('Nested',{exact:true})}).getByRole('button',{name:'打开目录'}).click();
 await drive.getByRole('navigation',{name:'目录路径'}).getByRole('button',{name:'个人空间',exact:true}).click();
 await expect(rows).toHaveCount(2);
 const directory = drive.getByRole('group', {name:'当前目录', exact:true});
 await expect(directory.getByRole('navigation', {name:'目录路径'})).toBeVisible();
 for (const name of ['重命名当前目录','移动当前目录','将当前目录移入回收站'])
   await expect(directory.getByRole('button', {name, exact:true})).toHaveCount(0);
 await page.screenshot({animations:'disabled',path:info.outputPath('files.png')});
 expect(await page.evaluate(()=>getComputedStyle(document.querySelector('.workspace-content')).overflowY==='visible'&&document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 let batches=0, singleDeletes=0;
 page.on('request',r=>{if(r.method()==='DELETE'&&r.url().includes('/nodes/'))singleDeletes++;});
 // Keep both writes inside the trusted browser. Give Beta a stale condition, then mask its refusal.
 page.on('request',r=>{if(r.url().endsWith('/nodes/batch/trash')&&r.method()==='POST')batches++;});
 await page.evaluate(id=>{window.batchFaultTarget=id;},beta.id);
 await all.check();await drive.getByRole('button',{name:'将所选项移入回收站'}).click();await drive.getByRole('button',{name:'确认批量移入回收站'}).click();
 const results=page.locator('.el-notification').last();await expect(results).toContainText('移入回收站：成功 1 项，结果未知 1 项');await expect(results).toContainText('Beta：操作结果未知');expect(batches).toBe(1);expect(singleDeletes).toBe(0);
 await expect(rows).toHaveCount(1);await expect(drive.getByText('已选 0 项（仅当前页）',{exact:true})).toBeVisible();
 await page.getByRole('menuitem',{name:'个人中心',exact:true}).click();await page.getByRole('menuitem',{name:'容量使用',exact:true}).click();
 await expect(page.getByRole('article',{name:'个人空间',exact:true})).toBeVisible();await expect(page.getByText('上传预留',{exact:true}).first()).toBeVisible();
 await page.screenshot({animations:'disabled',path:info.outputPath('capacity.png')});
 expect(await page.evaluate(()=>window.desktopCsp)).toEqual([]);
});

test('desktop long filenames support keyboard selection, explicit batch move and upload destination handoff',async({page,site},info)=>{
 await page.setViewportSize({width:1280,height:800});await login(page,site.origin);
 const space=(await request(page,'/api/v1/spaces')).items.find(s=>s.kind==='private');
 const name='长文件夹'.repeat(19);
 for(const label of [name,'Target'])await request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name:label});
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 const drive=page.locator('.drive');const check=drive.locator('.el-table__body-wrapper tr').filter({hasText:name}).getByRole('checkbox');await check.focus();await check.press('Space');await expect(check).toBeChecked();
 await expect(drive.getByText(name,{exact:true})).toHaveText(name);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({animations:'disabled',path:info.outputPath('long-name.png')});
 await drive.getByRole('button',{name:'移动所选项',exact:true}).click();await drive.getByRole('button',{name:'目标：个人空间'}).click();
 await drive.getByRole('dialog').getByRole('button',{name:'Target',exact:true}).click();await expect(drive.getByRole('navigation',{name:'当前目标路径'})).toContainText('Target');
 const moved=page.waitForResponse(r=>r.url().endsWith('/nodes/batch/move'));
 await drive.getByRole('button',{name:'移动到所选目录'}).click();
 expect((await (await moved).json()).items.map(i=>i.outcome)).toEqual(['SUCCEEDED']);
 await expect(page.locator('.el-notification').last()).toContainText('移动到所选目录：成功 1 项');
 const target=drive.locator('.el-table__body-wrapper tr').filter({has:page.getByText('Target',{exact:true})});await target.getByRole('button',{name:'打开目录'}).click();await expect(drive.getByText(name,{exact:true})).toBeVisible();
 await drive.getByRole('button',{name:'上传到当前目录',exact:true}).click();await expect(page.getByRole('dialog',{name:'上传文件',exact:true})).toContainText('上传位置：Target');
 await page.getByLabel('选择上传文件').setInputFiles({name:'queued.txt',mimeType:'text/plain',buffer:Buffer.from('small')});await page.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'确认',exact:true}).click();await expect(page.locator('.upload-panel').getByText('queued.txt',{exact:true})).toBeVisible();
 await expect(page.locator('.drive')).toBeVisible();
});

test('same-page retained file resumes after unknown PATCH and terminal history is deleted without deleting content',async({page,site})=>{
 await countFileDigests(page);
 await page.addInitScript(()=>{const original=fetch;let lost=false;window.fetch=async(...args)=>{const response=await original(...args);if(!lost&&args[1]?.method==='PATCH'){lost=true;await response.arrayBuffer();throw new TypeError('Controlled committed response loss');}return response;};});
 await login(page,site.origin);await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 await page.getByRole('button',{name:'上传到当前目录'}).click();await page.getByLabel('选择上传文件').setInputFiles({name:'retained.txt',mimeType:'text/plain',buffer:Buffer.from('retained-data')});await page.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'确认',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'上传文件'})).toHaveCount(0);
 await expect(page.locator('.upload-panel').getByRole('button',{name:'继续：retained.txt'})).toBeVisible();
 await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();
 await rowAction(page,page.locator('.transfers .el-table__body-wrapper tr').filter({hasText:'retained.txt'}),'继续上传');
 await expect(page.locator('.transfers .el-table__body-wrapper tr').filter({hasText:'retained.txt'})).toContainText('上传完成');await closeDialogs(page);expect(await page.evaluate(()=>window.hashRuns)).toBe(1);
 const history=await request(page,'/api/v1/uploads?limit=100');const upload=history.items[0];expect(upload.state).toBe('COMPLETED');
 await page.getByRole('menuitem',{name:'刷新页面'}).click();const row=page.locator('.transfers .el-table__body-wrapper tr').filter({hasText:'retained.txt'});
 await rowAction(page,row,'删除记录');await page.getByRole('button',{name:'确认删除记录'}).click();await expect(row).toHaveCount(0);
 expect(await page.evaluate(async id=>(await fetch('/api/v1/uploads/'+id)).status,upload.id)).toBe(404);
 expect((await request(page,'/api/v1/users/me/upload-capacity')).record_count).toBe('0');
 expect((await request(page,'/api/v1/uploads?client_upload_id='+upload.client_upload_id)).items).toEqual([]);
 expect((await request(page,`/api/v1/nodes/${upload.result_node_id}`)).name).toBe('retained.txt');
 expect(await page.evaluate(async id=>(await fetch('/api/v1/nodes/'+id+'/content')).text(),upload.result_node_id)).toBe('retained-data');
});

test('historical restore recreates old ancestors after rename; path columns are display only',async({page,site})=>{
 await login(page,site.origin);const space=(await request(page,'/api/v1/spaces')).items.find(s=>s.kind==='private');
 const folder=await request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name:'Original'});
 const child=await request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:folder.id,name:'Child'});
 await page.evaluate(async({folder,child})=>{for(const [id,method,body] of [[child.id,'DELETE',undefined],[folder.id,'PATCH',{name:'Renamed'}]]){const get=await fetch(`/api/v1/nodes/${id}`);const response=await fetch(`/api/v1/nodes/${id}`,{method,headers:{'X-ANOF-Request':'1','Content-Type':'application/json','If-Match':get.headers.get('etag')},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok)throw Error('Restore fixture');}},{folder,child});
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();await page.locator('.sidebar').getByRole('menuitem',{name:'个人回收站',exact:true}).click();
 const row=page.locator('.drive .el-table__body-wrapper tr').filter({hasText:'Child'});await expect(row).toContainText('/Original/Child');
 await row.getByRole('button',{name:'恢复到原位置',exact:true}).click();await page.getByRole('button',{name:'确认恢复',exact:true}).click();await expect(notice(page, '条目已恢复')).toContainText('条目已恢复');
 const restored=await request(page,`/api/v1/nodes/${child.id}`);expect(restored.parent_id===folder.id).toBe(false);expect((await request(page,`/api/v1/nodes/${restored.parent_id}`)).name).toBe('Original');
});

test('teleported menus recheck identity admission and dialogs close outside without retaining file choices',async({page,site},info)=>{
 await page.setViewportSize({width:1440,height:900});await login(page,site.origin);
 const space=(await request(page,'/api/v1/spaces')).items.find(s=>s.kind==='private');
 const folder=await request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name:'Menu target'});
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 const row=page.locator('.drive .el-table__body-wrapper tr').filter({hasText:'Menu target'});await expect(row).toBeVisible();
 await row.locator('.el-dropdown__caret-button').focus();await page.keyboard.press('Enter');
 const rename=page.getByRole('menuitem',{name:'重命名',exact:true});await expect(rename).toBeVisible();
 expect(await rename.evaluate(element=>{const r=element.getBoundingClientRect();return element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
 await page.screenshot({animations:'disabled',path:info.outputPath('row-menu.png')});
 let release;const gate=new Promise(resolve=>{release=resolve;});let pending=false,writes=0;
 await page.route('**/api/v1/users/me',async route=>{if(route.request().method()==='GET'){pending=true;await gate;}await route.continue();});
 page.on('request',r=>{if(['PATCH','POST','DELETE'].includes(r.method()))writes++;});
 // Controlled lifecycle event; this does not establish real desktop tab switching.
 await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));});
 await expect.poll(()=>pending).toBe(true);await rename.click();await expect(page.getByRole('dialog')).toHaveCount(0);expect(writes).toBe(0);
 const checked=page.waitForResponse(r=>r.url().endsWith('/api/v1/users/me')&&r.request().method()==='GET');release();await checked;
 await page.unroute('**/api/v1/users/me');
 await expect.poll(async()=>page.locator('[aria-busy="true"]').count()).toBe(0);
 await page.locator('.drive').getByRole('button',{name:'上传到当前目录'}).click();
 const modal=page.getByRole('dialog',{name:'上传文件',exact:true});
 const name='long-name-'.repeat(12)+'.txt';
 await modal.getByLabel('选择上传文件').setInputFiles(Array.from({length:16},(_,i)=>({name:`${i}-${name}`,mimeType:'text/plain',buffer:Buffer.from('small')})));
 const list=modal.getByRole('list',{name:'本次选择的文件'});await expect(list.locator('li')).toHaveCount(16);
 expect(await list.evaluate(element=>element.scrollHeight>element.clientHeight&&getComputedStyle(element).overflowY==='auto')).toBe(true);
 await expect(modal.getByLabel(`上传名称：0-${name}`)).toHaveValue(`0-${name}`);
 await page.screenshot({animations:'disabled',path:info.outputPath('upload-dialog.png')});
 await page.locator('.el-overlay-dialog:visible').click({position:{x:10,y:10}});await expect(modal).toBeHidden();expect(writes).toBe(0);
 await page.locator('.drive').getByRole('button',{name:'上传到当前目录'}).click();await expect(modal.getByRole('list',{name:'本次选择的文件'}).locator('li')).toHaveCount(0);await closeDialogs(page);
 expect((await request(page,`/api/v1/nodes/${folder.id}`)).name).toBe('Menu target');
});

test('selected trash entries restore to the original directory or purge through the batch endpoints',async({page,site})=>{
 await login(page,site.origin);
 const space=(await request(page,'/api/v1/spaces')).items.find(s=>s.kind==='private');
 for(const name of ['restore-me','purge-me']) await request(page,'/api/v1/nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name});
 await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 const drive=page.locator('.drive');
 await drive.locator('.el-table__header-wrapper').getByRole('checkbox').check();
 await drive.getByRole('button',{name:'将所选项移入回收站'}).click();
 const trashed=page.waitForResponse(r=>r.url().endsWith('/nodes/batch/trash'));
 await drive.getByRole('button',{name:'确认批量移入回收站'}).click();
 expect((await (await trashed).json()).items.map(i=>i.outcome)).toEqual(['SUCCEEDED','SUCCEEDED']);
 await page.getByRole('menuitem',{name:'个人回收站',exact:true}).click();
 for(const [name,action,confirm,path] of [['restore-me','恢复所选项','确认恢复','restore'],['purge-me','永久删除所选项','确认永久删除','purge']]){
   const row=drive.locator('.el-table__body-wrapper tr').filter({has:page.getByText(name,{exact:true})});
   await row.getByRole('checkbox').check();
   await drive.getByRole('button',{name:action,exact:true}).click();
   const reply=page.waitForResponse(r=>r.url().endsWith('/trash/batch/'+path));
   await drive.getByRole('dialog').getByRole('button',{name:confirm,exact:true}).click();
   expect((await (await reply).json()).items.map(i=>i.outcome)).toEqual(['SUCCEEDED']);
   await expect(row).toHaveCount(0);
 }
 expect((await request(page,'/api/v1/nodes/'+space.root_node_id+'/children')).items.map(n=>n.name)).toEqual(['restore-me']);
});
