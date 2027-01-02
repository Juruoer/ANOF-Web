import {test,expect,login} from './fixture.mjs';

import {button,row,prepare,pixel,video,silence} from './preview-data.mjs';

// Playwright checks hit testing before moving the pointer. Wake an idle toolbar first.
async function clickTool(dialog,name){
  const target=button(dialog,name);
  await expect(target).toBeVisible();
  const box=await target.boundingBox();
  await dialog.page().mouse.move(box.x+box.width/2,box.y+box.height/2);
  await target.click();
}

test('upload history previews completed files in table order and verifies each before reading',async({page,site})=>{
  await prepare(page,site,{'alpha.txt':'first text','beta.txt':'second text'});
  const reads=[];
  page.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if (/^\/api\/v1\/nodes\/[^/]+$/.test(path)) reads.push('node');
    if (path.endsWith('/preview')) reads.push(r.method());
  });
  await page.getByRole('menuitem',{name:'上传管理',exact:true}).click();
  const files=page.locator('.transfers .el-table__body-wrapper .el-link');
  await expect(files).toHaveCount(2);
  const names=await files.allTextContents();
  expect(reads).toEqual([]);
  await files.first().click();
  const dialog=page.locator('.preview-dialog');
  for(const name of names){
    if(name!==names[0]) await button(dialog,'下一项').click();
    await expect(dialog.locator('pre')).toHaveText(name==='alpha.txt'?'first text':'second text');
  }
  await expect(button(dialog,'下一项')).toBeDisabled();
  expect(reads).toEqual(['node','HEAD','GET','node','HEAD','GET']);
  await button(dialog,'返回').click();
  await expect(dialog).toHaveCount(0);
});

test('preview highlights cpp and c++ fences and keeps Markdown readable when a grammar fails',async({page,site})=>{
  const source=['# Example','```cpp','int x = 1;','```','```c++','bool y = true;','```','```python','def hello(): pass','```','End'].join('\n');
  await prepare(page,site,{'example.md':source});
  // Enable interception only for preview. Playwright routing disables the HTTP cache.
  let failed=false;
  await page.route('**/assets/prism-python-*.js',route=>{
    failed=true;
    return route.fulfill({status:504,body:''});
  });
  await row(page,'example.md').click();
  const dialog=page.locator('.preview-dialog');
  await expect(dialog.locator('pre')).toContainText('# Example');
  const modules=[];
  page.on('response',response=>{
    const match=/\/assets\/(format\.worker|marked\.esm|prism-(?:core|clike|c|cpp|python))-[\w-]+\.js$/.exec(response.url());
    if(match) modules.push(match[1]+'='+response.status());
  });
  await clickTool(dialog,'渲染');
  const blocks=dialog.locator('article pre code');
  try {
    await expect(blocks).toHaveCount(3);
  } catch(error) {
    const fallback=await page.getByText('Markdown 渲染失败，已保留源码。',{exact:true}).isVisible();
    test.info().annotations.push({type:'safe-failure',description:
      `Markdown: fallback=${fallback} intercepted=${failed} modules=${modules.join(',')}`});
    throw error;
  }
  await expect(blocks.nth(0).locator('.syntax-keyword').first()).toHaveText('int');
  await expect(blocks.nth(1).locator('.syntax-keyword').first()).toHaveText('bool');
  await expect(blocks.nth(2)).toHaveText('def hello(): pass');
  await expect(dialog.locator('article p')).toHaveText('End');
  expect(failed).toBe(true);
});

