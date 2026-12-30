import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fingerprint,addonHash,limitDetails,details} from './fingerprint.mjs';
import {compare} from './migration.mjs';

const fp=(s,name='LICENSE')=>fingerprint([Buffer.from(s)],name);
const split=Buffer.from('第一行\r\n第二行\r\n尾\r');
const streamed=await fingerprint([...split].map(byte=>Buffer.from([byte])),'NOTICE');
assert.equal(streamed[0],(await fp('第一行\n第二行\n尾\r'))[0]);
assert.notEqual(streamed[0],streamed[1]);
for(const [a,b,name] of [
 ['a\r\n','a\n','image.png'],['a\r\n','a\n','test.bin'],
 ['a\r\n\0','a\n\0'],['a\r','a\n'],['a','a\n'],['\ufeffa','a'],
 [[13,10,255],[10,255]],['a\r\n b','a\nb']
])assert.notEqual((await fp(a,name))[0],(await fp(b,name))[0]);
const late=await fingerprint([Buffer.from('a\r\n'),Buffer.from([0xff])],'raw');
assert.equal(late.length,1);
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'nest63-'));
try{
 const file=n=>path.join(tmp,n);
 const save=(n,v)=>fs.writeFile(file(n),v);
 const big='x'.repeat(8388608);
 await save('LICENSE','abc\r\ndef\r\n');
 await save('script.custom',big+'\r\n');
 const a=await addonHash(tmp);
 await save('LICENSE','abc\ndef\n');
 await save('script.custom',big+'\n');
 const b=await addonHash(tmp);
 const env=x=>({host:{version:'1.20.1',fingerprintVersion:63},addons:[{...x,id:'A',scope:'全局',version:'1.0'}]});
 const result=compare(env(a),env(b),[]);
 assert.equal(result.blocked,false);
 assert.equal(result.diagnostics[0].counts.format,2);
 const old=env(a);delete old.host.fingerprintVersion;
 assert(compare(env(b),old,[]).blocked);
 await save('LICENSE','edited\n');await save('extra','1');await fs.unlink(file('script.custom'));
 const c=await addonHash(tmp);
 const changed=compare(env(c),env(b),[]);
 assert.equal(changed.blocked,true);
 assert.deepEqual(changed.diagnostics[0].counts,{format:0,content:1,local:1,remote:1});
 limitDetails([c],0);
 assert(details(c,b).partial);
 assert.equal(details(c,b).counts.remote,0);
 assert(compare(env(c),env(b),[]).blocked);
 console.log('PASS extensionless text, UTF-8 boundaries, raw bytes, large files, content, missing, limits and old beacons');
}finally{await fs.rm(tmp,{recursive:true,force:true});}
