/** Dedicated isolated packaged preview child. Only synthetic data ever exists here.
 * stdout is a single private handshake line; stdin EOF revokes. No normal app startup. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createOpsReadBroker,listenOpsReadBroker} from '../lib/ops-tool-broker.js';
import {createExternalMcpPairing,nativeExternalMcpConsent} from '../lib/external-mcp-pairing.js';
import {parseExternalPreviewArgs,requireDirectEmptyPreviewRoot} from '../lib/external-mcp-private-handoff.js';
import {fingerprintNativeBinary} from '../lib/cli-enrollment-candidate.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),install=path.dirname(app);
const expected=path.join(install,'ContentStudio.exe'),expectedNode=path.join(install,'runtime','node.exe');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
let spec,helper,session,sessionPin;
try{
 spec=parseExternalPreviewArgs(process.argv.slice(2));
 helper=process.env.CS_EXTERNAL_MCP_NATIVE_HELPER||'';
 if(process.platform!=='win32'||process.env.CS_EXTERNAL_MCP_HOST_PREVIEW!=='1'||!same(path.normalize(helper),expected)||!same(fs.realpathSync.native(helper),expected)||!same(fs.realpathSync.native(process.execPath),expectedNode))throw Error();
 requireDirectEmptyPreviewRoot(spec.root);
 delete process.env.CS_EXTERNAL_MCP_NATIVE_HELPER;delete process.env.CS_EXTERNAL_MCP_HOST_PREVIEW;
 session=path.join(spec.root,'session');
 fs.mkdirSync(session);sessionPin=fs.lstatSync(session,{bigint:true});
 process.env.DATA_DIR=session;process.env.DB_PATH=path.join(session,'fixture.db');
}catch{process.exit(2);}
const identity=s=>[s.dev,s.ino,s.birthtimeNs].join(':');
let db,listener,stopped=false;
const owned=new Map();
function clean(){
 try{
   const st=fs.lstatSync(session,{bigint:true});
   if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(session),session)||identity(st)!==identity(sessionPin))return false;
   const names=fs.readdirSync(session);
   if(names.some(n=>!owned.has(n)))return false;
   for(const n of names){const p=path.join(session,n),f=fs.lstatSync(p,{bigint:true});
      if(identity(f)!==owned.get(n)||f.isSymbolicLink()||!same(fs.realpathSync.native(p),p)||(n==='media'?(!f.isDirectory()||fs.readdirSync(p).length!==0):(!f.isFile()||f.nlink!==1n)))return false;
   }
   for(const n of names){const p=path.join(session,n);if(n==='media')fs.rmdirSync(p);else fs.unlinkSync(p);}
   fs.rmdirSync(session);return true;
 }catch{return false;}
}
async function shutdown(code=0){
 if(stopped)return;stopped=true;try{await listener?.close();}catch{code=2;}try{db?.close();}catch{code=2;}
 if(!clean())code=2;process.exit(code);
}
try{
 const helperPin=fingerprintNativeBinary(helper);
 const dbModule=await import('../lib/db.js');db=dbModule.db;
 const {getMultiOverview}=await import('../lib/multi-platform.js');
 db.prepare("INSERT INTO articles(title,title_norm,status,reads) VALUES ('SYNTHETIC_ONLY','fixture','published',137)").run();
 db.prepare("INSERT INTO metrics_overview(date,cumulative_follows) VALUES ('2026-12-31',43)").run();
 dbModule.setSetting('sync.full_last_at','2026-12-31 09:00:00');
 for(const n of fs.readdirSync(session)){if(!['fixture.db','fixture.db-shm','fixture.db-wal','media'].includes(n))throw Error('Unexpected fixture object');const f=fs.lstatSync(path.join(session,n),{bigint:true});if(f.isSymbolicLink()||(n==='media'?!f.isDirectory():(!f.isFile()||f.nlink!==1n)))throw Error('Invalid fixture object');owned.set(n,identity(f));}
 const broker=createOpsReadBroker({readOverview:getMultiOverview});
 const native=nativeExternalMcpConsent(helper);
 const pairing=createExternalMcpPairing({broker,platforms:spec.platforms,ttlMs:spec.ttlMs,maxCalls:spec.maxCalls,confirm:(scope,options)=>{
   const fresh=fingerprintNativeBinary(helper);
   if(fresh.sha256!==helperPin.sha256||fresh.size!==helperPin.size)return false;
   return native(scope,options);
 }});
 listener=await listenOpsReadBroker(broker,{pairing});
 process.stdin.on('end',()=>void shutdown());
 process.stdin.on('error',()=>void shutdown(2));
 process.stdin.on('data',()=>void shutdown(2)); // control channel accepts EOF only
 process.stdout.on('error',()=>void shutdown(2));
 process.once('SIGINT',()=>void shutdown());
 process.once('SIGTERM',()=>void shutdown());
 process.stdin.resume();
 const life=setTimeout(()=>void shutdown(),120000+spec.ttlMs+5000);life.unref();
 process.stdout.write(JSON.stringify({version:1,port:listener.port,ticket:pairing.ticket})+'\n');
}catch{await shutdown(2);}
