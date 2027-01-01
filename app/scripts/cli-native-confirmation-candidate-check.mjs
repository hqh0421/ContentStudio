import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createNativeEnrollmentFlow,nativeEnrollmentPrompt} from '../lib/cli-native-confirmation-candidate.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cs-native-consent-'));
try{
 const other=path.join(dir,'path'),work=path.join(dir,'work');fs.mkdirSync(other);fs.mkdirSync(work);const exe=path.join(other,process.platform==='win32'?'agy.exe':'agy');fs.writeFileSync(exe,'fixture nonexecuted');if(process.platform!=='win32')fs.chmodSync(exe,0o700);
 let time=0,calls=0,decision=true,release;const opts={env:{PATH:other},workspace:work,cwd:work};
 const f=createNativeEnrollmentFlow({discoveryOptions:opts,now:()=>time,confirmNative:async record=>{calls++;assert.equal(record.path,exe);return typeof decision==='function'?await decision():decision;}});
 const select={provider:'agy',file:exe};let x=f.preview(select);assert.equal(f.confirmed('agy'),null);assert.equal(await f.confirm('0'.repeat(64)),false);assert.equal(calls,0);assert.equal(await f.confirm(x.challenge),true);assert.equal(await f.confirm(x.challenge),false);assert.equal(calls,1);assert.equal(f.confirmed('agy').sha256,x.record.sha256);
 f.revoke('agy');assert.equal(f.confirmed('agy'),null);x=f.preview(select);decision=false;assert.equal(await f.confirm(x.challenge),false);assert.equal(f.confirmed('agy'),null);
 x=f.preview(select);time+=120001;assert.equal(await f.confirm(x.challenge),false);assert.equal(calls,2);
 x=f.preview(select);const old=x; x=f.preview(select);assert.equal(await f.confirm(old.challenge),false);fs.appendFileSync(exe,'changed');assert.equal(await f.confirm(x.challenge),false);assert.equal(calls,2);
 decision=()=>new Promise(r=>release=r);x=f.preview(select);const wait=f.confirm(x.challenge);assert.equal(await f.confirm(x.challenge),false);assert.throws(()=>f.preview(select));f.revoke('agy');release(true);assert.equal(await wait,false);assert.equal(f.confirmed('agy'),null);
 decision=()=>new Promise(r=>release=r);x=f.preview(select);const wait2=f.confirm(x.challenge);fs.appendFileSync(exe,'during confirmation');release(true);assert.equal(await wait2,false);assert.equal(f.confirmed('agy'),null);
 decision=true;x=f.preview(select);assert.equal(await f.confirm(x.challenge),true);fs.appendFileSync(exe,'after confirmation');assert.equal(f.confirmed('agy'),null);
 assert.equal(await nativeEnrollmentPrompt('',x.record),false);assert.equal(await nativeEnrollmentPrompt(exe,x.record),false);
 console.log('PASS one-time native decision, exact identity, denial, expiry, replacement, revoke-in-flight, replay and drift; no real native dialog or CLI executed');
}finally{assert(path.basename(dir).startsWith('cs-native-consent-')&&path.dirname(dir)===os.tmpdir());fs.rmSync(dir,{recursive:true,force:true});}
