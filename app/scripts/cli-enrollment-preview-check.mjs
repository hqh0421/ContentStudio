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
const helper=path.join(path.dirname(app),'ContentStudio.exe');assert(fs.existsSync(helper));
const bin=dir('fake-cli');const file=path.join(bin,'agy.exe');fs.writeFileSync(file,'synthetic nonexecuted');env.PATH=bin+path.delimiter+env.PATH;env.CS_CLI_ENROLLMENT_PREVIEW='1';env.CS_CLI_ENROLLMENT_HELPER=helper;
let child,chrome;let output='';
try{
 child=spawn(process.execPath,['--import',pathToFileURL(guard).href,'server.js'],{cwd:app,env,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});child.stdout.on('data',b=>output=(output+b).slice(-100000));child.stderr.on('data',b=>output=(output+b).slice(-100000));await until(async()=> (await req('GET','/api/health')).status===200);
 const endpoint='/api/runner/enrollment';const state=await req('GET',endpoint);assert.equal(state.status,200);assert(state.json.enabled);assert.deepEqual(state.json.candidates,[{provider:'agy',file,source:'path'}]);assert.deepEqual(state.json.confirmed,{});
 const payload={provider:'agy',file};assert.equal((await req('POST',endpoint+'/preview',{body:payload})).status,403);assert.equal((await req('GET',endpoint,{origin:'https://evil.invalid'})).status,403);
 assert.equal((await req('POST',endpoint+'/preview',{origin:base,body:{...payload,extra:true}})).status,400);
 const preview=await req('POST',endpoint+'/preview',{origin:base,body:payload});assert.equal(preview.status,200);assert.equal(preview.json.record.path,file);assert.match(preview.json.challenge,/^[a-f0-9]{64}$/);
 assert.equal((await req('POST',endpoint+'/confirm',{origin:base,body:{challenge:'0'.repeat(64)}})).json.accepted,false);assert.equal((await req('POST',endpoint+'/revoke',{origin:base,body:{provider:'agy'}})).status,200);assert.equal((await req('POST',endpoint+'/confirm',{origin:base,body:{challenge:preview.json.challenge}})).json.accepted,false);
 for(const route of ['/api/brain/cli-chat','/api/runner/dispatch','/api/runner/install','/api/runner/login','/api/runner/test','/api/metrics/mp-refresh','/api/multi/sync','/api/settings','/api/browser/open'])assert.equal((await req('POST',route,{origin:base,body:{provider:'agy',prompt:'SYNTHETIC_BLOCK'}})).status,409,route);
 assert.equal((await req('GET','/api/runner/jobs')).status,409);assert.equal((await req('GET','/cli-enrollment-preview.html')).status,200);
 const chromePath=process.env.CS_PREVIEW_CHROME;assert(chromePath&&fs.existsSync(chromePath));const profile=dir('chrome');
 const debugServer=net.createServer();await new Promise((r,j)=>debugServer.once('error',j).listen(0,'127.0.0.1',r));const debugPort=debugServer.address().port;await new Promise(r=>debugServer.close(r));
 chrome=spawn(chromePath,['--headless=new','--disable-background-networking','--disable-component-update','--disable-extensions','--disable-sync','--no-first-run','--no-default-browser-check','--disable-gpu','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',`--user-data-dir=${profile}`,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+debugPort,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore']});
 let target;await until(async()=>{if(chrome.exitCode!==null)throw Error('Chrome exited');target=(await fetch('http://127.0.0.1:'+debugPort+'/json/list').then(r=>r.json())).find(t=>t.type==='page');return target;});
 const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{let t=setTimeout(()=>j(Error('CDP timeout')),3000);ws.onopen=()=>{clearTimeout(t);r()};ws.onerror=()=>{clearTimeout(t);j(Error('CDP socket error'))}});let id=0;const pending=new Map();ws.onmessage=e=>{let m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method))},5000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))});
 try{await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});const nav=await send('Page.navigate',{url:base+'/cli-enrollment-preview.html'});assert(!nav.errorText,JSON.stringify(nav));let dom='';try{await until(async()=>{const got=await send('Runtime.evaluate',{expression:'document.body?.innerText || ""',returnByValue:true});dom=got.result.value;return dom.includes('登记此文件')});}catch(e){console.error('fixture DOM text',dom.slice(0,1200));throw e;}assert(dom.includes(file));assert(dom.includes('未自动执行任何 CLI'));assert(!fs.existsSync(trip));const dims=await send('Runtime.evaluate',{expression:'({w:document.documentElement.clientWidth,s:document.documentElement.scrollWidth})',returnByValue:true});assert(dims.result.value.s<=dims.result.value.w+2);await Promise.race([send('Browser.close').catch(()=>{}),new Promise(r=>setTimeout(r,300))]);}finally{ws.close();if(chrome.exitCode===null&&chrome.signalCode===null)chrome.kill();await Promise.race([new Promise(r=>chrome.once('close',r)),new Promise(r=>setTimeout(r,1500))]);}

 const db=new DatabaseSync(dbPath,{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) n FROM runner_jobs').get().n,0);assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE content='SYNTHETIC_BLOCK'").get().n,0)}finally{db.close();}
 console.log('PASS actual local HTTP preview, cross-origin rejection, stale challenge, other APIs denied, Chrome DOM, zero child/network/runner jobs');
}catch(e){console.error(output.slice(-800));throw e;}
finally{if(chrome&&chrome.exitCode===null&&chrome.signalCode===null)chrome.kill();if(child&&child.exitCode===null){const p=new Promise(r=>child.once('exit',r));child.kill();await Promise.race([p,new Promise(r=>setTimeout(r,2000))])};if(child&&child.exitCode===null&&child.signalCode===null)throw Error('fixture child did not exit');const real=fs.realpathSync.native(box);if(path.dirname(real)!==tempRoot||!path.basename(real).startsWith('cs-native-boundary-'))throw Error('unsafe fixture path');fs.rmSync(real,{recursive:true,force:true});assert(!fs.existsSync(real));console.log('PASS isolated database and browser profile cleared');}
