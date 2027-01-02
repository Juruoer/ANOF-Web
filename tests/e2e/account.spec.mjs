import { test, expect, login, notice } from './fixture.mjs';
import { setTimeout as delay } from 'node:timers/promises';

test('private CA trust is required; Cookie bootstrap, text rendering and logout', async ({ page, context, site }) => {
  const untrusted = await site.context(false);
  let rejected = false;
  try { await untrusted.pages()[0].goto(site.origin); } catch { rejected = true; }
  expect(rejected).toBe(true);
  await untrusted.close();
  await login(page, site.origin);
  const cookies = await context.cookies();
  const session = cookies.find(cookie => cookie.name === '__Host-anof_session');
  expect(Boolean(session?.secure && session.httpOnly && session.sameSite === 'Strict' && session.path === '/')).toBe(true);
  expect(await page.evaluate(() => document.cookie.includes('__Host-anof_session'))).toBe(false);
  await page.reload();
  await expect(page.getByRole('heading', { name: '账户资料' })).toBeVisible();
  const malicious = '<img src=x onerror="window.compromised=1">';
  await page.getByRole('button', {name:'修改显示名称', exact:true}).click();
  await page.getByLabel('新的显示名称').fill(malicious);
  await page.getByRole('button', { name: '确认修改' }).click();
  await expect(page.locator('dd').filter({ hasText: malicious })).toBeVisible();
  const savedNotice=page.locator('.el-notification').filter({hasText:'显示名称已更新。'});await expect(savedNotice).toBeVisible();
  await expect(page.locator('.identity-feedback')).not.toContainText('显示名称已更新。');
  await savedNotice.locator('.el-notification__closeBtn').click();await expect(savedNotice).toBeHidden();
  expect(await page.evaluate(() => !window.compromised && document.querySelectorAll('#app img').length === 0)).toBe(true);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  const logout = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/session') && response.request().method() === 'DELETE');
  await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
  await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');
  const clear = await (await logout).headerValue('set-cookie');
  expect(Boolean(clear?.includes('__Host-anof_session=;') && clear.includes('Max-Age=0'))).toBe(true);
  await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name === '__Host-anof_session'), { timeout: 5000 }).toBe(false);
});

