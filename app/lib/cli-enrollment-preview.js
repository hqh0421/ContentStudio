/** Explicit native preview only. Never authorizes or starts a CLI. */
import fs from 'node:fs';
import path from 'node:path';
import {discoverCliCandidates} from './cli-discovery.js';
import {nativeEnrollmentCandidateAllowed} from './cli-enrollment-candidate.js';
import {createNativeEnrollmentFlow,nativeEnrollmentPrompt} from './cli-native-confirmation-candidate.js';
const providers=['agy','codex','codebuddy'];
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function createEnrollmentPreview({env,appDir,dataDir,workspace}){
  const requested=env.CS_CLI_ENROLLMENT_PREVIEW==='1';
  const launcher=typeof env.CS_CLI_ENROLLMENT_HELPER==='string'?env.CS_CLI_ENROLLMENT_HELPER:'';
  let enabled=false;
  // Preview remains fail-closed even if the trusted native-mode helper is absent.
  if(requested&&env.CS_DESKTOP_LOCAL_ONLY==='1'&&process.platform==='win32')try{
    const a=fs.realpathSync.native(appDir),p=path.join(path.dirname(a),'ContentStudio.exe');
    enabled=path.isAbsolute(launcher)&&same(path.normalize(launcher),p)&&same(fs.realpathSync.native(launcher),p)&&fs.statSync(p).isFile();
  }catch{}
  const options=()=>({appRoot:path.dirname(appDir),dataDir,workspace:workspace()});
  const flow=enabled?createNativeEnrollmentFlow({discoveryOptions:options,confirmNative:record=>nativeEnrollmentPrompt(launcher,record)}):null;
  const enabledOnly=()=>{if(!flow)throw Object.assign(Error('Native enrollment preview unavailable'),{status:409});};
  return Object.freeze({requested,enabled,
    state(){if(!flow)return {requested,enabled:false,candidates:[],confirmed:{}};const all=discoverCliCandidates(options());return {requested,enabled,candidates:providers.flatMap(provider=>all[provider].filter(nativeEnrollmentCandidateAllowed).slice(0,8).map(v=>({provider,file:v.path,source:v.source}))),confirmed:Object.fromEntries(providers.map(p=>[p,flow.confirmed(p)]).filter(([,v])=>v))};},
    preview(body){enabledOnly();if(!body||Object.keys(body).sort().join(',')!=='file,provider')throw Error('Invalid selection');return flow.preview({provider:body.provider,file:body.file});},
    async confirm(body){enabledOnly();if(!body||Object.keys(body).join(',')!=='challenge'||typeof body.challenge!=='string')throw Error('Invalid confirmation');return {accepted:await flow.confirm(body.challenge)};},
    revoke(body){enabledOnly();if(!body||Object.keys(body).join(',')!=='provider'||!providers.includes(body.provider))throw Error('Invalid provider');flow.revoke(body.provider);return {ok:true};}
  });
}
