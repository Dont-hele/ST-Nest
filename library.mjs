// Encrypted Drive collections. Both file paths and display labels stay inside the catalog.
import {randomBytes,randomUUID,createHmac} from 'node:crypto';
import {allocate,once} from './relay.mjs';
import {digest,readWindow,parallelism,retryTransfer} from './drive.mjs';
import {promisify} from 'node:util';
import {gzip,gunzip} from 'node:zlib';
const zip=promisify(gzip),unzip=promisify(gunzip);
const bytes=x=>Buffer.from(JSON.stringify(x)),hash=x=>digest(bytes(x));
const kinds=['characters','chats','groups','group chats','worlds','User Avatars','OpenAI Settings','KoboldAI Settings','NovelAI Settings','TextGen Settings','QuickReplies','context','instruct','sysprompt','reasoning','backgrounds','assets','user','movingUI','themes','@personas','@regex','@model','@preset','@world'];
export const extras=['~root','~local'];
export function extraPath(rel){
 const [k,top,...rest]=rel.split('/');
 if(!extras.includes(k)||!top||[top,...rest].some(p=>!p||p.startsWith('.')||/^(node_modules|extensions|plugins|scripts|backups|cache|storage|data|vectors|baibaoku|thumbnails)$/i.test(p)))return false;
 if(!/\.(?:woff2?|otf|ttf|png|jpe?g|gif|webp|avif|mp[34]|webm|ogg|wav|flac)$/i.test(rel))return false;
 if(!rest.length)return true;
 if(k==='~local')return !kinds.some(x=>x.toLowerCase()===top.toLowerCase());
 return /^(fonts|assets|custom|resources)$/i.test(top)||top==='public'&&/^(fonts|custom|resources|user)$/.test(rest[0]);
}
export function locationOf(root,base,rel){
 if(rel.startsWith('~root/'))return [base,rel.slice(6)];
 return [root,rel.startsWith('~local/')?rel.slice(7):rel];
}
const all=[...kinds,...extras],kind=r=>r.split('/')[0];
const pick=(rule,rel)=>{
 const match=rule?.paths?.some(p=>rel===p||p.endsWith('/')&&rel.startsWith(p));
 return !!rule&&(rule.mode==='all'||rule.mode==='only'&&match||rule.mode==='except'&&!match);
};
const visible=({rel,size,folder,link,star,trash})=>({rel,size,folder,shared:!!link,star,trash});
const shortName=name=>typeof name==='string'&&name.trim()&&name.length<=80&&!/[\x00-\x1f/\\]/.test(name);
function card(raw){
 if(raw.subarray(1,4).toString()!=='PNG')return;
 let text;
 for(let i=8;i+12<=raw.length;){
  const n=raw.readUInt32BE(i),end=i+8+n;
  if(end+4>raw.length)break;
  if(raw.toString('ascii',i+4,i+8)==='tEXt'){
   const t=raw.toString('latin1',i+8,end);
   if(/^(chara|ccv3)\x00/.test(t))try{
    const obj=JSON.parse(Buffer.from(t.slice(t.indexOf('\0')+1),'base64'));
    text=JSON.stringify(obj.data||obj,null,2);
   }catch{}
  }
  i=end+4;
 }
 return text;
}
export async function shelf({d,loc,s,ctx,b,ok,encode,decode,derive,join}){
 const {db,travel}=ctx,device=loc.device;
 const session=s.shelves??=new Map();
 const {cmd,library:id}=b;
 ok(device.state==='bound','请先绑定本机');
 const prefix='Nest74-'+s.id+'-';
 const roots=(await d.list()).filter(x=>x.name.startsWith(prefix));
 const ruleSet=input=>{
  ok(Array.isArray(input)&&input.length&&input.length<=all.length,'请选择至少一项');
  const map=new Map();
  for(const v of input){
   ok(all.includes(v.key)&&!map.has(v.key)&&['all','except','only'].includes(v.mode)&&Array.isArray(v.paths)&&v.paths.every(p=>typeof p==='string'&&kind(p)===v.key)&&['auto','ask','off'].includes(v.accept),'同步规则无效');
   map.set(v.key,v);
  }
  return map;
 };
 async function latest(uid){
  const files=await d.list(uid),revs=files.filter(f=>/^rev-\d{10}-/.test(f.name)).sort((a,b)=>b.name.localeCompare(a.name));
  ok(revs.length&&new Set(revs.map(r=>r.name.slice(0,14))).size===revs.length,'资料库尚未完成或存在并发发布，请保留现场');
  return {head:revs[0],files};
 }
 const aad=(uid,name)=>'nest74/'+uid+'/'+name;
 async function open(uid,password){
  const root=roots.find(x=>x.id===uid);ok(root,'未找到资料库，请刷新');
  const {head,files}=await latest(uid),header=files.find(x=>x.name==='key');
  ok(header,'资料库缺少密钥封装');
  let key=session.get(uid);
  if(!key){
   const h=JSON.parse(await d.get(header.id,4096));
   try{
    const wrap=h.salt?await derive(password,h.salt):s.key;
    try{key=decode(wrap,Buffer.from(h.value,'base64'),aad(uid,'key'));}finally{if(h.salt)wrap.fill(0);}
   }catch{ok(false,'请先用正确密码解锁相关资料库');}
   session.set(uid,key);
  }
  const pointer=JSON.parse(decode(key,await d.get(head.id,2048),aad(uid,head.name)));
  const data=JSON.parse(decode(key,await d.get(pointer.catalog),aad(uid,head.name+'/catalog')));
  return {uid,key,data,head,files};
 }
 async function fence(l){
  ok((await latest(l.uid)).head.id===l.head.id,'云端已变化，请重新预览');
 }
 async function save(l){
  if(l.head)await fence(l);
  const num=l.head?Number(l.head.name.slice(4,14))+1:1;
  const name='rev-'+String(num).padStart(10,'0')+'-'+randomUUID();
  // Two devices publishing against one head compete for the same immutable child.
  const id=l.data.next||await allocate(d);
  l.data.next=await allocate(d);
  const raw=encode(l.key,bytes(l.data),aad(l.uid,name+'/catalog'));
  ok(raw.length<=96*1024**2,'资料库索引过大，请拆分资料库');
  const catalog=await d.put(l.uid,'catalog-'+randomUUID(),raw);
  const pointer=encode(l.key,bytes({catalog:catalog.id}),aad(l.uid,name));
  try{await once(d,l.uid,id,name,pointer);}
  catch(e){if(e.message==='drive409')ok(false,'另一台设备已先发布，请重新检查');throw e;}
  l.head={id,name};await fence(l);
 }
 const info=l=>({own:l.data.device?.id===device.id,id:l.uid,name:l.data.name,revision:l.head.id,at:l.data.at,device:l.data.device?.name,request:l.data.request,folders:l.data.folders,files:l.data.files.map(visible),rules:l.data.rules,local:db.shelfRules?.[l.uid],active:db.activeShelf===l.uid});
 if(cmd==='list'){
  const list=[];
  for(const root of roots){
   try{
    if(!session.has(root.id)&&root.name.startsWith(prefix+'p-'))throw Error();
    const l=await open(root.id);
    list.push({id:l.uid,name:l.data.name,count:l.data.files.length,at:l.data.at,device:l.data.device?.name,request:l.data.request});
   }catch{list.push({id:root.id,locked:true,at:root.modifiedTime});}
  }
  return {list};
 }
 if(cmd==='create'){
  ok(shortName(b.name),'请填写资料库名称');
  const salt=b.private?randomBytes(16).toString('base64url'):null;
  if(salt)ok(typeof b.password==='string'&&b.password.trim().length>=12&&b.password.length<=512,'独立密码需要 12 至 512 个字符');
  const wrap=salt?await derive(b.password,salt):s.key,key=randomBytes(32);
  const uid=await d.folder(prefix+(salt?'p-':'u-')+randomUUID());
  const value=encode(wrap,key,aad(uid,'key')).toString('base64');
  if(salt)wrap.fill(0);
  await d.put(uid,'key',bytes({salt,value}));await join(uid);
  const l={uid,key,data:{name:b.name.trim(),files:[],folders:[],rules:[],at:Date.now()}};
  await save(l);session.set(uid,key);return info(l);
 }
 const l=await open(id,b.password),a=l.data;
 if(cmd==='open')return info(l);
 if(cmd==='lock'){l.key.fill(0);session.delete(id);return {locked:true};}
 ok(l.head.id===b.revision,'资料库已更新，请重新打开');
 if(cmd==='scan'){
  const files=[];
  for(const k of all){
   try{files.push(...(await travel.inventory([k])).map(visible));}
   catch{files.push({rel:k,error:true});}
  }
  return {keys:all,files};
 }
 if(cmd==='prefs'){
  ruleSet(b.rules);(db.shelfRules??={})[id]=b.rules;
  if(b.active)db.activeShelf=id;else if(db.activeShelf===id)delete db.activeShelf;
  await ctx.commit();return info(l);
 }
 const loaded=new Map([[id,l]]);
 async function resolve(f){
  if(!f.link)return [l,f];
  const {source,rel}=f.link;
  if(!loaded.has(source))loaded.set(source,await open(source));
  const src=loaded.get(source),item=src.data.files.find(x=>x.rel===rel&&!x.trash&&!x.link);
  ok(item,'引用源已移除，请恢复源文件或移除引用');
  return [src,item];
 }
 const mac=(lib,raw)=>createHmac('sha256',lib.key).update(raw).digest('hex');
 const limit=1024*1024;
 let shared;
 const legacyKeys=new WeakMap();
 const checkLegacy=(part,data)=>{
  const lib=legacyKeys.get(part);
  ok(lib,'分块来源异常');
  decode(lib.key,data,aad(lib.uid,part.tag));
 };
 async function* read(lib,file,cache,window,legacy){
  let total=0;
  if(!window)for(const part of file.parts)if(!part.pack)legacyKeys.set(part,lib);
  const pool=window||readWindow(d,file.parts.filter(p=>!cache?.has(p.tag)&&!legacy?.has(p.tag)),ctx.task,checkLegacy);
  try{
  for(const part of file.parts){
   await ctx.task?.checkpoint?.();
   let raw=cache?.get(part.tag);
   if(!raw&&legacy?.has(part.tag)){
    // The 7.6 staging store had no download journal. Every candidate is
    // independently authenticated, and a missing/stale match falls back to Drive.
    try{
     const candidate=await ctx.readLegacy(legacy.get(part.tag));
     if(mac(lib,candidate)===part.tag){
      raw=candidate;
      if(ctx.task)ctx.task.legacyReused=(ctx.task.legacyReused||0)+raw.length;
     }
    }catch{}
   }
   if(!raw){
    let data;
    if(part.pack){
     const pack=await pool.get(part);
     const {offset,length}=part;
     ok(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>0&&length<=270336&&offset+length<=pack.length,'合包索引异常');
     data=pack.subarray(offset,offset+length);
    }else data=await pool.get(part);
    raw=await unzip(decode(lib.key,data,aad(lib.uid,part.tag)),{maxOutputLength:262144});
   }
   ok(mac(lib,raw)===part.tag,'云端分块校验失败');
   await ctx.task?.checkpoint?.();
   total+=raw.length;yield raw;
  }
  ok(total===file.size,'文件长度不匹配');
  }finally{if(!window)await pool.close();}
 }
 // Immutable packs contain individually authenticated blocks. The keyed name
 // binds the ordered block list, boundaries and Drive checksum for crash recovery.
 async function transfer(lib,files,stream,task){
  const byName=new Map(lib.files.map(x=>[x.name,x])),byId=new Map(lib.files.map(x=>[x.id,x]));
  const resume=new Map(),seen=new Map(),active=new Set(),results=[];
  for(const x of lib.files){
   const m=/^pack75-([a-f0-9]{64})-([a-f0-9]{64})$/.exec(x.name);
   if(m&&x.sha256Checksum&&mac(lib,bytes([m[1],x.sha256Checksum]))===m[2])resume.set(m[1],x);
  }
  for(const f of lib.data.files)for(const p of f.parts||[]){
   const row=byId.get(p.id);
   if(p.pack&&row?.sha256Checksum===p.pack)seen.set(p.tag,{ref:p,complete:true});
  }
  const lanes=b.speed==='eco'?1:b.speed==='balanced'?4:parallelism;
  let batch=[],size=0,error;
  if(task)Object.assign(task,{transfer:true,label:null,noCancel:false,direction:'send',stage:2,done:0,total:files.reduce((n,x)=>n+x.size,0),sent:0,reused:0,uploadAt:Date.now(),pausedMs:0,lanes});
  async function checkpoint(){
   await task?.checkpoint?.();
   if(error)throw error;
  }
  async function send(rows){
   const key=mac(lib,bytes(rows.map(v=>[v.ref.tag,v.ref.length])));
   let row=resume.get(key);
   if(!row){
    const data=Buffer.concat(rows.map(v=>v.data)),sha=digest(data);
    const name='pack75-'+key+'-'+mac(lib,bytes([key,sha]));
    row=await retryTransfer(task,async attempt=>{
     if(attempt){
      // The last PUT may have completed before its response was lost.
      const found=(await d.list(lib.uid)).find(x=>x.name===name&&x.sha256Checksum===sha);
      if(found)return found;
     }
     await checkpoint();
     return d.put(lib.uid,name,data,undefined,task);
    });
    ok(row.sha256Checksum===sha,'上传合包校验失败');
    if(task)task.sent+=data.length;
   }else if(task)task.reused+=rows.reduce((n,v)=>n+v.credit,0);
   for(const v of rows){
    Object.assign(v.ref,{id:row.id,pack:row.sha256Checksum});
    v.complete=true;delete v.data;
    if(task)task.done+=v.credit;
   }
  }
  async function flush(){
   if(!batch.length)return;
   if(active.size>=lanes)await Promise.race(active);
   await checkpoint();
   const rows=batch;batch=[];size=0;
   const work=send(rows).catch(e=>{error??=e;}).finally(()=>active.delete(work));
   active.add(work);
  }
  try{
   for(const f of files){
    const parts=[];results.push(parts);
    for await(const raw of stream(f)){
     await checkpoint();
     const tag=mac(lib,raw),old=byName.get('block-'+tag);
     let v=seen.get(tag);
     if(!v&&old)v={complete:true,ref:{id:old.id,tag}};
     if(v){
      if(!v.complete)v.credit+=raw.length;
      else if(task){task.done+=raw.length;task.reused+=raw.length;}
     }else{
      const data=encode(lib.key,await zip(raw,{level:3}),aad(lib.uid,tag));
      if(size+data.length>limit||batch.length>=128)await flush();
      v={data,credit:raw.length,ref:{tag,offset:size,length:data.length}};
      seen.set(tag,v);batch.push(v);size+=data.length;
     }
     parts.push(v.ref);
    }
   }
   await flush();
  }finally{await Promise.all(active);}
  await checkpoint();
  if(task){ok(task.done===task.total,'上传统计异常');await task.seal(3);}
  return results;
 }
 const item=a.files.find(f=>f.rel===b.rel);
 if(cmd==='preview'){
  ok(item,'文件已移除');const [lib,f]=await resolve(item);
  const image=/\.(png|jpe?g|webp|gif)$/i.exec(f.rel);
  ok(image||/\.(jsonl?|txt|md)$/i.test(f.rel)||f.rel.startsWith('@'),'暂不支持预览这种格式');
  ok(!image||f.size<=16*1024**2,'图片超过 16 MiB');
  const task=ctx.task;
  if(task)Object.assign(task,{transfer:true,direction:'receive',stage:2,received:0,reused:0,done:0,total:image?f.size:Math.min(f.size,1048576),pausedMs:0,downloadAt:Date.now()});
  const chunks=[];let n=0;
  for await(const raw of read(lib,f)){chunks.push(raw);n+=raw.length;if(task)task.done=Math.min(n,task.total);if(!image&&n>=1048576)break;}
  await task?.seal(3);
  const raw=Buffer.concat(chunks);let text;
  if(image)text=card(raw)||'图片预览';
  else{
   text=raw.toString();
   if(f.rel.endsWith('.jsonl'))text=text.split('\n').map(line=>{try{const x=JSON.parse(line);return x.mes?x.name+' · '+x.mes:'';}catch{return '';}}).join('\n');
   else try{const obj=JSON.parse(text);text=JSON.stringify(obj.entries||obj.prompts||obj,null,2);}catch{}
  }
  return {text:text.slice(0,1048576),partial:n<f.size||text.length>1048576,image:image?'data:image/'+image[1].toLowerCase().replace('jpg','jpeg')+';base64,'+raw.toString('base64'):null};
 }
 if(cmd==='publish'){
  ok(b.confirm&&!db.undo?.pending,'请先确认发布并处理未完成的回退');
  const rules=ruleSet(b.rules),keys=[...rules.keys()],include=r=>pick(rules.get(kind(r)),r);
  await ctx.commit();
  if(ctx.task)Object.assign(ctx.task,{transfer:true,label:'读取',stage:2,noCancel:true});
  const files=await travel.inventory(keys,true,include);
  await ctx.task?.checkpoint();
  ok(files.length,'所选范围为空，已暂停发布');
  const old=new Map(a.files.map(f=>[f.rel,f])),next=[];
  const prior=db.bases?.['shelf-'+id]||{};
  const touched=a.files.filter(f=>include(f.rel)&&!f.trash);
  const local=new Map(files.map(f=>[f.rel,f.hash]));
  const removed=touched.filter(f=>!local.has(f.rel));
  ok(!removed.length||hash(removed.map(f=>f.rel).sort())===hash([...(b.removed||[])].sort()),'移除范围已变化，请重新扫描');
  ok(!touched.some(f=>f.link),'请排除共享引用，更新请在来源库发布');
  ok(!touched.some(f=>f.hash!==prior[f.rel]&&f.hash!==local.get(f.rel))||b.replace===true,'云端有本机未接收的修改，请先增量接收或明确覆盖');
  ok(!removed.length||b.remove===true,'云端有独有文件，请核对后确认移入回收站');
  const groups=await transfer(l,files,ctx.blocks,ctx.task);
  for(const [i,f] of files.entries()){
   const prev=old.get(f.rel);
   next.push({rel:f.rel,size:f.size,hash:f.hash,folder:prev?.folder,star:prev?.star,parts:groups[i]});
  }
  ok(travel.fingerprint(files)===travel.fingerprint(await travel.inventory(keys,false,include)),'上传期间本机文件有变化，请重新发布');
  a.files=[...next,...a.files.filter(f=>!local.has(f.rel)).map(f=>include(f.rel)?{...f,trash:true}:f)];
  a.device={name:device.name,id:device.id};a.at=Date.now();a.rules=b.rules;delete a.request;
  await save(l);
  const baseline={...prior};
  for(const f of removed)delete baseline[f.rel];
  for(const f of files)baseline[f.rel]=f.hash;
  (db.bases??={})['shelf-'+id]=baseline;
  await ctx.commit();return info(l);
 }
 if(['plan','apply'].includes(cmd)){
  ok(!db.undo?.pending,'请先回退未完成的迁移');
  ok(a.rules.length,'请先在来源设备发布数据');
  const incoming=ruleSet(a.rules),rules=ruleSet(b.rules);
  const keys=[...rules.keys()].filter(k=>incoming.has(k)&&rules.get(k).accept!=='off').sort();
  ok(keys.length,'所选范围不在这次发布中');
  const include=r=>keys.includes(kind(r))&&pick(incoming.get(kind(r)),r)&&pick(rules.get(kind(r)),r);
  const files=[],sources=new Map();
  for(const f of a.files){
   if(f.trash||!include(f.rel))continue;
   const [lib,value]=await resolve(f);
   sources.set(value.rel,lib);
   for(const part of value.parts)if(!part.pack)legacyKeys.set(part,lib);
   ok(value.rel===f.rel&&ctx.permit(value.rel),'文件路径异常');
   files.push(value);
  }
  files.sort((x,y)=>x.rel<y.rel?-1:1);
  const env={host:{},addons:[]},signature=hash([keys,travel.fingerprint(files),env]);
  const point={keys,files,id:l.head.id,signature,env};
  const basis='shelf-'+id,old=db.bases?.[basis]||{};
  const review=c=>rules.get(kind(c.rel)).accept!=='auto'||c.type==='移入回退点'&&!rules.get(kind(c.rel)).autoDelete||c.rel==='@regex';
  const revision=hash([id,b.rules,[...loaded.values()].map(lib=>lib.head.id)]);
  const options={point:point.id,keys,mode:b.mirror?'mirror':'increment',token6:b.planToken,resolutions:b.resolutions,automatic:b.automatic===true,op:cmd==='plan'?'cloudPlan':'cloudApply'};
  if(cmd==='apply'){
   ok(options.automatic?db.activeShelf===id&&hash(db.shelfRules[id])===hash(b.rules):b.confirm===true,'请确认接收');
   ok(!b.mirror||!options.automatic&&b.confirm&&(!a.device||a.device.id!==device.id),'初始化必须在另一台设备上手动确认');
  }
  let legacy;
  download.prepare=async(items,dst)=>{
   legacy=await ctx.recoverLegacy?.(items,(rel,raw)=>mac(sources.get(rel),raw),rel=>sources.get(rel).uid);
   // Drain the shared window before reading a changed local file. Those
   // files need a private window after matching their local plaintext.
   let group=[];
   for(const f of items){
    if(dst.has(f.rel)&&f.parts.length>1&&dst.get(f.rel).size<=32*1024**2){group=[];continue;}
    group.push(f);groups.set(f.rel,group);
   }
  };
  const groups=new Map();
  download.close=async()=>{await shared?.close();shared=null;};
  async function* download(f){
   const group=groups.get(f.rel);
   if(!group)await download.close();
   else if(!shared)shared=readWindow(d,(function*(){
    for(const item of group)for(const part of item.parts)
     if(!legacy?.get(item.rel)?.has(part.tag))yield part;
   })(),ctx.task,checkLegacy);
   const lib=sources.get(f.rel);
   const cache=new Map();
   const local=group?null:await ctx.fromDisk(f.rel,"校验缓存");
   // Keep memory bounded even when a single chat spans many blocks.
   if(local&&local.size<=32*1024**2)for await(const raw of ctx.blocks(local))cache.set(mac(lib,raw),raw);
   yield* read(lib,f,cache,shared,legacy?.get(f.rel));
  }
  const keep=Object.fromEntries(Object.entries(old).filter(([rel])=>!include(rel)));
  const result=await travel.remote(options,{device:a.device,beacons:[point]},download,null,{
   basis,include,review,revision,keep,fence:async()=>{for(const lib of loaded.values())await fence(lib);}
  });
  return {...result,source:a.device?.name,target:device.name,at:a.at};
 }
 if(cmd==='request'){a.request={device:device.name,at:Date.now()};}
 else if(cmd==='rename'){ok(shortName(b.name),'名称无效');a.name=b.name.trim();}
 else if(cmd==='folder'){
  const parts=b.folder?.split('/');
  ok(parts?.length<=12&&parts.every(shortName),'文件夹名称无效，支持用 / 分层');
  for(let i=1;i<=parts.length;i++){
   const p=parts.slice(0,i).join('/');if(!a.folders.includes(p))a.folders.push(p);
  }
 }else if(cmd==='organize'){
  ok(item&&(!b.folder||a.folders.includes(b.folder)),'文件或文件夹不存在');
  if(typeof b.star==='boolean')item.star=b.star;
  if(typeof b.trash==='boolean')item.trash=b.trash;
  if(typeof b.folder==='string')item.folder=b.folder;
 }else if(['copy','move','share','detach'].includes(cmd)){
  ok(item&&!item.trash,'请先还原文件');
  const [lib,f]=await resolve(item);
  if(cmd==='detach')ok(item.link,'这不是共享引用');
  else ok(id!==b.target&&(!item.link||cmd==='copy'),'请选择其他资料库，引用请先转为副本');
  const target=cmd==='detach'?l:await open(b.target);
  ok(target===l||!target.data.files.some(x=>x.rel===f.rel),'目标库有同路径项目，请先核对');
  const copy={rel:f.rel,size:f.size,hash:f.hash};
  if(cmd==='share')copy.link={source:id,rel:f.rel};
  else [copy.parts]=await transfer(target,[f],()=>read(lib,f),ctx.task);
  await fence(lib);
  if(target===l){delete item.link;Object.assign(item,copy);}
  else{
   target.data.files.push(copy);
   let rule=target.data.rules.find(x=>x.key===kind(f.rel));
   if(!rule)target.data.rules.push({key:kind(f.rel),mode:'only',paths:[f.rel],accept:'ask'});
   else if(!pick(rule,f.rel)){
    ok(rule.mode==='only','目标库规则排除了该文件');rule.paths.push(f.rel);
   }
   await save(target);
   if(cmd!=='move')return info(l);
   item.trash=true;
  }
 }else ok(false,'未知的资料库操作');
 await save(l);return info(l);
}
