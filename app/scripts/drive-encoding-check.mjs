/** Real browser regression: native Drive CLI resolution, readable GBK/UTF-8 errors and unauthorized sync without remote writes. */
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {externalHttpUrl,preferredBrowserCandidates,openPreferredBrowser} from '../lib/preferred-browser.js';
import {decodeCommandOutput,driveFailureReason,checkDriveCli,resolveDriveCli,runCmdCapture,googleDriveAuthorizationUrl,driveOAuthOutputHandler} from '../lib/drive-cli.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const box=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-drive-ui-'));
const vault=path.join(box,'vault'), data=path.join(box,'data'), slug='qa-colab-handoff';
const project=path.join(vault,'projects',slug);
fs.mkdirSync(project,{recursive:true});
const initial='# QA synthetic video\n\n1. Alpha fixture\n2. Beta fixture\n';
fs.writeFileSync(path.join(project,'project.json'),JSON.stringify({title:'QA synthetic',episodeId:slug}), 'utf8');
fs.writeFileSync(path.join(project,'script.md'),initial,'utf8');
// A disposable native executable (Node) receives the actual CLI argv. Its auth
// script always returns authenticated:false; the mutate script is a tripwire.
const fakeExe=path.join(box,process.platform==='win32'?'gdrive.exe':'gdrive');
fs.copyFileSync(process.execPath,fakeExe);if(process.platform!=='win32')fs.chmodSync(fakeExe,0o755);
fs.writeFileSync(path.join(vault,'auth'),`const fs=require('node:fs');
const args=process.argv.slice(2);
if(args[0]==='status'){console.log(JSON.stringify({authenticated:fs.existsSync('qa-authenticated'),token_file:'DO_NOT_EXPOSE_FIXTURE'}));}
else if(args[0]==='login'){
  if(JSON.stringify(args)!==JSON.stringify(['login','--port','0','--timeout','5m']))process.exit(91);
  fs.appendFileSync('qa-login-count','1');
  setTimeout(()=>{fs.writeFileSync('qa-authenticated','yes');},600);
}else process.exit(92);`);
fs.writeFileSync(path.join(vault,'mutate'),"require('fs').writeFileSync('unexpected-mutation','bad'); process.exit(1);");
fs.writeFileSync(path.join(vault,'readonly'),"require('fs').writeFileSync('unexpected-read','bad'); process.exit(1);");
const guardRoot=process.env.TTS_GUARD_FIXTURE_ROOT;
if(!guardRoot)throw Error('Set TTS_GUARD_FIXTURE_ROOT to local creator-video-studio guard and .venv');
fs.mkdirSync(path.join(vault,'gate'),{recursive:true});
fs.copyFileSync(path.join(guardRoot,'gate','tts_pronunciation_guard.py'),path.join(vault,'gate','tts_pronunciation_guard.py'));
fs.symlinkSync(path.join(guardRoot,'.venv'),path.join(vault,'.venv'),process.platform==='win32'?'junction':'dir');
fs.mkdirSync(path.join(vault,'vault','voices'),{recursive:true});
fs.writeFileSync(path.join(vault,'vault','voices','qa.wav'),Buffer.from('fixture-not-used-for-synthesis'));
fs.writeFileSync(path.join(vault,'vault','voices','voices.json'),JSON.stringify({voices:[{id:'qa',name:'QA fixture voice',file:'qa.wav',is_default:true}]}));
fs.mkdirSync(path.join(vault,'cloud-studio','local-assets'),{recursive:true});
fs.mkdirSync(path.join(vault,'cloud-studio','jobs'),{recursive:true});
fs.writeFileSync(path.join(vault,'cloud-studio','local-assets','drive_manifest.json'),JSON.stringify({dirs:{jobs:'QA_FAKE_JOBS',out_audio:'QA_FAKE_AUDIO'},files:{'jobs/current_job.json':'QA_FAKE_CURRENT','notebooks/AI_Studio_Runner.ipynb':'QA_FAKE_NB'}}));
fs.writeFileSync(path.join(vault,'cloud-studio','jobs','current_job.json'),JSON.stringify({job_id:'qa-old-job'}));
// Known GBK bytes for 中文测试; split UTF-8 writes should decode after aggregation.
assert.equal(decodeCommandOutput(Buffer.from('d6d0cec4b2e2cad4','hex'),'win32'),'中文测试');
assert.equal(decodeCommandOutput(Buffer.from('中文测试','utf8'),'win32'),'中文测试');
assert.equal(driveFailureReason({code:1,err:'401 unauthorized'}),'Google Drive CLI 登录已失效，请重新授权本机 Drive');
assert.ok(!driveFailureReason({code:1,err:'��bad control'}).includes('�'));
const resolved=resolveDriveCli({env:{CONTENTSTUDIO_GDRIVE_EXE:fakeExe,PATH:''},home:box});
assert.equal(resolved,fakeExe);
const auth=await checkDriveCli({resolve:()=>fakeExe,cwd:vault});
assert.equal(auth.code,'auth_required');assert.match(auth.message,/尚未授权/);
const streamed=await runCmdCapture(process.execPath,['-e',"process.stdout.write(Buffer.from([0xe4]));setTimeout(()=>process.stdout.write(Buffer.from([0xb8,0xad])),20)"]);
assert.equal(streamed.out,'中');
console.log('PASS GBK, UTF-8 split chunks, native executable detection and actual local auth subprocess');
const oauth='https://accounts.google.com/o/oauth2/v2/auth?client_id=qa-only&state=fixture&redirect_uri='+encodeURIComponent('http://127.0.0.1:62849/callback')+'&response_type=code';
assert.equal(googleDriveAuthorizationUrl('Open: '+oauth),oauth);
assert.equal(googleDriveAuthorizationUrl(oauth.replace('accounts.google.com','accounts.google.com.example.invalid')),'');
assert.equal(googleDriveAuthorizationUrl(oauth.replace(encodeURIComponent('http://127.0.0.1:62849/callback'),encodeURIComponent('https://example.invalid/callback'))),'');
assert.equal(googleDriveAuthorizationUrl(oauth+'&state=second'),'');
assert.equal(googleDriveAuthorizationUrl(oauth.replace('&state=fixture','')),'');
const opened=[];
const handle=driveOAuthOutputHandler(url=>opened.push(url));
handle('stdout',Buffer.from('Open in Chrome: '+oauth.slice(0,75)));
handle('stderr',Buffer.from('unrelated log\n'));
assert.equal(opened.length,0);
handle('stdout',Buffer.from(oauth.slice(75)+'\n'));
handle('stdout',Buffer.from(oauth+'\n'));
assert.deepEqual(opened,[oauth]);
console.log('PASS strict OAuth URL filter, split CLI output, explicit single browser dispatch (no network)');
const candidates=()=>[{name:'Chrome',bin:'qaChrome'},{name:'Edge',bin:'qaEdge'},{name:'Firefox',bin:'qaFirefox'}];
const attempts=[];
const launch=(bin,args,opts)=>{attempts.push(bin);assert.deepEqual(args,['https://colab.research.google.com/drive/QA_FAKE_NB']);assert.equal(opts.shell,false);
 const child=new EventEmitter();child.unref=()=>{};queueMicrotask(()=>child.emit(bin==='qaFirefox'?'spawn':'error'));return child;};
