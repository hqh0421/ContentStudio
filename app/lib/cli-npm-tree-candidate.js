/**
 * Candidate-only passive verification of an entire dedicated npm installation.
 * A trusted release/staging process must supply the expected digest; never
 * enroll a live tree by learning its first observed hash. This is identity
 * evidence, not registry publisher verification, sandbox or launch approval.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const SPECS=Object.freeze({
  codex:['@openai/codex','bin/codex.js'],
  codebuddy:['@tencent-ai/codebuddy-code','bin/codebuddy'],
});
const LIMITS={entries:50000,depth:40,file:512*1024*1024,total:1024*1024*1024,metadata:8*1024*1024};
const SHA=/^[a-f0-9]{64}$/;
const VERSION=/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const identity=s=>[s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
const key=p=>process.platform==='win32'?p.toLowerCase():p;
function local(p){
  return typeof p==='string'&&path.isAbsolute(p)&&!p.includes('\0')&&
    (process.platform!=='win32'||/^[A-Za-z]:[\\/]/.test(p));
}
function sameLocation(p){
  if(key(fs.realpathSync.native(p))!==key(path.normalize(p)))throw Error('Redirected npm tree path');
}
function checkName(name){
  if(!name||name==='.'||name==='..'||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069:\\]/u.test(name)||
    /[. ]$/.test(name)||name.normalize('NFC')!==name)throw Error('Ambiguous npm tree name');
}
function compare(a,b){return a<b?-1:a>b?1:0;}
function scan(root,provider,version){
  if(!Object.hasOwn(SPECS,provider)||!VERSION.test(version)||!local(root)||path.resolve(root)!==root)
    throw Error('Invalid dedicated npm tree');
  const [name,bin]=SPECS[provider],pkg='node_modules/'+name;
  const meta=new Map(),entries=[],directories=[],checkedFiles=[];
  const capture=new Set(['package.json','package-lock.json',pkg+'/package.json']);
  let total=0,files=0,count=0;
  const buffer=Buffer.allocUnsafe(1024*1024);
  function walk(dir,rel,depth){
    if(depth>LIMITS.depth||++count>LIMITS.entries)throw Error('Npm tree entry limit exceeded');
    sameLocation(dir);
    const before=fs.lstatSync(dir,{bigint:true});
    if(!before.isDirectory()||before.isSymbolicLink())throw Error('Non-directory in npm tree');
    const names=fs.readdirSync(dir).sort(compare);
    if(names.length>LIMITS.entries-count)throw Error('Npm tree entry limit exceeded');
    const seen=new Set();
    if(rel)entries.push(['d',rel]);
    for(const n of names){
      checkName(n);const folded=n.toLowerCase();
      if(seen.has(folded))throw Error('Case collision in npm tree');seen.add(folded);
      const abs=path.join(dir,n),relative=rel?rel+'/'+n:n;
      const st=fs.lstatSync(abs,{bigint:true});
      if(st.isDirectory()&&!st.isSymbolicLink()){walk(abs,relative,depth+1);continue;}
      if(++count>LIMITS.entries)throw Error('Npm tree entry limit exceeded');
      sameLocation(abs);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>BigInt(LIMITS.file))
        throw Error('Untrusted npm tree entry');
      const size=Number(st.size);
      total+=size;files++;
      if(total>LIMITS.total||(capture.has(relative)&&size>LIMITS.metadata))throw Error('Npm tree byte limit exceeded');
      const hash=createHash('sha256'),parts=[];
      const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
      try{
        if(identity(fs.fstatSync(fd,{bigint:true}))!==identity(st))throw Error('Npm tree file changed');
        let read=0;
        for(;;){
          const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;
          read+=n;if(read>size)throw Error('Npm tree file changed');
          const part=buffer.subarray(0,n);hash.update(part);
          if(capture.has(relative))parts.push(Buffer.from(part));
        }
        sameLocation(abs);
        if(read!==size||identity(fs.fstatSync(fd,{bigint:true}))!==identity(st)||
          identity(fs.lstatSync(abs,{bigint:true}))!==identity(st))throw Error('Npm tree file changed');
        entries.push(['f',relative,size,Number(st.mode),hash.digest('hex')]);
        checkedFiles.push([abs,identity(st)]);
        if(capture.has(relative))meta.set(relative,JSON.parse(Buffer.concat(parts).toString('utf8')));
      }finally{fs.closeSync(fd);}
    }
    directories.push([dir,identity(before),names]);
  }
  walk(root,'',0);
  // Detect directory-entry changes while the scan was running; later writes
  // remain a launch-time race and require host protection beyond this module.
  for(const [dir,id,names] of directories){
    sameLocation(dir);
    if(identity(fs.lstatSync(dir,{bigint:true}))!==id||
      JSON.stringify(fs.readdirSync(dir).sort(compare))!==JSON.stringify(names))
      throw Error('Npm tree directory changed');
  }
  for(const [file,id] of checkedFiles){
    sameLocation(file);
    if(identity(fs.lstatSync(file,{bigint:true}))!==id)throw Error('Npm tree file changed');
  }
  const rootManifest=meta.get('package.json'),lock=meta.get('package-lock.json'),manifest=meta.get(pkg+'/package.json');
  const locked=lock?.packages?.[pkg];
  let registry=false;try{
    const u=new URL(locked?.resolved);
    registry=u.protocol==='https:'&&u.hostname==='registry.npmjs.org'&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash;
  }catch{}
  if(rootManifest?.dependencies?.[name]!==version||lock?.lockfileVersion!==3||
     lock?.packages?.['']?.dependencies?.[name]!==version||locked?.version!==version||
     !registry||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(locked?.integrity||'')||
     manifest?.name!==name||manifest?.version!==version||
     String(manifest.bin?.[provider]||'').replace(/^\.\//,'')!==bin||
     !entries.some(e=>e[0]==='f'&&e[1]===pkg+'/'+bin))throw Error('Pinned npm package declaration mismatch');
  entries.sort((a,b)=>compare(a[1],b[1]));
  const digest=createHash('sha256').update(JSON.stringify(['cs-npm-tree-v1',provider,version,entries])).digest('hex');
  return Object.freeze({provider,version,digest,files,total,entry:path.join(root,...(pkg+'/'+bin).split('/'))});
}

/** Used ONLY on a separately verified, isolated staging tree to generate a
 * release pin. Not a trust-on-first-use API; do not expose to runtime HTTP. */
export function fingerprintStagedNpmTree({root,provider,version}){return scan(root,provider,version);}

/** Host-supplied expected pin, separate from installed content and caller JS. */
export function verifyPinnedNpmTree({root,provider,version,pin}){
  if(!pin||pin.provider!==provider||pin.version!==version||!SHA.test(pin.digest||'')||
     !Number.isSafeInteger(pin.files)||pin.files<1||
     !Number.isSafeInteger(pin.total)||pin.total<1)throw Error('Trusted npm tree pin required');
  const actual=scan(root,provider,version);
  if(actual.digest!==pin.digest||actual.files!==pin.files||actual.total!==pin.total)
    throw Error('Npm tree differs from trusted stage');
  return actual;
}
