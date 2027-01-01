/** Fixed synthetic file exchange. Host owns identity and paths; no vendor or user file. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fingerprintNativeBinary} from './cli-enrollment-candidate.js';
const resultBytes=Buffer.from('SYNTHETIC_PRIVATE_PROFILE_RESULT_V1\n','utf8');
const resultSha=createHash('sha256').update(resultBytes).digest('hex');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
function env(root){
 const system=process.env.SystemRoot||'C:\\Windows',drive=path.parse(root).root.slice(0,2);
 return {SystemRoot:system,WINDIR:system,SYSTEMDRIVE:path.parse(system).root.slice(0,2),
  HOMEDRIVE:drive,HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERNAME:'fixture',USERDOMAIN:'SYNTHETIC'};
}
function exactFile(target){
 const st=fs.lstatSync(target);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==resultBytes.length||
    !same(fs.realpathSync.native(target),target))throw Error('Output identity changed');
 const fd=fs.openSync(target,'r');
 try{const opened=fs.fstatSync(fd);if(opened.dev!==st.dev||opened.ino!==st.ino||opened.nlink!==1||!fs.readFileSync(fd).equals(resultBytes))throw Error('Output bytes changed');}
 finally{fs.closeSync(fd);}
}
function absent(target){try{fs.lstatSync(target);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}}
export function nativeExportPreviewPrompt(helper,spec,{signal}={}){
 if(signal?.aborted)return Promise.resolve(false);
 try{
  if(process.platform!=='win32'||!same(fs.realpathSync.native(helper),helper)||path.basename(helper).toLowerCase()!=='contentstudio.exe')return Promise.resolve(false);
  return new Promise(resolve=>{
   let child;try{child=spawn(helper,['--confirm-cli-os-export-preview',spec.root,spec.nonce],{cwd:spec.root,env:env(spec.root),shell:false,windowsHide:false,stdio:'ignore'});}catch{return resolve(false)}
   let done=false;const settle=ok=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(ok)};
   const abort=()=>{try{child.kill()}catch{}settle(false)};
   const timer=setTimeout(abort,90000);
   child.once('error',()=>settle(false));child.once('close',(code,sig)=>settle(code===0&&!sig));
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  });
 }catch{return Promise.resolve(false)}
}
export function createSyntheticFileExchange({root,helper,confirmNative,now=()=>performance.now()}){
 const nonce=randomBytes(16).toString('hex'), source=path.join(root,'cs-output-'+nonce+'.txt'),target=path.join(root,'cs-export-'+nonce+'.txt');
 const pin=fingerprintNativeBinary(helper);
 const verifyScope=()=>{if(!same(fs.realpathSync.native(root),root)||!same(fs.realpathSync.native(helper),helper))throw Error('Scope changed');
  const fresh=fingerprintNativeBinary(helper);if(fresh.sha256!==pin.sha256||fresh.size!==pin.size)throw Error('Helper changed');};
 const verify=()=>{verifyScope();exactFile(source);if(!absent(target))throw Error('Destination conflict');};
 let phase='idle',challenge=null,expires=0,abort=null;
 const spec=Object.freeze({root,nonce,filename:path.basename(target),sha256:resultSha,size:resultBytes.length});
 const publicInfo=()=>({phase,filename:spec.filename,sha256:spec.sha256,size:spec.size});
 function drop(){try{
   verifyScope();
   const r=spawnSync(helper,['--cleanup-cli-os-quarantine-fixture',root,nonce],{cwd:root,env:env(root),shell:false,windowsHide:true,stdio:'ignore',timeout:5000});
   return r.status===0&&!r.error&&absent(source);
  }catch{return false}}
 function expire(){if(phase==='prepared'&&now()>=expires){challenge=null;expires=0;try{verify();phase='ready'}catch{phase='blocked'}}}
 function cleanupPhase(){if(drop()){
   if(phase==='exported_cleanup_pending')phase='exported';
   if(phase==='revoked_cleanup_pending')phase='revoked';
   return true;
  }
  if(phase==='exported')phase='exported_cleanup_pending';
  else if(phase==='revoked')phase='revoked_cleanup_pending';
  return false;
 }
 return Object.freeze({nonce,
  state(done){
   expire();
   if(done&&phase==='idle'){try{verify();phase='ready'}catch{}}
   return publicInfo();
  },
  prepare(done){
   expire();
   if(!done||phase!=='ready')throw Error('Export unavailable');
   verify();challenge=randomBytes(32).toString('hex');expires=now()+120000;phase='prepared';
   return {challenge,...publicInfo()};
  },
  async confirm(once,done){
   expire();
   if(!done()||phase!=='prepared'||once!==challenge||now()>=expires)throw Error('Export unavailable');
   challenge=null;phase='confirming';abort=new AbortController();
   try{
    verify();
    const allowed=await confirmNative(spec,{signal:abort.signal});
    if(phase!=='confirming'||abort.signal.aborted||allowed!==true||!done()||now()>=expires)throw Error('Export denied');
    verify();
    // Synchronously linearize current consent and the bounded native CREATE_NEW
    // call. A concurrent revoke cannot interleave after this point; no overwrite.
    const r=spawnSync(helper,['--export-cli-os-operation-fixture',root,nonce],{cwd:root,env:env(root),shell:false,windowsHide:true,stdio:'ignore',timeout:5000});
    if(r.status!==0||r.error)throw Error('Export outcome unavailable');
    exactFile(target);phase='exported';cleanupPhase();return publicInfo();
   }catch(e){if(phase==='confirming')phase='blocked';throw e}
   finally{abort=null}
  },
  revoke(){challenge=null;abort?.abort();phase='revoked';cleanupPhase()},
  cleanup(){if(!cleanupPhase())throw Error('Synthetic quarantine cleanup unconfirmed')},
 });
}
