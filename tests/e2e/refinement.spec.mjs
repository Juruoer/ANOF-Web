import {test,expect,login} from './fixture.mjs';
import {rowAction} from './actions.mjs';

test('server admission precedes payload; priority, page-wide pause and resume share panel commands',async({page,context,site},info)=>{
 await page.setViewportSize({width:1440,height:900});
 await page.addInitScript(()=>{
  const original=fetch;window.uploadNames={};window.pendingNames=[];window.createdNames=[];window.releasePayloads=false;
  window.fetch=async(...args)=>{
   const method=args[1]?.method,path=String(args[0]);
   if(method==='PATCH'&&path.includes('/uploads/')){
    const name=window.uploadNames[path.split('/').at(-1)];window.pendingNames.push(name);
    if(!window.releasePayloads)await new Promise((resolve,reject)=>{window.releasePayload=resolve;args[1].signal.addEventListener('abort',()=>reject(new DOMException('Stopped','AbortError')),{once:true});});
   }
   const response=await original(...args);
   if(method==='HEAD'&&window.uploadNames[path.split('/').at(-1)]==='priority.txt')window.priorityChecked=true;
   // Force a chunk boundary for the tiny first file without aborting its PATCH.
   if(method!=='HEAD'&&path.includes('/uploads/')&&window.uploadNames[path.split('/').at(-1)]==='first.txt'&&response.status===200&&(!method||method==='GET'))
    return new Response(JSON.stringify({...await response.json(),max_patch_bytes:2}),{headers:{'Content-Type':'application/json'}});
   if(path.endsWith("/users/me/upload-concurrency")&&response.ok)return new Response(JSON.stringify({...await response.json(),override:1,effective:1}),{headers:{'Content-Type':'application/json',etag:response.headers.get('etag')??''}});
   if(method==='POST'&&path==='/api/v1/uploads'&&response.ok){const u=await response.clone().json();window.uploadNames[u.id]=u.name;window.createdNames.push(u.name);}
   return response;
  };
 });
 await login(page,site.origin);await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();await page.locator('.sidebar').getByRole('menuitem',{name:'上传文件',exact:true}).click();
 await page.getByRole('button',{name:'目标：个人空间'}).click();await page.getByLabel('选择上传文件').setInputFiles(['first.txt','priority.txt'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('small')})));
 await page.getByRole('button',{name:'确认上传'}).click();await expect.poll(()=>page.evaluate(()=>window.pendingNames)).toEqual(['first.txt']);await expect.poll(()=>page.evaluate(()=>window.createdNames)).toEqual(['first.txt','priority.txt']);
 await page.locator('.sidebar').getByRole('menuitem',{name:'上传历史',exact:true}).click();const rows=page.locator('.transfers .el-table__body-wrapper tr');
 await expect(rows).toHaveCount(2);await expect(rows.filter({hasText:'priority.txt'})).toContainText('等待上传');
 const other=await context.newPage();await other.goto(site.origin+'/#/transfers');await expect(other.locator('.transfers .el-table__body-wrapper tr')).toHaveCount(2);await expect(other.getByRole('button',{name:'继续上传',exact:true}).first()).toBeDisabled();await other.close();
 await page.evaluate(()=>{window.priorityChecked=false;});
 await rowAction(page,rows.filter({hasText:'priority.txt'}),'优先上传');
 await expect(page.locator('.upload-panel li strong').first()).toHaveText('priority.txt');
 await expect(rows.filter({hasText:'priority.txt'}).getByRole('button',{name:'优先上传',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'优先上传：priority.txt'})).toHaveCount(0);
 await expect.poll(()=>page.evaluate(()=>window.priorityChecked)).toBe(true);
 await page.evaluate(()=>window.releasePayload());
 await expect.poll(()=>page.evaluate(()=>window.pendingNames)).toEqual(['first.txt','priority.txt']);await expect(rows.filter({hasText:'first.txt'})).toContainText('等待上传');
 await page.getByRole('button',{name:'全部暂停',exact:true}).click();await page.getByRole('button',{name:'确认操作'}).click();await expect(rows.filter({hasText:'已暂停'})).toHaveCount(2);
 await page.evaluate(()=>window.releasePayload());
 expect(await page.evaluate(()=>window.pendingNames.length)).toBe(2);await page.screenshot({animations:'disabled',path:info.outputPath('paused-history.png')});
 await page.evaluate(()=>{window.releasePayloads=true;});await page.getByRole('button',{name:'全部开始',exact:true}).click();await page.getByRole('button',{name:'确认操作'}).click();await expect(rows.filter({hasText:'上传完成'})).toHaveCount(2);
 expect(await page.evaluate(()=>window.createdNames.length)).toBe(2);
});

