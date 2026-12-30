import assert from 'node:assert/strict';
import {readWindow,transferMap,digest} from './drive.mjs';
import {setTimeout as wait} from 'node:timers/promises';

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
