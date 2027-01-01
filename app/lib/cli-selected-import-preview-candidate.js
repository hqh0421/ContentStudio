/** Dedicated, synthetic-only selected input. No file discovery or arbitrary paths. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fingerprintNativeBinary} from './cli-enrollment-candidate.js';
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const samples=Object.freeze([
 Object.freeze({id:'alpha',name:'sample-a.txt',bytes:'CS_SYNTHETIC_IMPORT_V1\nAlpha\r\n'}),
 Object.freeze({id:'bravo',name:'nested/sample-b.md',bytes:'CS_SYNTHETIC_IMPORT_V1\n# Bravo\n'})
]);
const denied=()=>Error('Selected synthetic input unavailable');
const sha=/^[a-f0-9]{64}$/;
function env(root){
 const system=process.env.SystemRoot||'C:\\Windows',drive=path.parse(root).root.slice(0,2);
 return {SystemRoot:system,WINDIR:system,SYSTEMDRIVE:path.parse(system).root.slice(0,2),
 HOMEDRIVE:drive,HOMEPATH:root.slice(2),USERPROFILE:root,TEMP:root,TMP:root,PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'};
}
function verifyRoot(root,helper){
 if(process.platform!=='win32'||!path.isAbsolute(root)||!path.isAbsolute(helper)||
   path.basename(root)!=='workspace'||!path.basename(path.dirname(root)).startsWith('cs-operation-preview-import-')||
   !same(fs.realpathSync.native(root),root)||!same(fs.realpathSync.native(helper),helper)||
   path.basename(helper).toLowerCase()!=='contentstudio.exe')throw denied();
}
export function nativeSelectedImportPrompt(helper,spec,{signal}={}){
 if(signal?.aborted)return Promise.resolve(false);
 try{
  verifyRoot(spec.root,helper);
  return new Promise(resolve=>{
   let child;try{child=spawn(helper,['--confirm-cli-os-import-preview',spec.root,...spec.proofs],{cwd:spec.root,env:env(spec.root),shell:false,windowsHide:false,stdio:'ignore'});}catch{return resolve(false)}
   let done=false;const settle=ok=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(ok)};
   const abort=()=>{try{child.kill()}catch{}settle(false)};
   const timer=setTimeout(abort,90000);
   child.once('error',()=>settle(false));child.once('close',(code,sig)=>settle(code===0&&!sig));
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  });
 }catch{return Promise.resolve(false)}
}
export function createSyntheticSelectedImport({root,helper}){
 verifyRoot(root,helper);
 const pin=fingerprintNativeBinary(helper);
 // Exclusive synthetic files only in a newly allocated host workspace.
 const dir=path.join(root,'selected');fs.mkdirSync(dir);
 fs.mkdirSync(path.join(dir,'nested'));
 for(const s of samples)fs.writeFileSync(path.join(dir,s.name),s.bytes,{flag:'wx'});
 function inspect(items){
  verifyRoot(root,helper);
  const current=fingerprintNativeBinary(helper);if(current.sha256!==pin.sha256||current.size!==pin.size)throw denied();
  const r=spawnSync(helper,['--inspect-cli-os-import-fixture',root,...items.map(x=>x.name)],{cwd:root,env:env(root),shell:false,windowsHide:true,encoding:'utf8',timeout:5000,maxBuffer:8192});
  if(r.error||r.status!==0)throw denied();
  const proofs=r.stdout.trim().split(/\r?\n/);
  if(proofs.length!==items.length)throw denied();
  const info=proofs.map((p,i)=>{
   const [name,vol,ident,size,digest,rootPin,...rest]=p.split('|'), s=items[i];
   if(rest.length||name!==s.name||!/^[a-f0-9]{8}$/.test(vol)||!/^[a-f0-9]{16}$/.test(ident)||!sha.test(digest)||!sha.test(rootPin)||
      Number(size)!==Buffer.byteLength(s.bytes)||String(Number(size))!==size||digest!==createHash('sha256').update(s.bytes).digest('hex'))throw denied();
   return Object.freeze({id:s.id,name,size:Number(size),sha256:digest,proof:p});
  });
  return Object.freeze(info);
 }
 const original=inspect(samples);
 const pub=info=>Object.freeze(info.map(({id,name,size,sha256})=>Object.freeze({id,name,size,sha256})));
 function choose(ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>samples.length||new Set(ids).size!==ids.length||
   ids.some(x=>typeof x!=='string'||!samples.some(s=>s.id===x)))throw denied();
  const items=samples.filter(x=>ids.includes(x.id)), info=inspect(items);
  if(info.some(x=>original.find(y=>y.id===x.id)?.proof!==x.proof))throw denied();
  const proofs=Object.freeze(info.map(x=>x.proof));
  const digest=createHash('sha256').update(JSON.stringify(proofs)).digest('hex');
  return Object.freeze({root,ids:Object.freeze(items.map(x=>x.id)),proofs,digest,manifest:pub(info)});
 }
 return Object.freeze({available:pub(original),choose,
  verify(selection){const fresh=choose(selection.ids);if(fresh.digest!==selection.digest||fresh.proofs.some((p,i)=>p!==selection.proofs[i]))throw denied();return true;}
 });
}
