import { createHash } from 'node:crypto';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { subscribe } from 'node:diagnostics_channel';
import { basename } from 'node:path';
const out=process.env['TRACE_53_OUT'];
const stamp=()=>performance.timeOrigin+performance.now();
const entries=[];
const keep=(op,file,start,error)=>{
  const ms=stamp()-start;
  if(ms>=2||op.includes('sync')||op==='http'||op==='body')entries.push([op,file,start,ms,error?.code??'']);
};
function group(x){
  const s=String(x).replaceAll('\\','/').toLowerCase();
  const file=basename(s).split('.tmp.')[0];
  if(s.includes('/media/meta/'))return 'meta.'+createHash('sha256').update(file).digest('hex').slice(0,10);
  if(s.includes('/files/'))return 'files';
  if(s.includes('/file/'))return 'fileIndex';
  if(s.includes('/media/'))return 'media';
  if(s.includes('/upload')||s.includes('image-fit'))return 'upload';
  if(s.includes('/sessions/')){
    if(['wire.jsonl','meta.json','state.json','context.jsonl','events.jsonl'].includes(file))return file;
    if(file.endsWith('.jsonl'))return 'sessionLog';
    if(s.includes('/agents/'))return 'agent';
    return 'session';
  }
  if(s.includes('/blobs/'))return 'blobs';
  if(s.includes('kimi-code-home'))return 'data';
  return 'other';
}
const fdTags=new Map();
function watch(obj,key,tag){
  const fn=obj[key];
  obj[key]=async function(...args){
    const file=tag??group(key==='rename'?args[1]:args[0]);
    if(key==='writeFile'&&file.startsWith('meta.')){
      const digest=createHash('sha256').update(args[0]).digest('hex').slice(0,16);
      entries.push(['content',file,stamp(),0,digest]);
    }
    const start=stamp();
    let error;
    try{
      const val=await fn.apply(this,args);
      if(key==='open'){
        fdTags.set(val.fd,file);
        for(const method of ['write','writeFile','sync','datasync','appendFile','close'])watch(val,method,file);
      }
      return val;
    }catch(e){error=e;throw e;}
    finally{keep(key,file,start,error);}
  };
}
if(out){
  for(const fn of ['open','mkdir','writeFile','appendFile','readFile','rename','unlink','stat','realpath','access','readdir'])watch(promises,fn);
  const fsync=fs.fsync;
  fs.fsync=function(fd,cb){
    const start=stamp(),key=fdTags.get(fd)??'other';
    return fsync.call(this,fd,function(...args){keep('fsync',key,start,args[0]);return cb.apply(this,args);});
  };
  syncBuiltinESMExports();
  subscribe('http.server.request.start',({request,response})=>{
    const path=request.url.split('?')[0];
    const kind=path.endsWith('/files')&&request.method==='POST'?'files':path.includes('/prompts/')&&request.method==='PUT'?'prompt':undefined;
    if(!kind)return;
    const start=stamp();
    request.once('end',()=>keep('body',kind,start));
    response.once('finish',()=>keep('http',kind,start));
  });
  let last=stamp();
  setInterval(()=>{
    const t=stamp();
    if(t-last>45)keep('gap','server',last);
    last=t;
  },10).unref();
  process.on('exit',()=>fs.writeFileSync(out,JSON.stringify(entries)));
}
