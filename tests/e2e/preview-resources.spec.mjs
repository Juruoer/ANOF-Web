import {release} from 'node:os';
import {test,expect} from './fixture.mjs';
import {button,row,prepare,publishFiles,pixel,video,silence} from './preview-data.mjs';

const dialog=page=>page.locator('.preview-dialog');
async function request(page,path,method='GET',body,status=200){
  const result=await page.evaluate(async({path,method,body})=>{
    const headers=method==='GET'?{}:{'X-ANOF-Request':'1'};
    if(body) headers['Content-Type']='application/json';
    if(method==='PUT'||method==='PATCH') headers['If-Match']=(await fetch(path)).headers.get('etag');
    const response=await fetch(path,{method,headers,referrerPolicy:'same-origin',body:body?JSON.stringify(body):undefined});
    return {status:response.status,value:response.status===204?null:await response.json()};
  },{path:'/api/v1/'+path,method,body});
  expect(result.status).toBe(status);
  return result.value;
}
async function downloads(page,count,phase){
  let current;
  try {
    await expect.poll(async()=>{
      current=(await request(page,'admin/runtime')).concurrent_downloads;
      return current;
    }).toBe(count);
  } catch(error) {
    test.info().annotations.push({type:'safe-failure',description:`Concurrency: ${phase}, expected=${count}, observed=${current}`});
    throw error;
  }
}

test('preview one remaining account slot preserves downloads across seek, retry and close',async({page,site})=>{
  const wav=silence(60);
  const {space,nodes}=await prepare(page,site,{'long.wav':wav});
  // Distinct attachment URLs prevent the browser serializing two reads of the same resource.
  await request(page,'admin/spaces/'+space.id+'/quota','PUT',{limit:{bytes:'4194304',nodes:'100'}});
  // Keep the attachment active longer than the player's initial buffering and seek.
  const heldSize=3*1024*1024;
  const other=await publishFiles(page,space,{'held.dat':Buffer.alloc(heldSize,42)});
  const node='/api/v1/nodes/'+nodes['long.wav'];
  const user='admin/users/'+(await request(page,'users/me')).id;
  await request(page,user+'/download-concurrency','PUT',{override:2});
  await request(page,user+'/transfer-rates','PUT',{upload_kib_s:null,download_kib_s:384});
  await downloads(page,0,'baseline');
  // Keep the first attachment open throughout the preview. Only abort the second.
  await page.evaluate(async ([path,held])=>{
    window.second=new AbortController();
    const first=await fetch(held,{cache:'no-store'});
    window.received=first.arrayBuffer().then(b=>b.byteLength,()=>-1);
    const second=await fetch(path,{cache:'no-store',signal:window.second.signal});
    if(!first.ok||!second.ok) throw Error('Attachment setup');
    window.discarded=second.arrayBuffer().then(()=>false,e=>e.name==='AbortError');
  },[node+'/content','/api/v1/nodes/'+other['held.dat']+'/content']);
  await downloads(page,2,'attachments');
  const active=new Set(), statuses=[];
  let overlap=false;
  const ranges=[];
  page.on('request',r=>{
    if(!r.url().endsWith('/preview')||r.method()!=='GET') return;
    const range=/^bytes=(\d+)-/.exec(r.headers().range??'');
    if(range) ranges.push(Number(range[1]));
    if(active.size) overlap=true;
    active.add(r);
  });
  page.on('requestfinished',r=>active.delete(r));
  page.on('requestfailed',r=>active.delete(r));
  page.on('response',r=>{if(r.url().endsWith('/preview')) statuses.push(r.status());});
  const sample=()=>test.info().annotations.push({type:'safe-failure',
    description:'Media HTTP statuses: '+statuses.join(',')+'; ranges='+ranges+'; overlap='+overlap});
  await row(page,'long.wav').click();
  const view=dialog(page);
  await expect(button(view,'重试')).toBeVisible();
  expect(statuses[0]).toBe(200);
  expect(statuses).toContain(429);
  expect(await page.evaluate(()=>{window.second.abort();return window.discarded;})).toBe(true);
  await downloads(page,1,'released');
  await button(view,'重试').click();
  await expect(view.getByText('01:00',{exact:true})).toBeVisible().catch(async e=>{
    sample();
    const state=await view.evaluate(el=>{
      const audio=el.querySelector('audio');
      return audio ? [audio.readyState,audio.networkState,audio.duration,audio.error?.code] : [];
    });
    test.info().annotations.push({type:'safe-failure',description:'Audio state: '+state.join(',')});
    throw e;
  });
  await button(view,'播放').click();
  const audio=view.locator('audio');
  await expect.poll(()=>audio.evaluate(el=>el.currentTime)).toBeGreaterThan(0);
  await downloads(page,2,'playing');
  const runway=view.locator('.progress .el-slider__runway');
  await runway.click({position:{x:Math.floor((await runway.boundingBox()).width*0.85),y:2}});
  await expect.poll(()=>view.evaluate(el=>{
    const media=el.querySelector('audio');
    return media ? media.currentTime>=45 && !media.seeking : !!el.querySelector('.fallback');
  })).toBe(true).catch(async e=>{
    sample();
    const state=await view.evaluate(el=>{
      const audio=el.querySelector('audio');
      return audio ? [audio.readyState,audio.networkState,audio.currentTime,audio.seeking,
        audio.buffered.length,audio.buffered.length?audio.buffered.end(0):0,audio.error?.code] : [];
    });
    test.info().annotations.push({type:'safe-failure',description:'Seek state: '+state.join(',')});
    throw e;
  });
  const rejected=await button(view,'重试').isVisible();
  if(rejected){
    expect([429,503]).toContain(statuses.at(-1));
    await downloads(page,1,'seek');
    await button(view,'重试').click();
    await expect(view.getByText('01:00',{exact:true})).toBeVisible();
  }
  expect(ranges.length).toBeGreaterThan(0);
  expect(statuses).toContain(206);
  test.info().annotations.push({type:'preview-sample',
    description:`Range requests=${ranges.length} overlap=${overlap} seek rejected=${rejected}`});
  await button(view,'返回').click();
  await downloads(page,1,'closed');
  expect(await page.evaluate(()=>window.received)).toBe(heldSize);
  await downloads(page,0,'finished');
});

