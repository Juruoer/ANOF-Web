import {rowAction as action} from './actions.mjs';
import { test, expect, login, notice } from './fixture.mjs';

// 仅准备小型测试数据；上传队列、断点记录及完整下载验收不属于这些用例。
async function request(page, path, method = 'GET', body, etag, expected = 200) {
  const result = await page.evaluate(async ({ path, method, body, etag }) => {
    const response = await fetch(path, { method, credentials: 'same-origin', mode: 'same-origin', referrerPolicy: 'same-origin', headers: {
      ...(method === 'GET' ? {} : { 'X-ANOF-Request': '1' }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(etag ? { 'If-Match': etag } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, etag: response.headers.get('etag'), body: response.status === 204 ? null : await response.json() };
  }, { path, method, body, etag });
  expect(result.status).toBe(expected); return result;
}
const drive = page => page.locator('.drive');
const row = (page, name) => drive(page).locator('.el-table__body-wrapper tr').filter({ has: page.getByText(name, {exact:true}) });

async function rowAction(page,name,actionName) {
 await action(page,row(page,name),actionName);
}

async function open(page, kind = '个人') {
  await page.getByRole('menuitem', { name: '文件管理', exact: true }).click();
  await page.locator('.sidebar').getByRole('menuitem',{name:kind==='个人'?'个人空间':'公共空间',exact:true}).click();
  await expect(drive(page).getByRole('navigation',{name:'目录路径'})).toBeVisible();
}
async function submit(page, name, expected) {
  await drive(page).getByLabel('名称', { exact: true }).fill(name);
  await drive(page).getByRole('button', { name: '确认', exact: true }).click();
  await expect(notice(page, expected)).toContainText(expected);
}
async function chooseRoot(page, kind = '个人') {
  await drive(page).getByRole('button', { name: `目标：${kind}空间`, exact: true }).click();
  await expect(drive(page).getByRole('navigation',{name:'当前目标路径'})).toBeVisible();
}
async function mkdir(page, parent, name) {
  return (await request(page, '/api/v1/nodes', 'POST', { space_id: parent.space_id ?? parent.id, parent_id: parent.root_node_id ?? parent.id, name }, undefined, 201)).body;
}

test('daily directories, file copy, literal search, trash restore and explicit purge', async ({ page, site }) => {
  await login(page, site.origin);
  const spaces = (await request(page, '/api/v1/spaces')).body.items;
  const space = spaces.find(item => item.kind === 'private');
  const upload = (await request(page, '/api/v1/uploads', 'POST', {
    client_upload_id: '70000000-0000-4000-8000-000000000001', space_id: space.id, parent_id: space.root_node_id,
    name: 'small-file.txt', length: '0', sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  }, undefined, 201)).body;
  await request(page, `/api/v1/uploads/${upload.id}/complete`, 'POST', {}, undefined, 202);
  await expect.poll(async () => (await request(page, `/api/v1/uploads/${upload.id}`)).body.state, { timeout: 8000 }).toBe('COMPLETED');
  await open(page);
  await drive(page).getByRole('button', { name: '新建目录', exact: true }).click();
  const draft = drive(page).getByLabel('名称', { exact: true });
  await draft.fill('folder%_'); await draft.focus();
  await draft.evaluate(node => { window.directoryDraft = node; });
  // 受控持久页面恢复验证视图保留，不代表真实 BFCache 命中。
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  await expect(page.getByRole('button', { name: '重新核对身份', exact: true })).toBeHidden();
  await expect(draft).toHaveValue('folder%_');
  expect(await draft.evaluate(node => node === window.directoryDraft && document.activeElement === node)).toBe(true);
  await submit(page, 'folder%_', '目录已创建');
  await rowAction(page, 'folder%_', '打开目录');
  await expect(drive(page).getByRole('navigation',{name:'目录路径'})).toContainText('folder%_');
  await drive(page).getByRole('button', { name: '新建目录', exact: true }).click();
  await submit(page, 'inner', '目录已创建');
  await rowAction(page, 'inner', '移动');
  await chooseRoot(page);
  await drive(page).getByRole('button', { name: '移动到所选目录' }).click();
  await expect(notice(page, '节点已移动')).toContainText('节点已移动');
  await rowAction(page, 'inner', '重命名');
  await submit(page, '<img src=x onerror=alert(1)>', '名称已更新');
  expect(await drive(page).locator('img').count()).toBe(0);
  await rowAction(page, 'small-file.txt', '复制文件');
  await drive(page).getByLabel('名称', { exact: true }).fill('copied.txt');
  await chooseRoot(page, '公共');
  await drive(page).getByRole('button', { name: '复制到所选目录' }).click();
  await expect(notice(page, '文件已复制')).toContainText('文件已复制');
  await expect(row(page, 'copied.txt')).toBeVisible();
  await expect(row(page, 'copied.txt').getByRole('button', { name: '下载',exact:true })).toBeVisible();
  await page.locator('.sidebar').getByRole('menuitem',{name:'个人空间',exact:true}).click();
  await page.locator('.global-search .el-select__wrapper').click();await page.getByRole('option',{name:'个人空间',exact:true}).click();
  await page.getByLabel('按名称搜索所选空间', { exact: true }).fill('%_');
  await page.getByLabel('按名称搜索所选空间',{exact:true}).press('Enter');
  await expect(row(page, 'folder%_')).toBeVisible();
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(1);
  await rowAction(page, 'folder%_', '移入回收站');

  await drive(page).getByRole('button', { name: '确认移入回收站' }).click();
  await expect(notice(page, '已移入回收站')).toContainText('已移入回收站');
  await page.locator('.sidebar').getByRole('menuitem',{name:'个人回收站',exact:true}).click();
  await drive(page).getByRole('button', { name: '恢复到原位置' }).click();
  await drive(page).getByRole('button',{name:'确认恢复',exact:true}).click();await expect(notice(page, '条目已恢复')).toContainText('条目已恢复');
  await page.locator('.sidebar').getByRole('menuitem',{name:'个人空间',exact:true}).click();
  await rowAction(page, 'folder%_', '移入回收站');

  await drive(page).getByRole('button', { name: '确认移入回收站' }).click();
  await expect(notice(page, '已移入回收站')).toContainText('已移入回收站');
  await page.locator('.sidebar').getByRole('menuitem',{name:'个人回收站',exact:true}).click();
  await rowAction(page,'folder%_','永久删除');
  let deletions = 0; page.on('request', r => { if (r.method() === 'DELETE') deletions++; });
  expect(deletions).toBe(0);await expect(drive(page).getByLabel('我已核对并确认此操作')).toHaveCount(0);

  await drive(page).getByRole('button', { name: '确认永久删除' }).click();
  await expect(notice(page, '永久删除已确认')).toContainText('永久删除已确认');
  expect(deletions).toBe(1);
  await expect(drive(page).getByText('个人回收站为空。', { exact: true })).toBeVisible();
});

test('real bounded paging, stale ETag decision and simulated lost mutation response', async ({ page, site }) => {
  await login(page, site.origin);
  const space = (await request(page, '/api/v1/spaces')).body.items.find(item => item.kind === 'private');
  const quota = await request(page, `/api/v1/admin/spaces/${space.id}/quota`);
  await request(page, `/api/v1/admin/spaces/${space.id}/quota`, 'PUT', { limit: { bytes: '1048576', nodes: '300' } }, quota.etag);
  const nodes = [];
  for (let i = 0; i < 101; i++) nodes.push(await mkdir(page, space, `entry-${String(i).padStart(3, '0')}`));
  await open(page);
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(100);
  await row(page,'entry-000').getByRole('checkbox').check();
  await drive(page).getByRole('button', { name: '下一页', exact: true }).click();
  await expect(drive(page).getByText('已选 0 项（仅当前页）', { exact: true })).toBeVisible();
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(1);
  await expect(row(page, 'entry-100')).toBeVisible();
  await drive(page).getByRole('button', { name: '上一页', exact: true }).click();
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(100);
  // Real server ordering spans both pages; changing order discards the old cursor.
  await drive(page).locator('.el-table__header-wrapper').getByText('名称',{exact:true}).click();
  await expect(drive(page).locator('.el-table__body-wrapper tr').first()).toContainText('entry-100');
  await drive(page).getByRole('button',{name:'下一页',exact:true}).click();
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(1);await expect(row(page,'entry-000')).toBeVisible();
  await drive(page).locator('.el-table__header-wrapper').getByText('名称',{exact:true}).click();
  await expect(drive(page).locator('.el-table__body-wrapper tr')).toHaveCount(100);await expect(row(page,'entry-000')).toBeVisible();
  const current = await request(page, `/api/v1/nodes/${nodes[0].id}`);
  await request(page, `/api/v1/nodes/${nodes[0].id}`, 'PATCH', { name: 'entry-000-concurrent' }, current.etag);
  let writes = 0; page.on('request', r => { if (r.method() === 'PATCH') writes++; });
  await rowAction(page, 'entry-000', '重命名');
  await submit(page, 'entry-000-choice', '资料已发生变化');
  expect(writes).toBe(1);
  await expect(row(page, 'entry-000-concurrent')).toBeVisible();
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[1]?.method === 'PATCH') { await response.arrayBuffer(); throw new TypeError('Controlled response loss'); }
      return response;
    };
  });
  await page.reload();
  await expect(drive(page).getByRole('navigation',{name:'目录路径'})).toBeVisible();
  await rowAction(page, 'entry-000-concurrent', '重命名');
  await submit(page, 'entry-000-unknown', '操作结果未知');
  await expect(row(page, 'entry-000-unknown')).toBeVisible();
  expect(writes).toBe(2);
});

