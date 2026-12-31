/** Actual ContentStudio SQLite schema, disposable fixture only; no vendor/model. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createCliChatBindingCandidate} from '../lib/cli-chat-durable-binding-candidate.js';
import {createPublicCliJobRegistry} from '../lib/cli-public-job-registry-candidate.js';
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'));
globalThis.fetch=()=>{throw Error('No network in CLI chat binding fixture');};
const box=fs.mkdtempSync(path.join(os.tmpdir(),'cs-chat-binding-'));
const file=path.join(box,'fixture.db');
process.env.DATA_DIR=box;process.env.DB_PATH=file;
process.env.VIDEO_STUDIO_ROOT=path.join(box,'vault');
const handles=[];
try{
const {db}=await import('../lib/db.js');handles.push(db);
const {deleteConversation}=await import('../lib/brain.js');
const candidate=createCliChatBindingCandidate({db});
const connection=new DatabaseSync(file);handles.push(connection);connection.exec('PRAGMA busy_timeout=3000');
const second=createCliChatBindingCandidate({db:connection});
const add=account=>Number(db.prepare('INSERT INTO conversations(account_id,title) VALUES (?,?)').run(account,'fixture').lastInsertRowid);
const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n;
const owner=candidate.enroll({accountId:'main',conversationId:add('main')});
const other=candidate.enroll({accountId:'other',conversationId:add('other')});
const reserve=(scope,id)=>({...scope,...candidate.reserve(scope,{jobId:id,provider:'agy',prompt:'synthetic',title:'QA'})});
const r=reserve(owner,'rj_qa1');
assert.equal(count('runner_jobs'),1);assert.equal(count('messages'),1);
assert.equal(candidate.status(r).status,'reserved');
for(const bad of [{...r,accountId:'other'},{...r,conversationId:other.conversationId,generation:other.generation,accountId:other.accountId},
  {...r,messageId:r.messageId+1},{...r,operationId:'fake'},{...r,generation:'fake'}])assert.throws(()=>candidate.claim(bad),/unavailable/);
assert.throws(()=>candidate.reserve(owner,{jobId:r.jobId,provider:'agy',prompt:'synthetic'}),/unavailable/);
assert.equal(count('runner_jobs'),1);assert.equal(count('messages'),1);
db.exec("CREATE TRIGGER qa_abort_reserve BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'fixture reserve abort'); END;");
assert.throws(()=>candidate.reserve(owner,{jobId:'rj_reserve_rollback',provider:'agy',prompt:'synthetic'}),/fixture reserve abort/);
db.exec('DROP TRIGGER qa_abort_reserve');
assert.equal(count('runner_jobs'),1);assert.equal(count('messages'),1);
assert.equal(count('cli_chat_binding_candidate'),1);
assert.throws(()=>candidate.finish(r,{status:'done',answer:'fake',providerConfirmation:'success'}),/unavailable/);
assert.throws(()=>deleteConversation(owner.conversationId,{deleteNative:()=>assert.fail('native CLI not allowed')}),e=>e.status===409);

// Actual cross-process claim race. A subprocess opens only the known disposable DB.
const moduleURL=new URL('../lib/cli-chat-durable-binding-candidate.js',import.meta.url).href;
const workerCode=`import {DatabaseSync} from 'node:sqlite';import {createCliChatBindingCandidate} from '${moduleURL}';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA busy_timeout=3000');try {const c=createCliChatBindingCandidate({db});console.log(JSON.stringify(c.claim(JSON.parse(process.argv[2]))));} finally {db.close();}`;
const claimProcess=()=>new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,['--input-type=module','-e',workerCode,file,JSON.stringify(r)],{stdio:['ignore','pipe','pipe'],windowsHide:true});
  let out='',err='';p.stdout.on('data',b=>out+=b);p.stderr.on('data',b=>err+=b);p.on('error',reject);p.on('close',code=>code===0?resolve(JSON.parse(out)):reject(Error(err)));
});
const claims=await Promise.all([claimProcess(),claimProcess()]);
assert.equal(claims.filter(c=>c.dispatch).length,1);assert.equal(second.claim(r).dispatch,false);
// Real isolated Node child, projection and SQLite terminal transaction.
const registry=createPublicCliJobRegistry();
const internal=registry.openOwner({conversationId:String(r.conversationId),generation:r.generation});
const d={conversationId:String(r.conversationId),generation:r.generation,jobId:r.jobId,messageId:String(r.messageId),provider:'agy'};
const reg=registry.register(internal,d);
const wire=JSON.stringify({event:'result',result:{status:'SUCCESS',response:'合成回答🌱',usage:{input_tokens:7,output_tokens:3}}});
const child=spawn(process.execPath,['-e','process.stdout.write(process.argv[1]);process.stderr.write("PRIVATE_STDERR")',wire],{stdio:['ignore','pipe','pipe']});
child.stderr.resume();registry.attachChild(reg.writer,child);
await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
const observed=registry.snapshot(internal,reg.reader,{...d,epoch:reg.epoch});
assert.equal(observed.status,'done');
const projection={status:observed.status,answer:observed.answer,providerConfirmation:observed.events.at(-1).providerConfirmation};
assert.equal(candidate.finish(r,projection).status,'done');
const message=id=>db.prepare('SELECT content,payload_json FROM messages WHERE id=?').get(id);
const row=id=>db.prepare('SELECT status,log_text FROM runner_jobs WHERE id=?').get(id);
assert.equal(message(r.messageId).content,'合成回答🌱');assert.equal(row(r.jobId).status,'done');
assert.equal(row(r.jobId).log_text,'');assert(!message(r.messageId).payload_json.includes('PRIVATE_STDERR'));
assert.equal(second.cancelLocal(r).status,'done');assert.equal(candidate.claim(r).dispatch,false);

// Cancel wins; a late successful close cannot change either real row.
const cancel=reserve(owner,'rj_cancel');assert(candidate.claim(cancel).dispatch);
assert.equal(second.cancelLocal(cancel).status,'cancelled_local');
assert.equal(candidate.finish(cancel,projection).status,'cancelled_local');
assert.equal(row(cancel.jobId).status,'cancelled');assert.equal(message(cancel.messageId).content,'');
// Atomic rollback of real runner/message/binding on a fixture trigger abort.
const rollback=reserve(owner,'rj_rollback');assert(candidate.claim(rollback).dispatch);
db.exec(`CREATE TRIGGER qa_abort_msg BEFORE UPDATE ON messages WHEN OLD.id=${rollback.messageId} BEGIN SELECT RAISE(ABORT,'fixture abort'); END;`);
assert.throws(()=>candidate.finish(rollback,projection),/fixture abort/);
assert.equal(row(rollback.jobId).status,'running');assert.equal(message(rollback.messageId).content,'');
assert.equal(candidate.status(rollback).status,'claimed');
db.exec('DROP TRIGGER qa_abort_msg');
assert.equal(candidate.finish(rollback,projection).status,'done');
// Lost process owner: reopening doesn't auto-claim or re-execute, explicit unknown.
const lost=reserve(owner,'rj_lost');assert(second.claim(lost).dispatch);
connection.close();
const reopened=new DatabaseSync(file);handles.push(reopened);
const restored=createCliChatBindingCandidate({db:reopened});
assert.equal(restored.claim(lost).dispatch,false);
assert.equal(restored.markInterrupted(lost).status,'unknown');
assert.equal(candidate.finish(lost,projection).status,'unknown');assert.equal(row(lost.jobId).status,'unknown');
assert.equal(JSON.parse(message(lost.messageId).payload_json).provider_confirmation,'unconfirmed');
// Legacy row modification fails closed, doesn't mutate candidate rows.
const altered=reserve(other,'rj_altered');assert(candidate.claim(altered).dispatch);
db.prepare("UPDATE runner_jobs SET status='done' WHERE id=?").run(altered.jobId);
assert.throws(()=>candidate.finish(altered,projection),/unavailable/);
assert.equal(message(altered.messageId).content,'');
db.prepare("UPDATE messages SET conversation_id=? WHERE id=?").run(owner.conversationId,altered.messageId);
db.prepare("UPDATE messages SET conversation_id=? WHERE id=?").run(other.conversationId,altered.messageId);
assert.throws(()=>candidate.status(altered),/unavailable/);
const payloadChanged=reserve(other,'rj_payload_aba');assert(candidate.claim(payloadChanged).dispatch);
const original=message(payloadChanged.messageId).payload_json;
db.prepare("UPDATE messages SET payload_json='not-json' WHERE id=?").run(payloadChanged.messageId);
db.prepare("UPDATE messages SET payload_json=? WHERE id=?").run(original,payloadChanged.messageId);
assert.throws(()=>candidate.status(payloadChanged),/unavailable/);
const providerChanged=reserve(other,'rj_provider_aba');assert(candidate.claim(providerChanged).dispatch);
db.prepare("UPDATE runner_jobs SET provider='codex' WHERE id=?").run(providerChanged.jobId);
db.prepare("UPDATE runner_jobs SET provider='agy' WHERE id=?").run(providerChanged.jobId);
assert.throws(()=>candidate.status(providerChanged),/unavailable/);
// Actual host deletion after all terminal; no native session cleanup called.
const deleted=deleteConversation(owner.conversationId,{deleteNative:()=>assert.fail('no native cleanup')});
assert.equal(deleted.deletedNativeSessions,0);
assert.throws(()=>candidate.status(r),/unavailable/);assert.throws(()=>candidate.finish(cancel,projection),/unavailable/);
db.prepare("INSERT INTO conversations(id,account_id,title) VALUES (?,'main','recreated')").run(owner.conversationId);
const recreated=candidate.enroll({accountId:'main',conversationId:owner.conversationId});
assert.notEqual(recreated.generation,owner.generation);
assert.throws(()=>candidate.reserve(owner,{jobId:'rj_old_generation',provider:'agy',prompt:'synthetic'}),/unavailable/);
assert.throws(()=>candidate.reserve(recreated,{jobId:r.jobId,provider:'agy',prompt:'synthetic'}),/unavailable/);
// Owner-change ABA is forbidden even if original account value returns.
db.prepare("UPDATE conversations SET account_id='main' WHERE id=?").run(other.conversationId);
db.prepare("UPDATE conversations SET account_id='other' WHERE id=?").run(other.conversationId);
assert.throws(()=>candidate.status(altered),/unavailable/);
assert.notEqual(candidate.enroll({accountId:'other',conversationId:other.conversationId}).generation,other.generation);
console.log('PASS real SQLite job/message atomic reservation, cross-process claim, actual Node child public projection, terminal rollback, cancel/close, restart unknown, wrong scope, deletion and generation ABA');

}finally{
  for(const h of handles.reverse())try{h.close();}catch{}
  fs.rmSync(box,{recursive:true,force:true});
}
