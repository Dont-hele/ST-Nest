import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {gzipSync,gunzipSync} from 'node:zlib';
import {transferMap} from './drive.mjs';
import {addonHash} from './fingerprint.mjs';
import {canonical,inspectGit} from './feathers.mjs';

const ensure=(test,msg='齐羽文件或路径校验失败')=>{if(!test)throw Error(msg);};
const fold=s=>s.normalize('NFC').toLowerCase();
const front=s=>['用户','全局'].includes(s);
export const key=a=>(front(a.scope)?'前端':a.scope)+'/'+fold(a.id);
export const logical=s=>key({scope:s.split('/')[0],id:s.slice(s.indexOf('/')+1)});
export function selected(env,ids){
 const targets=new Set(ids.map(logical));
 return env.addons.filter(a=>targets.has(key(a)));
}
export function uniqueSource(env,ids){
 const items=selected(env,ids);
 for(const id of ids){
  const copies=items.filter(a=>key(a)===logical(id));
  ensure(copies.length===1,copies.length?'来源存在重复扩展，请先核对 '+id:'请先安装并检查 '+id);
  ensure(copies[0].code,'无法校验扩展 '+id);
 }
 return items;
}
const part=n=>typeof n==='string'&&n.length>0&&n.length<=200&&!/^[. ]|[. ]$|[<>:"/\\|?*\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n);
const skip=n=>n.startsWith('.')||/^(node_modules|logs|data|backups)$/i.test(n);
const secret=n=>/^(?:secrets?|credentials?|tokens?|passwords?|private[-_]?key|cookies?)(?:[._-]|$)|\.(?:key|pem|p12|pfx|jks|sqlite3?|db|kdbx)$/i.test(n);
const stat=async p=>fs.lstat(p).catch(e=>{if(e.code!=='ENOENT')throw e;});
async function location({root,base},a,create=false){
 ensure(part(a.id)&&!skip(a.id)&&(front(a.scope)||a.scope==='后端'));
 let parent=a.scope==='用户'?root:base;
 const dirs=a.scope==='用户'?['extensions']:a.scope==='全局'?['public','scripts','extensions','third-party']:['plugins'];
 for(const n of dirs){
  parent=path.join(parent,n);
  if(create&&!await stat(parent))await fs.mkdir(parent);
  const st=await stat(parent);
  if(!st&&!create)return null;
  ensure(st?.isDirectory(),'扩展父目录异常');
 }
 const dest=path.join(parent,a.id),st=await stat(dest);
 ensure(!st||st.isDirectory(),'扩展路径存在链接或文件 '+a.id);
 return dest;
}
const max=48*1024*1024;
export async function pack(ctx,a){
 ensure(front(a.scope),'仅允许加密直传前端扩展');
 const dir=await location(ctx,a),files=[];let size=0;
 async function walk(p,rel=[]){
  for(const n of await fs.readdir(p)){
   await ctx.task?.checkpoint?.();
   if(skip(n))continue;
   ensure(part(n)&&!secret(n),'扩展含敏感或不兼容文件，已停止直传 '+a.id);
   const dest=path.join(p,n),st=await fs.lstat(dest),names=[...rel,n];
   ensure(names.length<=32);
   if(st.isDirectory())await walk(dest,names);
   else{
    ensure(st.isFile()&&st.nlink===1&&(size+=st.size)<=max&&files.length<10000,'扩展过大或含链接 '+a.id);
    files.push([names,(await fs.readFile(dest)).toString('base64')]);
   }
  }
 }
 await walk(dir);
 ensure((await addonHash(dir)).code===a.code,'打包时扩展已变化');
 const raw=Buffer.from(JSON.stringify(files));ensure(raw.length<=72*1024*1024);
 return gzipSync(raw);
}
async function unpack(dir,bytes,task){
 const rows=JSON.parse(gunzipSync(bytes,{maxOutputLength:72*1024*1024}));
 ensure(Array.isArray(rows)&&rows.length<=10000);
 const seen=new Set();let size=0;
 for(const [names,raw] of rows){
  await task?.checkpoint?.();
  ensure(Array.isArray(names)&&names.length&&names.length<=32&&names.every(n=>part(n)&&!skip(n)&&!secret(n))&&typeof raw==='string');
  const id=fold(names.join('/'));ensure(!seen.has(id));seen.add(id);
  const p=path.join(dir,...names),buf=Buffer.from(raw,'base64');
  ensure((size+=buf.length)<=max);
  await fs.mkdir(path.dirname(p),{recursive:true});
  await fs.writeFile(p,buf,{flag:'wx'});
 }
}
const git=async(cwd,...args)=>(await promisify(execFile)('git',['-c','core.hooksPath='+path.join(cwd,'.git','disabled-hooks'),'-c','protocol.file.allow=never',...args],{cwd,timeout:90000,windowsHide:true,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout.trim();
export async function cloneExact(dir,a,run=git){
 const repo=canonical(a.source),branch=a.branch;
 ensure(repo&&repo===a.source&&a.state==='clean'&&typeof branch==='string'&&/^[\w][\w./-]*$/.test(branch)&&/^[a-f0-9]{40}$/.test(a.revision),'请核对仓库、提交和分支');
 await run(dir,'check-ref-format','--branch',branch);
 await run(dir,'clone','--no-checkout','--single-branch','--branch',branch,'--','https://'+repo+'.git','.');
 await run(dir,'merge-base','--is-ancestor',a.revision,'refs/remotes/origin/'+branch);
 await run(dir,'checkout','-B',branch,a.revision);
 ensure(await run(dir,'rev-parse','HEAD')===a.revision);
}
async function verify(ctx,a){
 const dest=await location(ctx,a);
 ensure(dest&&(await stat(dest))?.isDirectory()&&a.code&&(await addonHash(dest)).code===a.code,'本机内容已改变，请重新扫描 '+a.id);
 const meta=await inspectGit(dest);
 ensure(meta.state===a.state&&meta.revision===a.revision&&meta.branch===a.branch&&meta.source===a.source,'仓库已变化，请重新扫描 '+a.id);
 return dest;
}
async function absent(ctx,a){
 for(const scope of front(a.scope)?['用户','全局']:['后端']){
  const dest=await location(ctx,{...a,scope});
  if(dest)ensure(!(await fs.readdir(path.dirname(dest))).some(n=>fold(n)===fold(a.id)),'另一目录已安装，请重新扫描 '+a.id);
 }
}
export async function alignBatch(ctx,rows,read,fence,clone=cloneExact){
 ensure(rows.length&&rows.length<=512,'没有可对齐的项目或数量超限');
 const staged=[],done=[],seen=new Set(),homes=new Map();
 async function work(a){
  const root=a.scope==='用户'?ctx.root:ctx.base;
  if(!homes.has(root))homes.set(root,await fs.mkdtemp(path.join(root,'.nest-qiyu-')));
  return homes.get(root);
 }
 try{
  for(const x of rows){
   const a=x.remote,l=x.local;
   ensure(a&&a.code&&part(a.id)&&!seen.has(key(a))&&(!l||key(l)===key(a)),'缺少来源或存在重名扩展');
   seen.add(key(a));
   ensure(!/^ST-Nest$/i.test(a.id)||front(a.scope),'归巢本身请先独立更新');
   if(x.duplicate){
    ensure(x.duplicate.scope==='用户'&&l?.scope==='全局'&&l.code===x.duplicate.code&&l.code===a.code&&l.id===x.duplicate.id,'两个目录的副本不一致，请人工核对 '+a.id);
    await verify(ctx,l);
    const dest=await verify(ctx,x.duplicate);
    staged.push({dest,old:path.join(await work(x.duplicate),'copy-'+staged.length),x});continue;
   }
   if(l){
    ensure(fold(l.id)===fold(a.id),'扩展目录名称不匹配');
    ensure(['none','clean'].includes(l.state),'本机有修改或 Git 异常，请先核对 '+l.id);
    await verify(ctx,l);
   }else await absent(ctx,a);
   const dest=await location(ctx,l||a,true),home=await work(l||a);
   const temp=path.join(home,'new-'+staged.length),old=l&&path.join(home,'old-'+staged.length);
   await fs.mkdir(temp);
   const item={x,dest,temp,old,moves:[]};staged.push(item);
  }
  const task=ctx.task;
  await transferMap(staged.filter(it=>!it.x.duplicate),async({x,temp})=>{
   await task?.checkpoint?.();
   const a=x.remote;
   if(x.method==='direct'){
    ensure(front(a.scope)&&x.bundle,'没有可校验的加密代码包 '+a.id);
    await unpack(temp,await read(x),task);
   }else{
    try{await clone(temp,a);}catch{throw Error('无法获取指定分支和提交，请核对网络和仓库 '+a.id);}
   }
   await task?.checkpoint?.();
   const manifest=front(a.scope)?'manifest.json':'package.json';
   ensure((await addonHash(temp)).code===a.code,'代码指纹不匹配，停止安装 '+a.id);
   const meta=JSON.parse((await fs.readFile(path.join(temp,manifest),'utf8')).replace(/^\uFEFF/,''));
   ensure(meta&&typeof meta==='object'&&!Array.isArray(meta));
   if(task)task.done++;
  });
  if(task){
   do{await task.checkpoint?.();}while(task.pausedAt&&!task.cancelled);
   if(task.cancelled)throw Error('已取消传输');
   task.transfer=false;task.stage=4;
  }
  await fence();
  for(const it of staged){
   const {x,dest,old,temp}=it;
   if(x.duplicate)await verify(ctx,x.local);
   if(old){
    await verify(ctx,x.duplicate||x.local);
    if(!x.duplicate&&front(x.local.scope)){
     const other=await location(ctx,{...x.local,scope:x.local.scope==='用户'?'全局':'用户'});
     ensure(!other||!(await fs.readdir(path.dirname(other))).some(n=>fold(n)===fold(x.local.id)),'另一目录出现同名扩展，请重新核对');
    }
   }else await absent(ctx,x.remote);
   if(old)await fs.rename(dest,old);
   done.push(it);
   if(temp){
    ensure((await addonHash(temp)).code===x.remote.code,'暂存目录已变化，取消本次对齐');
    // Transfer the original live entries, not an earlier copy. Open handles
    // continue to refer to the active data after the swap.
    if(old)for(const name of await fs.readdir(old)){
     if(!skip(name)||name==='.git')continue;
     const src=path.join(old,name),to=path.join(temp,name);
     if(await stat(to)){
      ensure(!/^(data|logs|backups)$/i.test(name),'新版本包含同名数据目录，请手动核对');
      continue;
     }
     ensure(!(await fs.lstat(src)).isSymbolicLink(),'本机扩展含链接，请手动核对');
     await fs.rename(src,to);it.moves.push(name);
     await fs.cp(to,src,{recursive:true,verbatimSymlinks:true});
    }
    await fs.rename(temp,dest);it.installed=true;
   }
  }
  await fence();
  return {count:done.length,backups:done.filter(i=>i.old).map(i=>({id:i.x.id,path:i.old})),restart:done.some(i=>i.x.remote.scope==='后端')};
 }catch(e){
  let failed=false;
  for(const it of done.reverse()){
   try{
    if(it.installed)await fs.rename(it.dest,it.temp);
    for(const name of it.moves||[]){
     const src=path.join(it.old,name);
     if(await stat(src))await fs.rename(src,path.join(path.dirname(it.old),'snapshot-'+done.indexOf(it)+'-'+it.moves.indexOf(name)));
     await fs.rename(path.join(it.temp,name),src);
    }
    if(it.old)await fs.rename(it.old,it.dest);
   }catch{failed=true;}
  }
  if(failed){
   for(const it of staged)it.keep=true;
   throw Error('回退未完成，请保留备份 '+[...homes.values()].join(' '));
  }
  throw e;
 }finally{
  for(const it of staged)if(it.temp&&!it.keep)await fs.rm(it.temp,{recursive:true,force:true}).catch(()=>{});
  for(const dir of homes.values())await fs.rmdir(dir).catch(()=>{});
 }
}
