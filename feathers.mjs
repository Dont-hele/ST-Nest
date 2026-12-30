import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';

// Only these public hosts are eligible for unattended URL construction.
export function origin(raw=''){
 const m=raw.trim().match(/^(?:(?:https?|git|ssh):\/\/(?:[^/?#\s]*@)?|git@)(github\.com|gitlab\.com|gitee\.com|codeberg\.org)[/:]([\w.-]+(?:\/[\w.-]+)+)\/?$/i);
 if(!m)return '';
 const repo=m[2].replace(/\.git$/i,'');
 if(repo.split('/').some(s=>!s||/^\.+$/.test(s)))return '';
 return m[1].toLowerCase()+'/'+repo;
}
export function canonical(s=''){
 return origin('https://'+(s.split('/').length===2?'github.com/':'')+s);
}
const run=(cwd,...args)=>promisify(execFile)('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false',...args],{cwd,timeout:6000,maxBuffer:4194304,windowsHide:true}).then(r=>r.stdout.trim());
export async function inspectGit(dir,command=run){
 const result={source:'',revision:'',dirty:null,state:'unknown'};
 try{
  const dot=await fs.promises.lstat(path.join(dir,'.git'));
  if(!dot.isDirectory()&&!dot.isFile())return {...result,state:'broken',reason:'Git 元数据异常'};
 }catch(e){return e.code==='ENOENT'?{...result,state:'none',reason:'无 Git 目录'}:{...result,reason:'无法读取 Git 目录'};}
 for(let i=0;i<2;i++){
  try{
   const sha=await command(dir,'rev-parse','--show-prefix','HEAD');
   if(!/^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha))return {...result,state:'broken',reason:'无有效提交'};
   result.revision=sha;
   result.branch=await command(dir,'branch','--show-current');
   const changes=await command(dir,'status','--porcelain','--untracked-files=normal');
   result.dirty=!!changes;result.state=changes?'dirty':'clean';
   try{result.source=origin(await command(dir,'config','--local','--get','remote.origin.url'));}
   catch{}
   if(!result.source)result.reason='无可用的 origin 或平台未支持';
   return result;
  }catch(e){
   const broken=/not a git repository|bad object|bad revision|unknown revision|corrupt|bad config/i.test(e.stderr||'');
   if(i)return {...result,state:broken?'broken':'unknown',reason:broken?'仓库异常或没有提交':e.killed?'检测超时':e.code==='ENOENT'?'未找到 Git':'无法检查 Git 状态，请检查权限后重扫'};
  }
 }
}
const known=new Map([
["public/css/loader.css", ["ce58912de3b25a559a7526dc241aea9e503c989f7b54eae1bf0b577b191eb489", "启动美化 · 隐藏标志"]],
["public/index.html", ["1ca7abc7b54adc16c5fe1bbc0fa6c98eab609410792281ddf6e853ac17bb87b4", "柏宝库桥接"]],
["public/scripts/extensions/regex/engine.js", ["d9e20829c9b8c35147f964e5d4b8e36033253078a1533364d77b4b1d10d180f1", "柏宝库桥接"]],
["public/scripts/openai.js", ["c9c88acbb594dceabd34a40999b4902c7d3418c41f84d3e909582cc9159410c1", "柏宝库桥接"]],
["public/scripts/power-user.js", ["5faa5436e218a194bb228512bafaf441ca38015164d0b71b72b769ac7df7edc9", "柏宝库桥接"]],
["public/scripts/world-info.js", ["876891249760ab49e0da7c12e99c729f78c034943e2ad2075e4f2f5b4dcf137b", "柏宝库桥接"]]
]);
export function classify(diff){
 const hit=new Map();
 for(const block of diff.split(/^diff --git /m)){
  const file=block.match(/^\+\+\+ b\/(.+)$/m)?.[1]?.trim();
  if(!file)continue;
  const lines=block.slice(block.indexOf('@@ ')).split(/\r?\n/).filter(l=>/^[+-]/.test(l));
  const stamp=createHash('sha256').update(lines.join('\n')).digest('hex');
  const item=known.get(file);
  const exact=item&&item[0]===stamp&&!/^((old|new) mode|rename |copy )/m.test(block);
  hit.set(file,exact?item[1]:/baibaoku .*bridge:start/.test(lines.join('\n'))?'含柏宝库标记 · 需核对':'未知修改');
 }
 return hit;
}

export function plannedRepo(d){
 const own=canonical(d.local?.source),other=canonical(d.remote?.source);
 if(!other||d.action==='ask'||(d.local&&!own))return '';
 return d.action==='match'?other:own||other;
}
export function backupChanges(cwd,home,git){
 const dirty=git(cwd,'status','--porcelain','--untracked-files=no');
 if(!dirty)return;
 const base=path.join(home,'.migratory-nest','patches');
 fs.mkdirSync(base,{recursive:true,mode:0o700});
 const folder=fs.mkdtempSync(path.join(base,Date.now()+'-'));
 const save=(name,text)=>fs.writeFileSync(path.join(folder,name),text,{mode:0o600,flag:'wx'});
 const args=['diff','--no-textconv','--no-ext-diff','--binary','--full-index','--no-color','--src-prefix=a/','--dst-prefix=b/'];
 const diff=git(cwd,...args,'HEAD');
 const staged=git(cwd,...args,'--cached','HEAD');
 const work=git(cwd,...args);
 save('source.patch',diff);
 save('index.patch',staged);
 save('work.patch',work);
 const labels=classify(diff);
 const files=dirty.trimEnd().split('\n').map(l=>l.slice(3));
 const recognized=!staged&&files.every(f=>/^(柏宝库桥接|启动美化)/.test(labels.get(f)||''))&&dirty.trimEnd().split('\n').every(l=>/^ M /.test(l));
 save('info.json',JSON.stringify({commit:git(cwd,'rev-parse','HEAD').trim(),files,labels:Object.fromEntries(labels)},null,2));
 return {folder,recognized,files};
}
