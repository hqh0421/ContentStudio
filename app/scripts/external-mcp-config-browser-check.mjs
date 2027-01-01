/** Real Chrome narrow viewport, static non-secret config form; no UI route can
 * issue real or synthetic authorization. Generated config exercised by SDK discovery. */
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
import http from 'node:http';import net from 'node:net';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),install=path.dirname(app),base=fs.realpathSync.native(os.tmpdir());
const root=fs.mkdtempSync(path.join(base,'cs-external-mcp-preview-')),profile=fs.mkdtempSync(path.join(base,'cs-external-mcp-chrome-'));
const chromePath=process.env.CS_PREVIEW_CHROME;assert(chromePath&&fs.existsSync(chromePath));
const files={'/external-mcp-preview.html':'text/html; charset=utf-8','/external-mcp-preview.css':'text/css; charset=utf-8','/external-mcp-preview.js':'text/javascript; charset=utf-8'};
const server=http.createServer((req,res)=>{if(req.method!=='GET'||!files[req.url]){res.writeHead(404);return res.end();}res.writeHead(200,{'Content-Type':files[req.url],'Cache-Control':'no-store'});res.end(fs.readFileSync(path.join(app,'public',req.url.slice(1))));});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=10000)=>{const end=Date.now()+ms;while(Date.now()<end){try{const v=await fn();if(v)return v;}catch{}await sleep(80);}throw Error('Timeout');};
let chrome,ws,c;
try{
 await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));
 const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 chrome=spawn(chromePath,['--headless=new','--disable-background-networking','--disable-component-update','--disable-extensions','--disable-sync','--no-first-run','--no-default-browser-check','--disable-gpu','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port,'about:blank'],{windowsHide:true,stdio:'ignore'});
 const target=await until(async()=>(await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json())).find(t=>t.type==='page'));
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;setTimeout(()=>j(Error('CDP open timeout')),4000).unref()});
 let id=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout'));},6000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});
 const run=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 await send('Page.enable');await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});
 await send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/external-mcp-preview.html'});
 await until(()=>run('document.readyState==="complete"&&Boolean(document.querySelector("#generate"))'));
 const dim=await run('({w:document.documentElement.clientWidth,s:document.documentElement.scrollWidth})');assert(dim.s<=dim.w+2,JSON.stringify(dim));
 await run('document.querySelector("#install").value='+JSON.stringify(install)+';document.querySelector("#root").value='+JSON.stringify(root)+';document.querySelector("[value=wechat]").checked=false;document.querySelector("#generate").click()');
 await until(()=>run('document.querySelector("#error").textContent.length>0'));
 assert(await run('document.querySelector("#result").hidden'));
 await run('document.querySelector("[value=wechat]").checked=true;document.querySelector("[value=douyin]").checked=true;document.querySelector("#ttl").value="60000";document.querySelector("#calls").value="1";document.querySelector("#generate").click()');
 await until(()=>run('!document.querySelector("#result").hidden'));
 const config=JSON.parse(await run('document.querySelector("#output").value'));const x=config.mcpServers.contentstudio_preview;
 assert.equal(x.command,path.join(install,'runtime','node.exe'));assert.deepEqual(x.args,[path.join(app,'scripts','contentstudio-external-preview.mjs'),'--data-root',root,'--platforms','wechat,douyin','--ttl-ms','60000','--max-calls','1']);
 assert(!('env'in x));assert(!/ticket|grant|token/i.test(JSON.stringify(config)));
 c=new Client({name:'browser-config-fixture',version:'1.0.0'});await c.connect(new StdioClientTransport({command:x.command,args:x.args,cwd:app}));
 assert.deepEqual((await c.listTools()).tools.map(t=>t.name),['ops_read_summary']);assert.equal(fs.readdirSync(root).length,0);
 assert.equal((await fetch('http://127.0.0.1:'+server.address().port+'/ops/external-pair',{method:'POST'})).status,404);
 await send('Browser.close').catch(()=>{});console.log('PASS Chrome 390px platform/expiry/budget selection and real official MCP SDK discovery using generated non-secret config; no host, no DB, no dialog.');
}finally{
 await c?.close().catch(()=>{});ws?.close();if(chrome&&chrome.exitCode===null){chrome.kill();await until(()=>chrome.exitCode!==null||chrome.signalCode!==null).catch(()=>{});}
 await new Promise(r=>server.close(r));
 for(const p of [root,profile]){const actual=fs.realpathSync.native(p);if(path.dirname(actual)!==base||!/^cs-external-mcp-(preview|chrome)-/.test(path.basename(actual)))throw Error('Bad QA cleanup scope');fs.rmSync(actual,{recursive:true,force:true});}
}
