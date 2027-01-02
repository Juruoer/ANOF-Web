import {publishFiles} from './preview-data.mjs';
import {formatBytes} from '../../src/components/quantity.ts';
import {rowAction,closeDialogs} from './actions.mjs';
import { test, expect, login, notice, adminPassword } from './fixture.mjs';
async function request(page, path, method = 'GET', body, etag, expected = 200) {
  const result = await page.evaluate(async ({ path, method, body, etag }) => {
    const response = await fetch(path, { method, mode: 'same-origin', credentials: 'same-origin', referrerPolicy: 'same-origin', headers: {
      ...(method === 'GET' ? {} : { 'X-ANOF-Request': '1' }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(etag ? { 'If-Match': etag } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, etag: response.headers.get('etag'), body: response.status === 204 ? null : await response.json() };
  }, { path, method, body, etag });
  expect(result.status).toBe(expected); return result;
}
const admin = page => page.locator('.admin');
const memberRow = (page, name = 'member_one') => admin(page).locator('.el-table__body-wrapper tr').filter({ has: page.getByText(name, {exact:true}) });
async function open(page) {
  const users = page.getByRole('menuitem', { name: '用户管理', exact: true });
  if (!await users.isVisible()) await page.locator('.sidebar .el-sub-menu__title', {hasText:'管理员管理'}).click();
  await users.click();
  await expect(page.getByRole('heading', { name: '用户管理', exact: true })).toBeVisible();
}
async function member(page, site) {
  const secret = (await request(page, '/api/v1/admin/invites', 'POST', {}, undefined, 201)).body.token;
  const password = 'member-admin-test-password'; site.secrets.push(secret, password);
  return (await request(page, '/api/v1/auth/register', 'POST', { login: 'member_one', display_name: '<img src=x onerror=alert(1)>', password, invite_token: secret, credential_mode: 'cookie' }, undefined, 201)).body;
}
async function confirm(page, button) {

  await admin(page).getByRole('button', { name: `确认${button}`, exact: true }).click();
}

test('administrator invitation handover, revocation and enable/disable invalidate old member sessions', async ({ page, site, browserName }) => {
  await login(page, site.origin); await open(page);
  await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  await ensureInviteDialog(page);await admin(page).getByLabel('最多使用次数（1–10000）').fill('2');
  await ensureInviteDialog(page);await admin(page).getByRole('dialog',{name:'创建邀请'}).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '邀请已创建')).toContainText('邀请已创建');
  const secret = await admin(page).getByRole('textbox', {name:'邀请码', exact:true}).inputValue();
  const password = 'enabled-member-test-password'; site.secrets.push(secret, password);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  expect(await page.evaluate(async () => (await indexedDB.databases()).length)).toBe(0);
  expect(page.url().includes(secret)).toBe(false);
  await page.bringToFront();
  if (browserName === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin:site.origin});
  await admin(page).getByRole('button', {name:'复制并关闭'}).click();
  await expect(notice(page, '邀请码已复制')).toBeVisible();
  if (browserName === 'chromium') expect(await page.evaluate(async expected => (await navigator.clipboard.readText()) === expected, secret)).toBe(true);
  await expect(admin(page).getByRole('textbox', {name:'邀请码', exact:true})).toHaveCount(0);
  await expect(page.getByRole('dialog', {name: '邀请码', exact: true})).toHaveCount(0);
  const memberContext = await site.context(); const memberPage = await memberContext.newPage();
  await memberPage.goto(site.origin + '/#/register');
  await expect(memberPage.getByRole('heading', { name: '注册', exact: true })).toBeVisible();
  await memberPage.getByLabel('登录名', { exact: true }).fill('member_one');
  await memberPage.getByLabel('显示名称', { exact: true }).fill('Member One');
  await memberPage.getByLabel('邀请码', { exact: true }).fill(secret);
  await memberPage.getByLabel('密码', { exact: true }).fill(password);await memberPage.getByLabel('确认密码', { exact: true }).fill(password);
  await memberPage.getByRole('button', { name: '注册', exact: true }).click();
  await expect(notice(memberPage, '注册成功')).toContainText('注册成功');
  await login(memberPage, site.origin, 'member_one', password);
  await expect(memberPage.getByRole('menuitem', { name: '用户管理', exact: true })).toHaveCount(0);
  await memberPage.goto(site.origin + '/#/admin/users');
  await expect(memberPage.getByText('此入口仅供管理员使用。', { exact: true })).toBeVisible();
  await request(memberPage, '/api/v1/admin/users', 'GET', undefined, undefined, 403);
  await page.getByRole('menuitem', { name: '刷新页面', exact: true }).click();
  await expect(admin(page).locator('.el-table__body-wrapper tr').first()).toContainText('1');await expect(admin(page).locator('.el-table__body-wrapper tr').first()).toContainText('2');
  await rowAction(page, admin(page).locator('.el-table__body-wrapper tr').first(), '撤销邀请');
  await confirm(page, '撤销邀请'); await expect(notice(page, '邀请撤销已确认')).toContainText('邀请撤销已确认');
  await request(memberPage, '/api/v1/auth/register', 'POST', { login: 'unused_member', display_name: 'Unused', password, invite_token: secret, credential_mode: 'cookie' }, undefined, 409);
  await page.locator('.sidebar').getByRole('menuitem', { name: '用户管理', exact: true }).click();
  await rowAction(page,memberRow(page),'禁用用户');
  let patches = 0; page.on('request', r => { if (r.method() === 'PATCH') patches++; });
  expect(patches).toBe(0);
  await confirm(page, '禁用用户'); await expect(notice(page, '用户已禁用')).toContainText('用户已禁用'); expect(patches).toBe(1);
  await memberPage.reload();
  await expect(memberPage.getByRole('heading', { name: '登录', exact: true })).toBeVisible();
  // 普通 GET 401 清除本地身份，但浏览器仍保留 HttpOnly Cookie；禁用后的旧会话不能复活。
  expect((await memberContext.cookies()).some(c => c.name === '__Host-anof_session')).toBe(true);
  await rowAction(page,memberRow(page),'启用用户');
  await confirm(page, '启用用户'); await expect(notice(page, '用户已启用')).toContainText('用户已启用');
  await memberPage.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await expect(memberPage.getByRole('heading', { name: '登录', exact: true })).toBeVisible();
  await request(memberPage, '/api/v1/users/me', 'GET', undefined, undefined, 401);
});

test('profile and resource management distinguish inheritance from unlimited rates', async ({page, site}) => {
  await login(page,site.origin);
  const capacity = page.getByText('上传登记容量',{exact:true});
  await expect(capacity).toBeVisible();
  await capacity.focus();
  await expect(page.getByRole('tooltip').filter({hasText:'待登记'})).toBeVisible();
  await expect(page.getByText('上传记录总数')).toHaveCount(0);
  await expect(page.getByText(/实例上限 不限/)).toHaveCount(0);
  const user = await member(page,site);
  await open(page);
  await rowAction(page,memberRow(page),'资源管理');
  const dialog = page.getByRole('dialog',{name:/资源管理/});
  await expect(dialog.getByLabel('上传并发',{exact:true})).toHaveAttribute('placeholder','默认');
  await dialog.getByLabel('上传并发',{exact:true}).fill('3');
  await dialog.getByLabel('下载并发',{exact:true}).fill('1');
  await dialog.getByLabel('上传速率',{exact:true}).fill('0');
  await dialog.getByRole('button',{name:'确认',exact:true}).click();
  await expect(dialog).toBeHidden();
  const path = '/api/v1/admin/users/' + user.id;
  expect((await request(page,path+'/upload-concurrency')).body.override).toBe(3);
  expect((await request(page,path+'/download-concurrency')).body.override).toBe(1);
  expect((await request(page,path+'/transfer-rates')).body.override).toEqual({upload_kib_s:0,download_kib_s:null});
  await page.locator('.sidebar').getByRole('menuitem',{name:'资源管理',exact:true}).click();
  await expect(page).toHaveURL(site.origin + '/#/admin/resources');
  await page.getByRole('tab',{name:'传输管理'}).click();
  const rate = label => admin(page).locator('dt').filter({hasText:label}).locator('xpath=following-sibling::dd[1]');
  await expect(rate('实例下载并发上限')).toHaveText('8');
  await expect(rate('用户默认下载并发')).toHaveText('4');
  await expect(rate('匿名下载池并发上限')).toHaveText('3');
  await expect(admin(page)).toContainText('下载和预览共用下载并发与速率');
  await expect(rate('用户默认上传速率')).toHaveText('不限速');
  await expect(rate('用户默认下载速率')).toHaveText('不限速');
  await page.getByRole('button',{name:'修改用户默认速率'}).click();
  await page.getByLabel('下载速率',{exact:true}).fill('256');
  await page.getByRole('dialog').getByRole('button',{name:'确认',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(rate('用户默认下载速率')).toHaveText('256 KiB/s');
  await page.getByRole('menuitem',{name:'刷新页面'}).click();
  await expect(rate('用户默认下载速率')).toHaveText('256 KiB/s');
  expect((await request(page,path+'/transfer-rates')).body.effective.download_kib_s).toBe(256);
});

test('administrator manages private/public/contribution quotas and physical budget without private file access', async ({ page, site }) => {
  await login(page, site.origin); const user = await member(page, site); await open(page);
  await expect(admin(page).locator('img')).toHaveCount(0);
  let privateNodeReads = 0; page.on('request', r => { if (/\/api\/v1\/nodes\//u.test(r.url())) privateNodeReads++; });
  const personal = page.getByRole('group',{name:/个人空间配额/});
  const contribution = page.getByRole('group',{name:/公共空间贡献配额/});
  await rowAction(page,memberRow(page),'资源管理');
  await ensureLimits(page,false);await personal.getByLabel('字节上限', { exact: true }).fill('2097152');
  await ensureLimits(page,false);await personal.getByLabel('节点上限', { exact: true }).fill('200');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '用户资源已更新')).toContainText('用户资源已更新');
  const detail = (await request(page, `/api/v1/admin/users/${user.id}`)).body;
  const privateQuota = await request(page, `/api/v1/admin/spaces/${detail.private_space_id}/quota`);
  expect(privateQuota.body.quota.limit).toEqual({ bytes: '2097152', nodes: '200' });
  await ensureLimits(page,false);await personal.getByLabel('节点上限', { exact: true }).fill('0');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '低于当前已用加预留')).toContainText('低于当前已用加预留');
  await closeDialogs(page);
  await ensureLimits(page,false);
  await expect(personal.getByLabel('节点上限', { exact: true })).toHaveValue('200');
  await closeDialogs(page);
  await rowAction(page,memberRow(page),'资源管理');
  await ensureLimits(page,false);await contribution.getByLabel('字节上限', { exact: true }).fill('1048576');
  await ensureLimits(page,false);await contribution.getByLabel('节点上限', { exact: true }).fill('15');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '用户资源已更新')).toContainText('用户资源已更新');
  await page.locator('.sidebar').getByRole('menuitem', { name: '资源管理', exact: true }).click();
  await expect(page.getByRole('heading', {name:'资源管理', exact:true})).toBeVisible();
  await page.getByRole('tab',{name:'空间管理'}).click();
  await ensureLimits(page,false);await admin(page).getByLabel('字节上限', { exact: true }).fill('2097152');
  await ensureLimits(page,false);await admin(page).getByLabel('节点上限', { exact: true }).fill('300');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '配额上限已更新')).toContainText('配额上限已更新'); expect(privateNodeReads).toBe(0);
  const spaces = (await request(page, '/api/v1/spaces')).body.items;
  const pub = spaces.find(s => s.kind === 'public'), own = spaces.find(s => s.kind === 'private');
  expect((await request(page, `/api/v1/admin/spaces/${pub.id}/contributions/${user.id}/quota`)).body.quota.limit.nodes).toBe('15');
  expect((await request(page, `/api/v1/admin/spaces/${pub.id}/quota`)).body.quota.limit.nodes).toBe('300');
  // The encrypted instance also reserves space for the storage envelope.
  await request(page, '/api/v1/uploads', 'POST', { client_upload_id: '70000000-0000-4000-8000-000000000004', space_id: own.id, parent_id: own.root_node_id, name: 'budget-fixture', length: '16' }, undefined, 201);
  await page.getByRole('menuitem', {name:'刷新页面', exact:true}).click();
  const storage=(await request(page,'/api/v1/admin/storage')).body;
  const committed=BigInt(storage.retained_bytes)+BigInt(storage.reserved_bytes);
  if(process.env.ANOF_TEST_CONTENT==='encrypted') expect(committed).toBeGreaterThan(16n);
  else expect(committed).toBe(16n);
  await expect(admin(page).locator('dt').filter({ hasText: /^P \+ R$/u }).locator('xpath=following-sibling::dd[1]')).toHaveText(formatBytes(String(committed)));
  await ensureLimits(page,true);await admin(page).getByLabel('内容预算（字节）', { exact: true }).fill('0');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '低于当前已计费内容加预留')).toContainText('低于当前已计费内容加预留');
  await ensureLimits(page,true);await admin(page).getByLabel('内容预算（字节）', { exact: true }).fill('20971520');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '内容预算已更新')).toContainText('内容预算已更新');
  expect((await request(page, '/api/v1/admin/storage')).body.content_budget_bytes).toBe('20971520');
  for (const label of ['隔离（P 的子集）', '不可用（P 的子集）']) await expect(admin(page).getByText(label, { exact: true })).toBeVisible();
});

