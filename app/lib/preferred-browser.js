import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

function isFile(p){try{return fs.statSync(p).isFile();}catch{return false;}}
export function externalHttpUrl(value){
  if(typeof value!=='string'||value.length>16384||/[\x00-\x1f\x7f]/.test(value)||!/^https?:\/\//i.test(value))return '';
  try{
    const u=new URL(value);
    return ['http:','https:'].includes(u.protocol)&&u.hostname&&!u.username&&!u.password?u.href:'';
  }catch{return '';}
}

// Search in preference order, not directory order. No shell and no OS association changes.
export function preferredBrowserCandidates({platform=process.platform,env=process.env,exists=isFile}={}){
  const groups=platform==='win32'?
    [['Chrome','Google/Chrome/Application/chrome.exe'],['Edge','Microsoft/Edge/Application/msedge.exe'],['Firefox','Mozilla Firefox/firefox.exe']]
      .map(([name,rel])=>[name,[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean).map(d=>path.join(d,...rel.split('/')))])
    :platform==='darwin'?
      [['Chrome',['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']],
       ['Edge',['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']],
       ['Firefox',['/Applications/Firefox.app/Contents/MacOS/firefox']]]
    :[['Chrome',['/usr/bin/google-chrome','/usr/bin/google-chrome-stable']],
      ['Edge',['/usr/bin/microsoft-edge','/usr/bin/microsoft-edge-stable']],
      ['Firefox',['/usr/bin/firefox','/usr/bin/firefox-esr','/snap/bin/firefox']]];
  return groups.flatMap(([name,paths])=>[...new Set(paths)].filter(p=>path.isAbsolute(p)&&exists(p)).map(bin=>({name,bin})));
}
export async function openPreferredBrowser(value,{candidates=preferredBrowserCandidates,launch=spawn}={}){
  const url=externalHttpUrl(value);
  if(!url)return {ok:false,code:'invalid_url',message:'只支持打开有效的 HTTP / HTTPS 网页。'};
  const available=candidates();
  for(const {name,bin} of available){
    const opened=await new Promise(resolve=>{
      try{
        const child=launch(bin,[url],{shell:false,stdio:'ignore',detached:true,windowsHide:false});
        child.once('spawn',()=>{child.unref();resolve(true);});
        child.once('error',()=>resolve(false));
      }catch{resolve(false);}
    });
    if(opened)return {ok:true,browser:name,message:'已通过 '+name+' 打开网页。'};
  }
  return {ok:false,code:'no_browser',message:'未能启动 Chrome、Edge 或 Firefox，请确认本机至少安装一个浏览器。'};
}
