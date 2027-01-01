/** Actual server routes, isolated DB, and a child/network tripwire: zero real CLI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isLocalNativeRequest,nativeBindHost,resolveLocalRunnerWorkspace} from '../lib/native-http-boundary.js';

const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const tempRoot=fs.realpathSync.native(os.tmpdir());
const box=fs.mkdtempSync(path.join(tempRoot,'cs-native-boundary-'));
const dir=n=>{const p=path.join(box,n);fs.mkdirSync(p,{recursive:true});return p;};
const data=dir('data'),vault=dir('vault'),home=dir('home'),roaming=dir('roaming'),local=dir('local'),tmp=dir('tmp');
const dbPath=path.join(data,'fixture.db'),trip=path.join(box,'tripwire.txt'),guard=path.join(box,'guard.mjs');
const keep=['SystemRoot','WINDIR','ComSpec','SystemDrive','PATHEXT'];
const env=Object.fromEntries(keep.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
Object.assign(env,{PATH:path.dirname(process.execPath),HOME:home,USERPROFILE:home,APPDATA:roaming,LOCALAPPDATA:local,TEMP:tmp,TMP:tmp,
  DATA_DIR:data,DB_PATH:dbPath,VIDEO_STUDIO_ROOT:vault,CS_IN_DOCKER:'1',CS_DESKTOP_LOCAL_ONLY:'1',NODE_NO_WARNINGS:'1'});
fs.writeFileSync(guard,`import cp from 'node:child_process';import net from 'node:net';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';\nconst reject=()=>{fs.appendFileSync(${JSON.stringify(trip)},'forbidden side effect\\n');throw Error('fixture forbids child or outbound network');};\nfor(const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[k]=reject;net.Socket.prototype.connect=reject;globalThis.fetch=reject;syncBuiltinESMExports();`);
const listen=net.createServer();await new Promise((resolve,reject)=>{listen.on('error',reject);listen.listen(0,'127.0.0.1',resolve);});
const port=listen.address().port;await new Promise(r=>listen.close(r));env.PORT=String(port);
const base=`http://127.0.0.1:${port}`;
const req=(method,url,{host=`127.0.0.1:${port}`,origin,site,body}={})=>new Promise((resolve,reject)=>{
 const headers={Host:host};if(origin!==undefined)headers.Origin=origin;if(site!==undefined)headers['Sec-Fetch-Site']=site;
 const raw=body===undefined?null:JSON.stringify(body);if(raw!==null){headers['Content-Type']='application/json';headers['Content-Length']=Buffer.byteLength(raw);}
 const q=http.request({hostname:'127.0.0.1',port,path:url,method,headers},r=>{let text='';r.on('data',b=>text+=b);r.on('end',()=>{let json;try{json=JSON.parse(text);}catch{}resolve({status:r.statusCode,json,headers:r.headers});});});q.on('error',reject);q.end(raw);
});
const until=async fn=>{const end=Date.now()+10000;while(Date.now()<end){try{const x=await fn();if(x)return x;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('fixture server not ready');};
const native=(remote,method,headers)=>isLocalNativeRequest({socket:{remoteAddress:remote},method,headers,is:c=>c==='application/json'});
assert.equal(nativeBindHost({}),'127.0.0.1');assert.equal(nativeBindHost({CS_IN_DOCKER:'1'}),'0.0.0.0');assert.equal(nativeBindHost(env),'127.0.0.1');
assert.equal(native('192.0.2.1','POST',{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787'}),false);
assert.equal(native('::ffff:127.0.0.1','POST',{host:'127.0.0.1:8787',origin:'http://127.0.0.1:8787','sec-fetch-site':'same-origin'}),true);
assert.equal(native('127.0.0.1','GET',{host:'localhost@external.invalid'}),false);
assert.equal(resolveLocalRunnerWorkspace(vault),fs.realpathSync.native(vault));
for(const other of [home,'relative',path.join(vault,'..','home'),null])assert.throws(()=>resolveLocalRunnerWorkspace(vault,other));
assert.throws(()=>resolveLocalRunnerWorkspace(path.join(box,'missing')));
let child;let output='';
try {
 Object.assign(process.env,{DATA_DIR:data,DB_PATH:dbPath,VIDEO_STUDIO_ROOT:vault});
 const {buildCliCommand}=await import('../lib/runner.js');
 const {db:fixtureDb}=await import('../lib/db.js');
 try {
   const agy=buildCliCommand('agy','synthetic-agy',{prompt:'QA only',workspace:vault,model:'',effort:''});
   assert(agy.streamJson&&agy.args.includes('stream-json')&&!agy.args.includes('--dangerously-skip-permissions')&&!agy.args.includes('--mode'));
 }finally{fixtureDb.close();}

 child=spawn(process.execPath,['--import',pathToFileURL(guard).href,'server.js'],{cwd:app,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
 child.stdout.on('data',b=>output=(output+b).slice(-100000));child.stderr.on('data',b=>output=(output+b).slice(-100000));
 await until(async()=> (await req('GET','/api/health')).status===200);
 assert(output.split('\n').some(line=>{try{const j=JSON.parse(line);return j.msg==='server started'&&j.ctx?.host==='127.0.0.1';}catch{return false;}}),'actual desktop bind');
 for(const route of ['/api/runner/config','/api/runner/jobs','/api/runner/jobs/synthetic-job']){
   assert.equal((await req('GET',route,{host:'evil.invalid'})).status,403);
   assert.equal((await req('GET',route,{origin:'https://evil.invalid'})).status,403);
   assert.equal((await req('GET',route,{site:'same-site'})).status,403);
 }
 for(const provider of ['agy','codex','codebuddy','qianzhi_harness']){
   for(const route of ['/api/brain/cli-chat','/api/runner/dispatch','/api/runner/install','/api/runner/login','/api/runner/test','/api/runner/model-selection','/api/runner/jobs/synthetic-job/cancel']){
     const body={provider,mode:provider==='qianzhi_harness'?'qianzhi_harness':'local_cli',prompt:'SYNTHETIC_BLOCK',text:'SYNTHETIC_BLOCK'};
     assert.equal((await req('POST',route,{origin:'https://evil.invalid',body})).status,403,route+' '+provider);
     assert.equal((await req('POST',route,{body})).status,403,route+' missing origin');
     assert.equal((await req('POST',route,{host:'evil.invalid',origin:'http://evil.invalid',body})).status,403,route+' forged host');
   }
 }
 for(const key of ['runner.cli_provider','runner.studio_root','runner.harness_url','runner.harness_token','runner.cli_model_profiles']){
   assert.equal((await req('POST','/api/settings',{origin:'https://evil.invalid',body:{[key]:'blocked'}})).status,403);
 }
 const remote=await req('GET','/api/connections',{host:'evil.invalid'});assert.equal(remote.status,403);
 for(const route of ['/api/metrics/mp-login','/api/metrics/mp-refresh','/api/multi/sync','/api/multi/login','/api/multi/login-check']){
   assert.equal((await req('POST',route,{origin:'https://evil.invalid',body:{}})).status,403,route);
   assert.equal((await req('POST',route,{body:{}})).status,403,route);
 }
 assert.equal((await req('GET','/api/metrics/mp-status',{origin:'https://evil.invalid'})).status,403);
 const localJobs=await req('GET','/api/runner/jobs',{site:'same-origin'});assert.equal(localJobs.status,200);assert.deepEqual(localJobs.json.items,[]);
 const empty=await req('POST','/api/brain/cli-chat',{origin:base,site:'same-origin',body:{text:''}});assert.equal(empty.status,400);
 for(const route of ['/api/brain/cli-chat','/api/runner/dispatch']){
   const invalid=await req('POST',route,{origin:base,site:'same-origin',body:{provider:'agy',text:'SYNTHETIC_BLOCK',prompt:'SYNTHETIC_BLOCK',workspace:home}});assert.equal(invalid.status,400);
 }
 const cancel=await req('POST','/api/runner/jobs/missing/cancel',{origin:base,site:'same-origin',body:{}});assert.equal(cancel.status,404);
 assert(!fs.existsSync(trip),'a denied request triggered an actual process or network access');
 const db=new DatabaseSync(dbPath,{readOnly:true});try{
   assert.equal(db.prepare('SELECT count(*) n FROM runner_jobs').get().n,0);
   assert.equal(db.prepare("SELECT count(*) n FROM settings WHERE value='blocked'").get().n,0);
   assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE content='SYNTHETIC_BLOCK'").get().n,0);
 }finally{db.close();}
 console.log('PASS actual desktop listener, all CLI/runner routes, settings, sanitized remote config, zero dispatch/child/network');
}finally{
 if(child&&child.exitCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await Promise.race([exited,new Promise(r=>setTimeout(r,2000))]);}
 if(child&&child.exitCode===null&&child.signalCode===null)throw Error('fixture child did not stop; preserve exact data for cleanup');
 const real=fs.realpathSync.native(box);if(path.dirname(real)!==tempRoot||!path.basename(real).startsWith('cs-native-boundary-'))throw Error('unsafe fixture cleanup');
 fs.rmSync(real,{recursive:true,force:true});assert(!fs.existsSync(real));console.log('PASS fixture database and private temp directory removed');
}