test('administrator 412 refresh requires a new decision; lost budget response is never replayed', async ({ page, site }) => {
  await login(page, site.origin); const user = await member(page, site); await open(page);
  await rowAction(page,memberRow(page),'资源管理');
  const personal = page.getByRole('group',{name:/个人空间配额/});
  await expect(personal).toBeVisible();
  const detail=(await request(page,`/api/v1/admin/users/${user.id}`)).body;
  const path=`/api/v1/admin/spaces/${detail.private_space_id}/quota`;
  const quota=await request(page,path);await request(page,path,'PUT',{limit:{bytes:'2097152',nodes:'200'}},quota.etag);
  let writes=0;page.on('request',r=>{if(['PATCH','PUT'].includes(r.method()))writes++;});
  await personal.getByLabel('字节上限',{exact:true}).fill('3145728');await admin(page).getByRole('button',{name:'确认',exact:true}).click();
  await expect(notice(page, '资料已发生变化')).toContainText('资料已发生变化');expect(writes).toBe(1);
  await ensureLimits(page,false);await personal.getByLabel('字节上限',{exact:true}).fill('3145728');await admin(page).getByRole('button',{name:'确认',exact:true}).click();
  await expect(notice(page, '用户资源已更新')).toContainText('用户资源已更新');expect(writes).toBe(2);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/v1/admin/storage' && args[1]?.method === 'PUT') { await response.arrayBuffer(); throw new TypeError('Controlled response loss'); }
      return response;
    };
  });
  await page.reload();
  await page.locator('.sidebar').getByRole('menuitem', { name: '资源管理', exact: true }).click();
  await expect(page.getByRole('heading', {name:'资源管理', exact:true})).toBeVisible();
  await page.getByRole('tab',{name:'空间管理'}).click();
  await ensureLimits(page,true);await admin(page).getByLabel('内容预算（字节）', { exact: true }).fill('20971520');
  await admin(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
  await ensureLimits(page,true);await expect(admin(page).getByLabel('内容预算（字节）', { exact: true })).toHaveValue('20971520'); expect(writes).toBe(3);
});

