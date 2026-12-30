import {strict as assert} from 'node:assert';
import fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {gzipSync} from 'node:zlib';
import {pack,alignBatch,uniqueSource,cloneExact} from './qiyu.mjs';
import {addonHash} from './fingerprint.mjs';
import {inspectGit} from './feathers.mjs';
import {compare} from './migration.mjs';
const dir=await fs.mkdtemp(path.join(tmpdir(),'nest-qiyu-'));
const source={root:dir+'/phone',base:dir+'/a'},target={root:dir+'/pc',base:dir+'/b'};
const global=target.base+'/public/scripts/extensions/third-party',user=target.root+'/extensions';
const info=async(p,id,scope='用户')=>({id,scope,version:JSON.parse(await fs.readFile(p+'/manifest.json')).version,...await inspectGit(p),...await addonHash(p)});
const env=(...addons)=>({host:{version:'1.0'},addons});
async function fixture(p,version){
 await fs.mkdir(p,{recursive:true});
 await fs.writeFile(p+'/manifest.json',JSON.stringify({version}));
 await fs.writeFile(p+'/index.js','// '+version);
}
const quiet=async()=>{};
try{
 await fs.mkdir(global,{recursive:true});await fs.mkdir(user,{recursive:true});
 const remote=source.root+'/extensions/a';
 await fixture(remote,'2');await fixture(global+'/a','1');await fixture(user+'/private','3');
 const a=await info(remote,'a'),l=await info(global+'/a','a','全局');
 const payload=await pack(source,a),read=async()=>payload;
 const row={id:'用户/a',method:'direct',bundle:true,local:l,remote:a};
 await assert.rejects(alignBatch(target,[{...row,local:null}],read,quiet),/另一目录/);
 await assert.rejects(alignBatch(target,[row],async()=>gzipSync(JSON.stringify([[['..','escape'],'YQ==']])),quiet));
 await assert.rejects(alignBatch(target,[row],async()=>gzipSync('[]'),quiet));
 const b={id:'用户/b',remote:{...a,id:'b'},bundle:true,method:'direct'};
 await assert.rejects(alignBatch(target,[row,b],async x=>x.id===row.id?payload:Buffer.from('bad'),quiet));
 let fences=0;
 await assert.rejects(alignBatch(target,[row,b],read,async()=>{if(++fences===2)throw Error('changed');}),/changed/);
 assert.equal((await info(global+'/a','a')).code,l.code);
 await assert.rejects(fs.stat(user+'/b'));
 const result=await alignBatch(target,[row,b],read,quiet);
 assert.equal((await info(result.backups[0].path,'a')).code,l.code);
 assert.equal((await info(user+'/private','private')).version,'3');
 const ok=await info(global+'/a','a','全局');
 assert(!compare(env(ok),env(a),[],'ask',{},true).blocked);
 assert.equal(uniqueSource(env(ok),['用户/a'])[0],ok);
 await fixture(user+'/a','9');
 const plan=async()=>compare(env(ok,await info(user+'/a','a')),env(a),[],'ask',{},true).diff;
 await assert.rejects(alignBatch(target,await plan(),read,quiet),/副本不一致/);
 await fixture(user+'/a','2');
 const moved=await alignBatch(target,await plan(),read,quiet);
 assert.equal((await info(moved.backups[0].path,'a')).code,a.code);
 await assert.rejects(fs.stat(user+'/a'));await fs.stat(global+'/a');
 await fs.writeFile(remote+'/secrets.json','{}');await assert.rejects(pack(source,a),/敏感/);
 await fs.symlink(remote,user+'/link','dir');
 await assert.rejects(alignBatch(target,[{...b,remote:{...a,id:'link'}}],read,quiet));
 const late=user+'/late';
 await fixture(late,'1');
 await fs.mkdir(late+'/data');await fs.writeFile(late+'/data/value','before');
 const local=await info(late,'late');
 const updated={...row,local,remote:{...a,id:'Late'},id:'用户/Late'};
 let count=0;
 const writeLate=async()=>{if(!count++)await fs.writeFile(late+'/data/value','during');};
 const after=await alignBatch(target,[updated],read,writeLate);
 assert.equal(await fs.readFile(late+'/data/value','utf8'),'during');
 assert.equal(await fs.readFile(after.backups[0].path+'/data/value','utf8'),'during');
 const active=await info(late,'late');
 assert(!compare(env(active),env(updated.remote),[],'ask',{},true).blocked);
 let calls=0;
 await assert.rejects(alignBatch(target,[{...updated,local:active}],read,async()=>{
  if(++calls===2){await fs.writeFile(late+'/data/value','after');throw Error('stop');}
 }),/stop/);
 assert.equal(await fs.readFile(late+'/data/value','utf8'),'after');
 console.log('PASS case-only identity, live data preserved on install and rollback');
 const repo=dir+'/origin';
 const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 await fixture(repo,'1');git(repo,'init','-b','topic/test');
 function commit(){git(repo,'add','.');git(repo,'-c','user.name=test','-c','user.email=t@example.org','commit','-m','fixture');}
 commit();
 const first=await info(repo,'git');first.source='github.com/fixture/demo';
 await fixture(repo,'2');commit();
 const run=async(cwd,...args)=>{
  if(args[0]==='clone')args[args.length-2]=repo;
  return git(cwd,...args);
 };
 const gitRow={id:'用户/git',remote:first,method:'git'};
 await alignBatch(target,[gitRow],null,quiet,(p,item)=>cloneExact(p,item,run));
 assert.equal(git(user+'/git','rev-parse','HEAD'),first.revision);
 assert.equal(git(user+'/git','branch','--show-current'),'topic/test');
 await assert.rejects(cloneExact(repo,{...first,branch:'-bad'},run));
 console.log('PASS exact Git revision, cross-scope reuse, private extension, backups, duplicate handling, rejected links, path traversal, secrets, staging failure and loss of ownership rollback');
}finally{await fs.rm(dir,{force:true,recursive:true});}
