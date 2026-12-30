// Offline only. This module is never imported by the HTTP plugin.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import os from 'node:os';
import {backupChanges,plannedRepo,inspectGit,canonical} from './feathers.mjs';
const [planFile,user='default-user',mode='preview',bundle]=process.argv.slice(2);
const plan=JSON.parse(fs.readFileSync(planFile,'utf8'));
const rl=createInterface({input:process.stdin,output:process.stdout});
const ask=async s=>(await rl.question(s+' [yes/N] ')).trim()==='yes';
const main=process.cwd();
const rawGit=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath='+path.join(main,'.nest-disabled-'+randomUUID()),'-c','core.fsmonitor=false','-c','protocol.allow=never','-c','protocol.https.allow=always',...args],{cwd,encoding:'utf8',timeout:180000,maxBuffer:64*1024*1024});
const git=(...args)=>rawGit(...args).trim();
const name=s=>typeof s==='string'&&/^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(s)&&!/[. ]$/.test(s)&&!/^node_modules$/i.test(s);
const clean=s=>JSON.stringify(s);
const version=p=>JSON.parse(fs.readFileSync(path.join(p,'package.json'))).version;

function safe(base,parts,create=false){
 let p=base;
 for(const part of parts){
  assert(name(part));p=path.join(p,part);
  if(create&&!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});
  if(fs.existsSync(p))assert(fs.lstatSync(p).isDirectory()&&fs.realpathSync(p)===p,'拒绝路径链接');
 }
 return p;
}
function copy(src,dst){
 assert(fs.lstatSync(src).isDirectory());fs.mkdirSync(dst,{mode:0o700});
 for(const n of fs.readdirSync(src)){
  if(n.startsWith('.')||/^(node_modules|credentials.json|secrets.json|config.json|data|logs|backups)$|\.(pem|key|db|sqlite|p12)$/i.test(n))continue;
  assert(name(n),'不支持的文件名 '+clean(n));
  const a=path.join(src,n),b=path.join(dst,n),st=fs.lstatSync(a);
  if(st.isDirectory())copy(a,b);
  else{assert(st.isFile()&&st.nlink===1);fs.copyFileSync(a,b,fs.constants.COPYFILE_EXCL);}
 }
}
async function host(){
 const current=version(main);
 assert(/^\d+\.\d+\.\d+$/.test(current));
 if(plan.target==='source'&&current===plan.remote)return;
 assert(plan.target==='latest'||plan.target==='source'&&plan.eligible);
 const remote=git(main,'remote','get-url','origin');
 assert(/^https:\/\/github\.com\/SillyTavern\/SillyTavern(?:\.git)?\/?$/i.test(remote),'请手动检查酒馆来源');
 assert(git(main,'branch','--show-current')==='release','请手动处理非 release 分支');
 if(!await ask('更新酒馆 release？请先停服并备份'))throw Error('已取消');
 git(main,'fetch','origin','release');
 const ref=plan.target==='latest'?'FETCH_HEAD':plan.commit;
 assert(ref==='FETCH_HEAD'||/^[0-9a-f]{10,40}$/.test(ref));
 git(main,'merge-base','--is-ancestor',ref,'FETCH_HEAD');
 git(main,'merge-base','--is-ancestor','HEAD',ref);
 const next=JSON.parse(git(main,'show',ref+':package.json')).version;
 assert(/^\d+\.\d+\.\d+$/.test(next)&&next.localeCompare(current,'en',{numeric:true})>=0);
 if(plan.target==='source')assert(next===plan.remote);
 const saved=backupChanges(main,os.homedir(),rawGit);
 if(saved){
  console.log('源码差异已保存在',saved.folder,clean(saved.files));
  assert(saved.recognized&&plan.patch==='reapply','已保留本机修改，请手动检查。未知或暂存的改动不自动处理。');
  if(!await ask('暂存上述补丁并在更新后检查能否重放？保留 stash 和本地副本'))throw Error('已取消');
  const prev=git(main,'stash','list','-1','--format=%H');
  git(main,'stash','push','-m','Nest-'+randomUUID(),'--',...saved.files);
  assert(prev!==git(main,'stash','list','-1','--format=%H'),'未能暂存补丁，已停止');
 }
 try{
  assert(!git(main,'status','--porcelain','--untracked-files=no'),'仍有改动，已停止');
  git(main,'merge','--ff-only',ref);
 }finally{
  if(saved){
   const patch=path.join(saved.folder,'source.patch');
   try{
    git(main,'apply','--check',patch);
    git(main,'apply',patch);
    console.log('补丁已重放，请启动后检查柏宝库或美化效果。');
   }catch{throw Error('补丁无法直接重放。已保留 stash 和 '+patch+'，请核对后手动恢复或重新安装补丁。');}
  }
 }
 console.log('请按酒馆说明更新依赖后再启动。');
}
try{
 assert(plan.format==='nest6'&&['preview','export','apply'].includes(mode)&&name(user));
 assert(fs.existsSync('server.js')&&fs.existsSync('public'));
 const paths={'全局':['public','scripts','extensions','third-party'],'用户':['data',user,'extensions'],'后端':['plugins']};
 const box=bundle&&path.resolve(bundle);
 console.log('本机',version(main),'来源',clean(plan.remote),'计划',clean(plan.target));
 assert(['keep','match','ask'].includes(plan.policy)&&plan.diff.every(d=>['keep','match'].includes(d.action)),'请用 6.2 重新预览并导出齐羽计划');
 if(mode==='apply')await host();
 for(const d of plan.diff){
  const [scope,id,...tail]=d.id.split('/');
  assert(!tail.length&&name(id)&&Object.hasOwn(paths,scope));
  const parent=safe(main,paths[scope]),dest=safe(parent,[id]);
  const r=d.remote;
  const repo=plannedRepo(d);
  const direct=r&&(plan.strategy==='direct'||d.direct||!repo||!r.revision||r.state!=='clean'||d.local&&d.local.state!=='clean');
  const label=clean(d.id);
  console.log(label,!r?'本机独有':direct?'单独复制':clean(repo)+' '+clean(r.revision));
  if(mode==='preview'||plan.strategy==='config')continue;
  if(mode==='export'){
   if(!direct||!d.consent)continue;
   assert(box&&fs.realpathSync(box)===box&&!box.startsWith(main+path.sep)&&box!==main);
   if(await ask('导出 '+label+' 的代码？请检查私密内容，仅通过可信渠道传送'))copy(dest,path.join(safe(box,[scope],true),id));
   continue;
  }
  if(r&&scope!=='后端'){
   const other=safe(main,paths[scope==='用户'?'全局':'用户']);
   assert(!fs.existsSync(other)||!fs.readdirSync(other).some(n=>n.normalize('NFC').toLowerCase()===id.normalize('NFC').toLowerCase()),'另一安装范围已存在同名扩展，已停止 '+label);
  }
  assert(Boolean(d.local)===fs.existsSync(dest),'扩展目录已变化，请重新比较');
  if(d.local){
   const now=await inspectGit(dest);
   assert(now.branch===d.local.branch&&now.state===d.local.state&&now.revision===d.local.revision&&now.source===canonical(d.local.source),'扩展状态已变化，请重新比较');
  }
  if(!r){
   console.log('保留本机独有扩展',label);
   continue;
  }
  if(direct&&!d.consent){console.log('未单独授权，跳过');continue;}
  if(direct&&d.local?.source&&!await ask('直接传输仅安装文件，原 Git 仓库留在隐藏备份中。仍要继续？'))continue;
  if(!await ask('仅信任已审查的代码。安装 '+label+' 并备份旧目录？'))continue;
  safe(main,paths[scope],true);
  const temp=path.join(parent,'.stage-'+randomUUID()),old=path.join(parent,'.nest-'+randomUUID());
  try{
  if(direct){assert(box&&fs.realpathSync(box)===box);copy(safe(box,[scope,id]),temp);}
  else{
   assert(repo&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(r.revision));
   const branch=d.local?.branch??r.branch;
   assert(branch&&branch!=='nest-aligned'&&!branch.startsWith('-'),'请先在齐羽手动选择真实的远程分支');
   git(parent,'check-ref-format','--branch',branch);
   git(parent,'clone','--no-checkout','--single-branch','--branch',branch,...(plan.target==='latest'?['--depth','1']:[]),'--','https://'+repo+'.git',temp);
   const ref=plan.target==='latest'?'HEAD':r.revision;
   let sha;
   try{sha=git(temp,'rev-parse','--verify',ref+'^{commit}');}
   catch{
    const other=canonical(r.source);
    if(ref==='HEAD'||repo===other||!await ask('本机来源没有指定提交。从 '+other+' 取回该提交并保留本机 origin？'))throw Error('无法取得目标提交，原扩展已保留');
    git(temp,'fetch','--no-tags','https://'+other+'.git',ref);
    sha=git(temp,'rev-parse','--verify',ref+'^{commit}');
   }
   assert(git(temp,'rev-parse','refs/remotes/origin/'+branch)===sha,'远端分支已变化，请重新扫描');
   git(temp,'checkout',branch);
  }
  assert(fs.lstatSync(path.join(temp,scope==='后端'?'package.json':'manifest.json')).isFile());
  }catch(e){fs.rmSync(temp,{force:true,recursive:true});throw e;}
  if(fs.existsSync(dest))fs.renameSync(dest,old);
  try{fs.renameSync(temp,dest);}catch(e){if(fs.existsSync(old))fs.renameSync(old,dest);throw e;}
 }
}finally{rl.close();}