test('bounded invitation paging and late secret delivery after navigation', async ({ page, site }) => {
  await login(page, site.origin);
  for (let i = 0; i < 101; i++) site.secrets.push((await request(page, '/api/v1/admin/invites', 'POST', {}, undefined, 201)).body.token);
  await open(page); await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  await expect(admin(page).locator('.el-table__body-wrapper tr')).toHaveCount(100);
  await admin(page).getByRole('button', { name: '下一页', exact: true }).click();
  await expect(admin(page).locator('.el-table__body-wrapper tr')).toHaveCount(1);
  await admin(page).getByRole('button', { name: '上一页', exact: true }).click();
  await expect(admin(page).locator('.el-table__body-wrapper tr')).toHaveCount(100);
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/v1/admin/invites' && args[1]?.method === 'POST') {
        // 先完成真实小响应的消费，再延迟应用可见结果，避免测试自身等待响应体形成循环。
        await response.clone().arrayBuffer();
        await new Promise(resolve => { window.releaseInviteResponse = resolve; });
      }
      return response;
    };
  });
  await page.reload(); await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  const response = page.waitForResponse(r => r.url().endsWith('/api/v1/admin/invites') && r.request().method() === 'POST');
  await ensureInviteDialog(page);await admin(page).getByRole('dialog',{name:'创建邀请'}).getByRole('button', { name: '确认', exact: true }).click();
  site.secrets.push((await (await response).json()).token);
  await page.waitForFunction(() => typeof window.releaseInviteResponse === 'function');
  await expect(admin(page).getByRole('button',{name:'确认',exact:true})).toBeDisabled();
  await page.evaluate(() => { location.hash = '#/account'; });
  await expect(page.getByRole('heading', { name: '账户资料', exact: true })).toBeVisible();
  await page.evaluate(() => window.releaseInviteResponse());
  await open(page); await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  await expect(page.getByRole('dialog', {name: '邀请码', exact: true})).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test('lost invitation creation response leaves metadata only and never creates a replacement', async ({ page, site }) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/v1/admin/invites' && args[1]?.method === 'POST') { await response.arrayBuffer(); throw new TypeError('Controlled invitation response loss'); }
      return response;
    };
  });
  await login(page, site.origin); await open(page); await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  let creates = 0; page.on('request', r => { if (r.url().endsWith('/api/v1/admin/invites') && r.method() === 'POST') creates++; });
  const response = page.waitForResponse(r => r.url().endsWith('/api/v1/admin/invites') && r.request().method() === 'POST');
  await ensureInviteDialog(page);await admin(page).getByRole('dialog',{name:'创建邀请'}).getByRole('button', { name: '确认', exact: true }).click();
  const token = (await (await response).json()).token;
  site.secrets.push(token);
  await expect(notice(page, '操作结果未知')).toContainText('操作结果未知');
  await expect(admin(page).locator('.el-table__body-wrapper tr')).toHaveCount(1);
  await expect(page.getByRole('dialog', {name: '邀请码', exact: true})).toHaveCount(0);
  await page.getByRole('button', {name:'查看邀请码', exact:true}).click();
  expect(await page.getByRole('textbox', {name:'邀请码', exact:true}).inputValue() === token).toBe(true);
  expect(creates).toBe(1);
});

test('controlled hidden event clears shown invitation secrets; real logout clears them again', async ({ page, site }) => {
  await login(page, site.origin); await open(page);
  await page.locator('.sidebar').getByRole('menuitem', { name: '邀请管理', exact: true }).click();
  await ensureInviteDialog(page);const expiry = admin(page).getByLabel('有效期秒数（1–2592000）');
  await expiry.fill('12345'); await expiry.focus();
  await expiry.evaluate(node => { window.adminDraft = node; });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange')); Reflect.deleteProperty(document, 'visibilityState');
  });
  await expect(page.getByRole('button', { name: '重新核对身份', exact: true })).toBeHidden();
  await expect(expiry).toHaveValue('12345');
  expect(await expiry.evaluate(node => node === window.adminDraft && document.activeElement === node)).toBe(true);
  await page.getByRole('dialog', {name:'创建邀请', exact:true}).getByRole('button', {name:'确认', exact:true}).click();
  const dialog = page.getByRole('dialog', {name:'邀请码', exact:true});
  const token = await dialog.getByRole('textbox').inputValue();
  site.secrets.push(token);
  // Headless Shell 不随 bringToFront 改变可见性；明确注入事件，仅验证应用处理，不冒充桌面切换证据。
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('textbox', {name:'邀请码', exact:true})).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByRole('button', { name: '重新核对身份', exact: true })).toBeHidden();
  await expect(page.getByRole('heading', { name: '邀请管理', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', {name:'邀请码', exact:true})).toHaveCount(0);
  await page.getByRole('button', {name:'查看邀请码', exact:true}).click();
  expect(await dialog.getByRole('textbox').inputValue() === token).toBe(true);
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    configurable:true, value:async () => { throw new DOMException('Denied', 'NotAllowedError'); }
  }));
  await dialog.getByRole('button', {name:'复制并关闭'}).click();
  await expect(notice(page, '请选中邀请码后手动复制')).toBeVisible();
  await expect(dialog.getByRole('textbox', {name:'邀请码', exact:true})).toBeVisible();
  await dialog.getByRole('button', {name:'Close this dialog'}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', {name:'查看邀请码', exact:true}).click();
  await expect(dialog).toBeVisible();
  await request(page, '/api/v1/auth/session', 'DELETE', undefined, undefined, 204);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
  await expect(page.getByRole('heading', {name:'登录', exact:true})).toBeVisible();
  await expect(page.getByRole('textbox', {name:'邀请码', exact:true})).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: '用户管理', exact: true })).toHaveCount(0);
});

async function ensureInviteDialog(page){if(!await page.getByRole('dialog',{name:'创建邀请'}).isVisible())await admin(page).getByRole('button',{name:'创建邀请',exact:true}).click();}

