/** Full candidate controller + actual SQLite + real synthetic child. */
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn} from 'node:child_process';import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';
import {createCliChatBindingCandidate} from '../lib/cli-chat-durable-binding-candidate.js';
import {createPublicCliJobRegistry} from '../lib/cli-public-job-registry-candidate.js';
import {createCliChatHostControllerCandidate} from '../lib/cli-chat-host-controller-candidate.js';
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'));
globalThis.fetch=()=>{throw Error('No network in fixture');};
const box=fs.mkdtempSync(path.join(os.tmpdir(),'cs-host-controller-'));
const file=path.join(box,'fixture.db');
process.env.DATA_DIR=box;process.env.DB_PATH=file;
const handles=[],children=[];
try{
 const {db}=await import('../lib/db.js');handles.push(db);
 const store=createCliChatBindingCandidate({db});
 const cid=Number(db.prepare("INSERT INTO conversations(account_id,title) VALUES('main','synthetic')").run().lastInsertRowid);
 const scope=store.enroll({accountId:'main',conversationId:cid});
 const owner=Object.freeze({fixture:true});let allowed=true,deniedOperation='';
 let mode='normal',dispatches=0,stops=0;
 const childrenById=new Map();
 const publicMark='RAW_PRIVATE_STDERR_CANARY';
 const success=JSON.stringify({event:'result',result:{status:'SUCCESS',response:'合成回答🌱',usage:{input_tokens:7,output_tokens:3}}});
 const delta=JSON.stringify({event:'step_update',step_update:{step_type:'agent_response',state:'ACTIVE',text_delta:'进度'}})+'\n';
 const controller=createCliChatHostControllerCandidate({store,registry:createPublicCliJobRegistry(),
   authorize:({authority,scope:bound,operation})=>authority===owner&&allowed&&operation!==deniedOperation&&bound.accountId==='main'&&bound.conversationId===cid&&bound.generation===scope.generation,
   spawnChild:(req,binding)=>{
     assert.equal(store.status(binding).status,'claimed');dispatches++;
     if(mode==='throw')throw Error(publicMark);
     if(mode==='spawnError'){
       const child=spawn(path.join(box,'nonexistent-synthetic-executable'),[],{stdio:['ignore','pipe','pipe']});children.push(child);childrenById.set(req.jobId,child);return child;
     }
     const script=mode==='slow'
       ?'process.stdout.write(process.argv[1]);setTimeout(()=>process.stdout.write(process.argv[2]),10000)'
       :mode==='missing'?'process.stdout.write(process.argv[1]);process.stderr.write(process.argv[3])'
       :'process.stdout.write(process.argv[1]);process.stdout.write(process.argv[2]);process.stderr.write(process.argv[3])';
     const child=spawn(process.execPath,['-e',script,delta,success,publicMark],{stdio:['ignore','pipe','pipe'],windowsHide:true});
     children.push(child);childrenById.set(req.jobId,child);return child;
   },
   requestStop:child=>{stops++;child.kill('SIGTERM');}
 });
 const req=id=>({jobId:id,provider:'agy',prompt:'synthetic only'});
 const run=id=>controller.start({authority:owner,scope,request:req(id)});
 const count=()=>db.prepare('SELECT count(*) n FROM runner_jobs').get().n;
 assert.throws(()=>controller.start({authority:{fixture:true},scope,request:req('rj_denied')}),/unavailable/);
 assert.equal(count(),0);assert.equal(dispatches,0);
 deniedOperation='spawn';assert.throws(()=>run('rj_denied_spawn'),/unavailable/);deniedOperation='';
 assert.equal(dispatches,0);assert.equal(db.prepare("SELECT state FROM cli_chat_binding_candidate WHERE job_id='rj_denied_spawn'").get().state,'unknown');
 const wait=async(id)=>{const c=childrenById.get(id);await new Promise(resolve=>c.once('close',resolve));};
 const readRow=id=>db.prepare('SELECT status,log_text FROM runner_jobs WHERE id=?').get(id);
 const message=id=>db.prepare('SELECT content,payload_json FROM messages WHERE id=?').get(id);
 const normal=run('rj_normal');assert.throws(()=>normal.read(-1),/unavailable/);
 await wait('rj_normal');const final=normal.read();
 assert.equal(final.status,'done');assert.equal(final.durableStatus,'done');assert.equal(final.answer,'合成回答🌱');
 assert.equal(message(normal.binding.messageId).content,final.answer);assert.equal(readRow('rj_normal').log_text,'');
 assert(!JSON.stringify(final).includes(publicMark));assert.throws(()=>run('rj_normal'));
 assert.deepEqual(normal.cancel(),{status:'done',providerConfirmation:'success'});
 mode='missing';const missing=run('rj_missing');await wait('rj_missing');assert.equal(missing.read().status,'unknown');
 assert.equal(readRow('rj_missing').status,'unknown');
 mode='spawnError';const failed=run('rj_spawn_error');await wait('rj_spawn_error');assert.equal(failed.read().status,'failed');
 mode='throw';assert.throws(()=>run('rj_throw'),/unavailable/);assert.equal(readRow('rj_throw').status,'unknown');
 mode='slow';const cancelled=run('rj_cancel');const cancelledClose=wait('rj_cancel');
 assert.equal(cancelled.cancel().status,'cancelled_local');await cancelledClose;
 assert.equal(cancelled.read().status,'cancelled_local');assert.equal(readRow('rj_cancel').status,'cancelled');
 assert.equal(stops,1);
 const revoked=run('rj_revoke');const revokeClose=wait('rj_revoke');
 allowed=false;assert.throws(()=>revoked.read(),/unavailable/);await revokeClose;allowed=true;
 assert.equal(readRow('rj_revoke').status,'unknown');assert.throws(()=>revoked.read(),/unavailable/);assert.equal(stops,2);
 // Actual DB error after a successful projection, with rollback and unknown
 // fencing. Both terminal writes are forced to fail, so claim survives.
 mode='normal';const fault=run('rj_db_fault');
 db.exec(`CREATE TRIGGER qa_abort_controller BEFORE UPDATE ON messages WHEN OLD.id=${fault.binding.messageId} BEGIN SELECT RAISE(ABORT,'fixture abort'); END;`);
 await wait('rj_db_fault');assert.equal(store.status(fault.binding).status,'claimed');assert.throws(()=>fault.read(),/unavailable/);
 assert.equal(message(fault.binding.messageId).content,'');assert.equal(readRow('rj_db_fault').status,'running');
 db.exec('DROP TRIGGER qa_abort_controller');
 const reopened=new DatabaseSync(file);handles.push(reopened);
 const restored=createCliChatBindingCandidate({db:reopened});
 assert.equal(restored.claim(fault.binding).dispatch,false);
 assert.equal(restored.markInterrupted(fault.binding).status,'unknown');
 assert.equal(readRow('rj_db_fault').status,'unknown');
 // Independent registry expiry and exact child stop.
 let ms=0;const expController=createCliChatHostControllerCandidate({store,
   registry:createPublicCliJobRegistry({clock:()=>ms,ownerMs:100,activeMs:5,retainedMs:5}),
   authorize:({authority})=>authority===owner,spawnChild:()=>{dispatches++;const p=spawn(process.execPath,['-e','setTimeout(()=>{},10000)'],{stdio:['ignore','pipe','pipe']});children.push(p);childrenById.set('rj_expire',p);return p;},requestStop:p=>{stops++;p.kill('SIGTERM');}});
 const expired=expController.start({authority:owner,scope,request:req('rj_expire')});const expireClose=wait('rj_expire');
 ms=6;assert.equal(expired.check(),false);await expireClose;
 assert.equal(readRow('rj_expire').status,'unknown');assert.equal(stops,3);
 assert.equal(dispatches,8); // actual factory calls incl synchronous throw, no replay
 console.log('PASS trusted host controller: exact one dispatch, complete projection+SQLite, verified terminal, malformed cursor, missing terminal, spawn error, cancel/revoke/expiry and DB-failure unknown fence');
}finally{
 for(const p of children)if(p.exitCode===null&&p.signalCode===null)try{p.kill('SIGTERM');}catch{}
 for(const h of handles.reverse())try{h.close();}catch{}
 fs.rmSync(box,{recursive:true,force:true});
}