const files={'a.txt':'reader','b.png':pixel,'c.wav':silence(),'d.webm':video};
async function checkFormats(page,open){
  const view=dialog(page);
  await open();
  await expect(view.locator('pre')).toHaveText('reader');
  await button(view,'下一项').click();
  await expect(view.locator('img')).toBeVisible();
  await button(view,'下一项').click();
  await expect(view.getByText('00:06')).toBeVisible();
  await expect(view.locator('audio')).toHaveJSProperty('paused',true);
  await button(view,'下一项').click();
  await expect.poll(()=>view.locator('video').evaluate(el=>el.videoWidth)).toBe(64);
  await expect(view.locator('video')).toHaveJSProperty('paused',true);
}

test('preview public files use protected responses and identify disguised content by bytes',async({page,site})=>{
  const code='int main(void) { return 0; }';
  const {nodes}=await prepare(page,site,{
    ...files,'e.jpg':Buffer.from('%PDF-1.7\n\0'),
    'f.c':Buffer.from(code),'g.c':Buffer.from('\uFEFF'+code,'utf16le')
  },true);
  // ANOF 0.3.2 rejects UTF-16 at HEAD, before the client decodes any body.
  const probes=await page.evaluate(async ids=>{
    const results=[];
    for(const id of ids){
      const r=await fetch('/api/v1/nodes/'+id+'/preview',{method:'HEAD'});
      results.push(r.status);
    }
    return results;
  },[nodes['f.c'],nodes['g.c']]);
  expect(probes).toEqual([200,415]);
  const response=page.waitForResponse(r=>r.url().endsWith('/preview')&&r.request().method()==='GET');
  await checkFormats(page,()=>row(page,'a.txt').click());
  const result=await response;
  expect(result.status()).toBe(206);
  const headers=result.headers();
  expect(headers['content-security-policy']).toContain('sandbox');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['content-range']).toBe('bytes 0-5/6');
  expect(headers.etag===(await result.request().headerValue('if-match'))).toBe(true);
  const view=dialog(page);
  await button(view,'下一项').click();
  await expect(view.getByText('该文件格式暂不支持预览。')).toBeVisible();
  await expect(button(view,'分享')).toHaveCount(0);
});

// Controlled visibility events, not a real desktop tab switch.
async function returnToPreview(page,shared){
  const view=dialog(page);
  const original=await view.locator('video').elementHandle();
  const rechecked=page.waitForResponse(r=>shared
    ? r.request().method()==='HEAD' && r.url().endsWith('/preview')
    : r.url().endsWith('/users/me'));
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  expect((await rechecked).status()).toBe(200);
  await expect(view.locator('video')).toBeVisible();
  await expect(view).toHaveJSProperty('inert',false);
  expect(await original.evaluate(el=>el.isConnected&&el===document.querySelector('.preview-dialog video'))).toBe(true);
}

