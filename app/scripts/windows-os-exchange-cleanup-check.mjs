/** Real Windows synthetic quarantine cleanup, expiry and non-overwrite regression. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {createSyntheticFileExchange} from '../lib/cli-file-exchange-preview-candidate.js';
const parent=fs.realpathSync.native(process.argv[2]),helper=fs.realpathSync.native(process.argv[3]);
assert.equal(process.platform,'win32');
const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-cleanup-')),root=path.join(box,'workspace');
fs.mkdirSync(root);
const raw='SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n';
fs.writeFileSync(path.join(root,'fixture-input.txt'),'CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',{flag:'wx'});
fs.writeFileSync(path.join(root,'fixture-private.txt'),'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n',{flag:'wx'});
let closureKnown=true;
const manifest=createHash('sha256').update('fixed fixture').digest('hex');
function start(nonce){return new Promise((resolve,reject)=>{
 const sys=process.env.SystemRoot||'C:\\Windows',drive=path.parse(root).root.slice(0,2);
 const env={SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),HOMEDRIVE:drive,HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
 const c=spawn(helper,['--run-cli-os-operation-fixture',root,nonce],{cwd:root,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
 closureKnown=false;let err='',out='',expired=false;
 c.stdin.on('error',()=>{});c.stderr.on('data',b=>err+=b);c.stdout.on('data',b=>out+=b);
 const t=setTimeout(()=>{expired=true;c.stdin.end()},25000);
 const stop=setTimeout(()=>reject(Error('Native close unconfirmed; retain QA scope')),37000);
 c.once('close',code=>{closureKnown=true;clearTimeout(stop);clearTimeout(t);if(expired)return reject(Error('Native timeout'));resolve({code,out,err})});
 c.once('error',e=>{if(!c.pid)closureKnown=true;clearTimeout(t);clearTimeout(stop);reject(e)});
})}
async function fixture(confirmNative,now=()=>performance.now()){
 const op=createSyntheticFileExchange({root,helper,confirmNative,now});
 const source=path.join(root,'cs-output-'+op.nonce+'.txt'),target=path.join(root,'cs-export-'+op.nonce+'.txt');
 op.recordLaunch({jobId:'fixture-'+randomUUID(),manifestSha256:manifest});
 const run=await start(op.nonce);assert.equal(run.code,0,run.err);assert(run.err.includes('PROFILE_REMOVED'));
 assert.equal(fs.readFileSync(source,'utf8'),raw);assert.equal(op.state(true).phase,'ready');return {op,source,target};
}
let opened=null;
try{
 let time=0,consents=0;
 const a=await fixture(async()=>{consents++;return true},()=>time);
 const first=a.op.prepare(true);time=120000;
 assert.equal(a.op.state(true).phase,'ready');
 await assert.rejects(a.op.confirm(first.challenge,()=>true));assert.equal(consents,0);
 const second=a.op.prepare(true);assert.notEqual(second.challenge,first.challenge);
 await assert.rejects(a.op.confirm(first.challenge,()=>true));
 assert.equal((await a.op.confirm(second.challenge,()=>true)).phase,'exported');
 assert.equal(consents,1);assert(!fs.existsSync(a.source));assert.equal(fs.readFileSync(a.target,'utf8'),raw);
 const b=await fixture(async()=>{opened=fs.openSync(b.source,'r');return true});
 const approval=b.op.prepare(true);
 const state=await b.op.confirm(approval.challenge,()=>true);
 assert.equal(state.phase,'exported_cleanup_pending');
 assert.equal(fs.readFileSync(b.target,'utf8'),raw);assert(fs.existsSync(b.source));
 assert.throws(()=>b.op.prepare(true));assert.throws(()=>b.op.cleanup(),/cleanup unconfirmed/);
 fs.closeSync(opened);opened=null;b.op.cleanup();assert.equal(b.op.state(true).phase,'exported');assert(!fs.existsSync(b.source));assert.equal(fs.readFileSync(b.target,'utf8'),raw);
 const c=await fixture(async()=>true),alias=path.join(root,'unrelated-hardlink.txt');
 fs.linkSync(c.source,alias);c.op.revoke();assert.equal(c.op.state(true).phase,'revoked_cleanup_pending');
 assert(fs.existsSync(alias)&&fs.existsSync(c.source));assert.throws(()=>c.op.cleanup(),/cleanup unconfirmed/);
 fs.unlinkSync(alias);c.op.cleanup();assert.equal(c.op.state(true).phase,'revoked');assert(!fs.existsSync(c.source));assert(!fs.existsSync(c.target));
 const d=await fixture(async()=>true);fs.writeFileSync(d.source,'altered synthetic');d.op.revoke();
 assert.equal(d.op.state(true).phase,'revoked_cleanup_pending');assert.equal(fs.readFileSync(d.source,'utf8'),'altered synthetic');
 fs.writeFileSync(d.source,raw);d.op.cleanup();assert(!fs.existsSync(d.source));
 // A different file with exactly equal bytes cannot pass the native custody
 // gate, including after the independent export dialog returns.
 const e=await fixture(async()=>{fs.renameSync(e.source,e.source+'.original');fs.writeFileSync(e.source,raw,{flag:'wx'});return true});
 const ec=e.op.prepare(true);
 await assert.rejects(e.op.confirm(ec.challenge,()=>true),/custody unconfirmed/);
 assert(!fs.existsSync(e.target));e.op.revoke();assert.equal(e.op.state(true).phase,'revoked_cleanup_pending');
 assert.equal(fs.readFileSync(e.source,'utf8'),raw);fs.unlinkSync(e.source);fs.renameSync(e.source+'.original',e.source);
 e.op.cleanup();assert(!fs.existsSync(e.source));
 const fake=createSyntheticFileExchange({root,helper,confirmNative:async()=>true});
 const unowned=path.join(root,'cs-output-'+fake.nonce+'.txt');fs.writeFileSync(unowned,raw,{flag:'wx'});
 assert.notEqual(fake.state(true).phase,'ready');assert.throws(()=>fake.prepare(true));fake.revoke();
 assert.equal(fake.state(true).phase,'revoked_cleanup_pending');assert.equal(fs.readFileSync(unowned,'utf8'),raw);fs.unlinkSync(unowned);
 const noNative=createSyntheticFileExchange({root,helper,confirmNative:async()=>true});
 noNative.recordLaunch({jobId:'fixture-'+randomUUID(),manifestSha256:manifest});
 noNative.revoke();assert.equal(noNative.state(true).phase,'revoked_cleanup_pending');
 console.log('PASS real native receipt: ordinary export/cleanup reject unowned/replaced/locked/linked/changed output; expiry, no replay, uncertain launch holds');
}finally{
 if(!closureKnown)throw Error('Native closure unknown; retain isolated scratch');
 if(opened!==null)fs.closeSync(opened);
 const actual=fs.realpathSync.native(box);assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-cleanup-'));fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
