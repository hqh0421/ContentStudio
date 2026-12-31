/** Full official stdio MCP -> durable host grant -> actual multi-platform
 * service -> synthetic loopback OpenCLI bridge -> actual isolated SQLite.
 * No real user account, browser, model or other network.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-ops-sync-'));
process.env.DATA_DIR=temp;process.env.DB_PATH=path.join(temp,'fixture.db');
const requests=[];
let mode='partial';
const bridge=http.createServer((req,res)=>{
 if(req.method!=='POST'||req.url!=='/multi/pull'||req.headers['x-bridge-token']!=='fixture-bridge'){
   res.writeHead(403);res.end('{}');return;
 }
 let body='';req.on('data',d=>body+=d);
 req.on('end',()=>{
  const input=JSON.parse(body);requests.push(input);
  const p=input.platforms;
  const result=mode==='cross'
    ?{ok:true,requested:p,accounts:[{platform:'x',followers:999}],posts:[],errors:{}}
    :{ok:true,requested:p,accounts:[{platform:'douyin',followers:87,post_count:1,total_views:51,account_id:'fixture-private'}],
      posts:[{platform:'douyin',external_id:'qa-post',title:'PRIVATE_TITLE',views:51,raw:{cookie:'PRIVATE_COOKIE'}}],
      errors:{youtube:'PRIVATE_BRIDGE_ERROR'}};
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));
 });
});
await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
process.env.MP_BRIDGE_URL='http://127.0.0.1:'+bridge.address().port;process.env.MP_BRIDGE_TOKEN='fixture-bridge';
const {db,setSetting}=await import('../lib/db.js');
const {getMultiOverview,startScopedMultiSync,getMultiSyncJob}=await import('../lib/multi-platform.js');
const {createOpsReadBroker,listenOpsReadBroker}=await import('../lib/ops-tool-broker.js');
const {createOpsSyncLedger}=await import('../lib/ops-sync-ledger.js');
setSetting('multi.x_handle','fixture-not-authorized');
const read=createOpsReadBroker({readOverview:getMultiOverview});
const sync=createOpsSyncLedger({db,dispatch:startScopedMultiSync,getJob:getMultiSyncJob});
const listener=await listenOpsReadBroker(read,{sync});
const clients=[];
async function connect(readToken='',syncToken=''){
 const c=new Client({name:'sync-fixture',version:'1.0.0'});
 const transport=new StdioClientTransport({command:process.execPath,args:[path.join(app,'scripts/contentstudio-mcp.mjs')],cwd:app,env:{
   CONTENTSTUDIO_MCP_PORT:String(listener.port),CONTENTSTUDIO_MCP_GRANT:readToken,CONTENTSTUDIO_MCP_SYNC_GRANT:syncToken}});
 await c.connect(transport);clients.push(c);return c;
}
async function tool(c,name,args={}){return c.callTool({name,arguments:args});}
const value=response=>{assert(!response.isError,JSON.stringify(response));return JSON.parse(response.content[0].text);};
async function waitStatus(c){
 for(let i=0;i<100;i++){
  const s=value(await tool(c,'ops_sync_status'));
  if(!['starting','running'].includes(s.status))return s;
  await new Promise(r=>setTimeout(r,40));
 }
 throw Error('timeout waiting for scoped sync');
}
try{
 const readToken=read.issue({platforms:['douyin','youtube'],maxCalls:6});
 const ro=await connect(readToken);
 assert.deepEqual((await ro.listTools()).tools.map(t=>t.name),['ops_read_summary']);
 assert.equal(requests.length,0);
 const auth=sync.issue({platforms:['douyin','youtube']});
 const c=await connect(readToken,auth.token);
 assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['ops_read_summary','ops_sync_start','ops_sync_status']);
 assert.throws(()=>sync.issue({platforms:['wechat']}),/scope/);
 assert.throws(()=>sync.start(readToken),/authorized/);
 assert.equal(requests.length,0);
 const revokedBefore=sync.issue({platforms:['douyin']});sync.revoke(revokedBefore.token);
 assert.throws(()=>sync.start(revokedBefore.token),/authorized/);
 const expiredBefore=sync.issue({platforms:['douyin'],ttlMs:1});
 await new Promise(r=>setTimeout(r,5));
 assert.throws(()=>sync.start(expiredBefore.token),/authorized/);
 assert.equal(requests.length,0);
 const initial=value(await tool(c,'ops_sync_start'));
 assert.equal(initial.operation_id,auth.id);
 const second=value(await tool(c,'ops_sync_start'));
 assert.equal(second.operation_id,auth.id);
 const finished=await waitStatus(c);
 assert.equal(finished.status,'partial');assert.deepEqual(finished.outcomes,{douyin:'completed',youtube:'failed'});
 assert.equal(requests.length,1);assert.deepEqual(requests[0].platforms,['douyin','youtube']);
 assert(!('xHandle' in requests[0]));
 assert(!JSON.stringify(finished).includes('PRIVATE_'));
 assert.equal(db.prepare("SELECT views FROM platform_posts WHERE platform='douyin'").get().views,51);
 assert.equal(db.prepare("SELECT count(*) AS n FROM platform_accounts WHERE platform='x'").get().n,0);
 const summary=value(await tool(c,'ops_read_summary'));
 assert.equal(summary.platforms[0].metric_count,51);assert.equal(summary.platforms[1].metric_count,null);
 assert(!JSON.stringify(summary).includes('PRIVATE_'));
 assert.equal(value(await tool(c,'ops_sync_start')).status,'partial');
 assert.equal(requests.length,1);
 sync.revoke(auth.token);
 assert((await tool(c,'ops_sync_status')).isError);
 const repeat=sync.issue({platforms:['douyin']});
 const c2=await connect('',repeat.token);
 mode='cross';value(await tool(c2,'ops_sync_start'));
 const unknown=await waitStatus(c2);
 assert.equal(unknown.status,'unknown');assert.equal(requests.length,2);
 assert.equal(db.prepare("SELECT count(*) AS n FROM platform_accounts WHERE platform='x'").get().n,0);
 assert.equal(db.prepare("SELECT views FROM platform_posts WHERE platform='douyin'").get().views,51);
 assert.equal(value(await tool(c2,'ops_sync_start')).status,'unknown');
 assert.equal(requests.length,2);
 const blocked=sync.issue({platforms:['bilibili']});
 const c3=await connect('',blocked.token);
 assert.equal(value(await tool(c3,'ops_sync_start')).status,'blocked');
 assert.equal(requests.length,2);
 // Recreate the host ledger around the same DB, no retry of unknown receipt.
 const restart=createOpsSyncLedger({db,dispatch:startScopedMultiSync,getJob:()=>null});
 assert.equal(restart.status(repeat.token).status,'unknown');
 assert.equal(restart.start(repeat.token).status,'unknown');
 assert.equal(requests.length,2);
 console.log('PASS: actual MCP + host multi-platform service + scoped synthetic bridge + real SQLite; partial, one dispatch, revoke, cross-scope fail closed, unknown replay/next-op blocked.');
}finally{
 for(const c of clients)await c.close().catch(()=>{});
 await listener.close();await new Promise(resolve=>bridge.close(resolve));db.close();
 fs.rmSync(temp,{recursive:true,force:true});
}
