/** Host-side operation scope. Deliberately no routes, real vendor launch or account access.
 * Native consent binds one invocation, not OS confinement. Only trusted host callers
 * may supply the verified identity, workspace configuration, prompt and child factory. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {validateCliArgs} from './cli-model-options.js';
import {resolveLocalRunnerWorkspace} from './native-http-boundary.js';
import {createCliChatHostControllerCandidate} from './cli-chat-host-controller-candidate.js';
const deny=()=>Error('Operation preview unavailable');
const field=/^[A-Za-z0-9_-]{1,128}$/;
const sha=/^[a-f0-9]{64}$/;
const bad=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f]/u;
const safe=(s,max)=>typeof s==='string'&&s.length>0&&s.length<=max&&!bad.test(s);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const hash=s=>createHash('sha256').update(s,'utf8').digest('hex');
function identity(x,provider){
  if(!x||x.provider!==provider||x.kind!=='native-executable'||!safe(x.path,1024)||!path.isAbsolute(x.path)||
      !sha.test(x.sha256||'')||!Number.isSafeInteger(x.size)||x.size<1||x.size>536870912||!safe(x.source,80))throw deny();
  return Object.freeze({provider,kind:x.kind,path:x.path,source:x.source,sha256:x.sha256,size:x.size});
}
const sameIdentity=(a,b)=>a.provider===b.provider&&a.kind===b.kind&&same(a.path,b.path)&&a.source===b.source&&a.sha256===b.sha256&&a.size===b.size;
// On Windows libuv automatically fills missing required environment names
// (including PATH and USERPROFILE) from the parent even with explicit env.
// Set those names deliberately, using the isolated workspace for user paths.
// This is still NOT an OS account, file, or network sandbox.
const envMinimal=workspace=>{
  if(process.platform!=='win32')return Object.freeze({});
  const system=process.env.SystemRoot||'C:\\Windows';
  const home=path.resolve(workspace);
  const drive=path.parse(home).root.slice(0,2);
  return Object.freeze({SystemRoot:system,WINDIR:system,SYSTEMDRIVE:path.parse(system).root.slice(0,2),
    HOMEDRIVE:drive,HOMEPATH:home.slice(2),USERPROFILE:home,TEMP:home,TMP:home,
    PATH:'',USERDOMAIN:'SYNTHETIC',USERNAME:'fixture'});
};
/** Explicit helper mode only. No secrets or prompt in argv; bounded UTF-8 stdin.
 * A caller must independently establish launcher provenance. No shell or inherited
 * HOME/PATH/CLI token, and no native helper is started at application startup. */
