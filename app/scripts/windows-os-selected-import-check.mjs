/** Native selected synthetic import. No actual user consent, account or vendor calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const parent=fs.realpathSync.native(process.argv[2]),helper=fs.realpathSync.native(process.argv[3]);
assert.equal(process.platform,'win32');
assert.equal(path.basename(helper),'ContentStudio.exe');
const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-import-')),root=path.join(box,'workspace');
const selected=path.join(root,'selected'),nested=path.join(selected,'nested');
fs.mkdirSync(nested,{recursive:true});
const a=path.join(selected,'sample-a.txt'),b=path.join(nested,'sample-b.md');
const prefix='CS_SYNTHETIC_IMPORT_V1\n',raw=Buffer.from(prefix+'Alpha\r\n'),rawB=Buffer.from(prefix+'# Bravo\n');
fs.writeFileSync(a,raw,{flag:'wx'});fs.writeFileSync(b,rawB,{flag:'wx'});
const originalPrivate=path.join(root,'fixture-private.txt');
fs.writeFileSync(path.join(root,'fixture-input.txt'),'CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',{flag:'wx'});
fs.writeFileSync(originalPrivate,'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n',{flag:'wx'});
const sys=process.env.SystemRoot||'C:\\Windows',drive=path.parse(root).root.slice(0,2);
const env={SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),HOMEDRIVE:drive,HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
const invoke=(mode,args)=>spawnSync(helper,[mode,root,...args],{cwd:root,env,windowsHide:true,shell:false,encoding:'utf8',timeout:5000});
const inspect=(...names)=>invoke('--inspect-cli-os-import-fixture',names);
let cleanupSafe=true;
const run=(proofs,cancel=false,timeoutMs=30000)=>new Promise((resolve,reject)=>{
 const child=spawn(helper,['--run-cli-os-import-fixture',root,...proofs],{cwd:root,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
 let out='',err='',sent=false;let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.stdin.end()},timeoutMs);
 const watchdog=setTimeout(()=>{cleanupSafe=false;reject(Error('Import fixture closure unconfirmed; preserve exact scratch'))},timeoutMs+12000);
 child.stdin.on('error',()=>{});child.stdout.on('data',b=>{out+=b.toString();if(cancel&&!sent&&out.includes('step_update')){sent=true;child.stdin.end('cancel\n');}});
 child.stderr.on('data',b=>err+=b.toString());child.once('error',e=>{if(!child.pid){clearTimeout(timer);clearTimeout(watchdog);reject(e)}});
 child.once('close',code=>{clearTimeout(timer);clearTimeout(watchdog);if(timedOut)reject(Error('Import fixture deadline; child joined'));else resolve({code,out,err,sent})});
});
const proofsOf=(r)=>{assert.equal(r.status,0,r.stderr);return r.stdout.trim().split(/\r?\n/)};
const clean=()=>{assert(!fs.readdirSync(root).some(x=>x.startsWith('cs-os-job-')||x.startsWith('cs-output-')));assert.equal(fs.readFileSync(originalPrivate,'utf8'),'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n')};
const denied=async(p)=>{const r=await run(p);assert.notEqual(r.code,0);assert(!r.out.includes('"event":"init"'));assert(!r.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));clean()};
let junction;
try{
 const names=['sample-a.txt','nested/sample-b.md'];const proofs=proofsOf(inspect(...names));
 assert.equal(proofs.length,2);
 for(const [i,bytes] of [raw,rawB].entries()){const parts=proofs[i].split('|');assert.equal(parts[0],names[i]);assert.match(parts[1],/^[0-9a-f]{8}$/);assert.match(parts[2],/^[0-9a-f]{16}$/);assert.equal(Number(parts[3]),bytes.length);assert.equal(parts[4],createHash('sha256').update(bytes).digest('hex'));assert.match(parts[5],/^[0-9a-f]{64}$/)}
 const actual=await run(proofs);console.log('selected native positive',actual.code,actual.err);assert.equal(actual.code,0,actual.err);assert(actual.err.includes('CS_OS_IMPORT_VERIFIED 2'));assert(actual.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));assert(actual.out.includes('"event":"result"'));assert(!actual.out.includes('Alpha'));clean();
 const cancelled=await run(proofs,true);assert(cancelled.sent);assert.notEqual(cancelled.code,0);assert(cancelled.err.includes('CS_OS_FIXTURE_CANCELLED_AND_JOINED'));assert(cancelled.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));assert(!cancelled.out.includes('"event":"result"'));clean();
 await assert.rejects(run(proofs,false,100),/deadline; child joined/);clean();
 // Selected output nonce is accepted only by the run primitive, never inspect
 // or consent. Cancellation and invalid proofs leave no quarantine.
 const nonce='a'.repeat(32);
 assert.notEqual(inspect('--output-nonce',nonce,...names).status,0);
 await denied(['--output-nonce','bad',...proofs]);
 await denied(['--output-nonce',nonce,proofs[0]+'bad']);
 const cancelledOutput=await run(['--output-nonce',nonce,...proofs],true);
 assert(cancelledOutput.sent);assert.notEqual(cancelledOutput.code,0);
 assert(cancelledOutput.err.includes('CS_OS_FIXTURE_CANCELLED_AND_JOINED'));assert(!cancelledOutput.out.includes('"event":"result"'));clean();

 const bad=['../sample-a.txt','C:/sample-a.txt','//server/share/sample-a.txt','sample-a.txt:stream','nested//sample-b.md','nested/../sample-a.txt','CON/sample-a.txt','LPT1/sample-a.txt','nested\\sample-b.md','./sample-a.txt','sample-a.txt.','sample-a.exe','sample-a.txt\u0001','a'.repeat(161)];
 for(const name of bad){const r=inspect(name);assert.notEqual(r.status,0,name);assert.equal(r.stdout,'')}
 assert.notEqual(inspect(names[0],names[0]).status,0);assert.notEqual(inspect(...Array(5).fill(names[0])).status,0);
 const opened=fs.openSync(a,'r+');try{assert.notEqual(inspect(names[0]).status,0);await denied(proofs)}finally{fs.closeSync(opened)}
 const hardlink=path.join(selected,'sample-link.txt');fs.linkSync(a,hardlink);assert.notEqual(inspect(names[0]).status,0);assert.notEqual(inspect('sample-link.txt').status,0);await denied(proofs);fs.unlinkSync(hardlink);
 const tmp=path.join(selected,'sample-large.txt');fs.writeFileSync(tmp,Buffer.concat([Buffer.from(prefix),Buffer.alloc(65536,65)]),{flag:'wx'});assert.notEqual(inspect('sample-large.txt').status,0);fs.unlinkSync(tmp);
 fs.writeFileSync(tmp,'not marked synthetic',{flag:'wx'});assert.notEqual(inspect('sample-large.txt').status,0);fs.unlinkSync(tmp);
 fs.writeFileSync(a,Buffer.from(prefix+'Omega\r\n'));await denied(proofs);fs.writeFileSync(a,raw);
 assert.deepEqual(proofsOf(inspect(...names)),proofs);
 // Replace with different file ID, even though contents and size are identical.
 const moved=path.join(selected,'moved-original.txt');fs.renameSync(a,moved);fs.writeFileSync(a,raw,{flag:'wx'});await denied(proofs);fs.unlinkSync(a);fs.renameSync(moved,a);
 const off=path.join(box,'outside');fs.mkdirSync(off);fs.writeFileSync(path.join(off,'sample-c.txt'),rawB,{flag:'wx'});
 junction=path.join(selected,'junction');fs.symlinkSync(off,junction,'junction');assert.notEqual(inspect('junction/sample-c.txt').status,0);fs.unlinkSync(junction);junction=null;
 // Replace approved directory with a junction carrying same file contents.
 const old=path.join(selected,'saved');fs.renameSync(nested,old);fs.writeFileSync(path.join(off,'sample-b.md'),rawB,{flag:'wx'});junction=nested;fs.symlinkSync(off,junction,'junction');await denied(proofs);fs.unlinkSync(junction);junction=null;fs.renameSync(old,nested);
 assert.deepEqual(proofsOf(inspect(...names)),proofs);
 assert(fs.readFileSync(a).equals(raw));assert(fs.readFileSync(b).equals(rawB));clean();
 console.log('PASS native selection, digest+file identity, child read-only, original denial, cancellation, invalid names, limits, hardlinks, junction/path replacement');
}finally{
 if(!cleanupSafe)throw Error('Child closure unconfirmed; scratch retained');
 if(junction&&fs.lstatSync(junction).isSymbolicLink())fs.unlinkSync(junction);
 const actual=fs.realpathSync.native(box);assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-import-'));fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