test('preview opens on demand, highlights code and safely renders Markdown without loading remote content',async({page,site})=>{
  const previews=[],external=[];
  page.on('request',r=>{
    if(r.url().endsWith('/preview'))previews.push(r.method());
    if(r.url().includes('example.invalid'))external.push(r.method());
  });
  await prepare(page,site,{
    'a.js':'const greeting = "preview";\n// preview',
    'b.md':'# Heading\n\n**Text**\n\n![test](https://example.invalid/x)\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n```js\nconst n=42\n```',
    'c.txt':'你好，文本',
    'd.pdf':Buffer.from([0,1,2,3,4])
  });
  expect(previews).toEqual([]);
  await row(page,'a.js').hover();
  await expect(row(page,'a.js').locator('xpath=ancestor-or-self::a')).toHaveCSS('text-decoration-line','none');
  await row(page,'a.js').click();
  const dialog=page.locator('.preview-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('pre')).toContainText('const greeting');
  await expect(dialog.locator('.syntax-keyword').first()).toHaveText('const');
  await expect(dialog.locator('.code-line')).toHaveCount(2);
  await expect(button(dialog,'自动换行')).toHaveAttribute('aria-pressed','true');
  await expect(dialog.locator('pre')).toHaveCSS('white-space','pre-wrap');
  expect(previews).toEqual(['HEAD','GET']);
  await expect(button(dialog,'上一项')).toBeDisabled();
  await clickTool(dialog,'查找');
  await dialog.getByLabel('查找内容').fill('preview');
  await expect(dialog.getByText('1/2',{exact:true})).toBeVisible();
  await button(dialog,'下一处').click();
  await expect(dialog.getByText('2/2',{exact:true})).toBeVisible();
  await button(dialog,'下一项').click();
  await expect(dialog.locator('pre')).toContainText('# Heading');
  await expect(dialog.locator('article')).toHaveCount(0);
  await clickTool(dialog,'渲染');
  await expect(dialog.locator('article h1')).toHaveText('Heading');
  await expect(dialog.locator('article .syntax-keyword')).toHaveText('const');
  await expect(dialog.locator('article img,article script,article a')).toHaveCount(0);
  expect(external).toEqual([]);
  await clickTool(dialog,'查看源码');
  await expect(dialog.locator('pre')).toContainText('# Heading');
  expect(previews).toHaveLength(4);
  await button(dialog,'下一项').click();
  await expect(dialog.locator('pre')).toHaveText('你好，文本');
  await clickTool(dialog,'增大字号');
  await expect(dialog.locator('pre')).toHaveCSS('font-size','18px');
  await button(dialog,'下一项').click();
  await expect(dialog.getByText('该文件格式暂不支持预览。')).toBeVisible();
  await expect(button(dialog,'下一项')).toBeDisabled();
  await expect(button(dialog,'下载')).toBeVisible();
  await expect(button(dialog,'分享')).toBeVisible();
  await button(dialog,'上一项').click();
  await expect(dialog.locator('pre')).toHaveText('你好，文本');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('public preview uses native download actions and no private sharing action',async({page,site})=>{
  await prepare(page,site,{'public.txt':'Public text'},true);
  await row(page,'public.txt').click();
  const dialog=page.locator('.preview-dialog');
  await expect(dialog.locator('pre')).toHaveText('Public text');
  await clickTool(dialog,'更多操作');
  const download=page.getByRole('menuitem',{name:'下载',exact:true});
  await expect(download).toBeVisible();
  await expect(download).toHaveCSS('color','rgb(255, 255, 255)');
  await download.hover();
  await expect(download).toHaveCSS('background-color','rgb(68, 82, 107)');
  await expect(page.getByRole('menuitem',{name:'分享',exact:true})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await button(dialog,'返回').click();
  await expect(dialog).toHaveCount(0);
});

test('preview rejects stale ranges and permits only source for truncated Markdown',async({page,site})=>{
  await login(page,site.origin);
  await page.evaluate(async()=>{
    const spaces=await (await fetch('/api/v1/spaces')).json();
    const space=spaces.items.find(item=>item.kind==='private');
    const path='/api/v1/admin/spaces/'+space.id+'/quota';
    const before=await fetch(path);
    const updated=await fetch(path,{method:'PUT',headers:{'X-ANOF-Request':'1','Content-Type':'application/json',
      'If-Match':before.headers.get('etag')},body:JSON.stringify({limit:{bytes:'8388608',nodes:'100'}})});
    if(!updated.ok) throw Error('Quota fixture');
  });
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  await button(page,'上传到当前目录').click();
  const large=Buffer.alloc(2*1024*1024+3,65);
  large.write('中',256*1024-1);
  large.write('😀',2*1024*1024-1);
  await page.getByLabel('选择上传文件').setInputFiles({name:'large.md',mimeType:'text/plain',buffer:large});
  await button(page.getByRole('dialog'),'确认').click();
  const dialog=page.locator('.preview-dialog');
  let gets=0;
  page.on('request',req=>{if(req.method()==='GET'&&req.url().endsWith('/preview'))gets++;});
  await page.route('**/preview',async route=>{
    if(route.request().method()==='GET'){
      await route.fulfill({status:412,body:''});
    } else await route.continue();
  });
  await row(page,'large.md').click();
  await expect(dialog.getByText('文件内容已变化，请重新读取。')).toBeVisible();
  expect(gets).toBe(1);
  await page.unroute('**/preview');
  await button(dialog,'重试').click();
  await expect(dialog.getByText('文件较大，仅预览前 2 MiB 源码。')).toBeVisible();
  await expect(button(dialog,'渲染')).toBeDisabled();
  expect(await dialog.locator('pre').evaluate(node=>{
    const text=node.textContent;
    return text.includes('中')&&!text.includes('�')&&!text.includes('😀')&&new TextEncoder().encode(text).byteLength===2097151;
  })).toBe(true);
  expect(gets).toBe(9);
});

test('preview images rotate, zoom, hide inactive controls and release object URLs',async({page,site})=>{
  const large=Buffer.from(pixel);
  large.writeUInt32BE(25000001,16);
  await prepare(page,site,{'a.png':pixel,'b.png':large});
  await row(page,'a.png').click();
  const dialog=page.locator('.preview-dialog'), img=dialog.locator('img');
  await expect(img).toBeVisible();
  await img.evaluate(image=>{
    const url=image.src, revoke=URL.revokeObjectURL;
    window.imageReleased=false;
    URL.revokeObjectURL=function(value){
      revoke.call(URL,value);
      if(value===url) window.imageReleased=true;
    };
  });
  const dock=dialog.locator('.dock');
  const width=await dock.evaluate(el=>el.offsetWidth);
  await clickTool(dialog,'缩小');
  await expect(dialog.getByText('80%')).toBeVisible();
  expect(await dock.evaluate(el=>el.offsetWidth)).toBe(width);
  await clickTool(dialog,'原始大小');
  await clickTool(dialog,'放大');
  await expect(dialog.getByText('125%')).toBeVisible();
  await clickTool(dialog,'顺时针旋转');
  await expect(img).toHaveAttribute('style',/rotate\(90deg\)/);
  await page.mouse.move(50,160);
  await expect(dialog.locator('.image-stage')).toHaveCSS('cursor','none');
  await page.mouse.move(60,150);
  await expect(dialog.locator('.image-stage')).toHaveCSS('cursor','grab');
  await button(dialog,'下一项').click();
  await expect(dialog.getByText(/分辨率超出/)).toBeVisible();
  await expect(button(dialog,'下载')).toBeVisible();
  await expect(dialog.locator('.dock')).toHaveCount(0);
  expect(await page.evaluate(()=>window.imageReleased)).toBe(true);
});

test('preview audio and video only play on demand, seek, toggle fullscreen and release native sources',async({page,site})=>{
  await prepare(page,site,{'a.wav':silence(),'b.webm':video});
  await row(page,'a.wav').click();
  const dialog=page.locator('.preview-dialog');
  const audio=dialog.locator('audio'), movie=dialog.locator('video');
  await expect(dialog.getByText('00:06')).toBeVisible();
  await expect(dialog.getByRole('img',{name:'默认唱片封面'})).toBeVisible();
  await expect(audio).toHaveJSProperty('paused',true);
  await expect(audio).toHaveAttribute('preload','metadata');
  await button(dialog,'播放').click();
  await expect.poll(()=>audio.evaluate(el=>el.currentTime)).toBeGreaterThan(0);
  await button(dialog,'暂停').click();
  await button(dialog,'切换倍速').click();
  await expect(audio).toHaveJSProperty('playbackRate',1.25);
  await dialog.locator('.volume .el-slider__runway').click();
  await expect.poll(()=>audio.evaluate(el=>el.volume)).toBeLessThan(1);
  const volume=await audio.evaluate(el=>el.volume);
  expect(volume).toBeGreaterThan(0);
  await expect(button(dialog,'静音').locator('svg')).toBeVisible();
  await button(dialog,'静音').click();
  await expect(audio).toHaveJSProperty('muted',true);
  await dialog.locator('.progress .el-slider__runway').click();
  await expect.poll(()=>audio.evaluate(el=>el.currentTime)).toBeGreaterThan(2);
  const previous=await audio.elementHandle();
  await button(dialog,'下一项').click();
  await expect(movie).toHaveJSProperty('paused',true);
  await expect(movie).toHaveJSProperty('volume',volume);
  await expect(movie).toHaveJSProperty('muted',true);
  await clickTool(dialog,'取消静音');
  await expect(movie).toHaveJSProperty('muted',false);
  await expect(movie).toHaveJSProperty('volume',volume);
  expect(await previous.evaluate(el=>el.paused&&!el.hasAttribute('src'))).toBe(true);
  await expect.poll(()=>movie.evaluate(el=>el.videoWidth)).toBe(64);
  await movie.click();
  await expect(movie).toHaveJSProperty('paused',false);
  await page.keyboard.press('Space');
  await expect(movie).toHaveJSProperty('paused',true);
  await clickTool(dialog,'切换倍速');
  await expect(movie).toHaveJSProperty('playbackRate',1.25);
  await movie.dblclick();
  await expect(button(dialog,'退出全屏')).toBeVisible();
  const header=dialog.locator('.el-dialog__header');
  await expect(header).toHaveCSS('background-image',/linear-gradient/);
  await expect(movie).toHaveJSProperty('clientHeight',await page.evaluate(()=>innerHeight));
  await expect(header).toHaveCSS('opacity','0',{timeout:6000});
  await movie.hover();
  await page.mouse.move(160,28);
  await expect(header).toHaveCSS('opacity','1');
  const previousButton=button(header,'上一项');
  await previousButton.hover();
  await expect(previousButton).toHaveCSS('background-color','rgb(68, 82, 107)');
  await expect(previousButton).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(movie).toHaveJSProperty('paused',true);
  await clickTool(dialog,'退出全屏');
  await expect(button(dialog,'全屏')).toBeVisible();
  await expect(header).toHaveCSS('background-image','none');
  await button(dialog,'播放').click();
  const last=await movie.elementHandle();
  await button(dialog,'返回').click();
  await expect(dialog).toHaveCount(0);
  expect(await last.evaluate(el=>el.paused&&!el.hasAttribute('src'))).toBe(true);
  await row(page,'a.wav').click();
  await expect(audio).toHaveJSProperty('volume',volume);
  await expect(audio).toHaveJSProperty('muted',false);
  await expect(audio).toHaveJSProperty('playbackRate',1);
  await button(dialog,'返回').click();
  await page.reload();
  await row(page,'a.wav').click();
  await expect(audio).toHaveJSProperty('volume',1);
});

test('preview extracts a local ID3 cover without requesting any external artwork',async({page,site})=>{
  const picture=Buffer.concat([Buffer.from('\0image/png\0\x03\0'),pixel]);
  const id3=Buffer.alloc(20);
  id3.write('ID3\x03');
  id3[9]=picture.length+10;
  id3.write('APIC',10);
  id3.writeUInt32BE(picture.length,14);
  const frame=Buffer.alloc(417);
  frame.writeUInt32BE(0xfffb9064);
  const file=Buffer.concat([id3,picture,...Array(100).fill(frame)]);
  await prepare(page,site,{'cover.mp3':file});
  await row(page,'cover.mp3').click();
  await expect(page.getByRole('img',{name:'专辑封面'})).toBeVisible();
  await expect(page.locator('audio')).toHaveJSProperty('paused',true);
});

test('preview reports concurrency, service and missing file errors without replaying requests',async({page,site})=>{
  await prepare(page,site,{'a.txt':'test','b.txt':'next'});
  const dialog=page.locator('.preview-dialog');
  const failures=[429,503,404];
  let attempts=0;
  await page.route('**/preview',async route=>{
    if(attempts<failures.length) await route.fulfill({status:failures[attempts++],body:''});
    else await route.continue();
  });
  await row(page,'a.txt').click();
  await expect(dialog.getByText('当前下载任务过多，请稍后重试。')).toBeVisible();
  expect(attempts).toBe(1);
  await button(dialog,'重试').click();
  await expect(dialog.getByText('服务繁忙，请稍后重试。')).toBeVisible();
  expect(attempts).toBe(2);
  await button(dialog,'重试').click();
  await expect(dialog.getByText('文件不存在或已失效。')).toBeVisible();
  await expect(button(dialog,'重试')).toHaveCount(0);
  await expect(dialog.locator('.dock')).toHaveCount(0);
  await button(dialog,'下一项').click();
  await expect(dialog.locator('pre')).toHaveText('next');
});

test('preview reconnects after controlled media failures at the latest seek and releases pending timers',async({page,site})=>{
  await prepare(page,site,{'music.wav':silence(20)});
  await row(page,'music.wav').click();
  const dialog=page.locator('.preview-dialog'), audio=dialog.locator('audio');
  await expect(dialog.getByText('00:20')).toBeVisible();
  await button(dialog,'切换倍速').click();
  await button(dialog,'播放').click();
  await expect.poll(()=>audio.evaluate(el=>el.currentTime)).toBeGreaterThan(0);
  let probes=0;
  await page.route('**/preview',async route=>{
    if(route.request().headers().range==='bytes=0-0'){
      probes++;
      if(probes===1) return route.fulfill({status:429,body:''});
    }
    await route.continue();
  });
  // Inject the signal only. The real download-slot test covers the native 429 response.
  await audio.dispatchEvent('error');
  await expect(dialog.getByText('正在重新连接…')).toBeVisible();
  const track=dialog.locator('.progress .el-slider__runway');
  for(const fraction of [0.2,0.7])
    await track.click({position:{x:Math.round((await track.boundingBox()).width*fraction),y:2}});
  await expect(dialog.getByText('正在重新连接…')).toHaveCount(0);
  expect(probes).toBe(2);
  await expect.poll(()=>audio.evaluate(el=>el.currentTime)).toBeGreaterThan(13);
  await expect(audio).toHaveJSProperty('paused',false);
  await expect(audio).toHaveJSProperty('playbackRate',1.25);
  await audio.dispatchEvent('error');
  await expect(dialog.getByText('正在重新连接…')).toBeVisible();
  await button(dialog,'返回').click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(1000);
  expect(probes).toBe(2);
});
