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
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await button(page,'上传到当前目录').click();
  await page.getByLabel('选择上传文件').setInputFiles({name,mimeType:'text/plain',buffer:bytes});
  await button(page.getByRole('dialog'),'确认').click();
  await expect(page.locator('.drive').getByText(name,{exact:true})).toBeVisible();
  return (await request(page,'nodes/'+space.root_node_id+'/children')).body.items.find(r=>r.name===name).id;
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
  await input.fill('wrong-pass');
  await button(guest,'访问分享').click();
  await expect(notice(guest,'访问密码错误')).toBeVisible();
  await input.fill(password);
  await button(guest,'访问分享').click();
  await expect(guest.getByText('匿名访问')).toBeVisible();
  await guest.reload();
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
  expect(await enter(guest,second)).toBe(200);
  await expect(guest.getByText('Second',{exact:true})).toBeVisible();
  const cookies=(await visitor.cookies()).filter(c=>c.name==='__Secure-anof_share');
  expect(cookies.length===2&&[first,second].every(link=>cookies.some(c=>c.path==='/api/v1/shared/'+link.id&&c.secure&&c.httpOnly&&c.sameSite==='Strict'))).toBe(true);
  site.secrets.push(...cookies.map(c=>c.value));
  await guest.goBack();
  await expect(guest.getByText('First',{exact:true})).toBeVisible();
  expect(guest.url()===first.clean).toBe(true);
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