test('two members and administrator: private isolation and public mixed-tree denial', async ({ page, site }) => {
  await login(page, site.origin);
  const invite = (await request(page, '/api/v1/admin/invites', 'POST', { max_uses: 2 }, undefined, 201)).body.token;
  const password = 'members-only-test-password'; site.secrets.push(invite, password);
  for (const name of ['alice', 'bob']) await request(page, '/api/v1/auth/register', 'POST', { login: name, display_name: name, password, invite_token: invite, credential_mode: 'cookie' }, undefined, 201);
  const aliceContext = await site.context(), bobContext = await site.context();
  const alice = await aliceContext.newPage(), bob = await bobContext.newPage();
  await login(alice, site.origin, 'alice', password); await login(bob, site.origin, 'bob', password);
  const aSpaces = (await request(alice, '/api/v1/spaces')).body.items;
  const bSpaces = (await request(bob, '/api/v1/spaces')).body.items;
  const privateB = bSpaces.find(s => s.kind === 'private');
  await request(alice, `/api/v1/nodes/${privateB.root_node_id}`, 'GET', undefined, undefined, 404);
  await request(page, `/api/v1/nodes/${privateB.root_node_id}`, 'GET', undefined, undefined, 404);
  const pub = aSpaces.find(s => s.kind === 'public');
  const shared = await mkdir(alice, pub, 'alice-shared');
  await mkdir(bob, shared, 'bob-owned-child');
  await open(alice, '公共');
  await rowAction(alice, 'alice-shared', '移入回收站');

  await drive(alice).getByRole('button', { name: '确认移入回收站' }).click();
  await expect(notice(alice, '没有执行此操作的权限')).toContainText('没有执行此操作的权限');
  await rowAction(alice, 'alice-shared', '打开目录');
  await expect(row(alice, 'bob-owned-child')).toBeVisible();
  await expect(row(alice, 'bob-owned-child').getByRole('button', { name: '重命名', exact: true })).toHaveCount(0);
  await alice.getByRole('menuitem',{name:'个人中心',exact:true}).click();await alice.getByRole('menuitem',{name:'容量使用',exact:true}).click();
  await expect(alice.getByRole('article',{name:'我的公共贡献'})).toBeVisible();
  await request(bob, `/api/v1/nodes/${shared.id}`);
});

