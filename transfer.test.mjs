import assert from 'node:assert/strict';
import {readWindow,transferMap,digest,receiveObject} from './drive.mjs';
import {setTimeout as wait} from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const refs=Array.from({length:37},(_,i)=>({id:'item-'+i,pack:digest(Buffer.from('item-'+i))}));
let active=0,peak=0,calls=0;
async function fetchObject(id){
 calls++;peak=Math.max(peak,++active);
 try{await wait(id.endsWith('1')?8:2);return Buffer.from(id);}
 finally{active--;}
}
const drive={get:fetchObject};
const parts=refs.flatMap(r=>[r,r,r]);
parts.push(refs[0],refs[1]);
const pool=readWindow(drive,parts,{received:0});
for(const ref of parts)assert.equal((await pool.get(ref)).toString(),ref.id);
await pool.close();
assert.equal(active,0);assert.equal(peak,8);assert.equal(calls,39);
const bad=readWindow(drive,[refs[0],{...refs[1],pack:'bad'},...refs.slice(2)]);
await assert.rejects(async()=>{for(const ref of refs)await bad.get(ref);});
await bad.close();assert.equal(active,0);
peak=0;
const bytes=await transferMap(refs,r=>fetchObject(r.id));
assert.deepEqual(bytes.map(x=>x.toString()),refs.map(x=>x.id));
assert.equal(peak,8);assert.equal(active,0);
await assert.rejects(transferMap(refs,async r=>{
 if(r.id==='item-7')throw Error('interrupted');
 return fetchObject(r.id);
}));
assert.equal(active,0);
console.log('PASS eight workers, bounded prefetch, ordered responses, pack reuse, corruption rejection and error drain');

// A lost in-memory window must be replaceable by just the vault directory and
// authenticated Drive manifest. Recheck cached ciphertext before reusing it.
const cacheDir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'nest-transfer-')));
try{
 const payload=Buffer.from('synthetic encrypted bytes');
 const stored={id:'first-object',pack:digest(payload)};
 const session=()=>({cacheDir,direction:'receive',received:0,reused:0});
 let fetches=0;
 const first={account:'account1',get:async()=>{
  if(++fetches===1)throw Error('drive503');
  return payload;
 }};
 const read=(t,d=first,r=stored)=>receiveObject(d,r,t,1048576);
 const job=session();
 assert.deepEqual(await read(job),payload);
 assert.equal(job.retries,1);assert.equal(job.received,payload.length);
 const after=session();
 assert.deepEqual(await read(after),payload);
 assert.equal(fetches,2);assert.equal(after.received,0);assert.equal(after.reused,payload.length);
 const [name]=(await fs.readdir(cacheDir,{recursive:true})).filter(f=>f.endsWith('.part'));
 const cached=path.join(cacheDir,name);
 assert.deepEqual(await fs.readFile(cached),payload);
 await fs.writeFile(cached,Buffer.alloc(payload.length));
 assert.deepEqual(await read(session()),payload);
 assert.equal(fetches,3,'corrupt cache must be redownloaded');
 assert.deepEqual(await read(session(),{...first,account:'account2'}),payload);
 assert.equal(fetches,4,'cache must stay scoped to its Drive account');
 const invalid={...stored,pack:digest(Buffer.from('new manifest'))};
 await assert.rejects(read(session(),first,invalid));
 assert.equal(fetches,5,'failed integrity check must not be retried');
 await after.clearDownloads();
 await assert.rejects(fs.stat(cached),{code:'ENOENT'});
 const cancelled=session();
 cancelled.checkpoint=async()=>{throw Error('cancelled');};
 await assert.rejects(read(cancelled),/cancelled/);
 assert.equal(fetches,5);
 console.log('PASS restart reuse, corrupted ciphertext repair, account isolation, network retry, cancellation and cleanup');
}finally{await fs.rm(cacheDir,{recursive:true,force:true});}

// A resumable Drive upload must not start another range while paused, even
// after a transient error. A completed range cannot be transmitted twice.
{
 const {Drive,pausable}=await import('./drive.mjs');
 const t=pausable({transfer:true,stage:2},assert);
 const data=Buffer.alloc(1048576+13,7),ranges=[];
 const remote=new Drive(async(url,o)=>{
  if(!o.body.length||o.method==='POST')return new Response(null,{headers:{location:'https://www.googleapis.com/upload/drive/v3/files?id=offline'}});
  ranges.push(o.headers['Content-Range']);
  if(ranges.length===1){
   t.pausedAt=Date.now();
   return new Response(null,{status:308,headers:{range:'bytes=0-1048575'}});
  }
  return Response.json({id:'remote1',sha256Checksum:digest(data)});
 });
 const pending=remote.put('parent','fixture',data,undefined,t);
 await wait(220);assert.equal(ranges.length,1);assert(t.pausedAt);
 t.pausedAt=0;await pending;
 assert.deepEqual(ranges,['bytes 0-1048575/1048589','bytes 1048576-1048588/1048589']);
 t.pausedAt=Date.now();const sealing=t.seal();await wait(130);
 assert(t.transfer);t.pausedAt=0;await sealing;assert(!t.transfer);
 const stale=pausable({pausedAt:Date.now()-601000},assert);
 await assert.rejects(stale.checkpoint(),/离线/);
 console.log('PASS pause between Drive PUT ranges, no replay, last-chunk commit guard and orphan timeout');
}
