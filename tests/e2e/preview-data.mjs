import {expect,login} from './fixture.mjs';

export const button=(region,name)=>region.getByRole('button',{name,exact:true});
export const row=(page,name)=>page.locator('.drive .el-table__body-wrapper').getByText(name,{exact:true});
export async function prepare(page,site,files,publicSpace=false){
  await login(page,site.origin);
  // Publish small fixtures through the real API, independently of the SPA upload scheduler.
  const space=await page.evaluate(async kind=>{
    const {items}=await (await fetch('/api/v1/spaces')).json();
    return items.find(item=>item.kind===kind);
  },publicSpace?'public':'private');
  const nodes=await publishFiles(page,space,files);
  await page.getByRole('menuitem',{name:'文件管理',exact:true}).click();
  if(publicSpace) await page.getByRole('menuitem',{name:'公共空间',exact:true}).click();
  for(const name of Object.keys(files)) await expect(row(page,name)).toBeVisible();
  return {space,nodes};
}

export async function publishFiles(page,space,files){
  const nodes={};
  for(const [name,content] of Object.entries(files)){
    const path=await page.evaluate(async({space,name,data})=>{
      const headers={'X-ANOF-Request':'1','Content-Type':'application/json'};
      const bytes=Uint8Array.fromBase64(data);
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const create=await fetch('/api/v1/uploads',{method:'POST',headers,body:JSON.stringify({
        client_upload_id:crypto.randomUUID(),space_id:space.id,parent_id:space.root_node_id,
        name,length:String(bytes.length),sha256:digest.toHex()
      })});
      if(create.status!==201) throw Error('Fixture registration');
      const path='/api/v1/uploads/'+(await create.json()).id;
      const sent=await fetch(path,{method:'PATCH',headers:{...headers,'Content-Type':'application/offset+octet-stream',
        'Upload-Offset':'0'},body:bytes});
      if(sent.status!==204) throw Error('Fixture bytes');
      const finish=await fetch(path+'/complete',{method:'POST',headers,body:'{}'});
      if(finish.status!==202) throw Error('Fixture completion');
      return path;
    },{space,name,data:Buffer.from(content).toString('base64')});
    await expect.poll(async()=>{
      const job=await page.evaluate(async path=>(await fetch(path)).json(),path);
      nodes[name]=job.result_node_id;
      return job.state;
    }).toBe('COMPLETED');
  }
  return nodes;
}

// Six seconds of silence, PCM mono 8 kHz. The WebM contains two solid colours at 2 fps.
export function silence(seconds=6){
  const bytes=Buffer.alloc(44+seconds*16000);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length-8,4);
  bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);
  bytes.writeUInt16LE(1,20);
  bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(8000,24);
  bytes.writeUInt32LE(16000,28);
  bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);
  bytes.write('data',36);
  bytes.writeUInt32LE(bytes.length-44,40);
  return bytes;
}
export const video=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAL5EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEnTbuMU6uEHFO7a1OsggLj7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuMS4xMDBXQYxMYXZmNjEuMS4xMDBEiYhAt3AAAAAAABZUrmvMrgEAAAAAAABD14EBc8WIo45PY/nL4NWcgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QdzWUA4JSwgUC6gTCagQJVsIhVt4ECVbiBAhJUw2f+c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS4xLjEwMHNz2WPAi2PFiKOOT2P5y+DVZ8ikRaOHRU5DT0RFUkSHl0xhdmM2MS4zLjEwMCBsaWJ2cHgtdnA5Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowNi4wMDAwMDAwMDAAH0O2dUEV54EAo66BAACAgkmDQgAD8AL2ADgkHBhCAAAwcAAAfJBD//fsA3//1gg//76OOebcduWAo5OBAfQAhgBAkpwASUAAAyAAAFRwo5OBA+gAhgBAkpwASsAAAyAAAFRwo5OBBdwAhgBAkpwAScAAAyAAAFRwo5OBB9AAhgBAkpwASKAAAyAAAFRwo5OBCcQAhgBAkpwAR4AAAyAAAFRwo6OBC7gAhgBAkpwARuAAA2AAAAEz//+1HAAAR///m0f//+5CAKOTgQ2sAIYAQJKcAEZAAAMgAABUcKOTgQ+gAIYAQJKcAEXAAAMgAABUcKOTgRGUAIYAQJKcAEVAAAMgAABUcKOTgROIAIYAwJKcAEEAAAMgAABUcB9DtnWZ54IVfKOTgQAAAIYAQJKcAETgAAMgAABUcBxTu2uRu4+zgQC3iveBAfGCAarwgQM=','base64');
export const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

// Structurally identified tracks without decodable samples exercise native-player fallback.
export function movieContainer(brand, padding=0){
  function box(type,...parts){
    const header=Buffer.alloc(8);
    const result=Buffer.concat([header,...parts]);
    result.writeUInt32BE(result.length);
    result.write(type,4);
    return result;
  }
  const track=type=>box('trak',box('mdia',box('hdlr',Buffer.alloc(8),Buffer.from(type),Buffer.alloc(12))));
  return Buffer.concat([box('ftyp',Buffer.from(brand),Buffer.alloc(4)),box('mdat',Buffer.alloc(40000)),
    box('moov',track('soun'),box('free',Buffer.alloc(padding)),track('vide'))]);
}