async function publishHere(page, name) {
  await page.getByRole('button',{name:'上传到当前目录'}).click();
  const dialog=page.getByRole('dialog',{name:'上传文件'});
  await dialog.getByLabel('选择上传文件').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from('small')});
  await dialog.getByRole('button',{name:'确认',exact:true}).click();
  await expect(row(page,name)).toBeVisible();
}

test('publication refreshes the current directory and a same-account search in another tab',async({page,context,site})=>{
  await login(page,site.origin);
  await open(page);
  const other=await context.newPage();
  await other.goto(site.origin+'/#/private/files');
  await expect(drive(other).getByRole('navigation',{name:'目录路径'})).toBeVisible();
  await other.locator('.global-search .el-select__wrapper').click();
  await other.getByRole('option',{name:'个人空间',exact:true}).click();
  const input=other.getByLabel('按名称搜索所选空间',{exact:true});
  await input.fill('published');
  await input.press('Enter');
  await expect(drive(other)).toContainText('搜索结果：published');
  const checks=[];
  other.on('request',req=>{
    if(req.method()==='GET'&&new URL(req.url()).pathname.startsWith('/api/v1/uploads/'))checks.push(req.url());
  });
  await publishHere(page,'published.txt');
  await expect(row(other,'published.txt')).toBeVisible();
  expect(checks).toHaveLength(1);
  await row(page,'published.txt').getByRole('checkbox').check();
  await publishHere(page,'published-second.txt');
  await expect(row(page,'published.txt').getByRole('checkbox')).toBeChecked();
  await expect(drive(page)).toContainText('已选 1 项');
  await other.close();
  await open(page,'公共');
  await publishHere(page,'shared.txt');
});

