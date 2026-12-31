/** Local native tools: no shell for Drive, no blind PATH assumption, no raw credential diagnostics. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

function isFile(p) { try { return fs.statSync(p).isFile(); } catch { return false; } }
export function resolveDriveCli({ platform=process.platform, env=process.env, home=os.homedir() }={}) {
  const candidates=[];
  const explicit=env.CONTENTSTUDIO_GDRIVE_EXE;
  if(explicit && path.isAbsolute(explicit) && (platform!=='win32'||/\.exe$/i.test(explicit)))candidates.push(explicit);
  const name=platform==='win32'?'gdrive.exe':'gdrive';
  for(const d of String(env.PATH || env.Path || '').split(path.delimiter).map(v=>v.replace(/^"|"$/g,'')).filter(v=>v&&path.isAbsolute(v))) candidates.push(path.join(d,name));
  // AGY's existing native plugin binaries, not its download-on-first-use .cmd shim.
  for(const app of ['antigravity-cli','antigravity']){
    const plugin=path.join(home,'.gemini',app);
    candidates.push(path.join(plugin,'plugin_bin','gdrive',name));
    const pinned=path.join(plugin,'plugin_data','gdrive','bin');
    try{
      const entries=fs.readdirSync(pinned,{withFileTypes:true}).filter(e=>e.isFile() &&
        (platform==='win32'?/^gdrive-\d+\.exe$/i:/^gdrive-\d+$/i).test(e.name));
      entries.sort((a,b)=>fs.statSync(path.join(pinned,b.name)).mtimeMs-fs.statSync(path.join(pinned,a.name)).mtimeMs);
      candidates.push(...entries.map(e=>path.join(pinned,e.name)));
    }catch{}
  }
  return candidates.find(isFile)||'';
}

export function decodeCommandOutput(buffer, platform=process.platform) {
  if(!Buffer.isBuffer(buffer))buffer=Buffer.from(buffer||'');
  let decoded;
  try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}
  catch {
    if(platform==='win32'){try{decoded=new TextDecoder('gb18030',{fatal:true}).decode(buffer);}catch{}}
    decoded ??= buffer.toString('utf8');
  }
  return decoded.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').trim();
}
export function runCmdCapture(bin,args,opts={}) {
  return new Promise(resolve=>{
    let child;try{child=spawn(bin,args,{windowsHide:true,shell:false,...opts});}
    catch(err){resolve({code:-1,out:'',err:'',errorCode:err.code||'SPAWN_ERROR'});return;}
    const out=[],err=[];let size=0,overflow=false;
    const collect=(arr,d)=>{size+=d.length;if(size>8*1024*1024){overflow=true;child.kill();return;}arr.push(d);};
    child.stdout?.on('data',d=>collect(out,d));child.stderr?.on('data',d=>collect(err,d));
    child.on('error',e=>resolve({code:-1,out:'',err:'',errorCode:e.code||'SPAWN_ERROR'}));
    child.on('close',code=>resolve({code:overflow?-1:(code??-1),out:decodeCommandOutput(Buffer.concat(out)),err:decodeCommandOutput(Buffer.concat(err)),errorCode:overflow?'OUTPUT_LIMIT':''}));
  });
}

export function driveFailureReason(result) {
  if(result.errorCode==='ENOENT')return '找不到 Google Drive CLI，请安装或重新配置本地 AGY Drive 插件';
  if(result.errorCode==='OUTPUT_LIMIT')return 'Drive 命令返回数据过多，请缩小查询范围';
  const text=String(result.err||'')+' '+String(result.out||'');
  if(/not authenticated|not logged in|auth login|unauthenticated|invalid[_ ]grant|401\b|token.*expired/i.test(text))return 'Google Drive CLI 登录已失效，请重新授权本机 Drive';
  if(/429\b|rate.?limit|quota|RESOURCE_EXHAUSTED/i.test(text))return 'Google Drive 限流或配额不足，请稍后重试';
  if(/403\b|forbidden|permission.denied|insufficient.permission/i.test(text))return 'Google Drive 没有目标文件夹或文件的操作权限';
  if(/404\b|not found/i.test(text))return 'Google Drive 中的目标文件或文件夹不存在，请检查目录配置';
  if(/network|timeout|timed out|connection|proxy|no such host|dns|TLS/i.test(text))return 'Google Drive 网络连接失败，请检查网络后重试';
  return `Drive 命令执行失败（退出码 ${Number.isInteger(result.code)?result.code:'未知'}）；请检查本机 Drive 授权及网络`;
}

export async function checkDriveCli({resolve=resolveDriveCli,run=runCmdCapture,cwd}={}) {
  const bin=resolve();
  if(!bin)return {ok:false,code:'missing_cli',message:'未检测到 Google Drive CLI。请安装 AGY Drive 插件或配置 gdrive.exe 后重试。'};
  const result=await run(bin,['auth','status','--json'],{cwd,signal:AbortSignal.timeout(10000)});
  if(result.code!==0)return {ok:false,code:'auth_check_failed',message:driveFailureReason(result)};
  let status;
  try{status=JSON.parse(result.out);}catch{}
  if(status?.authenticated===true)return {ok:true,code:'authorized',bin,message:'本机 Drive CLI 已授权'};
  if(status?.authenticated===false)return {ok:false,code:'auth_required',message:'本机 Google Drive CLI 尚未授权。请在平台点击「连接 Google Drive」完成 Google 授权，再重新同步任务单。'};
  return {ok:false,code:'auth_check_failed',message:'无法确认本机 Google Drive 授权状态，请检查 CLI 版本和登录状态。'};
}

// Only the official OAuth authorization URL with a local callback is eligible.
export function googleDriveAuthorizationUrl(line) {
  for(const match of String(line).matchAll(/https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?[^\s"'<>]+/g)){
    try{
      const u=new URL(match[0]);
      if(u.origin!=='https://accounts.google.com'||u.username||u.password||u.hash||
         !['/o/oauth2/auth','/o/oauth2/v2/auth'].includes(u.pathname))continue;
      const q=u.searchParams;
      if(!['redirect_uri','state','client_id'].every(k=>q.getAll(k).length===1&&q.get(k)))continue;
      const callback=new URL(q.get('redirect_uri'));
      if(callback.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(callback.hostname)||
         !callback.port||callback.username||callback.password||callback.hash)continue;
      return u.href;
    }catch{}
  }
  return '';
}
// Keep independent stdout/stderr line buffers. Never persist CLI text or expose OAuth state.
export function driveOAuthOutputHandler(onUrl) {
  let dispatched=false;
  const streams=new Map();
  return (stream,chunk)=>{
    if(dispatched)return;
    const entry=streams.get(stream)||{decoder:new StringDecoder('utf8'),pending:''};
    streams.set(stream,entry);
    entry.pending+=entry.decoder.write(chunk);
    if(entry.pending.length>65536){entry.pending='';return;}
    const lines=entry.pending.split(/\r?\n/);
    entry.pending=lines.pop();
    for(const line of lines){
      const url=googleDriveAuthorizationUrl(line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,''));
      if(url){dispatched=true;streams.clear();onUrl(url);return;}
    }
  };
}
export function resolveChrome({platform=process.platform,env=process.env}={}) {
  const candidates=platform==='win32'
    ? [env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean).map(d=>path.join(d,'Google','Chrome','Application','chrome.exe'))
    : platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : ['/usr/bin/google-chrome','/usr/bin/google-chrome-stable'];
  return candidates.find(isFile)||'';
}
function openDriveChrome(url,onResult) {
  const chrome=resolveChrome();
  if(!chrome){onResult('未检测到 Chrome，请在本机安装 Chrome 后重新连接，或检查 CLI 是否已打开系统浏览器。');return;}
  try{
    const child=spawn(chrome,[url],{shell:false,stdio:'ignore',detached:true,windowsHide:false});
    child.once('spawn',()=>onResult('已打开 Chrome，请在 Google 官方页面完成授权。'));
    child.once('error',()=>onResult('未能打开 Chrome，请确认 Chrome 可以启动后重试。'));
    child.unref();
  }catch{onResult('未能打开 Chrome，请确认 Chrome 可以启动后重试。');}
}

/** OAuth stays in the native CLI and Google browser. Never return its output, URLs, or tokens. */
let loginInFlight = false;
let loginNotice = '';
let loginProgress = '';
export async function publicDriveConnection({cwd}={}) {
  if (loginInFlight) return {ok:false,code:'authorizing',message:loginProgress||'正在等待 Google CLI 生成授权链接。'};
  const {bin,...status}=await checkDriveCli({cwd});
  if(loginInFlight)return {ok:false,code:'authorizing',message:'正在等待 Google 授权。'};
  return !status.ok && loginNotice ? {...status,message:loginNotice+' '+status.message} : status;
}
export async function startDriveConnection({cwd}={}) {
  if (loginInFlight) return {ok:false,code:'authorizing',message:'正在等待 Google 授权。'};
  loginInFlight=true; loginNotice=''; loginProgress='正在启动 Google Drive 授权…';
  try {
    const status=await checkDriveCli({cwd});
    if(status.ok){loginInFlight=false;return {ok:true,code:'authorized',message:status.message};}
    if(status.code!=='auth_required'){loginInFlight=false;return {ok:false,code:status.code,message:status.message};}
    const bin=resolveDriveCli();
    if(!bin){loginInFlight=false;return {ok:false,code:'missing_cli',message:'未检测到 Google Drive CLI。'};}
    // No shell, fixed args; explicitly open Chrome from the CLI's validated Google URL.
    const child=spawn(bin,['auth','login','--port','0','--timeout','5m'],{
      cwd,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],signal:AbortSignal.timeout(310000)
    });
    let settled=false;
    const handleOutput=driveOAuthOutputHandler(url=>openDriveChrome(url,message=>{
      if(!settled)loginProgress=message;
    }));
    child.stdout?.on('data',d=>handleOutput('stdout',d));
    child.stderr?.on('data',d=>handleOutput('stderr',d));
    const finish=(failed)=>{if(settled)return;settled=true;loginInFlight=false;loginProgress='';
      loginNotice=failed?'Google 授权未完成或已取消，请重新连接。':'';};
    child.once('error',()=>finish(true));
    child.once('close',code=>finish(code!==0));
    return {ok:false,code:'authorizing',message:'正在启动 Chrome 授权流程…'};
  } catch {loginInFlight=false;return {ok:false,code:'auth_check_failed',message:'无法启动 Google 授权，请检查本机 Drive CLI。'};}
}
