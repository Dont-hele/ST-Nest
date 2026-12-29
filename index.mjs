import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
export const info={id:'nest',name:'归巢 · Nest',description:'候鸟本地只读环境调查'};
const base=fileURLToPath(new URL('../../',import.meta.url));
const release='0.1.0-alpha.1';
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
async function scan(root){
 const counts=new Map(),issues={links:0,unreadable:0,special:0},addons=[];
 let seen=0;
 async function walk(dir,parts){
  let list;
  try{list=await fs.readdir(dir,{withFileTypes:true});}catch{if(!parts.length)throw Error('root');issues.unreadable++;return;}
  for(const entry of list){
   if(++seen>500000||parts.length>100)throw Error('limit');
   const p=path.join(dir,entry.name);
   if(entry.isSymbolicLink()){issues.links++;continue;}
   if(entry.isDirectory()){await walk(p,[...parts,entry.name]);continue;}
   if(!entry.isFile()){issues.special++;continue;}
   let st;
   try{st=await fs.lstat(p);}catch{issues.unreadable++;continue;}
   if(!st.isFile()){issues.special++;continue;}
   let key=parts[0]||'根目录文件';
   if(key==='baibaoku')key+='/'+(parts[1]||'根目录文件');
   if(key==='.st-bainiaodata')key+='/'+(parts.slice(1,3).join('/')||'根目录文件');
   const item=counts.get(key)||{key,category:category(key),files:0,bytes:0};
   item.files++;item.bytes+=st.size;counts.set(key,item);
  }
 }
 async function inventory(parent,scope,server=false){
  let dir=parent[0];
  for(const name of parent.slice(1)){
   dir=path.join(dir,name);
   try{const st=await fs.lstat(dir);if(!st.isDirectory()){issues.links++;return;}}catch(e){if(e.code!=='ENOENT')issues.unreadable++;return;}
  }
  for(const ent of await fs.readdir(dir,{withFileTypes:true})){
   if(ent.name.startsWith('.')||ent.name==='node_modules')continue;
   if(ent.isSymbolicLink()){if(scope!=='用户')issues.links++;continue;}
   if(ent.isDirectory()){
    const target=path.join(dir,ent.name);
    const meta=await metadata(target,server?'package.json':'manifest.json');
    addons.push({scope,id:ent.name,version:clean(meta?.version)||'未知'});
   }else if(server&&ent.isFile()&&/\.m?js$/i.test(ent.name))addons.push({scope,id:ent.name,version:'未知'});
  }
 }
 const git=gitInfo();
 await walk(root,[]);
 await inventory([root,'extensions'],'用户');
 await inventory([base,'public','scripts','extensions','third-party'],'全局');
 await inventory([base,'plugins'],'后端',true);
 const folders=[...counts.values()].sort((a,b)=>b.bytes-a.bytes);
 const host={platform:process.platform,node:process.version,version:clean((await metadata(base,'package.json'))?.version)||'未知',git:await git};
 return {format:1,nest:release,at:new Date().toISOString(),host,folders,addons,issues};
}
let busy=false;
export async function init(router){
 router.post('/scan',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(req.user?.profile?.admin!==true)return res.status(403).json({error:'仅限酒馆管理员使用'});
  const root=req.user?.directories?.root;
  if(!root||typeof root!=='string')return res.status(422).json({error:'无法识别当前用户数据目录'});
  if(busy)return res.status(409).json({error:'已有扫描进行中，请稍后再试'});
  busy=true;
  try{
   const dir=await fs.realpath(root);
   if(dir===path.parse(dir).root||dir===path.resolve(base))throw Error('root');
   res.json(await scan(dir));
  }catch(e){res.status(500).json({error:e.message==='limit'?'目录层数或条目数超出限制':'扫描未完成，请检查目录和读取权限'});}
  finally{busy=false;}
 });
}
