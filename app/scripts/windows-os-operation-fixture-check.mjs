/** Real Windows fixture: pinned executable, staged synthetic bytes, exact pipe and cancellation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
const parent=fs.realpathSync.native(process.argv[2]||'');
const helper=fs.realpathSync.native(process.argv[3]||'');
assert.equal(process.platform,'win32');
assert.equal(path.basename(helper),'ContentStudio.exe');
const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-'));
const workspace=path.join(box,'workspace');fs.mkdirSync(workspace);
const input=path.join(workspace,'fixture-input.txt'),privateFile=path.join(workspace,'fixture-private.txt');
const approved='CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',secret='CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n';
fs.writeFileSync(input,approved,{flag:'wx'});fs.writeFileSync(privateFile,secret,{flag:'wx'});
process.env.CS_SECRET_CANARY='synthetic parent only';
let cleanupSafe=true;
function run({cancel=false,nonce=null,timeoutMs=30000}={}){
 return new Promise((resolve,reject)=>{
   const sys=process.env.SystemRoot||'C:\\Windows';
   const home=workspace; const drive=path.parse(home).root.slice(0,2);
   const env={SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),
      HOMEDRIVE:drive,HOMEPATH:home.slice(2),USERPROFILE:home,TEMP:home,TMP:home,
      PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
   const child=spawn(helper,['--run-cli-os-operation-fixture',workspace,...(nonce?[nonce]:[])],{cwd:workspace,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
   let out='',err='',sent=false;
   let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.stdin.end()},timeoutMs);
   const watchdog=setTimeout(()=>{cleanupSafe=false;reject(Error('Fixture closure unconfirmed; preserve exact scratch'))},timeoutMs+12000);
   child.stdin.on('error',()=>{});
   child.stdout.on('data',b=>{out+=b.toString('utf8');if(cancel&&!sent&&out.includes('step_update')){sent=true;child.stdin.end('cancel\n');}});
   child.stderr.on('data',b=>err+=b.toString('utf8'));
   child.once('error',e=>{if(!child.pid){clearTimeout(timer);clearTimeout(watchdog);reject(e)}});
   child.once('close',code=>{clearTimeout(timer);clearTimeout(watchdog);if(timedOut)reject(Error('Fixture deadline; child joined'));else resolve({code,out,err,sent})});
 });
}
const clean=()=>{assert.equal(fs.readFileSync(privateFile,'utf8'),secret);assert(!fs.readdirSync(workspace).some(x=>x.startsWith('cs-os-job-')));};
try{
 const good=await run();console.log('native fixture terminal',good.code,good.err);
 assert.equal(good.code,0);const events=good.out.trim().split('\n').map(JSON.parse);
 assert.equal(events[0].event,'init');assert.equal(events.at(-1).event,'result');assert.equal(events.at(-1).result.response,'这是固定合成回答。没有调用真实模型。');
 assert(events.some(x=>x.step_update?.text_delta));assert(good.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));assert(!good.out.includes('SYNTHETIC_PRIVATE'));
 clean();
 const cancelNonce=randomBytes(16).toString('hex');
 const stopped=await run({cancel:true,nonce:cancelNonce});console.log('cancel fixture terminal',stopped.code,stopped.err);
 assert(stopped.sent);assert.notEqual(stopped.code,0);assert(!stopped.out.includes('"event":"result"'));assert(stopped.err.includes('CS_OS_FIXTURE_CANCELLED_AND_JOINED'));assert(stopped.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));clean();
 assert(!fs.existsSync(path.join(workspace,'cs-output-'+cancelNonce+'.txt')));
 await assert.rejects(run({timeoutMs:100}),/deadline; child joined/);clean();
 const nonce=randomBytes(16).toString('hex'), output=path.join(workspace,'cs-output-'+nonce+'.txt'),target=path.join(workspace,'cs-export-'+nonce+'.txt');
 const received=await run({nonce});assert.equal(received.code,0);assert.equal(fs.readFileSync(output,'utf8'),'SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n');assert(!fs.existsSync(target));
 const nativeExport=(n)=>spawnSync(helper,['--export-cli-os-operation-fixture',workspace,n],{cwd:workspace,windowsHide:true,shell:false,stdio:'ignore',timeout:5000}).status;
 const extra=path.join(workspace,'result-hardlink.txt');fs.linkSync(output,extra);
 assert.notEqual(nativeExport(nonce),0);assert(!fs.existsSync(target));fs.unlinkSync(extra);
 const original=fs.readFileSync(output);fs.writeFileSync(output,'changed synthetic output');
 assert.notEqual(nativeExport(nonce),0);assert(!fs.existsSync(target));fs.writeFileSync(output,original);
 assert.notEqual(nativeExport('..'),0);
 // Direct lower-level synthetic fixture verification, NOT user consent.
 assert.equal(nativeExport(nonce),0);assert(fs.readFileSync(target).equals(original));
 assert.notEqual(nativeExport(nonce),0);assert(fs.readFileSync(target).equals(original));
 clean();
 const alias=path.join(workspace,'alias.txt');fs.linkSync(input,alias);
 const linked=await run();assert.notEqual(linked.code,0);assert(!linked.out.includes('"event":"init"'));assert(!linked.err.includes('PROFILE_REMOVED'));fs.unlinkSync(alias);clean();
 fs.writeFileSync(input,'different');
 const changed=await run();assert.notEqual(changed.code,0);assert(!changed.out.includes('"event":"init"'));clean();
 console.log('PASS actual Windows fixed AppContainer pipe, private canary, cancellation, hardlink and input drift rejection');
}finally{
 if(!cleanupSafe)throw Error('Child closure unconfirmed; scratch retained');
 const actual=fs.realpathSync.native(box);
 assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-'));
 fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
