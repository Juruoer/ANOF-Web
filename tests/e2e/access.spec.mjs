import {movieContainer,publishFiles} from './preview-data.mjs';
import {release} from 'node:os';
import {readFile} from 'node:fs/promises';
import {test,expect,login,notice} from './fixture.mjs';

test.use({transferDownloads:true});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const name='sample.txt', bytes=Buffer.from('sample file for guest download');
const password='guest-test-pass';
async function request(page,path,method='GET',body,etag,status=200){
  const result=await page.evaluate(async({path,method,body,etag})=>{
    const response=await fetch('/api/v1/'+path,{method,mode:'same-origin',referrerPolicy:'same-origin',
      headers:{...(method==='GET'?{}:{'X-ANOF-Request':'1'}),...(etag?{'If-Match':etag}:{}),
        ...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:response.status===204?null:await response.json(),etag:response.headers.get('etag')};
  },{path,method,body,etag});
  if(result.status!==status){
    const resource=path.split('/')[0];
    const group=['auth','admin','users','spaces','nodes','uploads','shares'].includes(resource)?resource:'other';
    test.info().annotations.push({type:'safe-failure',description:`Access fixture: ${group} ${method}, expected=${status}, observed=${result.status}`});
  }
  expect(result.status).toBe(status);
  return result;
}
async function setup(page,site){
  await login(page,site.origin);
  const space=(await request(page,'spaces')).body.items.find(s=>s.kind==='private');
  async function directory(title,parent=space.root_node_id){
    return (await request(page,'nodes','POST',{name:title,space_id:space.id,parent_id:parent},undefined,201)).body.id;
  }
  async function create(node,protectedLink=false){
    const {body}=await request(page,'shares','POST',{node_id:node,client_share_id:crypto.randomUUID(),
      ...(protectedLink?{password}:{})},undefined,201);
    site.secrets.push(body.token,password);
    const clean=site.origin+'/#/shared/'+body.share.id;
    return {created:Date.parse(body.share.created_at),protectedLink,id:body.share.id,url:clean+'.'+body.token,clean};
  }
  return {space,directory,create};
}
async function upload(page,space){
  const nodes=await publishFiles(page,space,{[name]:bytes});
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await expect(page.locator('.drive').getByText(name,{exact:true})).toBeVisible();
  return nodes[name];
}
// ANOF checks creation time on exchange and each child read. On the WSL test host
// a rollback of almost 10 s was observed between these requests. Age only the fixture,
// within the existing test deadline, without replaying a request or changing the clock.
const minimumAge = /microsoft/i.test(release()) ? 10_000 : 0;
async function waitForShare(page,link){
  while(Date.now()<link.created+minimumAge) await page.waitForTimeout(200);
}
async function enter(page,link){
  await waitForShare(page,link);
  page.on('response', r=>{
    if (r.status()>=400 && r.url().includes('/api/v1/shared/') && r.url().includes('/children?')) {
      test.info().annotations.push({type:'safe-failure',description:'Share children: '+r.status()+'; age (ms): '+(Date.now()-link.created)});
    }
  });
  const exchange=page.waitForResponse(r=>r.url().endsWith('/shared/'+link.id+'/access'));
  await page.goto(link.url);
  const response=await exchange;
  expect(page.url()===link.clean).toBe(true);
  const headers=await response.request().allHeaders();
  expect(headers.origin===new URL(link.clean).origin&&headers['x-anof-request']==='1'&&
    !headers['x-anof-share']&&(!headers.referer||headers.referer===headers.origin+'/')).toBe(true);
  if (response.status() !== (link.protectedLink ? 403 : 200)) {
    const code=(await response.json().catch(()=>null))?.error?.code;
    const category=['NOT_FOUND','RATE_LIMITED','SESSION_LIMIT_REACHED','TEMPORARILY_UNAVAILABLE',
      'SHARE_PASSWORD_REQUIRED','INVALID_ARGUMENT','INTERNAL_ERROR','UNAUTHENTICATED'].includes(code)?code:'other';
    test.info().annotations.push({type:'safe-failure',description:'Share access: '+response.status()+' '+category+'; age (ms): '+(Date.now()-link.created)+'; token matches: '+(response.request().postDataJSON().token===link.url.split('.').at(-1))});
  }
  return response.status();
}
async function download(page){
  const result=page.waitForEvent('download');
  await button(page,'下载').click();
  const file=await result;
  expect(file.suggestedFilename()).toBe(name);
  expect((await readFile(await file.path())).equals(bytes)).toBe(true);
  await file.delete();
}
test('guest password retry, clean URL, reload, native file download and revoked ranges',async({page,site})=>{
  const {space,create}=await setup(page,site);
  const node=await upload(page,space);
  const link=await create(node,true);
  const member=await page.context().newPage();
  expect(await enter(member,link)).toBe(403);
  await expect(member.getByText('Administrator 已登录')).toBeVisible();
  await expect(member.getByText('来自 A*** 的分享')).toBeVisible();
  await member.getByLabel('访问密码',{exact:true}).fill(password);
  await button(member,'访问分享').click();
  await expect(member.getByRole('heading',{name})).toBeVisible();
  await member.close();
  const guest=await (await site.context()).newPage();
  let me=0,exchanges=0;
  guest.on('request',r=>{
    if(r.url().endsWith('/users/me'))me++;
    if(r.url().endsWith('/access'))exchanges++;
  });
  expect(await enter(guest,link)).toBe(403);
  const input=guest.getByLabel('访问密码',{exact:true});
  const source=guest.getByText('来自 A*** 的分享');
  await expect(source).toBeVisible();
  await input.fill('wrong-pass');
  await button(guest,'访问分享').click();
  await expect(notice(guest,'访问密码错误')).toBeVisible();
  await expect(source).toBeVisible();
  await input.fill(password);
  await button(guest,'访问分享').click();
  await expect(guest.getByText('匿名访问')).toBeVisible();
  await expect(source).toBeVisible();
  await guest.reload();
  await expect(source).toBeVisible();
  await expect(guest.getByRole('heading',{name})).toBeVisible();
  expect([me,exchanges]).toEqual([2,3]);
  await download(guest);
  const path='/api/v1/shared/'+link.id+'/nodes/'+node+'/content';
  const probe=()=>guest.evaluate(async path=>{
    const statuses=[];
    for(const opts of [{method:'HEAD'},{headers:{Range:'bytes=2-4'}},{}]){
      const r=await fetch(path,opts);
      statuses.push(r.status);
      await r.arrayBuffer();
    }
    return statuses;
  },path);
  expect(await probe()).toEqual([200,206,200]);
  await request(page,'shares/'+link.id+'/revoke','POST',undefined,undefined,204);
  expect(await probe()).toEqual([404,404,404]);
  await button(guest,'下载').click();
  await expect(guest.locator('main').getByRole('alert')).toContainText('完整分享链接');
  await expect(source).toHaveCount(0);
});

test('member and anonymous visitors keep separate scoped cookies across links, history and a server restart',async({page,site,context})=>{
  const {directory,create}=await setup(page,site);
  const first=await create(await directory('First')), second=await create(await directory('Second'));
  const member=await context.newPage();
  expect(await enter(member,first)).toBe(200);
  await expect(member.getByText('Administrator 已登录')).toBeVisible();
  const visitor=await site.context(), guest=await visitor.newPage();
  expect(await enter(guest,first)).toBe(200);
  await expect(guest.getByText('First',{exact:true})).toBeVisible();
  await expect(guest.getByText('来自 A*** 的分享')).toBeVisible();
  const me=await request(page,'users/me');
  await request(page,'users/me','PATCH',{display_name:'😀Owner'},me.etag);
  expect(await enter(guest,second)).toBe(200);
  await expect(guest.getByText('来自 😀*** 的分享')).toBeVisible();
  await expect(guest.getByText('来自 A*** 的分享')).toHaveCount(0);
  await expect(guest.getByText('Second',{exact:true})).toBeVisible();
  const cookies=(await visitor.cookies()).filter(c=>c.name==='__Secure-anof_share');
  expect(cookies.length===2&&[first,second].every(link=>cookies.some(c=>c.path==='/api/v1/shared/'+link.id&&c.secure&&c.httpOnly&&c.sameSite==='Strict'))).toBe(true);
  site.secrets.push(...cookies.map(c=>c.value));
  await guest.goBack();
  await expect(guest.getByText('First',{exact:true})).toBeVisible();
  expect(guest.url()===first.clean).toBe(true);
  await expect(guest.getByText('来自 😀*** 的分享')).toBeVisible();
  await site.restart();
  await guest.reload();
  await expect(guest.locator('main').getByRole('alert')).toContainText('完整分享链接');
  expect(await enter(guest,first)).toBe(200);
  await expect(guest.getByText('First',{exact:true})).toBeVisible();
});

test('guest follows directory breadcrumbs and loses access to moved content',async({page,site})=>{
  const {space,directory,create}=await setup(page,site);
  const node=await upload(page,space);
  const folder=await directory('Parent'), child=await directory('Child',folder);
  async function move(parent){
    const path='nodes/'+node;
    await request(page,path,'PATCH',{name,parent_id:parent},(await request(page,path)).etag);
  }
  await move(child);
  const link=await create(folder);
  const guest=await (await site.context()).newPage();
  expect(await enter(guest,link)).toBe(200);
  await button(guest,'打开目录').click();
  await download(guest);
  await button(guest,'Parent').click();
  await button(guest,'打开目录').click();
  await expect(button(guest,'下载')).toBeVisible();
  await move(space.root_node_id);
  await button(guest,'下载').click();
  await expect(guest.locator('main').getByRole('alert')).toContainText('分享范围');
});

test('guest paginates a real directory and discards its cursor on descent and ascent',async({page,site})=>{
  const {space,directory,create}=await setup(page,site);
  const path='admin/spaces/'+space.id+'/quota';
  await request(page,path,'PUT',{limit:{bytes:'1048576',nodes:'300'}},(await request(page,path)).etag);
  const folder=await directory('Paged');
  for(let i=0;i<=100;i++) await directory('entry-'+String(i).padStart(3,'0'),folder);
  const link=await create(folder);
  const guest=await (await site.context()).newPage();
  expect(await enter(guest,link)).toBe(200);
  const rows=guest.locator('.el-table__body-wrapper tr');
  await expect(rows).toHaveCount(100);
  await expect(rows.first()).toContainText('entry-000');
  await button(guest,'下一页').click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('entry-100');
  await button(guest,'上一页').click();
  await expect(rows).toHaveCount(100);
  await button(guest,'下一页').click();
  await expect(rows).toHaveCount(1);
  await button(guest,'打开目录').click();
  await expect(guest.getByText('目录为空。')).toBeVisible();
  await expect(button(guest,'上一页')).toBeDisabled();
  await button(guest,'Paged').click();
  await expect(rows).toHaveCount(100);
  await expect(button(guest,'上一页')).toBeDisabled();
});

test('guest navigation leaves an ongoing upload intact and cannot restore an uncertain logout',async({page,site})=>{
  await page.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async(...args)=>{
      if(args[1]?.method==='PATCH') await new Promise(resolve=>{window.sendChunk=resolve;});
      return original(...args);
    };
  });
  const {directory,create}=await setup(page,site);
  const link=await create(await directory('Guest'));
  await waitForShare(page,link);
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await button(page,'上传到当前目录').click();
  await page.getByLabel('选择上传文件').setInputFiles({name,mimeType:'text/plain',buffer:bytes});
  await button(page.getByRole('dialog'),'确认').click();
  await page.waitForFunction(()=>!!window.sendChunk);
  expect(await enter(page,link)).toBe(200);
  await expect(page.getByText('Administrator 已登录')).toBeVisible();
  // Publication may be accepted with 202. Wait for the actual terminal observation.
  const done=page.waitForResponse(async r=>r.status()===200 && r.request().method()!=='HEAD' &&
    /\/uploads\/[a-f0-9-]{36}(\/complete)?$/.test(r.url()) && (await r.json()).state==='COMPLETED');
  await page.evaluate(()=>window.sendChunk());
  await done;
  await page.getByRole('link',{name:'进入我的云盘'}).click();
  await expect(page.locator('.drive').getByText(name,{exact:true})).toBeVisible();
  await page.route('**/api/v1/auth/session',route=>route.abort());
  await page.getByRole('menuitem',{name:'退出登录'}).click();
  await button(page,'确认退出登录').click();
  await expect(notice(page,'未确认服务端撤销')).toBeVisible();
  let reads=0;
  page.on('request',r=>{if(r.url().endsWith('/users/me'))reads++;});
  expect(await enter(page,link)).toBe(200);
  await expect(page.getByText('Administrator 已登录')).toHaveCount(0);
  await page.getByRole('link',{name:'进入我的云盘'}).click();
  await expect(button(page,'重新核对身份')).toBeVisible();
  await expect(page.locator('.drive')).toHaveCount(0);
  expect(reads).toBe(0);
});

