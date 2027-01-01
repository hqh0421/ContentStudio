/** Actual official SDK stdio + loopback + isolated SQLite. Consent is injected
 * only by this test; no human confirmation or genuine account data is claimed. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {createOpsReadBroker,listenOpsReadBroker} from '../lib/ops-tool-broker.js';
import {createExternalMcpPairing,nativeExternalMcpConsent} from '../lib/external-mcp-pairing.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-external-pair-'));
process.env.DATA_DIR=tmp;process.env.DB_PATH=path.join(tmp,'fixture.db');
const {db,setSetting}=await import('../lib/db.js');
const {getMultiOverview}=await import('../lib/multi-platform.js');
let reads=0,now=Date.now(),prompts=0,issued=0;
const active=[],clients=[];
const broker=()=>{const b=createOpsReadBroker({clock:()=>now,readOverview:()=>{reads++;return getMultiOverview();}});return {...b,issue:scope=>{issued++;return b.issue(scope);}};};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const start=async(confirm,extra={})=>{
 const b=broker();const pairing=createExternalMcpPairing({broker:b,confirm:async (scope,opts)=>{prompts++;return confirm(scope,opts);},platforms:['wechat'],ttlMs:1000,maxCalls:2,clock:()=>now,...extra});
 const listener=await listenOpsReadBroker(b,{pairing});active.push(listener);return {...listener,pairing};
};
const connect=async(h,modern=false)=>{
 const c=new Client({name:'external-fixture',version:'1.0.0'},modern?{versionNegotiation:{mode:{pin:'2026-07-28'}}}:{});
 const t=new StdioClientTransport({command:process.execPath,args:[path.join(app,'scripts/external-mcp-pairing.mjs')],cwd:app,env:{CS_EXTERNAL_MCP_PORT:String(h.port),CS_EXTERNAL_MCP_TICKET:h.pairing.ticket}});
 await c.connect(t);clients.push(c);return c;
};
const tool=c=>c.callTool({name:'ops_read_summary',arguments:{}});
function request(h,route,token,{origin,body='{}',abort=false}={}){
 let req;const promise=new Promise((resolve,reject)=>{
 req=http.request({hostname:'127.0.0.1',port:h.port,path:route,method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(origin?{Origin:origin}:{})}},res=>{let s='';res.on('data',x=>s+=x);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(s)}));});
 req.on('error',e=>abort?resolve({aborted:true}):reject(e));req.end(body);
 });return {promise,cancel:()=>req.destroy()};
}
const post=(h,route,token,opts)=>request(h,route,token,opts).promise;
try{
 db.prepare("INSERT INTO articles(title,title_norm,status,reads,shares,follows,favorites) VALUES ('PRIVATE_TITLE','fixture-title','published',137,2,1,1)").run();
 db.prepare("INSERT INTO metrics_overview(date,cumulative_follows) VALUES ('2026-12-31',43)").run();setSetting('sync.full_last_at','2026-12-31 09:00:00');
 db.prepare("INSERT INTO platform_accounts(platform,handle,display_name,account_id,profile_url,followers,post_count,total_views,status,raw_json,synced_at) VALUES ('douyin','PRIVATE_HANDLE','PRIVATE_NAME','PRIVATE_ID','https://private.invalid',123,3,456,'connected','{}','2026-12-31 10:00:00')").run();
 const entered=deferred(),approval=deferred();
 const h=await start(scope=>{assert.deepEqual(scope.platforms,['wechat']);assert.equal(scope.maxCalls,2);assert.equal(scope.ttlMs,1000);assert(Object.isFrozen(scope.platforms));entered.resolve();return approval.promise;});
 const ticket=h.pairing.ticket;
 const c=await connect(h,true);assert.equal(c.getProtocolEra(),'modern');
 assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['ops_read_summary']);
 assert.equal(prompts,0);assert.equal(reads,0);
 assert.equal((await post(h,'/ops/read-summary',ticket)).status,403);
 assert.equal((await post(h,'/ops/external-pair','0'.repeat(64))).status,403);
 assert.equal((await post(h,'/ops/external-pair',ticket,{origin:'https://evil.invalid'})).status,403);
 assert.equal((await post(h,'/ops/external-pair',ticket,{body:'{"platforms":["x"]}'})).status,400);
 assert.equal(prompts,0);
 const result=tool(c);await entered.promise;
 assert.equal(reads,0);assert.equal(prompts,1);assert.equal((await post(h,'/ops/external-pair',ticket)).status,403);
 approval.resolve(true);const first=await result;assert(!first.isError);
 const value=JSON.parse(first.content[0].text);assert.equal(value.platforms.length,1);
 assert.equal(value.platforms[0].platform,'wechat');assert.equal(value.platforms[0].followers,43);assert.equal(value.platforms[0].metric_count,137);
 assert(!JSON.stringify(first).includes('PRIVATE_'));assert(!JSON.stringify(first).includes(ticket));assert.equal(reads,1);
 assert(!((await tool(c)).isError));assert((await tool(c)).isError);assert.equal(reads,2);assert.equal(prompts,1);
 assert.equal((await post(h,'/ops/external-pair',ticket)).status,403);
 const denied=await start(()=>false);const dc=await connect(denied);assert((await tool(dc)).isError);assert((await tool(dc)).isError);assert.equal(prompts,2);assert.equal(reads,2);
 const stale=await start(()=>true,{pairWindowMs:1});now+=2;const sc=await connect(stale);assert((await tool(sc)).isError);assert.equal(prompts,2);assert.equal(reads,2);
 const revoked=await start(()=>true);const rc=await connect(revoked);assert(!((await tool(rc)).isError));revoked.pairing.revoke();assert((await tool(rc)).isError);assert.equal(reads,3);
 const expiry=await start(()=>true);const ec=await connect(expiry);assert(!((await tool(ec)).isError));now+=1001;assert((await tool(ec)).isError);assert.equal(reads,4);
 const lateIn=deferred(),lateOk=deferred();const late=await start(()=>{lateIn.resolve();return lateOk.promise;},{pairWindowMs:1});
 const pending=post(late,'/ops/external-pair',late.pairing.ticket);await lateIn.promise;now+=2;lateOk.resolve(true);assert.equal((await pending).status,403);
 const abortIn=deferred(),abortOk=deferred();let lossSignal=null;const lost=await start((_scope,{signal}={})=>{lossSignal=signal;abortIn.resolve();return abortOk.promise;});
 const lostReq=request(lost,'/ops/external-pair',lost.pairing.ticket,{abort:true});await abortIn.promise;lostReq.cancel();await lostReq.promise;
 await new Promise(r=>setTimeout(r,100));assert(lossSignal?.aborted,'disconnect must abort pending native confirmation');abortOk.resolve(true);
 assert.equal((await post(lost,'/ops/external-pair',lost.pairing.ticket)).status,403);
 const revokeIn=deferred(),revokeOk=deferred();const cancelled=await start(()=>{revokeIn.resolve();return revokeOk.promise;});
 const cr=post(cancelled,'/ops/external-pair',cancelled.pairing.ticket);await revokeIn.promise;cancelled.pairing.revoke();revokeOk.resolve(true);assert.equal((await cr).status,403);
 assert.equal(issued,3,'no grants minted for denied/revoked-pending/expired/disconnected requests');
 const raw=await start(()=>true);const rawResponse=await post(raw,'/ops/external-pair',raw.pairing.ticket);assert.equal(rawResponse.status,200);const rawGrant=rawResponse.body.grant;assert(/^[a-f0-9]{64}$/.test(rawGrant));assert.equal((await post(raw,'/ops/recent-posts',rawGrant)).status,403);assert.equal((await post(raw,'/ops/sync-start',rawGrant)).status,404);assert.equal((await post(raw,'/ops/read-summary',rawGrant,{body:'{"platform":"douyin"}'})).status,400);raw.pairing.revoke();assert.equal((await post(raw,'/ops/read-summary',rawGrant)).status,403);assert.equal(issued,4);
 if(process.env.CS_EXTERNAL_MCP_HELPER){const confirm=nativeExternalMcpConsent(process.env.CS_EXTERNAL_MCP_HELPER);assert.equal(await confirm({platforms:['invalid'],ttlMs:1000,maxCalls:2,challenge:'a'.repeat(32)}),false);console.log('PASS actual native helper fails closed on malformed scope, no dialog.');}
 const disabled=await listenOpsReadBroker(broker());active.push(disabled);assert.equal((await post(disabled,'/ops/external-pair',ticket)).status,404);
 assert.equal(reads,4);assert.equal(db.prepare('SELECT count(*) AS n FROM articles').get().n,1);assert.equal(db.prepare('SELECT count(*) AS n FROM platform_accounts').get().n,1);
 console.log('PASS external MCP modern/legacy real stdio + SQLite; no prompt on initialize; one-shot explicit approval; scope, origin, forged, duplicate, denial, expiry, revocation, disconnect, budget, default off; no real data or human prompt.');
}finally{
 for(const c of clients)await c.close().catch(()=>{});
 for(const h of active)await h.close();
 db.close();
 const actual=fs.realpathSync(tmp);const base=fs.realpathSync(os.tmpdir());if(path.dirname(actual)!==base||!path.basename(actual).startsWith('contentstudio-external-pair-'))throw Error('Unexpected fixture path');
 fs.rmSync(actual,{recursive:true,force:true});
}
