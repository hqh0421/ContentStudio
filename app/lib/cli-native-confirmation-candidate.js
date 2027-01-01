/** Candidate enrollment-only consent. Not a dispatch grant, not wired into HTTP. */
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {previewNativeEnrollment,recheckNativeEnrollment} from './cli-enrollment-candidate.js';
const TTL=120000;
const ids=new Set(['agy','codex','codebuddy']);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;

/** Only pass the trusted installed launcher path from native host configuration.
 * The native helper takes a fixed operation and exact record, never free-form prompt or shell. */
export function nativeEnrollmentPrompt(launcher,record){
  if(process.platform!=='win32'||typeof launcher!=='string'||!path.isAbsolute(launcher)||!path.isAbsolute(record?.path||'')||
      !ids.has(record?.provider)||!/^[0-9a-f]{64}$/.test(record?.sha256||'')||!Number.isSafeInteger(record?.size))return Promise.resolve(false);
  try{if(!same(fs.realpathSync.native(launcher),path.normalize(launcher))||!fs.statSync(launcher).isFile()||path.basename(launcher).toLowerCase()!=='contentstudio.exe')return Promise.resolve(false);}catch{return Promise.resolve(false);}
  return new Promise(resolve=>{
    const args=['--confirm-cli-enrollment',record.provider,record.path,record.sha256,String(record.size)];
    let child;try{child=spawn(launcher,args,{cwd:path.dirname(launcher),shell:false,windowsHide:false,stdio:'ignore',env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows'}});}catch{return resolve(false);}
    let done=false;
    const settle=ok=>{if(done)return;done=true;clearTimeout(timer);resolve(ok);};
    const timer=setTimeout(()=>{try{child.kill();}catch{}settle(false);},90000);
    child.once('error',()=>settle(false));child.once('close',(code,signal)=>settle(code===0&&!signal));
  });
}

export function createNativeEnrollmentFlow({discoveryOptions,confirmNative,now=()=>performance.now()}={}){
  if(typeof confirmNative!=='function')throw Error('Trusted native confirmation required');
  const pending=new Map(),confirmed=new Map(),generation=new Map(),active=new Set();
  const options=()=>typeof discoveryOptions==='function'?discoveryOptions():discoveryOptions;
  const epoch=p=>generation.get(p)||0;
  function invalidate(p){generation.set(p,epoch(p)+1);pending.delete(p);confirmed.delete(p);}
  return Object.freeze({
    preview(selection){const record=previewNativeEnrollment(selection,options());if(active.has(record.provider))throw Error('Confirmation already pending');invalidate(record.provider);const challenge=randomBytes(32).toString('hex');pending.set(record.provider,{challenge,record,expires:now()+TTL,epoch:epoch(record.provider)});return Object.freeze({challenge,record});},
    async confirm(challenge){if(typeof challenge!=='string'||!/^[a-f0-9]{64}$/.test(challenge))return false;const item=[...pending.values()].find(x=>x.challenge===challenge);if(!item)return false;const p=item.record.provider;pending.delete(p);
      if(item.expires<=now()||item.epoch!==epoch(p)||active.has(p)||!recheckNativeEnrollment(item.record,options()))return false;
      active.add(p);let accepted=false;try{accepted=(await confirmNative(item.record))===true;}catch{}finally{active.delete(p);}
      if(!accepted||item.expires<=now()||epoch(p)!==item.epoch||!recheckNativeEnrollment(item.record,options()))return false;
      confirmed.set(p,item.record);return true;},
    confirmed(provider){const record=confirmed.get(provider);if(!record)return null;if(!recheckNativeEnrollment(record,options())){invalidate(provider);return null;}return record;},
    revoke(provider){if(ids.has(provider))invalidate(provider);}
  });
}
