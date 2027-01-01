/** Real Windows fixture: pinned executable, staged synthetic bytes, exact pipe and cancellation. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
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
function run({cancel=false}={}){
 return new Promise((resolve,reject)=>{
   const sys=process.env.SystemRoot||'C:\\Windows';
   const home=workspace; const drive=path.parse(home).root.slice(0,2);
   const env={SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),
      HOMEDRIVE:drive,HOMEPATH:home.slice(2),USERPROFILE:home,TEMP:home,TMP:home,
      PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
   const child=spawn(helper,['--run-cli-os-operation-fixture',workspace],{cwd:workspace,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
   let out='',err='',sent=false;
   const timer=setTimeout(()=>{child.stdin.end();reject(Error('Fixture timed out'))},30000);
   child.stdin.on('error',()=>{});
   child.stdout.on('data',b=>{out+=b.toString('utf8');if(cancel&&!sent&&out.includes('step_update')){sent=true;child.stdin.end('cancel\n');}});
   child.stderr.on('data',b=>err+=b.toString('utf8'));
   child.once('error',e=>{clearTimeout(timer);reject(e)});
   child.once('close',code=>{clearTimeout(timer);resolve({code,out,err,sent})});
 });
}
const clean=()=>{assert.equal(fs.readFileSync(privateFile,'utf8'),secret);assert(!fs.readdirSync(workspace).some(x=>x.startsWith('cs-os-job-')));};
try{
 const good=await run();console.log('native fixture terminal',good.code,good.err);
 assert.equal(good.code,0);const events=good.out.trim().split('\n').map(JSON.parse);
 assert.equal(events[0].event,'init');assert.equal(events.at(-1).event,'result');assert.equal(events.at(-1).result.response,'这是固定合成回答。没有调用真实模型。');
 assert(events.some(x=>x.step_update?.text_delta));assert(good.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));assert(!good.out.includes('SYNTHETIC_PRIVATE'));
 clean();
 const stopped=await run({cancel:true});console.log('cancel fixture terminal',stopped.code,stopped.err);
 assert(stopped.sent);assert.notEqual(stopped.code,0);assert(!stopped.out.includes('"event":"result"'));assert(stopped.err.includes('CS_OS_FIXTURE_CANCELLED_AND_JOINED'));assert(stopped.err.includes('CS_OS_FIXTURE_PROFILE_REMOVED'));clean();
 const alias=path.join(workspace,'alias.txt');fs.linkSync(input,alias);
 const linked=await run();assert.notEqual(linked.code,0);assert(!linked.out.includes('"event":"init"'));assert(!linked.err.includes('PROFILE_REMOVED'));fs.unlinkSync(alias);clean();
 fs.writeFileSync(input,'different');
 const changed=await run();assert.notEqual(changed.code,0);assert(!changed.out.includes('"event":"init"'));clean();
 console.log('PASS actual Windows fixed AppContainer pipe, private canary, cancellation, hardlink and input drift rejection');
}finally{
 const actual=fs.realpathSync.native(box);
 assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('cs-operation-preview-'));
 fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));
}
