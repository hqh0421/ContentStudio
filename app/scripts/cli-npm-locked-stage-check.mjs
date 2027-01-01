import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';
import {auditLockedStage,verifyInstalledStageArchives} from '../lib/cli-npm-locked-stage-candidate.js';
const base=fs.mkdtempSync(path.join(os.tmpdir(),'cs-locked-stage-'));
try{
 const root=path.join(base,'root'),cache=path.join(base,'cache'), name='@tencent-ai/codebuddy-code',version='2.192.0',key='node_modules/'+name;
 const pkg=path.join(root,...key.split('/'));
 fs.mkdirSync(pkg,{recursive:true}); fs.mkdirSync(cache);
 const bytes=Buffer.from('synthetic archive never extracted');
 const hex=createHash('sha512').update(bytes).digest('hex'), integrity='sha512-'+Buffer.from(hex,'hex').toString('base64');
 const tar=path.join(cache,'_cacache','content-v2','sha512',hex.slice(0,2),hex.slice(2,4),hex.slice(4));
 fs.mkdirSync(path.dirname(tar),{recursive:true});fs.writeFileSync(tar,bytes);
 const manifest={dependencies:{[name]:version}};
 const lock={lockfileVersion:3,packages:{'':manifest,[key]:{version,integrity,resolved:'https://registry.npmjs.org/'+name+'/-/codebuddy-code-'+version+'.tgz'}}};
 const write=(p,x)=>fs.writeFileSync(p,JSON.stringify(x));
 write(path.join(root,'package.json'),manifest);write(path.join(pkg,'package.json'),{name,version});
 function spec(){const file=path.join(root,'package-lock.json');write(file,lock);return {root,cache,pin:{name,version,integrity,lockSha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')}};}
 let x=spec();assert.equal(auditLockedStage(x).length,1);assert.equal((await verifyInstalledStageArchives(x)).installed,1);
 assert.throws(()=>auditLockedStage({...x,pin:{...x.pin,lockSha256:'0'.repeat(64)}}));
 fs.writeFileSync(tar,'tampered');await assert.rejects(verifyInstalledStageArchives(x));fs.writeFileSync(tar,bytes);
 const extra=path.join(root,'node_modules','extra');fs.mkdirSync(extra);await assert.rejects(verifyInstalledStageArchives(x));fs.rmdirSync(extra);
 const prior=lock.packages[key].resolved;lock.packages[key].resolved='https://example.invalid/file';assert.throws(()=>auditLockedStage(spec()));lock.packages[key].resolved=prior;
 lock.packages['node_modules/../bad']={version,integrity,resolved:prior};assert.throws(()=>auditLockedStage(spec()));delete lock.packages['node_modules/../bad'];
 lock.packages['node_modules/dep']={version:'1.0.0',integrity,resolved:'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz'};await assert.rejects(verifyInstalledStageArchives(spec()));
 lock.packages['node_modules/dep'].optional=true;lock.packages['node_modules/dep'].os=['!'+process.platform];assert.equal((await verifyInstalledStageArchives(spec())).installed,1);
 console.log('PASS locked archive identity, cache tamper, extra/missing closure, incompatible optional, registry/path and pin denial');
}finally{assert.equal(path.dirname(base),os.tmpdir());assert(path.basename(base).startsWith('cs-locked-stage-'));fs.rmSync(base,{recursive:true,force:true});}
