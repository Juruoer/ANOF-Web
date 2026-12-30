import {countFileDigests} from './actions.mjs';
import {test, expect, login} from './fixture.mjs';

// Hold only body dispatch. Creation, capacity, cancellation and publication use the real server.
async function holdBodies(page) {
    await countFileDigests(page);
    await page.addInitScript(() => {
        const original = window.fetch;
        const waiting = new Map();
        window.releaseUpload = id => waiting.get(id)();
        window.heldUploads = () => [...waiting.keys()];
        window.fetch = async (path, init) => {
            if (init?.method === 'PATCH' && String(path).includes('/uploads/')) {
                const id = String(path).split('/').at(-1);
                try {
                    await new Promise((resolve, reject) => {
                        waiting.set(id, resolve);
                        init.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {once:true});
                    });
                } finally {
                    waiting.delete(id);
                }
            }
            return original(path, init);
        };
    });
}

async function prepare(page, site, hold = true) {
    if (hold) await holdBodies(page);
    await login(page, site.origin);
    await page.getByRole('menuitem', {name:'上传管理', exact:true}).click();
    await page.locator('.sidebar').getByRole('menuitem', {name:'上传文件', exact:true}).click();
    await page.getByRole('button', {name:'目标：个人空间'}).click();
    await expect(page.getByRole('navigation', {name:'当前目标路径'})).toBeVisible();
}

async function append(page, start, count) {
    const files = Array.from({length:count}, (_, index) => ({
        name: `queued-${start + index}.txt`, mimeType:'text/plain', buffer:Buffer.from('abc')
    }));
    await page.getByLabel('选择上传文件').setInputFiles(files);
    await page.getByRole('button', {name:'确认上传', exact:true}).click();
}

const pending = page => page.locator('.upload-panel li').filter({hasText:'待登记'});
const history = page => page.evaluate(async () => (await (await fetch('/api/v1/uploads?limit=100')).json()).items);
const capacity = page => page.evaluate(async () => (await fetch('/api/v1/users/me/upload-capacity')).json());

test.describe('per-user admission', () => {
    test.use({admissionLimit:'user'});
    test('two real slots survive pause, refill after cancel and completion, and reload drops only pending files', async ({page,site}) => {
        await prepare(page,site);
        expect((await capacity(page)).max_active_uploads_per_user).toBe(2);
        await append(page,0,9);
        await expect(pending(page)).toHaveCount(7);
        await append(page,9,9);
        await expect(pending(page)).toHaveCount(16);
        await expect.poll(() => page.evaluate(() => window.heldUploads().length)).toBe(2);
        const first = await history(page);
        expect(first).toHaveLength(2);
        await page.getByRole('button',{name:'暂停：queued-0.txt',exact:true}).click();
        await expect(page.getByRole('button',{name:'继续：queued-0.txt',exact:true})).toBeVisible();
        await page.evaluate(id => window.releaseUpload(id), first.find(u => u.name==='queued-0.txt').id);
        expect((await capacity(page)).active_count).toBe('2');
        await expect(pending(page)).toHaveCount(16);
        await page.getByRole('button',{name:'移除：queued-0.txt',exact:true}).click();
        await page.getByRole('dialog',{name:'取消上传',exact:true}).getByRole('button',{name:'确认',exact:true}).click();
        await expect(pending(page)).toHaveCount(15);
        const second = first.find(u => u.name === 'queued-1.txt');
        await page.evaluate(id => window.releaseUpload(id), second.id);
        await expect(pending(page)).toHaveCount(14);
        await page.locator('.sidebar').getByRole('menuitem',{name:'上传历史',exact:true}).click();
        const rows = page.locator('.transfers .el-table__body-wrapper tr');
        await expect(rows).toHaveCount(3);
        await expect(rows.filter({hasText:'上传完成'})).toHaveCount(1);
        await page.reload();
        await expect(rows).toHaveCount(3);
        await expect(pending(page)).toHaveCount(0);
        expect((await history(page)).map(u => u.name).sort()).toEqual(['queued-1.txt','queued-2.txt','queued-3.txt']);
        const after = await capacity(page);
        expect(after.record_count).toBe('3');
        expect(after.active_count).toBe('2');
        const removed = first.find(u => u.name === 'queued-0.txt');
        expect(await page.evaluate(async id => (await fetch('/api/v1/uploads/'+id)).status, removed.id)).toBe(404);
    });
});

