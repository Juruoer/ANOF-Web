import {test,expect,login,adminPassword,notice} from './fixture.mjs';

const menu=(page,name)=>page.getByRole('menuitem',{name,exact:true});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const endpoint='/api/v1/auth/sessions';

async function bearer(page,site){
  const token=await page.evaluate(async({endpoint,password})=>{
    const response=await fetch(endpoint,{method:'POST',credentials:'omit',
      headers:{'Content-Type':'application/json','X-ANOF-Request':'1'},
      body:JSON.stringify({login:'administrator',password,credential_mode:'bearer'})});
    return response.status===201?(await response.json()).access_token:null;
  },{endpoint,password:adminPassword});
  expect(!!token).toBe(true);
  site.secrets.push(token);
}

test('session management distinguishes repeated browser logins and protects current logout',async({page,site})=>{
  await login(page,site.origin);
  const other=await (await site.context()).newPage();
  await login(other,site.origin);
  await bearer(page,site);
  await page.getByText('登录与安全',{exact:true}).click();
  await menu(page,'登录管理').click();
  await expect(page.getByText('有效登录 3 个',{exact:false})).toBeVisible();
  await expect(page.getByText('Bearer',{exact:true})).toBeVisible();
  await expect(button(page,'退出当前登录')).toHaveCount(1);
  await expect(button(page,'退出此登录')).toHaveCount(2);
  await expect(button(page,'下一页')).toHaveCount(0);
  const row=page.getByRole('row').filter({hasText:'Cookie'}).filter({has:button(page,'退出此登录')});
  await button(row,'退出此登录').click();
  await button(page,'确认').click();
  await expect(page.getByText('有效登录 2 个',{exact:false})).toBeVisible();
  await other.getByText('登录与安全',{exact:true}).click();
  await menu(other,'登录管理').click();
  await expect(other.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
  await button(page,'退出其他所有登录').click();
  await button(page,'确认').click();
  await expect(page.getByText('有效登录 1 个',{exact:false})).toBeVisible();
  await expect(button(page,'退出其他所有登录')).toBeDisabled();
  await button(page,'退出当前登录').click();
  await button(page,'确认退出登录').click();
  await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
});

// Keep each isolated instance within the three-login burst for a single source and account.
test('session management refreshes a missing session after 404',async({page,site})=>{
  await login(page,site.origin);
  await bearer(page,site);
  await page.getByText('登录与安全',{exact:true}).click();
  await menu(page,'登录管理').click();
  await button(page,'退出此登录').click();
  const url=site.origin+endpoint+'/revoke-others';
  expect(await page.evaluate(async url=>(await fetch(url,{method:'POST',headers:{'X-ANOF-Request':'1'}})).status,url)).toBe(204);
  await button(page,'确认').click();
  await expect(notice(page,'该登录已失效')).toBeVisible();
  await expect(page.getByText('有效登录 1 个',{exact:false})).toBeVisible();
  await expect(button(page,'退出其他所有登录')).toBeDisabled();
});

test('session management never replays lost revoke-others responses against new logins',async({page,site})=>{
  let committed=false;
  await page.exposeFunction('afterRevoke',async()=>{
    committed=true;
    await bearer(page,site);
  });
  await page.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async(...args)=>{
      const response=await original(...args);
      if(window.dropReceipt && response.status===204 && response.url.endsWith('/sessions/revoke-others')){
        window.dropReceipt=false;
        await window.afterRevoke();
        throw new TypeError('Controlled response loss after commit');
      }
      return response;
    };
  });
  await login(page,site.origin);
  await bearer(page,site);
  await page.getByText('登录与安全',{exact:true}).click();
  await menu(page,'登录管理').click();
  await expect(page.getByText('有效登录 2 个',{exact:false})).toBeVisible();
  const url=site.origin+endpoint+'/revoke-others';
  let writes=0,reads=0,created=false;
  page.on('response',r=>{if(r.url()===site.origin+endpoint && r.status()===201)created=true;});
  page.on('request',r=>{
    if(r.url()===site.origin+endpoint&&r.method()==='GET')reads++;
    if(r.url()===url)writes++;
  });
  await page.evaluate(()=>{window.dropReceipt=true;});
  await button(page,'退出其他所有登录').click();
  await button(page,'确认').click();
  await expect(notice(page,'退出结果未确认')).toBeVisible();
  await expect.poll(()=>reads).toBe(1);
  await expect(button(page,'退出其他所有登录')).toBeEnabled();
  expect(committed && created).toBe(true);
  expect(writes).toBe(1);
  await expect(page.getByText('Bearer',{exact:true})).toBeVisible();
});

test('session management capability gates menu and direct navigation',async({page,site})=>{
  await login(page,site.origin);
  let reads=0;
  page.on('request',r=>{
    if(r.url()===site.origin+endpoint||/\/(security-events|audit-events)\?/u.test(r.url()))reads++;
  });
  await page.route('**/api/v1/server/info',route=>route.fulfill({json:{api_version:'v1',capabilities:{cookie_login:true}}}));
  await page.reload();
  await expect(menu(page,'账户资料')).toBeVisible();
  await page.getByText('登录与安全',{exact:true}).click();
  await expect(menu(page,'修改密码')).toBeVisible();
  await expect(menu(page,'登录管理')).toHaveCount(0);
  await page.goto(site.origin+'/#/sessions');
  await expect(page.getByRole('alert')).toContainText('未启用登录管理');
  await page.goto(site.origin+'/#/security');
  await expect(page.getByRole('alert')).toContainText('未启用安全记录');
  await expect(menu(page,'安全记录')).toHaveCount(0);
  await page.goto(site.origin+'/#/admin/audit');
  await expect(page.getByRole('alert')).toContainText('未启用管理记录');
  await expect(menu(page,'管理记录')).toHaveCount(0);
  expect(reads).toBe(0);
});
