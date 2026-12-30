// Only an audited stock launcher. The request has no executable/path arguments.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const self=fileURLToPath(import.meta.url),base=path.resolve(path.dirname(self),'../..');
let pending;
export function checkedLauncher(dir=base){
 const git=(...args)=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:dir,timeout:8000,windowsHide:true,encoding:'utf8'}).trim();
 const file=path.join(dir,'UpdateAndStart.bat');
 if(!fs.lstatSync(file).isFile()||/[&|%<>^!()]/.test(dir))throw Error('path');
 const bytes=Buffer.from(fs.readFileSync(file,'utf8').replaceAll('\r\n','\n'));
 const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
 const branch=git('branch','--show-current');
 if(blob!=='b142a14054e7d68824185005dbac8e293fec29e3'||
  !['release','staging'].includes(branch)||git('rev-parse','--abbrev-ref','@{u}')!=='origin/'+branch||
  !/^https:\/\/github\.com\/SillyTavern\/SillyTavern(?:\.git)?\/?$/i.test(git('remote','get-url','origin'))||
  git('status','--porcelain','--untracked-files=no'))throw Error('modified');
 return file;
}
export function scheduleUpdate(){
 if(process.platform!=='win32'||pending)throw Error('platform');
 checkedLauncher();
 const worker=spawn(process.execPath,[self,'--wait',String(process.pid)],{cwd:base,detached:true,stdio:'ignore',windowsHide:true});
 worker.on('error',()=>{pending=null;});worker.on('exit',()=>{pending=null;});
 if(!worker.pid)throw Error('launch');
 worker.unref();pending=worker;
}
if(process.argv[1]===self&&process.platform==='win32'&&process.argv[2]==='--wait'){
 const pid=Number(process.argv[3]),end=Date.now()+600000;
 const tick=setInterval(()=>{
  if(Date.now()>end){clearInterval(tick);return;}
  try{process.kill(pid,0);}catch(e){
   clearInterval(tick);if(e.code!=='ESRCH')return;
   checkedLauncher();
   const child=spawn(path.join(process.env.SystemRoot,'System32','cmd.exe'),['/d','/c','UpdateAndStart.bat'],{cwd:base,detached:true,stdio:'ignore',windowsHide:false});
   child.unref();
  }
 },1500);
}