async function ensureLimits(page,storage){
 const dialog=page.getByRole('dialog').filter({has:page.getByRole('button',{name:'确认',exact:true})});
 if(await dialog.isVisible())return;
 if(storage)await admin(page).getByRole('button',{name:'修改内容预算',exact:true}).click();
 else if(new URL(page.url()).hash === '#/admin/users')await rowAction(page,memberRow(page),'资源管理');
 else await admin(page).getByRole('button',{name:'修改配额',exact:true}).click();
}

test('batch deletion rejects the wrong password then reconciles a lost accepted reply by original ID', async ({page, site}) => {
  const endpoint = '/api/v1/admin/user-deletions/batch';
  await page.addInitScript(endpoint => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (window.dropDeletionReply && args[0] === endpoint && response.status === 200) {
        const reply = await response.json();
        if (reply.items[0].outcome === 'SUCCEEDED') throw new TypeError('Controlled accepted response loss');
      }
      return response;
    };
  }, endpoint);
  await login(page, site.origin);
  const target = await member(page, site);
  const path = '/api/v1/admin/users/' + target.id;
  const detail = await request(page, path);
  await request(page, path, 'PATCH', {enabled: false}, detail.etag);
  await open(page);
  const select = async password => {
    await memberRow(page).getByRole('checkbox').check();
    await page.locator('.admin .selection-toolbar').getByRole('button', {name:'注销用户', exact:true}).click();
    const dialog = page.getByRole('dialog', {name:'注销用户', exact:true});
    await dialog.getByLabel('管理员当前密码').fill(password);
    await dialog.getByRole('button', {name:'确认注销'}).click();
  };
  const writes = [];
  page.on('request', r => { if (r.url().endsWith(endpoint)) writes.push(r.method()); });
  const wrong = 'wrong-fixture-password';
  site.secrets.push(wrong);
  const rejected = page.waitForResponse(r => r.url().endsWith(endpoint));
  await select(wrong);
  expect((await rejected).status()).toBe(403);
  await request(page, path + '/deletion', 'GET', undefined, undefined, 404);
  await page.evaluate(() => { window.dropDeletionReply = true; });
  const reconciled = page.waitForResponse(r => r.url().endsWith(path + '/deletion') && r.status() === 200);
  await select(adminPassword);
  await reconciled;
  await expect(memberRow(page)).toHaveCount(0);
  expect((await request(page, '/api/v1/users/me')).body.role).toBe('administrator');
  expect((await request(page, '/api/v1/admin/user-deletions')).body.items.some(t => t.user_id === target.id)).toBe(true);
  expect(writes).toEqual(['POST', 'POST']);
});

test('single delegated deletion and the read-only processing and blocked task views', async ({page, site}) => {
  await login(page, site.origin);
  const user = await member(page, site);
  await open(page);
  await rowAction(page, memberRow(page), '注销用户');
  const confirm = page.getByRole('dialog', {name:'注销用户', exact:true});
  await confirm.getByLabel('管理员当前密码').fill(adminPassword);
  const response = page.waitForResponse(r => r.url().endsWith('/users/' + user.id + '/deletion') && r.request().method() === 'POST');
  await confirm.getByRole('button', {name:'确认注销'}).click();
  expect((await response).status()).toBe(202);
  await expect(memberRow(page)).toHaveCount(0);
  const task = (await request(page, '/api/v1/admin/users/' + user.id + '/deletion')).body;
  const first = page.waitForResponse(r => r.url().includes('/admin/user-deletions?') && r.url().includes('PROCESSING'));
  await page.getByRole('button', {name:'查看正在注销的用户'}).click();
  expect((await first).status()).toBe(200);
  const dialog = page.getByRole('dialog', {name:'正在注销的用户'});
  await expect(dialog.locator('.el-table')).toBeVisible();
  expect(await dialog.evaluate(node => {
    const table = node.querySelector('.el-table').getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return table.left >= bounds.left && table.right <= bounds.right + 1;
  })).toBe(true);
  // Control the short-lived states independently of the background cleanup worker.
  await page.route('**/api/v1/admin/user-deletions?**', route => {
    const state = new URL(route.request().url()).searchParams.get('state');
    return route.fulfill({json:{items:[{...task, state, phase:'PRIVATE_TREE', reason:state === 'BLOCKED' ? 'INTEGRITY_ERROR' : null,
      login_name:state === 'BLOCKED' ? null : user.login}], next_cursor:null}});
  });
  await dialog.getByRole('button', {name:'刷新', exact:true}).click();
  await expect(dialog.getByRole('cell', {name:user.login, exact:true})).toBeVisible();
  await dialog.getByText('受阻', {exact:true}).first().click();
  await expect(dialog.getByText('完整性错误，需管理员检查实例')).toBeVisible();
  await expect(dialog.getByRole('cell', {name:user.id})).toBeVisible();
  await dialog.getByRole('button', {name:'关闭', exact:true}).click();
  await expect(dialog).toHaveCount(0);
});

test('selected invitations are revoked by one batch request', async ({page, site}) => {
  await login(page, site.origin);
  for (let i=0; i<2; i++) site.secrets.push((await request(page,'/api/v1/admin/invites','POST',{},undefined,201)).body.token);
  await open(page);
  await page.getByRole('menuitem',{name:'邀请管理',exact:true}).click();
  await page.locator('.admin .el-table__header-wrapper').getByRole('checkbox').check();
  await page.getByRole('button',{name:'撤销所选'}).click();
  const result = page.waitForResponse(r=>r.url().endsWith('/invites/batch/revoke'));
  await page.getByRole('button',{name:'确认撤销邀请'}).click();
  expect((await (await result).json()).items.map(i=>i.outcome)).toEqual(['SUCCEEDED','SUCCEEDED']);
  await expect(page.locator('.admin .el-table__body-wrapper tr').filter({hasText:'已撤销'})).toHaveCount(2);
});

async function checkLoginFailure(visitor, origin, name, disabled = false) {
  await visitor.goto(origin + '/#/login');
  await visitor.getByLabel('登录名', {exact: true}).fill(name);
  await visitor.getByLabel('密码', {exact: true}).fill(disabled ? 'member-admin-test-password' : 'incorrect-password');
  const result = visitor.waitForResponse(r => r.url().endsWith('/api/v1/auth/sessions') && r.request().method() === 'POST');
  await visitor.getByRole('button', {name: '登录', exact: true}).click();
  const response = await result;
  expect(response.status()).toBe(disabled ? 403 : 401);
  expect((await response.json()).error.code).toBe(disabled ? 'ACCOUNT_DISABLED' : 'INVALID_CREDENTIALS');
  const message = disabled ? '账户已禁用，请联系管理员。' : '账户或密码错误。';
  await expect(notice(visitor, message)).toHaveText(message);
}

// Separate instances keep registration and login attempts within the per-source burst limit.
test('login rejection gives the same message for a wrong password and a missing account', async ({page, site}) => {
  await checkLoginFailure(page, site.origin, 'administrator');
  await page.reload();
  await checkLoginFailure(page, site.origin, 'missing_user');
});

