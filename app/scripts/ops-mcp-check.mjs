/** Official MCP SDK stdio integration against an actual isolated ContentStudio DB.
 * No external model, OpenCLI, production DB, or user credentials.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {createOpsReadBroker,listenOpsReadBroker} from '../lib/ops-tool-broker.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-mcp-ops-'));
process.env.DATA_DIR=tmp;process.env.DB_PATH=path.join(tmp,'fixture.db');
const {db,setSetting}=await import('../lib/db.js');
const {getMultiOverview}=await import('../lib/multi-platform.js');
let reads=0,now=Date.now();
const broker=createOpsReadBroker({clock:()=>now,readOverview:()=>{reads++;return getMultiOverview();}});
const listener=await listenOpsReadBroker(broker);
const clients=[];
const connect=async(token,modern=false)=>{
 const c=new Client({name:'fixture',version:'1.0.0'},modern?{versionNegotiation:{mode:{pin:'2026-07-28'}}}:{});
 const t=new StdioClientTransport({command:process.execPath,args:[path.join(app,'scripts/contentstudio-mcp.mjs')],cwd:app,env:{CONTENTSTUDIO_MCP_PORT:String(listener.port),CONTENTSTUDIO_MCP_GRANT:token}});
 await c.connect(t);clients.push(c);return c;
};
const call=c=>c.callTool({name:'ops_read_summary',arguments:{}});
function post(token,body,origin){
 return new Promise((resolve,reject)=>{
  const req=http.request({hostname:'127.0.0.1',port:listener.port,path:'/ops/read-summary',method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(origin?{Origin:origin}:{})}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(body);
 });
}
try{
 db.prepare("INSERT INTO articles(title,title_norm,status,reads,shares,follows,favorites) VALUES ('PRIVATE_TITLE','fixture-title','published',17,2,1,1)").run();
 db.prepare("INSERT INTO metrics_overview(date,cumulative_follows) VALUES ('2026-12-31',35)").run();
 setSetting('sync.full_last_at','2026-12-31 09:00:00');
 db.prepare("INSERT INTO platform_accounts(platform,handle,display_name,account_id,profile_url,followers,post_count,total_views,status,raw_json,synced_at) VALUES ('douyin','PRIVATE_HANDLE','PRIVATE_NAME','PRIVATE_ID','https://private.invalid',123,3,456,'connected','{\"secret\":\"PRIVATE_RAW\"}','2026-12-31 10:00:00')").run();
 db.prepare("INSERT INTO platform_posts(platform,external_id,title,status,views,raw_json) VALUES ('douyin','p1','PRIVATE_POST','published',27,'{\"cookie\":\"PRIVATE_COOKIE\"}')").run();
 const token=broker.issue({platforms:['wechat','douyin'],maxCalls:4});
 const legacy=await connect(token);
 const tools=await legacy.listTools();assert.deepEqual(tools.tools.map(t=>t.name),['ops_read_summary']);
 assert.equal(reads,0);
 const first=await call(legacy);assert(!first.isError);
 const data=JSON.parse(first.content[0].text);
 assert.equal(data.freshness,'cached_not_live');assert.deepEqual(data.platforms.map(x=>x.platform),['wechat','douyin']);
 assert.equal(data.platforms[0].followers,35);assert.equal(data.platforms[0].metric_count,17);
 assert.equal(data.platforms[1].metric_count,27);assert.equal(data.platforms[1].followers,123);
 assert(!JSON.stringify(first).includes('PRIVATE_'));assert(!JSON.stringify(first).includes(token));
 assert.equal(reads,1);
 assert.equal(await post(token,'{}','https://evil.invalid'),403);
 assert.equal(await post(token,'{"platforms":["x"]}'),400);
 assert.equal(await post('0'.repeat(64),'{}'),403);
 assert.equal(reads,1);
 const modern=await connect(token,true);
 assert.equal(modern.getProtocolEra(),'modern');
 assert(!((await call(modern)).isError));assert.equal(reads,2);
 broker.revoke(token);assert((await call(legacy)).isError);assert.equal(reads,2);
 const expiring=broker.issue({platforms:['wechat'],ttlMs:1});now+=2;
 const expired=await connect(expiring);assert((await call(expired)).isError);assert.equal(reads,2);
 const once=broker.issue({platforms:['x'],maxCalls:1});
 const one=await connect(once);const empty=await call(one);assert(!empty.isError);
 assert.equal(JSON.parse(empty.content[0].text).platforms[0].metric_count,null);
 assert((await call(one)).isError);assert.equal(reads,3);
 assert.equal(db.prepare('SELECT count(*) AS n FROM platform_accounts').get().n,1);
 assert.equal(db.prepare('SELECT count(*) AS n FROM articles').get().n,1);
 console.log('PASS: official legacy + modern stdio, actual synthetic host SQLite, scoped aggregate, no raw fields, origin/args/token denial, revoke/expiry/budget, no business writes.');
}finally{
 for(const c of clients)await c.close().catch(()=>{});
 await listener.close();db.close();
 fs.rmSync(tmp,{recursive:true,force:true});
}
