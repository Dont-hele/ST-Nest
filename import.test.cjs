// Real encrypted archive, in-process plugin routes. No external calls.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url'),crypto=require('node:crypto');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nest-import-'));
process.env.HOME=process.env.USERPROFILE=tmp;
const root=tmp+'/data/user',app=tmp+'/st',plugin=app+'/plugins/ST-Nest';
const step=524288,sha=v=>crypto.createHash('sha256').update(v).digest('hex');
let nest,auth={},routes={};
async function start(){
 if(nest)await nest.exit();
 nest=await import(pathToFileURL(plugin+'/index.mjs')+'?restart='+crypto.randomUUID());
 await nest.init({post:(r,fn)=>routes[r]=fn});
 const scan=await request('scan');auth.token=scan.token;
 if(!auth.id)auth.id=(await request('bind',{state:'new',name:'test'})).id;
 return tmp+'/.migratory-nest/'+scan.scope;
}
async function request(route,body={},status=200){
 const res={code:200,set(){},json(v){this.data=v;},status(c){this.code=c;return this;}};
 await routes['/'+route]({socket:{remoteAddress:'127.0.0.1'},user:{profile:{admin:true},directories:{root}},body:{...auth,...body}},res);
 assert.equal(res.code,status,body.op+' '+res.data?.error);return res.data;
}
(async()=>{
 fs.mkdirSync(plugin,{recursive:true});
 for(const f of fs.readdirSync(__dirname))if(f.endsWith('.mjs')&&!f.endsWith('.test.mjs')||f==='package.json')
  fs.copyFileSync(path.join(__dirname,f),plugin+'/'+f);
 fs.writeFileSync(app+'/package.json','{"version":"1.20.1"}');
 fs.mkdirSync(root+'/chats/fixture',{recursive:true});
 const source=Buffer.from(JSON.stringify({name:'test',mes:crypto.randomBytes(step*3).toString('base64')})+'\n');
 fs.writeFileSync(root+'/chats/fixture/x.jsonl',source);
 const vault=await start(),top=vault+'/encrypted',password='import-fixture-test';
 const api=(op,params={},status)=>request('vault',{op,...params},status);
 const v=await api('new',{password,name:'test'});
 auth.handle=v.handle;auth.box=v.id;
 const archive=(await api('save',{keys:['chats'],bytes:source.length,count:1})).items[0].id;
 const {name}=await api('disk',{archive});
 const raw=fs.readFileSync(top+'/'+v.id+'/exports/'+name);
 const args={parallel:true,size:raw.length,fileKey:sha(raw)},indexes=Array.from({length:Math.ceil(raw.length/step)},(_,i)=>i);
 assert(indexes.length>=3);
 const send=(upload,i,bad=false,status=200)=>{
  const data=Buffer.from(raw.subarray(i*step,(i+1)*step));
  if(bad)data[0]^=1;
  return api('upload',{parallel:true,upload,offset:i*step,sha:sha(data),data:data.toString('base64')},status);
 };
 await api('startUpload',{...args,fileKey:'../../bad'},400);
 const a=await api('startUpload',args);assert.deepEqual(a.chunks,[]);
 await Promise.all([send(a.id,2),send(a.id,0),send(a.id,1,true)]);
 await api('cancelUpload',{upload:a.id});
 await send(a.id,1,false,400);
 const b=await api('startUpload',args);
 assert.notEqual(a.id,b.id);assert.equal(b.chunks.length,3);
 assert.notEqual(b.chunks[1].sha,sha(raw.subarray(step,step*2)));
 await send(b.id,1);await send(b.id,1,false,400);
 await start();
 const scratch=top+'/'+fs.readdirSync(top).find(n=>n.startsWith('.incoming77-')&&!n.endsWith('.parts'));
 const fd=fs.openSync(scratch,'r+');fs.writeSync(fd,Buffer.from([raw[2*step]^1]),0,1,2*step);fs.closeSync(fd);
 const c=await api('startUpload',args);
 assert.deepEqual(c.chunks.map(x=>x.offset),[0,step]);
 await send(b.id,2,false,400);
 await Promise.all(indexes.slice(2).map(i=>send(c.id,i)));
 const restored=await api('import',{upload:c.id,password});
 assert(!fs.existsSync(scratch)&&!fs.existsSync(scratch+'.parts'));
 assert(fs.readFileSync(vault+'/'+restored.id+'/data/chats/fixture/x.jsonl').equals(source));
 console.log('PASS .nest cancel, restart, stale ID rejection, reordered chunks, collision replacement, corruption recovery, authenticated import and cleanup');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await nest?.exit();fs.rmSync(tmp,{recursive:true,force:true});});
