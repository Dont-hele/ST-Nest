import {pausable} from './drive.mjs';
import {scriptRows} from './relay.mjs';
import {migration,reserved} from './migration.mjs';
import {extraPath,locationOf} from './library.mjs';
import {stop as stopCloud,protectedItem,update as updateCloud} from './cloud.mjs';
// Local-only file history. Only paths from authenticated indexes may be restored.
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
const zip=promisify(gzip), unzip=promisify(gunzip);
const uid=crypto.randomUUID, MiB=1048576, block=256*1024;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=x=>Buffer.from(JSON.stringify(x));
const defaults=['chats','group chats'];
const fields={
 '@personas':['power_user.personas','power_user.persona_descriptions','power_user.default_persona'],
 '@regex':['extension_settings.regex','extension_settings.regex_presets'],
 '@model':['main_api','openai_settings.chat_completion_source','openai_settings.openai_model','openai_settings.temperature','openai_settings.top_p','openai_settings.pres_pen','openai_settings.freq_pen','openai_settings.openai_max_tokens','openai_settings.openai_max_context'],
 '@preset':['openai_settings.preset_settings_openai'],
 '@world':['world_info.globalSelect'],
 '@extensions':['extension_settings']
};
const special='.st-bainiaodata/storage-v1/records';
const mark=s=>[s.ino,s.size,s.mtimeMs,s.ctimeMs].join('/');
const stamp=()=>Date.now();
const live=new Map();
// Only counters and fixed labels leave this process. Never store paths, messages or credentials here.
const stats=new Map();
function trace(scope){
 if(!stats.has(scope))stats.set(scope,{log:[]});
 return stats.get(scope);
}
function log(scope,event){
 const t=trace(scope);
 t.log.unshift({at:stamp(),event});t.log.length=Math.min(t.log.length,24);
}
function start(scope,source,stage=1){
 const h=trace(scope);
 const task={id:uid(),source,stage,started:stamp(),files:0,count:0,total:0,done:0};
 h.active=task;
 return task;
}
// Local jobs run under the same exclusive lock as history and relay.
export async function localJob(scope,source,validate,unlocked,work){
 const task=pausable(start(scope,source,2),validate);
 Object.assign(task,{transfer:true,label:'处理',noCancel:true,deviceOnly:!unlocked});
 try{return await work(task);}
 finally{if(trace(scope).active===task)delete trace(scope).active;}
}
function finish(scope,task,db,failed=false){
 if(!task)return;
 const h=trace(scope);
 if(h.active!==task)return;
 delete h.active;
 const at=stamp(),capture=task.source!=='恢复'&&task.source!=='迁移';
 const result={...task,at,ms:at-task.started,added:capture&&!failed?db?.added||0:0,
  skipped:capture&&!failed?db?.skipped||0:0,failed,stage:failed?6:5};
 if(!failed&&result.skipped)result.stage=6;
 const meaningful=failed||result.skipped||result.added||!['复查','前端事件','文件监听'].includes(task.source);
 if(meaningful){
  h.last=result;
  log(scope,task.source+(failed?' · 任务中断':!capture?' · 已完成':' · 新增 '+result.added+' · 跳过 '+result.skipped));
 }
}
export function signal(scope){
 const t=trace(scope),j=live.get(scope);
 return {active:t.active,last:t.last,checked:t.checked,running:!!j,history:!!j?.history,log:t.log};
}
export function hint(scope){
 const job=live.get(scope);
 if(job?.history)job.hint();
 return {running:!!job,history:!!job?.history};
}
export function stopTime(scope){
 const job=live.get(scope);if(job){clearTimeout(job.wake);clearInterval(job.safety);clearTimeout(job.pulse);clearTimeout(job.follow);clearInterval(job.clock);for(const w of job.watch)w.close();job.key.fill(0);live.delete(scope);}
}
export function stopAll(){for(const state of stats.values())if(state.active?.transfer)state.active.cancelled=true;for(const scope of live.keys())stopTime(scope);stats.clear();}
export function timeAPI({cloud,env,encode,decode,checked,directory,stat,allowed,atomic,readJson,blockedFile,portable,requireThat:ok,space,exclusive,base}){
 const script=k=>typeof k==='string'&&(/^@script:[\w-]{1,128}$/.test(k)||/^@enabled:[\p{L}\p{N}_. -]{1,160}$/u.test(k));
 const valid=k=>script(k)||typeof k==='string'&&(allowed(k)||Object.hasOwn(fields,k));
 const kind=r=>r.startsWith(special+'/')?special:r.split('/')[0];
 function permit(rel){
  const k=kind(rel);
  return script(rel)||Object.hasOwn(fields,rel)||extraPath(rel)&&portable(rel)&&!blockedFile(path.basename(rel))||allowed(k)&&portable(rel)&&!blockedFile(path.basename(rel))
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
  async function walk(root,k,visit,prefix=k,depth=0){
   ok(depth<=70);const here=path.join(root,prefix);
   if(!depth){
    let p=root;
    for(const part of k.split('/')){p=await directory(p,part);if(!await stat(p))return;}
   }
   for(const ent of await fs.readdir(here,{withFileTypes:true})){
    if(ent.name.startsWith('.')||ent.isSymbolicLink())continue;
    const rel=prefix+'/'+ent.name;
    if(ent.isDirectory()){await directory(here,ent.name);await walk(root,k,visit,rel,depth+1);}
    else if(ent.isFile()&&permit(rel))await visit(rel);
   }
  }
 async function context(root,folder,s,task,scope){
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
   await fs.rename(temp,index);updateCloud(scope,db,dir);
  }
  async function prepare(){
   if(!exists&&!(await stat(dir))){
    await destination(folder,custom,true);
    try{await save();}catch(error){await fs.rmdir(dir).catch(()=>{});throw error;}
   }
  }
  const object=id=>{ok(/^[0-9a-f]{64}$/.test(id));return path.join(dir,id+'.obj');};
  const unpack=async(id,raw)=>unzip(reveal(raw,id),{maxOutputLength:block});
  async function* blocks(item){
   const sum=crypto.createHash('sha256');let size=0;
   for(const id of item.parts){
    if(task?.transfer)await task.checkpoint();
    const b=await unpack(id,await read(object(id),block+4096));
    sum.update(b);size+=b.length;
    if(task?.accountRead)task.done+=b.length;
    yield b;
   }
   ok(size===item.size&&sum.digest('hex')===item.hash,'内容校验失败 · '+item.rel);
  }
  async function material(item){
   const buffers=[];for await(const b of blocks(item))buffers.push(b);
   return Buffer.concat(buffers);
  }
  // 7.6 stored decrypted transfers as individually encrypted local history
  // objects even before committing the rollback manifest. Only look for
  // orphaned objects that predate the first 7.7 receive on this machine.
  async function readLegacy(id){
   const raw=await unpack(id,await read(object(id),block+4096));
   ok(crypto.createHmac('sha256',master).update(raw).digest('hex')===id);
   return raw;
  }
  async function recoverLegacy(items,tagFor,libraryOf){
   const matches=new Map();
   if(!items.length)return matches;
   const marker=path.join(folder,'.legacy-receive77.json');
   let limit;
   try{
    const saved=await readJson(marker);
    if(saved)limit=saved.before;
    else{
     limit=exists?stamp():0;
     await atomic(marker,{before:limit});
    }
   }catch{return matches;}
   if(!Number.isSafeInteger(limit)||limit>stamp()||stamp()-limit>7*86400000)return matches;
   const referenced=new Set([...db.items,...reserved(db)].flatMap(i=>i.parts));
   const byLibrary=new Map();
   for(const f of items){
    const key=libraryOf(f.rel);
    if(!byLibrary.has(key))byLibrary.set(key,{rel:f.rel,want:new Map()});
    const {want}=byLibrary.get(key);
    for(const {tag} of f.parts){
     if(!want.has(tag))want.set(tag,new Set());
     want.get(tag).add(f.rel);
    }
   }
   task.legacyChecking=true;
   try{
    for(const name of await fs.readdir(dir)){
     if(!byLibrary.size)break;
     if(!/^[a-f0-9]{64}\.obj$/.test(name))continue;
     const id=name.slice(0,-4);
     if(referenced.has(id))continue;
     await task.checkpoint();
     let raw;
     try{
      const st=await stat(object(id));
      if(!st?.isFile()||st.mtimeMs>=limit||st.nlink!==1)continue;
      raw=await readLegacy(id);
     }catch{continue;}
     for(const [key,{rel,want}] of byLibrary){
      const tag=tagFor(rel,raw),targets=want.get(tag);
      if(!targets)continue;
      for(const path of targets){
       if(!matches.has(path))matches.set(path,new Map());
       matches.get(path).set(tag,id);
      }
      want.delete(tag);
      if(!want.size)byLibrary.delete(key);
     }
    }
   }finally{task.legacyChecking=false;}
   return matches;
  }
  async function storeBlock(b){
   const id=crypto.createHmac('sha256',master).update(b).digest('hex');
   const file=object(id);
   if(!await stat(file)){
    await space(dir,b.length+4096);
    const temp=path.join(dir,'.'+uid());
    try{
     await fs.writeFile(temp,seal(await zip(b,{level:3}),id),{flag:'wx',mode:0o600});
     await fs.rename(temp,file);
    }finally{await fs.rm(temp,{force:true});}
   }
   ok((await unpack(id,await read(file,block+4096))).equals(b),'备份块校验失败');
   return id;
  }
  // Block storage is shared by history, archive extraction, beacons and rollback.
  // Validate JSONL incrementally. A UTF-8 sequence may straddle two blocks.
  function sink(rel,reason,checkChat=true,visitRow){
   ok(permit(rel));
   const sum=crypto.createHash('sha256'),parts=[],chat=checkChat&&defaults.includes(kind(rel));
   let size=0,tail=[],lines=0,gap=false;
   function line(bytes){
    const text=bytes.toString('utf8').trim();
    if(!text){gap=!!lines;return;}
    let value;
    try{value=JSON.parse(text);}catch{}
    if(gap||!value||typeof value!=='object'||Array.isArray(value)){
     const e=Error('聊天格式异常 · '+rel);e.badChat=true;throw e;
    }
    lines++;visitRow?.(value);
   }
   return {
    async push(b){
     if(task?.transfer)await task.checkpoint();
     ok(b.length>0&&b.length<=block);
     sum.update(b);size+=b.length;
     if(chat){
      let at=0,end;
      while((end=b.indexOf(10,at))!==-1){
       const segment=b.subarray(at,end);
       line(tail.length?Buffer.concat([...tail,segment]):segment);
       tail=[];at=end+1;
      }
      if(at<b.length)tail.push(b.subarray(at));
     }
     if(reason)parts.push(await storeBlock(b));
    },
    finish(){
     if(chat){
      if(tail.length)line(Buffer.concat(tail));
      if(!lines){const e=Error('空聊天');e.badChat=true;throw e;}
     }
     return {rel,hash:sum.digest('hex'),size,...(reason?{id:uid(),at:stamp(),parts,reason}:{})};
    }
   };
  }
  async function ingest(rel,reason,source,expected,checkChat=true,onBytes){
   const s=sink(rel,reason,checkChat);
   try{
    for await(const b of source){await s.push(b);onBytes?.(b.length);}
    const i=s.finish();
    ok(!expected||i.hash===expected.hash&&i.size===expected.size,'校验失败 · '+rel);
    return i;
   }catch(e){if(e.badChat)ok(false,'聊天格式异常 · '+rel);throw e;}
  }
  async function fromDisk(rel,reason,onBytes,checkChat=true,visitRow){
   ok(permit(rel));
   if(script(rel)||Object.hasOwn(fields,rel)){
    const b=await current(rel);if(!b)return null;
    onBytes?.(b.length);
    return reason?add(rel,b,reason,true):{rel,hash:sha(b),size:b.length};
   }
   let file;
   try{file=await checked(...locationOf(root,base,rel));}catch(e){if(e.code==='ENOENT')return null;throw e;}
   const before=await fs.lstat(file);
   const progress=task&&before.size>=8388608&&['比较航标','创建航标'].includes(task.source);
   if(progress){task.stage=2;task.total=before.size;task.done=0;}
   const input=sync.createReadStream(file,{highWaterMark:block});
   try{
    const s=sink(rel,reason,checkChat,visitRow);
    for await(const b of input){await s.push(b);onBytes?.(b.length);if(progress)task.done+=b.length;}
    const i=s.finish();
    ok(i.size===before.size&&mark(before)===mark(await fs.lstat(await checked(...locationOf(root,base,rel)))),'读取期间文件变动 · '+rel);
    return i;
   }finally{input.destroy();}
  }
  function publish(item,privateCopy=false){
   if(privateCopy)return item;
   const previous=db.items.findLast(i=>!i.favorite&&!i.fromDrive&&i.rel===item.rel);
   if(previous?.hash===item.hash&&!['云端找回','恢复前','珍藏'].includes(item.reason))return previous;
   db.items.push(item);return item;
  }
  async function add(rel,bytes,reason,privateCopy=false){
   const s=sink(rel,reason,false);
   for(let at=0;at<bytes.length;at+=block)await s.push(bytes.subarray(at,at+block));
   return publish(s.finish(),privateCopy);
  }
  async function current(rel){
   ok(permit(rel));
   const virtual=script(rel)||Object.hasOwn(fields,rel);
   let file;
   try{file=await checked(...locationOf(root,base,virtual?'settings.json':rel));}
   catch(e){if(e.code==='ENOENT')return null;throw e;}
   const st=await fs.lstat(file);
   const raw=await fs.readFile(file);
   ok(mark(st)===mark(await fs.lstat(file)),'读取期间文件已变动，请重试');
   if(!virtual)return raw;
   const source=JSON.parse(raw),out={};
   if(rel.startsWith('@enabled:')){
    const id=('third-party/'+rel.slice(9)).normalize('NFC').toLowerCase();
    return json(!(source.extension_settings?.disabledExtensions||[]).some(x=>x.normalize('NFC').toLowerCase()===id));
   }
   if(script(rel))return json(scriptRows(source).get(rel.slice(8))||null);
   for(const field of fields[rel]){
    let value=field.split('.').reduce((x,k)=>x?.[k],source);
    if(rel==='@extensions'&&value){delete value.regex;delete value.regex_presets;}
    if(value!==undefined)out[field]=value;
   }
   return json(out);
  }
  // Publish catalog before collecting unreferenced blocks, so interruption leaves only orphans.
  async function prune(){
   const {days,cap}=db.opts,cut=days?stamp()-days*86400000:0;
   const counts=new Map(),sizes=new Map();let size=0;
   for(const item of [...db.items,...reserved(db)])for(const id of item.parts){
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
    if(protectedItem(scope,item,db)||item.pin||item.favorite||item.pending||latest.get(item.rel)===item.id&&(!db.seen[item.rel]?.deleted||db.seen[item.rel]?.deleted>=cut)||keep.has(item.id))continue;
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
   if(!keys.size){db.added=0;db.skipped=0;return;}
   const observed=new Set(),round=[],before=db.items.length,known=new Set(db.items.map(i=>i.id));
   let skipped=0;
   const pending=[];
   const visit=async rel=>{
    if(only&&!checkpoint&&!only.has(rel)&&!(Object.hasOwn(fields,rel)&&only.has('settings.json')))return;
    observed.add(rel);
    const virtual=Object.hasOwn(fields,rel);
    const file=await checked(...locationOf(root,base,virtual?'settings.json':rel));
    const st=await fs.lstat(file),sig=mark(st),prev=db.seen[rel];

    if(task){task.total+=st.size;task.count++;}
    pending.push({rel,st,sig,prev});
   };
   const processFile=async({rel,st,sig,prev})=>{
    let item;
    if(!manual&&(!only||!only.has(rel))&&prev?.sig===sig&&!prev.deleted&&known.has(prev.id))item=prev;
    else{
     const start=task?.done||0;
     const entry=await fromDisk(rel,manual?'手动':prev?.deleted?'重新出现':checkpoint?'自动备份':'洄游',n=>{if(task)task.done+=n;});
     if(task)task.done=start;
     if(!entry){skipped++;return;}
     item=publish(entry);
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
    }else await walk(root,k,visit);
   }
   if(task&&task.source!=='恢复')Object.assign(task,{stage:2,transfer:true,label:'处理',noCancel:true});
   for(const file of pending){
    if(task?.transfer)await task.checkpoint();
    const priorDone=task?.done||0;
    try{await processFile(file);}
    catch(e){if(!e.badChat&&e.code!=='ENOENT')throw e;skipped++;}
    if(task){task.files++;task.done=priorDone+file.st.size;}
   }
   if(task?.transfer)await task.seal(3);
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
   if(checkpoint&&!skipped&&!manual)await travel.record('','auto');
   if(task){
    const saved=JSON.parse(reveal(await read(index,64*MiB),'catalog'));
    ok(saved.checked===db.checked&&saved.items.length===db.items.length,'历史索引复核失败');
   }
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
   const rel=item.rel;
   if(!defaults.includes(kind(rel))){
    const now=await current(rel),data=await material(item);
    const result={rel,expected:signature(now),same:item.hash===signature(now),size:item.size,nowSize:now?.length};
    if(/\.json$|^@|\.(txt|css|md)$/i.test(rel)){
     result.old=limit(data);result.live=limit(now);result.truncated=data.length>32000||now?.length>32000;
    }
    return result;
   }
   // Keep one selected message and per-floor fingerprints, not both chats.
   const rows=[],cur=[],diff=[],query=String(b.query||'').slice(0,200);
   let i=Number.isSafeInteger(b.line)?b.line:null,m,live,invalid=false;
   const history=sink(rel,null,true,v=>{
    if(typeof v.mes!=='string')return;
    const index=rows.push(sha(JSON.stringify(v)))-1;
    if(query){
     const match=v.mes.includes(query),alt=Array.isArray(v.swipes)?v.swipes.findIndex(x=>String(x).includes(query)):-1;
     if(!match&&alt<0)return;
     b.swipe=match?undefined:alt;
    }else if(Number.isSafeInteger(b.line)&&b.line!==index)return;
    m=v;i=index;
   });
   for await(const bytes of blocks(item))await history.push(bytes);
   history.finish();
   ok(!query||m,'这一版没有匹配的消息');
   ok(m||!rows.length,'请选择有效楼层');i??=0;
   let now;
   try{
    now=await fromDisk(rel,null,null,true,v=>{
     if(typeof v.mes!=='string')return;
     if(cur.length===i)live=v;
     cur.push(sha(JSON.stringify(v)));
    });
   }catch(e){
    if(!e.badChat)throw e;
    invalid=true;cur.length=0;live=null;now=await fromDisk(rel,null,null,false);
   }
   for(let j=0;j<Math.max(rows.length,cur.length);j++)if(rows[j]!==cur[j])diff.push(j+1);
   const swipes=Array.isArray(m?.swipes)?m.swipes:[];
   const text=b.swipe==null?m?.mes:swipes[b.swipe];
   ok(b.swipe==null||typeof text==='string');
   return {rel,invalid,expected:now?.hash||'missing',same:item.hash===now?.hash,size:item.size,nowSize:now?.size,
    chat:true,swipe:b.swipe,line:i,count:rows.length,current:cur.length,changed:diff.length,diff:diff.slice(0,60),swipes:swipes.length,
    old:limit(text),live:limit(live?.mes),author:limit(m?.name),canEdit:!!m&&!!live&&m.name===live.name&&m.is_user===live.is_user,
    truncated:text?.length>32000||live?.mes?.length>32000};
  }
  async function recover(item,b){
   const rel=item.rel,chat=defaults.includes(kind(rel)),branch=b.mode==='branch';
   ok(b.confirm===item.id&&['file','message','swipe','branch'].includes(b.mode));
   ok(!Object.hasOwn(fields,rel),'设置片段只能恢复到独立副本');
   const now=await current(rel);
   ok(signature(now)===b.expected,'预览后文件已变动，请重新比较');
   Object.assign(task,{total:item.size,accountRead:true});
   let data=await material(item);
   task.accountRead=false;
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
    try{
     Object.assign(task,{total:data.length,done:0,label:'暂存'});
     for(let i=0;i<data.length;i+=block){
      await task.checkpoint();
      const part=data.subarray(i,i+block);
      await fd.writeFile(part);task.done+=part.length;
     }
     await fd.sync();
    }finally{await fd.close();}
    ok(sha(await fs.readFile(tmp))===sha(data));
    await task.seal();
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
   const names=['catalog',...new Set([...db.items,...reserved(db)].flatMap(i=>i.parts.map(id=>id+'.obj')))];
   await destination(folder,input,true);
   try{
    Object.assign(task,{unit:"items",total:names.length});
    for(const name of names){
     await task.checkpoint();
     const src=await read(path.join(dir,name),64*MiB);
     reveal(src,name.split('.')[0]);
     await fs.writeFile(path.join(dest,name),src,{flag:'wx',mode:0o600});
     ok((await fs.readFile(path.join(dest,name))).equals(src));task.done++;
    }
    await task.seal();
    await atomic(pointer,{path:seal(Buffer.from(input),'location').toString('base64')});
   }catch(e){await fs.rm(dest,{recursive:true,force:true});throw e;}
  }
  const travel=migration({root,base,db,ok,valid,kind,permit,fields,current,add,material,blocks,fromDisk,ingest,save,prepare,parseChat,env:()=>env(root),task,space});
  async function action(b,job,deliver){
   if(b.op==='timeShelfActive')return {id:db.activeShelf,joined:!!db.relay7};
   if(b.op==='timeRelayInfo'){
    const source=await readJson(path.join(root,'settings.json'),64*MiB);
    let scripts=[],scriptIssue=false;
    try{scripts=[...scriptRows(source)].map(([id,x])=>({id,name:x.script.name,folder:x.folder?.name}));}
    catch{scriptIssue=true;}
    return {joined:!!db.relay7,scripts,scriptIssue};
   }
   if(b.op.startsWith('timeBeacon')||b.op==='timeRollback')return travel.local(b);
   if(b.op==='internalArchive'){
    await prepare();
    const target=sink(b.rel,'加密包提取');
    const meta=await b.extract(chunk=>target.push(chunk));
    const entry=target.finish();ok(entry.size===meta.size&&entry.hash===meta.sha);
    const item=publish(entry);item.pin=true;
    await save();return {id:item.id};
   }
   if(b.op==='timeArm')return {};
   if(b.op==='timeMove'){await move(b.target);return {ok:true};}
   if(b.op==='timeSettings'){
    const next=settings(b.opts);
    if(next.auto&&(!db.opts.auto||JSON.stringify(next.backup)!==JSON.stringify(db.opts.backup)))db.last=0;
    db.opts=next;await prepare();await save();
   }else if(b.op==='timeCapture'){await capture({manual:true});if(b.exit&&!db.skipped)await travel.record('','exit');}
   else if(b.op==='timeList'){
    const find=String(b.query||'').slice(0,200).toLowerCase();
    const round=b.round?db.rounds.find(r=>r.id===b.round):null;
    if(b.round)ok(round);
    const filter=round?new Set(round.files):null;
    const rows=db.items.filter(i=>(!filter||filter.has(i.id))&&(!b.star||i.pin||i.favorite)&&(b.filter!=='favorite'||i.favorite)&&(b.filter!=='locked'||i.pin&&!i.favorite)&&i.rel.toLowerCase().includes(find)).reverse();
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
    if(b.op==='timeExport'){
     Object.assign(task,{total:item.size,accountRead:true});
     const data=await material(item);
     if(deliver)await deliver(data,task);
     await task.seal();
     return {name:path.basename(item.rel),data};
    }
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
     const used=new Set([...db.items,...reserved(db)].flatMap(i=>i.parts));
     for(const id of new Set(item.parts))if(!used.has(id))await fs.rm(object(id),{force:true});
     return {ok:true};
    }
    else ok(false);
    await save();return {ok:true};
   }
   return {cloudConfigured:!!db.cloud,running:job?.id===s.id,opts:db.opts,dir,custom,last:db.last,checked:db.checked,count:db.items.length,added:db.added,skipped:db.skipped,over:db.over,bytes:db.bytes,issue:job?.issue||job?.watchIssue};
  }
  return {root,base,db,dir,task,recoverLegacy,readLegacy,unpack,blocks,fromDisk,permit,travel,valid,commit:async()=>{await prepare();await save();},
   recover:async(i,source)=>{
    await prepare();const v=publish(await ingest(i.rel,'云端找回',source,i,!i.favorite));
    v.pin=true;v.fromDrive=true;v.favorite=!!i.favorite;await save();return {id:v.id};
   },action,capture,dispose:()=>master.fill(0)};
 }
 async function invoke(root,loc,folder,s,b,deliver){
  const scope=loc.scope;
  const source=b.op==='cloudRelay'?({release:'交接设备',publish:'发布接力',pull:'接收接力',resolve:'接收接力',align:'齐羽扩展传输'})[b.cmd]:
   b.op==='cloudShelf'?({scan:'扫描资料库',publish:'发布资料库',plan:'比较资料库',apply:'迁移',copy:'复制文件',move:'移动文件',detach:'保存副本',preview:'预览文件'})[b.cmd]:
   {cloudRecover:'找回历史',cloudPlan:'比较航标',timeBeaconCreate:'创建航标',timeRollback:'迁徙回退',cloudApply:'迁徙',timeExport:'导出历史',timeMove:'迁移',timeCapture:'手动保护',timeRestore:'恢复'}[b.op];
  const task=source?start(scope,source,b.op==='timeRestore'?4:1):null;
  if(task){
   pausable(task,ok);
   Object.defineProperty(task,'cacheDir',{value:folder});
   if(b.op.startsWith('time')||b.op==='cloudPlan'||b.op==='cloudShelf'&&['scan','plan'].includes(b.cmd))
    Object.assign(task,{stage:2,transfer:true,label:'处理',noCancel:true});
  }
  let ctx;
  try{
   ctx=await context(root,folder,s,task,scope);
   if(b.op.startsWith('cloud')){
    const out=await cloud.action(loc,folder,s,ctx,b,env(root));
    if(task){
     if(task.transfer)await task.seal();
     try{await task.clearDownloads?.();}catch{log(scope,'接收成功，缓存将在后续清理');}
    }
    finish(scope,task,ctx.db);return out;
   }
   const result=await ctx.action(b,live.get(scope),deliver);
   if(['timeArm','timeSettings','timeMove'].includes(b.op)){
    stopTime(scope);await cloud.arm(loc,folder,s,ctx.db,ctx.dir,env(root));
    const opts=ctx.db.opts;
    if(opts.auto||opts.history){
     const job={id:s.id,key:Buffer.from(s.key),background:opts.background,watch:[],queue:new Set(),issue:''};
     live.set(scope,job);
     job.history=opts.history;
     let first=true;
     const tick=async(full=false,source)=>{
      if(live.get(scope)!==job)return;
      let task;
      try{
       const done=await exclusive(async()=>{
        task=pausable(start(scope,first?'首次检查':source),ok,()=>ok(live.get(scope)===job,'自动保护已停止'));
        ok((await readJson(loc.pin))?.id===loc.device.id&&(await readJson(loc.local))?.id===loc.device.id);
        const c=await context(root,folder,job,task,scope);
        const queue=job.queue;job.queue=new Set();
        try{
         await c.capture({periodic:full,only:full?null:queue});
         job.issue='';job.retries=0;
         trace(scope).checked=c.db.checked;
         finish(scope,task,c.db);first=false;
        }finally{c.dispose();}
       });
       if(!done)schedule(true,450,source);
      }catch{
       finish(scope,task,null,true);
       job.issue='自动保护失败，请检查设备身份、目录或空间';
       if(++job.retries<=2)schedule(true,1500,'复查');
      }
     };
     function schedule(full,delay,source='文件监听'){
      if(live.get(scope)!==job)return;
      job.full=job.full||full;
      if(!job.source||source==='定时检查')job.source=source;
      if(job.wake)return;
      job.wake=setTimeout(()=>{
       job.wake=null;const all=job.full,reason=job.source;job.full=false;job.source='';
       void tick(all,reason);
      },delay);
      job.wake.unref();
     }
     job.retries=0;
     // Handles atomic replacements, missing directories and missed recursive events.
     // No directory names from the browser are trusted. Compare disk metadata only.
     const chatKeys=opts.keys.filter(k=>defaults.includes(k));
     let baseline=new Map(Object.entries(ctx.db.seen).filter(([r,v])=>!v.deleted&&chatKeys.includes(kind(r))).map(([r,v])=>[r,v.sig]));
     async function probe(source){
      if(live.get(scope)!==job||job.probing)return;
      job.probing=true;
      try{
       const next=new Map();
       for(const k of chatKeys)await walk(root,k,async rel=>{
        try{next.set(rel,mark(await fs.lstat(await checked(...locationOf(root,base,rel)))));}
        catch(e){if(e.code!=='ENOENT')throw e;}
       });
       if(live.get(scope)!==job)return;
       const delta=new Set([...next.keys(),...baseline.keys()]);
       let changes=0;
       for(const rel of delta)if(next.get(rel)!==baseline.get(rel)){job.queue.add(rel);changes++;}
       baseline=next;
       if(changes){log(scope,source+' · 发现变化 '+changes+' 项');schedule(false,70,source);}
      }catch{log(scope,'复查未完成，已安排重试');schedule(true,900,'复查');}
      finally{job.probing=false;}
     }
     job.hint=()=>{
      if(job.pulse)return;
      log(scope,'收到酒馆保存或编辑事件');
      job.pulse=setTimeout(()=>{job.pulse=null;void probe('前端事件');},160);job.pulse.unref();
      clearTimeout(job.follow);
      job.follow=setTimeout(()=>void probe('前端事件'),1750);job.follow.unref();
     };
     if(job.history&&chatKeys.length){
      job.safety=setInterval(()=>void probe('复查'),8000);job.safety.unref();
     }
     const watch=(file,prefix)=>{
      try{
       const handle=sync.watch(file,{persistent:false,recursive:!!prefix},(_,name)=>{
        if(!name)return schedule(true,800);
        const rel=prefix?prefix+'/'+String(name).split(path.sep).join('/'):String(name);
        if(!prefix&&rel!=='settings.json')return;
        if(prefix&&!permit(rel))return;
        if(!job.queue.has(rel))log(scope,'收到文件变更事件');
        job.queue.add(rel);
        schedule(false,220);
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
     job.clock=setInterval(()=>schedule(true,100,'定时检查'),opts.minutes*60000);job.clock.unref();
     schedule(true,500);
    }
   }
   if(task?.transfer)await task.seal();
   if(task){trace(scope).checked=ctx.db.checked;finish(scope,task,ctx.db);}
   return result;
  }catch(e){
   if(task)task.transfer=false;
   finish(scope,task,null,true);
   ok(!task?.cancelled,'已取消传输。重新执行同一任务可复用已校验的数据。');
   throw e;
  }finally{ctx?.dispose();}
 }
 return {invoke,drop(scope,idle){if(!idle||!live.get(scope)?.background){stopTime(scope);stopCloud(scope);}}};
}