test('preview shared media respects access scope, revocation and download counters',async({page,site,context})=>{
  const {space,nodes}=await prepare(page,site,files);
  const folder=await request(page,'nodes','POST',{space_id:space.id,parent_id:space.root_node_id,name:'Preview'},201);
  for(const [name,id] of Object.entries(nodes)) await request(page,'nodes/'+id,'PATCH',{name,parent_id:folder.id});
  const {share,token}=await request(page,'shares','POST',{node_id:folder.id,client_share_id:crypto.randomUUID()},201);
  site.secrets.push(token);
  const guest=await (await site.context()).newPage(),member=await context.newPage();
  if(/microsoft/i.test(release())){
    while(Date.now()<Date.parse(share.created_at)+10000) await page.waitForTimeout(200);
  }
  for(const visitor of [guest,member]){
    const clean=site.origin+'/#/shared/'+share.id;
    const paths=[];
    visitor.on('request',r=>{
      if(r.url().includes('/preview')) paths.push(r.url());
    });
    await visitor.goto(clean+'.'+token);
    await checkFormats(visitor,()=>button(visitor,'a.txt').click());
    await returnToPreview(visitor,true);
    expect(visitor.url()===clean).toBe(true);
    const allowed=new Set(Object.values(nodes).map(id=>site.origin+'/api/v1/shared/'+share.id+'/nodes/'+id+'/preview'));
    expect(paths.length>=8 && paths.every(path=>allowed.has(path))).toBe(true);
  }
  const view=dialog(member);
  await button(view,'更多操作').click();
  await member.getByRole('menuitem',{name:'保存到我的云盘'}).click();
  const target=member.getByRole('dialog',{name:'保存到我的云盘'});
  await expect(target.getByRole('navigation',{name:'当前目标路径'})).toContainText('个人空间');
  await button(target,'确认').click();
  await expect(target).toHaveCount(0);
  await expect(view.locator('video')).toBeVisible();
  const copy=await request(page,'nodes/'+space.root_node_id+'/children?limit=100');
  expect(copy.items.some(n=>n.name==='d.webm'&&n.id!==nodes[n.name])).toBe(true);
  expect((await request(page,'shares/'+share.id)).download_count).toBe('0');
  await request(page,'shares/'+share.id+'/revoke','POST',undefined,204);
  for(const visitor of [guest,member]){
    await button(dialog(visitor),'上一项').click();
    await expect(dialog(visitor).getByText('文件不存在或已失效。')).toBeVisible();
    await expect(dialog(visitor).locator('video,audio,.dock')).toHaveCount(0);
    await visitor.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await expect(dialog(visitor)).toHaveCount(0);
    await expect(visitor.locator('main').getByRole('alert')).toContainText('分享不可用');
  }
});

test('preview rejects a late read during upload and releases media on session loss',async({page,site})=>{
  await page.addInitScript(()=>{
    const original=window.fetch;
    let hold=true;
    window.fetch=async(...args)=>{
      if(window.holdPatch && args[1]?.method==='PATCH') await new Promise(resolve=>{window.resumePatch=resolve;});
      const response=await original(...args);
      if(hold && args[1]?.method==='GET' && response.url.endsWith('/preview')){
        hold=false;
        const data=await response.arrayBuffer();
        await new Promise(resolve=>{window.finishRead=resolve;});
        return new Response(data,{status:response.status,headers:response.headers});
      }
      return response;
    };
  });
  await prepare(page,site,{'a.txt':'old','b.webm':video});
  await page.evaluate(()=>{window.holdPatch=true;});
  await button(page,'上传到当前目录').click();
  await page.getByLabel('选择上传文件').setInputFiles({name:'new.txt',mimeType:'text/plain',buffer:Buffer.from('new')});
  await button(page.getByRole('dialog'),'确认').click();
  await page.waitForFunction(()=>!!window.resumePatch);
  await row(page,'a.txt').click();
  await page.waitForFunction(()=>!!window.finishRead);
  const view=dialog(page);
  await button(view,'下一项').click();
  await expect(view.locator('video')).toBeVisible();
  await page.evaluate(()=>{window.finishRead();window.resumePatch();});
  await expect(row(page,'new.txt')).toBeVisible();
  await expect(view.locator('pre')).toHaveCount(0);
  await button(view,'播放').click();
  const media=await view.locator('video').elementHandle();
  await returnToPreview(page,false);
  await request(page,'auth/session','DELETE',undefined,204);
  // Controlled lifecycle event, not a physical desktop tab switch.
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await expect(view).toHaveCount(0);
  await expect(page.locator('.drive')).toHaveCount(0);
  expect(await media.evaluate(el=>el.paused&&!el.hasAttribute('src'))).toBe(true);
});
