// Google Drive transport. No credentials in this module or in browser storage.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
const api='https://www.googleapis.com/drive/v3/',scope='https://www.googleapis.com/auth/drive.file';
const redirect='http://127.0.0.1:43871/nest5';
const uuid=()=>crypto.randomBytes(32).toString('base64url');
const fields='id,name,modifiedTime,sha256Checksum,size,parents';
export const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
export const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{5,200}$/.test(id);
const timeout=()=>AbortSignal.timeout(45000);
async function token(client,params){
 const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:timeout(),
  body:new URLSearchParams({client_id:client.client_id,...(client.client_secret?{client_secret:client.client_secret}:{}),...params})});
 if(!r.ok)throw Error('auth');
 return r.json();
}
const cache=new Map(),listeners=new Map();
export function shutdown(){for(const stop of [...listeners.values()])stop();cache.clear();}
export function driveAPI({readJson,atomic,requireThat:ok}){
 const file=loc=>path.join(loc.vault,'google5.json');
 async function saved(loc){return readJson(file(loc));}
 async function begin(loc,b){
  ok(!listeners.size,'已有授权窗口，请完成授权或等待三分钟');
  const standard=!b.client;
  const raw=standard?process.env.NEST_GOOGLE_CLIENT_ID:undefined;
  const src=standard?{client_id:raw}:b.client?.web||b.client?.installed;
  ok(/^[a-z0-9-]{6,160}\.apps\.googleusercontent\.com$/i.test(src?.client_id||''),'统一授权尚未配置，请导入个人 OAuth 客户端 JSON');
  const desktop=standard||!!b.client?.installed;
  ok(!desktop||['win32','linux','darwin'].includes(process.platform),'手机请使用个人 Web 客户端');
  ok(desktop||src.redirect_uris?.includes(redirect),'Web 回调地址须包含 '+redirect);
  ok(standard||typeof src.client_secret==='string'&&src.client_secret.length<512,'缺少客户端配置');
  const client={client_id:src.client_id,client_secret:src.client_secret};
  const state=uuid(),verifier=uuid(),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
  let consumed=false,expiry;
  function close(){clearTimeout(expiry);server.close();listeners.delete(loc.scope);}
  const server=http.createServer(async(req,res)=>{
   res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','text/plain; charset=utf-8');
   res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'");
   try{
    const u=new URL(req.url,redirect),p=u.searchParams;
    if(req.method!=='GET'||req.headers.host!=='127.0.0.1:43871'||u.origin+u.pathname!==redirect||consumed||p.get('state')!==state){res.writeHead(400);return res.end('无效请求');}
    consumed=true;
    if(!p.get('code'))throw Error();
    const t=await token(client,{grant_type:'authorization_code',code:p.get('code'),redirect_uri:redirect,code_verifier:verifier});
    if(!t.refresh_token||!t.scope?.split(' ').includes(scope))throw Error();
    const me=await fetch(api+'about?fields=user(permissionId)',{headers:{Authorization:'Bearer '+t.access_token},redirect:'error',signal:timeout()});
    const account=(await me.json()).user?.permissionId;
    if(!me.ok||!account||listeners.get(loc.scope)!==close)throw Error();
    await atomic(file(loc),{client,account,refresh:t.refresh_token});cache.delete(loc.scope);
    res.end('授权成功。请回到迁徙，刷新云端状态。');
   }catch{res.end('授权未完成，请回到迁徙重新连接。');}
   finally{if(consumed&&listeners.get(loc.scope)===close)close();}
  });
  listeners.set(loc.scope,close);
  try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(43871,'127.0.0.1',resolve);});}
  catch{listeners.delete(loc.scope);ok(false,'本机 43871 端口不可用');}
  expiry=setTimeout(close,180000);expiry.unref();server.unref();
  return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',scope,state,code_challenge:challenge,code_challenge_method:'S256',access_type:'offline',prompt:'select_account consent'})};
 }
 async function disconnect(loc){
  listeners.get(loc.scope)?.();cache.delete(loc.scope);
  await fs.rm(file(loc),{force:true});
 }
 async function connect(loc,expected){
  const a=await saved(loc);
  if(!a?.refresh||expected&&expected!==a.account)throw Error('auth');
  const request=async(url,opts={})=>{
   if(!url.startsWith(api)&&!url.startsWith('https://www.googleapis.com/upload/drive/v3/'))throw Error('origin');
   for(let n=0;n<2;n++){
    let t=cache.get(loc.scope);
    if(!t||t.until<Date.now()||t.account!==a.account){
     const v=await token(a.client,{refresh_token:a.refresh,grant_type:'refresh_token'});
     t={access:v.access_token,until:Date.now()+((v.expires_in||3600)-90)*1000,account:a.account};
     cache.set(loc.scope,t);
    }
    const r=await fetch(url,{...opts,headers:{...opts.headers,Authorization:'Bearer '+t.access},signal:timeout(),redirect:'manual'});
    if(r.status===401){cache.delete(loc.scope);continue;}
    if(!r.ok&&r.status!==308)throw Error('drive'+r.status);
    return r;
   }
   throw Error('auth');
  };
  return new Drive(request,a.account);
 }
 return {begin,connect,saved,disconnect};
}
export class Drive{
 constructor(request,account){this.request=request;this.account=account;}
 async list(parent){
  if(parent&&!validId(parent))throw Error('id');
  const q="trashed=false and "+(parent?"'"+parent+"' in parents":"appProperties has { key='nest5' and value='vault' }");
  const rows=[];let pageToken='';
  do{
   const params=new URLSearchParams({q,fields:'nextPageToken,files('+fields+')',pageSize:1000,...(pageToken?{pageToken}:{})});
   const data=await (await this.request(api+'files?'+params)).json();
   rows.push(...data.files);pageToken=data.nextPageToken;
  }while(pageToken);
  return rows;
 }
 async folder(name){
  const r=await this.request(api+'files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mimeType:'application/vnd.google-apps.folder',appProperties:{nest5:'vault'}})});
  return (await r.json()).id;
 }
 async get(id,max=96*1024**2){
  if(!validId(id))throw Error('id');
  const r=await this.request(api+'files/'+id+'?alt=media');
  let length=0;const chunks=[];
  for await(const b of r.body){length+=b.length;if(length>max)throw Error('size');chunks.push(b);}
  return Buffer.concat(chunks);
 }
 async put(parent,name,bytes,id,task){
  if(!validId(parent)||id&&!validId(id))throw Error('id');
  const url='https://www.googleapis.com/upload/drive/v3/files'+(id?'/'+id:'')+'?uploadType=resumable&fields='+fields;
  const init=await this.request(url,{method:id?'PATCH':'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Length':String(bytes.length),'X-Upload-Content-Type':'application/octet-stream'},body:JSON.stringify(id?{name}:{name,parents:[parent]})});
  const session=init.headers.get('location');
  if(!session?.startsWith('https://www.googleapis.com/upload/drive/v3/'))throw Error('session');
  let at=0,stalls=0;
  while(at<bytes.length){
   await task?.checkpoint();
   const end=Math.min(bytes.length,at+1024*1024);
   let r;
   try{r=await this.request(session,{method:'PUT',body:bytes.subarray(at,end),headers:{'Content-Range':'bytes '+at+'-'+(end-1)+'/'+bytes.length}});}
   catch{await task?.checkpoint();r=await this.request(session,{method:'PUT',body:Buffer.alloc(0),headers:{'Content-Range':'bytes */'+bytes.length}});}
   if(r.status!==308){
    const meta=await r.json();
    if(!validId(meta.id)||meta.sha256Checksum!==digest(bytes))throw Error('integrity');
    return meta;
   }
   const next=Number(r.headers.get('range')?.match(/^bytes=0-(\d+)$/)?.[1]??-1)+1;
   if(next>bytes.length||next<=at&&++stalls>2)throw Error('range');
   at=next;
  }
  throw Error('incomplete');
 }
}

