/**
 * Real FFmpeg + isolated browser/API. Fake native Drive CLI and fake pronunciation guard.
 * All inputs are synthetic; nothing touches Google, models or user projects.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const box=fs.mkdtempSync(path.join(os.tmpdir(),'contentstudio-colab-preview-'));
const data=path.join(box,'data'),vault=path.join(box,'vault');
const pyHome=process.env.COLAB_QA_PYTHON_HOME;
if(!pyHome)throw Error('Set COLAB_QA_PYTHON_HOME to a local Python venv');
fs.mkdirSync(vault,{recursive:true});
fs.mkdirSync(path.join(vault,'gate'),{recursive:true});
fs.writeFileSync(path.join(vault,'gate','tts_pronunciation_guard.py'),'AUTO_TTS_RULES=[]\nPOLYPHONE_TRAPS=[]\ndef normalize_for_tts(text): return text, []\n');
fs.symlinkSync(pyHome,path.join(vault,'.venv'),'junction');
const ff=(args)=>{let r=spawnSync('ffmpeg',['-hide_banner','-loglevel','error',...args],{windowsHide:true,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
const projectA=path.join(vault,'projects','qa-a'),projectB=path.join(vault,'projects','qa-b');
for(const [dir,color,slug] of [[projectA,'blue','qa-a'],[projectB,'green','qa-b']]){
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify({episodeId:slug,title:slug,status:'draft'}));
 fs.writeFileSync(path.join(dir,'script.md'),'# QA\n\n1. Alpha fixture\n');
 ff(['-f','lavfi','-i','color=c='+color+':s=320x180:r=25','-t','6','-c:v','libx264','-pix_fmt','yuv420p',path.join(dir,slug+'-16x9.mp4')]);
}
const a=path.join(projectA,'qa-a-16x9.mp4'),b=path.join(projectB,'qa-b-16x9.mp4');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),hashA=hash(a),hashB=hash(b);
const audioFixture=path.join(vault,'fixture.wav');
ff(['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','2','-c:a','pcm_s16le',audioFixture]);
fs.mkdirSync(path.join(vault,'vault','voices'),{recursive:true});
fs.copyFileSync(audioFixture,path.join(vault,'vault','voices','qa.wav'));
fs.writeFileSync(path.join(vault,'vault','voices','voices.json'),JSON.stringify({voices:[{id:'qa',name:'QA voice',file:'qa.wav',is_default:true}]}));
fs.mkdirSync(path.join(vault,'cloud-studio','local-assets'),{recursive:true});
fs.mkdirSync(path.join(vault,'cloud-studio','jobs'),{recursive:true});
fs.writeFileSync(path.join(vault,'cloud-studio','local-assets','drive_manifest.json'),JSON.stringify({dirs:{jobs:'QA_FAKE_JOBS',out_audio:'QA_FAKE_AUDIO'},files:{'jobs/current_job.json':'QA_FAKE_CURRENT','notebooks/AI_Studio_Runner.ipynb':'QA_FAKE_NB'}}));
const fakeExe=path.join(box,'gdrive.exe');fs.copyFileSync(process.execPath,fakeExe);
fs.writeFileSync(path.join(vault,'auth'),"console.log(JSON.stringify({authenticated:true}));");
fs.writeFileSync(path.join(vault,'mutate'),"console.log(JSON.stringify({ok:true}));");
fs.writeFileSync(path.join(vault,'readonly'),`const fs=require('node:fs');fs.appendFileSync('qa-read-count','1');
const args=process.argv.slice(2);
if(args[0]==='ls'){const job=JSON.parse(fs.readFileSync('cloud-studio/jobs/current_job.json','utf8'));console.log(JSON.stringify([{id:'qa-wav',name:job.job_id+'.wav'}]));}
else if(args[0]==='download'&&args[1]==='qa-wav'){fs.copyFileSync('fixture.wav',args[args.indexOf('--out')+1]);console.log('{}');}
else process.exit(1);`);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});});
const port=await freePort(), cdpPort=await freePort(), base='http://127.0.0.1:'+port, cdp='http://127.0.0.1:'+cdpPort;
const env={...process.env,DATA_DIR:data,DB_PATH:path.join(data,'qa.db'),PORT:String(port),VIDEO_STUDIO_ROOT:vault,MP_BRIDGE_URL:'http://127.0.0.1:1',MEDIA_BRIDGE_URL:'http://127.0.0.1:1',CONTENTSTUDIO_GDRIVE_EXE:fakeExe,AUTH_USER:'',AUTH_PASS:''};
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


 const post=(p,body)=>fetch(base+'/api'+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const counts=()=>fs.existsSync(path.join(vault,'qa-read-count'))?fs.readFileSync(path.join(vault,'qa-read-count'),'utf8').length:0;
 // Generate actual bound job with the same synthetic script as the project.
 const prep=await post('/video-assets/tts/prepare-job',{projectSlug:'qa-a',episodeId:'qa-a',voiceId:'qa',scriptText:'1. Alpha fixture',syncDrive:false});
 assert.equal(prep.status,200,JSON.stringify(await prep.clone().json()));
 const job=await prep.json();assert.equal(job.binding.projectSlug,'qa-a');
 const cross=await post('/video-assets/colab/pull',{jobId:job.jobId,projectSlug:'qa-b',remix:true});assert.equal(cross.status,409);assert.equal(counts(),0);
 const legacy=await post('/video-assets/colab/pull',{jobId:'legacy-qa',projectSlug:'qa-a',remix:true});assert.equal(legacy.status,409);assert.equal(counts(),0);
 const pfile=path.join(projectA,'project.json'), original=fs.readFileSync(pfile,'utf8');
 fs.writeFileSync(pfile,JSON.stringify({episodeId:'qa-a',title:'qa-a',status:'published'}));
 const published=await post('/video-assets/colab/pull',{jobId:job.jobId,projectSlug:'qa-a',remix:true});assert.equal(published.status,409);assert.equal(counts(),0);
 fs.writeFileSync(pfile,original);
 const script=path.join(projectA,'script.md'),orig=fs.readFileSync(script,'utf8');
 fs.writeFileSync(script,orig+'\nChanged');
 const stale=await post('/video-assets/colab/pull',{jobId:job.jobId,projectSlug:'qa-a',remix:true});assert.equal(stale.status,409);assert.equal(counts(),0);
 fs.writeFileSync(script,orig);
 const listen=await post('/video-assets/colab/pull',{jobId:job.jobId,projectSlug:'qa-a',remix:false});assert.equal(listen.status,200,JSON.stringify(await listen.clone().json()));
 const preview=await post('/video-assets/colab/pull',{jobId:job.jobId,projectSlug:'qa-a',remix:true});
 assert.equal(preview.status,200,JSON.stringify(await preview.clone().json()));
 const result=await preview.json();assert.ok(result.previewUrl);const output=path.join(vault,result.remixedMp4);
 assert.ok(output.includes('previews'));assert.notEqual(output,a);
 const r=spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=duration,nb_frames','-of','json',output],{encoding:'utf8',windowsHide:true});
 assert.equal(r.status,0);const info=JSON.parse(r.stdout).streams[0];assert.equal(Number(info.duration),6);assert.equal(Number(info.nb_frames),150);
 assert.equal(hash(a),hashA);assert.equal(hash(b),hashB);
 console.log('PASS bound job, legacy/cross-project/published/stale rejection before Drive, 2s audio produces six-second 150-frame preview, both original hashes unchanged');
 // Actual browser selects bound project A, then switches B. No stale pull POST.
 await send('Page.navigate',{url:base+'/#/videos'});
 await until(()=>ev("!!document.querySelector('[data-detail=qa-a]')"),'project A');
 await click('[data-detail=qa-a]');await until(()=>ev("!!document.querySelector('#pd-to-colab')"),'A detail');
 await click('#pd-to-colab');
 await until(()=>ev("document.querySelector('#tts-proj')?.value==='qa-a' && document.querySelector('#tts-input')?.value.includes('Alpha fixture')"),'A prefill');
 await ev("(()=>{const el=document.querySelector('#tts-proj');el.value='qa-b';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await until(()=>ev("document.querySelector('#tts-proj')?.value==='qa-b' && document.querySelector('#tts-ep')?.value==='qa-b'"),'B selection');
 await click('#colab-remix-btn');await sleep(300);
 assert.equal(requests.some(r=>r.method==='POST'&&r.url.endsWith('/colab/pull')),false);
 assert.equal(hash(a),hashA);assert.equal(hash(b),hashB);
 console.log('PASS actual browser switching project clears old task; no stale preview request');
}finally{
 if(closeBrowser){try{await closeBrowser();}catch{}}
 ws?.close();if(chrome?.exitCode===null){await Promise.race([new Promise(r=>chrome.once('exit',r)),sleep(2000)]);if(chrome.exitCode===null)chrome.kill();}
 server?.kill();db.close();console.log('Isolated test directory:',box);
}