test('invitation registration requires separate login; password revokes session', async ({ page, context, site }) => {
  await login(page, site.origin);
  const invite = await page.evaluate(async () => {
    const response = await fetch('/api/v1/admin/invites', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ANOF-Request': '1' }, body: '{}' });
    if (response.status !== 201) throw Error('Invitation fixture setup');
    return (await response.json()).token;
  });
  const password = 'member-password-fixture'; const next = 'changed-password-fixture';
  site.secrets.push(invite, password, next);
  const logout = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/session') && response.request().method() === 'DELETE');
  await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
  await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');
  const clear = await (await logout).headerValue('set-cookie');
  expect(Boolean(clear?.includes('__Host-anof_session=;') && clear.includes('Max-Age=0'))).toBe(true);
  const beforeRegistration=(await context.cookies()).find(c=>c.name==='__Host-anof_session');
  const registration=page.waitForResponse(r=>r.url().endsWith('/api/v1/auth/register')&&r.request().method()==='POST');
  await page.getByRole('link', { name: '前往注册' }).click();
  await expect(page.getByRole('heading', { name: '注册' })).toBeVisible();
  await page.getByLabel('登录名', { exact: true }).fill('member_one');
  await page.getByLabel('显示名称', { exact: true }).fill('Member One');
  await page.getByLabel('邀请码').fill(invite);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByLabel('确认密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(notice(page, '注册成功')).toContainText('注册成功');
  const issued=Boolean((await (await registration).headerValue('set-cookie'))?.match(/__Host-anof_session=[^;]/));
  expect(issued).toBe(false);
  try {
    await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name === '__Host-anof_session'), { timeout: 5000 }).toBe(false);
  } catch(error) {
    const current=(await context.cookies()).find(c=>c.name==='__Host-anof_session');
    test.info().annotations.push({type:'safe-failure',description:'Registration cookie: present before='+Boolean(beforeRegistration)+
      '; present after='+Boolean(current)+'; empty='+(current?.value==='')+'; issued='+issued});
    throw error;
  }
  await login(page, site.origin, 'member_one', password);
  const oldSession = (await context.cookies()).find(c => c.name === '__Host-anof_session');
  site.secrets.push(oldSession.value);
  await page.getByText('登录与安全',{exact:true}).click();
  await page.getByRole('menuitem', { name: '修改密码' }).click();
  await page.getByLabel('当前密码', { exact: true }).fill(password);
  await page.getByLabel('新密码', { exact: true }).fill(next);
  await page.getByLabel('确认新密码', { exact: true }).fill(next);
  const changed = page.waitForResponse(r => r.url().endsWith('/api/v1/users/me/password') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '确认修改密码' }).click();
  const response = await changed;
  expect(response.status()).toBe(204);
  const clearing = await response.headerValue('set-cookie');
  expect(Boolean(clearing?.includes('__Host-anof_session=;') && clearing.includes('Max-Age=0'))).toBe(true);
  await expect(notice(page, '密码已更新')).toContainText('密码已更新');
  try {
    await expect.poll(async () => (await context.cookies()).some(cookie => cookie.name === '__Host-anof_session'), { timeout: 5000 }).toBe(false);
  } catch (error) {
    const current = (await context.cookies()).find(c => c.name === '__Host-anof_session');
    test.info().annotations.push({type:'safe-failure', description:'Password change cookie: clear header received; present='+
      Boolean(current)+'; empty='+ (current?.value === '')+'; original='+ (current?.value === oldSession.value)});
    throw error;
  }
  await context.addCookies([oldSession]);
  expect(await page.evaluate(async () => (await fetch('/api/v1/users/me')).status)).toBe(401);
  await context.clearCookies();
  // 注册、登录、改密共享每来源/登录名突发 3、每分钟 5 次；预先等一个令牌，不重试写入。
  await delay(12_100);
  await login(page, site.origin, 'member_one', next);
});

test('412 refresh requires another decision; committed response loss never replays', async ({ page, site }) => {
  await login(page, site.origin);
  await page.evaluate(async () => {
    const current = await fetch('/api/v1/users/me');
    const result = await fetch('/api/v1/users/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-ANOF-Request': '1', 'If-Match': current.headers.get('etag') }, body: JSON.stringify({ display_name: 'Concurrent edit' }) });
    if (result.status !== 200) throw Error('Conflict fixture setup');
  });
  let writes = 0;
  page.on('request', request => { if (request.method() === 'PATCH') writes++; });
  await page.getByRole('button', {name:'修改显示名称', exact:true}).click();
  await page.getByLabel('新的显示名称').fill('Conflict choice');
  await page.getByRole('button', { name: '确认修改' }).click();
  await expect(notice(page, '资料已发生变化')).toContainText('资料已发生变化');
  await expect(page.getByLabel('新的显示名称')).toHaveValue('Concurrent edit');
  expect(writes).toBe(1);
  // 在浏览器 fetch 边界丢弃已收到的成功响应；真实写入仍只发送一次。
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[1]?.method === 'PATCH') {
        await response.arrayBuffer();
        throw new TypeError('Controlled response loss after commit');
      }
      return response;
    };
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: '账户资料' })).toBeVisible();
  await page.getByRole('button', {name:'修改显示名称', exact:true}).click();
  await page.getByLabel('新的显示名称').fill('Committed but response lost');
  await page.getByRole('button', { name: '确认修改' }).click();
  await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
  await expect(page.getByLabel('新的显示名称')).toHaveValue('Committed but response lost');
  expect(writes).toBe(2);
});

// 受控生命周期事件只验证应用接线，不代表真实桌面切换或浏览器 BFCache 命中。
async function lifecycle(page) {
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
}