const saveLabel='保存到我的云盘';
const saveTop=page=>button(page.locator('.path'),saveLabel);
const saveBatch=page=>button(page.locator('.selection-toolbar'),saveLabel);
const sharedRow=(page,label)=>page.locator('.el-table__body-wrapper tr').filter({has:page.getByText(label,{exact:true})});
async function confirmSave(page,target){
  const dialog=page.getByRole('dialog',{name:saveLabel});
  await expect(dialog.getByRole('navigation',{name:'当前目标路径'})).toContainText('个人空间');
  await expect(dialog.getByText('公共空间')).toHaveCount(0);
  if(target) await button(dialog,target).click();
  await button(dialog,'确认').click();
  await expect(dialog).toHaveCount(0);
}
async function children(page,parent){
  return (await request(page,'nodes/'+parent+'/children?limit=100')).body;
}

test('share save after login in another tab keeps the current subtree and guest download skips directories',async({page,site})=>{
  const {space,directory,create}=await setup(page,site);
  const node=await upload(page,space);
  const folder=await directory('Container'),child=await directory('Branch',folder);
  await directory('Empty',child);
  const item='nodes/'+node;
  await request(page,item,'PATCH',{name,parent_id:child},(await request(page,item)).etag);
  const link=await create(folder,true);
  const visitor=await site.context(),guest=await visitor.newPage();
  let posts=0,exchanges=0;
  guest.on('request',r=>{
    if(r.url().endsWith('/save'))posts++;
    if(r.url().endsWith('/access'))exchanges++;
  });
  expect(await enter(guest,link)).toBe(403);
  await guest.getByLabel('访问密码',{exact:true}).fill(password);
  await button(guest,'访问分享').click();
  await button(guest,'打开目录').click();
  await sharedRow(guest,'Empty').getByRole('checkbox').check();
  await button(guest,'下载所选文件').click();
  await expect(notice(guest,'没有可下载的文件')).toBeVisible();
  await sharedRow(guest,name).getByRole('checkbox').check();
  await button(guest,'下载所选文件').click();
  const download=guest.waitForEvent('download');
  await button(guest,'确认下载').click();
  const file=await download;
  expect((await readFile(await file.path())).equals(bytes)).toBe(true);
  await file.delete();
  await saveBatch(guest).click();
  const opened=visitor.waitForEvent('page');
  await button(guest,'前往登录').click();
  const tab=await opened;
  await tab.waitForURL(site.origin+'/#/login');
  await login(tab,site.origin);
  // Controlled return to the share tab; real desktop tab switching is a manual check.
  await guest.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(guest.getByText('Administrator 已登录')).toBeVisible();
  await expect(sharedRow(guest,name)).toBeVisible();
  expect([posts,exchanges]).toEqual([0,2]);
  await saveTop(guest).click();
  await confirmSave(guest);
  await expect(notice(guest,'保存到我的云盘：成功 1 项')).toBeVisible();
  expect(posts).toBe(1);
  const copy=(await children(tab,space.root_node_id)).items.find(n=>n.name==='Branch');
  expect(copy.id).not.toBe(child);
  await request(page,'shares/'+link.id+'/revoke','POST',undefined,undefined,204);
  const copied=(await children(tab,copy.id)).items;
  expect(copied.map(n=>n.name).sort()).toEqual(['Empty',name]);
  expect((await children(tab,copied.find(n=>n.name==='Empty').id)).items).toHaveLength(0);
});