test.describe('instance admission', () => {
    test.use({admissionLimit:'instance'});
    test('instance rejects the head while user capacity remains and later files do not repeat rejected POST', async ({page,site}) => {
        await prepare(page,site);
        const limits = await capacity(page);
        expect(limits.max_active_uploads_total).toBe(1);
        expect(limits.max_active_uploads_per_user).toBeGreaterThan(1);
        const statuses = [];
        page.on('response', r => {
            if (r.request().method()==='POST' && r.url().endsWith('/api/v1/uploads')) statuses.push(r.status());
        });
        const rejected = page.waitForResponse(r => r.url().endsWith('/api/v1/uploads') && r.status()===429);
        await append(page,0,4);
        expect((await (await rejected).json()).error.details.reason).toBe('INSTANCE_ACTIVE');
        await expect(pending(page)).toHaveCount(3);
        expect(statuses).toHaveLength(2);
        expect(await history(page)).toHaveLength(1);
        await page.getByRole('menuitem',{name:'退出登录',exact:true}).click();
        await page.getByRole('button',{name:'确认退出登录',exact:true}).click();
        await expect(page.locator('.upload-panel')).toHaveCount(0);
        await expect(page.getByRole('heading',{name:'登录',exact:true})).toBeVisible();
    });
});

test.describe('rate-limited priority', () => {
    test.use({uploadRate:8});
    test('pausing a rate-limited PATCH releases its slot only after the server confirms it', async ({page,site}) => {
        await prepare(page,site,false);
        const patches = [];
        page.on('response', r => {
            if (r.request().method()==='PATCH') patches.push({id:r.url().split('/').at(-1),status:r.status()});
        });
        const files = ['a','b','c'].map(name => ({name,mimeType:'application/octet-stream',buffer:Buffer.alloc(65536)}));
        await page.getByLabel('选择上传文件').setInputFiles(files);
        const started = page.waitForRequest(r => r.method()==='PATCH');
        await page.getByRole('button',{name:'确认上传',exact:true}).click();
        await started;
        await expect(page.getByRole('button',{name:'优先上传：c'})).toBeVisible();
        const items = await history(page);
        const id = name => items.find(u => u.name===name).id;
        await page.getByRole('button',{name:'暂停：a'}).click();
        await expect.poll(() => patches.some(p => p.id===id('c') && p.status===204),{timeout:15000}).toBe(true);
        expect(patches.every(p => p.status===204)).toBe(true);
        const after = await history(page);
        expect(after.find(u => u.name==='a').state).toBe('OPEN');
        for (const u of after) expect(Number(u.offset)).toBeGreaterThan(0);
        await expect(page.getByRole('button',{name:'继续：a'})).toBeVisible();
    });

    test('two occupied slots yield to a third file at a confirmed boundary and panel bars align', async ({page,site}) => {
        await prepare(page,site);
        await page.getByLabel('选择上传文件').setInputFiles(['a','b'].map(name => ({
            name, mimeType:'application/octet-stream', buffer:Buffer.alloc(20000)
        })));
        await page.getByRole('button',{name:'确认上传',exact:true}).click();
        await expect.poll(() => page.evaluate(() => window.heldUploads().length)).toBe(2);
        await append(page,2,1);
        const priority = page.getByRole('button',{name:'优先上传：queued-2.txt'});
        await expect(priority).toBeVisible();
        const pauses = await page.locator('.upload-panel button[aria-label^="暂停："]').evaluateAll(nodes =>
            nodes.map(n => n.getBoundingClientRect().x));
        expect(pauses).toEqual([pauses[0],pauses[0],pauses[0]]);
        expect((await priority.boundingBox()).x).toBeLessThan(pauses[0]);
        const bars = await page.locator('.upload-panel li .el-progress').evaluateAll(nodes =>
            nodes.map(n => [n.getBoundingClientRect().x,n.getBoundingClientRect().width]));
        expect(bars).toEqual([bars[0],bars[0],bars[0]]);
        const items = await history(page);
        const id = name => items.find(u => u.name===name).id;
        const check = Promise.withResolvers(), release = Promise.withResolvers();
        await page.route('**/api/v1/uploads/'+id('queued-2.txt'),async route => {
            check.resolve();
            await release.promise;
            await route.continue();
        },{times:1});
        await priority.click();
        await check.promise;
        await expect(page.locator('.upload-panel li strong').first()).toHaveText('queued-2.txt');
        await expect(priority).toHaveCount(0);
        const verified = page.waitForResponse(r => r.request().method()==='HEAD' && r.url().endsWith(id('queued-2.txt')));
        release.resolve();
        await verified;
        await expect(priority).toHaveCount(0);
        expect(await page.evaluate(() => window.heldUploads().length)).toBe(2);
        await page.evaluate(id => window.releaseUpload(id),id('b'));
        await expect.poll(() => page.evaluate(() => window.heldUploads())).toContain(id('queued-2.txt'));
        expect((await history(page)).find(u => u.name==='b').offset).toBe('16384');
        // Model a transient server slot collision only on the first priority PATCH.
        const path = '**/api/v1/uploads/' + id('queued-2.txt');
        await page.route(path, route => route.fulfill({status:429,json:{error:{
            code:'UPLOAD_CONCURRENCY_LIMIT_REACHED',message:'controlled',details:{},
            request_id:'10000000-0000-4000-8000-000000000001'
        }}}),{times:1});
        const collision = page.waitForResponse(r => r.status()===429 && r.request().method()==='PATCH');
        await page.evaluate(id => window.releaseUpload(id),id('queued-2.txt'));
        await collision;
        await expect.poll(() => page.evaluate(() => window.heldUploads())).toContain(id('queued-2.txt'));
        await page.evaluate(id => window.releaseUpload(id),id('queued-2.txt'));
        await expect.poll(() => page.evaluate(() => window.heldUploads())).toContain(id('b'));
        expect((await history(page)).find(u => u.name==='queued-2.txt').state).toBe('COMPLETED');
        expect(await page.evaluate(() => window.hashRuns)).toBe(3);
    });
});

