/**
 * Passive CLI inventory. Nothing discovered here is automatically trusted or
 * executed. A separate enrollment/launch policy must verify binary origin,
 * explicit user selection, current identity and isolation before dispatch.
 */
import fs from 'node:fs';
import path from 'node:path';

const PACKAGES=Object.freeze({
  codex:{name:'@openai/codex',bin:'bin/codex.js'},
  codebuddy:{name:'@tencent-ai/codebuddy-code',bin:'bin/codebuddy'}
});
const IDS=['agy','codex','codebuddy'];
const MAX_PATH_DIRS=128;
const MAX_MANIFEST_BYTES=64*1024;

function localAbsolute(p){
  return typeof p==='string' && p.length>0 && !p.includes('\0') &&
    path.isAbsolute(p) && (process.platform!=='win32'||/^[A-Za-z]:[\\/]/.test(p));
}
function key(p){const v=path.normalize(p);return process.platform==='win32'?v.toLowerCase():v;}
function within(parent,child){
  const rel=path.relative(parent,child);
  return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));
}
function canonical(p,wantFile=false){
  if(!localAbsolute(p))return '';
  try{
    const real=fs.realpathSync.native(p);
    if(!localAbsolute(real))return '';
    const st=fs.statSync(real);
    return (wantFile?st.isFile():st.isDirectory())?real:'';
  }catch{return '';}
}
function boundedManifest(p){
  try{
    const real=canonical(p,true);
    if(!real)return null;
    const st=fs.statSync(real);
    if(st.size>MAX_MANIFEST_BYTES)return null;
    return JSON.parse(fs.readFileSync(real,'utf8'));
  }catch{return null;}
}
function npmCandidate(id,prefix){
  const spec=PACKAGES[id];
  if(!spec)return null;
  const dir=canonical(path.join(prefix,'node_modules',...spec.name.split('/')));
  if(!dir)return null;
  const manifestPath=canonical(path.join(dir,'package.json'),true);
  if(!manifestPath||!within(dir,manifestPath))return null;
  const manifest=boundedManifest(manifestPath);
  if(!manifest||manifest.name!==spec.name||
      String(manifest.bin?.[id]||'').replace(/^\.\//,'')!==spec.bin||
      !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(String(manifest.version||'')))return null;
  const file=canonical(path.join(dir,...spec.bin.split('/')),true);
  if(!file||!within(dir,file))return null;
  return {path:file,version:manifest.version,kind:'npm-package',package:spec.name};
}

/** opts are host-selected configuration, never user/agent supplied arguments. */
export function discoverCliCandidates({appRoot,dataDir,env=process.env,cwd=process.cwd(),workspace=''}={}){
  const output=Object.fromEntries(IDS.map(id=>[id,[]]));
  const seen=Object.fromEntries(IDS.map(id=>[id,new Set()]));
  const rejectedRoots=[cwd,workspace].map(p=>canonical(p)).filter(Boolean);
  const pathDirs=String(env.PATH||env.Path||'').split(path.delimiter).slice(0,MAX_PATH_DIRS)
      .map(s=>s.trim().replace(/^"|"$/g,'')).filter(localAbsolute);
  const trustedRoots=[];
  const addRoot=(root,source,provider=null)=>{
    if(localAbsolute(root))trustedRoots.push({root,source,provider});
  };
  if(localAbsolute(appRoot))for(const id of IDS)addRoot(path.join(appRoot,'runtime','cli',id),'app-managed',id);
  if(localAbsolute(dataDir))for(const id of IDS)addRoot(path.join(path.dirname(dataDir),'cli',id),'app-managed-user',id);
  // PATH is considered an inventory source, never proof of the binary publisher.
  for(const dir of pathDirs)addRoot(dir,'path');
  if(process.platform==='win32'){
    addRoot('D:\\\\cli','common-local','agy');
    if(localAbsolute(env.APPDATA))addRoot(path.join(env.APPDATA,'npm'),'npm-global');
    if(localAbsolute(env.LOCALAPPDATA))addRoot(path.join(env.LOCALAPPDATA,'pnpm'),'pnpm-global');
    // The desktop client may ship internal binaries; label as compatibility
    // candidates only, not a supported standalone installation.
    if(localAbsolute(env.USERPROFILE)){
      addRoot(path.join(env.USERPROFILE,'.codex','.sandbox-bin'),'desktop-internal','codex');
      addRoot(path.join(env.USERPROFILE,'.codex','plugins','.plugin-appserver'),'desktop-internal','codex');
    }
  }
  const rootSeen=new Set();
  for(const {root,source,provider} of trustedRoots){
    const dir=canonical(root);
    if(!dir||rootSeen.has(key(dir)+'|'+(provider||'*')))continue;
    rootSeen.add(key(dir)+'|'+(provider||'*'));
    if(!source.startsWith('app-managed')&&rejectedRoots.some(p=>within(p,dir)))continue;
    for(const id of provider?[provider]:IDS){
      const add=(candidate)=>{
        if(!candidate||seen[id].has(key(candidate.path)))return;
        if(!source.startsWith('app-managed')&&rejectedRoots.some(p=>within(p,candidate.path)))return;
        seen[id].add(key(candidate.path));
        output[id].push({...candidate,source,status:'detected',verified:false});
      };
      // Do not invoke .cmd/.bat/.ps1 shims. Known npm metadata identifies a
      // direct entry point without a shell; metadata alone does NOT prove trust.
      add(npmCandidate(id,dir));
      const entryPath=path.join(dir,process.platform==='win32'?id+'.exe':id);
      const candidate=canonical(entryPath,true);
      // A final-file symlink/junction must not inherit the source label of its alias.
      if(candidate&&key(candidate)===key(entryPath))add({path:candidate,version:null,kind:'native-executable'});
    }
  }
  return output;
}
