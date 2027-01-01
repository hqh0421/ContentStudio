/** Actual forced native helper exit after verified private profile retirement.
 *  Only a dedicated synthetic root and a local, non-vendor fixture are used. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
const parent=fs.realpathSync.native(process.argv[2]),helper=fs.realpathSync.native(process.argv[3]);
assert.equal(process.platform,'win32');
const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-stage-crash-')),root=path.join(box,'workspace');
fs.mkdirSync(root);
const canary='CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n';
fs.writeFileSync(path.join(root,'fixture-input.txt'),'CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',{flag:'wx'});
fs.writeFileSync(path.join(root,'fixture-private.txt'),canary,{flag:'wx'});
const sys=process.env.SystemRoot||'C:\\Windows',drive=path.parse(root).root.slice(0,2);
const env={SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),HOMEDRIVE:drive,HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
const nonce=randomBytes(16).toString('hex'),receipt=path.join(root,'cs-run-receipt-'+nonce+'.txt'),output=path.join(root,'cs-output-'+nonce+'.txt');
const invoke=(mode)=>spawnSync(helper,[mode,root,nonce],{cwd:root,env,shell:false,windowsHide:true,encoding:'utf8',timeout:5000});
let closed=false,paused=false,safe=false;
try{
 const run=await new Promise((resolve,reject)=>{
  const c=spawn(helper,['--run-cli-os-operation-fixture',root,nonce],{cwd:root,env:{...env,CS_QA_STAGE_RECOVERY_PAUSE:'synthetic-stage-recovery-probe-v1'},shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='',timedOut=false;
  c.stdin.on('error',()=>{});c.stdout.on('data',b=>stdout+=b);c.stderr.on('data',b=>{
   stderr+=b;
   if(!paused&&stderr.includes('CS_OS_FIXTURE_STAGE_RECOVERY_PAUSE')){
    paused=true;
    // Live owner has an exclusive receipt lock. Recovery must not interleave.
    const active=invoke('--recover-cli-os-quarantine-fixture');assert.notEqual(active.status,0);
    c.kill();
   }
  });
  const t=setTimeout(()=>{timedOut=true;c.stdin.end()},25000);
  const watchdog=setTimeout(()=>reject(Error('Native closure unconfirmed; retain exact scratch')),40000);
  c.once('error',e=>{if(!c.pid){closed=true;clearTimeout(t);clearTimeout(watchdog);reject(e)}});
  c.once('close',(code)=>{closed=true;clearTimeout(t);clearTimeout(watchdog);if(timedOut)reject(Error('stage probe timed out'));else resolve({code,stdout,stderr})});
 });
 assert(paused&&closed&&run.code!==0,run.stderr);
 assert(run.stderr.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));assert(!run.stdout.includes('"event":"result"'));
 const body=fs.readFileSync(receipt,'utf8'),fields=body.split('\n')[0].split('|');
 assert(body.includes('\nprofile-retired\n'));assert(!body.includes('\nretired\n'));assert(body.includes('\nchild|'));
 assert.equal(body.split('\n').filter(x=>x.startsWith('stage-file|')).length,2);
 const stage=path.join(root,'cs-os-job-'+fields[4]);assert(fs.existsSync(stage));assert(!fs.existsSync(output));
 // Exactly equal bytes in a replacement object do not grant custody. All
 // stage objects are checked before any is removed.
 const original=path.join(stage,'approved.txt'),saved=path.join(root,'saved-approved.txt'),bytes=fs.readFileSync(original);
 fs.renameSync(original,saved);fs.writeFileSync(original,bytes,{flag:'wx'});
 const denied=invoke('--recover-cli-os-quarantine-fixture');assert.notEqual(denied.status,0,denied.stdout);
 assert(fs.existsSync(path.join(stage,'ContentStudio.exe')));assert(fs.readFileSync(original).equals(bytes));
 fs.unlinkSync(original);fs.renameSync(saved,original);
 const ok=invoke('--recover-cli-os-quarantine-fixture');assert.equal(ok.status,0,ok.stderr);assert.equal(ok.stdout.trim(),'stage_recovered_no_output');
 assert(!fs.existsSync(stage));assert(!fs.existsSync(output));assert(fs.readFileSync(receipt,'utf8').endsWith('\nstage-recovered\n'));
 const repeat=invoke('--recover-cli-os-quarantine-fixture');assert.equal(repeat.status,0,repeat.stderr);assert.equal(repeat.stdout.trim(),'stage_recovered_no_output');
 fs.mkdirSync(stage);const fake=path.join(stage,'unknown.txt');fs.writeFileSync(fake,'unowned',{flag:'wx'});const replaced=invoke('--recover-cli-os-quarantine-fixture');assert.equal(replaced.status,0);assert.equal(replaced.stdout.trim(),'cleanup_pending_unknown');assert.equal(fs.readFileSync(fake,'utf8'),'unowned');fs.unlinkSync(fake);fs.rmdirSync(stage);
 const replay=invoke('--run-cli-os-operation-fixture');assert.notEqual(replay.status,0);assert(!replay.stdout.includes('"event":"init"'));
 assert.notEqual(invoke('--export-cli-os-operation-fixture').status,0);assert(!fs.existsSync(path.join(root,'cs-export-'+nonce+'.txt')));
 assert.equal(fs.readFileSync(path.join(root,'fixture-private.txt'),'utf8'),canary);
 safe=true;console.log('PASS actual forced native helper termination after profile retirement, live-owner denial, exact stage replacement denial, recovery/no-replay/no-export');
}finally{
 if(!safe||!closed){console.error('HOLD: preserve exact synthetic stage recovery scratch');process.exitCode=2;}
 else{const actual=fs.realpathSync.native(box);assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-stage-crash-'));fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual))}
}
