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
 const routes={};let nest=await import(require('node:url').pathToFileURL(plugin+'/index.mjs'));
 await nest.init({post:(route,fn)=>routes[route]=fn});
 const auth={};let activeRoot=root;
 async function request(route,body){
  const reply={code:200,set(){},type(){},end(v){this.data=v;},json(v){this.data=v;},status(c){this.code=c;return this;}};
  await routes['/'+route]({socket:{remoteAddress:'127.0.0.1'},user:{profile:{admin:true},directories:{root:activeRoot}},body:{...auth,...body}},reply);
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
 const crypto=require('node:crypto');
 const {Drive,digest}=await import(require('node:url').pathToFileURL(plugin+'/drive.mjs'));
 const {due}=await import(require('node:url').pathToFileURL(plugin+'/cloud.mjs'));
 for(const mode of ['manual','instant','interval','smart']){
  const j={first:10,changed:300000,cfg:{mode,minutes:1},db:{items:[]}};
  assert.equal(due(j,300011),mode!=='manual');
 }
 const chunks=Buffer.alloc(1048580,3);let calls=0;
 await new Drive(async(url,o)=>{
  calls++;
  if(calls===1)return new Response(null,{headers:{location:'https://www.googleapis.com/upload/drive/v3/files?id=fake'}});
  if(calls===2)throw Error('offline');
  if(calls===3)return new Response(null,{status:308,headers:{range:'bytes=0-1048575'}});
  assert.equal(o.body.length,4);
  return Response.json({id:'remote1',sha256Checksum:digest(chunks)});
 }).put('parent','demo',chunks);
 assert.equal(calls,4);
 const localFetch=global.fetch;
 const files=new Map();let offline=false;
 global.fetch=async url=>{
  if(String(url).includes('oauth2.googleapis.com'))return Response.json({access_token:'test',expires_in:3600,refresh_token:'fixture-token',scope:'https://www.googleapis.com/auth/drive.file'});
  if(String(url).includes('/about?'))return Response.json({user:{permissionId:'account1'}});
  throw Error('unexpected request');
 };
 async function authorize(){
  const {url}=await call('driveBegin',{client:{web:{client_id:'mocked.apps.googleusercontent.com',client_secret:'fixture',redirect_uris:['http://127.0.0.1:43871/nest5']}}});
  const p=new URL(url).searchParams;
  assert.equal(p.get('code_challenge_method'),'S256');
  assert.equal((await localFetch(p.get('redirect_uri')+'?state=no')).status,400);
  assert((await (await localFetch(p.get('redirect_uri')+'?state='+p.get('state')+'&code=fixture')).text()).includes('授权成功'));
 }
 await authorize();
 Drive.prototype.list=async parent=>{if(offline)throw Error('offline');return [...files.values()].filter(i=>i.parent===parent);};
 Drive.prototype.folder=async name=>{const id=crypto.randomUUID();files.set(id,{name,id});return id;};
 Drive.prototype.put=async(parent,name,raw,id=crypto.randomUUID())=>{
  const f={id,name,parent,raw,sha256Checksum:digest(raw)};files.set(id,f);return f;
 };
 Drive.prototype.get=async id=>files.get(id).raw;
 const password='test-pass-cloud-123';
 const v=await call('new',{name:'private-name',password,remember:true});
 auth.box=v.id;auth.handle=v.handle;
 if(process.env.NEST_AUTO){
  // Run the actual timer callback without waiting a full minute.
  const {opts}=await call('timeStatus');
  let tick;
  const interval=global.setInterval;
  global.setInterval=(fn,ms,...args)=>{
   if(ms===60000)tick=fn;
   return interval(fn,ms,...args);
  };
  try{await call('timeSettings',{opts:{...opts,auto:true,minutes:1}});}
  finally{global.setInterval=interval;}
  await delay(1500);
  write(chat,log('new-after-timer'));
  const real=Date.now;
  Date.now=()=>real()+61000;
  try{
   tick();
   await delay(1250);
   const row=(await call('timeList')).items.find(x=>x.rel===chat);
   assert.equal(row.reason,'自动备份');
   assert((await call('timeExport',{entry:row.id})).equals(Buffer.from(log('new-after-timer'))));
  }finally{Date.now=real;}
  await call('cloudSettings',{enabled:true,mode:'instant',policy:'keep',minutes:1,days:30});
  let status;
  for(let n=0;n<200;n++){
   status=await call('driveStatus');
   if(!status.active&&status.at&&!status.pending)break;
   await delay(50);
  }
  assert(status.at&&!status.pending&&!status.error);
  const index=[...files.values()].find(x=>x.name==='index.nest5');
  assert(index&&digest(index.raw)===index.sha256Checksum);
  assert(!index.raw.includes('new-after-timer'));
  await nest.exit();global.fetch=localFetch;
  console.log('PASS scheduled capture and autonomous cloud push with verified encrypted index');return;
 }
 // A migration from an interrupted Alpha 5 upload. All files are synthetic.
 if(process.env.NEST_SCALE_TEST==='1'){
  for(let i=0;i<2384;i++)write('chats/sample/'+i+'.jsonl',log('entry '+i));
  await call('timeCapture');
  const prefs={enabled:true,mode:'manual',policy:'keep',days:30,minutes:15};
  assert.equal((await call('cloudSettings',prefs)).speed,'fast');
  const rootDir=tmp+'/.migratory-nest/'+scan.scope+'/encrypted/'+v.id;
  const objs=fs.readdirSync(rootDir,{recursive:true}).filter(f=>f.endsWith('.obj'));
  assert.equal(objs.length,2386);
  const remote=await Drive.prototype.folder('Nest5-'+v.id+'-'+auth.id);
  for(const f of objs.slice(0,113))await Drive.prototype.put(remote,path.basename(f),fs.readFileSync(path.join(rootDir,f)));
  const seed=structuredClone([...files]),original=Drive.prototype.put;
  let active=0,peak=0,puts=0,wait=false,fail=false;
  Drive.prototype.put=async function(...args){
   active++;peak=Math.max(active,peak);puts++;
   try{
    while(wait)await delay(10);
    await delay(12);
    if(fail){fail=false;throw Error('offline');}
    return await original(...args);
   }finally{active--;}
  };
  const until=async fn=>{for(let n=0;n<1000;n++){const state=await call('driveStatus');if(fn(state))return state;await delay(10);}throw Error('timeout');};
  const control=command=>call('cloudControl',{command});
  const idle=()=>until(s=>!s.active);
  await call('cloudControl',{command:'speed',speed:'wrong'},true);
  for(const [speed,limit] of [['eco',1],['fast',8]]){
   await call('cloudControl',{command:'speed',speed});
   wait=true;peak=0;await control('resume');await until(()=>active===limit);
   await delay(50);assert.equal(peak,limit);
   await control(speed==='fast'?'cancel':'pause');wait=false;
   const stopped=await idle();
   assert(stopped.paused);
   if(speed==='fast')assert(stopped.cancelled);
   files.clear();for(const [id,f] of seed)files.set(id,f);
  }
  console.log('PASS eco 1, fast 8, cancel retains queue');
  peak=puts=0;
  await call('cloudControl',{command:'speed',speed:'balanced'});
  await control('pause');await call('cloudPush',{},true);
  await call('lock');auth.handle=(await call('unlock',{password})).handle;
  assert((await call('driveStatus')).paused);
  wait=true;await control('resume');await until(()=>active===4);
  await control('pause');wait=false;
  const paused=await idle();assert(paused.paused);assert.equal(puts,4);
  assert(![...files.values()].some(f=>f.name==='index.nest5'));
  await call('lock');auth.handle=(await call('unlock',{password})).handle;
  fail=true;await control('resume');assert((await idle()).error);assert.equal(active,0);
  await call('cloudPush');const done=await idle();
  assert.equal(done.pending,0);assert.equal(done.done,2387);assert.equal(peak,4);
  assert(done.reused>=113+4*128);assert.equal(puts,20);
  console.log('PASS balanced, interrupted, paused across lock, injected failure, retry. Total puts including failed attempt:',puts,'reused on last attempt:',done.reused);

  await call('cloudPush');assert.equal((await idle()).reused,2386);assert.equal(puts,21);
  write(chat,log('delta'));await call('timeCapture');await call('cloudPush');
  assert.equal((await idle()).pending,0);assert.equal(puts,23);
  const history=await call('cloudHistory',{remote,q:'alpha.jsonl'});assert.equal(history.total,2);

  console.log('PASS unchanged: no block uploads. New chat version: one new object and one index.');
  await nest.exit();global.fetch=localFetch;return;
 }

 await call('timeCapture');
 const prefs={enabled:true,mode:'manual',policy:'trash',days:30,minutes:15};
 assert.equal((await call('cloudSettings',prefs)).pending,2);
 async function push(){
  await call('cloudPush');for(let n=0;n<100;n++){
   const v=await call('driveStatus');if(!v.active)return v;await delay(20);
  }
  assert.fail('timeout');
 }
 offline=true;assert((await push()).error);
 await call('lock');offline=false;
 auth.handle=(await call('unlock',{password})).handle;
 assert.equal((await call('driveStatus')).pending,2);
 const uploaded=await push();assert(!uploaded.error,uploaded.error);assert.equal(uploaded.pending,0);
 const size=files.size;await push();assert.equal(files.size,size);
 for(const f of files.values())if(f.raw)for(const text of [v.ticket,password,v.recovery,'original-secret','alpha.jsonl','private-name','fixture-token'])assert(!f.raw.includes(text));
 const remote=(await call('driveList')).folders[0].id;
 if(process.env.NEST_SEVEN){

  const original=Drive.prototype.get;
  Drive.prototype.get=async key=>{if(!files.has(key))throw Error('drive404');return original(key);};
  const list=Drive.prototype.list;
  Drive.prototype.list=async function(parent){
   this.request=async(url,o)=>{
    if(url.includes('generateIds'))return Response.json({ids:[crypto.randomUUID()]});
    const meta=JSON.parse(o.body.toString('latin1').split('\r\n\r\n')[1].split('\r\n')[0]);
    const boundary=o.headers['Content-Type'].split('boundary=')[1];
    const raw=o.body.subarray(o.body.indexOf('application/octet-stream\r\n\r\n')+28,-Buffer.byteLength('\r\n--'+boundary+'--\r\n'));
    if(files.has(meta.id))throw Error('drive409');
    const f=await this.put(meta.parents[0],meta.name,raw,meta.id);
    return Response.json({id:f.id,sha256Checksum:f.sha256Checksum});
   };
   return list(parent);
  };
  let head;
  const relay=async(cmd,extra={})=>{
   const state=await call('cloudRelay',{cmd,head,...extra});head=state.head;return state;
  };
  const phone=auth.id;
  if(process.env.NEST_74){
   const lib=await call('cloudShelf',{cmd:'create',name:'join'});
   const entry=(await call('driveList',{shelves:true})).folders.find(f=>f.id===lib.id);
   assert(entry.shelf);auth.seed=lib.id;
  }
  await call('lock');const pc=tmp+'/pc';fs.mkdirSync(pc);activeRoot=pc;delete auth.id;
  auth.token=(await request('scan')).data.token;auth.id=(await request('bind',{state:'new',name:'pc'})).data.id;
  const pcId=auth.id;
  await authorize();await call('driveJoin',{remote:auth.seed||remote,shelf:!!auth.seed,recovery:v.recovery});
  auth.handle=(await call('unlock',{password})).handle;
  await call('cloudSettings',prefs);await call('lock');
  async function use(rootPath,device){
   activeRoot=rootPath;auth.token=(await request('scan')).data.token;auth.id=device;
   auth.handle=(await call('unlock',{password})).handle;
   await call('cloudSettings',prefs);
  }
  const setup=(dir,which)=>{
   fs.mkdirSync(dir+'/extensions/sample',{recursive:true});
   fs.writeFileSync(dir+'/extensions/sample/manifest.json','{"version":"1"}');
   fs.writeFileSync(dir+'/settings.json',JSON.stringify({private:which,extension_settings:{disabledExtensions:which==='phone'?['third-party/sample']:['third-party/other'],tavern_helper:{script:{scripts:[{type:'script',id:which,content:which},...(which==='phone'?[{type:'script',id:'shared',content:'shared-content'}]:[])]}}}}));
  };
  setup(root,'phone');setup(pc,'pc');
  if(process.env.NEST_74){
   const api=(cmd,args={},fails=false)=>call('cloudShelf',{cmd,...args},fails);
   const rules=['chats','worlds','characters','@personas'].map(key=>({key,mode:'all',paths:[],accept:'auto'}));
   const base=l=>({library:l.id,revision:l.revision});
   await use(root,phone);
   write('characters/苍.png','original-card');write('worlds/梦我.json','{"a":3}');
   write('secrets.json','private');write('custom/picture.png','image');
   fs.mkdirSync(app+'/fonts');fs.writeFileSync(app+'/fonts/a.ttf','font');
   let a=await api('create',{name:'日常'}),other=await api('create',{name:'独立',private:true,password});
   const scan=await api('scan',base(a));
   assert(scan.files.some(f=>f.rel==='~root/fonts/a.ttf'));assert(scan.files.some(f=>f.rel==='~local/custom/picture.png'));assert(!scan.files.some(f=>f.rel.includes('secrets')));
   const publish=()=>api('publish',{...base(a),rules,confirm:true});
   a=await publish();
   assert((await api('preview',{...base(a),rel:chat})).text.includes('original-secret'));
   a=await api('folder',{...base(a),folder:'世界书/常用'});
   a=await api('organize',{...base(a),folder:'世界书/常用',rel:'worlds/梦我.json'});
   await api('share',{...base(a),target:other.id,rel:'worlds/梦我.json'});
   await api('copy',{...base(a),target:other.id,rel:chat});
   write('worlds/梦我.json','{"a":4}');a=await publish();
   other=await api('open',base(other));
   assert((await api('preview',{...base(other),rel:'worlds/梦我.json'})).text.includes('4'));
   other=await api('detach',{...base(other),rel:'worlds/梦我.json'});
   await api('lock',base(other));await api('open',{...base(other),password:'wrong'},true);
   await api('open',{...base(other),password});
   await call('lock');await use(pc,pcId);
   const pcPut=(rel,value)=>{fs.mkdirSync(path.dirname(pc+'/'+rel),{recursive:true});fs.writeFileSync(pc+'/'+rel,value);};
   const read=rel=>fs.readFileSync(pc+'/'+rel,'utf8');
   pcPut('characters/旧.png','old');pcPut(chat,log('old-pc'));pcPut('secrets.json','keep');
   pcPut('themes/test.json','{}');pcPut('worlds/梦我.json','{}');
   const args={...base(a),rules,mirror:true,confirm:true};
   let p=await api('plan',args);
   assert(p.changes.some(c=>c.rel==='characters/旧.png'&&c.type==='移入回退点'));
   pcPut(chat,log('stale'));await api('apply',{...args,planToken:p.token},true);
   p=await api('plan',args);
   const block=[...files.values()].find(x=>x.parent===a.id&&x.name.startsWith('pack75-'));
   block.raw[0]^=1;await api('apply',{...args,planToken:p.token},true);block.raw[0]^=1;
   assert.equal(read('characters/旧.png'),'old');
   await api('apply',{...args,planToken:p.token});
   assert.equal(read(chat),log('original-secret'));assert.equal(read('worlds/梦我.json'),'{"a":4}');
   assert.equal(read('secrets.json'),'keep');assert.equal(read('themes/test.json'),'{}');
   assert(!fs.existsSync(pc+'/characters/旧.png'));assert.equal(read('characters/苍.png'),'original-card');
   assert.equal((await api('plan',{...args,mirror:false})).changes.length,0);
   await call('timeRollback');assert.equal(read('characters/旧.png'),'old');assert.equal(read(chat),log('stale'));
   assert.equal(fs.readFileSync(root+'/'+chat,'utf8'),log('original-secret'));
   for(const f of files.values())if(f.raw)assert(!f.raw.includes('梦我'));
   await api('apply',{...args,planToken:(await api('plan',args)).token});
   await api('prefs',{...base(a),rules,active:true});
   assert.equal((await call('timeShelfActive')).id,a.id);
   await call('lock');await use(root,phone);
   a=await api('open',base(a));
   write(chat,log('newer'));a=await publish();
   await call('lock');await use(pc,pcId);
   const inc={...base(a),rules,mirror:false};
   const diff=await api('plan',inc);
   assert.equal(diff.changes.length,1);assert(!diff.manualOnly);
   await api('apply',{...inc,planToken:diff.token,automatic:true});
   assert.equal(read(chat),log('newer'));
   pcPut(chat,log('local-change'));
   await call('lock');await use(root,phone);
   write(chat,log('phone-change'));a=await publish();
   await call('lock');await use(pc,pcId);
   const conflict={...base(a),rules};
   const c=await api('plan',conflict);
   assert.equal(c.changes[0].type,'冲突');assert(c.manualOnly);
   await api('apply',{...conflict,planToken:c.token,automatic:true},true);
   await api('apply',{...conflict,planToken:c.token,confirm:true,resolutions:{[chat]:'local'}});
   assert.equal(read(chat),log('local-change'));
   await api('open',{...base(other),password});
   a=await api('move',{...base(a),target:other.id,rel:'characters/苍.png'});
   assert(a.files.find(f=>f.rel==='characters/苍.png').trash);
   assert((await api('open',base(other))).files.some(f=>f.rel==='characters/苍.png'));
   console.log('PASS 7.4 automatic incremental apply, manual conflict, cross-library move');
   // A failed publish leaves no new head. Successfully uploaded packs survive retries.
   await call('lock');await use(root,phone);
   const stress=await api('create',{name:'多包断点'});
   const big=crypto.randomBytes(6500000);
   write('assets/large.png',big);
   for(let i=0;i<200;i++)write('assets/'+i+'.txt','small-'+i);
   const args75={...base(stress),confirm:true,rules:[{key:'assets',mode:'all',paths:[],accept:'ask'}]};
   const put75=Drive.prototype.put;
   let inflight=0,peak=0,count=0,fail=true,hold=true;
   Drive.prototype.put=async function(...params){
    if(!params[1].startsWith('pack75-'))return put75(...params);
    const nth=++count;peak=Math.max(peak,++inflight);
    try{
     while(hold)await delay(10);
     if(nth===4&&fail)throw Error('offline');
     await delay(40);return await put75(...params);
    }finally{inflight--;}
   };
   const publishing=api('publish',args75,true);
   for(let i=0;i<3000&&peak<8;i++)await delay(10);
   hold=false;
   await publishing;
   assert.equal(peak,8);assert.equal(inflight,0);
   assert.equal((await api('open',base(stress))).revision,stress.revision);
   const existing=count-1;assert(existing>=7);
   fail=false;hold=true;peak=count=0;
   const retry=api('publish',{...args75,speed:'eco'});
   for(let i=0;i<3000&&!count;i++)await delay(10);
   const progress=async x=>request('progress',{watch42:true,...x});
   const state=(await progress()).data.time.active;
   assert(state.reused>0);
   const taskId=state.id;
   assert.equal((await progress({taskId,shelfControl:'pause',handle:'bad'})).code,403);
   assert.equal((await progress({taskId,shelfControl:'pause'})).code,200);
   hold=false;await delay(320);
   assert((await progress()).data.time.active.pausedAt);
   assert.equal(count,1);
   assert.equal((await progress({taskId,shelfControl:'resume'})).code,200);
   const published=await retry;
   assert.equal(peak,1);assert.equal(published.files.length,201);
   const packs=[...files.values()].filter(f=>f.parent===stress.id&&f.name.startsWith('pack75-'));
   assert.equal(packs.length,existing+count);assert(packs.length<14);
   assert.equal((await api('preview',{...base(published),rel:'assets/123.txt'})).text,'small-123');
   const img=await api('preview',{...base(published),rel:'assets/large.png'});
   assert(Buffer.from(img.image.split(',')[1],'base64').equals(big));
   const before=count;
   await api('publish',{...args75,...base(published)});assert.equal(count,before);
   Drive.prototype.put=put75;
   const get=Drive.prototype.get;
   let running=0,max=0,blocked=false;
   const gets=[];
   Drive.prototype.get=async function(id,...args){
    if(!packs.some(p=>p.id===id))return get(id,...args);
    gets.push(id);max=Math.max(max,++running);
    try{
     for(let n=0;blocked&&n<3000;n++)await delay(10);
     return await get(id,...args);
    }finally{running--;}
   };
   const until=async predicate=>{
    for(let n=0;n<3000;n++){if(predicate())return;await delay(10);}
    assert.fail('Timed out waiting for Drive workers, '+gets.length+' GETs, '+running+' running');
   };
   // No service singleton, vault key or in-memory read window survives this restart.
   // Keep the same disk, mocked Drive and PC device marker, then acquire a new session.
   async function restart(suffix){
    await call('lock');await nest.exit();
    const fresh=plugin+'-'+suffix;
    fs.cpSync(plugin,fresh,{recursive:true});
    const load=file=>import(require('node:url').pathToFileURL(fresh+'/'+file+'.mjs'));
    const next=await load('drive');
    for(const op of ['list','folder','put','get'])next.Drive.prototype[op]=Drive.prototype[op];
    nest=await load('index');
    await nest.init({post:(route,fn)=>routes[route]=fn});
    await use(pc,pcId);
   }
   await call('lock');await use(pc,pcId);
   const receive={...base(await api("open",base(published))),rules:args75.rules,confirm:true};
   const pcOnly='assets/local-only.txt';
   pcPut(pcOnly,'keep until commit');
   for(const mirror of [true,false]){
    gets.length=max=0;
    const args={...receive,mirror};
    const plan=await api('plan',args);
    assert.equal(gets.length,0);
    blocked=true;
    const pending=api('apply',{...args,planToken:plan.token},true);
    await until(()=>running===8);
    const current=JSON.parse(JSON.stringify((await progress()).data.time.active));
    assert(current.transfer&&current.stage===2);
    assert.equal(current.direction,'receive');
    for(const secret of [tmp,password,auth.token,auth.handle,pcOnly,'cacheDir','clearDownloads','checkpoint'])
     assert(!JSON.stringify(current).includes(secret),'private task state reached progress API');
    const id=current.id;
    const control=(shelfControl,extra)=>progress({shelfControl,taskId:id,...extra});
    assert.equal((await control('cancel',{taskId:'stale'})).code,403);
    assert.equal((await control('pause',{handle:'wrong'})).code,403);
    assert.equal((await control('pause')).code,200);
    assert.equal((await progress({keepPause:id})).code,200);
    blocked=false;await until(()=>running===0);await delay(350);
    assert.equal(gets.length,8,'paused receive scheduled a new GET');
    const paused=(await progress()).data.time.active;
    assert(paused.pausedAt);
    assert.equal((await control('cancel')).code,200);
    await pending;
    assert.equal((await control('resume')).code,403);
    assert.equal(running,0);
    assert.equal(read(pcOnly),'keep until commit');
    assert(!fs.existsSync(pc+'/assets/large.png'));
    assert(!fs.existsSync(pc+'/assets/123.txt'));
    await restart(mirror?'mirror':'increment');
    const freshPlan=await api('plan',args);
    assert.deepEqual(freshPlan.changes,plan.changes);
    blocked=true;
    const resumed=api('apply',{...args,planToken:freshPlan.token});
    await until(()=>running>0);
    const taskId=(await progress()).data.time.active.id;
    assert.notEqual(taskId,id);
    assert.equal((await control('cancel')).code,403);
    assert.equal((await control('pause',{taskId})).code,200);
    blocked=false;await until(()=>running===0);await delay(350);
    const resumedState=(await progress()).data.time.active;
    assert(resumedState.pausedAt&&resumedState.reused>0);
    assert.equal((await control('resume',{taskId})).code,200);
    await resumed;
    assert.equal(max,8);assert.equal(running,0);
    assert.deepEqual(gets.slice().sort(),packs.map(p=>p.id).sort(),'verified pack downloaded twice');
    assert(fs.readFileSync(pc+'/assets/large.png').equals(big));
    assert.equal(read('assets/123.txt'),'small-123');
    assert.equal(fs.existsSync(pc+'/'+pcOnly),!mirror);
    await call('timeRollback');
    assert.equal(read(pcOnly),'keep until commit');
    assert(!fs.existsSync(pc+'/assets/large.png'));
   }
   Drive.prototype.get=get;
   console.log('PASS 7.7 mirror + incremental pause, cancel, auth, stale ID, plugin restart, no repeated GETs, atomic apply and rollback');
   console.log('PASS 7.6 measured 8 simultaneous PUTs, 8 simultaneous GETs for mirror and increment, exact restore and rollback');
   console.log('PASS 7.5 pause, auth, resume, encrypted read and dedup:',packs.length,'packs for 225 blocks,',existing,'reused');
   await call('lock');await nest.exit();console.log('PASS 7.4 phone -> PC mirror, scan, integrity, rollback, isolation, references and preview');return;
  }
  const extra=process.env.NEST_QIYU;
  const newer=process.env.NEST_73;
  if(newer){
   const phoneSettings=JSON.parse(fs.readFileSync(root+'/settings.json'));
   phoneSettings.extension_settings.tavern_helper.script.scripts=[{type:'folder',id:'F',name:'original',scripts:['shared','second'].map(id=>({id,type:'script',content:id}))}];
   write('settings.json',JSON.stringify(phoneSettings));
   fs.writeFileSync(pc+'/settings.json',JSON.stringify({private:'pc',extension_settings:{disabledExtensions:['third-party/other']}}));
  }
  if(extra){
   fs.rmSync(pc+'/extensions/sample',{recursive:true});
   write('extensions/sample/index.js','// only-in-encrypted-bundle-789');
   write('extensions/two/manifest.json','{"version":"2"}');
   fs.mkdirSync(pc+'/extensions/other',{recursive:true});
   fs.writeFileSync(pc+'/extensions/other/manifest.json','{}');
  }
  await use(root,phone);
  const share=extra?(await (async()=>{
   const scanned=(await request('scan')).data;auth.token=scanned.token;
   return scanned.addons.filter(x=>x.scope==='用户'&&['sample','two'].includes(x.id)).map(x=>({key:'前端/'+x.id,code:x.code}));
  })()):[];
  assert((await relay('create',{settings:{members:[phone,pcId],preset:{name:'test',keys:['chats']},addons:extra?['用户/sample','用户/two']:['用户/sample'],scripts:newer?['shared','second']:['shared']}})).joined);
  assert((await relay('enter')).ready);
  if(newer){
   const originalSettings=fs.readFileSync(root+'/settings.json');
   write('settings.json','{}');
   assert.match((await call('cloudRelay',{head,cmd:'release'},true)).error,/来源缺少/);
   assert(!(await relay('status')).ref);
   write('settings.json',originalSettings);
  }
  if(extra){
   await call('cloudRelay',{head,cmd:'publish',share:[{key:'前端/sample',code:'stale'}],confirmCode:true},true);
   await call('cloudRelay',{head,cmd:'publish',share},true);
   const publication=await require('./relay-transfer.cjs')({Drive,files,request,method:'put',
    abort:()=>call('cloudRelay',{cmd:'publish',share,head,confirmCode:true},true),
    verify:async()=>assert(!(await relay('status')).ref),
    retry:()=>relay('publish',{share,confirmCode:true})});
   assert.equal(publication.ref.bundles.length,2);
  }
  const released=await relay('release');
  if(extra)assert.equal(released.ref.bundles.length,2);assert(!released.owner&&released.ref.point);
  await call('lock');await use(pc,pcId);
  await relay('status');await relay('join',{confirm:true});await relay('enter');
  let {plan}=await relay('pull');assert(!plan.baseline);
  if(extra){
   assert(plan.alignment.blocked);
   const rows=plan.alignment.diff.map(x=>({id:x.id,method:'direct'}));
   assert.equal(rows.length,2);
   assert(![...files.values()].some(f=>f.raw?.includes('only-in-encrypted-bundle-789')));
   const args={cmd:'align',head,confirm:true,planToken:plan.token,rows};
   await call('cloudRelay',{...args,planToken:'expired'},true);
   await call('cloudRelay',{...args,confirm:false},true);
   const aligned=await require('./relay-transfer.cjs')({Drive,files,request,method:'get',
    abort:()=>call('cloudRelay',args,true),
    verify:async()=>assert(!fs.existsSync(pc+'/extensions/sample/index.js')),
    retry:()=>relay('align',args)});
   assert.equal(aligned.aligned.count,2);
   assert.equal(fs.readFileSync(pc+'/extensions/sample/index.js','utf8'),'// only-in-encrypted-bundle-789');
   assert(fs.existsSync(pc+'/extensions/other/manifest.json'));
   const glob=app+'/public/scripts/extensions/third-party';
   fs.mkdirSync(glob,{recursive:true});
   fs.renameSync(pc+'/extensions/two',glob+'/two');
   ({plan}=await relay('pull'));
   assert(!plan.alignment.blocked);
   fs.renameSync(glob+'/two',pc+'/extensions/two');
   ({plan}=await relay('pull'));
  }
  if(newer){
   fs.renameSync(pc+'/extensions/sample',pc+'/extensions/Sample');
   ({plan}=await relay('pull'));assert(!plan.alignment.blocked);
  }
  await relay('resolve',{confirm:true,planToken:plan.token,resolve:'source'});
  if(newer){
   await call('timeRollback');
   assert(!fs.existsSync(pc+'/'+chat));
   const check=await relay('status');assert(check.recheck&&!check.applied);
   for(const cmd of ['publish','release'])await call('cloudRelay',{head,cmd},true);
   const review=await relay('pull');assert(review.plan&&!review.received);
   await relay('resolve',{confirm:true,planToken:review.plan.token,resolve:'source'});
   assert(!(await relay('status')).recheck);
  }
  assert.equal(fs.readFileSync(pc+'/'+chat,'utf8'),log('original-secret'));
  const local=JSON.parse(fs.readFileSync(pc+'/settings.json'));
  assert.equal(local.private,'pc');
  if(newer){
   assert.deepEqual(local.extension_settings.disabledExtensions,['third-party/other','third-party/Sample']);
   const folder=local.extension_settings.tavern_helper.script.scripts[0];
   assert.deepEqual(folder.scripts.map(s=>s.id).sort(),['second','shared']);
   folder.name='new';fs.writeFileSync(pc+'/settings.json',JSON.stringify(local));
  }else{
  assert.deepEqual(local.extension_settings.tavern_helper.script.scripts.map(x=>x.id),['pc','shared']);
  assert.deepEqual(local.extension_settings.disabledExtensions,['third-party/other','third-party/sample']);
  }
  fs.writeFileSync(pc+'/'+chat,log('pc-new'));
  await relay('release');await call('lock');await use(root,phone);
  await relay('status');await relay('enter');
  if(newer){
   const back=await relay('pull');assert(back.plan);
   await relay('resolve',{confirm:true,planToken:back.plan.token,resolve:'source'});
   const folderName=()=>JSON.parse(fs.readFileSync(root+'/settings.json')).extension_settings.tavern_helper.script.scripts[0].name;
   assert.equal(folderName(),'new');
   await call('timeRollback');assert.equal(folderName(),'original');
   const retry=await relay('pull');
   await relay('resolve',{confirm:true,planToken:retry.plan.token,resolve:'source'});
   assert.equal(folderName(),'new');
   console.log('PASS rollback barrier, missing script guard, cold start, case insensitive switches, multi-script rename and undo');
  }else assert.equal((await relay('pull')).changed,1);
  assert.equal(fs.readFileSync(root+'/'+chat,'utf8'),log('pc-new'));
  assert(![...files.values()].some(f=>f.raw?.includes('pc-new')));
  await nest.exit();global.fetch=localFetch;console.log('PASS encrypted phone → PC → phone, first-use review and incremental handoff');return;
 }
 if(process.env.NEST_LARGE){
  const large='chats/sample/large.jsonl',target=Math.round(109.38*1024*1024);
  function fill(file,letter){
   fs.mkdirSync(path.dirname(file),{recursive:true});
   const fd=fs.openSync(file,'w'),h=crypto.createHash('sha256');
   // Put a multibyte character across the first block boundary.
   const row=Buffer.from('{"mes":"'+letter.repeat(262135)+'雪"}\n');
   let left=target;
   while(left>=row.length+14){fs.writeSync(fd,row);h.update(row);left-=row.length;}
   const tail=Buffer.from('{"mes":"'+letter.repeat(left-11)+'"}\n');
   fs.writeSync(fd,tail);h.update(tail);fs.closeSync(fd);
   assert.equal(fs.statSync(file).size,target);return h.digest('hex');
  }
  const hashFile=async file=>{
   const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');
  };
  const first=fill(root+'/'+large,'a');
  await call('timeCapture');
  assert.equal((await call('timeList',{query:'large.jsonl'})).items[0].size,target);
  const point=await call('timeBeaconCreate',{name:'large'});
  assert.equal(point.count,3);
  await call('cloudPush');
  for(let n=0;n<2000&&(await call('driveStatus')).active;n++)await delay(30);
  assert.equal((await call('driveStatus')).pending,0);
  await call('lock');const pc=tmp+'/large-pc';fs.mkdirSync(pc);activeRoot=pc;delete auth.id;
  auth.token=(await request('scan')).data.token;
  auth.id=(await request('bind',{state:'new',name:'pc'})).data.id;
  await authorize();await call('driveJoin',{remote:auth.seed||remote,shelf:!!auth.seed,recovery:v.recovery});
  auth.handle=(await call('unlock',{password})).handle;
  const file=pc+'/'+large,second=fill(file,'b');
  const args={remote,point:point.id,keys:['chats'],mode:'keep'};
  const preview=await call('cloudPlan',args);
  assert(preview.changes.some(x=>x.rel===large&&x.type==='覆盖'));
  assert.equal(await hashFile(file),second);
  await call('cloudApply',{...args,token6:preview.token});
  assert.equal(await hashFile(file),first);
  await call('timeRollback');assert.equal(await hashFile(file),second);
  await nest.exit();global.fetch=localFetch;
  console.log('PASS 109.38 MiB, encrypted history, beacon, cloud, preview, replacement, rollback');return;
 }
 if(process.env.NEST_SIX){
  write('extensions/example/manifest.json','{"version":"1"}');
  write('extensions/example/LICENSE','first\nsecond\n');
  const point=await call('timeBeaconCreate',{name:'phone'});
  assert.equal(point.count,2);
  assert.equal((await call('driveStatus')).pending,1);
  await call('timeBeaconSave',{options:{follow:false,keys:['@personas','@regex'],presets:[],auto:false,exit:false}});
  const settingsPoint=await call('timeBeaconCreate',{name:'settings'});
  await call('timeBeaconSave',{options:{follow:true,presets:[],auto:true,exit:true}});
  write(chat,log('second'));await call('timeCapture',{exit:true});
  const latest=(await call('timeBeaconStatus')).points[0];assert.notEqual(latest.id,point.id);
  assert.equal(latest.count,2);
  await push();await call('lock');
  const pc=tmp+'/pc';fs.mkdirSync(pc);activeRoot=pc;delete auth.id;
  auth.token=(await request('scan')).data.token;
  auth.id=(await request('bind',{state:'new',name:'pc'})).data.id;
  await authorize();await call('driveJoin',{remote:auth.seed||remote,shelf:!!auth.seed,recovery:v.recovery});
  auth.handle=(await call('unlock',{password})).handle;
  assert.equal((await call('cloudBeacons',{remote})).points.at(-1).name,'phone');
  const put=(p,t)=>{fs.mkdirSync(path.dirname(pc+'/'+p),{recursive:true});fs.writeFileSync(pc+'/'+p,t);};
  const text=p=>fs.readFileSync(pc+'/'+p,'utf8');
  const extra='chats/b/extra.jsonl';
  put(chat,log('old'));put(extra,log('only'));put(group,log('keep'));
  const args={remote,point:point.id,keys:['chats'],mode:'keep'};
  const plan=()=>call('cloudPlan',args);
  const apply=(preview,fail=false)=>call('cloudApply',{...args,token6:preview.token},fail);
  put('extensions/example/manifest.json','{"version":"1"}');
  put('extensions/example/LICENSE','first\r\nsecond\r\n');
  const identical=(await plan()).alignment;
  assert.equal(identical.blocked,false);
  assert.deepEqual(identical.diagnostics.find(d=>d.id==='用户/example').files,[{kind:'format',file:'LICENSE'}]);
  put('extensions/example/LICENSE','changed\n');
  const edited=await plan();assert(edited.alignment.blocked);await apply(edited,true);
  assert.equal(edited.alignment.diagnostics.find(d=>d.id==='用户/example').counts.content,1);
  assert(!JSON.stringify(edited.alignment).includes('"entries":'));
  put('extensions/example/LICENSE','first\r\nsecond\r\n');
  const stale=await plan();put(chat,log('new'));await apply(stale,true);
  fs.writeFileSync(app+'/package.json','{"version":"1.20.1"}');
  const mismatch=await plan();assert(mismatch.alignment.blocked&&!mismatch.alignment.eligible);await apply(mismatch,true);
  fs.writeFileSync(app+'/package.json','{"version":"1.19.0"}');
  await apply(await plan());assert.equal(text(chat),log('original-secret'));assert.equal(text(extra),log('only'));
  args.mode='increment';put(chat,log('pc changed'));assert.equal((await plan()).changes.find(i=>i.rel===chat).type,'保留');
  args.point=latest.id;assert.equal((await plan()).changes.find(i=>i.rel===chat).type,'冲突');
  await apply(await plan(),true);
  put(chat,log('original-secret'));
  await call('cloudApply',{...args,automatic:true,token6:(await plan()).token});
  assert.equal(text(chat),log('second'));
  await call('timeRollback');put(chat,log('pc changed'));
  args.point=point.id;args.mode='mirror';
  const rename=fs.unlinkSync;let injected=false;
  fs.unlinkSync=a=>{if(a===pc+'/'+extra&&!injected){injected=true;assert.equal(text(chat),log('original-secret'));throw Error('disk');}return rename(a);};
  await apply(await plan(),true);fs.unlinkSync=rename;assert(injected);assert.equal(text(chat),log('pc changed'));assert.equal(text(extra),log('only'));
  await apply(await plan());assert(!fs.existsSync(pc+'/'+extra));assert.equal(text(group),log('keep'));
  await call('timeRollback');assert.equal(text(extra),log('only'));assert.equal(text(chat),log('pc changed'));
  fs.symlinkSync(root,pc+'/chats/link');await call('cloudPlan',args,true);fs.unlinkSync(pc+'/chats/link');
  put('settings.json',JSON.stringify({secret:'retain',extension_settings:{local:true,regex:[5]}}));
  args.keys=['@regex'];args.point=settingsPoint.id;args.mode='keep';
  await apply(await plan());
  assert.deepEqual(JSON.parse(text('settings.json')),{secret:'retain',extension_settings:{local:true,regex:[1]}});
  await call('timeRollback');assert.deepEqual(JSON.parse(text('settings.json')).extension_settings.regex,[5]);
  const before=await call('storeInfo');
  await call('storeMove',{target:tmp+'/elsewhere',confirm:true});
  auth.token=(await request('scan')).data.token;
  auth.handle=(await call('unlock',{password})).handle;
  const after=await call('storeInfo');assert.equal(after.old,before.dir);assert(after.dir.startsWith(tmp+'/elsewhere'));
  assert.equal((await call('cloudBeacons',{remote})).points.at(-1).name,'phone');
  await call('storeClean',{confirm:true});assert(!fs.existsSync(after.old));
  await nest.exit();global.fetch=localFetch;console.log('PASS two devices, beacon cloud, stale, versions, subset, mirror, rollback, links, storage, auth');return;
 }
 const old=await call('cloudHistory',{remote});assert.equal(old.total,2);
 fs.unlinkSync(root+'/'+chat);await call('timeCapture');await push();
 const trash=await call('cloudHistory',{remote,trash:true});assert.equal(trash.total,1);
 await call('cloudSettings',{...prefs,policy:'keep'});await push();
 assert.equal((await call('cloudHistory',{remote})).total,2);
 await call('cloudSettings',{...prefs,policy:'confirm'});assert.equal((await push()).approval,1);
 const approval=await call('cloudDeletes');assert.equal(approval.items.length,1);
 await call('cloudPush',{confirm:true,items:['wrong-id']});
 while((await call('driveStatus')).active)await delay(20);
 assert.equal((await call('cloudHistory',{remote})).total,2);
 await call('cloudSettings',prefs);await push();
 assert.equal((await call('cloudHistory',{remote,trash:true})).total,1);
 const oldBlock=[...files.values()].find(i=>i.name.endsWith('.pack'));
 assert(oldBlock);
 const pv=await call('preferences5',{remember:true,minutes:19});
 assert.equal(pv.minutes,19);assert(pv.ticket);
 await call('lock');auth.handle=(await call('unlock',{ticket:pv.ticket})).handle;
 await call('cloudSettings',{...prefs,policy:'confirm'});
 await push();
 const confirm=await call('cloudDeletes');
 const snapshot=structuredClone([...files.entries()]);
 const origFetch=global.fetch;
 global.fetch=async(url,o)=>{
  if(o.method==='PATCH'){
   assert.deepEqual(JSON.parse(o.body),{trashed:true});
   assert(files.delete(url.split('/').at(-1)));return Response.json({});
  }
  return origFetch(url,o);
 };
 await call('cloudPush',{confirm:true,items:confirm.items});
 while((await call('driveStatus')).active)await delay(20);
 assert.equal((await call('cloudHistory',{remote,trash:true})).total,0);
 assert.equal((await call('cloudHistory',{remote})).total,1);
 global.fetch=origFetch;
 files.clear();for(const [id,f] of snapshot)files.set(id,{...f,raw:f.raw&&Buffer.from(f.raw)});
 console.log('PASS keep, recycle, reject mismatched confirmation, confirm removal, preferences');
 await call('lock');
 const vault=tmp+'/.migratory-nest/'+scan.scope+'/encrypted/'+v.id;
 fs.renameSync(vault,vault+'.offline');
 await call('driveJoin',{remote,password:'invalid-password'},true);
 await call('driveJoin',{remote,recovery:v.recovery});
 auth.handle=(await call('unlock',{password})).handle;
 const args={remote,entry:trash.items[0].id};
 const damaged=[...files.values()].filter(i=>i.name.endsWith('.pack'));
 for(const f of damaged)f.raw[0]^=1;
 await call('cloudRecover',args,true);
 for(const f of damaged)f.raw[0]^=1;
 const oldGet=Drive.prototype.get;
 let holdHistory=true,historyGets=0;
 Drive.prototype.get=async function(id,...params){
  if(damaged.some(f=>f.id===id)){
   historyGets++;
   for(let i=0;holdHistory&&i<3000;i++)await delay(10);
  }
  return oldGet(id,...params);
 };
 const interrupted=call('cloudRecover',args,true);
 for(let i=0;!historyGets&&i<3000;i++)await delay(10);
 const historyState=(await request('progress',{watch42:true})).data.time.active;
 assert(historyState.transfer&&historyState.direction==='receive');
 const historyControl=shelfControl=>request('progress',{watch42:true,taskId:historyState.id,shelfControl});
 assert.equal((await historyControl('pause')).code,200);
 holdHistory=false;await delay(250);
 assert((await request('progress',{watch42:true})).data.time.active.pausedAt);
 assert.equal((await historyControl('cancel')).code,200);
 await interrupted;
 assert.equal(historyGets,1);
 await call('lock');auth.handle=(await call('unlock',{password})).handle;
 const restored=await call('cloudRecover',args);
 assert.equal(historyGets,1,'history recovery fetched a verified pack twice');
 Drive.prototype.get=oldGet;
 console.log('PASS history pause/cancel and restore after relocking without repeating the GET');
 assert((await call('timeExport',{entry:restored.id})).equals(Buffer.from(log('original-secret'))));
 assert(!fs.existsSync(root+'/'+chat));await nest.exit();
 global.fetch=localFetch;
 console.log('PASS PKCE callback, queue restart, resumable transfer, privacy, trash, recovery, tamper, no overwrite');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{force:true,recursive:true}));
}
