/**
 * A passive native-binary enrollment candidate. Never starts processes.
 * The caller must make the selection using a trusted human confirmation UI.
 * The returned record is evidence of file identity, not publisher certification,
 * an operating-system sandbox, or permission to execute arbitrary tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {discoverCliCandidates} from './cli-discovery.js';

const PROVIDERS=new Set(['agy','codex','codebuddy']);
const SOURCES=new Set(['app-managed','app-managed-user','path','npm-global','pnpm-global','desktop-internal']);
const MAX_BYTES=512*1024*1024;
export function nativeEnrollmentCandidateAllowed(candidate){
  return Boolean(candidate&&candidate.kind==='native-executable'&&candidate.source!=='desktop-internal'&&SOURCES.has(candidate.source));
}
const BLOCK_BYTES=1024*1024;
const SHA=/^[a-f0-9]{64}$/;

function samePath(a,b){
  return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
}
function absoluteLocal(file){
  return typeof file==='string' && path.isAbsolute(file) && !file.includes('\0') &&
    (process.platform!=='win32'||/^[A-Za-z]:[\\/]/.test(file));
}
function identity(st){
  return [st.dev,st.ino,st.mode,st.size,st.mtimeNs,st.ctimeNs].map(String).join(':');
}

export function fingerprintNativeBinary(file){
  if(!absoluteLocal(file))throw Error('Invalid local candidate path');
  const real=fs.realpathSync.native(file);
  if(!samePath(real,path.normalize(file)))throw Error('Candidate path changed');
  const initial=fs.lstatSync(real,{bigint:true});
  if(!initial.isFile() || initial.nlink!==1n || initial.size<1n || initial.size>BigInt(MAX_BYTES))
    throw Error('Candidate is not a bounded regular binary');
  if(process.platform!=='win32' && !(initial.mode&0o111n))throw Error('Candidate is not executable');
  const flags=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0);
  const fd=fs.openSync(real,flags);
  try{
    const before=fs.fstatSync(fd,{bigint:true});
    if(identity(before)!==identity(initial))throw Error('Candidate changed');
    const h=createHash('sha256'),buffer=Buffer.allocUnsafe(BLOCK_BYTES);
    let length=0;
    for(;;){
      const n=fs.readSync(fd,buffer,0,buffer.length,null);
      if(!n)break;
      length+=n;
      if(length>MAX_BYTES)throw Error('Candidate exceeds fingerprint bound');
      h.update(buffer.subarray(0,n));
    }
    const after=fs.fstatSync(fd,{bigint:true});
    const current=fs.lstatSync(real,{bigint:true});
    if(!samePath(fs.realpathSync.native(file),real)||identity(after)!==identity(before)||
      identity(current)!==identity(before)||BigInt(length)!==before.size)throw Error('Candidate changed');
    return {sha256:h.digest('hex'),size:length};
  }finally{fs.closeSync(fd);}
}

/**
 * Re-discover at the time of preview; do not accept an arbitrary user path,
 * a shell wrapper, a self-declared npm manifest, or an internal desktop binary.
 * Npm package identity requires a separate pinned dependency-tree procedure.
 * The exact selection must still be confirmed outside this module.
 */
export function previewNativeEnrollment({provider,file},discoveryOptions){
  if(!PROVIDERS.has(provider)||!absoluteLocal(file))throw Error('Invalid CLI selection');
  const match=discoverCliCandidates(discoveryOptions)[provider].find(c=>samePath(c.path,path.normalize(file)));
  if(!nativeEnrollmentCandidateAllowed(match))
    throw Error('Candidate requires separate verified installation');
  const hash=fingerprintNativeBinary(match.path);
  return Object.freeze({version:1,provider,path:match.path,source:match.source,kind:match.kind,...hash});
}

/**
 * Recheck the exact reviewed file. A positive check grants no launch ability:
 * the actual exec race, DLL/dependency identity and sandbox remain host duties.
 */
export function recheckNativeEnrollment(record,discoveryOptions){
  if(!record||record.version!==1||record.kind!=='native-executable'||!SHA.test(record.sha256||'')||
      !Number.isSafeInteger(record.size)||record.size<1||record.size>MAX_BYTES)return false;
  try{
    const fresh=previewNativeEnrollment({provider:record.provider,file:record.path},discoveryOptions);
    return fresh.source===record.source&&fresh.size===record.size&&fresh.sha256===record.sha256;
  }catch{return false;}
}
