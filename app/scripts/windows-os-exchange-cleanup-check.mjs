/** Real Windows synthetic quarantine cleanup, expiry and non-overwrite regression. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createSyntheticFileExchange} from '../lib/cli-file-exchange-preview-candidate.js';
const parent=fs.realpathSync.native(process.argv[2]),helper=fs.realpathSync.native(process.argv[3]);
assert.equal(process.platform,'win32');
const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-cleanup-')),root=path.join(box,'workspace');
fs.mkdirSync(root);
const raw='SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n';
fs.writeFileSync(path.join(root,'fixture-input.txt'),'CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',{flag:'wx'});
fs.writeFileSync(path.join(root,'fixture-private.txt'),'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n',{flag:'wx'});
function fixture(confirmNative,now=()=>performance.now()){
 const op=createSyntheticFileExchange({root,helper,confirmNative,now});
 const source=path.join(root,'cs-output-'+op.nonce+'.txt'),target=path.join(root,'cs-export-'+op.nonce+'.txt');
 fs.writeFileSync(source,raw,{flag:'wx'});assert.equal(op.state(true).phase,'ready');return {op,source,target};
}
let opened=null;
try{
 let time=0,consents=0;
 const a=fixture(async()=>{consents++;return true},()=>time);
 const first=a.op.prepare(true);time=120000;
 assert.equal(a.op.state(true).phase,'ready');
 await assert.rejects(a.op.confirm(first.challenge,()=>true));assert.equal(consents,0);
 const second=a.op.prepare(true);assert.notEqual(second.challenge,first.challenge);
 await assert.rejects(a.op.confirm(first.challenge,()=>true));
 assert.equal((await a.op.confirm(second.challenge,()=>true)).phase,'exported');
 assert.equal(consents,1);assert(!fs.existsSync(a.source));assert.equal(fs.readFileSync(a.target,'utf8'),raw);
 const b=fixture(async()=>{opened=fs.openSync(b.source,'r');return true});
 const approval=b.op.prepare(true);
 const state=await b.op.confirm(approval.challenge,()=>true);
 assert.equal(state.phase,'exported_cleanup_pending');
 assert.equal(fs.readFileSync(b.target,'utf8'),raw);assert(fs.existsSync(b.source));
 assert.throws(()=>b.op.prepare(true));assert.throws(()=>b.op.cleanup(),/cleanup unconfirmed/);
 fs.closeSync(opened);opened=null;b.op.cleanup();assert.equal(b.op.state(true).phase,'exported');assert(!fs.existsSync(b.source));assert.equal(fs.readFileSync(b.target,'utf8'),raw);
 const c=fixture(async()=>true),alias=path.join(root,'unrelated-hardlink.txt');
 fs.linkSync(c.source,alias);c.op.revoke();assert.equal(c.op.state(true).phase,'revoked_cleanup_pending');
 assert(fs.existsSync(alias)&&fs.existsSync(c.source));assert.throws(()=>c.op.cleanup(),/cleanup unconfirmed/);
 fs.unlinkSync(alias);c.op.cleanup();assert.equal(c.op.state(true).phase,'revoked');assert(!fs.existsSync(c.source));assert(!fs.existsSync(c.target));
 const d=fixture(async()=>true);fs.writeFileSync(d.source,'altered synthetic');d.op.revoke();
 assert.equal(d.op.state(true).phase,'revoked_cleanup_pending');assert.equal(fs.readFileSync(d.source,'utf8'),'altered synthetic');
 fs.writeFileSync(d.source,raw);d.op.cleanup();assert(!fs.existsSync(d.source));
 console.log('PASS native cleanup cannot claim success on locked/linked/changed output, expiry resumes with new challenge, no re-export, exact recovery');
}finally{
 if(opened!==null)fs.closeSync(opened);
 const actual=fs.realpathSync.native(box);assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-cleanup-'));fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
