import {addonHash,limitDetails} from './fingerprint.mjs';
import {inspectGit,classify} from './feathers.mjs';
import {background,status as driveState,closeCloud} from './cloud.mjs';
import {parallelism} from './drive.mjs';
import {vaultAPI} from './vault.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
export const info={id:'nest',name:'归巢 · Nest',description:'候鸟环境调查与本地快照'};
const base=fileURLToPath(new URL('../../',import.meta.url));
// Keep the legacy scan tag for Alpha 3 / 3.1 clients with strict equality checks.
const release='0.1.0-alpha.3';
const version='0.1.0-alpha.7.8';
const protocol=3;
const clean=s=>typeof s==='string'?s.replace(/[\x00-\x1f]/g,' ').slice(0,100):'';
async function metadata(dir,file){
 try{
  const p=path.join(dir,file),st=await fs.lstat(p);
  if(st.isFile()&&st.size<524288)return JSON.parse((await fs.readFile(p,'utf8')).replace(/^\uFEFF/,''));
 }catch{}
 return {};
}
async function gitInfo(){
 const run=(...args)=>promisify(execFile)('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','--no-pager',...args],{cwd:base,timeout:8000,maxBuffer:4*1024*1024,windowsHide:true}).then(r=>r.stdout.trimEnd());
 try{
  if(await run('rev-parse','--show-prefix'))return null;
  const commit=await run('rev-parse','--short=10','HEAD'),branch=await run('branch','--show-current');
  const raw=await run('diff','--no-ext-diff','--no-textconv','--numstat','HEAD','--','public','src','server.js','start.sh','Start.bat','package.json','default');
  const changes=raw?raw.split('\n').map(line=>{
   const [plus,minus,file]=line.split('\t');
   return {file,plus,minus};
  }):[];
  if(changes.length){
   const labels=classify(await run('diff','--no-ext-diff','--no-textconv','--no-color','HEAD','--','public').catch(()=>''));
   for(const x of changes)x.kind=labels.get(x.file)||'未知修改';
  }
  return {commit,branch:clean(branch)||'分离 HEAD',changes};
 }catch{return null;}
}
const mainDirs=new Set(['characters','chats','group chats','groups','worlds','themes','User Avatars','OpenAI Settings','KoboldAI Settings','NovelAI Settings','TextGen Settings','QuickReplies','context','instruct','sysprompt','reasoning','backgrounds','assets','user','movingUI']);
function category(key){
 if(key==='backups'||key==='baibaoku/preset_backups')return '历史备份';
 if(key==='thumbnails'||key==='baibaoku/cache')return '缓存';
 if(key==='baibaoku/databases')return '数据库';
 if(key==='extensions')return '扩展';
 if(key==='vectors')return '向量索引';
 if(key.startsWith('.st-bainiaodata/'))return '构画待核';
 return mainDirs.has(key)?'常规数据':'待识别';
}
function blockedFile(name){
 return /^(?:secrets\.json|\.env(?:\..*)?|credentials\.json)$|\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?$|\.(?:pem|p12|key)$/i.test(name);
}
// Compare code even for local extensions without Git metadata.
async function scan(root, collect){
 const counts=new Map(),issues={links:0,unreadable:0,special:0},addons=[];
 let seen=0;
 async function walk(dir,parts){
  let list;
  try{list=await fs.readdir(dir,{withFileTypes:true});}catch{if(!parts.length)throw Error('root');issues.unreadable++;return;}
  for(const entry of list){
   if(++seen>500000||parts.length>100)throw Error('limit');
   const p=path.join(dir,entry.name);
   if(!parts.length&&entry.name===marker)continue;
   if(entry.isSymbolicLink()){issues.links++;continue;}
   if(entry.isDirectory()){await walk(p,[...parts,entry.name]);continue;}
   if(!entry.isFile()){issues.special++;continue;}
   let st;
   try{st=await fs.lstat(p);}catch{issues.unreadable++;continue;}
   if(!st.isFile()){issues.special++;continue;}
   let key=parts[0]||'根目录文件';
   if(key==='baibaoku')key+='/'+(parts[1]||'根目录文件');
   if(key==='.st-bainiaodata')key+='/'+(parts.slice(1,3).join('/')||'根目录文件');
   if(collect)collect({key,rel:[...parts,entry.name].join("/"),size:st.size,mtime:st.mtimeMs});
   const item=counts.get(key)||{key,category:category(key),files:0,bytes:0};
   if(blockedFile(entry.name))item.blocked=true;
   item.files++;item.bytes+=st.size;counts.set(key,item);
  }
 }
 async function inventory(parent,scope,server=false){
  let dir=parent[0];
  for(const name of parent.slice(1)){
   dir=path.join(dir,name);
   try{const st=await fs.lstat(dir);if(!st.isDirectory()){issues.links++;return;}}catch(e){if(e.code!=='ENOENT')issues.unreadable++;return;}
  }
  const pending=[];
  for(const ent of await fs.readdir(dir,{withFileTypes:true})){
   if(ent.name.startsWith('.')||ent.name==='node_modules')continue;
   if(ent.isSymbolicLink()){if(scope!=='用户')issues.links++;continue;}
   if(ent.isDirectory()){
    const target=path.join(dir,ent.name);
    const meta=await metadata(target,server?'package.json':'manifest.json');
    pending.push((async()=>({scope,id:ent.name,title:clean(meta?.display_name||meta?.name)||ent.name,version:clean(meta?.version)||'未知',...await inspectGit(target),...await addonHash(target).catch(()=>({code:null}))}))());
    if(pending.length===4)addons.push(...await Promise.all(pending.splice(0)));
   }else if(server&&ent.isFile()&&/\.m?js$/i.test(ent.name))addons.push({scope,id:ent.name,version:'未知'});
  }
  addons.push(...await Promise.all(pending));
 }
 const git=gitInfo();
 await walk(root,[]);
 await inventory([root,'extensions'],'用户');
 await inventory([base,'public','scripts','extensions','third-party'],'全局');
 await inventory([base,'plugins'],'后端',true);
 limitDetails(addons);
 const folders=[...counts.values()].sort((a,b)=>b.bytes-a.bytes);
 const host={fingerprintVersion:63,platform:process.platform,node:process.version,version:clean((await metadata(base,'package.json'))?.version)||'未知',git:await git};
 return {format:1,nest:release,at:new Date().toISOString(),host,folders,addons,issues};
}
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';