test('unknown logout stays anonymous through controlled lifecycle events until explicit recovery or logout', async ({ page, context, site }) => {
  await login(page, site.origin);
  const old = (await context.cookies()).find(c => c.name === '__Host-anof_session');
  site.secrets.push(old.value);
  let deletes = 0, reads = 0;
  page.on('request', r => {
    if (r.method() === 'DELETE' && r.url().endsWith('/api/v1/auth/session')) deletes++;
    if (r.method() === 'GET' && r.url().endsWith('/api/v1/users/me')) reads++;
  });
  await page.route('**/api/v1/auth/session', route => route.abort('failed'));
  async function remainAnonymous() {
    await expect(page.getByRole('button', {name:'再次发起登出', exact:true})).toBeVisible();
    await expect(page.getByRole('button', {name:'重新核对身份', exact:true})).toBeEnabled();
    const before = reads;
    for (const route of ['account', 'private/files', 'admin/users']) {
      await page.evaluate(route => { location.hash = '#/' + route; }, route);
      await lifecycle(page);
      await expect(page.getByRole('heading', { name: '登录', exact: true })).toBeVisible();
      await expect(notice(page, '未确认服务端撤销')).toContainText('未确认服务端撤销');
      await expect(page.locator('.drive, .admin')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '账户资料', exact: true })).toHaveCount(0);
    }
    // 有界负向观测窗口，检查生命周期没有发出读取或重发写入。
    await page.waitForTimeout(200);
    expect(reads).toBe(before);
  }
  await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
  await expect(notice(page, '未确认服务端撤销')).toContainText('未确认服务端撤销');
  await remainAnonymous(); expect(deletes).toBe(1);
  expect((await context.cookies()).some(c => c.value === old.value)).toBe(true);
  await page.getByRole('button', { name: '重新核对身份' }).click();
  await expect(page.getByRole('heading', {name:'个人空间', exact:true})).toBeVisible();
  await expect(notice(page, '未确认服务端撤销')).toContainText('未确认服务端撤销');
  expect(deletes).toBe(1);
  await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
  await expect(notice(page, '未确认服务端撤销')).toContainText('未确认服务端撤销');
  await remainAnonymous(); expect(deletes).toBe(2);
  await page.unroute('**/api/v1/auth/session');
  await page.getByRole('button', { name: '再次发起登出', exact: true }).click();await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
  await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');
  await lifecycle(page);
  await expect(notice(page, '已确认登出。')).toHaveText('已确认登出。');
  expect(deletes).toBe(3);
  await context.addCookies([old]);
  expect(await page.evaluate(async () => (await fetch('/api/v1/users/me')).status)).toBe(401);
  await expect(page.getByRole('heading', { name: '登录', exact: true })).toBeVisible();
});

test('authenticated identity is revalidated by controlled visibility and persisted pageshow events', async ({ page, site }) => {
  await login(page, site.origin);
  for (const event of ['visibilitychange', 'pageshow']) {
    const read = page.waitForResponse(r => r.url().endsWith('/api/v1/users/me') && r.request().method() === 'GET');
    await page.evaluate(event => {
      if (event === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        document.dispatchEvent(new Event(event)); Reflect.deleteProperty(document, 'visibilityState');
      } else {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }
    }, event);
    expect((await read).status()).toBe(200);
    await expect(page.getByRole('heading', { name: '账户资料', exact: true })).toBeVisible();
  }
});

