/** Real isolated Chromium test for the opt-in public message UI. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
const publicDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../public');
const box=fs.mkdtempSync(path.join(os.tmpdir(),'cs-public-chat-ui-'));
const browser=process.env.CHAT_TEST_BROWSER||(process.platform==='win32'?'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe':'chromium');
const fixture=`
import {mountPublicCliChatCandidate} from '/cli-public-chat-candidate.js';
const expect=(x,msg)=>{if(!x)throw Error(msg);};
const q=s=>document.querySelector(s);
const root=q('#candidate'),other=q('#other');
const epoch='11111111-1111-4111-8111-111111111111';
const snap=(sequence,answer,events=[],more={})=>({epoch,sequence,answer,status:'running',durableStatus:'claimed',events,usage:null,truncated:false,reset:false,...more});
const raw='<img src="/should-never-request" onerror="window.injected=true">合成文本';
let cancelCalls=0,resolveCancel;
try{
 const view=mountPublicCliChatCandidate(root,{epoch,provider:'agy',onCancel:()=>{cancelCalls++;return new Promise(r=>resolveCancel=r);}});
 q('#typing').focus(); const before=document.activeElement;
 expect(view.update(snap(1,raw,[{seq:1,kind:'tool',state:'start',tool_name:'PRIVATE_TOOL'}])),'initial');
 expect(q('#candidate .cli-public-answer').textContent===raw,'plain text');
 expect(!root.querySelector('img')&&!window.injected&&!root.textContent.includes('PRIVATE_TOOL'),'no raw HTML/name');
 expect(document.activeElement===before,'input focus preserved');
 expect(view.update(snap(3,raw+'！',[{seq:2,kind:'reasoning',text:'PRIVATE_REASONING'},{seq:3,kind:'tool',state:'end',result:'PRIVATE_RESULT'}])),'update');
 expect(q('#candidate .cli-public-answer').textContent===raw+'！','full snapshot, no duplicate delta');
 expect(view.update(snap(3,'wrong duplicate')),'same sequence ignored');
 expect(q('#candidate .cli-public-answer').textContent===raw+'！','duplicate content unchanged');
 expect(!view.update(snap(2,'old'))&&!view.update(snap(4,'other epoch',[],{epoch:'22222222-2222-4222-8222-222222222222'})),'reject stale/foreign epoch');
 expect(view.update(snap(4,'重连后的答案',[{seq:4,kind:'progress',code:'provider_started'}],{reset:true})), 'reset');
 expect(q('#candidate .cli-public-events').children.length===1,'reset clears history');
 expect(view.cursor().after===4,'cursor');
 expect(!root.textContent.includes('PRIVATE_RESULT')&&!root.textContent.includes('PRIVATE_REASONING'),'no raw result or reasoning');
 const stop=q('#candidate .cli-public-stop');stop.click();stop.click();expect(cancelCalls===1&&stop.disabled,'one cancel');
 view.update(snap(5,'继续到达的文本',[{seq:5,kind:'tool',state:'start'}]));
 expect(stop.disabled,'no duplicate cancel during new progress');
 resolveCancel();await Promise.resolve();await Promise.resolve();
 expect(stop.disabled&&!q('#candidate .cli-public-state').textContent.includes('已取消'),'no optimistic cancel');
 view.update(snap(6,'',[{seq:6,kind:'terminal',status:'cancelled_local',providerConfirmation:'unconfirmed'}],{status:'cancelled_local',durableStatus:'cancelled_local'}));
 expect(stop.hidden&&q('#candidate .cli-public-state').textContent==='已取消本机任务','cancel final');
 expect(q('#candidate .cli-public-notice').textContent.includes('未确认进程'),'cancel caveat');
 expect(!view.update(snap(7,'wrong late done',[{seq:7,kind:'terminal',status:'done',providerConfirmation:'success'}],{status:'done',durableStatus:'done'})),'immutable terminal');

 const view2=mountPublicCliChatCandidate(other,{epoch,provider:'codex',onCancel:async()=>{throw Error('must not call');}});
 expect(view2.update(snap(1,'UNCONFIRMED_ANSWER',[{seq:1,kind:'terminal',status:'done',providerConfirmation:'success'}],{status:'done'})),'unconfirmed accepted as unknown');
 expect(!other.textContent.includes('UNCONFIRMED_ANSWER')&&q('#other .cli-public-state').textContent==='结果未确认','durable mismatch');
 expect(view2.update(snap(2,'NOT_VERIFIED',[],{status:'done',durableStatus:'done'})),'missing terminal becomes unknown');
 expect(!other.textContent.includes('NOT_VERIFIED'),'explicit success evidence required');
 const long='合成结果 '+ 'A'.repeat(700)+'\\n结束';
 expect(view2.update(snap(3,long,[{seq:3,kind:'terminal',status:'done',providerConfirmation:'success'}],{status:'done',durableStatus:'done',usage:{input:17,output:4,total:21,raw:'PRIVATE_USAGE',cache_read:'invalid'}})),'verified done');
 expect(q('#other .cli-public-state').textContent==='已完成','done');
 expect(q('#other .cli-public-answer').textContent===long,'final text');
 expect(q('#other .cli-public-usage').textContent.includes('非计费回执')&&!other.textContent.includes('PRIVATE_USAGE')&&!other.textContent.includes('invalid'),'usage bounded numeric');
 expect(!view2.update(snap(4,'late contradictory result',[],{status:'failed',durableStatus:'failed'})),'done immutable');
 expect(!window.injected,'no script');
 const third=document.createElement('div');other.after(third);let failedCancels=0;
 const view3=mountPublicCliChatCandidate(third,{epoch,provider:'codebuddy',onCancel:async()=>{failedCancels++;throw Error('PRIVATE_CANCEL_ERROR');}});
 view3.update(snap(1,'partial',[{seq:1,kind:'progress',code:'provider_started'}]));
 const stop3=third.querySelector('button');stop3.click();await Promise.resolve();await Promise.resolve();
 expect(failedCancels===1&&stop3.disabled&&third.textContent.includes('停止请求未确认')&&!third.textContent.includes('PRIVATE_CANCEL_ERROR'),'cancel failure is not success');
 view3.update(snap(2,'partial',[{seq:2,kind:'tool',state:'end'}]));
 expect(!stop3.disabled,'fresh running state enables intentional retry');
 view3.update(snap(3,'部分结果',[{seq:3,kind:'terminal',status:'unknown',providerConfirmation:'unconfirmed'}],{status:'unknown',durableStatus:'unknown'}));
 expect(stop3.hidden&&third.textContent.includes('请勿自动重试')&&third.textContent.includes('部分结果'),'durable unknown partial');
 expect(!view3.update(snap(4,'late success',[{seq:4,kind:'terminal',status:'done',providerConfirmation:'success'}],{status:'done',durableStatus:'done'})),'unknown is immutable');
 view3.dispose();expect(!third.textContent&&!view3.update(snap(5,'late')),'revocation disposal clears view');
 for(const el of [root,other,q('#other .cli-public-answer')])expect(el.scrollWidth<=el.clientWidth+2,'no horizontal overflow '+el.className);
 document.body.dataset.result='PASS';
 document.body.dataset.width=String(q('main').clientWidth);
}catch(e){document.body.dataset.result='FAIL';document.body.dataset.failure=e.message;}
`;
const files={'/styles.css':'styles.css','/app.css':'app.css','/cli-public-chat-candidate.css':'cli-public-chat-candidate.css','/cli-public-chat-candidate.js':'cli-public-chat-candidate.js','/brand/logo.svg':'brand/logo.svg'};
let forbidden=0;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://fixture.invalid');
 if(url.pathname==='/'){
  const width=url.searchParams.get('layout')==='narrow'?'390px':'900px';
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/cli-public-chat-candidate.css"><body class="theme-studio"><main style="width:min(100%,${width});padding:12px;margin:auto"><div class="msg msg-brain"><img class="brain-avatar-img" src="/brand/logo.svg" alt="ContentStudio"><div class="brain-body"><div id="candidate"></div><div id="other"></div></div></div><input id="typing" aria-label="message"><script type="module" src="/fixture.mjs"></script></main></body></html>`);return;
 }
 if(url.pathname==='/fixture.mjs'){res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(fixture);return;}
 if(Object.hasOwn(files,url.pathname)){const f=files[url.pathname];res.setHeader('Content-Type',f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':'image/svg+xml');res.end(fs.readFileSync(path.join(publicDir,f)));return;}
 if(url.pathname==='/should-never-request')forbidden++;
 res.writeHead(404);res.end();
});

const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));
 const p=s.address().port;await new Promise(r=>s.close(r));return p;
}
async function checkBrowser(base,layout){
 const port=await freePort();
 const args=['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--disable-dev-shm-usage',
   '--user-data-dir='+path.join(box,layout),'--window-size=1280,900','--remote-debugging-port='+port,
   '--remote-debugging-address=127.0.0.1','about:blank'];
 if(process.platform==='linux')args.unshift('--no-sandbox','--no-zygote'); // local synthetic fixture only
 const cache=path.join(box,layout+'-cache');fs.mkdirSync(cache);
 const proc=spawn(browser,args,{stdio:['ignore','ignore','pipe'],windowsHide:true,env:{...process.env,XDG_CACHE_HOME:cache}});
 let err='',spawnError=null;proc.stderr.on('data',b=>{err=(err+b).slice(-2000);});
 proc.once('error',e=>{spawnError=e;});
 let ws;
 try{
   const deadline=Date.now()+15000;let target;
   while(Date.now()<deadline){
     if(spawnError)throw spawnError;
     if(proc.exitCode!==null)throw Error('Chromium exited: '+err);
     try{target=(await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(p=>p.type==='page');if(target)break;}catch{}
     await delay(100);
   }
   assert(target,'No Chromium CDP page: '+err);
   ws=new WebSocket(target.webSocketDebuggerUrl);
   await new Promise((r,j)=>{const t=setTimeout(()=>j(Error('CDP socket timeout')),3000);ws.onopen=()=>{clearTimeout(t);r();};ws.onerror=()=>{clearTimeout(t);j(Error('CDP socket error'));};});
   let id=0;const pending=new Map();
   ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
   const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout '+method));},5000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});
   await send('Page.enable');
   await send('Emulation.setDeviceMetricsOverride',{width:layout==='narrow'?390:1280,height:900,deviceScaleFactor:1,mobile:layout==='narrow'});
   await send('Page.navigate',{url:base+'/?layout='+layout});
   let result;const end=Date.now()+15000;
   while(Date.now()<end){
     const r=await send('Runtime.evaluate',{expression:'document.body ? ({result:document.body.dataset.result,failure:document.body.dataset.failure,width:document.body.dataset.width}) : null',returnByValue:true});
     result=r.result.value;if(result?.result)break;
     await delay(100);
   }
   assert.equal(result?.result,'PASS',JSON.stringify(result)+' '+err);
   const width=Number(result.width);
   assert(layout==='narrow'?width<=390:width>=700,layout+' width '+width);
   console.log('PASS real '+layout+' Chromium, container width='+width);
   // Closing the fixture target may terminate headless shell; parent cleans
   // only the exact process and its fresh profile below.
   await Promise.race([send('Browser.close').catch(()=>{}),delay(300)]);
 }finally{
   try{ws?.close();}catch{}
   if(proc.exitCode===null&&proc.signalCode===null)try{proc.kill('SIGTERM');}catch{}
   await Promise.race([new Promise(r=>proc.once('close',r)),delay(1500)]);
 }
}
try{
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 for(const layout of ['desktop','narrow'])await checkBrowser(base,layout);
 assert.equal(forbidden,0,'escaped text must not load an image');
}finally{
 await new Promise(resolve=>server.close(resolve));fs.rmSync(box,{recursive:true,force:true});
}
