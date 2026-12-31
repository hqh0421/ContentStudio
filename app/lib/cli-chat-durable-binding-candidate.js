/** Explicit SQLite candidate for atomic CLI chat binding and terminal fencing.
 * No import of the production DB, route, spawn, credentials or vendor API.
 * Every method is internal to a trusted host; account/generation are NOT auth.
 */
import {randomUUID} from 'node:crypto';
const providers=new Set(['agy','codex','codebuddy']);
const terminals=new Set(['done','failed','unknown','cancelled_local']);
const validId=x=>typeof x==='string'&&/^[\w-]{1,128}$/.test(x);
const rowId=x=>Number.isSafeInteger(x)&&x>0;
const fail=()=>Error('CLI chat binding unavailable');
const assertOne=r=>{if(r.changes!==1)throw fail();};
const receipt=r=>({jobId:r.job_id,messageId:r.message_id,conversationId:r.conversation_id,
  generation:r.generation,operationId:r.operation_id,status:r.state});

export function createCliChatBindingCandidate({db}={}){
  if(!db||typeof db.prepare!=='function')throw Error('Host database required');
  // Explicit opt-in schema installation only. Never invoke at normal startup.
  db.exec(`
    CREATE TABLE IF NOT EXISTS cli_chat_lifetime_candidate (
      conversation_id INTEGER PRIMARY KEY, account_id TEXT NOT NULL,
      generation TEXT NOT NULL UNIQUE, active INTEGER NOT NULL CHECK(active IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS cli_chat_binding_candidate (
      job_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE,
      message_id INTEGER NOT NULL UNIQUE, conversation_id INTEGER NOT NULL,
      account_id TEXT NOT NULL, generation TEXT NOT NULL, provider TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('reserved','claimed','done','failed','unknown','cancelled_local','revoked'))
    );
    CREATE TRIGGER IF NOT EXISTS cli_chat_conversation_delete_candidate AFTER DELETE ON conversations
    BEGIN
      UPDATE cli_chat_lifetime_candidate SET active=0 WHERE conversation_id=OLD.id;
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE conversation_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_conversation_owner_change_candidate AFTER UPDATE OF account_id,id ON conversations
    WHEN OLD.account_id IS NOT NEW.account_id OR OLD.id IS NOT NEW.id
    BEGIN
      UPDATE cli_chat_lifetime_candidate SET active=0 WHERE conversation_id=OLD.id;
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE conversation_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_message_delete_candidate AFTER DELETE ON messages
    BEGIN
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_message_move_candidate AFTER UPDATE OF conversation_id,role,kind,id ON messages
    WHEN OLD.conversation_id IS NOT NEW.conversation_id OR OLD.role IS NOT NEW.role OR OLD.kind IS NOT NEW.kind OR OLD.id IS NOT NEW.id
    BEGIN
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_message_binding_change_candidate AFTER UPDATE OF payload_json ON messages
    WHEN
      json_extract(CASE WHEN json_valid(OLD.payload_json) THEN OLD.payload_json ELSE '{}' END,'$.runner_job_id')
        IS NOT json_extract(CASE WHEN json_valid(NEW.payload_json) THEN NEW.payload_json ELSE '{}' END,'$.runner_job_id')
      OR json_extract(CASE WHEN json_valid(OLD.payload_json) THEN OLD.payload_json ELSE '{}' END,'$.operation_id')
        IS NOT json_extract(CASE WHEN json_valid(NEW.payload_json) THEN NEW.payload_json ELSE '{}' END,'$.operation_id')
      OR json_extract(CASE WHEN json_valid(OLD.payload_json) THEN OLD.payload_json ELSE '{}' END,'$.generation')
        IS NOT json_extract(CASE WHEN json_valid(NEW.payload_json) THEN NEW.payload_json ELSE '{}' END,'$.generation')
      OR json_extract(CASE WHEN json_valid(OLD.payload_json) THEN OLD.payload_json ELSE '{}' END,'$.provider')
        IS NOT json_extract(CASE WHEN json_valid(NEW.payload_json) THEN NEW.payload_json ELSE '{}' END,'$.provider')
      OR json_extract(CASE WHEN json_valid(OLD.payload_json) THEN OLD.payload_json ELSE '{}' END,'$.mode')
        IS NOT json_extract(CASE WHEN json_valid(NEW.payload_json) THEN NEW.payload_json ELSE '{}' END,'$.mode')
    BEGIN
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE message_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_runner_binding_change_candidate AFTER UPDATE OF id,mode,provider ON runner_jobs
    WHEN OLD.id IS NOT NEW.id OR OLD.mode IS NOT NEW.mode OR OLD.provider IS NOT NEW.provider
    BEGIN
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE job_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS cli_chat_runner_delete_candidate AFTER DELETE ON runner_jobs
    BEGIN
      UPDATE cli_chat_binding_candidate SET state='revoked' WHERE job_id=OLD.id;
    END;
  `);
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(err){try{db.exec('ROLLBACK');}catch{}throw err;}
  }
  const life=db.prepare('SELECT * FROM cli_chat_lifetime_candidate WHERE conversation_id=?');
  const conversation=db.prepare('SELECT id,account_id FROM conversations WHERE id=?');
  const job=db.prepare('SELECT * FROM cli_chat_binding_candidate WHERE job_id=?');
  const legacy=db.prepare('SELECT id,mode,provider,status FROM runner_jobs WHERE id=?');
  const message=db.prepare('SELECT id,conversation_id,role,kind,payload_json FROM messages WHERE id=?');
  function scope({accountId,conversationId,generation}){
    if(!validId(accountId)||!rowId(conversationId)||!validId(generation))throw fail();
    const c=conversation.get(conversationId),l=life.get(conversationId);
    if(!c||c.account_id!==accountId||!l||l.active!==1||
      l.account_id!==accountId||l.generation!==generation)throw fail();
  }
  function binding(key){
    scope(key);
    if(!validId(key.jobId)||!validId(key.operationId)||!rowId(key.messageId))throw fail();
    const r=job.get(key.jobId);
    if(!r||r.state==='revoked'||r.account_id!==key.accountId||r.conversation_id!==key.conversationId||
      r.generation!==key.generation||r.operation_id!==key.operationId||r.message_id!==key.messageId)throw fail();
    const j=legacy.get(r.job_id),m=message.get(r.message_id);
    if(!j||j.mode!=='local_cli'||j.provider!==r.provider||!m||m.conversation_id!==r.conversation_id||
      m.role!=='brain'||m.kind!=='cli_run')throw fail();
    let payload;
    try{payload=JSON.parse(m.payload_json);}catch{throw fail();}
    if(payload?.runner_job_id!==r.job_id||payload.mode!=='local_cli'||payload.provider!==r.provider||
      payload.operation_id!==r.operation_id||payload.generation!==r.generation)throw fail();
    const expected=r.state==='reserved'||r.state==='claimed'?'running':r.state==='cancelled_local'?'cancelled':r.state;
    if(j.status!==expected||payload.status!==expected)throw fail();
    return r;
  }
  function setTerminal(r,status,answer){
    const legacyStatus=status==='cancelled_local'?'cancelled':status;
    const payload={runner_job_id:r.job_id,mode:'local_cli',provider:r.provider,operation_id:r.operation_id,
      generation:r.generation,status:legacyStatus,provider_confirmation:status==='done'?'success':'unconfirmed'};
    assertOne(db.prepare(`UPDATE runner_jobs SET status=?,finished_at=datetime('now','localtime')
      WHERE id=? AND mode='local_cli' AND provider=? AND status='running'`).run(legacyStatus,r.job_id,r.provider));
    assertOne(db.prepare(`UPDATE messages SET content=?,payload_json=? WHERE id=? AND conversation_id=? AND role='brain' AND kind='cli_run'`)
      .run(answer,JSON.stringify(payload),r.message_id,r.conversation_id));
    assertOne(db.prepare('UPDATE cli_chat_binding_candidate SET state=? WHERE job_id=? AND operation_id=? AND state=?')
      .run(status,r.job_id,r.operation_id,r.state));
    return receipt(job.get(r.job_id));
  }
  function finish(key,projection){
    return transaction(()=>{
      const r=binding(key);
      if(terminals.has(r.state))return receipt(r); // immutable, even after close race
      const {status,answer='',providerConfirmation}=projection||{};
      if(!terminals.has(status)||typeof answer!=='string'||answer.length>32000||
        (status==='done'&&(r.state!=='claimed'||providerConfirmation!=='success'||!answer.trim()))||
        (status!=='done'&&providerConfirmation!=='unconfirmed'))throw fail();
      if(r.state!=='claimed'&&status!=='cancelled_local'&&status!=='unknown')throw fail();
      return setTerminal(r,status,answer);
    });
  }
  return Object.freeze({
    /** This is called only after the trusted host has resolved the account. */
    enroll({accountId,conversationId}){
      return transaction(()=>{
        if(!validId(accountId)||!rowId(conversationId)||conversation.get(conversationId)?.account_id!==accountId)throw fail();
        const old=life.get(conversationId);
        if(old?.active===1){
          if(old.account_id!==accountId)throw fail();
          return {accountId,conversationId,generation:old.generation};
        }
        const generation=randomUUID();
        db.prepare(`INSERT INTO cli_chat_lifetime_candidate(conversation_id,account_id,generation,active) VALUES (?,?,?,1)
          ON CONFLICT(conversation_id) DO UPDATE SET account_id=excluded.account_id,generation=excluded.generation,active=1`)
          .run(conversationId,accountId,generation);
        return {accountId,conversationId,generation};
      });
    },
    /** Reserve actual product job & chat rows BEFORE any provider dispatch. */
    reserve(key,{jobId,provider,prompt,title='',workspace=''}){
      return transaction(()=>{
        scope(key);
        if(!validId(jobId)||!providers.has(provider)||typeof prompt!=='string'||!prompt.trim()||prompt.length>64000||
          typeof title!=='string'||title.length>128||typeof workspace!=='string'||workspace.length>1024||job.get(jobId))throw fail();
        const operationId=randomUUID();
        db.prepare(`INSERT INTO runner_jobs(id,mode,provider,title,workspace,prompt,status,log_text)
          VALUES (?,'local_cli',?,?,?,?, 'running','')`).run(jobId,provider,title,workspace,prompt);
        const payload=JSON.stringify({runner_job_id:jobId,mode:'local_cli',provider,operation_id:operationId,
          generation:key.generation,status:'running'});
        const result=db.prepare("INSERT INTO messages(conversation_id,role,kind,content,payload_json) VALUES (?,'brain','cli_run','',?)")
          .run(key.conversationId,payload);
        const messageId=Number(result.lastInsertRowid);
        db.prepare(`INSERT INTO cli_chat_binding_candidate(job_id,operation_id,message_id,conversation_id,account_id,generation,provider,state)
          VALUES (?,?,?,?,?,?,?,'reserved')`).run(jobId,operationId,messageId,key.conversationId,key.accountId,key.generation,provider);
        return receipt(job.get(jobId));
      });
    },
    /** True exactly once. The caller must never dispatch on false or error. */
    claim(key){
      return transaction(()=>{
        const r=binding(key);
        if(r.state!=='reserved')return {dispatch:false,...receipt(r)};
        assertOne(db.prepare("UPDATE cli_chat_binding_candidate SET state='claimed' WHERE job_id=? AND operation_id=? AND state='reserved'")
          .run(r.job_id,r.operation_id));
        return {dispatch:true,...receipt(job.get(r.job_id))};
      });
    },
    /** Only host-validated public projection, not arbitrary client input. */
    finish,
    status(key){return transaction(()=>receipt(binding(key)));},
    /** Explicit local observation: not a provider cancellation or charge receipt. */
    cancelLocal(key){return finish(key,{status:'cancelled_local',providerConfirmation:'unconfirmed'});},
    /** Only invoked after host independently establishes lost process ownership. */
    markInterrupted(key){return finish(key,{status:'unknown',providerConfirmation:'unconfirmed'});},
  });
}
