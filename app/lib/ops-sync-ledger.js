/** Durable, explicitly authorized OpenCLI collection operation candidate.
 * Host-owned DB and dispatch; no global tool registration or grant endpoint.
 * An uncertain dispatch is fenced, never retried automatically.
 */
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {ScopedMultiSyncBusy,validateScopedPlatforms} from './multi-platform.js';
const digest=token=>createHash('sha256').update(token).digest('hex');
const tokenOk=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
const MAX_TTL=15*60*1000;


export function createOpsSyncLedger({db,dispatch,getJob,clock=Date.now}={}){
  if(!db||typeof dispatch!=='function'||typeof getJob!=='function')throw Error('Host sync services required');
  // Only created by the explicit host controller. Not in production startup.
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_ops_sync_candidate (
      id TEXT PRIMARY KEY, grant_digest TEXT NOT NULL UNIQUE, scope_json TEXT NOT NULL,
      expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK(state IN ('authorized','starting','running','completed','partial','failed','unknown','blocked','expired','revoked')),
      created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
      host_job_id TEXT, outcomes_json TEXT
  )`);
  const byToken=db.prepare('SELECT * FROM mcp_ops_sync_candidate WHERE grant_digest=?');
  const byId=db.prepare('SELECT * FROM mcp_ops_sync_candidate WHERE id=?');
  function read(token){if(!tokenOk(token))throw Error('Sync not authorized');const row=byToken.get(digest(token));
    if(!row||row.revoked||row.expires<=clock())throw Error('Sync not authorized');return row;}
  function finish(row,state,outcomes=null){
    db.prepare("UPDATE mcp_ops_sync_candidate SET state=?,finished_at=?,outcomes_json=? WHERE id=? AND state IN ('starting','running')")
      .run(state,clock(),outcomes?JSON.stringify(outcomes):null,row.id);
  }
  function receipt(row){return {operation_id:row.id,status:row.state,platforms:JSON.parse(row.scope_json),
      started_at:row.started_at??null,finished_at:row.finished_at??null,
      outcomes:row.outcomes_json?JSON.parse(row.outcomes_json):null};}
  function reconcile(row){
    if(row.state==='starting'){
      if(clock()-row.started_at>30000)finish(row,'unknown');
      return byId.get(row.id);
    }
    if(row.state!=='running')return row;
    const job=row.host_job_id?getJob(row.host_job_id):null;
    if(!job){finish(row,'unknown');return byId.get(row.id);}
    if(job.status==='running')return row;
    const scope=JSON.parse(row.scope_json);
    if(job.status!=='done'||!job.summary?.outcomes){finish(row,'unknown');return byId.get(row.id);}
    const outcomes=Object.fromEntries(scope.map(p=>[p,['completed','failed','unknown'].includes(job.summary.outcomes[p])?job.summary.outcomes[p]:'unknown']));
    const n=Object.values(outcomes).filter(x=>x==='completed').length;
    finish(row,n===scope.length?'completed':n>0?'partial':Object.values(outcomes).includes('unknown')?'unknown':'failed',outcomes);
    return byId.get(row.id);
  }
  function reconcileActive(){for(const row of db.prepare("SELECT * FROM mcp_ops_sync_candidate WHERE state IN ('starting','running')").all())reconcile(row);}
  return {
    issue({platforms,ttlMs=MAX_TTL}){
      const scope=validateScopedPlatforms(platforms);
      if(!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>MAX_TTL)throw Error('Invalid sync approval duration');
      reconcileActive();
      db.prepare("UPDATE mcp_ops_sync_candidate SET state='expired',finished_at=? WHERE state='authorized' AND expires<=?").run(clock(),clock());
      const outstanding=db.prepare("SELECT count(*) AS n FROM mcp_ops_sync_candidate WHERE state='authorized'").get().n;
      if(outstanding>=32)throw Error('Too many outstanding sync approvals');
      const token=randomBytes(32).toString('hex'),id=randomUUID(),now=clock();
      db.prepare("INSERT INTO mcp_ops_sync_candidate(id,grant_digest,scope_json,expires,state,created_at) VALUES (?,?,?,?,'authorized',?)")
        .run(id,digest(token),JSON.stringify(scope),now+ttlMs,now);
      return {id,token};
    },
    revoke(token){if(!tokenOk(token))return;
      db.prepare("UPDATE mcp_ops_sync_candidate SET revoked=1,state=CASE WHEN state='authorized' THEN 'revoked' ELSE state END WHERE grant_digest=?").run(digest(token));},
    revokeAll(){db.exec("UPDATE mcp_ops_sync_candidate SET revoked=1,state=CASE WHEN state='authorized' THEN 'revoked' ELSE state END");},
    start(token){
      const first=read(token);
      if(first.state!=='authorized')return receipt(reconcile(first));
      // Durable, serialized claim before starting the browser collection. A
      // crash at any boundary leaves the operation fenced for reconciliation.
      reconcileActive();
      db.exec('BEGIN IMMEDIATE');
      let claimed;
      try{
        const row=read(token);
        if(row.state!=='authorized'){db.exec('COMMIT');return receipt(reconcile(row));}
        const busy=db.prepare("SELECT 1 FROM mcp_ops_sync_candidate WHERE state IN ('starting','running','unknown') LIMIT 1").get();
        if(busy){
          db.prepare("UPDATE mcp_ops_sync_candidate SET state='blocked',finished_at=? WHERE id=? AND state='authorized'").run(clock(),row.id);
          db.exec('COMMIT');return receipt(byId.get(row.id));
        }
        claimed=db.prepare("UPDATE mcp_ops_sync_candidate SET state='starting',started_at=? WHERE id=? AND state='authorized' AND revoked=0 AND expires>?")
          .run(clock(),row.id,clock()).changes===1;
        db.exec('COMMIT');
      }catch(err){try{db.exec('ROLLBACK')}catch{};throw err;}
      if(!claimed)throw Error('Sync not authorized');
      const row=byId.get(first.id);
      try{
        const job=dispatch(JSON.parse(row.scope_json));
        if(!job||typeof job.id!=='string'||job.status!=='running'||JSON.stringify(job.requested)!==row.scope_json)throw Error('Uncertain host dispatch');
        db.prepare("UPDATE mcp_ops_sync_candidate SET state='running',host_job_id=? WHERE id=? AND state='starting'").run(job.id,row.id);
      }catch(err){
        finish(row,err instanceof ScopedMultiSyncBusy?'blocked':'unknown');
      }
      return receipt(reconcile(byId.get(row.id)));
    },
    status(token){return receipt(reconcile(read(token)));}
  };
}
