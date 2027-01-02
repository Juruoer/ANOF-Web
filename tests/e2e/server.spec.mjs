import {test,expect,login} from './fixture.mjs';
import {publishFiles} from './preview-data.mjs';

const info='**/api/v1/server/info';

test('capability lookup omits session cookies, runs alongside identity and retries only on request',async({page,site})=>{
  await login(page,site.origin);
  const source=await page.evaluate(async()=>{
    const r=await fetch('/api/v1/auth/sessions');
    const current=(await r.json()).items.find(s=>s.current);
    return !!current.client_name && current.platform==='linux' && current.source_ip==='127.0.0.1';
  });
  expect(source).toBe(true);
  let queries=0,withCookie=false;
  const identity=page.waitForResponse(r=>r.url().endsWith('/api/v1/users/me'));
  const ready=Promise.withResolvers();
  await page.route(info,async route=>{
    withCookie ||= !!(await route.request().headerValue('cookie'));
    if(++queries===1){
      await ready.promise;
      return route.fulfill({status:503,json:{error:{code:'TEMPORARILY_UNAVAILABLE',message:'Busy',request_id:'10000000-0000-4000-8000-000000000001',details:{}}}});
    }
    await route.continue();
  });
  await page.reload({waitUntil:'domcontentloaded'});
  try {
    expect((await identity).status()).toBe(200);
    await expect.poll(()=>queries).toBe(1);
    await expect(page.getByRole('heading',{name:'账户资料'})).toHaveCount(0);
  } finally { ready.resolve(); }
  await expect(page.getByRole('alert')).toContainText('暂时无法获取服务器能力');
  expect(queries).toBe(1);
  await page.getByRole('button',{name:'重新查询'}).click();
  await expect(page.getByRole('heading',{name:'账户资料'})).toBeVisible();
  expect(queries).toBe(2);
  expect(withCookie).toBe(false);
});

test('missing capabilities suppress file actions and protect direct share routes without disabling downloads',async({page,site})=>{
  await login(page,site.origin);
  const space=await page.evaluate(async()=> (await (await fetch('/api/v1/spaces')).json()).items.find(s=>s.kind==='private'));
  await publishFiles(page,space,{'visible.txt':'data'});
  let shareReads=0;
  page.on('request',r=>{if(r.url().includes('/api/v1/shares')) shareReads++;});
  await page.route(info,route=>route.fulfill({json:{api_version:'v1',capabilities:{cookie_login:true,preview:false,future:true}}}));
  await page.reload();
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await expect(page.locator('.drive').getByText('visible.txt')).toBeVisible();
  await expect(page.getByRole('button',{name:'visible.txt'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'下载',exact:true})).toBeEnabled();
  await expect(page.getByRole('menuitem',{name:'我的分享'})).toHaveCount(0);
  await page.goto(site.origin+'/#/shares');
  await expect(page.getByRole('alert')).toContainText('此服务器未启用分享');
  expect(shareReads).toBe(0);
});
