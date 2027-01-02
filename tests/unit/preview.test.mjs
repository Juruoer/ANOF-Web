import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ID,INSTANCE} from './support.mjs';
import {previewPath, inspectPreview, previewEnabled, readText, readImage, coverPrefix, TEXT_LIMIT, TEXT_CHUNK} from '../../src/preview/api.ts';
import {checkImage, ImageError, IMAGE_LIMIT} from '../../src/preview/image.ts';
import {language, externalLink} from '../../src/preview/format.ts';
import {previewItem} from '../../src/preview/navigation.ts';

const url=previewPath(ID,INSTANCE), signal=new AbortController().signal;
const etag='"sha256-'+'a'.repeat(64)+'"';
function headers(size){
  return {'Content-Type':'text/plain','Content-Length':String(size),'Content-Disposition':'inline',ETag:etag};
}
function partial(bytes,from,end,overrides={}){
  return new Response(bytes.subarray(from,end),{status:206,headers:{...headers(end-from),
    'Content-Range':`bytes ${from}-${end-1}/${bytes.length}`,...overrides}});
}

test('preview URLs contain only scoped ids, HEAD validates length, type and strong tag',async t=>{
  assert.equal(url,'/api/v1/shared/'+INSTANCE+'/nodes/'+ID+'/preview');
  assert.equal(previewPath(ID),'/api/v1/nodes/'+ID+'/preview');
  assert.throws(()=>previewPath(ID,INSTANCE+'?token=x'));
  let patch={};
  const mock=t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,url);
    assert.equal(options.method,'HEAD');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.redirect,'error');
    return new Response(null,{headers:{...headers(0),...patch}});
  });
  const meta=await inspectPreview(url,'0',signal);
  assert.deepEqual(await readText(meta,signal),{text:'',truncated:false});
  assert.equal(mock.mock.callCount(),1);
  for(patch of [{'Content-Length':'1'},{ETag:'W/'+etag},{'Content-Type':'image/svg+xml'},
    {'Content-Type':'text/html'},{'Content-Disposition':'attachment'}]){
    await assert.rejects(inspectPreview(url,'0',signal),{kind:'protocol'});
  }
});

test('text reads exactly eight bounded ranges and drops only a truncated UTF-8 suffix',async t=>{
  const bytes=Buffer.alloc(TEXT_LIMIT+3,65);
  bytes.write('中',TEXT_CHUNK-1);
  bytes.write('😀',TEXT_LIMIT-1);
  let offset=0;
  t.mock.method(globalThis,'fetch',async(_,options)=>{
    const from=offset;
    offset+=TEXT_CHUNK;
    assert.equal(options.headers.Range,`bytes=${from}-${offset-1}`);
    assert.equal(options.headers['If-Match'],etag);
    return partial(bytes,from,offset);
  });
  const result=await readText({length:BigInt(bytes.length),url,etag,type:'text/plain'},signal);
  assert.equal(offset,TEXT_LIMIT);
  assert.equal(result.truncated,true);
  assert.equal(result.text===bytes.subarray(0,TEXT_LIMIT-1).toString(),true);
});

test('200 replacement restarts at byte zero and cancels the unread tail',async t=>{
  const bytes=Buffer.alloc(TEXT_LIMIT+5,65);
  let count=0,cancelled=false;
  t.mock.method(globalThis,'fetch',async()=>{
    if(!count++) return partial(bytes,0,TEXT_CHUNK);
    return new Response(new ReadableStream({
      start(c){c.enqueue(Buffer.alloc(TEXT_LIMIT,66));},
      cancel(){cancelled=true;}
    }),{headers:headers(bytes.length)});
  });
  const result=await readText({length:BigInt(bytes.length),url,etag,type:'text/plain'},signal);
  assert.equal(result.text==='B'.repeat(TEXT_LIMIT),true);
  assert.equal(cancelled,true);
  assert.equal(count,2);
});

test('short, inconsistent, stale and invalid UTF-8 content fails without appending or retrying',async t=>{
  let reply;
  const mock=t.mock.method(globalThis,'fetch',async()=>reply);
  const bytes=Buffer.from('abc');
  const meta={url,etag,type:'text/plain',length:3n};
  for(reply of [partial(bytes,0,3,{'Content-Range':'bytes 1-3/4'}),partial(bytes,0,3,{ETag:'other'}),
    partial(bytes,0,3,{'Content-Length':'4'}),new Response('ab',{headers:headers(3)}),
    partial(Buffer.from([65,65,255]),0,3),new Response(null,{status:412}),new Response(null,{status:416})]){
    await assert.rejects(readText(meta,signal));
  }
  assert.equal(mock.mock.callCount(),7);
});

