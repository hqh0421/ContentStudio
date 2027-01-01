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
async function host(confirmNative=async()=>true,confirmImportNative=async()=>true,now=()=>performance.now()){
 const dir=fs.mkdtempSync(path.join(box,'cs-operation-preview-import-')),root=path.join(dir,'workspace');fs.mkdirSync(root);
 const h=createSyntheticOperationHttp({db,workspace:root,sandboxHelper:helper,selectedImport:true,confirmNative,confirmImportNative,now});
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
 let op=0,imp=0;
 const app=await host(async spec=>{op++;assert(spec.request.prompt.includes('Selected synthetic manifest SHA-256:'));return true},async spec=>{imp++;assert.equal(spec.manifest.length,2);assert.equal(spec.proofs.length,2);assert.equal(spec.root,app.root);return true});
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
 assert.equal((await app.call('state')).json.export,null);
 assert.equal((await app.call('export-prepare',{})).status,409);
 assert.equal(fs.readFileSync(path.join(app.root,'selected','sample-a.txt'),'utf8'),'CS_SYNTHETIC_IMPORT_V1\nAlpha\r\n');
 assert.equal(fs.readFileSync(path.join(app.root,'selected','nested','sample-b.md'),'utf8'),'CS_SYNTHETIC_IMPORT_V1\n# Bravo\n');
 assert.equal(fs.readFileSync(path.join(app.root,'fixture-private.txt'),'utf8'),'CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n');
 await until(()=>js('document.querySelector(".cli-public-state")?.dataset.state==="done"'));
 await Promise.race([send('Browser.close').catch(()=>{}),delay(300)]);ws.close();ws=null;
 console.log('PASS actual Chrome selection, exact native proof, two consent gates with QA injection, one AppContainer job, no original write, deny/expiry/revoke/drift');
}finally{
 if(ws)ws.close();
 if(chrome&&chrome.exitCode===null&&chrome.signalCode===null){const done=new Promise(r=>chrome.once('close',r));try{chrome.kill()}catch{};await Promise.race([done,delay(3000)])}
 for(const {h,root} of servers){await h.close();assert(!fs.readdirSync(root).some(x=>x.startsWith('cs-os-job-')||x.startsWith('cs-output-')))}
 db.close();await delay(500);
 const actual=fs.realpathSync.native(box);
 if(path.dirname(actual)!==temp||!path.basename(actual).startsWith('cs-operation-preview-import-test-'))throw Error('Unsafe fixture path');
 fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