const marker='.migratory-instance.json';
const hash=x=>createHash('sha256').update(x).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const allowed=k=>mainDirs.has(k)||k==='.st-bainiaodata/storage-v1/records';
const safeName=s=>typeof s==='string'&&s.trim().length>0&&s.length<=48&&!/[\x00-\x1f]/.test(s);
class Notice extends Error{}
function requireThat(ok,msg='无效请求'){if(!ok)throw new Notice(msg);}
async function stat(p){
 try{return await fs.lstat(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function directory(parent,name,create=false){
 const dir=path.join(parent,name);
 if(create&&!(await stat(dir)))await fs.mkdir(dir,{mode:0o700});
 const st=await stat(dir);
 requireThat(!st||st.isDirectory(),'目录存在链接或同名文件，已停止');
 return dir;
}
async function readJson(p,max=65536){
 const st=await stat(p);
 if(!st)return null;
 requireThat(st.isFile()&&st.size<=max,'记录损坏或为链接');
 const v=JSON.parse(await fs.readFile(p,'utf8'));
 requireThat(v&&typeof v==='object','记录格式异常');
 return v;
}
async function atomic(p,obj){
 const tmp=p+'.'+randomUUID()+'.tmp';
 await fs.writeFile(tmp,JSON.stringify(obj),{flag:'wx',mode:0o600});
 await fs.rename(tmp,p);
}
async function safeFolder(input,create=false){
 requireThat(typeof input==='string'&&path.isAbsolute(input)&&!/^[/\\]{2}/.test(input)&&!input.includes('\0'),'请选择本机绝对路径');
 const dest=path.resolve(input),prefix=path.parse(dest).root;
 requireThat(dest!==prefix,'请选择专用文件夹');
 let p=prefix;
 for(const part of dest.slice(prefix.length).split(path.sep)){
  p=await directory(p,part,create);
  requireThat((await stat(p))?.isDirectory(),'找不到归巢目录，请检查磁盘');
 }
 return p;
}
async function manifest(dir,task){
 const files=[];
 async function walk(p){
  for(const name of (await fs.readdir(p)).sort()){
   const f=path.join(p,name),s=await stat(f);
   if(s.isDirectory())await walk(f);
   else{
    requireThat(s.isFile()&&s.nlink===1,'发现特殊文件，请手动检查');
    files.push([path.relative(dir,f),s.size,await digest(f,task)]);
   }
  }
 }
 await walk(dir);return hash(JSON.stringify(files));
}
async function relocate(root,loc,b){
 const {scope,vault,pointer,prior}=loc;
 requireThat(!driveState(scope).active&&!signal(scope).active,'请等待当前任务完成');
 requireThat(b.confirm===true&&!cryptoVault.uploading(scope),'请先完成导入并确认操作');
 cryptoVault.stop(scope);
 if(b.op==='storeClean'){
  requireThat(prior?.old&&prior.old!==vault&&await safeFolder(prior.old)===prior.old);
  requireThat(await manifest(prior.old)===prior.sum,'原目录已变化，保留原件');
  await fs.rm(prior.old,{recursive:true});
  await atomic(pointer,{dir:vault});return {ok:true};
 }
 requireThat(!prior?.old,'请先处理上次保留的旧目录');
 const requested=path.resolve(b.target||''),dest=path.join(requested,scope);
 const inside=(a,b)=>{const r=path.relative(a,b);return !r||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
 for(const dir of [vault,root,base,path.dirname(pointer)])requireThat(!inside(dir,dest)&&!inside(dest,dir),'不可与酒馆或原存储目录重叠');
 await safeFolder(b.target,true);
 requireThat(!await stat(dest),'目标已有同名目录');
 return localJob(scope,'迁移存储目录',requireThat,false,async task=>{
 task.label='核对';const sum=await manifest(vault,task);
 async function copy(src,to){
  for(const name of await fs.readdir(src)){
   await task.checkpoint();
   const file=path.join(src,name),out=path.join(to,name),s=await stat(file);
   if(s.isDirectory()){
    await fs.mkdir(out,{mode:0o700});
    await copy(file,out);
   }else{
    requireThat(s.isFile()&&s.nlink===1);
    await pipeline(createReadStream(file),meter(task),createWriteStream(out,{flags:'wx',mode:0o600}));
   }
  }
 }
 await fs.mkdir(dest,{mode:0o700});
 task.label='复制';task.total=task.done;task.done=0;
 await copy(vault,dest);
 task.label='复核';task.total*=2;task.done=0;
 requireThat(await manifest(dest,task)===sum&&await manifest(vault,task)===sum,'校验失败，保留原位置');
 await task.seal();
 await atomic(pointer,{dir:dest,old:vault,sum});return {dir:dest};
 });
}
function meter(task,sha){
 return async function* (source){
  for await(const part of source){
   await task.checkpoint();
   sha?.update(part);task.done+=part.length;yield part;
  }
 };
}
async function location(root,create=false){
 const home=await fs.realpath(os.homedir());
 const store=await directory(home,'.migratory-nest',create);
 requireThat(!store.startsWith(root+path.sep)&&root!==store&&!root.startsWith(store+path.sep),'快照目录与数据目录重叠');
 // Both the installation path and the authenticated user directory define the binding.
 const scope=hash(JSON.stringify([base,root])).slice(0,24);
 const pointer=path.join(store,scope+'.location'),prior=await readJson(pointer);
 const vault=prior?await safeFolder(prior.dir):await directory(store,scope,create);
 const pin=path.join(root,marker),local=path.join(vault,'device.json');
 const tag=await readJson(pin),saved=await readJson(local);
 const bound=tag&&uuid(tag.id)&&saved?.id===tag.id&&safeName(saved?.name);
 const device=bound?{state:'bound',name:saved.name,id:saved.id,keys:Array.isArray(saved.keys)?saved.keys.filter(allowed):[],saved:saved.saved===true}:
  {state:tag||saved?'changed':'new'};
 return {vault,pin,local,device,scope,pointer,prior};
}
async function bind(root,b){
 const {pin,local,device}=await location(root,true);
 requireThat(safeName(b.name),'请输入 1 至 48 个字符的设备名称');
 requireThat(device.state===b.state&&device.id===b.id,'身份已变更，请重新扫描');
 requireThat(device.state!=='changed'||b.replace===true,'疑似复制或移动，需确认新身份');
 const id=device.id||randomUUID();
 if(!device.id)await atomic(pin,{id});
 await atomic(local,{id,name:b.name.trim(),keys:device.keys||[],saved:device.saved===true});
 return (await location(root)).device;
}
async function list(root,keys){
 requireThat(Array.isArray(keys)&&keys.length&&keys.length<=64&&keys.every(allowed),'请选择开放的目录');
 const files=[];
 const r=await scan(root,f=>{if(keys.includes(f.key))files.push(f);});
 requireThat(!r.folders.some(f=>keys.includes(f.key)&&f.blocked),'检测到敏感文件或数据库，请重新扫描并排除此目录');
 requireThat(!r.issues.unreadable,'存在无法读取的项目，已暂停快照');
 requireThat(files.length&&keys.every(k=>files.some(f=>f.key===k)),'所选目录为空或已变化，请重新扫描');
 files.sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0);
 return files;
}
async function checked(root,rel){
 requireThat(typeof rel==='string'&&!rel.includes('\\')&&!rel.includes(':'));
 const parts=rel.split('/');
 let target=root;
 for(const [i,part] of parts.entries()){
  requireThat(part&&part!=='.'&&part!=='..');
  target=path.join(target,part);
  const st=await fs.lstat(target);
  requireThat(i===parts.length-1?st.isFile()&&st.nlink===1:st.isDirectory(),'发现链接或文件类型变化，已中止');
 }
 return target;
}
async function digest(file,task){
 const h=createHash('sha256');
 for await(const chunk of createReadStream(file)){
  if(task){await task.checkpoint();task.done+=chunk.length;}
  h.update(chunk);
 }
 return h.digest('hex');
}
async function inspect(root,keys){
 const files=await list(root,keys);
 const seen=new Set();let bytes=0,repeated=0,extra=0;
 for(const f of files){
  const p=await checked(root,f.rel);
  const sha=await digest(p);
  if(seen.has(sha)){repeated++;extra+=f.size;}
  seen.add(sha);bytes+=f.size;
  f.sha=sha;
 }
 return {files:files.length,bytes,repeated,extra,fingerprint:hash(JSON.stringify(files.map(f=>[f.rel,f.sha])))};
}
async function verify(dir,expected,task){
 const raw=await readJson(path.join(dir,'manifest.json'),128*1024*1024);
 requireThat(raw&&raw.id===expected&&Array.isArray(raw.files)&&raw.files.length>0&&raw.files.length<=500000,'快照清单不完整');
 const {checksum,...body}=raw;
 requireThat(hash(JSON.stringify(body))===checksum,'快照清单校验失败');
 if(task)Object.assign(task,{label:'复核',total:raw.bytes,done:0});
 for(const f of raw.files){
  const p=await checked(dir,'data/'+f.rel);
  requireThat((await fs.stat(p)).size===f.size&&await digest(p,task)===f.sha,'校验失败，快照内容已改变');
 }
 return {id:expected,at:raw.at,count:raw.files.length,bytes:raw.bytes};
}
async function snapshot(root,loc,b,task){
 const {vault,device}=loc;
 requireThat(device.state==='bound'&&b.id===device.id,'请先登记本机');
 const files=await list(root,b.keys);
 const bytes=files.reduce((n,f)=>n+f.size,0);
 requireThat(bytes===b.bytes&&files.length===b.count,'数量或大小已变，请重新扫描');
 const space=await fs.statfs(vault);
 requireThat(space.bavail*space.bsize>bytes+files.length*8192+64*1024*1024,'可用空间不足，需额外保留 64 MiB');
 const id=randomUUID(),temp=path.join(vault,'.partial-'+id),out=path.join(vault,id);
 await fs.mkdir(temp,{mode:0o700});
 try{
  task.total=bytes;task.label='复制';
  const records=[];
  for(const f of files){
   const src=await checked(root,f.rel),dest=path.join(temp,'data',f.rel);
   await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
   const sha=createHash('sha256'),stream=createReadStream(src);
   await pipeline(stream,meter(task,sha),createWriteStream(dest,{flags:'wx',mode:0o600}));
   records.push({...f,sha:sha.digest('hex')});
  }
  const manifest={id,at:new Date().toISOString(),bytes,files:records};
  await atomic(path.join(temp,'manifest.json'),{...manifest,checksum:hash(JSON.stringify(manifest))});
  const summary=await verify(temp,id,task);
  await task.seal();
  requireThat(JSON.stringify(files)===JSON.stringify(await list(root,b.keys)),'源数据发生变化，请空闲时重试');
  requireThat(!(await stat(out)),'目标快照已存在');
  await fs.rename(temp,out);
  return summary;
 }catch(e){await fs.rm(temp,{recursive:true,force:true});throw e;}
}
async function history(loc){
 const items=[];
 if(loc.device.state==='bound'){
  for(const id of await fs.readdir(loc.vault)){
   if(!uuid(id))continue;
   const st=await stat(path.join(loc.vault,id));
   if(st?.isDirectory())items.push({id,at:new Date(st.mtimeMs).toISOString()});
  }
 }
 return items.sort((a,b)=>b.at.localeCompare(a.at));
}
import {localJob,stopAll,signal,hint} from './time.mjs';
export async function exit(){stopAll();closeCloud();}
async function exclusive(fn){
 if(busy||chunkWorkers)return false;
 busy=true;try{await fn();return true;}finally{busy=false;}
}
const cryptoVault=vaultAPI({directory,stat,atomic,readJson,requireThat,Notice,list,checked,verify,allowed,blockedFile,safeName,exclusive,base,env:root=>envs.get(root)});
const envs=new Map();
let busy=false,chunkWorkers=0;
// Called only by the local child after the old process has exited.
export async function tail(job){
 const {root,scope,id,device,key,head}=job;
 const loc=await location(root);
 requireThat(loc.scope===scope&&loc.device.id===device&&key.length===32);
 const lock=path.join(loc.vault,'guard7.lock');
 const fd=await fs.open(lock,'wx',0o600);
 try{
  await fd.writeFile(String(process.pid));
  if(job.generation!==(await readJson(path.join(loc.vault,'guard7.json')))?.generation)return;
  const fresh=await scan(root);envs.set(root,{host:fresh.host,addons:fresh.addons});
  await cryptoVault.finish(root,loc,{id,key},head);
 }finally{await fd.close();await fs.unlink(lock);}
}

const generation=randomUUID(),tickets=new Map();
async function ready(loc){
 const file=path.join(loc.vault,'guard7.lock');
 if(await stat(file)){
  const pid=Number(await fs.readFile(file,'utf8'));
  requireThat(Number.isSafeInteger(pid)&&pid>0,'守巢正在准备收尾');
  try{process.kill(pid,0);requireThat(false,'守巢正在收尾，稍后再试');}
  catch(e){if(e.code!=='ESRCH')throw e;await fs.unlink(file);}
 }
 const pin=path.join(loc.vault,'guard7.json');
 if((await readJson(pin))?.generation!==generation)await atomic(pin,{generation});
 loc.generation=generation;
}
export async function init(router){
 router.post('/status',(req,res)=>{
  res.set('Cache-Control','no-store');
  if(req.user?.profile?.admin!==true)return res.status(403).json({error:'仅限酒馆管理员使用'});
  return res.json({version,protocol});
 });
 router.post('/progress',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   requireThat(req.user?.profile?.admin===true);
   const root=await fs.realpath(req.user.directories.root);
   requireThat(req.body?.token&&tickets.get(root)===req.body.token);
   const loc=await location(root);
   const out=cryptoVault.progress(loc);
   if(req.body?.watch42&&loc.device.state==='bound'&&req.body.id===loc.device.id&&
     (req.secure||['::ffff:127.0.0.1','::1','127.0.0.1'].includes(req.socket?.remoteAddress))){
    const {shelfControl,taskId}=req.body;
    const active=signal(loc.scope).active,cloud=background(loc.scope);
    const authorized=t=>t?.deviceOnly||cryptoVault.valid(loc.scope,req.body);
    if(shelfControl){
     const t=cloud?.id===taskId?cloud:active;
     requireThat(t&&authorized(t)&&t.id===taskId&&t?.transfer===true&&t.stage===2&&!t.cancelled);
     requireThat(['pause','resume','cancel'].includes(shelfControl));
     if(shelfControl==='cancel'){requireThat(!t.noCancel);t.cancelled=true;}
     else if(shelfControl==='pause')t.pausedAt||=Date.now();
     else if(t.pausedAt){t.pausedMs+=Date.now()-t.pausedAt;t.pausedAt=0;}
    }
    if(req.body.keepUpload||req.body.keepExport||[active,cloud].some(t=>t?.pausedAt&&
     [req.body.keepPause,req.body.keepCloud].includes(t.id)))cryptoVault.keep(loc.scope,req.body);
    for(const task of [active,cloud]){
     if(task?.pausedAt&&[req.body.keepPause,req.body.keepCloud].includes(task.id)&&authorized(task))task.keepAlive();
    }
    if(req.body.hint===true)hint(loc.scope);
    return res.json({...out,time:signal(loc.scope),cloud:driveState(loc.scope)});
   }
   res.json(out);
  }catch{res.status(403).json({error:'请重新扫描'});}
 });
 for(const op of ['vault','scan','bind','scope','fingerprint','snapshot','verify']){
  router.post('/'+op,async(req,res)=>{
   res.set('Cache-Control','no-store');
   if(req.user?.profile?.admin!==true)return res.status(403).json({error:'仅限酒馆管理员使用'});
   const chunk=op==='vault'&&(req.body?.op==='upload'&&req.body.parallel===true||req.body?.op==='exportPiece');
   if(busy||chunkWorkers>=(chunk?parallelism:1))return res.status(409).json({error:'已有任务进行中，请稍后再试'});
   if(chunk)chunkWorkers++;else busy=true;
   try{
    const b=req.body||{},root=await fs.realpath(req.user.directories.root);
    requireThat(root!==path.parse(root).root&&root!==path.resolve(base));
    const loc=await location(root);
    if(loc.device.state==='bound')await ready(loc);
    if(op==='scan'){
     const data=await scan(root);envs.set(root,{host:data.host,addons:data.addons});
     for(const f of data.folders)f.selectable=allowed(f.key)&&!f.blocked;
     const token=randomUUID();tickets.set(root,token);
     return res.json({...data,addons:data.addons.map(({entries,...addon})=>addon),alpha78:true,alpha77:true,alpha76:true,alpha75:true,alpha74:true,alpha73:true,alpha72:true,alpha7:true,alpha63:true,version,protocol,time4:true,time42:true,cloud5:true,cloud52:true,alpha6:true,alpha62:true,device:loc.device,history:await history(loc),scope:loc.scope,token});
    }
    requireThat(typeof b.token==='string'&&tickets.get(root)===b.token,'页面已过期，请重新扫描');
    if(op==='bind')return res.json(await bind(root,b));
    if(op==='fingerprint')return res.json(await inspect(root,b.keys));
    requireThat(loc.device.state==='bound'&&b.id===loc.device.id,'请重新确认设备身份');
    if(op==='vault'){
     requireThat(req.secure||['::ffff:127.0.0.1','::1','127.0.0.1'].includes(req.socket?.remoteAddress),'请通过本机或 HTTPS 使用加密仓库');
     if(b.op==='prepareUpdate'){
      requireThat(cryptoVault.valid(loc.scope,b)&&b.confirm===true&&process.platform==='win32'&&['::ffff:127.0.0.1','::1','127.0.0.1'].includes(req.socket?.remoteAddress),'仅限已解锁的 Windows 本机');
      requireThat(!driveState(loc.scope).active&&!signal(loc.scope).active,'请等待备份完成');
      try{(await import('./updater.mjs')).scheduleUpdate();}
      catch{requireThat(false,'请核对原生 BAT、跟踪分支和源码修改，或已有更新等待中。已保留文件。');}
      return res.json({waiting:true});
     }
     if(['storeMove','storeClean','storeInfo'].includes(b.op)){
      requireThat(cryptoVault.valid(loc.scope,b),'请先解锁仓库');
      if(b.op==='storeInfo')return res.json({dir:loc.vault,old:loc.prior?.old});
      requireThat(['::ffff:127.0.0.1','::1','127.0.0.1'].includes(req.socket?.remoteAddress),'请在本机迁移');
      const result=await relocate(root,loc,b);tickets.delete(root);return res.json(result);
     }
     if(b.op==='cloudShelf'&&['publish','scan','apply','plan'].includes(b.cmd)||['cloudApply','cloudPlan','timeBeaconCreate'].includes(b.op)||b.op==='cloudRelay'&&['release','publish','pull','preview','resolve','align'].includes(b.cmd)){
      const fresh=await scan(root);envs.set(root,{host:fresh.host,addons:fresh.addons});
     }
     const out=await cryptoVault.run(root,loc,b,res);
     if(out!==null)res.json(['timeCapture','timeRestore','timeMove'].includes(b.op)?{...out,task42:signal(loc.scope).last}:out);
     return;
    }
    if(op==='scope'){
     requireThat(Array.isArray(b.keys)&&b.keys.length<=64&&b.keys.every(allowed));
     await atomic(loc.local,{id:b.id,name:loc.device.name,keys:b.keys,saved:true});
     return res.json({ok:true});
    }
    if(op==='snapshot')return res.json(await localJob(loc.scope,'明文快照',requireThat,false,t=>snapshot(root,loc,b,t)));
    requireThat(uuid(b.snapshot));
    return res.json(await localJob(loc.scope,'复核快照',requireThat,false,async t=>verify(await directory(loc.vault,b.snapshot),b.snapshot,t)));
   }catch(e){if(res.headersSent)return res.destroy();res.status(400).json({error:e instanceof Notice?e.message:'操作未完成，请检查文件、权限和可用空间'});}
   finally{if(chunk)chunkWorkers--;else busy=false;}
  });
 }
}