// Independent transfers may overlap. Preserve input order and drain workers
// before propagating an error, so callers can safely remove staging files.
export const parallelism=8;
export async function transferMap(items,fn){
 const out=[];let cursor=0,failed;
 async function worker(){
  while(!failed&&cursor<items.length){
   const i=cursor++;
   try{out[i]=await fn(items[i],i);}catch(e){failed??={error:e};}
  }
 }
 await Promise.all(Array.from({length:Math.min(parallelism,items.length)},worker));
 if(failed)throw failed.error;
 return out;
}

// Retry network failures, never authentication, validation or user cancellation.
export async function retryTransfer(task,fn){
 for(let attempt=0;;attempt++){
  await task?.checkpoint?.();
  try{return await fn(attempt);}
  catch(e){
   const retry=/^drive(408|429|5\d\d)$|^fetch failed$/i.test(e.message)||
    /^(AbortError|TimeoutError)$/.test(e.name)||
    /^(EAI_AGAIN|ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(e.cause?.code||e.code);
   if(!retry||attempt>=2)throw e;
   if(task)task.retries=(task.retries||0)+1;
   await new Promise(resolve=>setTimeout(resolve,400*2**attempt));
  }
 }
}

// Persist only immutable ciphertext, never its plaintext, keys or source path.
// The cache belongs to this vault. A later task trusts an object only after
// validating it against its own authenticated manifest or AEAD context.
const downloads=new WeakMap();
async function cacheFor(task){
 if(!task?.cacheDir)return;
 if(downloads.has(task))return downloads.get(task);
 const ready=(async()=>{
  const dir=path.join(task.cacheDir,'.receive-v77'),used=new Set();
  await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  if(!(await fs.lstat(dir)).isDirectory()||path.relative(dir,await fs.realpath(dir)))
   throw Error('接收缓存目录异常');
  const now=Date.now();let scanned=0;
  for(const file of await fs.readdir(dir)){
   if(++scanned%128===0)await task.checkpoint?.();
   if(!/^[a-f0-9]{64}\.(part|tmp)$/.test(file))continue;
   const p=path.join(dir,file);
   const st=await fs.lstat(p).catch(()=>null);
   if(st?.isFile()&&now-st.mtimeMs>(file.endsWith('.tmp')?3600000:7*86400000))
    await fs.unlink(p).catch(()=>{});
  }
  Object.defineProperty(task,'clearDownloads',{value:async()=>{
   await transferMap([...used],p=>fs.unlink(p).catch(()=>{}));
   await fs.rmdir(dir).catch(()=>{});
  }});
  return {dir,used};
 })();
 downloads.set(task,ready);
 return ready;
}

export async function receiveObject(d,ref,task,max,validate){
 const checksum=ref.pack||ref.sha;
 const cache=checksum||validate?await cacheFor(task):null;
 // A successful preview must not remove a suspended migration's checkpoints.
 const key=digest(JSON.stringify([d.account,task?.source,ref.id,checksum||ref.tag]));
 const file=cache&&path.join(cache.dir,key+'.part');
 async function verify(raw){
  if(!Buffer.isBuffer(raw)||!raw.length||raw.length>max)throw Error('云端对象长度异常');
  if(checksum&&digest(raw)!==checksum)throw Error('云端数据校验失败');
  if(validate)await validate(raw);
 }
 await task?.checkpoint?.();
 if(file){
  const st=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(st){
   if(!st.isFile()||st.nlink!==1)throw Error('接收缓存文件异常');
   if(st.size>0&&st.size<=max){
    const raw=await fs.readFile(file);
    let valid=false;
    try{await verify(raw);valid=true;}catch{}
    if(valid){
     cache.used.add(file);
     if(task.direction==='send')task.downloadReused=(task.downloadReused||0)+raw.length;
     else task.reused=(task.reused||0)+raw.length;
     return raw;
    }
   }
   await fs.unlink(file).catch(()=>{});
  }
 }
 const raw=await retryTransfer(task,()=>d.get(ref.id,max));
 await verify(raw);
 if(task)task.received=(task.received||0)+raw.length;
 // A pause/cancel may arrive during GET. Keep the completed, verified object
 // before the next checkpoint so it survives even if no consumer has run.
 if(file){
  const temp=path.join(cache.dir,crypto.randomBytes(32).toString('hex')+'.tmp');
  const h=await fs.open(temp,'wx',0o600);
  try{
   try{await h.writeFile(raw);await h.sync();}finally{await h.close();}
   await fs.rename(temp,file);cache.used.add(file);
  }finally{await fs.unlink(temp).catch(()=>{});}
 }
 return raw;
}

// Only the already approved files enter this window. Keep up to eight
// distinct ciphertext objects pending. Consumers still verify in file order.
export function readWindow(d,refs,task,legacyCheck){
 const pending=new Map(),recent=new Map(),iter=refs[Symbol.iterator]();
 let ended=false,failed;
 function start(ref){
  const key=ref.id;
  const job=(async()=>{
   try{
    const check=legacyCheck&&!ref.pack&&!ref.sha?raw=>legacyCheck(ref,raw):null;
    const raw=await receiveObject(d,ref,task,ref.pack?1048576:270336,check);
    return {raw,pack:ref.pack};
   }catch(e){failed??={error:e};}
  })();
  pending.set(key,job);
 }
 function fill(){
  while(!ended&&!failed&&pending.size<parallelism){
   const {done,value}=iter.next();
   if(done){ended=true;break;}
   if(!pending.has(value.id)&&!recent.has(value.id))start(value);
  }
 }
 return {
  async get(ref){
   await task?.checkpoint?.();
   if(failed)throw failed.error;
   if(!recent.has(ref.id)&&!pending.has(ref.id)){
    // A non-adjacent duplicate may already have left the cache.
    if(pending.size===parallelism){await Promise.race(pending.values());await task?.checkpoint?.();}
    if(failed)throw failed.error;
    start(ref);
   }
   fill();
   const data=recent.get(ref.id)||await pending.get(ref.id);
   await task?.checkpoint?.();
   if(failed)throw failed.error;
   pending.delete(ref.id);
   if(!data||data.pack!==ref.pack||data.raw.length>(ref.pack?1048576:270336))throw Error('云端对象长度异常');
   if(!recent.has(ref.id)&&recent.size>=parallelism)recent.delete(recent.keys().next().value);
   recent.set(ref.id,data);fill();
   return data.raw;
  },
  async close(){ended=true;await Promise.all(pending.values());recent.clear();pending.clear();}
 };
}

// The progress route serializes counters only. Never put paths, session
// handles or callbacks in the enumerable part of a task.
export function pausable(task,validate,alive=()=>{}){
 let seen=0;
 task.pausedMs=0;
 async function checkpoint(){
  while(task.pausedAt&&!task.cancelled){
   alive();
   validate(Date.now()-Math.max(task.pausedAt,seen)<600000,'暂停后页面已离线超过 10 分钟，请重新打开原任务续传');
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  alive();
  validate(!task.cancelled,'已取消传输，未提交的内容不会发布');
 }
 Object.defineProperties(task,{
  keepAlive:{value:()=>{seen=Date.now();}},
  checkpoint:{value:checkpoint},
  seal:{value:async(stage=4)=>{
   do{await checkpoint();}while(task.pausedAt&&!task.cancelled);
   validate(!task.cancelled,'已取消传输');
   task.transfer=false;task.stage=stage;
  }}
 });
 return task;
}
