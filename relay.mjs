// A decision is an immutable Drive file. All contenders MUST use the same
// preallocated child id. A mutable head cache is never authority to write.
import {validId,digest} from './drive.mjs';
import {randomUUID} from 'node:crypto';
const api='https://www.googleapis.com/drive/v3/files';
const upload='https://www.googleapis.com/upload/drive/v3/files';
const check=(v,m='接力记录异常，已暂停')=>{if(!v)throw Error(m);};
const delay=180000;
const json=x=>Buffer.from(JSON.stringify(x));
export async function allocate(d){
 const id=(await (await d.request(api+'/generateIds?count=1&space=drive')).json()).ids?.[0];
 check(validId(id));return id;
}
export async function once(d,parent,id,name,bytes){
 check(validId(id)&&validId(parent));
 const boundary='nest'+randomUUID();
 const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+
 JSON.stringify({id,name,parents:[parent]})+'\r\n--'+boundary+'\r\nContent-Type: application/octet-stream\r\n\r\n'),bytes,Buffer.from('\r\n--'+boundary+'--\r\n')]);
 const out=await d.request(upload+'?uploadType=multipart&fields=id,sha256Checksum',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body});
 const meta=await out.json();
 check(meta.id===id&&meta.sha256Checksum===digest(bytes));
}
export function ledger(d,folder,first,seal,open){
 check(validId(first)&&validId(folder));
 async function read(id){
  const row=open(await d.get(id,4*1024**2),folder+'/'+id);
  check(row.id===id&&validId(row.next)&&row.next!==id&&row.v===7&&Number.isSafeInteger(row.n));
  return row;
 }
 async function latest(start=first){
  let row=await read(start);
  for(;;){
   let next;
   try{next=await read(row.next);}catch(e){if(e.message==='drive404')return row;throw e;}
   check(next.parent===row.id&&next.n===row.n+1);
   row=next;
  }
 }
 async function append(old,data){
  const id=old?.next||first,n=(old?.n||0)+1;
  const row={...data,v:7,id,n,parent:old?.id||null,next:await allocate(d)};
  const bytes=seal(row,folder+'/'+id);check(bytes.length<4*1024**2);
  try{await once(d,folder,id,'turn-'+n,bytes);}
  catch(e){if(e.message==='drive409')throw Error('另一台设备已抢先操作，请重新检查');throw e;}
  check(digest(await d.get(id,4*1024**2))===digest(bytes));
  return row;
 }
 return {latest,append};
}
const strings=(xs,limit=512)=>Array.isArray(xs)&&xs.every(x=>typeof x==='string'&&x.length&&x.length<=limit)&&new Set(xs).size===xs.length;
export function config(input,me,valid){
 const {members,preset,addons,scripts=[]}=input;
 check(strings(members)&&members.includes(me)&&members.every(x=>/^[0-9a-f-]{36}$/.test(x)),'请勾选本机与已登记的接力设备');
 check(preset?.name?.trim()&&preset.name.length<=48&&strings(preset.keys)&&preset.keys.length&&preset.keys.length<=48&&preset.keys.every(valid),'请选择有效的迁移预设');
 check(!preset.keys.includes('@extensions'),'请移除整组扩展设置，避免覆盖本机配置');
 check(strings(addons)&&strings(scripts)&&scripts.every(id=>/^[\w-]{1,128}$/.test(id)));
 check(!preset.keys.some(x=>/^@(script|enabled):/.test(x)));
 return {members,preset:{name:preset.name,keys:preset.keys.slice().sort()},addons,scripts,start:input.start!==false,live:input.live!==false};
}
export function decide(old,me,cmd,{wait=0,confirm=false,ref,settings,expired=[]}={}){
 const s=structuredClone(old);
 check(s.settings.members.includes(me),'本机未加入接力');
 const own=s.owner===me;
 if(cmd==='enter'){
  if(!s.owner){
   check(!s.republish||s.ref?.device===me,'同步范围已变，等待原设备重新发布');
   s.owner=me;s.epoch=randomUUID();
  }
  else if(!own&&!s.waiting.includes(me))s.waiting.push(me);
 }else if(cmd==='withdraw'){
  check(!own&&s.waiting.includes(me));s.waiting=s.waiting.filter(x=>x!==me);
 }else if(cmd==='dismiss'){
  check(own&&confirm===true&&expired.length&&expired.every(id=>s.waiting.includes(id)),'只能手动移除持续失联的等待设备');
  s.waiting=s.waiting.filter(id=>!expired.includes(id));
 }else if(cmd==='take'){
  check(!own&&s.owner&&s.waiting.includes(me)&&confirm===true&&wait>=delay,'请等待原设备离线满三分钟并人工确认');
  s.waiting=s.waiting.filter(x=>x!==me);s.owner=me;s.epoch=randomUUID();s.review=true;
 }else if(cmd==='configure'){
  check(!s.owner&&!s.waiting.length,'请先结束接力再修改配置');
  if(s.ref){
   check(settings.members.includes(s.ref.device),'请先交接给保留设备，再移除来源设备');
   if(JSON.stringify([s.settings.preset.keys,s.settings.scripts,s.settings.addons])!==JSON.stringify([settings.preset.keys,settings.scripts,settings.addons]))s.republish=true;
  }
  s.settings=settings;s.revision++;
  if(s.ref)s.ref.revision=s.revision;
 }else if(cmd==='release'||cmd==='publish'){
  check(own&&!s.waiting.length&&ref?.device===me&&ref?.point&&ref.revision===s.revision,'接力已暂停，不能发布');
  s.ref=ref;s.review=false;s.republish=false;
  if(cmd==='release'){s.owner=null;s.epoch=null;}
 }else throw Error('未知操作');
 return s;
}
export async function relay({d,seal,open,db,commit,me,vault,valid,request,transfer,clock=Date.now}){
 const {cmd='status'}=request;
 const name='Nest7-'+vault+'-';
 const roots=(await d.list()).filter(f=>f.name.startsWith(name));
 check(roots.length<=1,'发现多个接力组，请暂停并核对');
 let root=roots[0],local=db.relay7;
 if(cmd==='create'){
  check(!root&&!local,'已有接力组，请刷新后加入');
  const settings=config(request.settings,me,valid);
  const first=await allocate(d),folder=await d.folder(name+first);
  const log=ledger(d,folder,first,seal,open);
  const row=await log.append(null,{settings,owner:null,waiting:[],epoch:null,revision:1,ref:null});
  root={id:folder,name:name+first};
  db.relay7=local={folder,head:row.id};await commit();
 }
 if(!root){check(cmd==='status','接力组不存在，请重新读取');check(!local,'找不到原接力组，禁止自动重建');return {available:false};}
 const folder=root.id;
 check(!local||local.folder===folder,'接力组身份变化，请检查云端');
 const log=ledger(d,folder,root.name.slice(name.length),seal,open);
 let row=await log.latest(local?.head);
 const member=row.settings.members.includes(me);
 const view=()=>({available:true,joined:!!local&&member,member,owner:row.owner,waiting:row.waiting,settings:row.settings,head:row.id,ref:row.ref,revision:row.revision,review:!!row.review});
 if(!local){
  if(cmd!=='join'){check(cmd==='status','请先加入接力组');return view();}
  check(member&&request.confirm===true&&request.head===row.id,'请确认最新配置');
  db.relay7=local={folder,head:row.id};await commit();
 }
 if(!member){
  if(local.preset){delete local.preset;await commit();}
  check(cmd==='status','本机不在接力组中，请重新读取');
  return view();
 }
 if(JSON.stringify(local.preset)!==JSON.stringify(row.settings.preset)){
  local.preset=row.settings.preset;await commit();
 }
 if(cmd!=='status'&&cmd!=='create'&&cmd!=='join')check(request.head===row.id,'云端状态有变化，请刷新后重试');
 if(local.pending?.point&&local.pending.point===row.ref?.point){
  const {basis,present,point}=local.pending;
  db.bases={...db.bases,[basis]:present};local.applied=point;delete local.pending;await commit();
 }
 if(row.id!==local.head){
  if(row.owner===me&&row.epoch===local.claim)local.epoch=row.epoch;
  local.head=row.id;delete local.loss;await commit();
 }
 const own=row.owner===me;
 const fence=async()=>{
  const live=await log.latest(row.id);
  check(live.id===row.id&&live.owner===me&&local.epoch===live.epoch&&!live.waiting.length,'占用已变化，请暂停并重新核验');
 };
 let wait=0,pulse;const stale=[];
 if(row.owner){
  const files=await d.list(folder);
  const pulses=files.filter(x=>x.name==='alive-'+row.epoch);
  // Observe each queued peer separately. A new ledger head resets the observation.
  if(row.waiting.length){
   const prefix='waiting-'+row.id+'-';
   if(row.waiting.includes(me)){
    const name=prefix+me,prior=files.find(f=>f.name===name);
    if(!prior||clock()-(local.waitPulse||0)>=25000){
     await d.put(folder,name,seal({nonce:randomUUID()},folder+'/waiting'),prior?.id);
     local.waitPulse=clock();await commit();
    }
   }else if(own&&local.epoch===row.epoch){
    const old=local.observations||[],seen=[];
    for(const id of row.waiting){
     const stamp=files.find(f=>f.name===prefix+id)?.sha256Checksum||'absent';
     const record=old.find(i=>i.head===row.id&&i.id===id&&i.stamp===stamp)||{head:row.id,id,stamp,at:clock()};
     seen.push(record);
     if(clock()-record.at>=delay)stale.push(id);
    }
    if(JSON.stringify(old)!==JSON.stringify(seen)){local.observations=seen;await commit();}
   }
  }
  check(pulses.length<=1);
  if(own&&local.epoch===row.epoch){
   const epoch=row.epoch;
   let pulseId=pulses[0]?.id;
   pulse=async()=>{
    const out=await d.put(folder,'alive-'+epoch,seal({at:clock(),nonce:randomUUID()},folder+'/pulse'),pulseId);
    pulseId=out.id;
   };
   if(!pulses.length||clock()-(local.last||0)>25000){
    await pulse();
    local.last=clock();await commit();
   }
  }else if(!own){
   const stamp=row.epoch+':'+(pulses[0]?.sha256Checksum||'none');
   if(local.loss?.stamp!==stamp){local.loss={stamp,at:clock()};await commit();}
   wait=Math.max(0,clock()-local.loss.at);
  }
 }
 // A long or paused transfer owns the request lock and blocks ordinary
 // status heartbeats. Renew this epoch only; the ledger remains authoritative.
 async function withHeartbeat(){
  let pending;
  const timer=setInterval(()=>{
   if(pending||!pulse)return;
   pending=pulse().catch(()=>{}).finally(()=>{pending=null;});
  },30000);
  timer.unref();
  try{return await transfer(row,cmd,fence);}
  finally{clearInterval(timer);await pending;}
 }
 let result={};
 if(cmd==='align'||cmd==='pull'||cmd==='preview'||cmd==='resolve'){
  await fence();check(row.ref,'还没有交接数据');
  result=await withHeartbeat();
 }else if(!['status','create','join'].includes(cmd)){
  let ref,settings;
  if(cmd==='release'||cmd==='publish'){
   await fence();ref=await withHeartbeat();await fence();
   if(ref.unchanged)return {...view(),ready:true,unchanged:true};
   if(ref.blocked)return {...view(),ready:true,deletion:ref};
   const {basis,present,...small}=ref;
   local.pending={basis,present,point:ref.point};await commit();ref=small;
  }
  if(cmd==='configure')settings=config(request.settings,me,valid);
  const expired=cmd==='dismiss'?request.expired:[];
  if(cmd==='dismiss')check(local.epoch===row.epoch&&Array.isArray(expired)&&expired.length&&expired.every(id=>stale.includes(id)),'等待设备已恢复或失联未满三分钟');
  const state=decide(row,me,cmd,{wait,confirm:request.confirm,ref,settings,expired});
  if(cmd==='enter'&&own)check(local.epoch===row.epoch,'本机占用凭证已失效');
  if(JSON.stringify(state)!==JSON.stringify(row)){
   if(state.owner===me&&state.epoch!==local.epoch){local.claim=state.epoch;await commit();}
   row=await log.append(row,state);local.head=row.id;
   if(local.pending?.point&&local.pending.point===row.ref?.point){
    const {basis,present,point}=local.pending;
    db.bases={...db.bases,[basis]:present};local.applied=point;delete local.pending;
   }
   if(row.owner===me)local.epoch=row.epoch;
   else delete local.epoch;
   delete local.loss;await commit();
  }
 }
 return {...view(),wait,stale:stale.filter(id=>row.waiting.includes(id)),ready:row.owner===me&&local.epoch===row.epoch&&!row.waiting.length,...result};
}