test('login rejection reports a disabled account only after a correct password', async ({page, site}) => {
  await login(page, site.origin);
  const user = await member(page, site);
  const path = '/api/v1/admin/users/' + user.id;
  const detail = await request(page, path);
  await request(page, path, 'PATCH', {enabled: false}, detail.etag);
  const visitor = await (await site.context()).newPage();
  await checkLoginFailure(visitor, site.origin, 'member_one');
  await visitor.reload();
  await checkLoginFailure(visitor, site.origin, 'member_one', true);
});

test('revoked invitation can be reviewed until deleted and a lost deletion reply is retried explicitly', async ({page, site}) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    let lose = true;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (lose && args[1]?.method === 'DELETE' && args[0].endsWith('/history')) {
        lose = false;
        await response.arrayBuffer();
        throw new TypeError('Controlled deletion response loss');
      }
      return response;
    };
  });
  await login(page, site.origin);
  const base = '/api/v1/admin/invites';
  const {invite, token} = (await request(page, base, 'POST', {}, undefined, 201)).body;
  site.secrets.push(token);
  const path = base + '/' + invite.id;
  await request(page, path + '/revoke', 'POST', undefined, undefined, 204);
  await open(page);
  await page.getByRole('menuitem', {name:'邀请管理', exact:true}).click();
  const row = admin(page).locator('.el-table__body-wrapper tr').first();
  await expect(row).toContainText('已撤销');
  const dialog = page.getByRole('dialog', {name:'邀请码', exact:true});
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    configurable:true, value:() => new Promise(done => { window.finishCopy = done; })
  }));
  await rowAction(page, row, '查看邀请码');
  expect(await dialog.getByRole('textbox').inputValue() === token).toBe(true);
  await dialog.getByRole('button', {name:'复制并关闭'}).click();
  await dialog.getByRole('button', {name:'Close this dialog'}).click();
  await expect(dialog).toHaveCount(0);
  await rowAction(page, row, '查看邀请码');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.finishCopy());
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', {name:'Close this dialog'}).click();
  await expect(dialog).toHaveCount(0);

  let deletes = 0;
  page.on('request', r => { if (r.url().endsWith(path + '/history')) deletes++; });
  await rowAction(page, row, '删除记录');
  await expect(page.getByRole('dialog')).toContainText('所有管理员');
  await confirm(page, '删除');
  await expect(notice(page, '删除结果未知')).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(deletes).toBe(1);
  await page.getByRole('button', {name:/重试删除结果未知/}).click();
  await expect(page.getByRole('dialog')).toContainText(invite.id);
  await confirm(page, '删除');
  await expect(notice(page, '无法确认此前的删除结果')).toBeVisible();
  await expect(page.getByRole('button', {name:/重试删除结果未知/})).toHaveCount(0);
  expect(deletes).toBe(2);
  await request(page, path + '/reveal', 'POST', {}, undefined, 404);
});

test('mixed invitation deletion removes active and revoked records and reports a concurrent deletion', async ({page, site}) => {
  await login(page, site.origin);
  const base = '/api/v1/admin/invites';
  const entries = [];
  for (let i=0; i<3; i++) {
    const entry = (await request(page,base,'POST',{},undefined,201)).body;
    site.secrets.push(entry.token);
    entries.push(base + '/' + entry.invite.id);
  }
  const [active, revoked, missing] = entries;
  await request(page, revoked + '/revoke', 'POST', undefined, undefined, 204);
  await open(page);
  await page.getByRole('menuitem', {name:'邀请管理', exact:true}).click();
  await admin(page).locator('.el-table__header-wrapper').getByRole('checkbox').check();
  const other = await (await site.context()).newPage();
  await login(other, site.origin);
  await request(other, missing + '/history', 'DELETE', undefined, undefined, 204);
  await page.getByRole('button', {name:'删除所选'}).click();
  await expect(page.getByRole('dialog')).toContainText('立即失效');
  const result = page.waitForResponse(r => r.url().endsWith('/invites/batch/delete'));
  await confirm(page, '删除');
  expect((await result).status()).toBe(200);
  await expect(notice(page, '已删除 2 项，拒绝 1 项')).toContainText('资源不可见或已不存在');
  const rows = admin(page).locator('.el-table__body-wrapper tr');
  await expect(rows).toHaveCount(0);
  for (const path of [active,revoked]) await request(page, path+'/reveal', 'POST', {}, undefined, 404);

  const stale = (await request(page,base,'POST',{},undefined,201)).body;
  site.secrets.push(stale.token);
  await page.getByRole('menuitem',{name:'刷新页面'}).click();
  await expect(rows).toHaveCount(1);
  await request(other, base+'/'+stale.invite.id+'/history', 'DELETE', undefined, undefined, 204);
  await rowAction(page, rows.first(), '查看邀请码');
  await expect(notice(page, '邀请记录不存在')).toBeVisible();
  await expect(page.getByRole('button', {name:'创建邀请'})).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole('dialog', {name:'邀请码', exact:true})).toHaveCount(0);
});

test('an active invitation can be deleted directly without revocation', async ({page, site}) => {
  await login(page,site.origin);
  const base='/api/v1/admin/invites';
  const {invite,token}=(await request(page,base,'POST',{},undefined,201)).body;
  site.secrets.push(token);
  await open(page);
  await page.getByRole('menuitem',{name:'邀请管理',exact:true}).click();
  const row=admin(page).locator('.el-table__body-wrapper tr').first();
  await rowAction(page,row,'删除记录');
  await expect(page.getByRole('dialog')).toContainText('已注册账户不受影响');
  const result=page.waitForResponse(r=>r.url().endsWith(base+'/'+invite.id+'/history'));
  await confirm(page,'删除');
  expect((await result).status()).toBe(204);
  await expect(notice(page,'邀请记录已删除')).toBeVisible();
  await expect(row).toHaveCount(0);
  await request(page,base+'/'+invite.id+'/reveal','POST',{},undefined,404);
});

test('resource loading can be cancelled and a late read cannot replace the next draft', async ({page,site}) => {
  await page.addInitScript(()=>{
    const original = window.fetch;
    let pending = true;
    window.fetch = async (...args)=>{
      if (!pending || !/^\/api\/v1\/admin\/users\/[^/?]+$/u.test(args[0])) return original(...args);
      pending = false;
      const response = await original(...args);
      await response.clone().arrayBuffer();
      await new Promise(release=>{window.releaseResource = release;});
      return response;
    };
  });
  await login(page,site.origin);
  await open(page);
  const first = admin(page).locator('.el-table__body-wrapper tr').first();
  const dialog = page.getByRole('dialog',{name:/资源管理/});
  await rowAction(page,first,'资源管理');
  await page.waitForFunction(()=>typeof window.releaseResource==='function');
  await expect(dialog.locator('.el-skeleton').first()).toBeVisible();
  await expect(dialog.getByRole('button',{name:'确认',exact:true})).toBeDisabled();
  await dialog.getByRole('button',{name:'取消'}).click();
  await expect(dialog).toHaveCount(0);
  await rowAction(page,first,'资源管理');
  const input = dialog.getByLabel('上传并发',{exact:true});
  await input.fill('3');
  await page.evaluate(()=>window.releaseResource());
  await expect(input).toHaveValue('3');
  await dialog.getByRole('button',{name:'取消'}).click();
});