test('preview follows server order across directory-only pages and commits only the displayed page',async()=>{
  const file=id=>({id,name:id,kind:'file',size:'0'}),folder={id:'folder',kind:'directory'};
  const first={items:[file('z'),folder],next_cursor:'opaque1'};
  const pages=new Map([[undefined,first],['opaque1',{items:[folder],next_cursor:'opaque2'}],
    ['opaque2',{items:[folder,file('a'),file('b')],next_cursor:null}]]);
  const committed=[],reads=[];
  const start=previewItem({read:async cursor=>{reads.push(cursor);return pages.get(cursor);},show:p=>committed.push(p),
    download:()=>{},action:()=>undefined},{...first,cursor:undefined,previous:[]},first.items[0]);
  assert.equal(await start.adjacent(-1,signal),null);
  const second=await start.adjacent(1,signal);
  assert.equal(second.name,'a');
  assert.equal((await second.adjacent(-1,signal)).name,'z');
  const last=await second.adjacent(1,signal);
  assert.equal(await last.adjacent(1,signal),null);
  assert.equal(committed.length,0);
  assert.deepEqual(reads,['opaque1','opaque2']);
  last.show();
  assert.deepEqual(committed[0].previous,[undefined,'opaque1']);
  assert.equal(committed[0].cursor,'opaque2');
  await assert.rejects(start.adjacent(1,AbortSignal.abort()));
  pages.get('opaque1').next_cursor='opaque1';
  await assert.rejects(start.adjacent(1,signal),{kind:'protocol'});
});

test('source selection and Markdown links keep executable and relative targets inert',()=>{
  assert.equal(language('readme.MD'),'markdown');
  assert.equal(language('test.CPP'),'cpp');
  assert.equal(language('file.constructor'),'');
  assert.equal(externalLink('https://example.org/a'),'https://example.org/a');
  for(const url of ['javascript:alert(1)','data:text/html,abc','file:///home/me','/api/v1/nodes','//example.org','https://user:pass@example.org'])
    assert.equal(externalLink(url),undefined);
});


const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
test('preview checks image dimensions, encoded bounds and cumulative animation cost before decoding',()=>{
  const gif=Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b','hex');
  const jpeg=Buffer.from('ffd8ffe00002ffc2000b080002000301011100','hex');
  const webp=Buffer.from('5249464611000000574542505650384c050000002f01400000','hex');
  for(const [type,bytes,width,height] of [['png',png,1,1],['gif',gif,1,1],['jpeg',jpeg,3,2],['webp',webp,2,2]]){
    assert.deepEqual(checkImage(bytes,'image/'+type),{width,height});
    assert.throws(()=>checkImage(bytes.subarray(0,10),'image/'+type),ImageError);
  }
  const huge=Buffer.from(png);
  huge.writeUInt32BE(25000001,16);
  assert.throws(()=>checkImage(huge,'image/png'),/分辨率/);
  const animated=Buffer.concat([gif.subarray(0,-1),gif.subarray(19)]);
  assert.throws(()=>checkImage(animated,'image/gif',1),/动画/);
  assert.throws(()=>checkImage(png,'image/jpeg'),ImageError);
});

test('preview bounds image requests and reads at most one cover prefix for eligible audio',async t=>{
  const meta={url,etag,type:'image/png',length:BigInt(png.length)};
  const mock=t.mock.method(globalThis,'fetch',async()=>partial(png,0,png.length,{'Content-Type':meta.type}));
  await assert.rejects(readImage({...meta,length:BigInt(IMAGE_LIMIT+1)},signal),/20 MiB/);
  assert.equal(await coverPrefix({...meta,type:'audio/wav'},signal),undefined);
  assert.equal(mock.mock.callCount(),0);
  assert.equal((await readImage(meta,signal)).size,png.length);
  const bytes=Buffer.alloc(1024*1024);
  mock.mock.mockImplementation(async(path,{headers})=>{
    assert.equal(headers.Range,'bytes=0-524287');
    assert.equal(headers['If-Match'],etag);
    return partial(bytes,0,524288,{'Content-Type':'audio/flac'});
  });
  assert.equal((await coverPrefix({...meta,type:'audio/flac',length:BigInt(bytes.length)},signal)).length,524288);
  assert.equal(mock.mock.callCount(),2);
});

const utf16={'Content-Type':'text/plain; charset=utf-16'};
function encoded(text,bigEndian){
  const bytes=Buffer.from('\uFEFF'+text,'utf16le');
  return bigEndian?bytes.swap16():bytes;
}

