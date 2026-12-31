import fs from 'node:fs';
import { cliModelArgs } from './cli-model-options.js';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const CODEBUDDY_PACKAGE='@tencent-ai/codebuddy-code@2.192.0';
export function codebuddyPrefix(dataDir){return path.join(path.dirname(dataDir),'cli','codebuddy');}
export function codebuddyEntry(prefix){
  const dir=path.join(prefix,'node_modules','@tencent-ai','codebuddy-code');
  try{
    const p=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
    if(p.name!=='@tencent-ai/codebuddy-code'||p.bin?.codebuddy!=='./bin/codebuddy'||!fs.statSync(path.join(dir,'bin','codebuddy')).isFile())return '';
    return path.join(dir,'bin','codebuddy');
  }catch{return '';}
}
export function codebuddyInvocation(binary,args=[]){
  if(!binary)throw Error('未检测到 WorkBuddy Code CLI');
  if(path.basename(binary).toLowerCase()==='codebuddy'&&path.basename(path.dirname(binary)).toLowerCase()==='bin'){
    return {cmd:process.execPath,args:[binary,...args]};
  }
  if(process.platform==='win32'&&!/\.exe$/i.test(binary))throw Error('仅支持官方原生 exe 或 npm 包入口，不执行未知命令脚本');
  return {cmd:binary,args};
}
export function codebuddyCommand(binary,prompt,{probe=false,model='',effort=''}={}){
  // Never persist a duplicate vendor transcript. ContentStudio supplies only the
  // current conversation's own bounded history. No broad permission bypass.
  const args=['--print','--output-format',probe?'text':'stream-json','--input-format','text','--no-session-persistence','--permission-mode',probe?'plan':'dontAsk','--agent','cli'];
  if(!probe)args.push('--verbose');
  args.push(...cliModelArgs('codebuddy',model,effort));
  return {...codebuddyInvocation(binary,args),stdinText:String(prompt||''),streamJson:!probe};
}
export function codebuddyEnv(){
  const env={...process.env,FORCE_COLOR:'0',DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',DISABLE_AUTOUPDATER:'1',CODEBUDDY_DISABLE_BACKGROUND_TASKS:'1',CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS:'1'};
  // Never inherit full-pass or background-channel configuration from the host.
  for(const k of Object.keys(env)){if(/^(CODEBUDDY_IS_SANDBOX|CODEBUDDY_GATEWAY_AUTH|CODEBUDDY_DISABLE_REQUEST_VALIDATION|CODEBUDDY_RETRY_WATCHDOG)$/i.test(k))delete env[k];}
  return env;
}
export function codebuddyEvent(ev){
  if(ev?.type==='assistant'&&Array.isArray(ev.message?.content)){
    const text=ev.message.content.filter(b=>b.type==='text'&&typeof b.text==='string').map(b=>b.text).join('');
    return {text,status:text?'正在回复…':'正在执行…'};
  }
  if(ev?.type==='result'){
    return {final:true,error:ev.is_error===true||typeof ev.subtype==='string'&&ev.subtype!=='success',text:typeof ev.result==='string'?ev.result:'',status:''};
  }
  return {};
}
export function codebuddyDecoder(){return new StringDecoder('utf8');}

/** A non-interactive server starts a *new* visible console so the CLI has TTY.
 * The wrapper exit confirms only window launch, not account authorization.
 */
export function codebuddyWindowsLoginCommand(binary){
  const c=codebuddyInvocation(binary);
  const quote=x=>"'"+String(x).replace(/'/g,"''")+"'";
  const script='& '+[c.cmd,...c.args].map(quote).join(' ');
  const inner=Buffer.from(script,'utf16le').toString('base64');
  const wrapper="$ErrorActionPreference='Stop'; Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NoExit','-EncodedCommand','"+inner+"') -WindowStyle Normal -PassThru | Out-Null";
  return {cmd:'powershell.exe',args:['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(wrapper,'utf16le').toString('base64')]};
}