export function nativeOperationPreviewPrompt(launcher,spec,{signal}={}){
  if(signal?.aborted)return Promise.resolve(false);
  try{
    if(process.platform!=='win32'||!path.isAbsolute(launcher)||!same(fs.realpathSync.native(launcher),path.normalize(launcher))||
       path.basename(launcher).toLowerCase()!=='contentstudio.exe'||!fs.statSync(launcher).isFile())return Promise.resolve(false);
    const {scope,request,record,inputDigest}=spec;
    const header=[record.provider,record.path,record.sha256,String(record.size),request.workspace,scope.accountId,
      String(scope.conversationId),scope.generation,request.jobId,request.model||'Auto',request.effort||'Auto',inputDigest];
    if(header.some(x=>!safe(x,1024))||!safe(request.prompt.replace(/\n/g,' '),500)||request.prompt.split('\n').length>8||hash(request.prompt)!==inputDigest)return Promise.resolve(false);
    const body=Buffer.from(header.join('\n')+'\n'+request.prompt,'utf8');
    if(body.length>16384)return Promise.resolve(false);
    return new Promise(resolve=>{
      let child;try{child=spawn(launcher,['--confirm-cli-operation-preview'],{cwd:path.dirname(launcher),shell:false,windowsHide:false,stdio:['pipe','ignore','ignore'],env:envMinimal(spec.request.workspace)});}catch{return resolve(false);}
      let done=false;
      const settle=ok=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);resolve(ok);};
      const abort=()=>{try{child.kill();}catch{}settle(false);};
      const timer=setTimeout(()=>{try{child.kill();}catch{}settle(false);},90000);
      child.once('error',()=>settle(false));child.once('close',(code,signal)=>settle(code===0&&!signal));
      child.stdin.on('error',()=>{try{child.kill();}catch{}settle(false);});
      signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted){abort();return;}
      child.stdin.end(body);
    });
  }catch{return Promise.resolve(false);}
}
export function createCliOperationPreview({store,registry,lookupIdentity,configuredWorkspace,confirmNative,spawnChild,requestStop,clock=()=>performance.now(),activeMs=120000}={}){
  if(!store||!registry||[lookupIdentity,configuredWorkspace,confirmNative,spawnChild,requestStop,clock].some(x=>typeof x!=='function')||
    !Number.isSafeInteger(activeMs)||activeMs<1||activeMs>900000)throw deny();
  let pending=null,confirming=null,active=null,last=-Infinity;
  const time=()=>{const n=clock();if(!Number.isFinite(n)||n<last)throw deny();last=n;return n;};
  const pinned=s=>sameIdentity(s.record,identity(lookupIdentity(s.record.provider),s.record.provider))&&
    same(resolveLocalRunnerWorkspace(configuredWorkspace(),s.request.workspace),s.request.workspace);
  function live(item){try{return !item.revoked&&time()<item.expires&&pinned(item.spec);}catch{return false;}}
  function invalidate(item){if(!item)return;item.revoked=true;item.abort?.abort();clearInterval(item.timer);item.handle?.revoke();if(active===item)active=null;}
  return Object.freeze({
    prepare(scope,input){
      if(confirming||active)throw deny();
      if(pending&&time()<pending.expires)throw deny();
      pending=null;
      if(!scope||!field.test(scope.accountId||'')||!field.test(scope.generation||'')||!Number.isSafeInteger(scope.conversationId)||scope.conversationId<1||
        !input||!field.test(input.jobId||'')||typeof input.prompt!=='string'||!safe(input.prompt.replace(/\n/g,' '),500)||input.prompt.split('\n').length>8||!input.prompt.trim()||
        (input.title!==undefined&&input.title!==''&&!safe(input.title,128)))throw deny();
      // Reject extra inputs (args/env/cwd override, hidden tools, permission modes).
      if(Object.keys(input).some(k=>!['jobId','provider','prompt','title','workspace','model','effort'].includes(k)))throw deny();
      const {model,effort}=validateCliArgs(input.provider,input.model??'',input.effort??'');
      const workspace=resolveLocalRunnerWorkspace(configuredWorkspace(),input.workspace??'');
      const record=identity(lookupIdentity(input.provider),input.provider);
      const request=Object.freeze({jobId:input.jobId,provider:input.provider,prompt:input.prompt,title:input.title??'',workspace,model,effort});
      const owner=Object.freeze({accountId:scope.accountId,conversationId:scope.conversationId,generation:scope.generation});
      const spec=Object.freeze({scope:owner,request,record,inputDigest:hash(request.prompt),operation:'chat-preview'});
      // Opaque process-local reference: no serializable grant is returned.
      const ref=Object.freeze(Object.create(null));
      pending={ref,spec,expires:time()+120000,revoked:false,abort:new AbortController()};
      return ref;
    },
    async confirmAndStart(ref){
      const item=pending;
      if(confirming||!item||item.ref!==ref)throw deny();
      pending=null;confirming=item;
      try{
        if(!live(item))throw deny();
        let consent=false;try{consent=(await confirmNative(item.spec,{signal:item.abort.signal}))===true;}catch{}
        if(!consent||!live(item))throw deny();
        item.expires=time()+activeMs;
        active=item;
        const {scope,request}=item.spec;
        const authority=Object.freeze(Object.create(null));
        const matches=bound=>bound.accountId===scope.accountId&&bound.conversationId===scope.conversationId&&bound.generation===scope.generation&&
          (bound.jobId===undefined||bound.jobId===request.jobId);
        const controller=createCliChatHostControllerCandidate({store,registry,
          authorize:({authority:a,scope:bound})=>a===authority&&matches(bound)&&live(item),
          spawnChild:(actual,binding)=>{
            if(!live(item)||!matches(binding)||actual.jobId!==request.jobId||actual.provider!==request.provider||
              actual.prompt!==request.prompt||actual.title!==request.title||actual.workspace!==request.workspace)throw deny();
            // Only the reviewed immutable spec reaches the trusted fixture child
            // factory; no request-controlled argv/env and never inherited tokens.
            return spawnChild(item.spec,binding,envMinimal(request.workspace));
          },requestStop});
        item.handle=controller.start({authority,scope,request});
        item.timer=setInterval(()=>{if(!item.handle.check())invalidate(item);},1000);item.timer.unref?.();
        return Object.freeze({binding:item.handle.binding,
          read(after=0){if(item.revoked)throw deny();return item.handle.read(after);},
          cancel(){if(item.revoked)throw deny();return item.handle.cancel();},
          revoke(){invalidate(item);}
        });
      }catch{invalidate(item);throw deny();}finally{confirming=null;}
    },
    revoke(){if(pending){pending.revoked=true;pending=null;}invalidate(confirming);invalidate(active);}
  });
}