test('share save keeps rejected selections and reconciles a dropped real response without replay',async({page,site,context})=>{
  const {directory,create}=await setup(page,site);
  const folder=await directory('Source'),target=await directory('Target');
  await directory('Existing',folder);
  await directory('New',folder);
  await directory('Existing',target);
  const link=await create(folder);
  const member=await context.newPage();
  // Let the browser use its own private CA and Cookies, then discard the committed reply.
  await member.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async(...args)=>{
      const response=await original(...args);
      if(window.dropSave && response.url.endsWith('/save') && response.status===200) {
        await response.arrayBuffer();
        throw new TypeError('Dropped save receipt');
      }
      return response;
    };
  });
  expect(await enter(member,link)).toBe(200);
  for(const label of ['Existing','New']) await sharedRow(member,label).getByRole('checkbox').check();
  await saveBatch(member).click();
  await confirmSave(member,'Target');
  await expect(notice(member,'成功 1 项，拒绝 1 项')).toContainText('同名');
  await expect(sharedRow(member,'New').getByRole('checkbox')).not.toBeChecked();
  await expect(sharedRow(member,'Existing').getByRole('checkbox')).toBeChecked();
  const other=await directory('Other');
  let posts=0,reads=0;
  await member.evaluate(()=>{window.dropSave=true;});
  member.on('request',r=>{
    if(r.url().endsWith('/save'))posts++;
    if(posts&&r.url().includes('/nodes/'+other+'/children'))reads++;
  });
  await button(sharedRow(member,'Existing'),saveLabel).click();
  await confirmSave(member,'Other');
  await expect(notice(member,'保存结果未知')).toBeVisible();
  expect((await children(page,other)).items.map(n=>n.name)).toEqual(['Existing']);
  expect([posts,reads]).toEqual([1,1]);
});

