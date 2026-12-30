import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {relay,scriptRows,putScript,decide} from './relay.mjs';
import {digest} from './drive.mjs';
const files=new Map(),id=randomUUID;
const d={
 async list(parent){return [...files.values()].filter(x=>x.parent===parent);},
 async folder(name){const key=id();files.set(key,{id:key,name});return key;},
 async put(parent,name,raw,key=id()){const f={parent,name,id:key,raw,sha256Checksum:digest(raw)};files.set(key,f);return f;},
 async get(key){if(!files.has(key))throw Error('drive404');return files.get(key).raw;},
 async request(url,o){
  if(url.includes('generateIds'))return Response.json({ids:[id()]});
  const [,meta,data]=o.body.toString().split(/\r\n--[^\r]+\r\nContent-Type: application\/octet-stream\r\n\r\n|\r\n\r\n/);
  const {id:key,parents,name}=JSON.parse(meta);
  if(files.has(key))throw Error('drive409');
  const f=await this.put(parents[0],name,Buffer.from(data.split('\r\n--')[0]),key);
  return Response.json({id:key,sha256Checksum:f.sha256Checksum});
 }
};
const vault=id(),a=id(),b=id(),c=id(),members=[a,b,c],settings={members,preset:{name:'test',keys:['chats']},addons:[]};
let t=1000000;
function client(me){
 const db={};let head;
 return async(cmd,more={})=>{
  const state=await relay({d,me,db,vault,clock:()=>t,commit:async()=>{},valid:k=>k==='chats',request:{cmd,head,...more},
   seal:x=>Buffer.from(JSON.stringify(x)),open:x=>JSON.parse(x),
   transfer:async(row,cmd,fence)=>{await fence();return {device:me,point:id(),revision:row.revision};}});
  head=state.head;return state;
 };
}
const A=client(a),B=client(b),C=client(c);
await A('create',{settings});for(const f of [B,C]){await f();await f('join',{confirm:true});}
const both=await Promise.allSettled([A('enter'),B('enter')]);
assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
const [win,lose]=both[0].status==='fulfilled'?[A,B]:[B,A];
await lose();await lose('enter');assert.equal((await win()).ready,false);
await assert.rejects(win('release'));await lose('withdraw');assert((await win()).ready);
await win('release');await C();await C('enter');await C();
await lose();await lose('enter');await lose();t+=179999;await lose();
await assert.rejects(lose('take',{confirm:true}));t+=1;await assert.rejects(lose('take'));
assert((await lose('take',{confirm:true})).review);
await assert.rejects(C('publish'));await C();await assert.rejects(C('release'));
assert.throws(()=>decide({settings,owner:a,waiting:[b]},b,'take',{confirm:true,wait:0}));
const obj={extension_settings:{tavern_helper:{script:{scripts:[{id:'one',type:'script',content:'keep'}]}}}};
putScript(obj,'two',{script:{id:'two',type:'script'},folder:{id:'dir',type:'folder'}});
assert.equal(scriptRows(obj).get('one').script.content,'keep');assert.equal(scriptRows(obj).get('two').folder.id,'dir');
console.log('PASS simultaneous claims, double lock, withdrawal, three devices, manual takeover only, stale writer blocked, script selection');
// A vanished waiter cannot lock out the holder forever.
files.clear();
const P=client(a),Q=client(b),R=client(c);
await P('create',{settings});
for(const f of [Q,R]){await f();await f('join',{confirm:true});}
await P('enter');await Q();await Q('enter');await Q();await P();
const kick=()=>P('dismiss',{expired:[b],confirm:true});
t+=179999;await assert.rejects(kick);
t++;assert.deepEqual((await P()).stale,[b]);
await Q();await assert.rejects(kick);
t+=180000;await assert.rejects(P('dismiss',{expired:[b]}));
assert((await kick()).ready);
assert((await Q()).joined);
await P('release');
await P('configure',{settings:{...settings,members:[a,c]}});
assert(!(await Q()).joined);
for(const cmd of ['publish','release','pull','resolve'])await assert.rejects(Q(cmd),/不在接力组/);
console.log('PASS stale waiter timeout, heartbeat recovery, explicit dismissal, removed peer rejection');