// A script is projected by stable ID. Never serialize an unselected sibling.
export function scriptRows(source){
 const tree=source?.extension_settings?.tavern_helper?.script?.scripts??[];
 check(Array.isArray(tree),'酒馆助手脚本格式未知');
 const rows=new Map(),folders=new Set();
 for(const node of tree){
  const group=node.type==='folder';
  if(group){check(node.id&&!folders.has(node.id));folders.add(node.id);}
  for(const s of group?node.scripts:[node]){
   check(s.type==='script'&&typeof s.id==='string'&&/^[\w-]{1,128}$/.test(s.id)&&!rows.has(s.id),'脚本缺少唯一 ID');
   const {scripts,...folder}=node;
   rows.set(s.id,{script:s,folder:group?folder:null});
  }
 }
 return rows;
}
export function putScript(source,id,value){
 const cfg=source.extension_settings??={};
 const helper=cfg.tavern_helper??={};
 const group=helper.script??={};
 const tree=group.scripts??=[];
 check(Array.isArray(tree),'酒馆助手脚本结构异常');
 const old=scriptRows(source).get(id);
 if(value)check(value.script.id===id&&value.script.type==='script'&&(!value.folder||value.folder.type==='folder'&&value.folder.id&&!value.folder.scripts));
 if(value?.folder){
  const i=tree.findIndex(x=>x.type==='folder'&&x.id===value.folder.id);
  if(i>=0)tree[i]={...value.folder,scripts:tree[i].scripts};
 }
 const list=f=>f?tree.find(x=>x.type==='folder'&&x.id===f.id)?.scripts:tree;
 if(old&&value&&old.folder?.id===value.folder?.id){
  const peers=list(old.folder);peers[peers.indexOf(old.script)]=value.script;
 }else{
  if(old){const peers=list(old.folder);peers.splice(peers.indexOf(old.script),1);}
  if(value){
   let dest=list(value.folder);
   if(!dest){dest=[];tree.push({...value.folder,scripts:dest});}
   dest.push(value.script);
  }
 }
}
