import {test, expect, login, notice} from './fixture.mjs';
import {rowAction} from './actions.mjs';

const button = (page, name) => page.getByRole('button', {name, exact: true});
const menu = (page, name) => page.getByRole('menuitem', {name, exact: true});
const rows = page => page.locator('.el-table__body-wrapper tr').filter({hasText: 'SharedFolder'});
const dialog = page => page.getByRole('dialog');
async function prepare(page, site) {
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (window.dropCreation && args[0] === '/api/v1/shares' && args[1]?.method === 'POST' && response.status === 201) {
        await response.arrayBuffer();
        throw TypeError('Controlled share receipt loss');
      }
      if (window.holdReveal && args[0].endsWith('/reveal')) {
        await new Promise(resolve => {window.releaseReveal = resolve;});
      }
      return response;
    };
  });
  await login(page, site.origin);
  await menu(page,'文件管理').click();
  await button(page,'新建目录').click();
  await expect(button(page,'分享')).toHaveCount(0);
  await page.getByLabel('名称',{exact:true}).fill('SharedFolder');
  await button(page,'确认').click();
  await expect(rows(page)).toHaveCount(1);
}
async function checkLink(page,site) {
  const link = dialog(page).getByLabel('分享链接',{exact:true});
  await expect(link).toBeVisible();
  site.secrets.push(await link.evaluate(el => el.value.split('.').at(-1)));
  expect(await link.evaluate(el => el.value.startsWith(location.origin + '/#/shared/') &&
    /[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(el.value))).toBe(true);
}
async function close(page) {
  await button(dialog(page),'关闭').click();
  await expect(dialog(page)).toHaveCount(0);
}

test('owner shares one directory twice, copies manually, revokes and deletes without touching the source', async ({page,site}) => {
  await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:undefined}));
  await prepare(page,site);
  await rowAction(page, rows(page), '分享');
  await button(dialog(page),'随机生成').click();
  site.secrets.push(await dialog(page).getByLabel('访问密码',{exact:true}).inputValue());
  await dialog(page).getByLabel('有效天数').fill('3');
  await button(dialog(page),'确认').click();
  await checkLink(page,site);
  await expect(dialog(page).locator('.password')).toHaveCount(1);
  await button(page,'复制分享信息').click();
  await expect(notice(page,'复制失败')).toBeVisible();
  await close(page);
  await rowAction(page, rows(page), '打开目录');
  await button(page,'分享').click();
  await button(dialog(page),'确认').click();
  await checkLink(page,site);
  await expect(dialog(page).locator('.password')).toHaveCount(0);
  await close(page);
  await menu(page,'我的分享').click();
  await expect(page.getByRole('heading',{name:'我的分享'})).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await rowAction(page,rows(page).last(),'分享详情');
  await expect(dialog(page).getByText(/有密码/)).toBeVisible();
  await close(page);
  await rowAction(page,rows(page).last(),'查看链接');
  await checkLink(page,site);
  await expect(dialog(page).getByText(/无法回看密码/)).toBeVisible();
  await close(page);
  await rowAction(page,rows(page).first(),'撤销分享');
  await button(dialog(page),'撤销分享').click();
  await expect(rows(page).first()).toContainText('已撤销');
  await page.locator('.el-table__header-wrapper .el-checkbox').click();
  await button(page,'删除所选').click();
  await button(dialog(page),'删除记录').click();
  await expect(page.getByText('暂无分享记录。')).toBeVisible();
  await expect(notice(page,'删除分享记录：成功 2 项。')).toHaveText('删除分享记录：成功 2 项。');
  await menu(page,'个人空间').click();
  await expect(page.getByRole('heading',{name:'个人空间'})).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
});

test('owner reconciles a lost share receipt once and clears the disclosure on controlled visibility loss', async ({page,site}) => {
  await prepare(page,site);
  let posts=0, lookups=0;
  await page.evaluate(()=>{window.dropCreation=true;});
  page.on('request', request => {
    if (request.url().endsWith('/api/v1/shares') && request.method()==='POST') posts++;
    if (/\/shares\?client_share_id=[a-f0-9-]{36}$/.test(request.url())) lookups++;
  });
  await rowAction(page,rows(page),'分享');
  await button(dialog(page),'确认').click();
  await checkLink(page,site);
  expect([posts,lookups]).toEqual([1,1]);
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
  });
  await expect(dialog(page)).toHaveCount(0);
  await menu(page,'我的分享').click();
  await expect(page.getByRole('heading',{name:'我的分享'})).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await rowAction(page,rows(page),'删除记录');
  await button(dialog(page),'删除记录').click();
  await expect(page.getByText('暂无分享记录。')).toBeVisible();
  await expect(notice(page,'分享记录已删除。')).toHaveText('分享记录已删除。');
});

test('owner discards late share disclosure after closing and clears generated passwords on route changes', async ({page,site}) => {
  await prepare(page,site);
  await rowAction(page, rows(page), '分享');
  await button(dialog(page),'随机生成').click();
  await page.evaluate(() => {location.hash='#/shares';});
  await expect(dialog(page)).toHaveCount(0);
  await menu(page,'个人空间').click();
  await expect(page.getByRole('heading',{name:'个人空间'})).toBeVisible();
  await rowAction(page,rows(page),'分享');
  expect(await dialog(page).getByLabel('访问密码',{exact:true}).evaluate(el => el.value==='')).toBe(true);
  await button(dialog(page),'确认').click();
  await checkLink(page,site);
  await close(page);
  await menu(page,'我的分享').click();
  await expect(page.getByRole('heading',{name:'我的分享'})).toBeVisible();
  await page.evaluate(()=>{window.holdReveal=true;});
  await rowAction(page,rows(page),'查看链接');
  await page.waitForFunction(()=>!!window.releaseReveal);
  await close(page);
  await page.evaluate(()=>window.releaseReveal());
  await rowAction(page,rows(page),'分享详情');
  await expect(dialog(page).getByText(/无密码/)).toBeVisible();
  await expect(page.locator('textarea')).toHaveCount(0);
});

test('owner shares a private file, copies its information and loses access with the account session', async ({page,site,context}) => {
  await page.addInitScript(() => Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(value) {
      window.copyConfirmed=value.includes('example.txt') && value.includes(location.origin+'/#/shared/') &&
        value.includes('到期时间') && !value.includes('访问密码');
    }
  }}));
  await login(page,site.origin);
  await menu(page,'文件管理').click();
  await button(page,'上传到当前目录').click();
  await dialog(page).getByLabel('选择上传文件').setInputFiles({name:'example.txt',mimeType:'text/plain',buffer:Buffer.from('sample')});
  await button(dialog(page),'确认').click();
  const file=page.locator('.drive .el-table__body-wrapper tr').filter({hasText:'example.txt'});
  await rowAction(page,file,'分享');
  await button(dialog(page),'确认').click();
  await checkLink(page,site);
  await button(page,'复制分享信息').click();
  expect(await page.evaluate(()=>window.copyConfirmed)).toBe(true);
  await context.clearCookies();
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading',{name:'登录'})).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator('textarea')).toHaveCount(0);
});
