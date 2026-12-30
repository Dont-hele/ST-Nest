// Local-only file history. Only paths from authenticated indexes may be restored.
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
const zip=promisify(gzip), unzip=promisify(gunzip);
const uid=crypto.randomUUID, MiB=1048576, max=96*MiB, block=256*1024;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=x=>Buffer.from(JSON.stringify(x));
const defaults=['chats','group chats'];
const fields={
 '@personas':['power_user.personas','power_user.persona_descriptions','power_user.default_persona'],
 '@regex':['extension_settings.regex','extension_settings.regex_presets'],
 '@extensions':['extension_settings']
};
const special='.st-bainiaodata/storage-v1/records';
const mark=s=>[s.ino,s.size,s.mtimeMs,s.ctimeMs].join('/');
const stamp=()=>Date.now();
const live=new Map();
export function stopTime(scope){
 const job=live.get(scope);if(job){clearTimeout(job.wake);clearInterval(job.clock);for(const w of job.watch)w.close();job.key.fill(0);live.delete(scope);}
}
export function stopAll(){for(const scope of live.keys())stopTime(scope);}
export function timeAPI({encode,decode,checked,directory,stat,allowed,atomic,readJson,blockedFile,portable,requireThat:ok,space,exclusive,base}){
 const valid=k=>typeof k==='string'&&(allowed(k)||Object.hasOwn(fields,k));
 const kind=r=>r.startsWith(special+'/')?special:r.split('/')[0];
 function permit(rel){
  const k=kind(rel);
  return Object.hasOwn(fields,rel)||allowed(k)&&portable(rel)&&!blockedFile(path.basename(rel))
    &&(!defaults.includes(k)||rel.endsWith('.jsonl'))&&!rel.split('/').slice(1).some(x=>x.startsWith('.'));
 }
 const init=()=>({v:1,opts:{history:false,auto:false,keys:defaults,backup:defaults,days:30,cap:0,minutes:15,cloudDays:0,background:false},items:[],rounds:[],seen:{},last:0});
 function settings(o){
  const {history,auto,keys,backup,days,cap,minutes,cloudDays,background}=o||{};
  for(const a of [keys,backup])ok(Array.isArray(a)&&a.length<=48&&a.every(valid));
  ok((!history||keys.length)&&(!auto||backup.length),'请至少选择一项');
  for(const n of [days,cloudDays,cap])ok(Number.isSafeInteger(n)&&n>=0&&n<=1000000,'请输入有效的保留天数和容量');
  ok([1,5,15,30,60].includes(minutes));
  return {history:history===true,auto:auto===true,keys:[...new Set(keys)],backup:[...new Set(backup)],days,cap,minutes,cloudDays,background:background===true};
 }
 async function destination(folder,custom,create){
  if(!custom)return directory(folder,'time4',create);
  const home=await fs.realpath(os.homedir());
  const parent=path.isAbsolute(custom)?path.resolve(custom):path.resolve(home,custom);
  const abs=await fs.realpath(parent);
  const inDir=(a,b)=>b===a||b.startsWith(a+path.sep);
  ok(abs===parent&&abs!==path.parse(abs).root&&!inDir(path.resolve(base),abs)&&!inDir(path.join(home,'.migratory-nest'),abs)
   &&(inDir(home,abs)||process.env.NEST_HISTORY_HOME&&path.resolve(process.env.NEST_HISTORY_HOME)===abs),'请选择主目录内已存在的独立目录，或服务器指定的 NEST_HISTORY_HOME');
  return directory(abs,'nest-history-'+path.basename(folder),create);
 }
 async function context(root,folder,s){
  const master=Buffer.from(crypto.hkdfSync('sha256',s.key,Buffer.from(s.id),'nest/time4',32));
  const seal=(v,id)=>encode(master,v,'time4/'+s.id+'/'+id);
  const reveal=(v,id)=>decode(master,v,'time4/'+s.id+'/'+id);
  const pointer=path.join(folder,'time-location.json');
  const read=async(file,n)=>{
   const st=await stat(file);ok(st?.isFile()&&st.nlink===1&&st.size<=n,'历史文件丢失或异常，已停止');return fs.readFile(file);
  };
  const loc=await readJson(pointer);
  let custom=loc?reveal(Buffer.from(loc.path,'base64'),'location').toString():'';
  let dir=await destination(folder,custom,false);
  ok(!dir.startsWith(root+path.sep)&&dir!==root);
  const index=path.join(dir,'catalog');
  const exists=await stat(index);
  ok(exists||!loc&&!(await stat(dir)),'历史索引缺失，已暂停');
  const db=exists?JSON.parse(reveal(await read(index,64*MiB),'catalog')):init();
  ok(db.v===1);
  async function save(){
   const data=seal(json(db),'catalog');ok(data.length<=64*MiB,'历史索引已达上限');
   await space(dir,data.length);
   const temp=path.join(dir,'.'+uid());
   const h=await fs.open(temp,'wx',0o600);
   try{await h.writeFile(data);await h.sync();}finally{await h.close();}
   await fs.rename(temp,index);
  }
  async function prepare(){
   if(!exists&&!(await stat(dir))){
    await destination(folder,custom,true);
    try{await save();}catch(error){await fs.rmdir(dir).catch(()=>{});throw error;}
   }
  }
  const object=id=>{ok(/^[0-9a-f]{64}$/.test(id));return path.join(dir,id+'.obj');};
  const unpack=async(id,raw)=>unzip(reveal(raw,id),{maxOutputLength:block});
  async function material(item){
   const buffers=[];
   for(const id of item.parts)buffers.push(await unpack(id,await read(object(id),block+4096)));
   const bytes=Buffer.concat(buffers);ok(sha(bytes)===item.hash,'内容校验失败');return bytes;
  }
  async function add(rel,bytes,reason){
   ok(permit(rel)&&bytes.length<=max);
   const hash=sha(bytes);
   const previous=db.items.findLast(i=>!i.favorite&&i.rel===rel);
   if(previous?.hash===hash&&reason!=='恢复前'&&reason!=='珍藏'){
    for(const id of previous.parts)await unpack(id,await read(object(id),block+4096));
    return previous;
   }
   await space(dir,bytes.length+MiB);
   const parts=[];
   for(let at=0;at<bytes.length;at+=block){
    const b=bytes.subarray(at,at+block);
    const id=crypto.createHmac('sha256',master).update(b).digest('hex');
    const file=object(id);
    if(!await stat(file)){
     const temp=path.join(dir,'.'+uid());
     await fs.writeFile(temp,seal(await zip(b,{level:3}),id),{flag:'wx',mode:0o600});
     await fs.rename(temp,file);
    }
    ok((await unpack(id,await read(file,block+4096))).equals(b),'备份块校验失败');
    parts.push(id);
   }
   const item={rel,at:stamp(),id:uid(),hash,parts,size:bytes.length,reason};
   db.items.push(item);return item;
  }
  async function current(rel){
   ok(permit(rel));
   const virtual=Object.hasOwn(fields,rel);
   let file;
   try{file=await checked(root,virtual?'settings.json':rel);}
   catch(e){if(e.code==='ENOENT')return null;throw e;}
   const st=await fs.lstat(file);ok(st.size<=max,'单文件超过 96 MiB');
   const raw=await fs.readFile(file);
   ok(mark(st)===mark(await fs.lstat(file)),'读取期间文件已变动，请重试');
   if(!virtual)return raw;
   const source=JSON.parse(raw),out={};
   for(const field of fields[rel]){
    let value=field.split('.').reduce((x,k)=>x?.[k],source);
    if(rel==='@extensions'&&value){delete value.regex;delete value.regex_presets;}
    if(value!==undefined)out[field]=value;
   }
   return json(out);
  }
  async function walk(k,visit,prefix=k,depth=0){
   ok(depth<=70);const here=path.join(root,prefix);
   if(!depth){
    let p=root;
    for(const part of k.split('/')){p=await directory(p,part);if(!await stat(p))return;}
   }
   for(const ent of await fs.readdir(here,{withFileTypes:true})){
    if(ent.name.startsWith('.')||ent.isSymbolicLink())continue;
    const rel=prefix+'/'+ent.name;
    if(ent.isDirectory()){await directory(here,ent.name);await walk(k,visit,rel,depth+1);}
    else if(ent.isFile()&&permit(rel))await visit(rel);
   }
  }
  // Publish catalog before collecting unreferenced blocks, so interruption leaves only orphans.
  async function prune(){
   const {days,cap}=db.opts,cut=days?stamp()-days*86400000:0;
   const counts=new Map(),sizes=new Map();let size=0;
   for(const item of db.items)for(const id of item.parts){
    if(!counts.has(id)){
     const st=await stat(object(id));ok(st?.isFile()&&st.nlink===1,'缺少备份块，已暂停清理');
     sizes.set(id,st.size);size+=st.size;
    }
    counts.set(id,(counts.get(id)||0)+1);
   }
   const latest=new Map(db.items.filter(i=>!i.favorite).map(i=>[i.rel,i.id]));
   for(const [rel,rec] of Object.entries(db.seen))latest.set(rel,rec.id);
   const keep=new Set(db.rounds.at(-1)?.files||[]),remove=new Set();
   for(const item of db.items){
    if(item.pin||item.favorite||item.pending||latest.get(item.rel)===item.id&&(!db.seen[item.rel]?.deleted||db.seen[item.rel]?.deleted>=cut)||keep.has(item.id))continue;
    if(item.at>=cut&&(!cap||size<=cap*MiB))continue;
    remove.add(item.id);
    for(const id of item.parts){counts.set(id,counts.get(id)-1);if(!counts.get(id))size-=sizes.get(id);}
   }
   db.items=db.items.filter(i=>!remove.has(i.id));
   db.rounds=db.rounds.filter((r,i,a)=>i===a.length-1||(r.at>=cut&&!r.files.some(id=>remove.has(id))));
   db.bytes=size;db.over=!!cap&&size>cap*MiB;
   await save();
   for(const [id,count] of counts)if(!count)await fs.unlink(object(id));
  }
  async function capture({manual=false,periodic=false,only}={}){
   await prepare();
   const o=db.opts,checkpoint=o.auto&&(manual||stamp()-db.last>=o.minutes*60000);
   const keys=new Set([...(o.history||manual?o.keys:[]),...(checkpoint?o.backup:[])]);
   if(!keys.size)return;
   const observed=new Set(),round=[],before=db.items.length,known=new Set(db.items.map(i=>i.id));
   let skipped=0;
   const visit=async rel=>{
    if(only&&!checkpoint&&!only.has(rel)&&!(Object.hasOwn(fields,rel)&&only.has('settings.json')))return;
    observed.add(rel);
    const virtual=Object.hasOwn(fields,rel);
    const file=await checked(root,virtual?'settings.json':rel);
    const st=await fs.lstat(file),sig=mark(st),prev=db.seen[rel];
    if(st.size>max){skipped++;return;}
    let item;
    if(!manual&&prev?.sig===sig&&!prev.deleted&&known.has(prev.id))item=prev;
    else{
     const bytes=await current(rel);if(!bytes){skipped++;return;}
     if(defaults.includes(kind(rel))){
      try{parseChat(bytes);}catch{skipped++;return;}
     }
     item=await add(rel,bytes,manual?'手动':prev?.deleted?'重新出现':checkpoint?'自动备份':'洄游');
     db.seen[rel]={sig,id:item.id};
    }
    if(checkpoint&&o.backup.includes(kind(rel)))round.push(item.id);
   };
   for(const k of keys){
    if(Object.hasOwn(fields,k)){if(await stat(path.join(root,'settings.json')))await visit(k);}
    else if(only&&!checkpoint){
     for(const rel of only)if(kind(rel)===k&&permit(rel)){
      try{await visit(rel);}catch(e){if(e.code!=='ENOENT')throw e;}
     }
    }else await walk(k,visit);
   }
   if(!skipped)for(const [rel,rec] of Object.entries(db.seen)){
    if(keys.has(kind(rel))&&(!only||checkpoint||only.has(rel))&&!observed.has(rel)&&!rec.deleted)
     rec.deleted=stamp();
   }
   if(checkpoint&&!skipped&&round.length){
    round.sort();
    if(JSON.stringify(db.rounds.at(-1)?.files)!==JSON.stringify(round))db.rounds.push({at:stamp(),id:uid(),files:round});
    db.last=stamp();
   }
   db.skipped=skipped;db.checked=stamp();db.added=db.items.length-before;
   if(periodic||manual||checkpoint)await prune();else await save();
  }
  function parseChat(bytes){
   const rows=bytes.toString().trim().split(/\r?\n/).map(v=>JSON.parse(v));
   ok(rows.length&&rows.every(v=>v&&typeof v==='object'&&!Array.isArray(v)),'聊天文件格式异常');
   return rows;
  }
  const chatLines=rows=>rows.filter(v=>typeof v.mes==='string');
  const signature=b=>b===null?'missing':sha(b);
  const limit=x=>String(x??'').slice(0,32000);
  async function preview(item,b){
   const data=await material(item),now=await current(item.rel);
   const result={rel:item.rel,expected:signature(now),same:item.hash===signature(now),size:item.size,nowSize:now?.length};
   if(defaults.includes(kind(item.rel))){
    const rows=chatLines(parseChat(data));let cur=[];
    if(now)try{cur=chatLines(parseChat(now));}catch{result.invalid=true;}
    let i=Number.isSafeInteger(b.line)?b.line:Math.max(0,rows.length-1);
    if(b.query){
     const q=String(b.query).slice(0,200);
     i=rows.findLastIndex(v=>v.mes.includes(q)||v.swipes?.some?.(s=>String(s).includes(q)));
     if(i>=0&&!rows[i].mes.includes(q))b.swipe=rows[i].swipes.findIndex(s=>String(s).includes(q));
     ok(i>=0,'这一版没有匹配的消息');
    }
    const diff=[];
    for(let j=0;j<Math.max(rows.length,cur.length);j++)if(JSON.stringify(rows[j])!==JSON.stringify(cur[j]))diff.push(j+1);
    const m=rows[i];ok(m||!rows.length,'请选择有效楼层');
    const swipes=Array.isArray(m?.swipes)?m.swipes:[];
    const text=b.swipe==null?m?.mes:swipes[b.swipe];
    ok(b.swipe==null||typeof text==='string');
    Object.assign(result,{chat:true,swipe:b.swipe,line:i,count:rows.length,current:cur.length,changed:diff.length,diff:diff.slice(0,60),swipes:swipes.length,
     old:limit(text),live:limit(cur[i]?.mes),author:limit(m?.name),canEdit:!!m&&!!cur[i]&&m.name===cur[i].name&&m.is_user===cur[i].is_user,
     truncated:text?.length>32000||cur[i]?.mes?.length>32000});
   }else if(/\.json$|^@|\.(txt|css|md)$/i.test(item.rel)){
    result.old=limit(data);result.live=limit(now);result.truncated=data.length>32000||now?.length>32000;
   }
   return result;
  }
  async function recover(item,b){
   const rel=item.rel,chat=defaults.includes(kind(rel)),branch=b.mode==='branch';
   ok(b.confirm===item.id&&['file','message','swipe','branch'].includes(b.mode));
   ok(!Object.hasOwn(fields,rel),'设置片段只能恢复到独立副本');
   const now=await current(rel);
   ok(signature(now)===b.expected,'预览后文件已变动，请重新比较');
   let data=await material(item);
   if(chat){
    const old=parseChat(data);
    if(b.mode==='swipe'||b.mode==='message'){
     ok(now&&Number.isSafeInteger(b.line)&&b.line>=0);
     const rows=parseChat(now),target=chatLines(rows)[b.line],source=chatLines(old)[b.line];
     ok(target&&source&&target.name===source.name&&target.is_user===source.is_user,'当前楼层或发言人不匹配');
     const text=b.swipe==null?source.mes:source.swipes?.[b.swipe];
     ok(typeof text==='string');
     if(b.mode==='message'){
      target.mes=text;
      if(Array.isArray(target.swipes))target.swipes[target.swipe_id??0]=text;
     }else{
      ok(!target.is_user&&!target.is_system,'仅模型回复支持候选');
      if(!Array.isArray(target.swipes)||!target.swipes.length){target.swipes=[target.mes];target.swipe_id=0;}
      ok(!target.swipes.includes(text),'已存在相同的候选回复');
      if(!Array.isArray(target.swipe_info))target.swipe_info=[];
      while(target.swipe_info.length<target.swipes.length)target.swipe_info.push({send_date:target.send_date,extra:target.extra||{}});
      const meta=source.swipe_info?.[b.swipe??source.swipe_id??0];
      target.swipes.push(text);target.swipe_info.push(meta||{send_date:source.send_date,extra:source.extra||{}});
     }
     data=Buffer.from(rows.map(v=>JSON.stringify(v)).join('\n'));
    }
   }else ok(b.mode==='file');
   ok(!branch||kind(rel)==='chats','群聊请导出后由酒馆导入，避免破坏群组关联');
   const parent=path.dirname(rel);
   let dirNow=root;
   for(const part of parent.split('/')){dirNow=await directory(dirNow,part);ok((await stat(dirNow))?.isDirectory(),'原目录不存在，请导出独立副本');}
   const dest=path.join(dirNow,branch?'Nest-'+uid()+'.jsonl':path.basename(rel));
   if(!branch&&now){
    ok(!now.equals(data),'内容相同，无需覆盖');
    const undo=await add(rel,now,'恢复前');undo.pin=true;
    db.seen[rel]={sig:'',id:undo.id};await save();
   }
   await space(dirNow,data.length);
   const tmp=path.join(dirNow,'.nest-'+uid()+'.tmp');
   try{
    const fd=await fs.open(tmp,'wx',0o600);
    try{await fd.writeFile(data);await fd.sync();}finally{await fd.close();}
    ok(sha(await fs.readFile(tmp))===sha(data));
    // Final check and commit in one JS turn. External processes must still be idle.
    let check=root;
    for(const part of parent.split('/')){check=path.join(check,part);ok(sync.lstatSync(check).isDirectory());}
    if(!branch&&now){
     const st=sync.lstatSync(dest);
     ok(st.isFile()&&st.nlink===1&&st.size===now.length&&sha(sync.readFileSync(dest))===b.expected,'目标已变化，取消恢复');
     sync.renameSync(tmp,dest);
    }else{
     // Keep atomic no-clobber creation where available. On filesystems that
     // prohibit links, create a separate exclusive copy of the verified file.
     try{
      try{sync.linkSync(tmp,dest);}
      catch(err){
       if(!['EPERM','EACCES','ENOTSUP','EOPNOTSUPP','ENOSYS','EXDEV','EMLINK','EINVAL'].includes(err.code))throw err;
       sync.copyFileSync(tmp,dest,sync.constants.COPYFILE_EXCL);
       const st=sync.lstatSync(dest);
       ok(st.isFile()&&st.nlink===1&&st.size===data.length&&sha(sync.readFileSync(dest))===sha(data),'新文件校验失败，请检查聊天列表，保留历史记录');
      }
     }catch(err){
      if(err instanceof Error && !err.code)throw err;
      const hint={EEXIST:'目标已存在，未覆盖。请刷新后重新比较',ENOSPC:'存储空间不足',EDQUOT:'存储配额不足',EACCES:'系统拒绝写入聊天目录',EROFS:'聊天目录只读',EPERM:'系统不允许创建新文件'};
      ok(false,hint[err.code]||'创建新聊天文件失败 · '+String(err.code||'未知错误').slice(0,24));
     }
    }
   }finally{await fs.rm(tmp,{force:true});}
   return {ok:true,file:path.basename(dest)};
  }
  async function move(input){
   ok(typeof input==='string'&&input.length<=1024);
   const dest=await destination(folder,input,false);
   if(dest===dir)return;
   ok(!(await stat(dest))&&!dest.startsWith(root+path.sep)&&!dest.startsWith(dir+path.sep),'目标目录已存在或重叠，请选择空位置');
   await prepare();
   const names=['catalog',...new Set(db.items.flatMap(i=>i.parts.map(id=>id+'.obj')))];
   await destination(folder,input,true);
   try{
    for(const name of names){
     const src=await read(path.join(dir,name),64*MiB);
     reveal(src,name.split('.')[0]);
     await fs.writeFile(path.join(dest,name),src,{flag:'wx',mode:0o600});
     ok((await fs.readFile(path.join(dest,name))).equals(src));
    }
    await atomic(pointer,{path:seal(Buffer.from(input),'location').toString('base64')});
   }catch(e){await fs.rm(dest,{recursive:true,force:true});throw e;}
  }
  async function action(b,job){
   if(b.op==='internalArchive'){
    parseChat(b.bytes);await prepare();
    const item=await add(b.rel,b.bytes,'加密包提取');item.pin=true;
    await save();return {id:item.id};
   }
   if(b.op==='timeArm')return {};
   if(b.op==='timeMove'){await move(b.target);return {ok:true};}
   if(b.op==='timeSettings'){
    const next=settings(b.opts);
    if(next.auto&&(!db.opts.auto||JSON.stringify(next.backup)!==JSON.stringify(db.opts.backup)))db.last=0;
    db.opts=next;await prepare();await save();
   }else if(b.op==='timeCapture'){await capture({manual:true});}
   else if(b.op==='timeList'){
    const find=String(b.query||'').slice(0,200).toLowerCase();
    const round=b.round?db.rounds.find(r=>r.id===b.round):null;
    if(b.round)ok(round);
    const filter=round?new Set(round.files):null;
    const rows=db.items.filter(i=>(!filter||filter.has(i.id))&&(!b.star||i.pin||i.favorite)&&i.rel.toLowerCase().includes(find)).reverse();
    const offset=Math.max(0,Number(b.offset)||0);
    return {items:rows.slice(offset,offset+25).map(({rel,id,at,size,reason,pin,favorite})=>({rel,id,at,size,reason,pin,favorite,deleted:!!db.seen[rel]?.deleted})),total:rows.length,
     rounds:db.rounds.slice(-100).reverse().map(r=>({id:r.id,at:r.at,count:r.files.length}))};
   }else if(b.op!=='timeStatus'){
    const item=db.items.find(i=>i.id===b.entry);ok(item,'请刷新历史列表');
    if(b.op==='timePreview')return preview(item,b);
    if(b.op==='timeRestore'){
     ok(!item.favorite);
     const result=await recover(item,b);
     try{await capture({only:new Set([item.rel])});}catch{result.recheck=true;}
     return result;
    }
    if(b.op==='timeExport')return {name:path.basename(item.rel),data:await material(item)};
    if(b.op==='timePin'){ok(!item.favorite);item.pin=b.pin===true;}
    else if(b.op==='timeFavorite'){
     ok(defaults.includes(kind(item.rel)));
     const rows=chatLines(parseChat(await material(item))),msg=rows[b.line];ok(msg);
     const text=b.swipe==null?msg.mes:msg.swipes?.[b.swipe];ok(typeof text==='string');
     const entry=await add(item.rel,Buffer.from(JSON.stringify({...msg,mes:text,swipes:[text],swipe_id:0,swipe_info:[]})),'珍藏');
     entry.favorite=true;entry.pin=true;
    }else if(b.op==='timeUnstar'){
     ok(item.favorite&&b.confirm===item.id);
     db.items=db.items.filter(i=>i!==item);await save();
     const used=new Set(db.items.flatMap(i=>i.parts));
     for(const id of new Set(item.parts))if(!used.has(id))await fs.rm(object(id),{force:true});
     return {ok:true};
    }
    else ok(false);
    await save();return {ok:true};
   }
   return {running:job?.id===s.id,opts:db.opts,dir,custom,last:db.last,checked:db.checked,count:db.items.length,added:db.added,skipped:db.skipped,over:db.over,bytes:db.bytes,issue:job?.issue||job?.watchIssue};
  }
  return {db,action,capture,dispose:()=>master.fill(0)};
 }
 async function invoke(root,loc,folder,s,b){
  const scope=loc.scope;
  const ctx=await context(root,folder,s);
  try{
   const result=await ctx.action(b,live.get(scope));
   if(['timeArm','timeSettings','timeMove'].includes(b.op)){
    stopTime(scope);
    const opts=ctx.db.opts;
    if(opts.auto||opts.history){
     const job={id:s.id,key:Buffer.from(s.key),background:opts.background,watch:[],queue:new Set(),issue:''};
     live.set(scope,job);
     const tick=async(full=false)=>{
      if(live.get(scope)!==job)return;
      try{
       const done=await exclusive(async()=>{
        ok((await readJson(loc.pin))?.id===loc.device.id&&(await readJson(loc.local))?.id===loc.device.id);
        const c=await context(root,folder,job);
        const queue=job.queue;job.queue=new Set();
        try{await c.capture({periodic:full,only:full?null:queue});job.issue='';}finally{c.dispose();}
       });
       if(!done)schedule(true,2000);
      }catch{job.issue='上次自动保护失败，请检查设备身份、目录或空间并手动补录';}
     };
     function schedule(full,delay){
      if(live.get(scope)!==job)return;
      job.full=job.full||full;
      if(job.wake)return;
      job.wake=setTimeout(()=>{job.wake=null;const all=job.full;job.full=false;void tick(all);},delay);
      job.wake.unref();
     }
     const watch=(file,prefix)=>{
      try{
       const handle=sync.watch(file,{persistent:false,recursive:!!prefix},(_,name)=>{
        if(!name)return schedule(true,800);
        const rel=prefix?prefix+'/'+String(name).split(path.sep).join('/'):String(name);
        if(!prefix&&rel!=='settings.json')return;
        if(prefix&&!permit(rel))return;
        job.queue.add(rel);
        schedule(false,700);
       });
       handle.on('error',()=>{job.watchIssue='目录监听中断，将按周期检查';handle.close();});
       job.watch.push(handle);
      }catch{job.watchIssue='部分目录仅按周期检查';}
     };
     if(opts.history){
      for(const k of opts.keys.filter(k=>!k.startsWith('@'))){
       let dir=root;for(const part of k.split('/'))dir=await directory(dir,part);
       if(await stat(dir))watch(dir,k);
      }
      if(opts.keys.some(k=>k.startsWith('@')))watch(root,'');
     }
     job.clock=setInterval(()=>schedule(true,100),opts.minutes*60000);job.clock.unref();
     schedule(true,500);
    }
   }
   return result;
  }finally{ctx.dispose();}
 }
 return {invoke,drop(scope,idle){if(!idle||!live.get(scope)?.background)stopTime(scope);}};
}
