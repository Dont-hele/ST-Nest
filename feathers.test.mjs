import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {inspectGit,origin,plannedRepo,backupChanges,classify} from './feathers.mjs';
import {compare} from './migration.mjs';

for(const host of ['github.com','gitlab.com','gitee.com','codeberg.org']){
 for(const url of ['https://user:pass@'+host+'/','git@'+host+':','ssh://git@'+host+'/']){
  assert.equal(origin(url+'org/sub/project.git'),host+'/org/sub/project');
 }
}
for(const bad of ['https://github.com.evil/org/repo','https://gitlab.com/../repo','file:///org/repo','https://host/org/name','https://github.com/org/name?token=private'])assert.equal(origin(bad),'');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'nest-git-'));
const git=(cwd,...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','commit.gpgsign=false','-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8'});
const dir=path.join(tmp,'app'),file=path.join(dir,'public/css/loader.css');
try{
 fs.mkdirSync(path.dirname(file),{recursive:true});
 assert.equal((await inspectGit(dir)).state,'none');
 git(dir,'init','-q');
 assert.equal((await inspectGit(dir)).state,'broken');
 fs.writeFileSync(file,'body {}\n');
 git(dir,'add','.');git(dir,'commit','-qm','initial');
 git(dir,'pack-refs','--all');
 const missing=await inspectGit(dir);
 assert.equal(missing.state,'clean');assert.equal(missing.source,'');
 git(dir,'remote','add','origin','https://gitlab.com/example/JS-Slash-Runner');
 const local={...await inspectGit(dir),id:'test',scope:'global',version:'1',code:'abc'};
 assert.equal(local.state,'clean');assert.equal(local.dirty,false);
 assert.equal(local.source,'gitlab.com/example/JS-Slash-Runner');
 assert.equal(local.revision,git(dir,'rev-parse','HEAD').trim());
 let tries=0;
 const failed=await inspectGit(dir,async()=>{tries++;throw Object.assign(Error(),{killed:true});});
 assert.equal(tries,2);assert.equal(failed.state,'unknown');assert.equal(failed.dirty,null);
 fs.writeFileSync(path.join(dir,'extra'),'x');
 assert.equal((await inspectGit(dir)).state,'dirty');
 fs.unlinkSync(path.join(dir,'extra'));
 const remote={...local,source:'github.com/another/JS-Slash-Runner',revision:'b'.repeat(40)};
 const env=a=>({addons:[a],host:{version:'1.2.3'}});
 const check=(policy,choice,b=remote)=>compare(env(local),env(b),[],policy,{'global/test':choice});
 assert.equal(local.branch,git(dir,'branch','--show-current').trim());
 assert.equal(check('keep',null,{...local,branch:'different'}).blocked,true);
 assert.equal(compare({...env(local),host:{version:'1',git:{branch:'release'}}},{...env(local),host:{version:'1',git:{branch:'staging'}}},[]).blocked,true);
 assert.equal(check().blocked,false);
 assert.equal(check().sources.length,1);
 assert.equal(check('ask').blocked,true);
 assert.equal(check('ask','keep').blocked,false);
 assert.equal(check('ask','match').blocked,true);
 assert.equal(plannedRepo(check('match').diff[0]),remote.source);
 const changed=check('keep',null,{...remote,code:'xyz'}).diff[0];
 assert.equal(plannedRepo(changed),local.source);assert.equal(changed.direct,false);
 assert.equal(check('keep',null,{...remote,version:'2',state:'dirty'}).diff[0].direct,true);
 fs.appendFileSync(file,'/* Hide splash logo */\n#loader.splash-screen .splash-logo {\n    display: none !important;\n}\n');
 const saved=backupChanges(dir,tmp,git);
 assert.equal(saved.recognized,true);
 const patch=path.join(saved.folder,'source.patch'),content=fs.readFileSync(file);
 git(dir,'stash','push','-q','--',...saved.files);
 git(dir,'apply','--check',patch);git(dir,'apply',patch);
 assert.deepEqual(fs.readFileSync(file),content);
 fs.appendFileSync(file,'unknown\n');
 assert.equal(backupChanges(dir,tmp,git).recognized,false);
 git(dir,'add','.');
 assert.equal((await inspectGit(dir)).dirty,true);
 assert.equal(backupChanges(dir,tmp,git).recognized,false);
 assert.equal(classify('diff --git a/x b/x\n+++ b/x\n@@ -1 +1 @@\n+// baibaoku regex bridge:start').get('x'),'含柏宝库标记 · 需核对');
 console.log('PASS Git hosts, independent states, retry, mirrors, policy, backups, replay and mixed edits');
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