test('quota defaults and runtime isolate old accounts, stale edits and background polling',async({page,site})=>{
  await login(page,site.origin);
  const old=await member(page,site);
  const other=await (await site.context()).newPage();
  await login(other,site.origin);
  const defaults='/api/v1/admin/quota-defaults';
  const publicSpace=(await request(page,'/api/v1/spaces')).body.items.find(s=>s.kind==='public');
  async function limits(id){
    const detail=(await request(page,'/api/v1/admin/users/'+id)).body;
    const base='/api/v1/admin/spaces/';
    return {
      private:(await request(page,base+detail.private_space_id+'/quota')).body.quota.limit,
      contribution:(await request(page,base+publicSpace.id+'/contributions/'+id+'/quota')).body.quota.limit
    };
  }
  const before=await limits(old.id);
  await open(page);
  let polls=0, writes=0;
  page.on('request',r=>{
    if(r.url().endsWith('/admin/runtime'))polls++;
    if(r.url().endsWith(defaults) && r.method()==='PUT')writes++;
  });
  await page.getByRole('menuitem',{name:'资源管理',exact:true}).click();
  await expect(admin(page)).toContainText('其中匿名下载');
  const sampled=admin(page).locator('dt').filter({hasText:'传输采样时间'}).locator('xpath=following-sibling::dd[1]');
  await expect(sampled).toHaveText(/[0-9]/u);
  const first=await sampled.textContent();
  await expect(sampled).not.toHaveText(first,{timeout:14000});
  expect(polls).toBe(1);
  await page.getByRole('tab',{name:'分享管理'}).click();
  await expect(admin(page).getByText('访客会话有效期')).toBeVisible();
  await page.getByRole('tab',{name:'空间管理'}).click();
  await page.getByRole('button',{name:'修改默认配额'}).click();
  const dialog=page.getByRole('dialog',{name:'修改默认配额'});
  const confirm=dialog.getByRole('button',{name:'确认',exact:true});
  const nodes=dialog.getByLabel('个人空间节点上限');
  await nodes.fill('0');
  await confirm.click();
  await expect(notice(page,'节点至少为 1')).toBeVisible();
  expect(writes).toBe(0);
  const latest=await request(other,defaults);
  const next={private:{bytes:'1234567',nodes:'111'},contribution:{bytes:'0',nodes:'22'}};
  await request(other,defaults,'PUT',next,latest.etag);
  await nodes.fill('123');
  await confirm.click();
  await expect(notice(page,'资料已发生变化')).toBeVisible();
  await expect(nodes).toHaveValue('111');
  expect(writes).toBe(1);
  await nodes.fill('123');
  await confirm.click();
  await expect(notice(page,'默认配额已更新')).toBeVisible();
  expect(writes).toBe(2);
  next.private.nodes='123';
  expect((await request(other,defaults)).body).toEqual(next);
  expect(await limits(old.id)).toEqual(before);
  const secret=(await request(page,'/api/v1/admin/invites','POST',{},undefined,201)).body.token;
  const password='new-account-1234';
  site.secrets.push(secret,password);
  const fresh=(await request(page,'/api/v1/auth/register','POST',{
    login:'new_account',display_name:'New',password,invite_token:secret,credential_mode:'cookie'
  },undefined,201)).body;
  expect(await limits(fresh.id)).toEqual(next);
  await page.waitForTimeout(10500);
  expect(polls).toBe(1);
});

test('lost default quota response rechecks the independent resource and does not replay the write',async({page,site})=>{
  await page.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async (...args)=>{
      const response=await original(...args);
      if(args[0]==='/api/v1/admin/quota-defaults' && args[1]?.method==='PUT'){
        await response.arrayBuffer();
        throw new TypeError('Controlled reply loss');
      }
      return response;
    };
  });
  await login(page,site.origin);
  await open(page);
  const methods=[];
  page.on('request',r=>{if(r.url().endsWith('/admin/quota-defaults'))methods.push(r.method());});
  await page.getByRole('menuitem',{name:'资源管理',exact:true}).click();
  await page.getByRole('tab',{name:'空间管理'}).click();
  await page.getByRole('button',{name:'修改默认配额'}).click();
  const dialog=page.getByRole('dialog',{name:'修改默认配额'});
  const bytes=dialog.getByLabel('个人空间字节上限');
  await bytes.fill('9007199254740993');
  await dialog.getByRole('button',{name:'确认',exact:true}).click();
  await expect(notice(page,'操作结果未知')).toBeVisible();
  await expect(bytes).toHaveValue('9007199254740993');
  await dialog.getByRole('button',{name:'取消'}).click();
  await expect(admin(page).getByRole('button',{name:'修改默认配额'})).toBeEnabled();
  expect(methods).toEqual(['GET','PUT','GET']);
});

const recordButton=(page,name)=>page.getByRole('button',{name,exact:true});
const recordMenu=(page,name)=>page.getByRole('menuitem',{name,exact:true});
async function recordChoice(page,index,name){
  await page.locator('.filters .el-select').nth(index).click();
  await page.getByRole('option',{name,exact:true}).click();
}

test('activity records show personal and member login details, isolate roles and honor deletion redaction',async({page,site})=>{
  await login(page,site.origin);
  const user=await member(page,site);
  const visitor=await (await site.context()).newPage();
  await login(visitor,site.origin,user.login,'member-admin-test-password');
  let auditReads=0;
  visitor.on('request',r=>{if(r.url().includes('/admin/audit-events'))auditReads++;});
  const initial=visitor.waitForResponse(r=>r.url().includes('/me/security-events?'));
  await visitor.getByText('登录与安全',{exact:true}).click();
  await recordMenu(visitor,'安全记录').click();
  const received=await initial;
  expect(received.status()).toBe(200);
  const hasLogin=(await received.json()).items.some(row=>row.type==='login_succeeded');
  expect(hasLogin).toBe(true);
  await expect(visitor.locator('.data-table').getByText('登录成功',{exact:true})).toBeVisible();
  await expect(visitor.getByText('每页最多 50 项')).toBeVisible();
  await recordChoice(visitor,0,'登录会话');
  await recordChoice(visitor,1,'登录成功');
  const search=visitor.waitForResponse(r=>r.url().includes('/me/security-events?')&&r.url().includes('type=login_succeeded'));
  await recordButton(visitor,'查询').click();
  expect(new URL((await search).url()).searchParams.get('category')).toBe('session');
  await recordButton(visitor,'详情').click();
  await expect(visitor.locator('dl')).toContainText('登录时 IP');
  await recordButton(visitor,'返回列表').click();
  await visitor.goto(site.origin+'/#/admin/audit');
  await expect(notice(visitor,'此入口仅供管理员使用')).toBeVisible();
  await expect(recordMenu(visitor,'管理记录')).toHaveCount(0);
  expect(auditReads).toBe(0);
  await open(page);
  await rowAction(page,memberRow(page),'安全记录');
  const dialog=page.getByRole('dialog',{name:'安全记录'});
  await expect(dialog).toContainText(user.id);
  await recordButton(dialog.getByRole('row').filter({hasText:'登录成功'}),'详情').click();
  await expect(dialog.locator('dl')).toContainText('登录时 IP');
  await expect(recordButton(dialog,'退出其他所有登录')).toHaveCount(0);
  await recordButton(dialog,'关闭').click();
  // Keep the original user row in this tab while another administrator action deletes the member.
  const path='/api/v1/admin/users/'+user.id;
  const profile=await request(page,path);
  await request(page,path+'/deletion','POST',{current_password:adminPassword},profile.etag,202);
  await rowAction(page,memberRow(page),'安全记录');
  await recordButton(dialog.getByRole('row').filter({hasText:'登录成功'}),'详情').click();
  await expect(dialog.locator('dl')).toContainText('Cookie');
  await expect(dialog.locator('dl')).not.toContainText('登录时 IP');
  await expect(dialog.locator('dl')).not.toContainText('客户端');
});