test('UTF-16 uses one BOM across ranges, keeps inner BOM and stops before a truncated surrogate',async t=>{
  let bytes;
  t.mock.method(globalThis,'fetch',async(_,init)=>{
    if(init.method==='HEAD')return new Response(null,{headers:{...headers(bytes.length),'Content-Type':'Text/Plain; Charset="UTF-16"'}});
    const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    assert.equal(init.headers['If-Match'],etag);
    return partial(bytes,Number(from),Number(to)+1,utf16);
  });
  const start='文'.repeat(TEXT_CHUNK/2-2)+'😀\uFEFF';
  for(const be of [false,true]){
    const prefix=start+'a'.repeat(TEXT_LIMIT/2-2-start.length);
    for(const text of [start,prefix+'😀']){
      bytes=encoded(text,be);
      const meta=await inspectPreview(url,String(bytes.length),signal);
      assert.equal(meta.charset,'utf-16');
      const result=await readText(meta,signal);
      assert.equal(result.truncated,text!==start);
      assert.equal(result.text===(result.truncated?prefix:text),true);
    }
  }
});

test('UTF-16 rejects missing BOM, UTF-32, odd lengths, bad pairs and a charset change',async t=>{
  let bytes,params=utf16;
  const meta={url,type:'text/plain',charset:'utf-16',etag};
  t.mock.method(globalThis,'fetch',async()=>partial(bytes,0,bytes.length,params));
  const read=()=>readText({...meta,length:BigInt(bytes.length)},signal);
  for(bytes of [Buffer.alloc(0),Buffer.from('AB'),Buffer.from([255,254,0,0]),Buffer.from([255,254,65]),
      encoded('\ud800',false),encoded('\udc00',true),encoded('\ud800a',true)]){
    await assert.rejects(read(),{code:'INVALID_TEXT'});
  }
  bytes=encoded('text',false);
  for(params of [{},{'Content-Type':'text/plain; charset=utf-16le'},{'Content-Type':'text/plain;charset=utf-16;charset=utf-8'}])
    await assert.rejects(read(),{kind:'protocol'});
});

test('UTF-16 full response replaces an earlier range including its byte order',async t=>{
  const original=encoded('a'.repeat(TEXT_CHUNK/2),false);
  const replacement=encoded('中'.repeat(TEXT_CHUNK/2),true);
  let count=0;
  t.mock.method(globalThis,'fetch',async()=>count++===0?partial(original,0,TEXT_CHUNK,utf16)
    :new Response(replacement,{headers:{...headers(replacement.length),...utf16}}));
  const result=await readText({url,type:'text/plain',charset:'utf-16',etag,length:BigInt(original.length)},signal);
  assert.equal(count,2);
  assert.equal(result.text==='中'.repeat(TEXT_CHUNK/2),true);
});

test('QuickTime and UTF-16 require their own capabilities before reading content',async t=>{
  let type;
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{headers:{...headers(4),'Content-Type':type}}));
  const flags={preview:true,preview_utf16:false,preview_quicktime:false};
  for(const [header,flag] of [['video/quicktime','preview_quicktime'],['text/plain; charset=utf-16','preview_utf16']]){
    type=header;
    const meta=await inspectPreview(url,'4',signal);
    assert.equal(previewEnabled(meta,flags),false);
    assert.equal(previewEnabled(meta,{...flags,[flag]:true}),true);
    assert.equal(previewEnabled(meta,{...flags,[flag]:true,preview:false}),false);
  }
  for(type of ['text/plain; charset=utf-16be','video/quicktime; charset=utf-16','text/plain; charset=utf-16; x=y'])
    await assert.rejects(inspectPreview(url,'4',signal),{kind:'protocol'});
});

test('media probes back off within one shared budget, validate a single byte and stop on refusal',async t=>{
  const {waitForMedia,retryDelays}=await import('../../src/preview/mediaRecovery.ts');
  const meta={url,type:'audio/mpeg',length:10n,etag};
  const delays=[];
  t.mock.method(globalThis,'setTimeout',(callback,delay)=>{delays.push(delay);queueMicrotask(callback);});
  const statuses=[429,503,206,401,403,404,412,416];
  const mock=t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(path,url);
    assert.equal(options.headers.Range,'bytes=0-0');
    assert.equal(options.headers['If-Match'],etag);
    const status=statuses.shift()??429;
    return status===206 ? partial(new Uint8Array(10),0,1,{'Content-Type':meta.type}) : new Response(null,{status});
  });
  const budget={attempt:0};
  await waitForMedia(meta,signal,budget);
  assert.equal(budget.attempt,3);
  for(const status of [401,403,404,412,416]) await assert.rejects(waitForMedia(meta,signal,{attempt:0}),{status});
  delays.length=0;
  await assert.rejects(waitForMedia(meta,signal,budget),{status:429});
  assert.equal(delays.length,retryDelays.length-3);
  delays.forEach((ms,i)=>assert.ok(ms>=retryDelays[i+3]*0.9 && ms<=retryDelays[i+3]*1.1));
  const count=mock.mock.callCount();
  await assert.rejects(waitForMedia(meta,signal,budget));
  const controller=new AbortController();
  const pending=waitForMedia(meta,controller.signal,{attempt:0});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(mock.mock.callCount(),count);
});
