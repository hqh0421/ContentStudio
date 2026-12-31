/** Isolated regression: real HTTP, SQLite, and Chromium UI. No real data or model calls. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'contentstudio-chat-history-'));
const data = path.join(box, 'data');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const port = s.address().port; s.close(() => resolve(port));
  });
});
const port = await freePort(), cdpPort = await freePort();
const base = 'http://127.0.0.1:' + port;
const cdp = 'http://127.0.0.1:' + cdpPort;
const browser = process.env.CHAT_TEST_BROWSER || (process.platform === 'win32' ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : 'chromium');
const env = { ...process.env, DATA_DIR: data, DB_PATH: path.join(data, 'contentstudio.db'), PORT: String(port),
  VIDEO_STUDIO_ROOT: path.join(box, 'vault'), MP_BRIDGE_URL: 'http://127.0.0.1:1', MEDIA_BRIDGE_URL: 'http://127.0.0.1:1', AUTH_USER: '', AUTH_PASS: '' };
for (const key of Object.keys(env)) if (/^(GLM_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|LLM_API_KEY|WECHAT_APPID|WECHAT_APPSECRET)$/.test(key)) delete env[key];
Object.assign(process.env, { DATA_DIR: data, DB_PATH: env.DB_PATH, VIDEO_STUDIO_ROOT: env.VIDEO_STUDIO_ROOT });
const { db, setSetting } = await import('../lib/db.js');
const now = new Date(), today = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
for (const key of ['sync.auto_last_date','discover.auto_last_date','media.sweep_last_date']) setSetting(key,today);
for (const key of ['sync.auto_time','discover.auto_time']) setSetting(key,'23:59');
const add = db.prepare("INSERT INTO conversations(account_id,title) VALUES('main',?)");
const msg = db.prepare("INSERT INTO messages(conversation_id,role,kind,content,payload_json) VALUES(?,'brain','cli_run',?,?)");
let ids = [];
for (let i=0; i<25; i++) {
  const id = Number(add.run('QA conversation '+i).lastInsertRowid); ids.push(id); msg.run(id,'synthetic',null);
}
const active = ids.at(-1), inactive = ids[0];
let server, chrome, ws, closeBrowser;
const request = async (p, options) => { const r=await fetch(base+'/api'+p, options); return {status:r.status, data:await r.json()}; };
const until = async (fn, label, ms=15000) => { const end=Date.now()+ms; while(Date.now()<end){try{if(await fn())return;}catch{} await sleep(150);} throw new Error('timeout: '+label); };
const pass = t => console.log('PASS '+t);
try {
  server = spawn(process.execPath,['server.js'],{cwd:app,env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  await until(async()=> (await request('/health')).data.ok,'server');
  assert.equal((await request('/brain/conversations')).data.items.length,25);
  const lockedTask=ids[1], lockedCli=ids[2];
  db.prepare("INSERT INTO tasks(agent,kind,title,input_json,status,conversation_id) VALUES('qa','qa','synthetic','{}','running',?)").run(lockedTask);
  db.prepare("INSERT INTO runner_jobs(id,prompt,status) VALUES('qa-chat-history','synthetic','running')").run();
  msg.run(lockedCli,'synthetic',JSON.stringify({runner_job_id:'qa-chat-history',status:'running'}));
  for(const id of [lockedTask, lockedCli]) {
    assert.equal((await request('/brain/conversations/'+id,{method:'DELETE'})).status,409);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations WHERE id=?').get(id).n,1);
  }
  db.prepare("UPDATE tasks SET status='awaiting_confirmation' WHERE conversation_id=?").run(lockedTask);
  assert.equal((await request('/brain/conversations/'+lockedTask,{method:'DELETE'})).status,409);
  assert.equal((await request('/brain/conversations/9999999',{method:'DELETE'})).status,404);
  pass('HTTP 409 running task and CLI; 404 missing');
  chrome=spawn(browser,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--remote-debugging-port='+cdpPort,'--remote-debugging-address=127.0.0.1','--user-data-dir='+path.join(box,'browser'),'--window-size=1280,760','about:blank'],{windowsHide:true,stdio:'ignore'});
  let target;
  await until(async()=>{const x=await fetch(cdp+'/json/list').then(r=>r.json()); target=x.find(t=>t.type==='page'); return !!target;},'headless browser');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve; ws.onerror=reject;});
  let seq=0; const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data); if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
  const send=(method,params={})=>new Promise(resolve=>{let id=++seq;pending.set(id,resolve);ws.send(JSON.stringify({id,method,params}));});
  closeBrowser=()=>Promise.race([send('Browser.close'),sleep(1200)]);
  const ev=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}); if(r.error||r.result?.exceptionDetails)throw new Error(JSON.stringify(r.error||r.result.exceptionDetails));return r.result.result.value;};
  const click=async selector=>assert.equal(await ev(`(()=>{const n=document.querySelector(${JSON.stringify(selector)}); if(!n)return false; n.click(); return true})()`),true,selector);
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:760,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base+'/#/chat'});
  await until(()=>ev("!!document.querySelector('#chat-drawer-toggle')"),'chat');
  await click('#chat-drawer-toggle');
  await until(()=>ev("document.querySelector('.chat-drawer-body').getBoundingClientRect().width > 250 && document.querySelector('.chat-drawer-body').scrollHeight > document.querySelector('.chat-drawer-body').clientHeight"),'desktop overflow');
  const metrics=()=>ev("(()=>{const d=document.querySelector('.chat-drawer-body'),b=d.getBoundingClientRect(),t=document.querySelector('#rail-budget').getBoundingClientRect(); return {height:d.clientHeight,scroll:d.scrollHeight,top:d.scrollTop,bottom:b.bottom,budgetBottom:t.bottom,win:innerHeight}})()");
  let m=await metrics(); assert.ok(m.height>0 && m.scroll>m.height && m.bottom<=m.win+1);
  const boxRect=await ev("(()=>{const r=document.querySelector('.chat-drawer-body').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  console.log('desktop metrics',m,'wheel point',boxRect);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',...boxRect});
  await send('Input.dispatchMouseEvent',{type:'mouseWheel',...boxRect,deltaX:0,deltaY:850});
  await until(()=>ev("document.querySelector('.chat-drawer-body').scrollTop > 0"),'real wheel');
  await ev("document.querySelector('.chat-drawer-body').scrollTop=1e6");
  m=await metrics(); assert.ok(m.budgetBottom<=m.bottom+2,'bottom budget visible');
  pass('desktop independent wheel scroll to budget');
  await ev("document.querySelector('.chat-drawer-body').scrollTop=160");
  await click('[data-conv-delete="'+inactive+'"]');
  await click('.modal-backdrop [data-close]');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM conversations WHERE id=?').get(inactive).n,1);
  pass('cancel leaves history intact');
  await click('[data-conv-delete="'+inactive+'"]');
  await click('.modal-backdrop [data-ok]');
  await until(()=>ev(`!document.querySelector('[data-conv-delete="${inactive}"]')`),'inactive deletion');
  assert.equal(await ev("Number(localStorage.getItem('cs.chat.conversation_id'))"),active);
  assert.ok((await metrics()).top>0,'scroll preserved');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id=?').get(inactive).n,0);
  pass('inactive deletion and scroll preserved');
  await click('[data-conv-delete="'+active+'"]');
  await click('.modal-backdrop [data-ok]');
  await until(()=>ev(`!document.querySelector('[data-conv-delete="${active}"]')`),'active deletion');
  assert.notEqual(await ev("Number(localStorage.getItem('cs.chat.conversation_id'))"),active);
  pass('active deletion selects surviving conversation');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:700,deviceScaleFactor:1,mobile:false});
  await until(async()=>{const x=await metrics();return x.height>0 && x.bottom<=x.win+1 && x.scroll>x.height;},'mobile overflow');
  await ev("document.querySelector('.chat-drawer-body').scrollTop=1e6");
  m=await metrics(); assert.ok(m.budgetBottom<=m.bottom+2);
  pass('narrow viewport reaches final section');
  db.prepare("UPDATE tasks SET status='done' WHERE conversation_id=?").run(lockedTask);
  db.prepare("UPDATE runner_jobs SET status='done' WHERE id='qa-chat-history'").run();
  for (const {id} of db.prepare('SELECT id FROM conversations').all()) assert.equal((await request('/brain/conversations/'+id,{method:'DELETE'})).status,200);
  const fresh=await request('/brain/messages');
  assert.equal(fresh.status,200); assert.deepEqual(fresh.data.items,[]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks WHERE conversation_id=?').get(lockedTask).n,1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM runner_jobs WHERE id='qa-chat-history'").get().n,1);
  pass('last conversation falls back to empty; task and CLI records retained');
} finally {
  if (closeBrowser) { try { await closeBrowser(); } catch {} }
  ws?.close();
  if (chrome?.exitCode === null) { await Promise.race([new Promise(r => chrome.once('exit',r)), sleep(2000)]); if (chrome.exitCode === null) chrome.kill(); }
  server?.kill(); db.close();
  console.log('Isolated test directory:', box);
}
