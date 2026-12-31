import {shelf} from './library.mjs';
import {alignBatch,pack,uniqueSource,key as identity,logical} from './qiyu.mjs';
import {relay} from './relay.mjs';
import {pausable,readWindow,receiveObject,retryTransfer,transferMap,parallelism,driveAPI,validId,digest,shutdown} from './drive.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const jobs=new Map(),now=()=>Date.now(),day=86400000;
const json=x=>Buffer.from(JSON.stringify(x));
const namePattern=/^Nest5-([a-f0-9-]{36})-([a-f0-9-]{36})$/;
const hex=/^[a-f0-9]{64}$/;
const packMax=1024*1024;
const lanes={eco:1,balanced:4,fast:parallelism};
const speedOf=cfg=>cfg.lanes76&&Object.hasOwn(lanes,cfg.speed)?cfg.speed:'fast';
function metrics(j){
 const rate=j.started&&j.sent?Math.round(j.sent*1000/Math.max(1,now()-j.started)):0;
 const left=Math.max(0,j.planned-j.sent-j.reusedBytes);
 return {speed:speedOf(j.cfg),paused:!!j.cfg.hold,cancelled:!!j.cfg.cancelled,phase:j.phase,rate:j.active?rate:0,
  eta:j.active&&rate&&left?Math.ceil(left/rate):null,reused:j.reused||0,sent:j.sent||0,
  retryIn:j.error&&j.cfg.mode!=='manual'?Math.max(0,Math.ceil((j.retry-now())/1000)):0};
}
// Check once more after each await. Never acknowledge a new pause after
// control passes to an atomic index commit, directory swap or ledger write.
async function beforeCommit(task){
 if(!task)return;
 do{await task.checkpoint?.();}while(task.pausedAt&&!task.cancelled);
 if(task.cancelled)throw Error('已取消传输');
 task.transfer=false;task.stage=3;
}
const title='index.nest5';
const err=e=>e.message==='auth'?'请检查账号或重新授权':e.message==='integrity'?'云端校验失败':e.message==='drive403'?'请检查 Drive 空间和授权范围':'连接中断或数据异常，待重试';
const stamp=(item,db)=>[item.id,!!item.pin,!!item.favorite,db.seen[item.rel]?.deleted||0].join(':');
const items=db=>db.items.filter(i=>!i.fromDrive);
const pending=j=>[
 ...items(j.db).filter(i=>!j.acks.has(stamp(i,j.db))),
 ...(j.db.beacons||[]).filter(p=>!j.acks.has('point:'+p.id)).map(p=>({rel:'航标 · '+(p.name||'自动'),at:p.at,size:p.files.reduce((n,i)=>n+i.size,0)}))
];
export function background(scope){return jobs.get(scope)?.transferTask;}
export function status(scope){
 const j=jobs.get(scope);
 if(!j)return {enabled:false};
 const q=pending(j);
 return {enabled:true,transferTask:j.transferTask,...metrics(j),devices:j.devices,mode:j.cfg.mode,policy:j.cfg.policy,days:j.cfg.days,minutes:j.cfg.minutes,active:j.active,done:j.done,total:j.total,error:j.error,at:j.at,pending:q.length,bytes:q.reduce((n,i)=>n+i.size,0),approval:j.approval||0};
}
export function stop(scope){
 const j=jobs.get(scope);
 if(j){clearInterval(j.timer);j.closed=true;j.key.fill(0);j.blockKey.fill(0);jobs.delete(scope);}
}
export function closeCloud(){for(const k of jobs.keys())stop(k);shutdown();}
export function protectedItem(scope,i,db){
 const j=jobs.get(scope);
 return !!db.cloud&&!i.fromDrive&&(!j||!j.acks.has(stamp(i,db)));
}
export function update(scope,db,dir){
 const j=jobs.get(scope);if(!j||j.closed||!db.cloud)return;
 const mark=digest(json([db.opts.cloudDays,db.cloud.policy,db.cloud.days,db.beacons?.map(p=>p.id),items(db).map(i=>stamp(i,db))]));
 j.db=db;j.dir=dir;
 if(j.mark!==mark){j.mark=mark;j.changed=now();j.first||=j.changed;}
}
export function due(j,t){
 if(j.relayBusy||j.cfg.hold||j.retry>t||j.active||j.closed||j.pause>t)return false;
 if(j.cfg.mode==='manual'&&!j.force)return false;
 if(!j.first)return !!j.maintenance&&t>=j.maintenance;
 return j.force||j.cfg.mode==='instant'||j.cfg.mode==='interval'&&t-j.first>=j.cfg.minutes*60000||
  j.cfg.mode==='smart'&&(t-j.changed>=30000||t-j.first>=300000||pending(j).some(i=>i.pin));
}
export function cloudAPI(deps){
 const {readJson,atomic,requireThat:ok,encode,decode,header,open,idOK,stat}=deps;
 const drive=driveAPI(deps);
 const alive=j=>{if(j.closed)throw Error('closed');};
 const keyFor=(key,id)=>Buffer.from(crypto.hkdfSync('sha256',key,Buffer.from(id),'nest/cloud5',32));
 async function index(d,folder,key,listed){
  ok(validId(folder.id)&&namePattern.test(folder.name));
  const rows=listed||await d.list(folder.id),matches=rows.filter(f=>f.name===title);
  ok(matches.length===1,'索引缺失或重复，请先检查 Drive');
  const raw=await d.get(matches[0].id,96*1024**2);
  const doc=JSON.parse(raw);
  ok([5,52,6].includes(doc.v)&&doc.h?.id===folder.name.split('-').slice(1,6).join('-'));
  const read=k=>{
   const m=JSON.parse(decode(k,Buffer.from(doc.payload,'base64'),folder.name+JSON.stringify(doc.h)));
   ok(m.v===doc.v&&Array.isArray(m.items)&&m.device.id===folder.name.slice(-36));
   return m;
  };
  return {rows,id:matches[0].id,doc,read,meta:key?read(key):null};
 }
 async function list(d){return (await d.list()).filter(f=>namePattern.test(f.name));}
 async function choose(d,id){const f=(await list(d)).find(f=>f.id===id);ok(f,'没有找到备份');return f;}
 async function pre(loc,b,top){
  switch(b.op){
   case 'driveBegin':return drive.begin(loc,b);
   case 'driveStatus':return {...status(loc.scope),connected:!!(await drive.saved(loc)),standard:!!process.env.NEST_GOOGLE_CLIENT_ID};
   case 'driveDisconnect':stop(loc.scope);await drive.disconnect(loc);return {ok:true};
   case 'driveList':{
    const d=await drive.connect(loc);
    const folders=(await list(d)).map(({id,name})=>({id,name}));
    if(b.shelves)for(const f of await d.list())if(/^Nest74-[a-f0-9-]{36}-[pu]-/.test(f.name))folders.push({id:f.id,name:f.name,shelf:true,at:f.modifiedTime});
    return {folders};
   }
   case 'driveJoin':{
    const d=await drive.connect(loc);
    let x;
    if(b.shelf){
     const f=(await d.list()).find(f=>f.id===b.remote&&f.name.startsWith('Nest74-'));
     ok(f,'未找到资料库');
     const row=(await d.list(f.id)).find(r=>r.name==='join');
     ok(row,'缺少找回信息');
     const doc=JSON.parse(await d.get(row.id,65536));
     ok(f.name.startsWith('Nest74-'+doc.h.id+'-'));
     x={doc,read:key=>decode(key,Buffer.from(doc.proof,'base64'),f.id+JSON.stringify(doc.h))};
    }else x=await index(d,await choose(d,b.remote));
    const conf=header(x.doc.h);
    ok(idOK(conf.id)&&!b.ticket);
    const {key}=await open(conf,{password:b.password,recovery:b.recovery});
    const k=keyFor(key,conf.id);
    try{
     x.read(k);
     const folder=path.join(top,conf.id);
     ok(!await stat(folder),'本机已有同编号仓库，请直接解锁后查看云端历史');
     await fs.mkdir(folder,{mode:0o700});await atomic(path.join(folder,'key.json'),conf);
     return {id:conf.id};
    }finally{key.fill(0);k.fill(0);}
   }
  }
 }
 async function arm(loc,folder,s,db,dir,env){
  stop(loc.scope);if(!db.cloud)return;
  const key=keyFor(s.key,s.id),file=path.join(folder,'drive-state5');
  const cfg=db.cloud;
  let state={};
  try{const data=await readJson(file,64*1024**2);if(data)state=JSON.parse(decode(key,Buffer.from(data.body,'base64'),'receipt5'));}catch{}
  if(state.account!==cfg.account||state.device!==loc.device.id)state={};
  const j={blockKey:Buffer.from(crypto.hkdfSync("sha256",s.key,Buffer.from(s.id),"nest/time4",32)),loc,folder,id:s.id,device:loc.device,env:env||cfg.env,key,cfg,file,acks:new Set(state.acks||[]),remote:state.remote,at:state.at,
   active:false,closed:false,retry:0,attempts:0,done:0,total:0};
  jobs.set(loc.scope,j);update(loc.scope,db,dir);
  if(!pending(j).length&&state.at&&state.mark===j.mark&&state.header===digest(json(header(await readJson(path.join(folder,'key.json')))))){j.first=0;j.maintenance=now()+3600000;}
  j.timer=setInterval(()=>{if(due(j,now()))void run(j);},2000);j.timer.unref();
 }
 async function run(j,confirm=false,task){
  if(j.active||j.closed||j.cfg.hold)return;
  if(!task){
   task=j.transferTask=pausable({id:crypto.randomUUID(),source:'云端备份',started:now(),transfer:true,
    stage:2,direction:'send',noCancel:true,done:0,total:0},ok,()=>{
     alive(j);if(j.cfg.hold)throw Error('paused');
    });
  }
  j.retry=0;
  Object.assign(j,{started:0,sent:0,reused:0,reusedBytes:0,planned:0,phase:'scan'});
  j.active=true;j.done=j.total=0;j.error='';j.approval=0;
  try{
   const {cfg,loc}=j;
   if((await readJson(loc.pin))?.id!==j.device.id||(await readJson(loc.local))?.id!==j.device.id)throw Error('binding');
   const d=await drive.connect(loc,cfg.account);alive(j);
   await task.checkpoint();
   const name='Nest5-'+j.id+'-'+j.device.id;
   const all=await list(d),folders=all.filter(x=>x.name===name);
   j.devices=all.filter(x=>x.name.startsWith('Nest5-'+j.id+'-')&&x.name!==name).map(x=>x.name.slice(-36));
   ok(folders.length<2&&(!j.remote||folders[0]?.id===j.remote));
   await task.checkpoint();
   const folder=folders[0]||{name,id:await d.folder(name)};
   alive(j);
   await task.checkpoint();
   const files=await d.list(folder.id);
   await task.checkpoint();
   const x=files.some(f=>f.name===title)?await index(d,folder,j.key,files):null;
   ok(x||!j.remote);
   const old=x?.meta||{items:[],refs:{},expired:[]};
   const byName=new Map(files.map(f=>[f.name,f])),refs={...old.refs};
   const rows=new Map(old.items.map(i=>[i.id,i])),expired=new Set(old.expired||[]);
   const db=j.db,mark=j.mark,acks=[...items(db).map(i=>stamp(i,db)),...(db.beacons||[]).map(p=>"point:"+p.id)],t=now();
   for(const i of items(db)){
    if(i.pin)expired.delete(i.id);
    if(expired.has(i.id))continue;
    const prev=rows.get(i.id);
    rows.set(i.id,{...i,trash:prev?.trash,obsolete:prev?.obsolete});
   }
   const days=db.opts.cloudDays;
   let maintenance=0;
   function wake(at){if(at>t)maintenance=maintenance?Math.min(maintenance,at):at;}
   const newest=new Map();
   for(const i of rows.values())if(!i.favorite&&!(newest.get(i.rel)?.at>=i.at))newest.set(i.rel,i);
   for(const i of rows.values()){
    const rec=db.seen[i.rel];
    if(i.pin||i.favorite){delete i.trash;continue;}
    if(rec&&!rec.deleted)delete i.trash;
    if(rec?.deleted){
     if(cfg.policy==='keep')delete i.trash;
     if(cfg.policy==='trash')i.trash||=t;
     if(cfg.policy==='confirm'){
      delete i.trash;
      if(Array.isArray(confirm)&&confirm.includes(i.rel+' · '+i.id)){rows.delete(i.id);expired.add(i.id);continue;}
      j.approval++;
     }
    }
    const deadline=rec?.deleted&&cfg.policy!=='trash'?0:i.trash?i.trash+cfg.days*day:days&&newest.get(i.rel)!==i?i.at+days*day:0;
    if(deadline&&deadline<=t){rows.delete(i.id);expired.add(i.id);}
    else if(deadline)wake(deadline);
   }
   const beacons=db.beacons||[];
   const wanted=new Set([...rows.values(),...beacons.flatMap(p=>p.files)].flatMap(i=>i.parts));
   j.total=wanted.size+1;
   // Keep old verified objects in place, including uploads interrupted before index creation.
   const packs=[];
   let batch;
   const readBlock=async part=>{
    alive(j);
    const file=path.join(j.dir,part+'.obj'),st=await stat(file);
    ok(st?.isFile()&&st.size<=266240,'本地历史块缺失');
    const raw=await fs.readFile(file);alive(j);
    decode(j.blockKey,raw,'time4/'+j.id+'/'+part);
    return raw;
   };
   const checkpoint=()=>{alive(j);if(j.cfg.hold)throw Error('paused');};
   for(const part of wanted){
    if(task)await task.checkpoint();
    checkpoint();ok(hex.test(part));
    const ref=refs[part],found=byName.get(ref?.pack?ref.pack+'.pack':part+'.obj');
    if(ref&&found&&found.id===ref.id&&found.sha256Checksum===(ref.pack||ref.sha)){
     j.done++;j.reused++;continue;
    }
    const st=await stat(path.join(j.dir,part+'.obj'));
    ok(st?.isFile()&&st.size>0&&st.size<=266240);
    if(!ref?.pack&&found){
     const sha=digest(await readBlock(part));
     if(ref&&ref.sha!==sha)throw Error('integrity');
     if(found.sha256Checksum===sha){
      refs[part]={id:found.id,sha};j.done++;j.reused++;continue;
     }
    }
    if(!batch||batch.size+st.size>packMax||batch.parts.length>=128){
     batch={parts:[],size:0};packs.push(batch);
    }
    batch.parts.push(part);batch.size+=st.size;j.planned+=st.size;
   }
   j.phase='transfer';j.started=now();
   if(task)Object.assign(task,{done:0,total:j.planned,sent:0,reused:0,unit:'bytes',uploadAt:j.started,pausedMs:0});
   let cursor=0,failure;
   async function worker(lane){
    try{
     while(!failure&&cursor<packs.length){
      if(task)await task.checkpoint();
      checkpoint();if(failure||cursor>=packs.length)return;
      if(lane>=lanes[speedOf(cfg)]){
       await new Promise(resolve=>setTimeout(resolve,100));continue;
      }
      const group=packs[cursor++],buffers=[],slices=[];
      let offset=0;
      for(const part of group.parts){
       await task.checkpoint();checkpoint();if(failure)return;
       const raw=await readBlock(part),sha=digest(raw);
       if(refs[part]&&refs[part].sha!==sha)throw Error('integrity');
       slices.push({part,offset,length:raw.length,sha});offset+=raw.length;buffers.push(raw);
      }
      ok(offset===group.size);
      const bytes=Buffer.concat(buffers),hash=digest(bytes),single=slices.length===1;
      const filename=single?slices[0].part+'.obj':hash+'.pack';
      const found=byName.get(filename),reuse=found?.sha256Checksum===hash;
      if(task)await task.checkpoint();
      checkpoint();if(failure)return;
      const meta=reuse?found:await retryTransfer(task,async()=>{
       checkpoint();
       return d.put(folder.id,filename,bytes,found?.id,task);
      });
      if(!validId(meta.id)||meta.sha256Checksum!==hash)throw Error('integrity');
      if(reuse){j.reused+=slices.length;j.reusedBytes+=bytes.length;}else j.sent+=bytes.length;
      for(const {part,sha,offset,length} of slices)
       refs[part]={id:meta.id,sha,...(single?{}:{pack:hash,offset,length})};
      j.done+=slices.length;
      if(task){task.sent=j.sent;task.reused=j.reusedBytes;task.done=j.sent+j.reusedBytes;}
      if(speedOf(cfg)==='eco'&&cursor<packs.length&&!reuse)await new Promise(resolve=>setTimeout(resolve,400));
     }
    }catch(e){failure||=e;}
   }
   await Promise.all(Array.from({length:Math.min(parallelism,packs.length)},(_,i)=>worker(i)));
   if(failure)throw failure;
   await beforeCommit(task);checkpoint();j.phase='index';
   const garbage=new Map();
   for(const [part,ref] of Object.entries(refs))if(!wanted.has(part)){garbage.set(ref.id,{part,...ref});delete refs[part];}
   // A shared pack survives until its last referenced block expires.
   for(const ref of Object.values(refs))garbage.delete(ref.id);
   const v=beacons.length?6:Object.values(refs).some(ref=>ref.pack)?52:5;
   const h=header(await readJson(path.join(j.folder,'key.json')));ok(h.id===j.id);
   const body={v,beacons,device:{id:j.device.id,name:j.device.name},at:t,env:j.env,items:[...rows.values()],refs,expired:[...expired]};
   const raw=json({v,h,payload:encode(j.key,json(body),name+JSON.stringify(h)).toString('base64')});
   ok(raw.length<=96*1024**2);checkpoint();
   const meta=await d.put(folder.id,title,raw,x?.id);
   if(digest(await d.get(meta.id))!==digest(raw))throw Error('integrity');
   alive(j);
   await atomic(j.file,{body:encode(j.key,json({acks,mark,header:digest(json(h)),remote:folder.id,account:cfg.account,device:j.device.id,at:t}),'receipt5').toString('base64')});
   j.acks=new Set(acks);j.at=t;j.done=j.total;j.remote=folder.id;j.maintenance=maintenance;j.retry=j.attempts=0;
   if(j.mark===mark){j.first=0;j.force=false;}
   for(const r of garbage.values()){
    const f=byName.get(r.pack?r.pack+'.pack':r.part+'.obj');alive(j);
    if(f&&validId(r.id)&&f.id===r.id&&f.sha256Checksum===(r.pack||r.sha))
     await d.request('https://www.googleapis.com/drive/v3/files/'+r.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{"trashed":true}'});
   }
  }catch(e){
   if(task?.cancelled)throw e;
   if(e.message==='paused'||j.closed)return;j.error=err(e);j.first||=now();j.retry=now()+Math.min(600000,15000*2**Math.min(j.attempts++,6));}
  finally{delete j.transferTask;j.active=false;j.phase='idle';}
 }
 async function action(loc,folder,s,ctx,b,env,gate){
  const scope=loc.scope,j=jobs.get(scope);
  if(b.op==='cloudShelf'){
   const d=await drive.connect(loc);
   const join=async uid=>{
    const h=header(await readJson(path.join(folder,'key.json')));
    const proof=encode(keyFor(s.key,s.id),Buffer.from('join'),uid+JSON.stringify(h)).toString('base64');
    await d.put(uid,'join',json({h,proof}));
   };
   return shelf({d,loc,s,ctx,b,ok,encode,decode,derive:deps.derive,join});
  }
  if(b.op==='cloudRelay'){
   const db=ctx.db,me=loc.device.id;
   ok(j&&j.id===s.id&&db.cloud,'请先启用本仓库云备份');
   const d=await drive.connect(loc,db.cloud.account);
   const commit=ctx.commit,priorBeacons=db.beacons;
   const transfer=async(row,cmd,fence)=>{
    const cfg=row.settings,local=db.relay7;
    const keys=[...new Set([...cfg.preset.keys,...cfg.scripts.map(id=>'@script:'+id),
     ...cfg.addons.filter(id=>/^(用户|全局)\//.test(id)).map(id=>'@enabled:'+id.split('/')[1])])].sort();
    ok(keys.every(ctx.valid),'扩展名不受支持，请检查齐羽');
    const basis=digest(json(['relay7',local.folder,keys]));
    const proof=row.ref?.point;
    ok(!db.undo?.pending,'请先回退未完成任务');
    if(cmd==='release'||cmd==='publish'){
     const task=ctx.task;
     ok(!j.active&&!j.cfg.hold,'请等待上传结束或恢复上传');
     ok(!proof||local.applied===proof,'请先接收并核对上次交接');
     ok(!row.review||b.confirm===true,'人工接管后需要确认方可发布');
     const p=await ctx.travel.record('接力 · '+cfg.preset.name,'relay',keys);
     const current=db.beacons.find(x=>x.id===p.id);
     ok(current.files.length,'范围为空，已暂停');
     const missing=cfg.scripts.filter(id=>!current.files.some(f=>f.rel==='@script:'+id&&f.hash!==digest(json(null))));
     ok(!missing.length,'来源缺少白名单脚本，已停止发布。请初始化酒馆助手或核对白名单 '+missing.join('、'));
     const items=uniqueSource(current.env,cfg.addons);
     if(b.share!==undefined){
      ok(Array.isArray(b.share)&&b.share.every(t=>items.some(a=>a.scope!=='后端'&&identity(a)===t.key&&a.code===t.code)),'所选扩展已变化，请重新扫描并核对直传范围');
     }
     const candidates=items.filter(a=>a.scope!=='后端'&&b.share?.some(t=>t.key===identity(a)&&a.code===t.code));
     const ready=new Map();
     if(task)Object.assign(task,{stage:2,transfer:true,label:null,noCancel:false,direction:'send',unit:'items',done:0,total:candidates.length,sent:0,reused:0,uploadAt:now()});
     if(candidates.length){
      ok(b.confirmCode===true,'请确认扩展代码直传');
      await fence();
      // Bind opaque resumable bundle names to the extension fingerprint,
      // folder and ciphertext. Reject renamed or substituted Drive objects.
      for(const f of await d.list(local.folder)){
       const m=/^bundle77-([a-f0-9]{64})-([a-f0-9]{64})$/.exec(f.name);
       if(m&&validId(f.id)&&hex.test(f.sha256Checksum)&&proofFor([m[1],f.sha256Checksum])===m[2])ready.set(m[1],f);
      }
     }
     function proofFor(data){return crypto.createHmac('sha256',j.key).update(json(['bundle77',local.folder,...data])).digest('hex');}
     const bundles=(await transferMap(items,async a=>{
      if(a.scope==='后端')return;
      const key=identity(a),code=a.code;
      const previous=row.ref?.bundles?.find(t=>t.key===key&&t.code===code);
      if(previous){
       if(task&&b.share?.some(t=>t.key===key&&t.code===code))task.done++;
       return previous;
      }
      if(!b.share?.some(t=>t.key===key&&t.code===code))return;
      await task?.checkpoint();
      const tag=proofFor([key,code]),reuse=ready.get(tag);
      if(reuse){
       if(task){task.done++;task.reused+=Number(reuse.size)||0;}
       return {key,code,id:reuse.id};
      }
      const raw=encode(j.key,await pack(ctx,a),'qiyu/'+local.folder+'/'+key+'/'+code);
      const sha=digest(raw),name='bundle77-'+tag+'-'+proofFor([tag,sha]);
      await task?.checkpoint();
      const file=await retryTransfer(task,()=>d.put(local.folder,name,raw,undefined,task));
      ok(validId(file.id)&&file.sha256Checksum===sha,'代码包上传校验失败');
      if(task){task.done++;task.sent+=raw.length;}
      return {key,code,id:file.id};
     })).filter(Boolean);
     await task?.checkpoint();
     const before=db.bases?.[basis]||{};
     if(cmd==='publish'&&proof&&current.signature===row.ref.signature&&!row.review&&JSON.stringify(bundles)===JSON.stringify(row.ref.bundles||[])){await beforeCommit(task);return {unchanged:true};}
     const present=Object.fromEntries(current.files.map(x=>[x.rel,x.hash]));
     const deleted=Object.keys(before).filter(r=>!present[r]);
     if(deleted.length&&b.confirmDelete!==p.signature){await beforeCommit(task);return {blocked:true,deleted,signature:p.signature};}
     await fence();await run(j,false,task);
     ok(!j.error&&j.remote&&j.acks.has('point:'+p.id),'接力快照尚未校验，请稍后重试');
     await fence();await ctx.travel.verify(current);
     return {bundles,device:me,remote:j.remote,point:p.id,revision:row.revision,signature:p.signature,basisId:basis,basis,present};
    }
    const ref=row.ref;
    ok(ref.basisId===basis,'同步范围已变化，请先由上次来源设备重新发布');
    ok(ref.revision===row.revision,'预设已修改，请由来源设备重新发布');
    const options={remote:ref.remote,point:proof,keys,mode:'increment',policy:'ask'};
    const gate={basis,cfg,fence,bundles:ref.bundles,signature:ref.signature,head:row.id};
    const plan=await action(loc,folder,s,ctx,{...options,op:'cloudPlan'},env,gate);
    if(cmd==='align'){
     ok(b.confirm===true&&b.planToken===plan.token&&Array.isArray(b.rows)&&b.rows.length>0,'齐羽预览已变，请重新核对');
     const rows=b.rows.map(({id,method,changeBranch,changeSource})=>{
      const x=plan.alignment.diff.find(i=>i.id===id);
      ok(x?.remote&&['direct','git','dedupe'].includes(method),'扩展不在本次计划');
      ok(x.duplicate?method==='dedupe':method==='direct'?x.bundle:method==='git'&&x.git,'请重新核对传输方式');
      if(!x.local&&x.remote.source){
       ok(!env.addons.some(a=>a.scope!=='后端'&&x.remote.scope!=='后端'&&a.source===x.remote.source&&identity(a)!==identity(x.remote)),'同一来源已有不同目录名的扩展，请先核对 '+id);
      }
      if(!x.duplicate&&x.local){
       ok(!x.local.branch||x.local.branch===x.remote.branch||changeBranch===true,'切换分支需要逐项确认');
       ok(x.local.source===x.remote.source||changeSource===true,'切换来源需要逐项确认');
      }
      return {...x,method};
     });
     const task=ctx.task;
     if(task)Object.assign(task,{stage:2,transfer:true,direction:'receive',unit:'items',done:0,total:rows.filter(x=>!x.duplicate).length,received:0,reused:0,downloadAt:now()});
     const aligned=await alignBatch(ctx,rows,async x=>{
      const t=x.bundle;
      ok(validId(t.id));
      let bundle;
      await receiveObject(d,{id:t.id,tag:t.code},task,96*1024**2,raw=>{
       bundle=decode(j.key,raw,'qiyu/'+local.folder+'/'+t.key+'/'+t.code);
      });
      return bundle;
     },fence);
     return {aligned};
    }
    if(cmd==='preview'||cmd==='pull'&&local.recheck||plan.alignment.blocked||cmd==='pull'&&(plan.manualOnly||!plan.baseline||row.review||cfg.scripts.length&&plan.changes.some(c=>c.rel.startsWith('@script:'))))return {plan};
    if(cmd==='resolve')ok(b.planToken===plan.token&&b.confirm===true,'预览已变，请重新核对');
    const out=await action(loc,folder,s,ctx,{...options,op:'cloudApply',token6:plan.token,resolve:b.resolve,automatic:cmd==='pull'},env,gate);
    await fence();local.applied=proof;delete local.recheck;await commit();return {received:proof,changed:out.changed};
   };
   try{
    if(['create','configure'].includes(b.cmd)&&Array.isArray(b.settings?.addons)){
     const ids=b.settings.addons;
     ok(ids.every(id=>typeof id==='string')&&new Set(ids.map(logical)).size===ids.length,'请勿同时选择两个目录的同名扩展');
    }
    if(['publish','release'].includes(b.cmd))j.relayBusy=true;
    const result=await relay({d,me,db,commit,vault:s.id,valid:ctx.valid,request:b,transfer,
     seal:(obj,id)=>encode(j.key,json(obj),'relay7/'+id),
     open:(buf,id)=>JSON.parse(decode(j.key,buf,'relay7/'+id))});
    return {...result,recheck:!!db.relay7?.recheck,applied:db.relay7?.applied,background:db.opts.background};
   }catch(e){
    // A cancelled handoff must not silently enter the automatic backup
    // queue when the ordinary background worker wakes up again.
    if(j.relayBusy&&ctx.task?.cancelled&&db.beacons!==priorBeacons){
     db.beacons=priorBeacons;
     await commit();
    }
    if(/^[\u4e00-\u9fff]/.test(e.message))ok(false,e.message.slice(0,160));
    throw e;
   }finally{j.relayBusy=false;}
  }
  if(b.op==='cloudControl'){
   ok(j&&j.id===s.id&&ctx.db.cloud,'请先启用本仓库云备份');
   ok(['pause','resume','cancel','speed'].includes(b.command));
   ok(j.phase!=='index'||b.command==='speed','正在提交云端索引，请等待完成');
   const wasHeld=j.cfg.hold;
   if(b.command==='speed'){
    ok(Object.hasOwn(lanes,b.speed));ctx.db.cloud.speed=b.speed;ctx.db.cloud.lanes76=true;
   }else{
    ctx.db.cloud.hold=b.command!=='resume';
    ctx.db.cloud.cancelled=b.command==='cancel';
    // Stop issuing requests immediately, even while persisting the preference.
    if(ctx.db.cloud.hold)j.cfg.hold=true;
   }
   try{await ctx.commit();}catch(e){j.cfg.hold=wasHeld;throw e;}
   Object.assign(j.cfg,ctx.db.cloud);
   if(b.command==='cancel'){j.allowed=null;j.force=false;j.retry=0;j.error='';}
   if(b.command==='resume'){
    j.retry=j.pause=0;j.force=true;j.first||=now();
    if(!j.active)void run(j);
   }
   return status(scope);
  }
  if(b.op==='cloudSettings'){
   ok(!j?.active,'请等上传结束');
   const a=await drive.saved(loc);
   if(b.enabled){
    ok(a?.account,'请先授权');
    ok(['instant','smart','interval','manual'].includes(b.mode)&&['trash','keep','confirm'].includes(b.policy));
    ok([1,5,15,30,60].includes(b.minutes)&&Number.isInteger(b.days)&&b.days>=1&&b.days<=3650);
    ok(b.speed===undefined||Object.hasOwn(lanes,b.speed));
    ctx.db.cloud={lanes76:true,speed:b.speed||speedOf(j?.cfg||{}),hold:!!j?.cfg.hold,cancelled:!!j?.cfg.cancelled,account:a.account,mode:b.mode,policy:b.policy,minutes:b.minutes,days:b.days,env};
   }else delete ctx.db.cloud;
   await ctx.commit();await arm(loc,folder,s,ctx.db,ctx.dir,env);
   return status(scope);
  }
  if(b.op==='cloudDeletes'){
   ok(j&&j.cfg.policy==='confirm');
   const d=await drive.connect(loc,j.cfg.account),folder=await choose(d,j.remote);
   const m=(await index(d,folder,j.key)).meta;
   j.allowed=m.items.filter(i=>!i.pin&&!i.favorite&&j.db.seen[i.rel]?.deleted).map(i=>i.rel+' · '+i.id);
   return {items:j.allowed};
  }
  if(b.op==='cloudPush'){
   ok(!j?.cfg.hold,'云端上传已暂停，请先继续上传');
   ok(j&&!j.active,'请先启用云备份或等待现有任务完成');
   const confirmed=b.confirm===true&&j.allowed?.length&&JSON.stringify(j.allowed)===JSON.stringify(b.items)?j.allowed:false;
   j.allowed=null;j.pause=0;void run(j,confirmed);return status(scope);
  }
  if(b.op==='cloudPause'){if(j){j.pause=now()+30000;j.force=true;}return status(scope);}
  if(b.op==='cloudQueue')return {items:j?pending(j).slice(0,100).map(({rel,at,size})=>({rel,at,size})):[]};
  const d=await drive.connect(loc),f=await choose(d,b.remote);
  ok(f.name.startsWith('Nest5-'+s.id+'-'),'请先解锁匹配的仓库');
  const key=keyFor(s.key,s.id);
  let m;
  try{m=(await index(d,f,key)).meta;}finally{key.fill(0);}
  if(b.op==='cloudHistory'){
   const offset=Math.max(0,Number(b.offset)||0),q=String(b.q||'').toLowerCase();
   const found=m.items.filter(i=>!!i.trash===!!b.trash&&i.rel.toLowerCase().includes(q)).sort((a,b)=>b.at-a.at);
   return {device:m.device,at:m.at,env:m.env,total:found.length,items:found.slice(offset,offset+25).map(({id,at,size,rel,trash,pin})=>({id,at,size,rel,trash,pin}))};
  }
  let window;
  download.prepare=items=>{
   window=readWindow(d,(function*(){
    for(const item of items)for(const p of item.parts){
     const ref=m.refs[p];ok(hex.test(p)&&validId(ref.id));yield ref;
    }
   })(),ctx.task);
  };
  download.close=()=>window?.close();
  async function* download(item){
  ok(item&&Array.isArray(item.parts)&&Number.isSafeInteger(item.size)&&item.size>=0);
  let received=0;
  for(const p of item.parts){
   const ref=m.refs[p];ok(hex.test(p)&&validId(ref.id));
   let raw;
   if(ref.pack){
    const {pack,offset,length}=ref;
    ok(hex.test(pack)&&Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(length)&&length>0&&length<=266240);
    const cached=await window.get(ref);
    ok(offset+length<=cached.length);raw=cached.subarray(offset,offset+length);
   }else {raw=await window.get(ref);ok(raw.length<=266240);}
   ok(digest(raw)===ref.sha,'云端数据校验失败');
   const bytes=await ctx.unpack(p,raw);received+=bytes.length;ok(bytes.length&&received<=item.size);yield bytes;
  }
  ok(received===item.size);
  }
  if(['cloudBeacons','cloudPlan','cloudApply'].includes(b.op)){
   ok(gate||loc.device.id!==m.device.id,'请选择另一台设备的航标');
   return ctx.travel.remote(b,m,download,gate);
  }
  ok(b.op==='cloudRecover');
  const item=m.items.find(i=>i.id===b.entry);
  ok(item);download.prepare([item]);
  const task=ctx.task;
  if(task)Object.assign(task,{stage:2,transfer:true,direction:'receive',downloadAt:now(),received:0,reused:0,total:item.size,done:0});
  async function* recover(){
   for await(const raw of download(item)){
    await task?.checkpoint();
    yield raw;
    if(task)task.done+=raw.length;
   }
   await beforeCommit(task);
  }
  try{return await ctx.recover(item,recover());}finally{await download.close();}
 }
 return {pre,action,arm};
}
