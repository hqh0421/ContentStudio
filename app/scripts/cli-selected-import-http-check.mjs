/** Real, isolated native fixture and actual Chrome; consent is host-injected QA only. */
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import {spawn} from 'node:child_process';import net from 'node:net';
import {createSyntheticOperationHttp} from '../lib/cli-operation-http-preview.js';
const temp=fs.realpathSync.native(os.tmpdir());
const box=fs.mkdtempSync(path.join(temp,'cs-operation-preview-import-test-'));
const helper=process.env.CS_PREVIEW_OS_HELPER,chromePath=process.env.CS_PREVIEW_CHROME;
assert(helper&&chromePath&&fs.existsSync(helper)&&fs.existsSync(chromePath));
process.env.DATA_DIR=box;process.env.DB_PATH=path.join(box,'fixture.db');
const {db}=await import('../lib/db.js');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(f,ms=15000){const end=Date.now()+ms;while(Date.now()<end){try{const r=await f();if(r)return r}catch{}await delay(80)}throw Error('fixture timeout')}
const servers=[];const count=()=>db.prepare('SELECT count(*) n FROM runner_jobs').get().n;
let chrome,ws;
async function host(confirmNative=async()=>true,confirmImportNative=async()=>true,now=()=>performance.now(),confirmExportNative=null){
 const dir=fs.mkdtempSync(path.join(box,'cs-operation-preview-import-')),root=path.join(dir,'workspace');fs.mkdirSync(root);
 const h=createSyntheticOperationHttp({db,workspace:root,sandboxHelper:helper,selectedImport:true,confirmNative,confirmImportNative,confirmExportNative,now});
 servers.push({h,root});await new Promise((r,j)=>h.server.once('error',j).listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+h.server.address().port;
 const call=async(action,body,origin=base)=>{const res=await fetch(base+'/api/operation/'+action,body===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});return{status:res.status,json:await res.json()}};
 return{root,base,call};
}
try{
 let first=0,second=0;
 const deny=await host(async()=>{first++;return true},async()=>{second++;return false});
 const state=(await deny.call('state')).json;
 assert.equal(state.selection.available.length,2);assert(!JSON.stringify(state).includes('|'));
 for(const body of [{},{selected:[]},{selected:['alpha','alpha']},{selected:['../fixture-private.txt']},{selected:['unknown']},{selected:['alpha'],proof:'fake'}]){
  assert.equal((await deny.call('prepare',body)).status,409);
 }
 assert.equal((await deny.call('prepare',{selected:['alpha']},'https://untrusted.invalid')).status,403);
 assert.equal(count(),0);
 const d=await deny.call('prepare',{selected:['alpha']});assert.equal(d.status,200);
 assert.equal(d.json.selection.length,1);
 assert.equal((await deny.call('prepare',{selected:['bravo']})).status,409);
 assert.equal((await deny.call('confirm',{challenge:'bad'})).status,409);assert.equal(first,0);
 assert.equal((await deny.call('confirm',{challenge:d.json.challenge})).status,409);
 assert.equal(first,1);assert.equal(second,1);assert.equal(count(),0);
 assert.equal((await deny.call('confirm',{challenge:d.json.challenge})).status,409);
 let now=1000;const expired=await host(async()=>true,async()=>true,()=>now);
 const old=await expired.call('prepare',{selected:['alpha']});now+=120001;
 assert.equal((await expired.call('state')).json.phase,'idle');
 const fresh=await expired.call('prepare',{selected:['bravo']});assert.equal(fresh.status,200);
 assert.notEqual(old.json.challenge,fresh.json.challenge);
 assert.equal((await expired.call('confirm',{challenge:old.json.challenge})).status,409);
 assert.equal(count(),0);
 await expired.call('revoke',{});
 let waitingClock=100;let lateSecond=0;
 const late=await host(async()=>{waitingClock+=120001;return true},async()=>{lateSecond++;return true},()=>waitingClock);
 const lp=await late.call('prepare',{selected:['alpha']});assert.equal((await late.call('confirm',{challenge:lp.json.challenge})).status,409);assert.equal(lateSecond,0);assert.equal(count(),0);
 let driftRoot;
 const drift=await host(async()=>true,async()=>{const file=path.join(driftRoot,'selected','sample-a.txt'),bytes=fs.readFileSync(file);fs.renameSync(file,file+'.old');fs.writeFileSync(file,bytes,{flag:'wx'});return true});
 driftRoot=drift.root;
 const changed=await drift.call('prepare',{selected:['alpha']});assert.equal((await drift.call('confirm',{challenge:changed.json.challenge})).status,409);assert.equal(count(),0);
 let entered=false;
 const revoked=await host(async()=>true,async(_s,{signal})=>{entered=true;return new Promise(r=>signal.addEventListener('abort',()=>r(true),{once:true}))});
 const rp=await revoked.call('prepare',{selected:['alpha']});const waiting=revoked.call('confirm',{challenge:rp.json.challenge});
 await until(async()=> entered&&(await revoked.call('state')).json.phase==='confirming');
 assert.equal((await revoked.call('revoke',{})).status,200);assert.equal((await waiting).status,409);assert.equal(count(),0);
 let op=0,imp=0,exp=0,approvedDigest;
 const exportReady=async h=>await until(async()=>{const state=(await h.call('state')).json;return state.export?.phase==='ready'&&state.export});
 const app=await host(async spec=>{op++;assert(spec.request.prompt.includes('Selected synthetic manifest SHA-256:'));return true},async spec=>{imp++;assert.equal(spec.manifest.length,2);assert.equal(spec.proofs.length,2);assert.equal(spec.root,app.root);approvedDigest=spec.digest;return true},()=>performance.now(),async spec=>{exp++;assert.equal(spec.binding.manifestSha256,approvedDigest);assert.match(spec.binding.jobId,/^fixture-/);return true});
 const profile=path.join(box,'chrome');fs.mkdirSync(profile);
 const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 chrome=spawn(chromePath,['--headless=new','--disable-background-networking','--disable-component-update','--disable-extensions','--disable-sync','--no-first-run','--no-default-browser-check','--disable-gpu','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore']});
 const target=await until(async()=> (await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(x=>x.type==='page'));
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;setTimeout(()=>j(Error('CDP timeout')),4000).unref()});
 let id=0;const reqs=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);const x=reqs.get(m.id);if(x){reqs.delete(m.id);clearTimeout(x.timer);m.error?x.reject(Error(m.error.message)):x.resolve(m.result)}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{reqs.delete(n);reject(Error('CDP '+method))},6000);reqs.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))});
 const js=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});
 await send('Page.navigate',{url:app.base+'/cli-operation-preview.html'});
 await until(()=>js('document.querySelectorAll("#selection-list input").length===2'));
 assert(await js('document.querySelector("#prepare").disabled'));
 assert.equal((await app.call('export-prepare',{})).status,409);
 assert(await js('document.documentElement.scrollWidth<=document.documentElement.clientWidth+2'));
 await js('document.querySelectorAll("#selection-list input").forEach(x=>x.click());true');
 await until(()=>js('!document.querySelector("#prepare").disabled'));
 await js('document.querySelector("#prepare").click();true');
 await until(()=>js('!document.querySelector("#confirm").disabled'));
 assert(await js('[...document.querySelectorAll("#selection-list input")].every(x=>x.checked&&x.disabled)'));
 assert.equal(op,0);assert.equal(imp,0);assert.equal(count(),0);
 await js('document.querySelector("#confirm").click();true');
 const terminal=await until(async()=>{const s=(await app.call('state')).json;return s.snapshot?.status==='done'&&s.snapshot});
 assert.equal(op,1);assert.equal(imp,1);assert.equal(count(),1);
 assert(terminal.events.some(x=>x.kind==='terminal'&&x.providerConfirmation==='success'));
 const output=await exportReady(app);
 assert.equal(output.binding.manifestSha256,approvedDigest);
 assert.equal(exp,0);const outPath=path.join(app.root,output.filename),qPath=outPath.replace('cs-export-','cs-output-');
 assert(!fs.existsSync(outPath));assert(fs.existsSync(qPath));
 assert.equal((await app.call('export-confirm',{challenge:'bad'})).status,409);
 await until(()=>js('!document.querySelector("#export-prepare").disabled'));
 assert(await js('document.querySelector("#export-spec").textContent.includes("'+approvedDigest+'")'));
 await js('document.querySelector("#export-prepare").click();true');
 await until(()=>js('!document.querySelector("#export-confirm").disabled'));
 assert.equal(exp,0);assert(!fs.existsSync(outPath));
 await js('document.querySelector("#export-confirm").click();true');
 await until(async()=> (await app.call('state')).json.export.phase==='exported');
 assert.equal(exp,1);assert.equal(fs.readFileSync(outPath,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');assert(!fs.existsSync(qPath));
 assert.equal((await app.call('export-prepare',{})).status,409);
 assert.equal(count(),1);
 assert.equal(fs.readFileSync(path.join(app.root,'selected','sample-a.txt'),'utf8'),'CS_SYNTHETIC_IMPORT_V1\nAlpha\r\n');
 assert.equal(fs.readFileSync(path.join(app.root,'selected','nested','sample-b.md'),'utf8'),'CS_SYNTHETIC_IMPORT_V1\n# Bravo\n');
 assert.equal(fs.readFileSync(path.join(app.root,'fixture-private.txt'),'utf8'),'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n');
 await until(()=>js('document.querySelector(".cli-public-state")?.dataset.state==="done"'));
 async function finished(confirmExport,clock=()=>performance.now()){
  const h=await host(async()=>true,async()=>true,clock,confirmExport);
  const p=await h.call('prepare',{selected:['alpha']});
  assert.equal((await h.call('confirm',{challenge:p.json.challenge})).status,200);
  const info=await exportReady(h),target=path.join(h.root,info.filename);
  const prepared=await h.call('export-prepare',{});assert.equal(prepared.status,200);
  return{h,target,challenge:prepared.json.challenge,info};
 }
 const cancel=await host(async()=>true,async()=>true,()=>performance.now(),async()=>{throw Error('cancelled export must not confirm')});
 const cp=await cancel.call('prepare',{selected:['alpha']});
 assert.equal((await cancel.call('confirm',{challenge:cp.json.challenge})).status,200);
 await until(async()=>{const s=(await cancel.call('state')).json;return s.snapshot?.status==='running'&&s.snapshot.events.some(x=>x.kind==='tool'&&x.state==='start')});
 assert.equal((await cancel.call('cancel',{})).json.snapshot.status,'cancelled_local');
 assert.equal((await cancel.call('export-prepare',{})).status,409);
 await until(async()=> (await cancel.call('state')).json.export.phase==='revoked');
 assert(!fs.readdirSync(cancel.root).some(x=>x.startsWith('cs-output-')||x.startsWith('cs-export-')));
 const no=await finished(async()=>false);
 assert.equal((await no.h.call('export-confirm',{challenge:no.challenge})).status,409);assert(!fs.existsSync(no.target));
 await no.h.call('revoke',{});assert(!fs.existsSync(no.target.replace('cs-export-','cs-output-')));
 const collision=await finished(async spec=>{fs.writeFileSync(path.join(spec.root,spec.filename),'EXISTING',{flag:'wx'});return true});
 assert.equal((await collision.h.call('export-confirm',{challenge:collision.challenge})).status,409);
 assert.equal(fs.readFileSync(collision.target,'utf8'),'EXISTING');
 const driftExport=await finished(async spec=>{const f=path.join(spec.root,'selected','sample-a.txt'),bytes=fs.readFileSync(f);fs.renameSync(f,f+'.old');fs.writeFileSync(f,bytes,{flag:'wx'});return true});
 assert.equal((await driftExport.h.call('export-confirm',{challenge:driftExport.challenge})).status,409);assert(!fs.existsSync(driftExport.target));
 let expClock=1000,lateCalls=0;
 const tooLate=await finished(async()=>{lateCalls++;return true},()=>expClock);
 expClock+=120001;
 assert.equal((await tooLate.h.call('export-confirm',{challenge:tooLate.challenge})).status,409);assert.equal(lateCalls,0);assert(!fs.existsSync(tooLate.target));
 let inExport=false;
 const revExport=await finished(async(_spec,{signal})=>{inExport=true;return new Promise(r=>signal.addEventListener('abort',()=>r(true),{once:true}))});
 const exportWait=revExport.h.call('export-confirm',{challenge:revExport.challenge});
 await until(async()=>inExport&&(await revExport.h.call('state')).json.export.phase==='confirming');
 await revExport.h.call('revoke',{});assert.equal((await exportWait).status,409);assert(!fs.existsSync(revExport.target));
 let locked=null;
 const pending=await finished(async spec=>{locked=fs.openSync(path.join(spec.root,spec.filename.replace('cs-export-','cs-output-')),'r');return true});
 try{
  const result=await pending.h.call('export-confirm',{challenge:pending.challenge});assert.equal(result.status,200);assert.equal(result.json.export.phase,'exported_cleanup_pending');
  assert.equal(fs.readFileSync(pending.target,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');
  assert.equal((await pending.h.call('export-prepare',{})).status,409);
 }finally{if(locked!==null)fs.closeSync(locked)}
 const cleaned=await pending.h.call('revoke',{});assert.equal(cleaned.json.export.phase,'revoked');assert(!fs.existsSync(pending.target.replace('cs-export-','cs-output-')));
 assert.equal(fs.readFileSync(pending.target,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');
 await Promise.race([send('Browser.close').catch(()=>{}),delay(300)]);ws.close();ws=null;
 console.log('PASS actual Chrome selection and independent bound export, exact native proof, three consent gates with QA injection, no extra job or original write; deny/expiry/revoke/drift/collision/cleanup');
}finally{
 if(ws)ws.close();
 if(chrome&&chrome.exitCode===null&&chrome.signalCode===null){const done=new Promise(r=>chrome.once('close',r));try{chrome.kill()}catch{};await Promise.race([done,delay(3000)])}
 for(const {h,root} of servers){await h.close();assert(!fs.readdirSync(root).some(x=>x.startsWith('cs-os-job-')||x.startsWith('cs-output-')))}
 db.close();await delay(500);
 const actual=fs.realpathSync.native(box);
 if(path.dirname(actual)!==temp||!path.basename(actual).startsWith('cs-operation-preview-import-test-'))throw Error('Unsafe fixture path');
 fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
