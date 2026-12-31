// Slow only the first checkpoint per phase in the temporary plugin copy.
// The HTTP handlers, control checks, pause loop and all I/O stay real.
const fs=require('node:fs'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
module.exports=function instrument(plugin,request){
 if(!process.env.NEST_PAUSE)return;
 const path=plugin+'/drive.mjs',src=fs.readFileSync(path,'utf8');
 const point='async function checkpoint(){';
 assert(src.includes(point));
 fs.writeFileSync(path,src.replace(point,point+'\n  if(task.transfer)await globalThis.probeNest(task);'));
 const seen=new Set();
 globalThis.probeNest=async task=>{
  const key=[task.source,task.mode,task.label||task.direction,task.unit].filter(Boolean).join('/');
  if(seen.has(key))return;
  seen.add(key);
  const control=cmd=>request('progress',{watch42:true,taskId:task.id,shelfControl:cmd});
  const read=async()=>{
   const p=await request('progress',{watch42:true,keepPause:task.id});
   return p.cloud.transferTask?.id===task.id?p.cloud.transferTask:p.time.active;
  };
  try{
   const a=await read();
   assert.equal(a.id,task.id);
   assert.equal((await request('progress',{watch42:true,taskId:'stale',shelfControl:'resume'},403)).error,'请重新扫描');
   if(!task.deviceOnly)await request('progress',{watch42:true,taskId:task.id,shelfControl:'pause',handle:'wrong'},403);
   if(task.noCancel)await request('progress',{watch42:true,taskId:task.id,shelfControl:'cancel'},403);
   await control('pause');
   const at=(await read()).pausedAt;assert(at);
   await control('pause');
   assert.equal((await read()).pausedAt,at);
   // Return to the real checkpoint. Only the timer can wake this task.
   setTimeout(async()=>{
    try{
     const held=await read();
     assert.equal(held.id,task.id);assert(held.pausedAt);
     await control('resume');
     assert(!task.pausedAt);
     console.log('RESUME',key);
    }catch(e){console.error(e);process.exit(1);}
   },140);
  }catch(e){console.error(key,e);process.exit(1);}
 };
};
