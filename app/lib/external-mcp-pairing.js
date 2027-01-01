/** One-shot external-client pairing. Host selects scope; no remote grant selection. */
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import path from 'node:path';
const allowed=['wechat','douyin','wechat_channels','xiaohongshu','bilibili','youtube','x'];
const hex=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
export function nativeExternalMcpConsent(helper,{timeoutMs=45000}={}){
  if(!path.isAbsolute(helper)||process.platform!=='win32')throw Error('Native confirmation unavailable');
  return (scope,{signal}={})=>new Promise(resolve=>{
    let child, timer,done=false;
    const abort=()=>{try{child?.kill();}catch{};finish(false);};
    const finish=ok=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(ok===true);};
    if(signal?.aborted)return finish(false);
    signal?.addEventListener('abort',abort,{once:true});
    try{
      child=spawn(helper,['--confirm-external-mcp-preview'],{shell:false,windowsHide:true,stdio:['pipe','ignore','ignore']});
      child.once('error',()=>finish(false));
      child.once('close',(code,signal)=>finish(code===0&&!signal));
      child.stdin.on('error',()=>{child.kill();finish(false);});
      timer=setTimeout(()=>{child.kill();finish(false);},timeoutMs);
      child.stdin.end([scope.platforms.join(','),scope.ttlMs,scope.maxCalls,scope.challenge].join('\n'));
    }catch{child?.kill();finish(false);}
  });
}
export function createExternalMcpPairing({broker,confirm,platforms,ttlMs=120000,maxCalls=4,clock=Date.now,pairWindowMs=120000}={}){
  if(!broker||typeof confirm!=='function'||!Array.isArray(platforms)||!platforms.length||new Set(platforms).size!==platforms.length||platforms.some(p=>!allowed.includes(p))||
     !Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>300000||!Number.isSafeInteger(maxCalls)||maxCalls<1||maxCalls>8||
     !Number.isSafeInteger(pairWindowMs)||pairWindowMs<1||pairWindowMs>120000)throw Error('Invalid external pairing scope');
  const ticket=randomBytes(32).toString('hex'),challenge=randomBytes(16).toString('hex'),deadline=clock()+pairWindowMs;
  const scope=Object.freeze({platforms:Object.freeze([...platforms]),ttlMs,maxCalls,challenge});
  let state='waiting',token=null,controller=null;
  const revoke=()=>{state='revoked';controller?.abort();if(token){broker.revoke(token);token=null;}};
  return Object.freeze({ticket,scope,revoke,async pair(proof,isLive,{signal}={}){
    if(state!=='waiting'||clock()>=deadline||!hex(proof)||!timingSafeEqual(Buffer.from(proof,'hex'),Buffer.from(ticket,'hex'))||typeof isLive!=='function'||!isLive())return null;
    state='confirming'; // ticket consumed before the first await, never reissued
    controller=new AbortController();
    const cancel=()=>revoke();signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();
    let approved=false;
    try{if(state==='confirming')approved=(await confirm(scope,{signal:controller.signal}))===true;}catch{}
    finally{signal?.removeEventListener('abort',cancel);}
    if(state!=='confirming'||!approved||clock()>=deadline||!isLive()){revoke();return null;}
    try{token=broker.issue({platforms:[...scope.platforms],ttlMs,maxCalls,includePosts:false});state='granted';return token;}
    catch{revoke();return null;}
  }});
}
