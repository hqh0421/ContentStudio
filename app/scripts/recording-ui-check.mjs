/** Isolated browser regression: sample library stays usable when the media bridge is offline. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const box=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-recording-ui-'));
const data=path.join(box,'data'),vault=path.join(box,'vault');
fs.mkdirSync(vault,{recursive:true});

for(const [slug,status] of [['qa-draft','draft'],['qa-published','published']]){
 const dir=path.join(vault,'projects',slug);fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify({episodeId:slug,title:slug,status}));
 fs.writeFileSync(path.join(dir,'script.md'),'QA synthetic script');
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const port=await freePort(), cdpPort=await freePort(), base='http://127.0.0.1:'+port, cdp='http://127.0.0.1:'+cdpPort;
const env={...process.env,DATA_DIR:data,DB_PATH:path.join(data,'qa.db'),PORT:String(port),VIDEO_STUDIO_ROOT:vault,MP_BRIDGE_URL:'http://127.0.0.1:1',MEDIA_BRIDGE_URL:'http://127.0.0.1:1',AUTH_USER:'',AUTH_PASS:''};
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
 chrome=spawn(browser,['--headless=new','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port='+cdpPort,'--remote-debugging-address=127.0.0.1','--user-data-dir='+path.join(box,'browser'),'--window-size=1280,760','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target;await until(async()=>{target=(await fetch(cdp+'/json/list').then(r=>r.json())).find(t=>t.type==='page');return !!target;},'browser');
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
 let seq=0;const pending=new Map(),requests=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}if(m.method==='Network.requestWillBeSent')requests.push({url:m.params.request.url,method:m.params.request.method});};
 const send=(method,params={})=>new Promise(r=>{let id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 closeBrowser=()=>Promise.race([send('Browser.close'),sleep(1000)]);
 const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.error||r.result?.exceptionDetails)throw Error(JSON.stringify(r.error||r.result.exceptionDetails));return r.result.result.value;};
 const click=async selector=>assert.equal(await ev(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n)return false;n.click();return true})()`),true,selector);
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');


 await send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{const media=navigator.mediaDevices;if(!media)return;const original=media.getUserMedia.bind(media);window.__qaStreams=[];media.getUserMedia=async args=>{const stream=await original(args);window.__qaStreams.push(stream);return stream;};window.confirm=()=>true;})();`});
 await send('Page.navigate',{url:base+'/#/videos'});
 await until(()=>ev("!!document.querySelector('[data-vtab=projects]')"),'video page');
 await click('[data-vtab=projects]');
 await until(()=>ev("!!document.querySelector('[data-detail=qa-draft]')"),'draft project');
 await click('[data-detail=qa-draft]');
 await until(()=>ev("!!document.querySelector('[data-rec-start=audio]')"),'record buttons');
 assert.equal(await ev("window.__qaStreams.length"),0,'must not auto capture');
 const getList=()=>fetch(base+'/api/video-assets/project/qa-draft/recordings').then(r=>r.json());
 const apiPath=base+'/api/video-assets/project/qa-draft/recordings';
 await click('[data-rec-start=audio]');
 await until(()=>ev("!document.querySelector('[data-rec-stop]').disabled"),'audio recording');
 await sleep(1800);
 await click('[data-rec-stop]');
 await until(()=>ev("!document.querySelector('[data-rec-save]').disabled && !!document.querySelector('[data-rec-preview] audio[src]')"),'audio preview');
 assert.equal(await ev("window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))"),true);
 assert.equal((await getList()).items.length,0,'no autosave');
 await click('[data-rec-save]');
 await until(async()=> (await getList()).items.length===1,'audio saved');
 await until(()=>ev("!document.querySelector('[data-rec-start=video]').disabled"),'audio complete');
 await click('[data-rec-start=video]');
 await until(()=>ev("!document.querySelector('[data-rec-stop]').disabled && !!document.querySelector('[data-rec-preview] video')"),'video recording');
 await sleep(1700);
 await click('[data-rec-stop]');
 await until(()=>ev("!document.querySelector('[data-rec-save]').disabled && !!document.querySelector('[data-rec-preview] video[src]')"),'video preview');
 assert.equal((await getList()).items.length,1,'no automatic video save');
 await click('[data-rec-save]');
 await until(async()=> (await getList()).items.length===2,'video saved');
 const files=(await getList()).items;
 assert.deepEqual(files.map(x=>x.kind).sort(),['audio','video']);
 for(const f of files){const r=await fetch(base+f.url,{headers:{Range:'bytes=0-15'}});assert.equal(r.status,206);assert.equal(r.headers.get('content-type'),f.kind+'/webm');assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0,4).toString('hex'),'1a45dfa3');}
 const aud=files.find(x=>x.kind==='audio'), bytes=Buffer.from(await fetch(base+aud.url).then(r=>r.arrayBuffer()));
 const id=aud.filename.slice(6,-5);
 const saved=await fetch(apiPath+'?kind=audio&id='+id,{method:'POST',headers:{Origin:base,'Content-Type':'audio/webm'},body:bytes});
 assert.equal(saved.status,201,'idempotent re-save');assert.equal((await getList()).items.length,2);
 const cross=await fetch(apiPath+'?kind=audio&id='+id,{method:'POST',headers:{Origin:'https://example.invalid','Content-Type':'audio/webm'},body:bytes});assert.equal(cross.status,403);
 const pub=await fetch(base+'/api/video-assets/project/qa-published/recordings?kind=audio&id='+id,{method:'POST',headers:{Origin:base,'Content-Type':'audio/webm'},body:bytes});assert.equal(pub.status,409);
 const bad=await fetch(apiPath+'?kind=audio&id='+id,{method:'POST',headers:{Origin:base,'Content-Type':'audio/webm'},body:Buffer.from('fake')});assert.equal(bad.status,400);
 const bypass=await fetch(base+'/api/video-assets/file?rel='+encodeURIComponent('projects/qa-draft/recordings/'+aud.filename));assert.equal(bypass.status,403);
 await until(()=>ev("!document.querySelector('[data-rec-start=video]').disabled"),'ready after save');
 await click('[data-rec-start=video]');await until(()=>ev("!document.querySelector('[data-rec-stop]').disabled"),'second camera');
 await click('.modal [data-close]');await until(()=>ev("!document.querySelector('#pd-recordings') && window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))"),'modal releases devices');
 assert.equal((await getList()).items.length,2);
 await click('[data-detail=qa-published]');await until(()=>ev("!!document.querySelector('#pd-recordings')"),'published details');
 assert.equal(await ev("document.querySelectorAll('[data-rec-start]').length"),0);
 assert.equal(fs.readFileSync(path.join(vault,'projects','qa-draft','script.md'),'utf8'),'QA synthetic script');
 assert.equal(fs.existsSync(path.join(vault,'projects','qa-published','recordings')),false);
 console.log('PASS synthetic device recording audio/video, preview, explicit save, range, idempotency, publication and origin guards, close releases devices, no master changes');
}finally{
 if(closeBrowser){try{await closeBrowser();}catch{}}
 ws?.close();if(chrome?.exitCode===null){await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(2000)]);if(chrome.exitCode===null)chrome.kill();}
 server?.kill();db.close();console.log('Isolated test directory:',box);
}