test('admitted files keep FIFO across batches, pause, explicit resume and completion', async ({page,site}) => {
    await prepare(page,site);
    const names = page.locator('.upload-panel li strong');
    const order = (...ids) => ids.map(i => 'queued-' + i + '.txt');
    await append(page,0,3);
    await expect(names).toHaveText(order(0,1,2));
    await append(page,3,2);
    await expect(names).toHaveText(order(0,1,2,3,4));
    const uploads = await history(page);
    const id = index => uploads.find(u => u.name === order(index)[0]).id;
    const running = (...indices) => expect.poll(() => page.evaluate(() => window.heldUploads().sort()))
        .toEqual(indices.map(id).sort());
    await running(0,1);
    await page.getByRole('button',{name:'暂停：queued-0.txt'}).click();
    await running(0,1);
    await page.evaluate(key => window.releaseUpload(key),id(0));
    await running(1,2);
    const paused = (await history(page)).find(u => u.id===id(0));
    expect([paused.state,paused.offset]).toEqual(['OPEN','3']);
    await expect(names).toHaveText(order(1,2,3,4,0));
    await page.getByRole('button',{name:'继续：queued-0.txt'}).click();
    await expect(page.getByRole('button',{name:'优先上传：queued-0.txt'})).toBeVisible();
    await page.evaluate(key => window.releaseUpload(key),id(1));
    await running(2,3);
    await expect(names).toHaveText(order(2,3,4,0,1));
    await page.evaluate(key => window.releaseUpload(key),id(2));
    await running(3,4);
    await page.evaluate(key => window.releaseUpload(key),id(4));
    // All bytes were confirmed before pausing. Resume publishes without retransmission.
    await expect.poll(async () => (await history(page)).find(u => u.id===id(0)).state).toBe('COMPLETED');
    await running(3);
    expect(await page.evaluate(() => window.hashRuns)).toBe(5);
});