test('user batch disable skips administrator and summarizes selected accounts',async({page,site})=>{
 await login(page,site.origin);
 const inviteSecret=await page.evaluate(async()=>{const headers={'Content-Type':'application/json','X-ANOF-Request':'1'};const invite=await(await fetch('/api/v1/admin/invites',{method:'POST',headers,body:'{}'})).json();const response=await fetch('/api/v1/auth/register',{method:'POST',headers,body:JSON.stringify({login:'batch_member',display_name:'Batch Member',password:'batch-password-123',invite_token:invite.token,credential_mode:'cookie'})});if(!response.ok)throw Error('Registration fixture failed');return invite.token;});
 site.secrets.push('batch-password-123',inviteSecret);await page.locator('.sidebar .el-sub-menu__title', {hasText:'管理员管理'}).click();
  await page.getByRole('menuitem',{name:'用户管理',exact:true}).click();
 const table=page.locator('.admin .el-table');await expect(table.locator('.el-table__body-wrapper tr')).toHaveCount(2);await table.locator('.el-table__header-wrapper').getByRole('checkbox').check();await page.getByRole('button',{name:'禁用所选用户'}).click();
 const disabled=page.waitForResponse(r=>r.url().endsWith('/admin/users/batch/disable'));
 await page.getByRole('button',{name:'确认禁用用户',exact:true}).click();
 expect((await (await disabled).json()).items.map(i=>i.outcome)).toEqual(['SUCCEEDED']);
 await expect(page.locator('.el-notification').last()).toContainText('无法禁用管理员');await expect(table.locator('.el-table__body-wrapper tr').filter({hasText:'batch_member'})).toContainText('已禁用');await expect(table.locator('.el-table__body-wrapper tr').filter({hasText:'administrator'})).toContainText('已启用');
});

test('eighteen files receive confirmed history and panel entries as upload slots become available',async({page,site})=>{
 const creates=[],events=[];
 page.on('response',r=>{
  if(r.url().endsWith('/api/v1/uploads')&&r.request().method()==='POST'){creates.push(r.status());events.push('create');}
  if(r.request().method()==='PATCH')events.push('patch');
 });
 await login(page,site.origin);await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 await page.getByRole('button',{name:'上传到当前目录'}).click();
 const files=Array.from({length:18},(_,i)=>({name:`batch-${i}.md`,mimeType:'text/plain',buffer:Buffer.from('small')}));
 await page.getByLabel('选择上传文件').setInputFiles(files);
 await page.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'确认',exact:true}).click();
 await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();
 const rows=page.locator('.transfers .el-table__body-wrapper tr');
 for(const [index,file] of files.entries()){
  try { await expect(rows.filter({hasText:file.name})).toContainText('上传完成'); }
  catch(error){
   const counts=await page.evaluate(async()=>{
    const data=await (await fetch('/api/v1/uploads?limit=100')).json();
    const tasks=data.items??[];
    return {total:tasks.length,completed:tasks.filter(u=>u.state==='COMPLETED').length,
      invalidTimes:tasks.filter(u=>u.last_progress_at<u.created_at||u.terminal_at&&u.terminal_at<u.created_at).length,
      paused:[...document.querySelectorAll('.upload-panel li')].filter(li=>li.textContent.includes('已暂停')).length};
   }).catch(()=>null);
   test.info().annotations.push({type:'safe-failure',description:'Upload diagnostic: '+JSON.stringify({index,creates,patches:events.filter(e=>e==='patch').length,counts})});
   throw error;
  }
 }
 await expect(page.locator('.upload-panel header')).toContainText('18/18');
 expect(creates).toHaveLength(18);expect(creates.every(s=>s===201||s===202)).toBe(true);
 expect(events.indexOf('patch')).toBeGreaterThan(0);
 await page.getByRole('button',{name:'移除：batch-0.md',exact:true}).click();
 await expect(rows).toHaveCount(18);await expect(page.locator('.upload-panel li')).toHaveCount(17);
 await expect(page.getByRole('button',{name:'恢复未确认任务'})).toHaveCount(0);
});