test('activity records filter audit by actor or subject and recover expired cursors after restart',async({page,site})=>{
  await login(page,site.origin);
  const actor=(await request(page,'/api/v1/users/me')).body.id;
  const subject=await member(page,site);
  await request(page,'/api/v1/admin/invites','POST',{},undefined,201).then(r=>site.secrets.push(r.body.token));
  await page.locator('.sidebar .el-sub-menu__title', {hasText:'管理员管理'}).click();
  const initial=page.waitForResponse(r=>r.url().includes('/admin/audit-events?'));
  let errors=0;
  page.on('pageerror',()=>errors++);
  await recordMenu(page,'管理记录').click();
  const received=await initial;
  expect(received.status()).toBe(200);
  expect((await received.json()).items.some(row=>row.type==='user_registered')).toBe(true);
  try {
    await expect(page.locator('.data-table').getByText('注册账户',{exact:true})).toBeVisible();
  } catch(error){
    const counts=await page.evaluate(()=>({
      rows:document.querySelectorAll('.data-table tbody tr').length,
      notices:document.querySelectorAll('.anof-notification').length,
      heading:document.querySelector('h2')?.textContent==='管理记录',
      failed:document.body.innerText.includes('读取失败'),
      loading:document.querySelector('.data-table')?.getAttribute('aria-busy')==='true'
    }));
    test.info().annotations.push({type:'safe-failure',description:'Audit diagnostic: '+JSON.stringify({...counts,errors})});
    throw error;
  }
  await page.getByLabel('用户 ID',{exact:true}).fill(subject.id);
  await recordButton(page,'查询').click();
  await expect(recordButton(page,'详情')).toHaveCount(1);
  await recordButton(page,'详情').click();
  await expect(page.locator('dl')).toContainText('注册流程');
  await expect(page.locator('dl')).toContainText('邀请 ID');
  await recordButton(page,'返回列表').click();
  await page.getByLabel('用户 ID',{exact:true}).fill(actor);
  await page.getByLabel('每页条数',{exact:true}).fill('1');
  await recordChoice(page,0,'邀请');
  await recordButton(page,'查询').click();
  await expect(page.getByText('每页最多 1 项')).toBeVisible();
  await expect(recordButton(page,'下一页')).toBeEnabled();
  const calls=[];
  page.on('response',r=>{
    if(!r.url().includes('/admin/audit-events?'))return;
    const q=new URL(r.url()).searchParams;
    calls.push([r.status(),q.has('cursor'),q.get('limit'),q.get('category'),q.get('user_id')===actor]);
  });
  await recordButton(page,'下一页').click();
  await expect(recordButton(page,'上一页')).toBeEnabled();
  await recordMenu(page,'刷新页面').click();
  await expect(recordButton(page,'下一页')).toBeEnabled();
  await site.restart();
  await recordButton(page,'下一页').click();
  await expect.poll(()=>calls.length).toBe(4);
  expect(calls).toEqual([200,200,400,200].map((status,i)=>[status,i%2===0,'1','invitation',true]));
  await expect(recordButton(page,'上一页')).toBeDisabled();
  await page.getByLabel('用户 ID',{exact:true}).fill(crypto.randomUUID());
  await recordButton(page,'查询').click();
  await expect(page.getByText('没有符合条件的记录。')).toBeVisible();
});

