// One detached helper per active relay. Only the inherited IPC pipe carries
// the in-memory session. Never put an unlock secret on disk, argv or in env.
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const children=new Map();
export function cancelGuard(scope){
 const old=children.get(scope);if(!old)return;
 children.delete(scope);old.kill();
}
export function guard(scope,job){
 const old=children.get(scope);
 if(old?.connected){old.send(job,()=>{});return;}
 const child=fork(fileURLToPath(import.meta.url),['--watch-parent'],{
  detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],serialization:'advanced'
 });
 children.set(scope,child);
 const forget=()=>{if(children.get(scope)===child)children.delete(scope);};
 child.on('error',forget);child.once('exit',forget);
 child.send(job,()=>{});child.unref();child.channel?.unref();
}
if(process.argv[1]===fileURLToPath(import.meta.url)&&process.argv[2]==='--watch-parent'&&process.send){
 let last;
 process.on('message',job=>{last?.key?.fill(0);last=job;});
 process.once('disconnect',async()=>{
  if(!last)process.exit(0);
  setTimeout(()=>process.exit(2),180000).unref();
  try{
   await new Promise(r=>setTimeout(r,1500));
   const nest=await import('./index.mjs');
   await nest.tail(last);
   await nest.exit();
  }catch{process.exitCode=1;}
  finally{last.key.fill(0);process.exit(process.exitCode||0);}
 });
}
