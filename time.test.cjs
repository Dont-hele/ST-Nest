// Run from a checkout with Node >=24.7. No real profile, cloud, or HTTP server.
if(require.main===module){
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nest4-'));
process.env.HOME=process.env.USERPROFILE=tmp;
const root=tmp+'/data/user',app=tmp+'/st',plugin=app+'/plugins/ST-Nest';
const chat='chats/sample/alpha.jsonl',group='group chats/team.jsonl';
const log=text=>JSON.stringify({chat_metadata:{}})+'\n'+JSON.stringify({mes:text,name:'bot',is_user:false,swipes:[text,'other'],swipe_id:0});
const write=(rel,v)=>{fs.mkdirSync(path.dirname(root+'/'+rel),{recursive:true});fs.writeFileSync(root+'/'+rel,v);};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 fs.mkdirSync(plugin,{recursive:true});
 for(const file of ['library.mjs','qiyu.mjs','guardian.mjs','relay.mjs','fingerprint.mjs','feathers.mjs','migration.mjs','index.mjs','cloud.mjs','drive.mjs','time.mjs','vault.mjs','package.json'])fs.copyFileSync(path.join(__dirname,file),plugin+'/'+file);
 fs.writeFileSync(app+'/package.json',JSON.stringify({version:process.env.ST_TEST_VERSION||'1.19.0'}));
 require('./pause-probe.cjs')(plugin,async(route,body,expected=200)=>{
  const res=await request(route,body);assert.equal(res.code,expected);return res.data;
 });
 const routes={};const nest=await import(require('node:url').pathToFileURL(plugin+'/index.mjs'));
 await nest.init({post:(route,fn)=>routes[route]=fn});
 const auth={};
 async function request(route,body){
  const reply={code:200,set(){},type(){},end(v){this.data=v;},json(v){this.data=v;},status(c){this.code=c;return this;}};
  await routes['/'+route]({socket:{remoteAddress:'127.0.0.1'},user:{profile:{admin:true},directories:{root}},body:{...auth,...body}},reply);
  return reply;
 }
 async function call(op,x={},fails=false){
  let r;for(let i=0;i<50;i++){r=await request('vault',{op,...x});if(r.code!==409)break;await delay(100);}
  assert.equal(r.code,fails?400:200,op+' '+r.data?.error);
  return r.data;
 }
 write(chat,log('original-secret'));write(group,log('team'));write('worlds/x.json','{}');
 write('settings.json',JSON.stringify({power_user:{personas:{a:1}},extension_settings:{regex:[1],test:2},secret:'outside'}));
 const scan=(await request('scan')).data;auth.token=scan.token;
 auth.id=(await request('bind',{state:'new',name:'fixture'})).data.id;
 const step=524288;
 const {id:upload}=await call('startUpload',{size:7*step+19,parallel:true});
 const sendChunk=i=>request('vault',{op:'upload',upload,parallel:true,offset:i*step,data:Buffer.alloc(i===7?19:step,i).toString('base64')});
 const sent=await Promise.all([7,1,3,2,6,4,5,0].map(sendChunk));
 assert(sent.every(x=>x.code===200));assert.equal(Math.max(...sent.map(x=>x.data.offset)),7*step+19);
 const staged=fs.readFileSync(tmp+'/.migratory-nest/'+scan.scope+'/encrypted/.upload-'+upload);
 assert.equal(staged.length,7*step+19);
 for(let i=0;i<8;i++)assert(staged.subarray(step*i,step*(i+1)).equals(Buffer.alloc(i===7?19:step,i)));
 assert.equal((await sendChunk(1)).code,400);
 await call('import',{upload,password:'invalid-file'},true);
 console.log('PASS eight concurrent local chunks, reversed offsets, exact bytes and duplicate rejection');
 const password='fixture-password';
 const v=await call('new',{name:'fixture',password});
 auth.box=v.id;auth.handle=v.handle;
 const {opts,dir}=await call('timeStatus');
 assert.deepEqual(opts.keys,['chats','group chats']);assert.equal(opts.days,30);assert.equal(opts.cloudDays,0);
 await call('timeSettings',{opts:{...opts,keys:['../']}},true);
 await call('timeCapture');
 const archive=(await call('save',{keys:['chats'],count:1,bytes:Buffer.byteLength(log('original-secret'))})).items[0].id;
 assert.equal((await call('archiveChats',{archive})).chats[0].rel,chat);
 await call('archiveHistory',{archive,rel:'../settings.json'},true);
 await call('archiveHistory',{archive,rel:chat});
 const first=await call('timeList');assert.equal(first.total,2);
 const entry=first.items.find(i=>i.rel===chat).id,origin={entry,confirm:entry,line:0};
 const original=await call('timePreview',origin);assert.equal(original.old,'original-secret');
 for(const name of fs.readdirSync(dir))assert(!fs.readFileSync(dir+'/'+name).includes('original-secret'));
 await call('timeCapture');assert.equal((await call('timeList')).total,2);
 await call('timeSettings',{opts:{...opts,history:true,auto:true,background:true}});
 await delay(1300);write(chat,log('second'));
 await delay(1800);
 const next=await call('timeList');assert.equal(next.total,3);assert.equal(next.rounds.length,1);
 assert.equal((await call('timeList',{round:next.rounds[0].id})).total,2);
 await call('timeSettings',{opts});
 await call('timeRestore',{...origin,expected:original.expected,mode:'file'},true);
 const restore=async(mode,more={})=>{
  const {expected}=await call('timePreview',origin);
  return call('timeRestore',{...origin,expected,mode,...more});
 };
 await restore('swipe');
 const live=()=>JSON.parse(fs.readFileSync(root+'/'+chat,'utf8').split('\n')[1]);
 assert.equal(live().mes,'second');assert.equal(live().swipes.at(-1),'original-secret');
 await restore('message',{swipe:1});assert.equal(live().mes,'other');
 const link=fs.linkSync,copy=fs.copyFileSync;
 fs.linkSync=()=>{throw Object.assign(Error('links disabled'),{code:'EPERM'});};
 const branch=await restore('branch');
 assert.equal(fs.readFileSync(root+'/chats/sample/'+branch.file,'utf8'),log('original-secret'));
 assert.equal(live().mes,'other');
 let collision;
 fs.copyFileSync=(src,dest,flags)=>{collision=dest;fs.writeFileSync(dest,log('racing edit'),{flag:'wx'});return copy(src,dest,flags);};
 try{
  const {expected}=await call('timePreview',origin);
  const result=await call('timeRestore',{...origin,mode:'branch',expected},true);
  assert.match(result.error,/目标已存在/);
  assert.equal(fs.readFileSync(collision,'utf8'),log('racing edit'));
 }finally{fs.copyFileSync=copy;}
 console.log('PASS simulated EPERM, verified independent copy, EXCL concurrent creation');
 await restore('file');assert.equal(live().mes,'original-secret');
 assert((await call('timeList',{star:true})).total>=3);
 await call('timeFavorite',origin);
 assert((await call('timeList',{star:true})).items.some(i=>i.favorite));
 fs.unlinkSync(root+'/'+chat);await call('timeCapture');
 assert((await call('timeList',{query:'alpha'})).items.every(i=>i.deleted));
 await restore('file');assert.equal(live().mes,'original-secret');
 fs.linkSync=link;
 for(const filter of ['favorite','locked']){
  const rows=(await call('timeList',{filter})).items;
  assert(rows.length&&rows.every(i=>i.pin&&!!i.favorite===(filter==='favorite')));
 }
 assert.equal((await request('progress',{token:'invalid',watch42:true})).code,403);
 const status=async(hint=false)=>(await request('progress',{watch42:true,hint})).data.time;
 const originalWatch=fs.watch;
 fs.watch=()=>({on(){},close(){}});
 try{await call('timeSettings',{opts:{...opts,history:true,background:true}});}
 finally{fs.watch=originalWatch;}
 await delay(1250);
 const replace=text=>{write(chat+'.tmp',log(text));fs.renameSync(root+'/'+chat+'.tmp',root+'/'+chat);};
 const verifyLatest=async text=>{
  const row=(await call('timeList',{query:'alpha'})).items.find(i=>!i.favorite);
  assert((await call('timeExport',{entry:row.id})).equals(Buffer.from(log(text))));
  assert(!JSON.stringify(await status()).includes(text));
 };
 await status(true);await delay(450);replace('late-write-private');await delay(2200);
 await verifyLatest('late-write-private');
 replace('missed-event-private');await delay(8800);
 await verifyLatest('missed-event-private');
 assert((await status()).log.some(l=>l.event.includes('复查')));
 await call('timeSettings',{opts});
 write(chat,log('original-secret'));
 console.log('PASS post-restore replacement, late event, missed watcher, privacy and split filters');

 assert((await call('timeExport',origin)).equals(Buffer.from(log('original-secret'))));
 await call('timeSettings',{opts:{...opts,keys:['@regex','@personas','@extensions','worlds']}});
 await call('timeCapture');
 for(const i of (await call('timeList')).items.filter(x=>x.rel.startsWith('@'))){
  assert(!(await call('timeExport',{entry:i.id})).includes('outside'));
 }
 if(process.platform!=='win32'){
  fs.unlinkSync(root+'/'+chat);fs.symlinkSync(root+'/settings.json',root+'/'+chat);
  await call('timePreview',origin,true);fs.unlinkSync(root+'/'+chat);write(chat,log('ok'));
 }
 const realNow=Date.now;
 Date.now=()=>realNow()+35*86400000;
 await call('timeCapture');
 const retained=await call('timeList',{query:'alpha'});
 assert(retained.items.some(i=>i.favorite));assert(retained.items.some(i=>i.id===entry));
 Date.now=realNow;
 fs.mkdirSync(tmp+'/custom');await call('timeMove',{target:root},true);
 await call('timeMove',{target:'custom'});
 const moved=(await call('timeStatus')).dir;
 assert(moved.startsWith(tmp+'/custom'));assert(fs.existsSync(dir+'/catalog'));
 await call('lock');await call('timeList',{},true);
 auth.handle=(await call('unlock',{password})).handle;
 assert.equal((await call('timePreview',origin)).old,'original-secret');
 for(const name of fs.readdirSync(moved))if(name.endsWith('.obj'))fs.writeFileSync(moved+'/'+name,'broken');
 await call('timeRestore',{...origin,mode:'file',expected:(require('node:crypto').createHash('sha256').update(log('ok')).digest('hex'))},true);
 assert.equal(live().mes,'ok');
 await nest.exit();
 console.log('PASS history, timer, watcher, dedup, rounds, preview, stale guard, swipe, message, branch, pin, favorite, delete, field filters, move, lock, tamper');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{force:true,recursive:true}));
}