test('browser rejects unmarked authentication and cross-origin fetch', async ({ page, site }) => {
  await page.goto(site.origin);
  for (const path of ['/api/v1/auth/sessions', '/api/v1/auth/register']) {
    const status = await page.evaluate(async path => (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, path);
    expect(status).toBe(403);
  }
  const attacker = await page.context().newPage();
  await attacker.goto(site.otherOrigin);
  const blocked = await attacker.evaluate(async origin => {
    try { await fetch(origin + '/api/v1/auth/sessions', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-ANOF-Request': '1' }, body: '{}' }); return false; }
    catch { return true; }
  }, site.origin);
  expect(blocked).toBe(true);
});

test('controlled unchanged and failed identity checks retain draft nodes and focus while gating writes',async({page,site})=>{
 await login(page,site.origin);
 await page.getByRole('button',{name:'修改显示名称',exact:true}).click();
 const draft=page.getByLabel('新的显示名称',{exact:true});await draft.fill('Preserved draft');await draft.focus();
 await draft.evaluate(node=>{window.draftNode=node;});
 let release;let holding=true;const held=new Promise(resolve=>{release=resolve;});let reads=0,writes=0;
 page.on('request',r=>{if(r.method()==='PATCH')writes++;});
 await page.route('**/api/v1/users/me',async route=>{if(route.request().method()==='GET'&&holding){reads++;await held;}await route.continue();});
 const visible=()=>page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});document.dispatchEvent(new Event('visibilitychange'));Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));Reflect.deleteProperty(document,'visibilityState');});
 await visible();await expect(page.locator('.workspace-content')).toHaveAttribute('aria-busy','true');await visible();
 expect(await draft.evaluate(node=>node===window.draftNode&&document.activeElement===node)).toBe(true);expect(reads).toBe(1);
 await expect(page.getByRole('button',{name:'确认修改'})).toBeDisabled();await draft.press('Enter');expect(writes).toBe(0);
 await draft.focus();holding=false;release();await expect(notice(page, '正在核对')).toHaveCount(0);await expect(draft).toHaveValue('Preserved draft');
 expect(await draft.evaluate(node=>node===window.draftNode&&document.activeElement===node)).toBe(true);
 await page.unroute('**/api/v1/users/me');
 await page.route('**/api/v1/users/me',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'TEMPORARILY_UNAVAILABLE',message:'controlled',request_id:'10000000-0000-4000-8000-000000000001',details:{}}})}));
 await visible();await expect(page.getByRole('dialog').getByRole('button',{name:'重新核对身份',exact:true})).toBeVisible();await expect(draft).toHaveValue('Preserved draft');
 expect(await draft.evaluate(node=>node===window.draftNode&&document.activeElement===node)).toBe(true);
 await expect(page.getByRole('button',{name:'确认修改'})).toBeDisabled();await draft.press('Enter');expect(writes).toBe(0);
 await page.unroute('**/api/v1/users/me');await page.getByRole('dialog').getByRole('button',{name:'重新核对身份',exact:true}).click();await expect(page.getByRole('dialog').getByRole('button',{name:'重新核对身份',exact:true})).toBeHidden();await expect(draft).toHaveValue('Preserved draft');
});

test('anonymous form drafts survive controlled revalidation and navigation erases retained passwords',async({page,site})=>{
 await page.goto(site.origin+'/#/login');const loginName=page.getByLabel('登录名',{exact:true});await loginName.fill('draft_login');
 const password=page.getByLabel('密码',{exact:true});await password.fill('draft-password-in-memory');await password.focus();
 await password.evaluate(node=>{window.secretDraft=node;});
 const response=page.waitForResponse(r=>r.url().endsWith('/api/v1/users/me'));
 await page.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
 expect((await response).status()).toBe(401);await expect(notice(page, '正在核对')).toHaveCount(0);
 await expect(loginName).toHaveValue('draft_login');await expect(password).toHaveValue('draft-password-in-memory');expect(await password.evaluate(node=>node===window.secretDraft&&document.activeElement===node)).toBe(true);
 await expect(page.getByRole('button',{name:'再次发起登出',exact:true})).toBeHidden();await page.getByRole('link',{name:'前往注册'}).click();
 await expect(page.getByRole('heading',{name:'注册'})).toBeVisible();expect(await page.evaluate(()=>window.secretDraft.value)).toBe('');await expect(page.getByLabel('密码',{exact:true})).toHaveValue('');
});

test('real session loss clears a partially filled security form on identity revalidation',async({page,context,site})=>{
 await login(page,site.origin);
 await page.getByText('登录与安全',{exact:true}).click();
 await page.getByRole('menuitem',{name:'修改密码',exact:true}).click();
 const password=page.getByLabel('当前密码',{exact:true});await password.fill('discard-on-expiry');await password.evaluate(node=>{window.expiredDraft=node;});
 await context.clearCookies();
 await page.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});document.dispatchEvent(new Event('visibilitychange'));Reflect.deleteProperty(document,'visibilityState');});
 await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();expect(await page.evaluate(()=>window.expiredDraft.value)).toBe('');
 await expect(page.getByRole('heading',{name:'修改密码',exact:true})).toHaveCount(0);
});