test('publication below a visible child refreshes the ancestor but not a sibling directory',async({page,context,site})=>{
  await login(page,site.origin);
  const space=(await request(page,'/api/v1/spaces')).body.items.find(s=>s.kind==='private');
  const parent=await mkdir(page,space,'parent');
  const middle=await mkdir(page,parent,'middle');
  await mkdir(page,middle,'leaf');
  const sibling=await mkdir(page,space,'sibling');
  await open(page);
  const observer=await context.newPage();
  await observer.goto(site.origin+'/#/private/files');
  await rowAction(observer,'parent','打开目录');
  await expect(row(observer,'middle')).toBeVisible();
  const reads=[];
  observer.on('request',req=>reads.push(new URL(req.url()).pathname));
  for (const dir of ['parent','middle','leaf']) await rowAction(page,dir,'打开目录');
  await publishHere(page,'deep.txt');
  const list=id=>'/api/v1/nodes/'+id+'/children';
  await expect.poll(()=>reads.filter(p=>p===list(parent.id)).length).toBe(1);
  await observer.locator('.sidebar').getByRole('menuitem',{name:'个人空间',exact:true}).click();
  await rowAction(observer,'sibling','打开目录');
  await expect(drive(observer).getByRole('navigation',{name:'目录路径'})).toContainText('sibling');
  reads.length=0;
  // Controlled wall-clock rollback between two publications in the same view.
  await page.evaluate(()=>{
    const now=Date.now.bind(Date);
    Date.now=()=>now()-60_000;
  });
  await publishHere(page,'another.txt');
  await expect.poll(()=>reads.includes('/api/v1/nodes/'+parent.id)).toBe(true);
  expect(reads).not.toContain(list(sibling.id));
});

