/** Real HTTP, SQLite, actual fixed synthetic child and Chrome UI. The affirmative
 * confirmation below is an explicitly injected QA fixture, NOT human consent. */
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawn} from 'node:child_process';import net from 'node:net';
import {createSyntheticOperationHttp} from '../lib/cli-operation-http-preview.js';
const temp=fs.realpathSync.native(os.tmpdir());const box=fs.mkdtempSync(path.join(temp,'cs-operation-http-'));
process.env.DATA_DIR=box;process.env.DB_PATH=path.join(box,'fixture.db');process.env.CS_SECRET_CANARY='must-not-inherit';
const workspace=path.join(box,'workspace');fs.mkdirSync(workspace);
const {db}=await import('../lib/db.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f,ms=12000){const end=Date.now()+ms;let result;while(Date.now()<end){try{result=await f();if(result)return result;}catch{}await delay(80);}throw Error('Timed out waiting for fixture');}
let chrome,ws;const servers=[];
async function host(confirmNative,confirmExportNative=null){
 const helper=process.env.CS_PREVIEW_OS_HELPER||null;
 const preview=createSyntheticOperationHttp({db,workspace,confirmNative,confirmExportNative,sandboxHelper:helper});
 servers.push(preview);await new Promise((r,j)=>preview.server.once('error',j).listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+preview.server.address().port;
 async function call(route,body,origin=base){const r=await fetch(base+route,body===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,json:await r.json()}}
 return {base,call};
}
const endpoint='/api/operation/';
const count=()=>db.prepare('SELECT count(*) n FROM runner_jobs').get().n;
try{
 let confirmed=0;
 const denied=await host(async()=>{confirmed++;return false});
 assert.equal((await denied.call(endpoint+'prepare',{},'https://untrusted.invalid')).status,403);
 for(const route of ['/api/brain/cli-chat','/api/runner/dispatch','/api/runner/config','/api/runner/login','/api/runner/install','/api/settings','/api/multi/sync','/api/browser/open','/api/health'])assert.equal((await denied.call(route,{})).status,409);
 assert.equal((await denied.call(endpoint+'prepare',{prompt:'injection',env:{TOKEN:'no'}})).status,409);
 const p=await denied.call(endpoint+'prepare',{});assert.equal(p.status,200);assert.equal(p.json.summary.synthetic,true);
 assert.equal((await denied.call(endpoint+'confirm',{challenge:'bad'})).status,409);assert.equal(confirmed,0);
 assert.equal((await denied.call(endpoint+'confirm',{challenge:p.json.challenge})).status,409);assert.equal(confirmed,1);assert.equal(count(),0);
 assert.equal((await denied.call(endpoint+'confirm',{challenge:p.json.challenge})).status,409);

 let released=false;
 const rev=await host(async(_spec,{signal})=>new Promise(r=>signal.addEventListener('abort',()=>{released=true;r(true)},{once:true})));
 const rp=await rev.call(endpoint+'prepare',{});const waiting=rev.call(endpoint+'confirm',{challenge:rp.json.challenge});
 await until(async()=> (await rev.call(endpoint+'state')).json.phase==='confirming');
 assert.equal((await rev.call(endpoint+'revoke',{})).json.phase,'revoked');
 assert.equal((await waiting).status,409);assert(released);assert.equal(count(),0);

 if(process.env.CS_PREVIEW_OS_HELPER){
  const input=path.join(workspace,'fixture-input.txt');const original=fs.readFileSync(input);
  const drift=await host(async()=>{fs.writeFileSync(input,'synthetic changed input');return true});
  const dp=await drift.call(endpoint+'prepare',{});
  assert.equal((await drift.call(endpoint+'confirm',{challenge:dp.json.challenge})).status,409);
  assert.equal(count(),0);fs.writeFileSync(input,original);
 }

 // Synthetic host-injected approval, not the Windows native approval dialog.
 const app=await host(async spec=>{assert.equal(spec.request.model,'fixture-model');return true},async spec=>{
  assert.equal(spec.sha256,'fdf8bc44feb0dbf9f5c461d716580e810a184ab843eeb4059ec5134554986593');return true;
 });
 const chromePath=process.env.CS_PREVIEW_CHROME;assert(chromePath&&fs.existsSync(chromePath));
 const profile=path.join(box,'chrome');fs.mkdirSync(profile);
 const portProbe=net.createServer();await new Promise((r,j)=>portProbe.once('error',j).listen(0,'127.0.0.1',r));
 const port=portProbe.address().port;await new Promise(r=>portProbe.close(r));
 chrome=spawn(chromePath,['--headless=new','--disable-background-networking','--disable-component-update','--disable-extensions','--disable-sync','--no-first-run','--no-default-browser-check','--disable-gpu','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore']});
 const target=await until(async()=>{if(chrome.exitCode!==null)throw Error('Chrome exited');return (await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(t=>t.type==='page')});
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;setTimeout(()=>j(Error('CDP open timeout')),4000).unref()});
 let id=0;const requests=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);const x=requests.get(m.id);if(x){requests.delete(m.id);clearTimeout(x.timer);m.error?x.reject(Error(m.error.message)):x.resolve(m.result)}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{requests.delete(n);reject(Error('CDP '+method))},6000);requests.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))});
 const evalJs=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});
 await send('Page.navigate',{url:app.base+'/cli-operation-preview.html'});
 await until(async()=>await evalJs('document.querySelector("#prepare")&&!document.querySelector("#prepare").disabled'));
 const dim=await evalJs('({w:document.documentElement.clientWidth,s:document.documentElement.scrollWidth})');assert(dim.s<=dim.w+2,JSON.stringify(dim));
 assert((await evalJs('document.body.innerText')).includes('不使用真实账户'));
 await evalJs('document.querySelector("#prepare").click();true');
 await until(()=>evalJs('!document.querySelector("#confirm").disabled'));
 assert((await evalJs('document.body.innerText')).includes('fixture-model'));
 await evalJs('document.querySelector("#confirm").click();true');
 try{await until(async()=>{const s=(await app.call(endpoint+'state')).json;return s.snapshot?.status==='running'&&s.snapshot.answer?.length>0})}catch(e){console.log('Synthetic debug',JSON.stringify((await app.call(endpoint+'state')).json),db.prepare('SELECT status FROM runner_jobs').all());throw e}
 const terminal=await until(async()=>{const s=(await app.call(endpoint+'state')).json;return s.snapshot?.status==='done'&&s.snapshot});
 assert.equal(terminal.answer,'这是固定合成回答。没有调用真实模型。');
 assert(terminal.events.some(x=>x.kind==='tool'&&x.state==='start'));
 assert(terminal.events.some(x=>x.kind==='terminal'&&x.providerConfirmation==='success'));
 assert.equal(count(),1);assert.equal(db.prepare('SELECT status FROM runner_jobs').get().status,'done');
 assert(!JSON.stringify(terminal).includes('SYNTHETIC_PRIVATE_STDERR_CANARY'));
 await until(()=>evalJs('document.querySelector(".cli-public-state")?.dataset.state==="done"'));
 const dom=await evalJs('document.body.innerText');assert(dom.includes(terminal.answer)&&!dom.includes('SYNTHETIC_PRIVATE_STDERR_CANARY'));
 if(process.env.CS_PREVIEW_OS_HELPER){
  const output=await until(async()=>{const x=(await app.call(endpoint+'state')).json.export;return x?.phase==='ready'&&x});
  const target=path.join(workspace,output.filename);
  assert(!fs.existsSync(target));assert.equal((await app.call(endpoint+'export-confirm',{challenge:'bad'})).status,409);
  await until(()=>evalJs('!document.querySelector("#export-prepare").disabled'));
  await evalJs('document.querySelector("#export-prepare").click();true');
  await until(()=>evalJs('!document.querySelector("#export-confirm").disabled'));
  assert(!fs.existsSync(target));
  await evalJs('document.querySelector("#export-confirm").click();true');
  await until(async()=> (await app.call(endpoint+'state')).json.export.phase==='exported');
  assert.equal(fs.readFileSync(target,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');
  assert((await evalJs('document.querySelector("#export-status").innerText')).length>0);
  assert.equal((await app.call(endpoint+'export-prepare',{})).status,409);
  assert(!fs.existsSync(path.join(workspace,output.filename.replace('cs-export-','cs-output-'))));
 }
 await evalJs('document.querySelector("#revoke").click();true');
 await until(()=>evalJs('document.querySelector("#status").textContent.includes("已撤销")'));
 assert.equal(await evalJs('document.querySelector("#timeline").innerText'),'');

 const stop=await host(async()=>true);
 const sp=await stop.call(endpoint+'prepare',{});assert.equal((await stop.call(endpoint+'confirm',{challenge:sp.json.challenge})).status,200);
 if(process.env.CS_PREVIEW_OS_HELPER)await until(async()=>{const s=(await stop.call(endpoint+'state')).json;return s.snapshot?.status==='running'&&s.snapshot.events.some(x=>x.kind==='tool'&&x.state==='start')});
 const cancelled=await stop.call(endpoint+'cancel',{});assert.equal(cancelled.json.snapshot.status,'cancelled_local');
 assert.equal(count(),2);
 if(process.env.CS_PREVIEW_OS_HELPER){
  async function finished(exportApproval){
   const h=await host(async()=>true,exportApproval);
   const p=await h.call(endpoint+'prepare',{});
   assert.equal((await h.call(endpoint+'confirm',{challenge:p.json.challenge})).status,200);
   const info=await until(async()=>{const x=(await h.call(endpoint+'state')).json.export;return x?.phase==='ready'&&x});
   const target=path.join(workspace,info.filename);
   assert(!fs.existsSync(target));
   const prepared=await h.call(endpoint+'export-prepare',{});
   assert.equal(prepared.status,200);
   return {h,target,challenge:prepared.json.challenge};
  }
  const no=await finished(async()=>false);
  assert.equal((await no.h.call(endpoint+'export-confirm',{challenge:no.challenge})).status,409);
  assert(!fs.existsSync(no.target));
  const conflict=await finished(async spec=>{fs.writeFileSync(path.join(workspace,spec.filename),'EXISTING synthetic file',{flag:'wx'});return true});
  assert.equal((await conflict.h.call(endpoint+'export-confirm',{challenge:conflict.challenge})).status,409);
  assert.equal(fs.readFileSync(conflict.target,'utf8'),'EXISTING synthetic file');
  const revoked=await finished(async(_spec,{signal})=>new Promise(r=>signal.addEventListener('abort',()=>r(true),{once:true})));
  const waiting=revoked.h.call(endpoint+'export-confirm',{challenge:revoked.challenge});
  await until(async()=> (await revoked.h.call(endpoint+'state')).json.export.phase==='confirming');
  await revoked.h.call(endpoint+'revoke',{});
  assert.equal((await waiting).status,409);assert(!fs.existsSync(revoked.target));

  let locked=null;
  const pending=await finished(async spec=>{locked=fs.openSync(path.join(workspace,spec.filename.replace('cs-export-','cs-output-')),'r');return true});
  try{
   const result=await pending.h.call(endpoint+'export-confirm',{challenge:pending.challenge});
   assert.equal(result.status,200);assert.equal(result.json.export.phase,'exported_cleanup_pending');
   assert.equal(fs.readFileSync(pending.target,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');
   await send('Page.navigate',{url:pending.h.base+'/cli-operation-preview.html'});
   await until(()=>evalJs('document.querySelector("#export-status")?.textContent.includes("隔离区清理未确认")'));
   assert(await evalJs('document.querySelector("#export-prepare").disabled'));
  }finally{if(locked!==null)fs.closeSync(locked)}
  const cleaned=await pending.h.call(endpoint+'revoke',{});
  assert.equal(cleaned.json.export.phase,'revoked');assert(!fs.existsSync(pending.target.replace('cs-export-','cs-output-')));
  assert.equal(fs.readFileSync(pending.target,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');
  console.log('PASS synthetic private output quarantine, independent export confirmation, no overwrite, deny/revoke and actual Chrome export');
 }
 await Promise.race([send('Browser.close').catch(()=>{}),delay(300)]);ws.close();ws=null;
 console.log('PASS actual narrow Chrome page, synthetic approved/rejected/revoked/cancelled, real public events + SQLite, zero real human/model/CLI');
}finally{
 if(ws)ws.close();
 if(chrome&&chrome.exitCode===null&&chrome.signalCode===null){const done=new Promise(r=>chrome.once('close',r));try{chrome.kill()}catch{};await Promise.race([done,delay(2000)])}
 for(const item of servers)await item.close();
 if(process.env.CS_PREVIEW_OS_HELPER)assert(!fs.readdirSync(workspace).some(x=>x.startsWith('cs-os-job-')));
 await delay(500);db.close();
 const actual=fs.realpathSync.native(box);
 if(path.dirname(actual)!==temp||!path.basename(actual).startsWith('cs-operation-http-'))throw Error('Unsafe fixture path');
 fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
