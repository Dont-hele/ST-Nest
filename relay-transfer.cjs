// Exercise the live relay handlers using the in-process Drive from cloud.test.cjs.
// Let both workers finish in-flight requests while paused, then cancel before
// the immutable head / extension installation is committed. Retry without I/O.
const assert=require('node:assert/strict');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
module.exports=async function interruptedRelay({Drive,files,request,method,abort,retry,verify}){
 const original=Drive.prototype[method],upload=method==='put';
 const progress=async args=>request('progress',{watch42:true,...args});
 let release,count=0;
 const barrier=new Promise(resolve=>release=resolve);
 Drive.prototype[method]=async function(...params){
  const name=upload?params[1]:files.get(params[0])?.name;
  if(name?.startsWith('bundle77-')){count++;await barrier;}
  return original.apply(this,params);
 };
 let task;
 try{
  const interrupted=abort();
  for(let i=0;i<500&&count<2;i++)await wait(20);
  assert.equal(count,2);
  task=(await progress()).data.time.active;
  assert(task?.transfer);
  assert.equal(task.direction,upload?'send':'receive');
  assert.equal((await progress({taskId:task.id,shelfControl:'pause'})).code,200);
  release();
  await wait(240);
  assert((await progress()).data.time.active?.pausedAt);
  assert.equal((await progress({taskId:task.id,shelfControl:'cancel'})).code,200);
  await interrupted;
  await verify();
  const result=await retry();
  assert.equal(count,2,'did not reuse both encrypted bundles');
  console.log('PASS relay '+method+' paused, cancelled before commit, reused both bundles');
  return result;
 }finally{
  release();
  if(task)await progress({taskId:task.id,shelfControl:'cancel'});
  Drive.prototype[method]=original;
 }
};
