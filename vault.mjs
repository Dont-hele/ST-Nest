import {guard,cancelGuard} from './guardian.mjs';
import {cloudAPI} from './cloud.mjs';
import {timeAPI,localJob} from './time.mjs';
import {pipeline} from 'node:stream/promises';
// NEST3. Password and recovery code independently wrap a random vault key.
// A fresh key per archive authenticates each numbered record and the final totals.
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createReadStream} from 'node:fs';
const random=crypto.randomBytes;
const magic='NEST3';
const alg='aes-256-gcm';
const chunk=256*1024, maxFrame=chunk+32;
const join=Buffer.concat;
const text=v=>Buffer.from(JSON.stringify(v));
const hash=()=>crypto.createHash('sha256');
const idOK=id=>typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const passOK=p=>typeof p==='string'&&p.trim().length>=12&&p.length<=512;
function check(cond){if(!cond)throw Error('Invalid archive');}
function bytes(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function encode(key,plain,aad){
 const iv=random(12),c=crypto.createCipheriv(alg,key,iv);
 c.setAAD(Buffer.from(aad));
 return join([iv,c.update(plain),c.final(),c.getAuthTag()]);
}
function decode(key,data,aad){
 check(data.length>=28);
 const d=crypto.createDecipheriv(alg,key,data.subarray(0,12));
 d.setAAD(Buffer.from(aad));d.setAuthTag(data.subarray(-16));
 return join([d.update(data.subarray(12,-16)),d.final()]);
}
function wrap(key,value,context){return encode(key,value,context).toString('base64url');}
function unwrap(key,value,context){return decode(key,Buffer.from(value,'base64url'),context);}
async function derive(password,salt){
 check(passOK(password)&&typeof crypto.argon2==='function');
 const nonce=Buffer.from(salt,'base64url');check(nonce.length===16);
 const message=Buffer.from(password.normalize('NFC'));
 try{return await promisify(crypto.argon2)('argon2id',{message,nonce,parallelism:1,memory:65536,passes:3,tagLength:32});}
 finally{message.fill(0);}
}
async function setPass(conf,key,password){
 const salt=random(16).toString('base64url');
 const k=await derive(password,salt);
 try{return {...conf,salt,pass:wrap(k,key,magic+conf.id+'password')};}finally{k.fill(0);}
}
async function open(conf,body){
 check(conf?.format===magic&&idOK(conf.id));
 const field=body.recovery?'recovery':body.ticket?'device':'password';
 const k=field==='password'?await derive(body.password,conf.salt):Buffer.from(body.recovery||body.ticket,'base64url');
 check(k.length===32&&(!(body.recovery||body.ticket)||k.toString('base64url')===(body.recovery||body.ticket)));
 try{
  const key=unwrap(k,field==='password'?conf.pass:conf[field],magic+conf.id+field);
  check(key.length===32);
  const name=unwrap(key,conf.name,magic+conf.id+'name').toString();
  return {key,name};
 }finally{k.fill(0);}
}
function header(conf){const {format,id,salt,pass,recovery,name}=conf;return {format,id,salt,pass,recovery,name};}
async function readExact(h,n){
 check(n>=0&&n<=maxFrame);
 const buf=Buffer.alloc(n);
 let i=0;while(i<n){const {bytesRead}=await h.read(buf,i,n-i,null);check(bytesRead>0);i+=bytesRead;}
 return buf;
}
async function readHeader(h){
 const len=(await readExact(h,4)).readUInt32BE();check(len<=4096);
 return JSON.parse((await readExact(h,len)).toString());
}
function signature(conf,key){
 return crypto.createHmac('sha256',key).update('nest:header:v3').update(text(header(conf))).digest('base64url');
}
function packHeader(conf,key){
 const data=text({...header(conf),signature:signature(conf,key)});return join([bytes(data.length),data]);
}
async function writeAll(h,buf){
 let i=0;while(i<buf.length){const {bytesWritten}=await h.write(buf,i,buf.length-i,null);check(bytesWritten>0);i+=bytesWritten;}
}
async function writePayload(file,files,root,key,id,checked,progress){
 const fd=await fs.open(file,'wx',0o600);
 const session=random(32);let seq=0,total=0;
 const frame=async(tag,data)=>{
  const payload=encode(session,join([Buffer.from([tag]),data]),magic+id+':'+seq++);
  await writeAll(fd,join([bytes(payload.length),payload]));
 };
 try{
  await writeAll(fd,encode(key,session,magic+id+'archive'));
  for(const f of files){
   const src=await checked(root,f.rel);
   await frame(1,text({rel:f.rel,size:f.size}));
   const sum=hash();let actual=0;
   for await(const b of createReadStream(src,{highWaterMark:chunk})){
    sum.update(b);actual+=b.length;total+=b.length;
    await frame(2,b);await progress(total);
   }
   check(actual===f.size);await frame(3,sum.digest());
  }
  await frame(4,text({files:files.length,bytes:total}));
  await fd.sync();
 }finally{session.fill(0);await fd.close();}
}
function portable(rel){
 if(typeof rel!=='string'||rel.length>4096)return false;
 const parts=rel.split('/');
 return parts.length>1&&parts.length<=102&&parts.every(p=>p&&p!=='.'&&p!=='..'&&!/[\\:<>"/|?*\x00-\x1f]/.test(p)&&!/[ .]$/.test(p)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
}
async function parsePayload(fd,key,id,out,permit,progress,select){
 const session=decode(key,await readExact(fd,60),magic+id+'archive');
 let seq=0,current,handle,sum,received=0,total=0;
 const records=[],names=new Set();
 try{
  for(;;){
   const data=await readExact(fd,(await readExact(fd,4)).readUInt32BE());
   const plain=decode(session,data,magic+id+':'+seq++);
   const tag=plain[0],payload=plain.subarray(1);
   if(tag===1){
    check(!current&&records.length<500000);
    const {rel,size}=JSON.parse(payload.toString());
    check(portable(rel)&&permit(rel)&&!names.has(rel)&&Number.isSafeInteger(size)&&size>=0);
    names.add(rel);current={rel,size};received=0;sum=hash();
    if(out){
     const dest=path.join(out,'data',rel);
     await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
     handle=await fs.open(dest,'wx',0o600);
    }
   }else if(tag===2){
    check(current&&payload.length&&received+payload.length<=current.size);
    received+=payload.length;total+=payload.length;sum.update(payload);
    if(select)await select(current,payload);
    if(handle)await writeAll(handle,payload);
    await progress(total);
   }else if(tag===3){
    check(current&&received===current.size&&sum.digest().equals(payload));
    if(handle){await handle.close();handle=null;}
    records.push({...current,sha:payload.toString('hex')});current=null;
   }else{
    check(tag===4&&!current&&records.length);
    const end=JSON.parse(payload.toString());
    check(end.files===records.length&&end.bytes===total);
    check((await fd.read(Buffer.alloc(1),0,1,null)).bytesRead===0);
    return {files:records,bytes:total};
   }
  }
 }finally{session.fill(0);if(handle)await handle.close();}
}
export function vaultAPI({directory,stat,atomic,readJson,requireThat,Notice,list,checked,verify,allowed,blockedFile,safeName,exclusive,base,env}){
 const cloud=cloudAPI({readJson,atomic,requireThat,encode,decode,derive,header,open,idOK,stat});
 const time=timeAPI({cloud,env,encode,decode,checked,directory,stat,allowed,atomic,readJson,blockedFile,portable,requireThat,space,exclusive,base});
 const exits=new Map(),sessions=new Map(),uploads=new Map(),progresses=new Map();
 const fail='无法解锁或校验。请检查密码、恢复码和文件完整性';
 const permit=rel=>{const parts=rel.split('/');return allowed(parts[0]==='.st-bainiaodata'?parts.slice(0,3).join('/'):parts[0])&&!blockedFile(parts.at(-1));};
 const timeout=ms=>Math.min(60,Math.max(1,Number(ms)||15))*60000;
 function drop(scope,idle=false){
  cancelGuard(scope);clearTimeout(exits.get(scope));exits.delete(scope);
  time.drop(scope,idle);
  const old=sessions.get(scope);
  if(old){clearTimeout(old.timer);old.key.fill(0);for(const key of old.shelves?.values()||[])key.fill(0);sessions.delete(scope);}
 }
 function touch(scope,s){
  clearTimeout(s.timer);
  s.timer=setTimeout(()=>drop(scope,true),s.ttl);s.timer.unref();
 }
 async function archives(folder,trashed=false){
  const result=[];
  for(const name of await fs.readdir(folder)){
   const id=name.slice(0,-4);
   if(!idOK(id)||!name.endsWith('.bin'))continue;
   const st=await stat(path.join(folder,name));
   if(st?.isFile())result.push({id,bytes:st.size,at:new Date(st.mtimeMs).toISOString(),pinned:!!(await stat(path.join(folder,id+'.keep')))});
  }
  if(!trashed){
   const bin=await directory(folder,'trash');
   if(await stat(bin))result.push(...await archives(bin,true));
  }else for(const item of result)item.trashed=true;
  return result.sort((a,b)=>b.at.localeCompare(a.at));
 }
 async function space(dir,needed){
  const st=await fs.statfs(dir);requireThat(st.bavail*st.bsize>needed+64*1024*1024,'空间不足，需额外预留 64 MiB');
 }
 const step=524288;
 function armUpload(scope,u){
  clearTimeout(u.timer);
  u.timer=setTimeout(()=>{
   if(uploads.get(scope)!==u)return;
   uploads.delete(scope);
   if(!u.map)fs.rm(u.file,{force:true}).catch(()=>{});
  },3600000);u.timer.unref();
 }
 async function writeAt(file,buf,offset,durable){
  const st=await fs.lstat(file);check(st.isFile()&&st.nlink===1);
  const fd=await fs.open(file,'r+');
  try{
   const current=await fd.stat();check(current.dev===st.dev&&current.ino===st.ino&&current.nlink===1);
   for(let n=0;n<buf.length;){
    const {bytesWritten}=await fd.write(buf,n,buf.length-n,offset+n);check(bytesWritten>0);n+=bytesWritten;
   }
   if(durable)await fd.sync();
  }finally{await fd.close();}
 }
 async function route(root,loc,b,res,task){
  const report=async(done,total)=>{
   progresses.set(loc.scope,{done,total});
   if(task){task.done=done;task.total=total||0;await task.checkpoint();}
  };
  const {scope,vault}=loc;
  const op=b.op;
  requireThat(typeof crypto.argon2==='function','本机 Node.js 缺少 Argon2 支持，请使用带该接口的 Node.js 24.7+');
  const top=await directory(vault,'encrypted',true);
  const vaults=async()=> (await fs.readdir(top,{withFileTypes:true})).filter(e=>e.isDirectory()&&idOK(e.name)).map(e=>e.name);
  if(typeof op==='string'&&op.startsWith('drive')){
   const result=await cloud.pre(loc,b,top);
   requireThat(result,'未知云端操作');return result;
  }
  if(op==='vaults')return {vaults:await vaults()};
  if(op==='lock'){drop(scope);return {ok:true};}
  if(op==='new'||op==='unlock'){
   const fresh=op==='new',id=fresh?crypto.randomUUID():b.box;
   requireThat(idOK(id));
   const folder=await directory(top,id);
   const config=path.join(folder,'key.json');
   let conf,key,name,recovery,ticket;
   if(fresh){
    requireThat(safeName(b.name)&&passOK(b.password),'请填写仓库名称和至少 12 位的密码');
    name=b.name.trim();key=random(32);recovery=random(32).toString('base64url');
    conf=await setPass({format:magic,id,name:wrap(key,Buffer.from(name),magic+id+'name'),recovery:wrap(Buffer.from(recovery,'base64url'),key,magic+id+'recovery')},key,b.password);
    await fs.mkdir(folder,{mode:0o700});
   }else{
    conf=await readJson(config);check(conf?.id===id);
    ({key,name}=await open(conf,b));
   }
   if(b.remember&&!b.ticket){
    ticket=random(32).toString('base64url');
    conf.device=wrap(Buffer.from(ticket,'base64url'),key,magic+id+'device');
   }
   if(fresh||ticket)await atomic(config,conf);
   drop(scope);
   const s={id,key,name,handle:crypto.randomUUID(),ttl:timeout(b.minutes)};
   sessions.set(scope,s);touch(scope,s);
   let timeError=false;
   try{await time.invoke(root,loc,folder,s,{op:'timeArm'});}catch{timeError=true;}
   return {timeError,id,name,handle:s.handle,recovery,ticket,items:await archives(folder)};
  }
  const work=async(file,conf,key,skip,out)=>{
   if(task){task.label=out?'解包':'校验';await report(0);}
   const h=await fs.open(file,'r');
   try{
    if(skip)await readHeader(h);
    return await parsePayload(h,key,conf.id,out,permit,report);
   }finally{await h.close();}
  };
  async function extract(file,conf,key,skip){
   const id=crypto.randomUUID(),temp=path.join(vault,'.partial-'+id);
   const summary=await work(file,conf,key,skip,null);
   await space(vault,summary.bytes+8192*summary.files.length);
   await fs.mkdir(temp,{mode:0o700});
   try{
    const data=await work(file,conf,key,skip,temp);
    const m={id,at:new Date().toISOString(),...data};
    await atomic(path.join(temp,'manifest.json'),{...m,checksum:hash().update(text(m)).digest('hex')});
    const ok=await verify(temp,id,task);
    await task.seal();
    await fs.rename(temp,path.join(vault,id));return ok;
   }catch(e){await fs.rm(temp,{recursive:true,force:true});throw e;}
  }
  // The client fingerprint only selects candidate data. Recheck each saved
  // ciphertext slice, report its SHA to the browser, and authenticate the
  // entire archive as usual before extraction. Never accept a client path.
  if(op==='startUpload'){
   requireThat(Number.isSafeInteger(b.size)&&b.size>64&&b.size<=8*1024**3,'导入文件上限为 8 GiB');
   const resume=b.fileKey!==undefined;
   if(resume)check(b.parallel===true&&typeof b.fileKey==='string'&&/^[a-f0-9]{64}$/.test(b.fileKey));
   const prev=uploads.get(scope);
   if(prev){clearTimeout(prev.timer);uploads.delete(scope);if(!prev.map)await fs.rm(prev.file,{force:true});}
   const id=crypto.randomUUID();
   const u={id,offset:0,size:b.size,chunks:b.parallel===true?new Set():null,file:path.join(top,'.upload-'+id)};
   const chunks=[];
   if(resume){
    const prefix='.incoming77-'+hash().update(text([scope,b.size,b.fileKey])).digest('hex')+'-';
    let match;
    for(const ent of await fs.readdir(top,{withFileTypes:true})){
     if(!ent.isFile()||!/^\.incoming77-[a-f0-9]{64}-[a-f0-9-]{36}(\.parts)?$/.test(ent.name))continue;
     const file=path.join(top,ent.name),st=await fs.lstat(file);
     if(st.isFile()&&Date.now()-st.mtimeMs>86400000){await fs.unlink(file).catch(()=>{});continue;}
     if(ent.name.startsWith(prefix)&&idOK(ent.name.slice(prefix.length)))match=file;
    }
    u.file=match||path.join(top,prefix+crypto.randomUUID());
    u.map=u.file+'.parts';
    if(match){
     const st=await fs.lstat(match);
     check(st.isFile()&&st.nlink===1&&st.size<=u.size);
     const meta=await fs.lstat(u.map).catch(e=>{if(e.code!=='ENOENT')throw e;});
     if(meta){
      check(meta.isFile()&&meta.nlink===1&&meta.size<=32*Math.ceil(u.size/step));
      const sums=await fs.readFile(u.map),part=Buffer.alloc(step),fd=await fs.open(match,'r');
      try{
       for(let p=0;p+32<=sums.length;p+=32){
        await report(p/32*step,u.size);
        const offset=p/32*step,len=Math.min(step,u.size-offset);
        const sha=sums.toString('hex',p,p+32);
        if(/^0+$/.test(sha)||offset+len>st.size)continue;
        const r=await fd.read(part,0,len,offset);
        if(r.bytesRead===len&&hash().update(part.subarray(0,len)).digest('hex')===sha){
         chunks.push({offset,sha});u.chunks.add(offset);u.offset+=len;
        }
       }
      }finally{await fd.close();}
     }
    }
    u.restored=new Set(u.chunks);
    await space(top,u.size-u.offset);
    if(!match)await fs.writeFile(u.file,'',{flag:'wx',mode:0o600});
    if(!await stat(u.map))await fs.writeFile(u.map,'',{flag:'wx',mode:0o600});
   }else{
    await space(top,b.size);
    await fs.writeFile(u.file,'',{flag:'wx',mode:0o600});
   }
   await task.seal();
   armUpload(scope,u);uploads.set(scope,u);return resume?{id,chunks}:{id};
  }
  if(op==='upload'||op==='import'||op==='cancelUpload'){
   const u=uploads.get(scope);requireThat(u&&b.upload===u.id,'请重新选择加密包');
   if(op==='cancelUpload'){
    clearTimeout(u.timer);uploads.delete(scope);
    if(!u.map)await fs.rm(u.file,{force:true});
    return {cancelled:true, resumable:!!u.map};
   }
   if(op==='upload'){
    requireThat(typeof b.data==='string'&&b.data.length<=4*1024*1024);
    const buf=Buffer.from(b.data,'base64');
    if(u.chunks){
     const at=b.offset;
     check(b.parallel===true&&Number.isSafeInteger(at)&&at>=0&&at<u.size&&at%step===0&&
      buf.length===Math.min(step,u.size-at));
     const sha=u.map&&hash().update(buf).digest();
     if(u.map)check(b.sha===sha.toString('hex'));
     const replacing=u.restored?.delete(at);
     check(replacing||!u.chunks.has(at));
     if(replacing)u.offset-=buf.length;
     u.chunks.add(at);
     try{
      await writeAt(u.file,buf,at,!!u.map);
      if(u.map)await writeAt(u.map,sha,at/step*32,true);
      check(uploads.get(scope)===u);
      armUpload(scope,u);
      u.offset+=buf.length;return {offset:u.offset};
     }catch(e){u.chunks.delete(at);throw e;}
    }
    check(!b.parallel&&u.offset===b.offset&&buf.length>0&&u.offset+buf.length<=u.size);
    await fs.appendFile(u.file,buf);u.offset+=buf.length;return {offset:u.offset};
   }
   clearTimeout(u.timer);uploads.delete(scope);
   let key;
   try{
    check(u.offset===u.size);
    const st=await fs.lstat(u.file);check(st.isFile()&&st.size===u.size&&st.nlink===1);
    const h=await fs.open(u.file,'r');let conf;
    try{conf=await readHeader(h);}finally{await h.close();}
    ({key}=await open(conf,{password:b.password,recovery:b.recovery}));
    check(conf.signature===signature(conf,key));
    return await extract(u.file,conf,key,true);
   }finally{key?.fill(0);await fs.rm(u.file,{force:true});if(u.map)await fs.rm(u.map,{force:true});}
  }
  const s=sessions.get(scope);
  requireThat(s&&s.id===b.box&&s.handle===b.handle,'仓库已锁定，请重新解锁');
  // run() suspends the idle timer for authenticated work and rearms it on exit.
  // Never rearm it mid-transfer. A paused receiver may outlive the idle period.
  const folder=await directory(top,s.id),config=path.join(folder,'key.json'),conf=await readJson(config);
  check(conf?.id===s.id);
  if(op==='preferences5'){
   const ttl=timeout(b.minutes);
   let ticket;
   if(b.remember===true){
    ticket=random(32).toString('base64url');
    conf.device=wrap(Buffer.from(ticket,'base64url'),s.key,magic+s.id+'device');
   }else delete conf.device;
   await atomic(config,conf);s.ttl=ttl;return {ticket,minutes:ttl/60000};
  }
  if(op==='cloudRelay'){
   if(b.cmd==='leaving'){
    clearTimeout(exits.get(scope));
    const timer=setTimeout(async()=>{
     if(exits.get(scope)!==timer||sessions.get(scope)!==s)return;
     try{await exclusive(async()=>{
      clearTimeout(s.timer);
      try{
       const result=await time.invoke(root,loc,folder,s,{op:'cloudRelay',cmd:'release',head:b.head});
       if(!result.owner)cancelGuard(scope);
      }finally{if(sessions.get(scope)===s)touch(scope,s);}
     });}catch{}finally{if(exits.get(scope)===timer)exits.delete(scope);}
    },12000);timer.unref();exits.set(scope,timer);return {queued:true};
   }
   clearTimeout(exits.get(scope));exits.delete(scope);
   const state=await time.invoke(root,loc,folder,s,b);
   if(state.ready&&state.background&&!state.review&&(!state.ref||state.applied===state.ref.point)){
    guard(scope,{root,scope,id:s.id,device:loc.device.id,key:s.key,head:state.head,generation:loc.generation});
   }else cancelGuard(scope);
   return state;
  }
  if(op==='cloudPause'||op==='cloudSettings'&&!b.enabled||op==='timeSettings'&&!b.opts?.background){
   cancelGuard(scope);clearTimeout(exits.get(scope));exits.delete(scope);
  }
  if(typeof op==='string'&&op.startsWith('cloud'))return time.invoke(root,loc,folder,s,b);
  if(typeof op==='string'&&op.startsWith('time')&&op!=='timeArm'){
   if(op==='timeExport'){
    await time.invoke(root,loc,folder,s,b,async(data,t)=>{
     t.label='下载';t.done=0;
    res.type('application/octet-stream');res.set('Content-Disposition','attachment; filename="nest-recovery.bin"');
     if(!res.write){res.end(data);return;}
     res.set('Content-Length',String(data.length));
     await pipeline((async function*(){
      for(let i=0;i<data.length;i+=262144){
       await t.checkpoint();
       const part=data.subarray(i,i+262144);
       yield part;t.done+=part.length;
      }
      await t.seal();
     })(),res);
    });
    return null;
   }
   return time.invoke(root,loc,folder,s,b);
  }
  if(op==='password'){
   requireThat(passOK(b.next),'新密码至少 12 位');
   const auth=await open(conf,{password:b.password,recovery:b.recovery});
   check(auth.key.equals(s.key));auth.key.fill(0);
   delete conf.device;
   await atomic(config,await setPass(conf,s.key,b.next));drop(scope);return {ok:true};
  }
  if(op==='forget'){delete conf.device;await atomic(config,conf);drop(scope);return {ok:true};}
  if(op==='save'){
   const files=await list(root,b.keys);
   const total=files.reduce((n,f)=>n+f.size,0);
   requireThat(files.every(f=>portable(f.rel)&&permit(f.rel)),'含有跨平台不支持的文件名，请缩小范围');
   requireThat(total===b.bytes&&files.length===b.count,'文件已变化，请重新扫描');
   await space(folder,total*1.01+files.length*8192);
   const id=crypto.randomUUID(),tmp=path.join(folder,'.tmp-'+id);
   try{
    await writePayload(tmp,files,root,s.key,s.id,checked,n=>report(n,total));
    const result=await work(tmp,conf,s.key,false,null);
    requireThat(JSON.stringify(files)===JSON.stringify(await list(root,b.keys)),'源数据发生变化，快照未发布');
    await task.seal();
    await fs.rename(tmp,path.join(folder,id+'.bin'));
    return {items:await archives(folder),count:result.files.length,bytes:result.bytes};
   }finally{await fs.rm(tmp,{force:true});}
  }
  requireThat(idOK(b.archive));const file=path.join(folder,b.archive+'.bin'),st=await stat(file);
  if(op==='untrash'){
   const trash=await directory(folder,'trash'),from=path.join(trash,b.archive+'.bin');
   const src=await stat(from);
   requireThat(!st&&src?.isFile()&&src.nlink===1,'无法还原该项');
   await fs.rename(from,file);return {items:await archives(folder)};
  }
  requireThat(st?.isFile()&&st.nlink===1,'未找到备份');
  if(op==='archiveChats'||op==='archiveHistory'){
   const extract=async push=>{
    const h=await fs.open(file,'r');
    try{
     const summary=await parsePayload(h,s.key,s.id,null,permit,report,
      (f,bytes)=>push&&f.rel===b.rel?push(bytes):undefined);
     const chats=summary.files.filter(f=>/^(?:chats|group chats)\/.+\.jsonl$/.test(f.rel));
     await task.seal();
     if(!push)return {chats:chats.map(({rel,size})=>({rel,size}))};
     const item=chats.find(c=>c.rel===b.rel);
     requireThat(item?.size>0,'请选择归档中的单聊或群聊');return item;
    }finally{await h.close();}
   };
   if(op==='archiveChats')return extract();
   requireThat(portable(b.rel)&&/^(?:chats|group chats)\/.+\.jsonl$/.test(b.rel));
   return time.invoke(root,loc,folder,s,{op:'internalArchive',rel:b.rel,extract});
  }
  const keep=path.join(folder,b.archive+'.keep');
  if(op==='pin'){
   if(b.pin)await fs.writeFile(keep,'',{mode:0o600,flag:'wx'});else await fs.rm(keep,{force:true});
   return {items:await archives(folder)};
  }
  if(op==='trash'){
   requireThat(!(await stat(keep))&&b.confirm===b.archive,'请先解除永久保留并确认');
   const trash=await directory(folder,'trash',true);await fs.rename(file,path.join(trash,b.archive+'.bin'));
   return {items:await archives(folder)};
  }
  if(op==='decrypt')return extract(file,conf,s.key,false);
  if(op==='check'){
   const r=await work(file,conf,s.key,false,null);return {count:r.files.length,bytes:r.bytes};
  }
  // Serve only authenticated .nest ciphertext. Never cache or return the
  // wrapped header separately. It is included in the first chunk only.
  if(op==='exportInfo'||op==='exportPiece'){
   const prefix=packHeader(conf,s.key),step=1048576,count=Math.ceil(st.size/step);
   requireThat(count>0&&count<=8192,'浏览器导出上限为 8 GiB，请直接导出到磁盘');
   const version=x=>crypto.createHmac('sha256',s.key).update(text([b.archive,x.size,x.ino,x.mtimeMs,x.ctimeMs])).update(prefix).digest('hex');
   const tag=version(st);
   if(op==='exportInfo')await work(file,conf,s.key,false,null);
   else requireThat(b.tag===tag&&Number.isSafeInteger(b.index)&&b.index>=0&&b.index<count,'备份已变动，请重新下载');
   const fd=await fs.open(file,'r');
   async function piece(index){
    const start=index*step,buf=Buffer.alloc(Math.min(step,st.size-start));
    for(let n=0;n<buf.length;){
     const {bytesRead}=await fd.read(buf,n,buf.length-n,start+n);
     check(bytesRead>0);n+=bytesRead;
    }
    return index?buf:join([prefix,buf]);
   }
   try{
    check(version(await fd.stat())===tag);
    if(op==='exportPiece')return {data:(await piece(b.index)).toString('base64')};
    const sums=[];
    for(let i=0;i<count;i++){
     await report(i*step,st.size);
     sums.push(hash().update(await piece(i)).digest('hex'));
    }
    check(version(await fd.stat())===tag);
    return {tag,sums,total:st.size+prefix.length};
   }finally{await fd.close();}
  }
  if(op==='disk'||op==='export'){
   await work(file,conf,s.key,false,null);
   const same=x=>x.ino===st.ino&&x.size===st.size&&x.mtimeMs===st.mtimeMs&&x.ctimeMs===st.ctimeMs;
   check(same(await stat(file)));
   task.label='导出';
   async function* parts(){
    let n=0;
    await report(0,st.size);
    for await(const part of createReadStream(file)){
     await task.checkpoint();
     yield part;n+=part.length;
     await report(n,st.size);
    }
    await task.seal();
    check(n===st.size&&same(await stat(file)));
   }
   if(op==='disk'){
    const dest=await directory(folder,'exports',true);
    await space(dest,st.size);
    const name=crypto.randomUUID()+'.nest',tmp=path.join(dest,'.tmp-'+name);
    try{
     const fd=await fs.open(tmp,'wx',0o600);
     try{
      await writeAll(fd,packHeader(conf,s.key));
      for await(const part of parts())await writeAll(fd,part);
      await fd.sync();
     }finally{await fd.close();}
     await fs.rename(tmp,path.join(dest,name));return {name};
    }finally{await fs.rm(tmp,{force:true});}
   }
   const prefix=packHeader(conf,s.key);
   res.type('application/octet-stream');res.set('Content-Length',String(st.size+prefix.length));
   res.set('Content-Disposition','attachment; filename="'+b.archive+'.nest"');
   res.write(prefix);
   await pipeline(parts(),res);return null;
  }
  throw new Notice('未知仓库操作');
 }
 return {keep(scope,b){
  const u=uploads.get(scope),s=sessions.get(scope);
  if(u&&b.keepUpload===u.id)armUpload(scope,u);
  if(s&&this.valid(scope,b)&&s.timer&&!s.working)touch(scope,s);
 },async finish(root,loc,s,head){
  const folder=await directory(await directory(loc.vault,'encrypted'),s.id);
  await time.invoke(root,loc,folder,s,{op:'timeArm'});
  try{await time.invoke(root,loc,folder,s,{op:'cloudRelay',cmd:'release',head});}
  finally{time.drop(loc.scope,false);}
 },valid:(scope,b)=>!!sessions.get(scope)&&sessions.get(scope).handle===b.handle&&sessions.get(scope).id===b.box,uploading:scope=>uploads.has(scope),stop:scope=>drop(scope),progress:loc=>progresses.get(loc.scope)||{},async run(root,loc,b,res){
  const current=sessions.get(loc.scope);
  const active=current&&b.handle===current.handle&&!(b.op==='cloudRelay'&&b.cmd==='status')?current:null;
  if(active){clearTimeout(active.timer);active.working=(active.working||0)+1;}
  try{
   const names={save:'加密备份',disk:'导出至磁盘',export:'下载备份',exportInfo:'核对下载分块',
    import:'解包导入',startUpload:'核对导入分块',decrypt:'解密备份',check:'校验备份',
    archiveChats:'读取归档',archiveHistory:'提取归档'};
   if(typeof b.op==='string'&&Object.hasOwn(names,b.op))return await localJob(loc.scope,names[b.op],requireThat,
    !['import','startUpload'].includes(b.op),task=>route(root,loc,b,res,task));
   return await route(root,loc,b,res);
  }
  catch(e){if(e instanceof Notice)throw e;if(/^cloud|^drive/.test(b.op)&&b.op!=='driveJoin')throw new Notice(e.message==='auth'?'请先连接 Google Drive 或重新授权':'云端请求失败，请检查授权、网络和数据完整性');throw new Notice(['driveJoin','import','unlock','password','decrypt','check'].includes(b.op)?fail:'操作失败，请检查文件和磁盘空间');}
  finally{
   if(active&&!--active.working&&active===sessions.get(loc.scope))touch(loc.scope,active);
   progresses.delete(loc.scope);
  }
 }};
}
