/** Actual Windows synthetic receipt recovery. No vendor, real account or user data. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync,fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const args=process.argv.slice(2);
function environment(root){
 const sys=process.env.SystemRoot||'C:\\Windows';
 return {SystemRoot:sys,WINDIR:sys,SYSTEMDRIVE:path.parse(sys).root.slice(0,2),
  HOMEDRIVE:path.parse(root).root.slice(0,2),HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
}
function start(helper,root,nonce,stdio=['pipe','pipe','pipe']){
 return spawn(helper,['--run-cli-os-operation-fixture',root,nonce],{cwd:root,env:environment(root),shell:false,windowsHide:true,stdio});
}
if(args[0]==='--intermediary'){
 const [,helper,root,nonce,errPath]=args;
 const err=fs.openSync(errPath,'wx');
 const child=start(helper,root,nonce,['pipe','pipe',err]);fs.closeSync(err);
 child.stdin.on('error',()=>{});
 let data='';
 child.stdout.on('data',b=>{data+=b.toString();if(data.includes('"event":"step_update"')&&process.connected){process.send('running');if(process.env.CS_RECEIPT_CONTROLLED==='1')child.stdin.end()}});
 child.once('close',code=>process.exit(code||0));
}else{
 assert.equal(process.platform,'win32');
 const parent=fs.realpathSync.native(args[0]),helper=fs.realpathSync.native(args[1]);
 const box=fs.mkdtempSync(path.join(parent,'cs-operation-preview-')),root=path.join(box,'workspace');
 fs.mkdirSync(root);
 const canary='CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n';
 fs.writeFileSync(path.join(root,'fixture-input.txt'),'CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n',{flag:'wx'});
 fs.writeFileSync(path.join(root,'fixture-private.txt'),canary,{flag:'wx'});
 const receipt=n=>path.join(root,'cs-run-receipt-'+n+'.txt'), output=n=>path.join(root,'cs-output-'+n+'.txt');
 const recover=(n)=>spawnSync(helper,['--recover-cli-os-quarantine-fixture',root,n],{cwd:root,env:environment(root),encoding:'utf8',shell:false,windowsHide:true,timeout:5000});
 const status=(n,expected)=>{const r=recover(n);assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),expected)};
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 function run(n){return new Promise((resolve,reject)=>{
  const c=start(helper,root,n);let out='',err='';
  c.stdin.on('error',()=>{});c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>err+=b);
  let timer=setTimeout(()=>{c.stdin.end();},25000);
  c.once('error',reject);c.once('close',code=>{clearTimeout(timer);resolve({code,out,err})});
 })}
 let safe=false;
 qa: try{
  const n=randomBytes(16).toString('hex'),r=await run(n);
  assert.equal(r.code,0,r.err);assert(r.err.includes('PROFILE_REMOVED'));
  assert(fs.readFileSync(receipt(n),'utf8').includes('\nretired\noutput|'));
  const bytes=fs.readFileSync(output(n)),saved=path.join(root,'saved-output.txt');
  // Same bytes in a different file object: must not be unlinked.
  fs.renameSync(output(n),saved);fs.writeFileSync(output(n),bytes,{flag:'wx'});
  assert.notEqual(recover(n).status,0);assert(fs.readFileSync(output(n)).equals(bytes));
  fs.unlinkSync(output(n));fs.renameSync(saved,output(n));
  const alias=path.join(root,'output-hardlink.txt');fs.linkSync(output(n),alias);
  assert.notEqual(recover(n).status,0);fs.unlinkSync(alias);
  const lock=fs.openSync(output(n),'r');try{assert.notEqual(recover(n).status,0)}finally{fs.closeSync(lock)}
  status(n,'retired_output_cleaned');status(n,'retired_output_absent');
  assert(!fs.existsSync(output(n)));
  const replay=await run(n);assert.notEqual(replay.code,0);assert(!replay.out.includes('"event":"init"'));
  // Model a missing retirement record without touching another profile.
  const original=fs.readFileSync(receipt(n),'utf8');
  fs.writeFileSync(receipt(n),original.split('\n')[0]+'\n');
  fs.writeFileSync(output(n),bytes,{flag:'wx'});
  status(n,'cleanup_pending_unknown');assert(fs.readFileSync(output(n)).equals(bytes));
  fs.writeFileSync(receipt(n),original.slice(0,-1));
  assert.notEqual(recover(n).status,0);assert(fs.existsSync(output(n)));
  fs.unlinkSync(output(n));fs.writeFileSync(receipt(n),original);
  assert.notEqual(recover('wrong').status,0);
  // Actual abrupt death of parent controller while native child is active.
  // Stderr goes to a dedicated fixture file so the native cleanup path can finish.
  const m=randomBytes(16).toString('hex'),log=path.join(box,'native-stderr.txt');const crashProbe=args.includes('--crash-probe');
  const proc=fork(fileURLToPath(import.meta.url),['--intermediary',helper,root,m,log],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,env:{...process.env,CS_RECEIPT_CONTROLLED:crashProbe?'0':'1'}});
  await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{proc.kill();reject(Error('intermediary never reached active child'))},20000);
   proc.once('error',e=>{clearTimeout(timeout);reject(e)});
   proc.once('exit',()=>{clearTimeout(timeout);reject(Error('intermediary exited before crash'))});
   proc.on('message',msg=>{if(msg==='running'){clearTimeout(timeout);if(crashProbe)proc.kill();resolve()}});
  });
  let retired=false;
  for(let i=0;i<80;i++){
   const a=recover(m);
   if(a.status===0&&a.stdout.trim()==='retired_no_output'){retired=true;break} if(crashProbe&&a.status===0&&a.stdout.trim()==='cleanup_pending_unknown'){const x=await run(m);assert.notEqual(x.code,0);assert(!x.out.includes('"event":"init"'));console.log('HOLD forced interruption: exact receipt unknown, no replay; synthetic scratch retained');break qa;}
   await delay(125);
  }
  assert(retired,'controller crash did not produce verified native retirement; retain scratch');
  const crashLog=fs.readFileSync(log,'utf8');assert(crashLog.includes('PROFILE_REMOVED'));
  assert(!fs.existsSync(output(m)));assert(!fs.readdirSync(root).some(x=>x.startsWith('cs-os-job-')));
  const refused=await run(m);assert.notEqual(refused.code,0);assert(!refused.out.includes('"event":"init"'));
  assert.equal(fs.readFileSync(path.join(root,'fixture-private.txt'),'utf8'),canary);
  safe=true;
  console.log('PASS actual controller EOF, native retirement, no replay; exact receipt recovery, replacement/hardlink/lock/torn/unknown denied');
 }finally{
  if(!safe){console.error('Preserve exact synthetic scratch for inspection');process.exitCode=2;}else{
  const actual=fs.realpathSync.native(box);assert.equal(path.dirname(actual),parent);
  assert(path.basename(actual).startsWith('cs-operation-preview-'));
  fs.rmSync(actual,{recursive:true,force:true});assert(!fs.existsSync(actual));}
 }
}
