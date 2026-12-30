import {execFileSync} from 'node:child_process';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {mkdtemp,writeFile,readFile,copyFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {checkedLauncher} from './updater.mjs';
const dir=await mkdtemp(join(tmpdir(),'guard-test-'));
try{
 await copyFile(new URL('./guardian.mjs',import.meta.url),join(dir,'guardian.mjs'));
 await writeFile(join(dir,'index.mjs'),`
  import fs from 'node:fs';
  export function tail(j){fs.writeFileSync(new URL('./out',import.meta.url),String(j.key[0]));}
  export function exit(){}
 `);
 const child=fork(join(dir,'guardian.mjs'),['--watch-parent'],{serialization:'advanced'});
 const done=once(child,'exit');
 for(const n of [1,2])await new Promise((resolve,reject)=>child.send({key:Buffer.alloc(32,n)},err=>err?reject(err):resolve()));
 child.disconnect();
 assert.equal((await done)[0],0);
 assert.equal(await readFile(join(dir,'out'),'utf8'),'2');
 execFileSync('git',['init','-q','-b','release',dir]);
 await writeFile(join(dir,'UpdateAndStart.bat'),'echo unexpected');
 assert.throws(()=>checkedLauncher(dir));
 console.log('PASS IPC disconnect, latest job only, modified launcher rejected');
}finally{await rm(dir,{recursive:true,force:true});}