test('share save copies a full paginated directory without enumerating its later pages',async({page,site,context})=>{
  const {space,directory,create}=await setup(page,site);
  const path='admin/spaces/'+space.id+'/quota';
  await request(page,path,'PUT',{limit:{bytes:'1048576',nodes:'300'}},(await request(page,path)).etag);
  const folder=await directory('Full'),target=await directory('Copies');
  for(let i=0;i<101;i++) await directory('entry-'+i,folder);
  const link=await create(folder);
  const member=await context.newPage();
  expect(await enter(member,link)).toBe(200);
  await expect(member.locator('.el-table__body-wrapper tr')).toHaveCount(100);
  await saveTop(member).click();
  await confirmSave(member,'Copies');
  await expect(notice(member,'保存到我的云盘：成功 1 项')).toBeVisible();
  const copy=(await children(page,target)).items[0];
  const first=await children(page,copy.id);
  expect(first.items).toHaveLength(100);
  const second=await request(page,'nodes/'+copy.id+'/children?limit=100&cursor='+encodeURIComponent(first.next_cursor));
  expect(second.body.items).toHaveLength(1);
});

test('share save discards the old personal destination after an account change on a single file',async({page,site,context})=>{
  const {space,directory,create}=await setup(page,site);
  const node=await upload(page,space);
  await directory('OldDestination');
  const token=(await request(page,'admin/invites','POST',{},undefined,201)).body.token;
  site.secrets.push(token,password);
  await request(page,'auth/register','POST',{invite_token:token,login:'recipient',display_name:'Recipient',
    password,credential_mode:'cookie'},undefined,201);
  const link=await create(node);
  const member=await context.newPage();
  expect(await enter(member,link)).toBe(200);
  await button(member,saveLabel).click();
  const dialog=member.getByRole('dialog',{name:saveLabel});
  await button(dialog,'OldDestination').click();
  await expect(dialog.getByRole('navigation',{name:'当前目标路径'})).toContainText('OldDestination');
  await request(page,'auth/session','DELETE',undefined,undefined,204);
  await request(page,'auth/sessions','POST',{login:'recipient',password,credential_mode:'cookie'},undefined,201);
  await member.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(member.getByText('Recipient 已登录')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await button(member,saveLabel).click();
  await confirmSave(member);
  await expect(notice(member,'保存到我的云盘：成功 1 项')).toBeVisible();
  const own=(await request(member,'spaces')).body.items.find(s=>s.kind==='private');
  expect((await children(member,own.root_node_id)).items.map(n=>n.name)).toEqual([name]);
});

test('preview single shared text requires a click, disables navigation and offers guest save',async({page,site})=>{
  const {space,create}=await setup(page,site);
  const node=await upload(page,space);
  const link=await create(node);
  const guest=await (await site.context()).newPage();
  const observed=[];
  guest.on('request',r=>{if(r.url().endsWith('/preview'))observed.push([r.method(),new URL(r.url()).pathname]);});
  expect(await enter(guest,link)).toBe(200);
  await expect(guest.getByRole('heading',{name})).toBeVisible();
  expect(observed).toEqual([]);
  await button(guest,name).click();
  const dialog=guest.locator('.preview-dialog');
  await expect(dialog.locator('pre')).toHaveText(bytes.toString());
  const path='/api/v1/shared/'+link.id+'/nodes/'+node+'/preview';
  expect(observed).toEqual([['HEAD',path],['GET',path]]);
  for(const label of ['上一项','下一项']) await expect(button(dialog,label)).toBeDisabled();
  await button(dialog,'更多操作').click();
  await guest.getByRole('menuitem',{name:saveLabel}).click();
  await expect(guest.getByText('请先登录账户。')).toBeVisible();
  await button(guest,'取消').click();
  await expect(dialog.locator('pre')).toBeVisible();
  await button(dialog,'返回').click();
  await expect(dialog).toHaveCount(0);
});

test('preview crosses real search pages in server order and restores the final table page',async({page,site})=>{
  const {space,directory}=await setup(page,site);
  const path='admin/spaces/'+space.id+'/quota';
  await request(page,path,'PUT',{limit:{bytes:'1048576',nodes:'300'}},(await request(page,path)).etag);
  for(let i=0;i<99;i++) await directory('preview-a'+i);
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await button(page,'上传到当前目录').click();
  await page.getByLabel('选择上传文件').setInputFiles(['b','c'].map(n=>({
    name:'preview-'+n+'.txt',mimeType:'text/plain',buffer:Buffer.from(n)
  })));
  await button(page.getByRole('dialog'),'确认').click();
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await expect.poll(async()=>(await request(page,'uploads?limit=100')).body.items.filter(t=>t.state==='COMPLETED').length).toBe(2);
  const published=notice(page,'上传完成');
  await expect(published).toBeVisible();
  expect(await published.evaluate(el=>{
    const banner=el.closest('.anof-notification');
    return banner.getBoundingClientRect().top>=document.querySelector('.topbar').offsetHeight;
  })).toBe(true);
  const query=page.getByLabel('按名称搜索所选空间');
  await query.fill('preview-');
  await query.press('Enter');
  await expect(page.getByText('搜索结果：preview-')).toBeVisible();
  const drive=page.locator('.drive'),dialog=page.locator('.preview-dialog');
  const statuses=[];
  page.on('response',r=>{if(r.url().includes('/search?')) statuses.push(r.status());});
  await button(drive,'preview-b.txt').click();
  await expect(dialog.locator('pre')).toHaveText('b');
  for(const [label,content] of [['下一项','c'],['上一项','b'],['下一项','c']]){
    const target=button(dialog,label);
    try {
      await target.click();
      await expect(dialog.locator('pre')).toHaveText(content);
    } catch(error) {
      const shown=await dialog.isVisible();
      const enabled=shown && await target.isEnabled();
      const failed=await button(dialog,'重新读取相邻文件').isVisible();
      const hit=shown && await target.evaluate(el=>{
        const r=el.getBoundingClientRect(), other=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return el.contains(other)?'button':other?.closest('.el-notification')?'notice':'other';
      });
      test.info().annotations.push({type:'safe-failure',description:`Preview navigation: shown=${shown} enabled=${enabled} failed=${failed} hit=${hit} status=${statuses.join(',')}`});
      throw error;
    }
  }
  await button(dialog,'返回').click();
  await expect(button(drive,'preview-c.txt')).toBeVisible();
  await expect(button(drive,'下一页')).toBeDisabled();
  await button(drive,'上一页').click();
  await expect(button(drive,'preview-b.txt')).toBeVisible();
});

test('anonymous sharing remains available without cookie login, preview or save capabilities',async({page,site})=>{
  const {space,create}=await setup(page,site);
  const link=await create(await upload(page,space));
  const guest=await (await site.context()).newPage();
  await guest.route('**/api/v1/server/info',route=>route.fulfill({json:{
    api_version:'v1',capabilities:{sharing:true,cookie_login:false,preview:false,share_save:false}
  }}));
  expect(await enter(guest,link)).toBe(200);
  await expect(guest.getByRole('heading',{name})).toBeVisible();
  await expect(button(guest,'下载')).toBeEnabled();
  await expect(button(guest,name)).toHaveCount(0);
  await expect(button(guest,saveLabel)).toHaveCount(0);
  await guest.goto(site.origin+'/#/login');
  await expect(guest.getByRole('alert')).toContainText('此服务器未启用浏览器登录');
  await expect(guest.getByLabel('登录名')).toHaveCount(0);
});

test('shared preview decodes UTF-16 Markdown and retains save and download on QuickTime failure',async({page,site})=>{
  const {space,directory,create}=await setup(page,site);
  const folder=await directory('Shared preview');
  const nodes=await publishFiles(page,{...space,root_node_id:folder},{
    'a.md':Buffer.from('\uFEFF# 标题😀','utf16le').swap16(),
    'b.mp4':movieContainer('qt  ')
  });
  const link=await create(folder);
  const guest=await (await site.context()).newPage();
  expect(await enter(guest,link)).toBe(200);
  const previewResponses=[];
  guest.on('response',response=>{
    if(response.url().endsWith('/nodes/'+nodes['a.md']+'/preview'))
      previewResponses.push({method:response.request().method(),status:response.status(),ageMs:Date.now()-link.created});
  });
  await button(guest,'a.md').click();
  const dialog=guest.locator('.preview-dialog');
  try {
    await expect(dialog.locator('pre')).toHaveText('# 标题😀');
    expect(previewResponses.map(r=>r.method+' '+r.status)).toEqual(['HEAD 200','GET 206']);
  } catch(error) {
    test.info().annotations.push({type:'safe-failure',description:'Shared text preview: '+JSON.stringify(previewResponses)});
    throw error;
  }
  await button(dialog,'渲染').click();
  await expect(dialog.locator('article h1')).toHaveText('标题😀');
  const head=guest.waitForResponse(r=>r.url().endsWith('/shared/'+link.id+'/nodes/'+nodes['b.mp4']+'/preview')&&r.request().method()==='HEAD');
  await button(dialog,'下一项').click();
  expect((await head).headers()['content-type']).toBe('video/quicktime');
  await expect(button(dialog,'下载')).toBeVisible();
  await expect(button(dialog,saveLabel)).toBeVisible();
  expect((await request(page,'shares/'+link.id)).body.download_count).toBe('0');
});

test('session management revocation clears a signed-in share viewer on the next share request',async({page,site})=>{
  const {create,directory}=await setup(page,site);
  const link=await create(await directory('Shared'));
  const viewer=await (await site.context()).newPage();
  await login(viewer,site.origin);
  expect(await enter(viewer,link)).toBe(200);
  await expect(viewer.getByText('Administrator 已登录')).toBeVisible();
  // The account header appears before the initial directory read. Revoke only after that read.
  await expect(button(viewer,'刷新分享')).toBeEnabled();
  await request(page,'auth/sessions/revoke-others','POST',undefined,undefined,204);
  const rejected=viewer.waitForResponse(r=>r.url().endsWith('/shared/'+link.id));
  await button(viewer,'刷新分享').click();
  expect((await rejected).status()).toBe(401);
  await expect(viewer.getByRole('alert')).toContainText('账户会话已失效');
  await expect(viewer.getByText('Administrator 已登录')).toHaveCount(0);
  await expect(viewer.getByRole('link',{name:'登录',exact:true})).toBeVisible();
});