assert.equal((await openPreferredBrowser('https://colab.research.google.com/drive/QA_FAKE_NB',{candidates,launch})).browser,'Firefox');
assert.deepEqual(attempts,['qaChrome','qaEdge','qaFirefox']);
const noChrome=preferredBrowserCandidates({platform:process.platform,exists:p=>/edge|firefox/i.test(p)});
assert.equal(noChrome[0]?.name,'Edge');
assert.ok(noChrome.every(x=>x.name!=='Chrome'));
assert.equal(externalHttpUrl('file:///C:/Windows/System32/cmd.exe'),'');
assert.equal(externalHttpUrl('https://alice:secret@example.invalid/'),'');
assert.equal((await openPreferredBrowser('javascript:alert(1)',{candidates,launch})).code,'invalid_url');
console.log('PASS native browser preference, fallback and URL safety without external navigation');



const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const port=await freePort(), cdpPort=await freePort(), base='http://127.0.0.1:'+port, cdp='http://127.0.0.1:'+cdpPort;
const env={...process.env,DATA_DIR:data,DB_PATH:path.join(data,'qa.db'),PORT:String(port),VIDEO_STUDIO_ROOT:vault,CONTENTSTUDIO_GDRIVE_EXE:fakeExe,MP_BRIDGE_URL:'http://127.0.0.1:1',MEDIA_BRIDGE_URL:'http://127.0.0.1:1',AUTH_USER:'',AUTH_PASS:''};
for(const key of Object.keys(env))if(/^(GLM_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|LLM_API_KEY|WECHAT_APPID|WECHAT_APPSECRET)$/.test(key))delete env[key];
Object.assign(process.env,{DATA_DIR:data,DB_PATH:env.DB_PATH,VIDEO_STUDIO_ROOT:vault});
const {db,setSetting}=await import('../lib/db.js');
const now=new Date(),today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
for(const key of ['sync.auto_last_date','discover.auto_last_date','media.sweep_last_date'])setSetting(key,today);
for(const key of ['sync.auto_time','discover.auto_time'])setSetting(key,'23:59');
const until=async(fn,label,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return;}catch{}await sleep(150);}throw Error('timeout: '+label);};
let server,chrome,ws,closeBrowser;
try {
 server=spawn(process.execPath,['server.js'],{cwd:app,env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
 await until(async()=> (await fetch(base+'/api/health').then(r=>r.json())).ok,'server');
 const browser=process.env.CHAT_TEST_BROWSER||(process.platform==='win32'?'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe':'chromium');
 chrome=spawn(browser,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port='+cdpPort,'--remote-debugging-address=127.0.0.1','--user-data-dir='+path.join(box,'browser'),'--window-size=1280,760','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;await until(async()=>{target=(await fetch(cdp+'/json/list').then(r=>r.json())).find(t=>t.type==='page');return !!target;},'browser');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map(),requests=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method});};
 const send=(method,params={})=>new Promise(r=>{let id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 closeBrowser=()=>Promise.race([send('Browser.close'),sleep(1000)]);
 const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.error||r.result?.exceptionDetails)throw Error(JSON.stringify(r.error||r.result.exceptionDetails));return r.result.result.value;};
 const click=async selector=>assert.equal(await ev(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n)return false;n.click();return true})()`),true,selector);
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
 await send('Page.navigate',{url:base+'/#/videos'});
 await until(()=>ev(`!!document.querySelector('[data-detail="${slug}"]')`),'project card');
 await click('[data-detail="'+slug+'"]');
 await until(()=>ev("!!document.querySelector('#pd-to-colab')"),'detail');
 await click('#pd-to-colab');
 await until(()=>ev("document.querySelector('#tts-proj')?.value==='qa-colab-handoff' && document.querySelector('#tts-input')?.value.includes('Alpha fixture')"),'Colab tab prefill');
 assert.equal(await ev("document.body.textContent.includes('Drive 目录已配置')"),true);
 await click('#tts-job-btn');
 await until(()=>ev("document.querySelector('#tts-result').textContent.includes('尚未授权')"),'Chinese auth explanation');
 assert.equal(await ev("document.querySelector('#tts-result').textContent.includes('�')"),false);
 assert.equal(await ev("!!document.querySelector('#tts-result a')"),false);
 assert.equal(fs.existsSync(path.join(vault,'unexpected-mutation')),false);
 const newJob=JSON.parse(fs.readFileSync(path.join(vault,'cloud-studio','jobs','current_job.json'),'utf8'));
 assert.notEqual(newJob.job_id,'qa-old-job');
 console.log('PASS unauthenticated sync writes local job but blocks any cloud mutation / stale Colab shortcut');
 await click('#colab-pull-btn');
 await until(()=>ev("document.querySelector('.toast')?.textContent.includes('尚未授权')"),'pull auth warning');
 assert.equal(fs.existsSync(path.join(vault,'unexpected-read')),false);
 console.log('PASS pull requires real auth; no raw Windows error or wrong audio');
 await until(()=>ev("document.querySelector('#drive-auth-badge').textContent.includes('未授权')"),'initial Drive state');
 const forbidden=await fetch(base+'/api/video-assets/drive/connect',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://example.invalid'},body:'{}'});
 assert.equal(forbidden.status,403);
 assert.equal(fs.existsSync(path.join(vault,'qa-login-count')),false);
 const naked=await fetch(base+'/api/video-assets/drive/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.equal(naked.status,403);
 await click('#drive-connect-btn');
 await until(()=>ev("document.querySelector('#drive-auth-badge').textContent.includes('等待')"),'OAuth pending');
 const duplicate=await fetch(base+'/api/video-assets/drive/connect',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'}).then(r=>r.json());
 assert.equal(duplicate.code,'authorizing');
 await until(()=>ev("document.querySelector('#drive-auth-badge').textContent.includes('已授权')"),'OAuth authorized');
 assert.equal(fs.readFileSync(path.join(vault,'qa-login-count'),'utf8'),'1');
 assert.equal(await ev("document.querySelector('#drive-connect-btn').disabled"),true);
 const publicStatus=await fetch(base+'/api/video-assets/drive/status').then(r=>r.json());
 assert.equal(publicStatus.ok,true);assert.equal('bin' in publicStatus,false);
 assert.ok(!JSON.stringify(publicStatus).includes('DO_NOT_EXPOSE_FIXTURE'));
 assert.equal(fs.existsSync(path.join(vault,'unexpected-mutation')),false);
 assert.equal(fs.existsSync(path.join(vault,'unexpected-read')),false);
 assert.equal(JSON.parse(fs.readFileSync(path.join(vault,'cloud-studio','jobs','current_job.json'),'utf8')).job_id,newJob.job_id);
 console.log('PASS browser OAuth launch, duplicate guard, same-origin guard, automatic status refresh, no credentials or automatic upload');
 // Intercept only the browser-open request in this isolated headless page.
 const bad=await fetch(base+'/api/browser/open',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({url:'file:///C:/Windows'})});
 assert.equal(bad.status,400);
 const cross=await fetch(base+'/api/browser/open',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://example.invalid'},body:JSON.stringify({url:'https://colab.research.google.com/drive/QA_FAKE_NB'})});
 assert.equal(cross.status,403);
 await ev(`(()=>{window.qaBrowserRequests=[];const old=window.fetch;
 window.fetch=(url,options)=>{if(url==='/api/browser/open'){window.qaBrowserRequests.push(JSON.parse(options.body));return Promise.resolve(new Response(JSON.stringify({ok:true,browser:'Chrome'}),{status:200}));}return old(url,options);};})()`);
 await click('#colab-jump-top');await click('#colab-jump-btn');
 await until(()=>ev("window.qaBrowserRequests.length===2"),'both Colab links route through browser policy');
 assert.deepEqual(await ev('window.qaBrowserRequests'),[{url:'https://colab.research.google.com/drive/QA_FAKE_NB'},{url:'https://colab.research.google.com/drive/QA_FAKE_NB'}]);
 // Dynamically generated success link uses the same delegated handler.
 await ev(`(()=>{const a=document.createElement('a');a.id='qa-dynamic-link';a.href='https://colab.research.google.com/drive/QA_FAKE_NB';a.target='_blank';document.querySelector('#tts-result').append(a);})()`);
 await click('#qa-dynamic-link');await until(()=>ev("window.qaBrowserRequests.length===3"),'dynamic Colab shortcut');
 console.log('PASS all Colab buttons use shared preferred-browser endpoint, cross-origin and unsafe URLs rejected');

 assert.equal(fs.readFileSync(path.join(project,'script.md'),'utf8'),initial);
}finally{
 if(closeBrowser){try{await closeBrowser();}catch{}}
 ws?.close();if(chrome?.exitCode===null){await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(2000)]);if(chrome.exitCode===null)chrome.kill();}
 server?.kill();db.close();console.log('Isolated test directory:',box);
}