test('panel waits for admission and arbitrates cancellation when publication wins the confirmation race',async({page,site})=>{
 await page.addInitScript(()=>{
  const original=fetch;
  window.fetch=async(...args)=>{
   if(args[1]?.method==='POST'&&String(args[0])==='/api/v1/uploads')await new Promise(resolve=>window.allowCreate=resolve);
   if(args[1]?.method==='PATCH')await new Promise(resolve=>window.allowPatch=resolve);
   return original(...args);
  };
 });
 await login(page,site.origin);await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
 await page.getByRole('button',{name:'上传到当前目录'}).click();
 await page.getByLabel('选择上传文件').setInputFiles({name:'race.md',mimeType:'text/plain',buffer:Buffer.from('race')});
 await page.getByRole('dialog',{name:'上传文件'}).getByRole('button',{name:'确认',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>typeof window.allowCreate)).toBe('function');
 await expect(page.locator('.upload-panel')).toHaveCount(0);
 await page.evaluate(()=>window.allowCreate());
 await expect.poll(()=>page.evaluate(()=>typeof window.allowPatch)).toBe('function');
 const remove=page.getByRole('button',{name:'移除：race.md'});
 await expect(remove).toBeEnabled();await remove.click();
 const writes=[];page.on('request',r=>{if(['DELETE','PUT'].includes(r.method()))writes.push(r.method());});
 await page.evaluate(()=>window.allowPatch());await expect(page.locator('.upload-panel header')).toContainText('1/1');
 await page.getByRole('dialog',{name:'取消上传',exact:true}).getByRole('button',{name:'确认',exact:true}).click();
 await expect(page.locator('.el-notification').filter({hasText:'任务已结束（COMPLETED）'})).toBeVisible();
 await remove.click();await expect(page.locator('.upload-panel')).toHaveCount(0);
 await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();
 await expect(page.locator('.transfers .el-table__body-wrapper tr')).toContainText('上传完成');
 expect(writes).toEqual([]);
});

test('controlled capacity defers two files; independent PATCH slots refill across SPA navigation',async({page,site})=>{
 await page.addInitScript(()=>{
  const original=fetch;
  window.started=[];
  const gate=new Promise(resolve=>{window.allowBodies=resolve;});
  window.fetch=async(path,init)=>{
   if(init?.method==='PATCH'&&String(path).includes('/uploads/')){
    window.started.push(path);
    await gate;
   }
   const response=await original(path,init);
   if(String(path).endsWith('/users/me/upload-capacity')&&response.ok){
    return new Response(JSON.stringify({...await response.json(),max_active_uploads_per_user:2}),{headers:{'Content-Type':'application/json',etag:response.headers.get('etag')??''}});
   }
   return response;
  };
 });
 await login(page,site.origin);
 await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();
 await page.locator('.sidebar').getByRole('menuitem',{name:'上传文件',exact:true}).click();
 await page.getByRole('button',{name:'目标：个人空间'}).click();
 const files=['one.txt','two.txt','three.txt','four.txt'].map(name=>({name,mimeType:'text/plain',buffer:Buffer.from('abc')}));
 await page.getByLabel('选择上传文件').setInputFiles(files);
 await page.getByRole('button',{name:'确认上传'}).click();
 await expect.poll(()=>page.evaluate(()=>new Set(window.started).size)).toBe(2);
 await page.locator('.sidebar').getByRole('menuitem',{name:'上传历史',exact:true}).click();
 const rows=page.locator('.transfers .el-table__body-wrapper tr');
 await expect(rows).toHaveCount(2);
 await expect(page.locator('.upload-panel li').filter({hasText:'待登记'})).toHaveCount(2);
 await page.getByRole('button',{name:'移除：four.txt'}).click();
 await expect(page.locator('.upload-panel li')).toHaveCount(3);
 await page.evaluate(()=>window.allowBodies());
 await expect(rows.filter({hasText:'上传完成'})).toHaveCount(3);
 await expect(page.locator('.upload-panel header')).toContainText('3/3');
 expect(await page.evaluate(()=>window.started.length)).toBe(3);
});