const statsPath='/api/v1/admin/storage/statistics';
const statsTab=(page,label='存储统计')=>page.getByRole('tab',{name:label,exact:true});
const statisticsPanel=page=>page.getByRole('tabpanel',{name:'存储统计'});
const statValue=(page,label)=>statisticsPanel(page).getByText(label,{exact:true}).locator('xpath=following-sibling::dd[1]');
async function openResources(page){
  await expect(page.locator('.account-facts')).toHaveAttribute('aria-busy','false');
  await page.locator('.sidebar .el-sub-menu__title', {hasText:'管理员管理'}).click();
  const [overview,quota]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/admin/overview')),
    page.waitForResponse(r=>r.url().includes('/admin/spaces/') && r.url().endsWith('/quota')),
    recordMenu(page,'资源管理').click()
  ]);
  expect([overview.status(),quota.status()]).toEqual([200,200]);
  await expect(admin(page).getByText('传输采样时间').locator('xpath=following-sibling::dd[1]')).toHaveText(/[0-9]/u);
}
async function readStats(page,enter=false){
  const reading=page.waitForResponse(r=>r.url().endsWith(statsPath));
  if(enter)await statsTab(page).click();
  else await recordMenu(page,'刷新页面').click();
  const response=await reading;
  expect(response.status()).toBe(200);
  await expect(recordMenu(page,'刷新页面')).toHaveAttribute('aria-disabled','false');
  await expect(statValue(page,'快照时间')).toHaveText(/[0-9]/u);
  await expect(statisticsPanel(page).locator('tbody tr')).toHaveCount(3);
  // Read the actual displayed totals, without a second API call or a cached response body.
  return statisticsPanel(page).evaluate(panel=>{
    const fields=Object.fromEntries([...panel.querySelectorAll('dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent]));
    const bytes=value=>value.match(/（(\d+) 字节）/u)[1];
    const trees=[...panel.querySelectorAll('tbody tr')].map(row=>{
      const [,files,directories,size]=[...row.querySelectorAll('td')].map(cell=>cell.textContent.trim());
      return {files,directories,logical_bytes:bytes(size)};
    });
    return {live:trees[0],trash:trees[1],unique_objects:fields['唯一对象数'],extra_references:fields['额外引用数'],
      retained_bytes:bytes(fields['保留量']),saved_bytes:bytes(fields['节省空间']),unique_bytes:bytes(fields['唯一原文大小']),
      shared_objects:fields['共享对象数'],envelope_bytes:bytes(fields['加密封装开销']),index_bytes:bytes(fields['索引开销']),
      reserved_bytes:bytes(fields['物理预留量'])};
  });
}

test('storage statistics distinguish copies, independent uploads, trash, purge and physical reservations',async({page,site})=>{
  await login(page,site.origin);
  const space=(await request(page,'/api/v1/spaces')).body.items.find(s=>s.kind==='private');
  const parent={space_id:space.id,parent_id:space.root_node_id};
  const nodes=await publishFiles(page,space,{'original.bin':'12345678'});
  const original='/api/v1/nodes/'+nodes['original.bin'];
  let reads=0,overviews=0;
  page.on('request',r=>{
    if(r.url().endsWith(statsPath))reads++;
    if(r.url().endsWith('/admin/overview'))overviews++;
  });
  await openResources(page);
  await statsTab(page,'空间管理').click();
  expect(reads).toBe(0);
  const first=await readStats(page,true);
  expect(first.live).toEqual({files:'1',directories:'0',logical_bytes:'8'});
  const encrypted=process.env.ANOF_TEST_CONTENT==='encrypted';
  for(const field of ['envelope_bytes','index_bytes'])expect(BigInt(first[field])>0n).toBe(encrypted);
  expect(BigInt(first.retained_bytes)).toBe(8n+BigInt(first.envelope_bytes)+BigInt(first.index_bytes));
  const folder=await request(page,'/api/v1/nodes','POST',{...parent,name:'folder'},undefined,201);
  const source=await request(page,original);
  await request(page,original+'/copy','POST',{...parent,parent_id:folder.body.id,name:'copy.bin'},source.etag,201);
  const copy=await readStats(page);
  expect(copy.live.logical_bytes).toBe('16');
  expect(copy.retained_bytes).toBe(first.retained_bytes);
  expect(copy.shared_objects).toBe('1');
  expect(copy.extra_references).toBe('1');
  await expect(statValue(page,'节省空间')).toContainText('（8 字节）');
  await publishFiles(page,space,{'same.bin':'12345678'});
  const duplicate=await readStats(page);
  expect(duplicate.unique_objects).toBe('2');
  expect(duplicate.unique_bytes).toBe('16');
  expect(duplicate.saved_bytes).toBe('8');
  expect(BigInt(duplicate.retained_bytes)).toBe(BigInt(first.retained_bytes)*2n);
  const folderPath='/api/v1/nodes/'+folder.body.id;
  const removed=await request(page,folderPath,'DELETE',undefined,(await request(page,folderPath)).etag);
  const trash=await readStats(page);
  expect(trash.trash).toEqual({files:'1',directories:'1',logical_bytes:'8'});
  expect(trash.retained_bytes).toBe(duplicate.retained_bytes);
  await expect(statisticsPanel(page).getByRole('row').filter({hasText:'合计'})).toContainText('（24 字节）');
  await request(page,'/api/v1/trash/'+removed.body.id,'DELETE',undefined,removed.etag,204);
  const purged=await readStats(page);
  expect(purged.extra_references).toBe('0');
  expect(purged.saved_bytes).toBe('0');
  expect(purged.shared_objects).toBe('0');
  expect(purged.retained_bytes).toBe(duplicate.retained_bytes);
  const upload=await request(page,'/api/v1/uploads','POST',{...parent,name:'partial.bin',length:'10',client_upload_id:crypto.randomUUID()},undefined,201);
  expect(await page.evaluate(async id=>(await fetch('/api/v1/uploads/'+id,{method:'PATCH',
    headers:{'X-ANOF-Request':'1','Upload-Offset':'0','Content-Type':'application/offset+octet-stream'},body:new Blob(['abcd'])})).status,upload.body.id)).toBe(204);
  const active=await readStats(page);
  await expect(statValue(page,'活动上传数')).toHaveText('1');
  await expect(statValue(page,'已确认量')).toContainText('（4 字节）');
  await expect(statValue(page,'未写入量')).toContainText('（6 字节）');
  expect(BigInt(active.reserved_bytes)>10n).toBe(encrypted);
  await expect(statValue(page,'物理预留量')).toContainText('（'+active.reserved_bytes+' 字节）');
  expect(reads).toBe(6);
  expect(overviews).toBe(1);
  await statsTab(page,'空间管理').click();
  await expect(admin(page).getByText('唯一对象数')).toHaveCount(0);
  const budget=page.waitForResponse(r=>r.url().endsWith('/admin/storage')&&r.request().method()==='GET');
  await recordButton(page,'修改内容预算').click();
  expect((await budget).headers().etag).toBeTruthy();
});

test('storage statistics cancel late reads, expose query IDs, recover manually and clear on identity loss',async({page,site})=>{
  const requestId=crypto.randomUUID();
  // Hold delivery of a real response at the fetch boundary. The server and browser can finish the read.
  await page.addInitScript(({statsPath,requestId})=>{
    const original=window.fetch;
    window.statsReads=0;
    window.fetch=async(path,init)=>{
      if(path!==statsPath)return original(path,init);
      const attempt=++window.statsReads;
      if(attempt===1){
        const response=await original(path,init);
        const data=await response.arrayBuffer();
        window.statsSignal=init.signal;
        await new Promise(resolve=>{window.releaseStats=resolve;});
        return new Response(data,{status:response.status,headers:response.headers});
      }
      if(attempt<4){
        const code=attempt===2?'QUERY_LIMIT_EXCEEDED':'TEMPORARILY_UNAVAILABLE';
        return Response.json({error:{request_id:requestId,message:'Busy',details:{},code}},{status:503});
      }
      return original(path,init);
    };
  },{statsPath,requestId});
  await login(page,site.origin);
  await openResources(page);
  try {
    await statsTab(page).click();
    await expect.poll(()=>page.evaluate(()=>!!window.releaseStats)).toBe(true);
    await expect(recordMenu(page,'刷新页面')).toHaveAttribute('aria-disabled','true');
    await expect(statisticsPanel(page).locator('.el-skeleton').first()).toBeVisible();
    await statsTab(page,'传输管理').click();
    await expect(admin(page).getByText('唯一对象数')).toHaveCount(0);
    await expect(recordMenu(page,'刷新页面')).not.toHaveAttribute('aria-disabled','true');
    expect(await page.evaluate(()=>window.statsSignal.aborted)).toBe(true);
  } finally { await page.evaluate(()=>window.releaseStats?.()); }
  await statsTab(page).click();
  const alert=statisticsPanel(page).getByRole('alert');
  await expect(alert).toContainText(requestId);
  await expect(statisticsPanel(page).locator('dd')).toHaveCount(0);
  expect(await page.evaluate(()=>window.statsReads)).toBe(2);
  await recordMenu(page,'刷新页面').click();
  await expect(alert).toContainText('服务暂不可用');
  await expect(alert).not.toContainText(requestId);
  await readStats(page);
  expect(await page.evaluate(()=>window.statsReads)).toBe(4);
  await request(page,'/api/v1/auth/session','DELETE',undefined,undefined,204);
  await recordMenu(page,'刷新页面').click();
  await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
  await expect(page.getByText('唯一对象数')).toHaveCount(0);
});

test('storage statistics stay absent when the capability is off',async({page,site})=>{
  let reads=0;
  page.on('request',r=>{if(r.url().endsWith(statsPath))reads++;});
  await page.addInitScript(()=>{
    const original=window.fetch;
    window.fetch=async(path,init)=>{
      const response=await original(path,init);
      if(path!=='/api/v1/server/info')return response;
      const info=await response.json();
      info.capabilities.storage_statistics=false;
      return Response.json(info);
    };
  });
  await login(page,site.origin);
  await openResources(page);
  await expect(statsTab(page,'分享管理')).toBeVisible();
  await expect(statsTab(page)).toHaveCount(0);
  await statsTab(page,'空间管理').click();
  expect(reads).toBe(0);
});
