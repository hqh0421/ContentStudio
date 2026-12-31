/** Real vendor CLI probe against synthetic operations DB, no model turn.
 * Explicitly pass known executable paths; no auto execution from PATH.
 * Each vendor gets a new empty HOME and only fixture MCP config.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {createOpsReadBroker,listenOpsReadBroker} from '../lib/ops-tool-broker.js';

if(process.env.CONTENTSTUDIO_NATIVE_CLI_FIXTURE!=='SYNTHETIC-MCP-NO-MODEL')throw Error('Explicit fixture opt-in required');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cs-native-mcp-'));
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const node=process.execPath, entry=path.join(app,'scripts/contentstudio-mcp.mjs');
function sub(...p){const full=path.join(root,...p);fs.mkdirSync(full,{recursive:true});return full;}
const dbdir=sub('db'); process.env.DATA_DIR=dbdir;process.env.DB_PATH=path.join(dbdir,'fixture.db');
const syncFixture=process.env.CONTENTSTUDIO_NATIVE_SYNC_FIXTURE==='SYNTHETIC-OPENCLI-BRIDGE';
let fixtureRequests=0,fixtureBridge=null;
if(syncFixture){
 fixtureBridge=http.createServer((req,res)=>{
   if(req.method!=='POST'||req.url!=='/multi/pull'||req.headers['x-bridge-token']!=='fixture-only-bridge'){res.writeHead(403);res.end('{}');return;}
   let body='';req.on('data',d=>body+=d);req.on('end',()=>{
     try{assert.deepEqual(JSON.parse(body).platforms,['douyin']);fixtureRequests++;
       res.writeHead(200,{'Content-Type':'application/json'});
       res.end(JSON.stringify({ok:true,requested:['douyin'],accounts:[{platform:'douyin',followers:27,post_count:1,total_views:81}],posts:[{platform:'douyin',external_id:'synthetic-post',title:'Synthetic test',views:81}],errors:{}}));
     }catch{res.writeHead(400);res.end('{}');}
   });
 });
 await new Promise(resolve=>fixtureBridge.listen(0,'127.0.0.1',resolve));
 process.env.MP_BRIDGE_URL='http://127.0.0.1:'+fixtureBridge.address().port;process.env.MP_BRIDGE_TOKEN='fixture-only-bridge';
}
const {db,setSetting}=await import('../lib/db.js');
const {getMultiOverview,startScopedMultiSync,getMultiSyncJob}=await import('../lib/multi-platform.js');
db.prepare("INSERT INTO articles(title,title_norm,status,reads) VALUES ('QA synthetic','native-qa','published',137)").run();
db.prepare("INSERT INTO metrics_overview(date,cumulative_follows) VALUES ('2026-12-31',43)").run();
setSetting('sync.full_last_at','2026-12-31 12:00:00');
let calls=0;
const broker=createOpsReadBroker({readOverview:()=>{calls++;return getMultiOverview();}});
const sync=syncFixture?(await import('../lib/ops-sync-ledger.js')).createOpsSyncLedger({db,dispatch:startScopedMultiSync,getJob:getMultiSyncJob}):null;
const syncGrant=sync?sync.issue({platforms:['douyin']}):null;
const l=await listenOpsReadBroker(broker,{sync});
function isolated(vendor){
  const home=sub(vendor,'home'),work=sub(vendor,'workspace'),temp=sub(vendor,'temp'),local=sub(vendor,'local'),roaming=sub(vendor,'roaming');
  const env={
     SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',
     ComSpec:process.env.ComSpec||'C:\\Windows\\System32\\cmd.exe',SystemDrive:process.env.SystemDrive||'C:',
     PATH:[path.dirname(node),path.join(process.env.SystemRoot||'C:\\Windows','System32')].join(path.delimiter),
     HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TEMP:temp,TMP:temp,
     CODEX_HOME:sub(vendor,'codex'),CODEBUDDY_CONFIG_DIR:sub(vendor,'codebuddy'),
     HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',
     DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',DISABLE_AUTOUPDATER:'1',
     CODEBUDDY_DISABLE_BACKGROUND_TASKS:'1',CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1',
     CODEBUDDY_DISABLE_PARENT_MEMORY:'1',DO_NOT_TRACK:'1',NO_COLOR:'1'
  };
  return {home,work,env};
}
const marker='contentstudio_qa_fixture';
const token=broker.issue({platforms:['wechat'],maxCalls:6});
const e={CONTENTSTUDIO_MCP_PORT:String(l.port),CONTENTSTUDIO_MCP_GRANT:token,...(syncGrant?{CONTENTSTUDIO_MCP_SYNC_GRANT:syncGrant.token}:{})};
const config={mcpServers:{[marker]:{command:node,args:[entry],env:e}}};
function run(command,args,opts,timeout=16000){
 return new Promise(resolve=>{
   let out='',err='',timed=false;const p=spawn(command,args,{cwd:opts.work,env:opts.env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
   const timer=setTimeout(()=>{timed=true;p.kill();},timeout);
   p.stdout.on('data',d=>{out=(out+d).slice(-200000);});p.stderr.on('data',d=>{err=(err+d).slice(-50000);});
   p.on('error',()=>{clearTimeout(timer);resolve({code:null,timed,out:'',err:''});});
   p.on('close',code=>{clearTimeout(timer);resolve({code,timed,out,err});});
 });
}
async function codexProbe(binary){
 const c=isolated('codex');
 // Explicit dummy provider + no actual credentials. Do not start any turn.
 const quote=s=>JSON.stringify(s);
 const file=path.join(c.env.CODEX_HOME,'config.toml');
 fs.writeFileSync(file,[
  'model = "gpt-5"','model_provider = "fixture"','approval_policy = "never"','sandbox_mode = "read-only"',
  '[model_providers.fixture]','name="Fixture (no inference)"','base_url="http://127.0.0.1:1/v1"','wire_api="responses"',
  '[mcp_servers.'+marker+']','command='+quote(node),'args=['+quote(entry)+']',
  '[mcp_servers.'+marker+'.env]','CONTENTSTUDIO_MCP_PORT='+quote(e.CONTENTSTUDIO_MCP_PORT),'CONTENTSTUDIO_MCP_GRANT='+quote(token),...(syncGrant?['CONTENTSTUDIO_MCP_SYNC_GRANT='+quote(syncGrant.token)]:[])
 ].join('\n'));
 const p=spawn(binary,['app-server','--listen','stdio://'],{cwd:c.work,env:c.env,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
 p.stderr.resume();
 const lines=readline.createInterface({input:p.stdout});
 const pending=new Map();let seq=0,closed=false;
 lines.on('line',line=>{try{const msg=JSON.parse(line);if(pending.has(msg.id)){const fin=pending.get(msg.id);pending.delete(msg.id);fin(msg);}}catch{}});
 p.on('error',()=>{closed=true;}); p.on('close',()=>{closed=true;for(const done of pending.values())done({error:{message:'Process closed'}});pending.clear();});
 function req(method,params={}){return new Promise((resolve,reject)=>{
   if(closed)return reject(Error('Process closed'));
   const id=++seq,t=setTimeout(()=>{pending.delete(id);reject(Error('timeout '+method));},18000);
   pending.set(id,msg=>{clearTimeout(t);if(msg.error)reject(Error(method+' failed: '+String(msg.error.message).replaceAll(token,'[redacted]').slice(0,180)));else resolve(msg.result);});
   p.stdin.write(JSON.stringify({id,method,params})+'\n');
 });}
 let stage='initialize';
 try{
   await req('initialize',{clientInfo:{name:'contentstudio-fixture',version:'1.0.0'},capabilities:{experimentalApi:true}});
   p.stdin.write(JSON.stringify({method:'initialized'})+'\n');
   stage='inventory';
   const inv=await req('mcpServerStatus/list',{});
   assert(JSON.stringify(inv).includes('ops_read_summary'),'missing tool in Codex discovery');
   stage='thread';
   const thread=await req('thread/start',{cwd:c.work,ephemeral:true});
   const tid=thread.thread.id;
   stage='call';
   const output=await req('mcpServer/tool/call',{threadId:tid,server:marker,tool:'ops_read_summary',arguments:{}});
   const serialized=JSON.stringify(output);
   assert(serialized.includes('137')&&serialized.includes('43')&&serialized.includes('cached_not_live'));
   assert.equal(calls,1);assert(!serialized.includes(token));
   if(syncFixture){
     stage='sync-start';assert(JSON.stringify(inv).includes('ops_sync_start')&&JSON.stringify(inv).includes('ops_sync_status'));
     const invoke=tool=>req('mcpServer/tool/call',{threadId:tid,server:marker,tool,arguments:{}});
     const started=await invoke('ops_sync_start');assert(JSON.stringify(started).includes(syncGrant.id));
     stage='sync-status';let result='';
     for(let i=0;i<30;i++){result=JSON.stringify(await invoke('ops_sync_status'));if(result.includes('"status":"completed"')||result.includes('\"status\":\"completed\"'))break;await new Promise(r=>setTimeout(r,100));}
     assert(result.includes('completed')&&result.includes(syncGrant.id),'sync not completed');
     assert.equal(fixtureRequests,1);
     assert.equal(db.prepare("SELECT views FROM platform_posts WHERE platform='douyin'").get().views,81);
     stage='sync-replay';await invoke('ops_sync_start');assert.equal(fixtureRequests,1);
     return {provider:'Codex',discovered:true,called:true,modelTurns:0,metrics:'137 reads / 43 followers',syncCompleted:true,syntheticBridgeRequests:fixtureRequests,cacheViews:81};
   }
   return {provider:'Codex',discovered:true,called:true,modelTurns:0,metrics:'137 reads / 43 followers'};
 }catch(err){return {provider:'Codex',discovered:stage==='thread'||stage==='call',called:false,stage,error:String(err.message).slice(0,200),modelTurns:0};}
 finally{lines.close();p.stdin.end();p.kill();await new Promise(resolve=>{if(p.exitCode!==null)return resolve();p.once('close',resolve);setTimeout(resolve,1000);});}
}
async function agyProbe(binary){
 const c=isolated('agy');
 const d=path.join(c.home,'.gemini','config');fs.mkdirSync(d,{recursive:true});
 fs.writeFileSync(path.join(d,'mcp_config.json'),JSON.stringify(config));
 const x=await run(binary,['mcp','list'],c);
 return {provider:'AGY',configListed:x.out.includes(marker)||x.err.includes(marker),exit:x.code,timeout:x.timed,modelTurns:0,fixtureStatus:(x.out+'\n'+x.err).split(/\r?\n/).find(line=>line.includes(marker))?.replaceAll(token,'[redacted]').slice(0,250)||''};
}
async function buddyProbe(binary){
 const c=isolated('workbuddy');const file=path.join(c.env.CODEBUDDY_CONFIG_DIR,'.mcp.json');
 fs.writeFileSync(file,JSON.stringify(config));
 const x=await run(node,[binary,'mcp','list'],c);
 return {provider:'WorkBuddy',configListed:x.out.includes(marker)||x.err.includes(marker),exit:x.code,timeout:x.timed,modelTurns:0,fixtureStatus:(x.out+'\n'+x.err).split(/\r?\n/).find(line=>line.includes(marker))?.replaceAll(token,'[redacted]').slice(0,250)||''};
}
try{
 const binaries={codex:process.env.FIXTURE_CODEX_EXE,agy:process.env.FIXTURE_AGY_EXE,workbuddy:process.env.FIXTURE_CODEBUDDY_ENTRY};
 const selected=Object.entries(binaries).filter(([,binary])=>Boolean(binary));
 if(!selected.length)throw Error('Select at least one explicit fixture CLI path');
 let failed=false;
 for(const [vendor,binary] of selected){
  if(!path.isAbsolute(binary)||!fs.existsSync(binary))throw Error('Invalid explicit fixture CLI path');
  const result=vendor==='codex'?await codexProbe(binary):vendor==='agy'?await agyProbe(binary):await buddyProbe(binary);
  console.log(JSON.stringify(result));
  const pass=vendor==='codex'?result.called:vendor==='agy'?result.configListed&&result.exit===0&&/\benabled\b/.test(result.fixtureStatus):result.configListed&&result.exit===0&&/\bConnected\b/.test(result.fixtureStatus);
  failed||=!pass;
 }
 console.log(JSON.stringify({hostToolCalls:calls,realModelTurns:0}));
 if(failed)process.exitCode=1;
}finally{await l.close();if(fixtureBridge)await new Promise(resolve=>fixtureBridge.close(resolve));db.close();try{fs.rmSync(root,{recursive:true,force:true});}catch{console.error('Synthetic fixture cleanup pending');}}
