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
const box=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-sample-ui-'));
const data=path.join(box,'data'),vault=path.join(box,'vault');
fs.mkdirSync(vault,{recursive:true});
let mode='offline',mutations=0;
const bridge=http.createServer((req,res)=>{
 if(req.method!=='GET'){mutations++;res.writeHead(405);return res.end();}
 res.setHeader('Content-Type','application/json');
 if(mode==='offline'){res.writeHead(503);return res.end(JSON.stringify({error:'QA 媒体桥离线'}));}
 res.end(JSON.stringify({ok:true,running:mode==='busy'?'fixture':null,tools:{ytDlp:true,whisper:true,model:mode!=='missing',ffmpeg:true,ffprobe:true}}));
});
await new Promise(r=>bridge.listen(0,'127.0.0.1',r));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const port=await freePort(), cdpPort=await freePort(), base='http://127.0.0.1:'+port, cdp='http://127.0.0.1:'+cdpPort;
const env={...process.env,DATA_DIR:data,DB_PATH:path.join(data,'qa.db'),PORT:String(port),VIDEO_STUDIO_ROOT:vault,MP_BRIDGE_URL:'http://127.0.0.1:1',MEDIA_BRIDGE_URL:'http://127.0.0.1:'+bridge.address().port,AUTH_USER:'',AUTH_PASS:''};
for(const key of Object.keys(env))if(/^(GLM_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|LLM_API_KEY|WECHAT_APPID|WECHAT_APPSECRET)$/.test(key))delete env[key];
Object.assign(process.env,{DATA_DIR:data,DB_PATH:env.DB_PATH,VIDEO_STUDIO_ROOT:vault});
const {db,setSetting}=await import('../lib/db.js');
const now=new Date(),today=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
for(const key of ['sync.auto_last_date','discover.auto_last_date','media.sweep_last_date'])setSetting(key,today);
for(const key of ['sync.auto_time','discover.auto_time'])setSetting(key,'23:59');
db.prepare("INSERT INTO samples(id,url,title,status,source_mode) VALUES(1,'upload://qa/fixture.wav','QA脚本样本','ready','upload')").run();
db.prepare("INSERT INTO transcripts(sample_id,raw_text,clean_text) VALUES(1,'原始稿','已纠正口播')").run();
db.prepare("INSERT INTO teardown_cards(sample_id,status,card_json) VALUES(1,'confirmed',?)").run(JSON.stringify({summary:'QA 拆解卡',hook:{type:'问题',seconds:3},structure:[],borrow:['参考结构'],re_shell:['换壳']}));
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

 await send('Page.navigate',{url:base+'/#/assets'});
 await until(()=>ev("!!document.querySelector('[data-tab=sources]')"),'asset tabs');
 await click('[data-tab=sources]');
 await until(()=>ev("document.querySelector('[data-tab=sources]').classList.contains('active')"),'sources tab');
 await click('[data-tab=samples]');
 await until(()=>ev("document.querySelector('[data-tab=samples]').classList.contains('active') && document.body.textContent.includes('QA脚本样本')"),'samples tab offline');
 assert.equal(await ev("document.querySelector('#s-import').disabled && document.querySelector('#s-upload').disabled"),true);
 assert.equal(await ev("document.body.textContent.includes('现有样本仍可查看')"),true);
 await click('[data-s-view="1"]');
 await until(()=>ev("document.querySelector('#s-transcript')?.value==='已纠正口播'"),'clean text shown');
 assert.equal(await ev("document.querySelector('.modal').textContent.includes('QA 拆解卡') && !document.querySelector('#s-clean')"),true);
 await click('.modal [data-close]');
 mode='online';await click('#s-check-bridge');
 await until(()=>ev("!document.querySelector('#s-import')?.disabled && document.body.textContent.includes('媒体桥：在线')"),'online bridge');
 mode='missing';await click('#s-check-bridge');
 await until(()=>ev("document.querySelector('#s-upload')?.disabled && document.body.textContent.includes('缺少本地工具')"),'missing tools');
 mode='busy';await click('#s-check-bridge');
 await until(()=>ev("document.querySelector('#s-import')?.disabled && document.body.textContent.includes('媒体桥：转写中')"),'busy bridge');
 await click('[data-tab=sources]');
 await until(()=>ev("document.querySelector('[data-tab=sources]').classList.contains('active')"),'switch away');
 const cross=await fetch(base+'/api/media/start',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://example.invalid'},body:'{}'});
 assert.equal(cross.status,403);
 assert.equal(mutations,0);
 assert.equal(db.prepare('SELECT count(*) n FROM samples').get().n,1);
 assert.equal(db.prepare('SELECT clean_text FROM transcripts WHERE sample_id=1').get().clean_text,'已纠正口播');
 console.log('PASS offline sample tab, confirmed card, clean transcript, online/partial/busy bridge, navigation and no model/media mutation');
}finally{
 if(closeBrowser){try{await closeBrowser();}catch{}}
 ws?.close();if(chrome?.exitCode===null){await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(2000)]);if(chrome.exitCode===null)chrome.kill();}
 server?.kill();bridge.close();db.close();console.log('Isolated test directory:',box);
}
