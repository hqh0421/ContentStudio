/** Actual host private pipe and MCP SDK, with a separate test-only affirmative
 * fixture. No genuine human approval, account, model or installed changes. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createOpsReadBroker,listenOpsReadBroker} from '../lib/ops-tool-broker.js';
import {createExternalMcpPairing} from '../lib/external-mcp-pairing.js';
import {attachPrivateHost,parseExternalPreviewArgs} from '../lib/external-mcp-private-handoff.js';
import {createPrivateMcpAdapter} from '../lib/external-mcp-private-adapter.js';
import {serveStdio} from '@modelcontextprotocol/server/stdio';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
const self=fileURLToPath(import.meta.url),app=path.resolve(path.dirname(self),'..'),install=path.dirname(app);
const mode=process.argv[2];
if(mode==='--qa-fixture-host'){
 const root=process.argv[3];assert(path.basename(root).startsWith('cs-external-mcp-preview-'));assert.equal(fs.readdirSync(root).length,0);
 process.env.DATA_DIR=root;process.env.DB_PATH=path.join(root,'qa.db');
 const {db,setSetting}=await import('../lib/db.js');
 const {getMultiOverview}=await import('../lib/multi-platform.js');
 db.prepare("INSERT INTO articles(title,title_norm,status,reads) VALUES ('PRIVATE_FIXTURE_TITLE','fixture','published',137)").run();
 db.prepare("INSERT INTO metrics_overview(date,cumulative_follows) VALUES ('2026-12-31',43)").run();setSetting('sync.full_last_at','2026-12-31 09:00:00');
 const broker=createOpsReadBroker({readOverview:getMultiOverview});
 const pairing=createExternalMcpPairing({broker,platforms:['wechat'],ttlMs:3000,maxCalls:1,confirm:async()=>true}); // QA only, never a runtime launcher option
 const listener=await listenOpsReadBroker(broker,{pairing});let stopped=false;
 const stop=async()=>{if(stopped)return;stopped=true;await listener.close();db.close();process.exit(0);};
 process.stdin.on('end',stop);process.stdin.on('error',stop);process.stdin.resume();
 process.stdout.write(JSON.stringify({version:1,port:listener.port,ticket:pairing.ticket})+'\n');setTimeout(stop,10000).unref();
}else if(mode==='--qa-fixture-adapter'){
 const root=process.argv[3];
 const a=createPrivateMcpAdapter(()=>attachPrivateHost(process.execPath,[self,'--qa-fixture-host',root]));
 process.stdin.once('end',a.stop);process.once('exit',a.stop);serveStdio(()=>a.server);
}else{
 const dirs=[],clients=[],hosts=[];
 const mk=()=>{const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'cs-external-mcp-preview-'));dirs.push(dir);return dir;};
 const options=root=>['--data-root',root,'--platforms','wechat','--ttl-ms','120000','--max-calls','2'];
 const helper=path.join(install,'ContentStudio.exe'),node=path.join(install,'runtime','node.exe');
 const until=async(fn,limit=10000)=>{const end=Date.now()+limit;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,60));}throw Error('Timed out');};
 const closed=async child=>{await until(()=>child.exitCode!==null||child.signalCode!==null);return child.exitCode;};
 async function sdk(command,args){
  const c=new Client({name:'fixture',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  const t=new StdioClientTransport({command,args,cwd:app,env:{CS_EXTERNAL_MCP_TICKET:'ambient_canary',CONTENTSTUDIO_MCP_GRANT:'ambient_canary'}});
  await c.connect(t);clients.push(c);return c;
 }
 try{
  const root=mk();assert.deepEqual(parseExternalPreviewArgs(options(root)).platforms,['wechat']);
  for(const a of [options(root).map((x,i)=>i===3?'wechat,wechat':x),options(root).map((x,i)=>i===5?'300001':x),options(root).map((x,i)=>i===1?'relative':x)])assert.throws(()=>parseExternalPreviewArgs(a));
  assert(fs.existsSync(helper)&&fs.existsSync(node));
  const native=attachPrivateHost(helper,['--external-mcp-host-preview',...options(root)],{cwd:install,env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',DATA_DIR:'invalid-ambient',DB_PATH:'invalid-ambient'}});
  hosts.push(native);const handoff=await native.ready;assert(native.isLive());assert.equal(fs.readdirSync(root).join(','),'session');
  assert(fs.existsSync(path.join(root,'session','fixture.db')));
  const denied=await fetch('http://127.0.0.1:'+handoff.port+'/ops/read-summary',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+handoff.ticket},body:'{}'});
  assert.equal(denied.status,403); // ticket is not a read grant; no native dialog
  native.stop();assert.equal(await closed(native.child),0);assert.equal(fs.readdirSync(root).length,0);
  // Real candidate adapter: discovery never starts the native host or creates a DB.
  const discoverRoot=mk();const actual=await sdk(node,[path.join(app,'scripts/contentstudio-external-preview.mjs'),...options(discoverRoot)]);
  assert.deepEqual((await actual.listTools()).tools.map(t=>t.name),['ops_read_summary']);assert.equal(fs.readdirSync(discoverRoot).length,0);await actual.close();
  // Independent test-only affirmative host, through the exact shared pipe adapter.
  const qa=mk();const c=await sdk(process.execPath,[self,'--qa-fixture-adapter',qa]);
  assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['ops_read_summary']);assert.equal(fs.readdirSync(qa).length,0);
  const r=await c.callTool({name:'ops_read_summary',arguments:{}});assert(!r.isError);
  const data=JSON.parse(r.content[0].text);assert.equal(data.platforms[0].metric_count,137);assert.equal(data.platforms[0].followers,43);
  assert(!JSON.stringify(r).includes('PRIVATE_FIXTURE'));assert(!JSON.stringify(r).includes('ambient_canary'));
  assert((await c.callTool({name:'ops_read_summary',arguments:{}})).isError);await c.close();
  await until(()=>{try{return fs.existsSync(path.join(qa,'qa.db'))&&!fs.existsSync(path.join(qa,'qa.db-wal'));}catch{return false;}});
  // Malformed/private channel failure cannot be treated as ready.
  const bogus=attachPrivateHost(process.execPath,['-e','process.stdout.write("{bad json}\\n");']);hosts.push(bogus);await assert.rejects(bogus.ready);
  const occupied=mk();fs.writeFileSync(path.join(occupied,'canary.txt'),'preserve');const blocked=attachPrivateHost(helper,['--external-mcp-host-preview',...options(occupied)]);hosts.push(blocked);await assert.rejects(blocked.ready);assert.equal(fs.readFileSync(path.join(occupied,'canary.txt'),'utf8'),'preserve');
  console.log('PASS actual native packaged private pipe start/close & empty root, real adapter discovery no host; official SDK + test-only affirmative host synthetic SQLite, one read budget, malformed/occupied root fail closed.');
 }finally{
  for(const c of clients)try{await c.close();}catch{}
  for(const h of hosts){h.stop();await closed(h.child).catch(()=>{});}
  for(const dir of dirs){
   const actual=fs.realpathSync.native(dir),base=fs.realpathSync.native(os.tmpdir());if(path.dirname(actual)!==base||!path.basename(actual).startsWith('cs-external-mcp-preview-'))throw Error('Unexpected cleanup root');
   const names=fs.readdirSync(actual);if(names.includes('session'))throw Error('Native host cleanup pending, preserve exact root');
   if(names.some(n=>!['qa.db','qa.db-wal','qa.db-shm','media','canary.txt'].includes(n)))throw Error('Unknown fixture contents');
   for(const n of names){const p=path.join(actual,n);const f=fs.lstatSync(p);if(f.isSymbolicLink())throw Error('Unexpected fixture link');if(n==='media')fs.rmdirSync(p);else if(f.isFile()&&f.nlink===1)fs.unlinkSync(p);else throw Error('Unexpected fixture object');}
   fs.rmdirSync(actual);
  }
 }
}
