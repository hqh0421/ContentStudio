/** Stdio-only transient host handshake; never emits a ticket to MCP stdout. */
import {spawn} from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
const allowed=['wechat','douyin','wechat_channels','xiaohongshu','bilibili','youtube','x'];
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export function parseExternalPreviewArgs(args){
 if(args.length!==8||args[0]!=='--data-root'||args[2]!=='--platforms'||args[4]!=='--ttl-ms'||args[6]!=='--max-calls')throw Error('Invalid preview options');
 const [root,platforms,ttlMs,maxCalls]=[args[1],args[3].split(','),Number(args[5]),Number(args[7])];
 if(!path.isAbsolute(root)||(process.platform==='win32'&&!/^[a-zA-Z]:[\\/]/.test(root))||path.basename(root).startsWith('cs-external-mcp-preview-')===false||!platforms.length||new Set(platforms).size!==platforms.length||platforms.some(p=>!allowed.includes(p))||
 !/^\d+$/.test(args[5])||!/^\d+$/.test(args[7])||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>300000||!Number.isSafeInteger(maxCalls)||maxCalls<1||maxCalls>8)throw Error('Invalid preview options');
 return {root:path.normalize(root),platforms,ttlMs,maxCalls};
}
export function requireDirectEmptyPreviewRoot(root){
 const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(root),path.normalize(root))||fs.readdirSync(root).length)throw Error('Preview requires an empty direct root');
}
export function attachPrivateHost(command,args,{cwd,env,timeoutMs=10000}={}){
 if(!path.isAbsolute(command)||!Array.isArray(args))throw Error('Invalid host command');
 const child=spawn(command,args,{cwd,env,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']});
 let dead=false,ready=false,stopped=false;
 let rejectReady;
 const result=new Promise((resolve,reject)=>{
   rejectReady=reject;let buffer=Buffer.alloc(0);
   const timer=setTimeout(()=>{stop();reject(Error('Private handoff timed out'));},timeoutMs);
   function fail(){clearTimeout(timer);stop();reject(Error('Private handoff refused'));}
   child.once('error',fail);
   child.once('exit',()=>{dead=true;clearTimeout(timer);if(!ready)reject(Error('Private host exited'));});
   child.stdin.on('error',fail);
   child.stdout.on('error',fail);
   child.stdout.on('data',chunk=>{
      if(ready){stop();return;} // host emits exactly one line, never logs on this channel
      if(buffer.length+chunk.length>1024)return fail();
      buffer=Buffer.concat([buffer,chunk]);
      const nl=buffer.indexOf(10);if(nl<0)return;
      if(nl!==buffer.length-1)return fail();
      try{
        const v=JSON.parse(buffer.subarray(0,nl).toString('utf8'));
        if(!v||Object.keys(v).sort().join(',')!=='port,ticket,version'||v.version!==1||!Number.isInteger(v.port)||v.port<1||v.port>65535||!hex(v.ticket))return fail();
        ready=true;clearTimeout(timer);buffer.fill(0);buffer=Buffer.alloc(0);resolve(Object.freeze({port:v.port,ticket:v.ticket}));
      }catch{return fail();}
   });
 });
 // Promise rejection may occur before first tool awaits it.
 result.catch(()=>{});
 function stop(){if(stopped)return;stopped=true;try{child.stdin.end();}catch{};if(!ready)rejectReady?.(Error('Private host stopped'));setTimeout(()=>{if(!dead)try{child.kill();}catch{}},3000).unref();}
 return {ready:result,stop,isLive:()=>ready&&!dead&&!stopped,child};
}
