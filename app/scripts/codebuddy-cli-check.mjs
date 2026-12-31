/** Synthetic official CodeBuddy wire contract; never launches the actual model or reads user credentials. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {codebuddyCommand,codebuddyEvent,codebuddyEnv,codebuddyWindowsLoginCommand} from '../lib/codebuddy-cli.js';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const box=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-codebuddy-ui-'));
const data=path.join(box,'data'),vault=path.join(box,'vault'),pkg=path.join(box,'cli','codebuddy','node_modules','@tencent-ai','codebuddy-code');
fs.mkdirSync(path.join(pkg,'bin'),{recursive:true});fs.mkdirSync(vault,{recursive:true});
fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@tencent-ai/codebuddy-code',version:'2.192.0',bin:{codebuddy:'./bin/codebuddy'}}));
const entry=path.join(pkg,'bin','codebuddy');
fs.writeFileSync(entry,`
const args=process.argv.slice(2);
if(args.includes('--version')){console.log('2.192.0');process.exit(0);}
const assert=require('node:assert/strict');
assert(args.includes('--no-session-persistence'));assert(args.includes('--print'));assert(!args.includes('-y'));assert(!args.includes('--dangerously-skip-permissions'));assert(!args.includes('--resume'));
assert(!process.env.CODEBUDDY_IS_SANDBOX);
assert.equal(args[args.indexOf('--model')+1],'qa-cb');assert.equal(args[args.indexOf('--effort')+1],'high');
let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>text+=c);process.stdin.on('end',async()=>{
 if(args.includes('plan')){console.log('连通');return;}
 assert(args.includes('dontAsk'));
 if(text.includes('fail-terminal')){console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'partial'}]}}));return;}
 const response=text.includes('SECOND')&&text.includes('FIRST')?'上下文正常':'第一轮正常';
 console.log(JSON.stringify({type:'system',subtype:'init',session_id:'11111111-1111-4111-8111-111111111111'}));
 const b=Buffer.from(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:response}]}})+'\\n');
 const cut=b.indexOf(Buffer.from(response))+1; process.stdout.write(b.subarray(0,cut));await new Promise(r=>setTimeout(r,40));process.stdout.write(b.subarray(cut));
 console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:response,session_id:'11111111-1111-4111-8111-111111111111'}));
});`);
assert(!codebuddyCommand(entry,'text').args.includes('--resume'));
if(process.platform==='win32'){
 const cmd=codebuddyWindowsLoginCommand(entry);
 assert.equal(cmd.cmd,'powershell.exe');assert.equal(cmd.args[1],'-NonInteractive');
 const wrapper=Buffer.from(cmd.args[3],'base64').toString('utf16le');
 assert(wrapper.includes('Start-Process')&&wrapper.includes('-WindowStyle Normal')&&wrapper.includes('-NoExit'));
 const inner=wrapper.match(/'([A-Za-z0-9+/=]{20,})'/)[1];
 const command=Buffer.from(inner,'base64').toString('utf16le');
 assert(command.includes(entry));assert(!command.includes('--print'));
}

assert.equal(codebuddyEvent({type:'result',subtype:'error',is_error:true}).error,true);
assert.equal(codebuddyEnv().CODEBUDDY_DISABLE_BACKGROUND_TASKS,'1');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const port=await freePort(),base='http://127.0.0.1:'+port;
const env={...process.env,DATA_DIR:data,DB_PATH:path.join(data,'qa.db'),PORT:String(port),VIDEO_STUDIO_ROOT:vault,MP_BRIDGE_URL:'http://127.0.0.1:1',MEDIA_BRIDGE_URL:'http://127.0.0.1:1',AUTH_USER:'',AUTH_PASS:'',CODEBUDDY_IS_SANDBOX:'1'};
for(const k of Object.keys(env))if(/^(GLM_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|LLM_API_KEY|WECHAT_APPID|WECHAT_APPSECRET|CODEBUDDY_API_KEY)$/.test(k))delete env[k];
Object.assign(process.env,{DATA_DIR:data,DB_PATH:env.DB_PATH,VIDEO_STUDIO_ROOT:vault});
const {db,setSetting}=await import('../lib/db.js');
const now=new Date(),today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
for(const key of ['sync.auto_last_date','discover.auto_last_date','media.sweep_last_date'])setSetting(key,today);
for(const key of ['sync.auto_time','discover.auto_time'])setSetting(key,'23:59');
const until=async(fn,label,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){try{const result=await fn();if(result)return result;}catch{}await sleep(120);}throw Error('timeout: '+label);};
let browserProc,ws,closeBrowser;
const server=spawn(process.execPath,['server.js'],{cwd:app,env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
const get=p=>fetch(base+p).then(r=>r.json());
const post=(p,b,origin=base)=>fetch(base+p,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(b)});
try{
 await until(async()=> (await get('/api/health')).ok,'server');
 const config=await get('/api/runner/config?refresh=1');assert.equal(config.clis.codebuddy.available,true);assert.equal(config.clis.codebuddy.version,'2.192.0');
 const denied=await post('/api/brain/cli-chat',{provider:'codebuddy',text:'BLOCK'},'https://example.invalid');assert.equal(denied.status,403);
 const profiles={agy:{catalog:[{id:'qa-agy',efforts:['low']}],model:'qa-agy',effort:'low'},codebuddy:{catalog:[{id:'qa-cb',efforts:['low','high']}],model:'qa-cb',effort:'high'}};
 assert.equal((await post('/api/settings',{'runner.cli_model_profiles':JSON.stringify(profiles),'runner.cli_provider':'agy'})).status,200);
 assert.equal((await post('/api/runner/model-selection',{provider:'codebuddy',model:'qa-agy',effort:'low'})).status,400);
 assert.equal((await post('/api/runner/model-selection',{provider:'codebuddy',model:'qa-cb',effort:'high'},'https://example.invalid')).status,403);
 assert.equal((await get('/api/runner/config')).cli_model_profiles.codebuddy.model,'qa-cb');
 const first=await post('/api/brain/cli-chat',{provider:'codebuddy',text:'FIRST'});assert.equal(first.status,201);const a=await first.json();
 const waitJob=id=>until(async()=>{const j=await get('/api/runner/jobs/'+id);return ['done','failed'].includes(j.status)?j:null;},'CLI terminal');
 const j1=await waitJob(a.job.id);assert.equal(j1.status,'done');assert.equal(j1.clean_reply,'第一轮正常');
 const second=await post('/api/brain/cli-chat',{provider:'codebuddy',conversation_id:a.conversationId,text:'SECOND'});assert.equal(second.status,201);const b=await second.json();
 assert.equal(b.resumedSession,false);const j2=await waitJob(b.job.id);assert.equal(j2.status,'done');assert.equal(j2.clean_reply,'上下文正常');
 assert.equal(db.prepare("SELECT count(*) n FROM settings WHERE key LIKE 'conv.cli_session.%.codebuddy'").get().n,0);
 const fail=await (await post('/api/brain/cli-chat',{provider:'codebuddy',conversation_id:a.conversationId,text:'fail-terminal'})).json();
 assert.equal((await waitJob(fail.job.id)).status,'failed');
 const probe=await (await post('/api/runner/test',{provider:'codebuddy',mode:'local_cli'})).json();assert.equal(probe.ok,true);
 assert.equal(db.prepare("SELECT value FROM settings WHERE key='runner.codebuddy_verified'").get().value,'1');

 const cdpPort=await freePort(),cdp='http://127.0.0.1:'+cdpPort;
 const browserPath=process.env.CHAT_TEST_BROWSER||(process.platform==='win32'?'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe':'chromium');
 browserProc=spawn(browserPath,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port='+cdpPort,'--remote-debugging-address=127.0.0.1','--user-data-dir='+path.join(box,'browser'),'--window-size=1280,760','about:blank'],{windowsHide:true,stdio:'ignore'});
 const target=await until(async()=> (await fetch(cdp+'/json/list').then(r=>r.json())).find(t=>t.type==='page'),'browser');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
 const send=(method,params={})=>new Promise(r=>{let id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 closeBrowser=()=>Promise.race([send('Browser.close'),sleep(1000)]);
 const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.error||r.result?.exceptionDetails)throw Error('browser JS error');return r.result.result.value;};
 await send('Page.enable');await send('Runtime.enable');await send('Page.navigate',{url:base+'/#/chat'});
 await until(()=>ev("!!document.querySelector('#chat-engine option[value=codebuddy]')"),'chat selector');
 assert.equal(await ev("document.querySelector('#chat-engine option[value=codebuddy]').textContent.includes('WorkBuddy')"),true);
 await ev("const s=document.querySelector('#chat-engine');s.value='codebuddy';s.dispatchEvent(new Event('change'));true");
 await until(()=>ev("document.querySelector('#chat-model')?.value==='qa-cb'"),'model dropdown');
 assert.equal(await ev("document.querySelector('#chat-effort').value"),'high');
 await ev("const el=document.querySelector('#chat-effort');el.value='low';el.dispatchEvent(new Event('change'));true");
 await until(async()=> (await get('/api/runner/config')).cli_model_profiles.codebuddy.effort==='low','effort persisted');
 assert.equal((await get('/api/runner/config')).cli_model_profiles.agy.effort,'low');
 await ev("document.querySelector('#settings').click()");
 await until(()=>ev("!!document.querySelector('#r-cli option[value=codebuddy]')"),'settings option');
 console.log('PASS actual browser chat model/effort selection, persistence and isolated provider settings');
 console.log('PASS installed CLI detection, same-origin, stdin, stream-json UTF8, terminal guard, scoped continuation, no native persisted binding, explicit test');
}finally{if(closeBrowser)try{await closeBrowser();}catch{}ws?.close();if(browserProc?.exitCode===null){await Promise.race([new Promise(r=>browserProc.once('exit',r)),sleep(2000)]);if(browserProc.exitCode===null)browserProc.kill();}server.kill();db.close();console.log('Synthetic isolated fixture:',box);}