test('directory copy creates one cross-space tree and exposes empty directories on demand', async ({page,site}) => {
  await login(page,site.origin);
  const space=(await request(page,'/api/v1/spaces')).body.items.find(s=>s.kind==='private');
  const source=await mkdir(page,space,'tree');
  await mkdir(page,source,'empty');
  await open(page);
  await expect(page.getByRole('button',{name:'复制当前目录'})).toHaveCount(0);
  const copies=[];
  page.on('request',req=>{
    if(req.method()==='POST'&&req.url().endsWith('/copy')) copies.push(req.url());
  });
  await rowAction(page,'tree','复制目录');
  await drive(page).getByLabel('名称',{exact:true}).fill('renamed');
  await chooseRoot(page,'公共');
  await drive(page).getByRole('button',{name:'复制到所选目录'}).click();
  await expect(page).toHaveURL(site.origin+'/#/public/files');
  await expect(notice(page,'目录已复制')).toBeVisible();
  expect(copies).toEqual([site.origin+'/api/v1/nodes/'+source.id+'/copy']);
  await rowAction(page,'renamed','打开目录');
  await rowAction(page,'empty','打开目录');
  await expect(drive(page).getByRole('navigation',{name:'目录路径'})).toContainText('empty');
  await drive(page).getByRole('button',{name:'复制当前目录'}).click();
  await chooseRoot(page);
  await drive(page).getByRole('button',{name:'复制到所选目录'}).click();
  await expect(page).toHaveURL(site.origin+'/#/private/files');
  await expect(row(page,'empty')).toBeVisible();
  expect(copies).toHaveLength(2);
  await rowAction(page,'tree','复制目录');
  await chooseRoot(page);
  await drive(page).locator('.destination-list').getByRole('button',{name:'tree',exact:true}).click();
  await drive(page).locator('.destination-list').getByRole('button',{name:'empty',exact:true}).click();
  await drive(page).getByRole('button',{name:'复制到所选目录'}).click();
  await expect(notice(page,'不能将目录移动或复制到自身')).toBeVisible();
  expect(copies).toHaveLength(3);
});

test('delayed table skeleton, safe refresh, failed read and retry preserve the view contract', async ({page,site}) => {
  await login(page,site.origin);
  const children = /\/api\/v1\/nodes\/[^/]+\/children\?/u;
  const table = drive(page).locator('.data-table');
  const skeleton = table.locator('.placeholder-row');
  const hold = async () => {
    const gate = Promise.withResolvers();
    const seen = Promise.withResolvers();
    await page.route(children, async route => {
      seen.resolve();
      await gate.promise;
      await route.continue();
    }, {times:1});
    return {seen:seen.promise, release:gate.resolve};
  };
  const first = await hold();
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await first.seen;
  await expect(table).toHaveAttribute('aria-busy','true');
  await expect(table.locator('.el-table__header-wrapper')).toContainText('名称');
  await expect(skeleton).toHaveCount(5);
  await expect(table.locator('.el-skeleton.is-animated')).toHaveAttribute('aria-hidden','true');
  await expect(table.locator('.el-table__body-wrapper input')).toHaveCount(0);
  await expect(table).not.toContainText('没有可显示');
  first.release();
  await expect(table).toHaveAttribute('aria-busy','false');
  await expect(skeleton).toHaveCount(0);
  await expect(table).toContainText('没有可显示');
  await drive(page).getByRole('button',{name:'新建目录'}).click();
  await submit(page,'RefreshMe','目录已创建');
  const refresh = page.getByRole('menuitem',{name:'刷新页面'});
  const second = await hold();
  await refresh.click();
  await second.seen;
  await expect(refresh).toHaveAttribute('aria-busy','true');
  await expect(table).toHaveAttribute('inert','');
  await expect(table).toContainText('RefreshMe');
  await expect(skeleton).toHaveCount(0);
  second.release();
  await expect(table).toHaveAttribute('aria-busy','false');
  await page.route(children,route=>route.abort(),{times:1});
  await refresh.click();
  await drive(page).getByRole('button',{name:'重试'}).click();
  await expect(row(page,'RefreshMe')).toBeVisible();
  const sorted = page.waitForRequest(r=>children.test(r.url()) && new URL(r.url()).searchParams.get('sort_by')==='size');
  const header = table.locator('.el-table__header-wrapper th');
  // Click the label, avoiding the descending caret near the centre with CJK fonts.
  await header.filter({hasText:'大小'}).click({position:{x:20,y:16}});
  expect(new URL((await sorted).url()).searchParams.get('sort_order')).toBe('asc');
  await expect(header.filter({hasText:'大小'})).toHaveClass(/ascending/u);
  await row(page,'RefreshMe').getByRole('button',{name:'打开目录'}).click();
  await expect(table).toContainText('没有可显示');
  await expect(header.filter({hasText:'名称'})).toHaveClass(/ascending/u);
});
