/** Isolated real SQLite + real synthetic child; native consent is injected for
 * testing only. No real human confirmation, vendor CLI, model, account or network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn} from 'node:child_process';
import {createCliChatBindingCandidate} from '../lib/cli-chat-durable-binding-candidate.js';
import {createPublicCliJobRegistry} from '../lib/cli-public-job-registry-candidate.js';
import {createCliOperationPreview,nativeOperationPreviewPrompt} from '../lib/cli-operation-preview-candidate.js';
const box=fs.mkdtempSync(path.join(os.tmpdir(),'cs-operation-preview-'));
const children=[];let db;let preview;
process.env.DATA_DIR=box;process.env.DB_PATH=path.join(box,'fixture.db');
globalThis.fetch=()=>{throw Error('No network in fixture')};
try{
  ({db}=await import('../lib/db.js'));
  const store=createCliChatBindingCandidate({db});
  const cid=Number(db.prepare("INSERT INTO conversations(account_id,title) VALUES('main','fixture')").run().lastInsertRowid);
  const scope=store.enroll({accountId:'main',conversationId:cid});
  let ms=0,dispatches=0,confirms=0,stops=0,permit=true,paused=false,release,drift=false,slow=false;
  const record={provider:'agy',kind:'native-executable',path:path.join(box,'fixture.exe'),source:'app-managed',sha256:'a'.repeat(64),size:100};
  const before=()=>db.prepare('SELECT count(*) n FROM runner_jobs').get().n;
  const source=()=>({...record,sha256:drift?'b'.repeat(64):record.sha256});
  preview=createCliOperationPreview({store,registry:createPublicCliJobRegistry(),lookupIdentity:source,
    configuredWorkspace:()=>box,clock:()=>ms,
    confirmNative:async spec=>{
      confirms++;assert(Object.isFrozen(spec)&&Object.isFrozen(spec.request)&&Object.isFrozen(spec.record));
      assert.equal(spec.operation,'chat-preview');assert.equal(spec.inputDigest.length,64);
      if(paused)await new Promise(r=>release=r);return permit;
    },
    spawnChild:(spec,binding,env)=>{
      dispatches++;assert.equal(store.status(binding).status,'claimed');
      assert.equal(spec.request.model,'test-model');assert.equal(spec.request.effort,'medium');
      assert.equal(spec.request.prompt,'fixture input');assert.equal(spec.request.workspace,box);
      assert(!('GITHUB_TOKEN' in env)&&!('HOME' in env)&&!('NODE_OPTIONS' in env));
      if(process.platform==='win32'){assert.equal(env.PATH,'');assert.equal(env.USERPROFILE,box);assert.equal(env.TEMP,box);}
      const result=JSON.stringify({event:'result',result:{status:'SUCCESS',response:'fixture answer',usage:{input_tokens:7,output_tokens:3}}});
      const script=slow?'setTimeout(()=>{},10000)':'process.stdout.write(process.argv[1]);process.stderr.write("PRIVATE_STDERR_CANARY")';
      const child=spawn(process.execPath,['-e',script,result],{cwd:box,env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
      children.push(child);return child;
    },requestStop:child=>{stops++;child.kill('SIGTERM');}});
  const req=jobId=>({jobId,provider:'agy',prompt:'fixture input',model:'test-model',effort:'medium',workspace:box});
  const wait=()=>new Promise(resolve=>children.at(-1).once('close',resolve));
  assert.equal(await nativeOperationPreviewPrompt('not-an-absolute-launcher',{}),false);
  assert.throws(()=>preview.prepare(scope,{...req('rj_invalid'),env:{TOKEN:'no'}}));
  assert.throws(()=>preview.prepare(scope,{...req('rj_invalid'),workspace:path.dirname(box)}));
  assert.throws(()=>preview.prepare(scope,{...req('rj_invalid'),effort:'invalid'}));
  assert.throws(()=>preview.prepare(scope,{...req('rj_invalid'),prompt:'bad\u202e'}));
  const denied=preview.prepare(scope,req('rj_denied'));
  await assert.rejects(preview.confirmAndStart({}));assert.equal(confirms,0);
  permit=false;await assert.rejects(preview.confirmAndStart(denied));
  assert.equal(dispatches,0);assert.equal(before(),0);
  await assert.rejects(preview.confirmAndStart(denied));
  permit=true;const expired=preview.prepare(scope,req('rj_expired'));ms+=120001;
  await assert.rejects(preview.confirmAndStart(expired));assert.equal(before(),0);
  const changed=preview.prepare(scope,req('rj_changed'));drift=true;
  await assert.rejects(preview.confirmAndStart(changed));drift=false;assert.equal(before(),0);
  paused=true;const revoked=preview.prepare(scope,req('rj_revoked'));
  const waiting=preview.confirmAndStart(revoked);assert(release);
  await assert.rejects(preview.confirmAndStart(revoked));preview.revoke();release();
  await assert.rejects(waiting);assert.equal(before(),0);
  const shifted=preview.prepare(scope,req('rj_shifted'));
  const pending=preview.confirmAndStart(shifted);drift=true;release();
  await assert.rejects(pending);drift=false;paused=false;assert.equal(before(),0);
  const input=req('rj_ok');const ref=preview.prepare(scope,input);
  input.prompt='substituted';input.model='other';input.workspace=path.dirname(box);
  const handle=await preview.confirmAndStart(ref);await wait();
  assert.equal(handle.read().status,'done');assert.equal(handle.read().answer,'fixture answer');
  assert(!JSON.stringify(handle.read()).includes('PRIVATE_STDERR_CANARY'));
  assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').get(handle.binding.messageId).content,'fixture answer');
  await assert.rejects(preview.confirmAndStart(ref));assert.equal(dispatches,1);handle.revoke();
  slow=true;const handle2=await preview.confirmAndStart(preview.prepare(scope,req('rj_active')));
  const close=wait();ms+=120001;await new Promise(r=>setTimeout(r,1200));await close;
  assert.throws(()=>handle2.read());assert.equal(store.status(handle2.binding).status,'unknown');assert.equal(stops,1);
  assert.equal(dispatches,2);assert.equal(before(),2);
  console.log('PASS isolated operation consent -> durable claim -> exact synthetic child -> public stream + SQLite; denial, expiry, revoke during consent, identity drift, mutation, replay, active expiry; no human or real CLI/model');
}finally{
  preview?.revoke();for(const p of children)if(p.exitCode===null&&p.signalCode===null)try{p.kill('SIGTERM')}catch{}
  db?.close();fs.rmSync(box,{recursive:true,force:true});
}