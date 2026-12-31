import {locationOf,extras} from './library.mjs';
import {key as identity,selected,uniqueSource} from './qiyu.mjs';
import {putScript,scriptRows} from './relay.mjs';
import {details} from './fingerprint.mjs';
import {canonical} from './feathers.mjs';
// A beacon is an authenticated live inventory, independent of history retention.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const digest=v=>hash(JSON.stringify(v));
const fold=s=>s.normalize('NFC').toLowerCase();
const brief=({files,env,...v})=>({...v,count:files.length,bytes:files.reduce((n,i)=>n+i.size,0)});
export const reserved=db=>[...(db.beacons||[]).flatMap(x=>x.files),...(db.undo?.rows||[]).flatMap(x=>[x.before,x.after].filter(Boolean))];
export function compare(local,remote,ignore,policy='keep',choices={},relayMode=false){
 if(!['keep','match','ask'].includes(policy))throw Error('无效的来源策略');
 const sources=[],diagnostics=[];
 const legacy=local.host.fingerprintVersion!==remote.host.fingerprintVersion;
 const briefAddon=addon=>{
  if(!addon)return;
  const {entries,...item}=addon;
  return item;
 };
 const key=i=>relayMode?identity(i):i.scope+'/'+i.id;
 const map=e=>new Map(e.addons.map(i=>[key(i),i]));
 const l=map(local),r=map(remote),diff=[];
 for(const id of new Set([...l.keys(),...r.keys()])){
  if(ignore.includes(id))continue;
  const b=r.get(id);
  const copies=relayMode?local.addons.filter(i=>key(i)===id):[];
  const a=copies.find(i=>i.scope==='全局')||l.get(id);
  const duplicate=copies.find(i=>i!==a);
  const label=relayMode&&b?b.scope+'/'+b.id:id;
  const left=canonical(a?.source),right=canonical(b?.source);
  const different=!!(a&&b&&left!==right&&(!relayMode||left&&right));
  const choice=policy==='ask'?choices?.[id]:policy;
  const action=different&&['keep','match'].includes(choice)?choice:different?'ask':'keep';
  if(different)sources.push({id,left,right,action});
  const info=legacy?null:details(a,b);
  if(info&&(info.partial||info.files.length))diagnostics.push({id,...info});
  const sameBranch=!a||!b||a.branch===undefined||b.branch===undefined||a.branch===b.branch;
  const same=sameBranch&&a&&b&&a.version===b.version&&a.code&&a.code===b.code;
  const revisionMismatch=relayMode&&a?.state==='clean'&&b?.state==='clean'&&a.revision!==b.revision;
  if(!same||action!=='keep'||duplicate||revisionMismatch){
   const direct=!!b&&(!right||!b.revision||b.state!=='clean'||!!a&&(a.state!=='clean'||!left));
   diff.push({id:label,local:briefAddon(a),remote:briefAddon(b),action,direct,...(duplicate?{duplicate:briefAddon(duplicate)}:{})});
  }
 }
 const a=local.host.version,b=remote.host.version;
 const order=a.localeCompare(b,'en',{numeric:true});
 const hostBranches=[local.host.git?.branch,remote.host.git?.branch];
 const branchConflict=hostBranches.every(Boolean)&&hostBranches[0]!==hostBranches[1];
 return {hostBranches,branchConflict,policy,sources,legacy,diagnostics,local:a,remote:b,commit:remote.host.git?.commit,diff,patches:local.host.git?.changes||[],eligible:order<=0&&/^\d+\.\d+\.\d+$/.test(b),blocked:branchConflict||legacy||a!==b||a==='未知'||!!diff.length};
}
export function migration({root,base:app,db,ok,valid,kind,permit,fields,current,add,material,blocks,fromDisk,ingest,save,prepare,parseChat,env,task,space}){
 const opts=db.beaconOpts||{auto:true,exit:true,follow:true,keys:[],presets:[]};
 const keysOf=keys=>{
  ok(Array.isArray(keys)&&keys.length&&keys.length<=2048&&keys.every(valid),'请选择有效范围');
  return [...new Set(keys)].sort();
 };
 const virtual=r=>r.startsWith('@enabled:')||r.startsWith('@script:')||Object.hasOwn(fields,r);
 function validate(rel,data){
  ok(permit(rel));
  if(['chats','group chats'].includes(kind(rel)))parseChat(data);
  if(virtual(rel)||rel.endsWith('.json'))JSON.parse(data);
 }
 async function inventory(keys,store=false,include=()=>true){
  const files=[],paths=new Map();
  async function visit(rel){
   if(!include(rel))return;
   let i;
   try{i=await fromDisk(rel,store?'航标':null);}
   catch(e){if(e.badChat)ok(false,'聊天格式异常 · '+rel);throw e;}
   ok(i,'读取期间文件变化 · '+rel);
   if(rel.endsWith('.json'))validate(rel,await current(rel));
   files.push(i);
   if(task){task.count++;task.files++;task.total+=i.size;task.done+=i.size;}
  }
  async function walk(rel){
   const dir=path.join(root,rel);
   for(const e of await fs.promises.readdir(dir,{withFileTypes:true})){
    if(e.name.startsWith('.'))continue;
    const p=rel+'/'+e.name;
    ok(!e.isSymbolicLink()&&(e.isFile()||e.isDirectory()),'含链接或特殊文件，请先移出范围');
    if(e.isDirectory())await walk(p);
    else if(permit(p))await visit(p);
    else ok(['chats','group chats'].includes(kind(p))&&!p.endsWith('.jsonl'),'存在敏感文件或不兼容路径，请缩小范围');
   }
  }
  for(const k of keys){
   if(extras.includes(k)){await scanExtra(k,visit);continue;}
   if(virtual(k)){await visit(k);continue;}
   let p=root,missing=false;
   for(const seg of k.split('/')){
    p=path.join(p,seg);const st=fs.lstatSync(p,{throwIfNoEntry:false});
    if(!st){missing=true;break;}ok(st.isDirectory(),'目录包含链接');
   }
   if(!missing)await walk(k);
  }
  files.sort((a,b)=>a.rel<b.rel?-1:1);
  for(const f of files){ok(!paths.has(fold(f.rel)),'存在同名文件');paths.set(fold(f.rel),f.rel);}
  return files;
 }
 async function scanExtra(k,visit){
  const [dir]=locationOf(root,app,k+'/');
  async function walkExtra(at,level){
   if(level>32)return;
   for(const e of await fs.promises.readdir(path.join(dir,at),{withFileTypes:true})){
    if(e.name.startsWith('.')||e.isSymbolicLink())continue;
    const name=at?at+'/'+e.name:e.name;
    if(e.isDirectory()){
     if(!level&&(k==='~root'?!/^(fonts|assets|custom|public|resources)$/i.test(name):valid(name)||/^(extensions|backups|cache|thumbnails|vectors|baibaoku|node_modules|storage)$/i.test(name)))continue;
     if(at==='public'&&!['fonts','custom','user','resources'].includes(e.name))continue;
     if(/^(node_modules|extensions|plugins|cache|backups|scripts|data)$/i.test(e.name))continue;
     await walkExtra(name,level+1);
    }else if(e.isFile()&&permit(k+'/'+name))await visit(k+'/'+name);
   }
  }
  await walkExtra('',0);
 }
 const fingerprint=files=>digest(files.map(i=>[i.rel,i.hash]));
 async function record(name='',trigger='manual',override){
  if(!override&&trigger!=='manual'&&!opts[trigger])return;
  const keys=keysOf(override||(opts.follow?(db.opts.auto?db.opts.backup:db.opts.keys):opts.keys));
  await prepare();
  if(task)Object.assign(task,{stage:2,transfer:true,label:'记录',noCancel:true,done:0,total:0});
  const files=await inventory(keys,true);
  if(task)await task.seal(3);
  ok(files.length||db.beacons?.length,'未找到可迁徙文件，请先核对所选范围');
  const stamp=fingerprint(files);
  ok(stamp===fingerprint(await inventory(keys)),'记录期间内容发生变化，请重试');
  const environment=env(),signature=digest([keys,stamp,environment]);
  const list=db.beacons||[];
  if(override&&list[0]?.relay&&list[0]?.signature===signature)return brief(list[0]);
  if(!name&&list[0]?.signature===signature)return brief(list[0]);
  const point={...(override?{relay:true}:{}),id:randomUUID(),at:Date.now(),name,keys,files,signature,env:environment};
  const protectedIds=new Set([db.relay7?.applied,db.relay7?.pending?.point]);
  db.beacons=[point,...list.filter((p,i)=>p.relay?(!override||protectedIds.has(p.id)):p.name||i<9)];
  await save();return brief(point);
 }
 // Recheck each destination synchronously immediately before replacing it.
 function hashDisk(file){
  const h=createHash('sha256'),buffer=Buffer.allocUnsafe(262144),fd=fs.openSync(file,'r');
  try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null)))h.update(buffer.subarray(0,n));}
  finally{fs.closeSync(fd);}
  return h.digest('hex');
 }
 async function write(rel,expected,item,scripts){
  let data=virtual(rel)&&item?await material(item):null;
  ok(permit(rel));
  const [target,relative]=locationOf(root,app,rel);let file=target,source;
  if(virtual(rel)){
   ok(item,'虚拟设置不能直接删除');
   file=path.join(root,'settings.json');
   const st=fs.lstatSync(file);ok(st.isFile()&&st.nlink===1);
   source=JSON.parse(fs.readFileSync(file));
   const prev={},next=JSON.parse(data);
   if(rel.startsWith('@enabled:')){
    const name=rel.slice(9),cfg=source.extension_settings??={};
    const id='third-party/'+(env()?.addons?.find(a=>a.scope!=='后端'&&fold(a.id)===fold(name))?.id||name);
    const list=cfg.disabledExtensions??[];
    ok(Array.isArray(list)&&typeof next==='boolean'&&hash(JSON.stringify(!list.some(x=>fold(x)===fold(id))))===expected,'扩展开关已变化');
    const rest=list.filter(x=>fold(x)!==fold(id));cfg.disabledExtensions=next?rest:[...rest,id];
   }else if(rel.startsWith('@script:')){
    // Renaming one folder changes the projection of every selected sibling.
    const batch=scripts||[{id:rel.slice(8),expected,next,target:item.hash}];
    const prior=scriptRows(source);
    for(const row of batch)ok(hash(JSON.stringify(prior.get(row.id)||null))===row.expected,'脚本已变化');
    for(const row of batch)putScript(source,row.id,row.next);
    const result=scriptRows(source);
    for(const row of batch)ok(hash(JSON.stringify(result.get(row.id)||null))===row.target,'脚本文件夹冲突，请先手动核对');
   }else{
   for(const field of fields[rel]){
    let obj=source;const parts=field.split('.'),key=parts.pop();
    for(const part of parts)obj=obj[part]??={};
    const old=obj[key];
    if(old!==undefined)prev[field]=old;
    if(rel==='@extensions'){
     if(old!==undefined){prev[field]={...old};delete prev[field].regex;delete prev[field].regex_presets;}
     if(!Object.hasOwn(next,field)&&!old?.regex&&!old?.regex_presets)delete obj[key];
     else obj[key]={...next[field],regex:old?.regex,regex_presets:old?.regex_presets};
    }else if(Object.hasOwn(next,field))obj[key]=next[field];else delete obj[key];
   }
   ok(hash(JSON.stringify(prev))===expected,'设置已变化');}
   data=Buffer.from(JSON.stringify(source,null,4));
  }else{
   const parts=relative.split('/'),leaf=parts.pop();
   for(const part of parts){
    file=path.join(file,part);
    if(!fs.existsSync(file))fs.mkdirSync(file,{mode:0o700});
    ok(fs.lstatSync(file).isDirectory());
   }
   file=path.join(file,leaf);
  }
  function recheck(){
   if(virtual(rel))return;
   let p=target;
   for(const part of relative.split('/').slice(0,-1)){p=path.join(p,part);ok(fs.lstatSync(p).isDirectory());}
   const st=fs.lstatSync(file,{throwIfNoEntry:false});
   ok(st?st.isFile()&&st.nlink===1&&hashDisk(file)===expected:!expected,'目标文件已变化 · '+rel);
  }
  if(!item){recheck();fs.unlinkSync(file);return;}
  const temp=path.join(path.dirname(file),'.nest-'+randomUUID());
  const fd=fs.openSync(temp,'wx',0o600);
  try{
   try{
    if(data)fs.writeFileSync(fd,data);
    else for await(const b of blocks(item))fs.writeFileSync(fd,b);
    fs.fsyncSync(fd);
   }finally{fs.closeSync(fd);}
   ok(hashDisk(temp)===(data?hash(data):item.hash),'写入校验失败 · '+rel);
   recheck();fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true});}
 }
 async function writeScripts(rows){
  if(!rows.length)return;
  const batch=[];
  for(const {rel,before,after} of rows){
   ok(permit(rel)&&before&&after,'脚本快照不完整');
   batch.push({id:rel.slice(8),expected:before.hash,next:JSON.parse(await material(after)),target:after.hash});
  }
  await write(rows[0].rel,rows[0].before.hash,rows[0].after,batch);
 }
 async function undo(){
  const u=db.undo;ok(u,'暂无回退点');
  for(const {rel,before,after} of u.rows){
   const h=(await fromDisk(rel,null,null,false))?.hash||null;
   ok(h===(before?.hash||null)||h===(after?.hash||null),'回退时检测到新编辑，保留现场');
   if(before)for await(const part of blocks(before))void part;
  }
  if(task?.transfer)await task.seal();
  const scripts=[];u.pending=true;await save();
  for(const {rel,before,after} of [...u.rows].reverse()){
   const h=(await fromDisk(rel,null,null,false))?.hash||null;
   if(h===(before?.hash||null))continue;
   ok(h===(after?.hash||null),'回退时检测到新编辑，已暂停，请保留回退点');
   if(rel.startsWith('@script:'))scripts.push({rel,before:after,after:before});else await write(rel,h,before);
  }
  await writeScripts(scripts);
  if(db.relay7?.applied){
   delete db.relay7.applied;delete db.relay7.pending;db.relay7.recheck=true;
  }
  db.bases=u.bases;delete db.activeShelf;delete db.undo;await save();return {ok:true};
 }
 async function local(b){
  if(b.op==='timeRollback')return undo();
  if(b.op==='timeBeaconSave'){
   const o=b.options;ok(Array.isArray(o.presets)&&o.presets.length<=30);
   ok(o.presets.every(p=>typeof p.name==='string'&&p.name.trim()&&p.name.length<=48)&&new Set(o.presets.map(p=>p.name.trim())).size===o.presets.length,'预设名称为空或重复');
   const locked=db.relay7?.preset;
   if(locked&&opts.presets.some(p=>p.name===locked.name&&JSON.stringify(p.keys)===JSON.stringify(locked.keys)))
    ok(o.presets.some(p=>p.name===locked.name&&JSON.stringify(p.keys)===JSON.stringify(locked.keys)),'请先更换接力预设');
   db.beaconOpts={auto:!!o.auto,exit:!!o.exit,follow:!!o.follow,keys:o.follow?[]:keysOf(o.keys),
    presets:o.presets.map(p=>({name:String(p.name).slice(0,48),keys:keysOf(p.keys)}))};
   await prepare();await save();return {ok:true};
  }
  if(b.op==='timeBeaconCreate')return record(String(b.name||'').trim().slice(0,48));
  return {opts,keys:db.opts.auto?db.opts.backup:db.opts.keys,points:(db.beacons||[]).filter(p=>!p.relay).map(brief),undo:db.undo&&{at:db.undo.at,count:db.undo.rows.length,pending:db.undo.pending}};
 }
 async function remote(b,m,download,gate,library){
  const points=(m.beacons||[]).filter(p=>gate?!!p.relay:!p.relay);
  if(b.op==='cloudBeacons')return {device:m.device,points:points.map(brief)};
  const p=points.find(x=>x.id===b.point);ok(p,'航标已更新，请重新选择');
  const keys=library?b.keys:keysOf(b.keys);ok(keys.every(k=>p.keys.includes(k)));
  ok(Array.isArray(b.ignore||[])&&(b.ignore||[]).every(i=>typeof i==='string'));
  const here=env();
  let excluded=b.ignore||[],left=here,right=p.env;
  if(gate){
   ok(p.signature===gate.signature&&p.relay,'接力快照校验失败');
   const ids=gate.cfg.addons;
   left={...here,addons:selected(here,ids)};
   right={...p.env,addons:uniqueSource(p.env,ids)};
   excluded=[];
  }
  const alignment=library?{blocked:false}:compare(left,right,excluded,b.policy,b.automatic?{}:b.choices,!!gate);
  if(gate)for(const x of alignment.diff){
   const a=x.remote;
   x.bundle=gate.bundles?.find(f=>f.key===identity(a)&&f.code===a.code);
   x.git=!!(a.source&&a.state==='clean'&&a.branch&&a.revision);
  }
  const src=new Map(),names=new Map();
  ok(digest([p.keys,fingerprint(p.files),p.env])===p.signature,'航标清单不完整');
  for(const f of p.files){
   if(!keys.includes(kind(f.rel)))continue;
   ok(permit(f.rel)&&!names.has(fold(f.rel))&&/^[a-f0-9]{64}$/.test(f.hash));
   src.set(f.rel,f);names.set(fold(f.rel),f.rel);
  }
  // Older senders could encode an unavailable script as JSON null.
  const skipped=gate?keys.filter(k=>k.startsWith('@script:')&&(!src.has(k)||src.get(k).hash===hash('null'))):[];
  const live=await inventory(keys,false,library?.include),dst=new Map(live.map(i=>[i.rel,i]));
  for(const i of live)ok(!names.has(fold(i.rel))||names.get(fold(i.rel))===i.rel,'跨平台文件名冲突');
  const baseId=library?.basis||gate?.basis||digest([m.device.id,keys]),base=db.bases?.[baseId],changes=[];
  ok(['keep','mirror','increment'].includes(b.mode));
  for(const rel of new Set([...src.keys(),...dst.keys()])){
   if(skipped.includes(rel))continue;
   const a=dst.get(rel)?.hash,c=src.get(rel)?.hash,prior=base?.[rel];
   if(a===c)continue;
   let type=!a?'新增':!c?'移入回退点':'覆盖';
   if(!c&&b.mode==='keep')type='保留';
   if(b.mode==='increment'){
    if(c===prior)type='保留';
    else if(a!==prior)type='冲突';
   }
   changes.push({rel,type});
  }
  const token=digest([library?.revision,gate?.head,p.signature,baseId,b.mode,alignment,fingerprint(live),changes,db.undo?.at]);
  const deletion=changes.some(c=>c.type==='移入回退点');
  const settings=changes.some(c=>virtual(c.rel));
  const manualOnly=!!skipped.length||(library?changes.some(c=>library.review(c)):deletion||settings)||!!gate&&changes.some(c=>['characters','OpenAI Settings','worlds','QuickReplies'].includes(kind(c.rel)))||changes.some(c=>c.type==='冲突');
  if(b.op==='cloudPlan')return {token,alignment,changes,skipped,baseline:!!base,manualOnly};
  ok(b.op==='cloudApply'&&token===b.token6,'预览已过期，请重新比较');
  ok(!alignment.blocked,'请先完成齐羽并重新扫描');
  ok(!db.undo?.pending,'请先回退未完成的任务');
  if(b.automatic)ok((gate||p===points[0])&&base&&b.mode==='increment'&&!manualOnly,'需要手动确认');
  const work=changes.filter(c=>c.type!=='保留'&&(c.type!=='冲突'||(b.resolutions?.[c.rel]||b.resolve)==='source'));
  ok(changes.every(c=>c.type!=='冲突'||['source','local'].includes(b.resolutions?.[c.rel]||b.resolve)),'请选择冲突处理方式');
  await prepare();
  const rows=[];
  if(task)Object.assign(task,{mode:b.automatic?'自动增量':b.mode==='mirror'?'初始化覆盖':b.mode==='increment'?'增量同步':'保留本机独有项',transfer:true,direction:'receive',stage:2,done:0,received:0,reused:0,pausedMs:0,downloadAt:Date.now(),total:work.reduce((n,c)=>n+(src.get(c.rel)?.size||0),0)});
  try{
  await download.prepare?.(work.map(c=>src.get(c.rel)).filter(Boolean),dst);
  for(const {rel} of work){
   await task?.checkpoint?.();
   const i=src.get(rel);
   let after=i?await ingest(rel,'暂存',download(i),i,true,n=>{if(task)task.done+=n;}):null;
   if(after&&(virtual(rel)||rel.endsWith('.json')))validate(rel,await material(after));
   const before=await fromDisk(rel,'回退');
   ok(before?.hash===dst.get(rel)?.hash,'预览后文件有变动 · '+rel);
   // Legacy whole-settings imports must keep extension keys unique to this device.
   // Stage the actual merged bytes so rollback checks the hash of what we wrote.
   if(rel==='@extensions'&&before&&after){
    const left=JSON.parse(await material(before)).extension_settings??{};
    const right=JSON.parse(await material(after)).extension_settings??{};
    for(const value of [left,right])ok(value&&typeof value==='object'&&!Array.isArray(value),'扩展设置格式异常');
    const merged={...left,...right};
    delete merged.regex;delete merged.regex_presets;
    after=await add(rel,Buffer.from(JSON.stringify({extension_settings:merged})),'暂存',true);
   }
   rows.push({rel,before,after});
  }
  }finally{await download.close?.();}
  // All fetched objects must be durable before exiting the pausable phase.
  // From here on the fence, rollback record and writes proceed as one unit.
  await task?.seal();
  await space(root,rows.reduce((n,r)=>n+(r.after?.size||0),0));
  if(library)await library.fence();
  ok(fingerprint(live)===fingerprint(await inventory(keys,false,library?.include)),'下载期间目标发生变化');
  if(gate){
   await gate.fence();
   ok(fingerprint(live)===fingerprint(await inventory(keys)),'等待接力期间目标已变化');
  }
  if(rows.length){
   db.undo={at:Date.now(),pending:true,rows,bases:db.bases||{}};await save();
  }
  try{
   for(const r of rows)if(!r.rel.startsWith('@script:'))await write(r.rel,r.before?.hash,r.after);
   await writeScripts(rows.filter(r=>r.rel.startsWith('@script:')));
   db.bases={...db.bases,[baseId]:{...library?.keep,...Object.fromEntries([...src].map(([k,v])=>[k,v.hash]))}};
   if(rows.length){
    db.undo.pending=false;
    if(library&&db.relay7){
     delete db.relay7.applied;delete db.relay7.pending;db.relay7.recheck=true;
    }
   }
   await save();
  }catch(e){if(rows.length)await undo();throw e;}
  return {changed:rows.length};
 }
 return {local,remote,record,inventory,fingerprint,verify:async p=>ok(fingerprint(await inventory(p.keys))===fingerprint(p.files),'上传期间文件已变化，请重新保存')};
}
