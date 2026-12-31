/**
 * Host-only public CLI job registry. The object handles are process-local
 * references, not serializable tokens, browser credentials, or authentication.
 * The host is responsible for establishing trusted ownership before allocation,
 * revoking on logout/deletion, and closing/killing the exact child as needed.
 */
import { randomUUID } from 'node:crypto';
import { createPublicCliTimeline } from './cli-public-timeline-candidate.js';

const ref=()=>Object.freeze(Object.create(null));
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=128&&/^[a-zA-Z0-9_-]+$/.test(x);
const validInt=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const denied=()=>Error('Public job unavailable');

export function createPublicCliJobRegistry({
  clock=()=>performance.now(), maxOwners=16, maxJobs=8,
  ownerMs=30*60*1000, activeMs=15*60*1000, retainedMs=5*60*1000,
  maxEvents=32,maxAnswerChars=32000,
}={}){
  if(typeof clock!=='function'||!validInt(maxOwners,1,32)||!validInt(maxJobs,1,16)||
    !validInt(ownerMs,1,3600000)||!validInt(activeMs,1,3600000)||!validInt(retainedMs,1,900000)||
    !validInt(maxEvents,4,64)||!validInt(maxAnswerChars,1,32000))throw Error('Invalid public registry bounds');
  const owners=new Map(), jobs=new Map(), byReader=new Map(),byWriter=new Map();
  let lastClock=-Infinity;
  function now(){
    const t=clock();
    if(!Number.isFinite(t)||t<lastClock)throw Error('Invalid monotonic public registry clock');
    lastClock=t;return t;
  }
  function remove(job){
    if(jobs.get(job.jobId)!==job)return;
    job.detachData?.();
    jobs.delete(job.jobId);byReader.delete(job.reader);byWriter.delete(job.writer);
  }
  function sweepAt(t){
    for(const [owner,entry] of owners)if(t>=entry.expires)owners.delete(owner);
    for(const job of jobs.values())if(!owners.has(job.owner)||t>=job.expires)remove(job);
  }
  function checkedTime(){const t=now();sweepAt(t);return t;}
  const ownerEntry=owner=>{const o=owners.get(owner);if(!o)throw denied();return o;};
  function fromWriter(writer){const j=byWriter.get(writer);if(!j)throw denied();return j;}
  function internalFinish(j,meta,t){
    if(j.status!=='running')return j.status;
    j.status=j.timeline.finish(meta);
    j.detachData?.();
    j.expires=Math.min(ownerEntry(j.owner).expires,t+retainedMs);
    return j.status;
  }
  function feed(writer,bytes,fromChild=false){
    checkedTime();const j=fromWriter(writer);
    if(j.attached!==fromChild)throw denied();
    if(j.status!=='running')return false;
    j.timeline.feed(bytes);return true;
  }
  function finish(writer,meta,fromChild=false){
    const t=checkedTime(),j=fromWriter(writer);
    if(j.attached!==fromChild)throw denied();
    return internalFinish(j,meta,t);
  }
  return Object.freeze({
    /** Trusted host only. One reference belongs to one conversation lifetime. */
    openOwner({conversationId,generation}){
      const t=checkedTime();
      if(!validId(conversationId)||!validId(generation)||owners.size>=maxOwners)throw denied();
      const owner=ref();
      owners.set(owner,{conversationId,generation,expires:t+ownerMs});
      return owner;
    },
    /** Trusted host only. Job IDs cannot collide within the retained window. */
    register(owner,{jobId,messageId,conversationId,generation,provider}){
      const t=checkedTime(),o=ownerEntry(owner);
      if(!validId(jobId)||!validId(messageId)||conversationId!==o.conversationId||
        generation!==o.generation||jobs.has(jobId)||jobs.size>=maxJobs)throw denied();
      const timeline=createPublicCliTimeline(provider,{maxEvents,maxAnswerChars});
      const reader=ref(),writer=ref(),epoch=randomUUID();
      const j={owner,jobId,messageId,conversationId,generation,reader,writer,epoch,timeline,
        expires:Math.min(t+activeMs,o.expires),status:'running',attached:false};
      jobs.set(jobId,j);byReader.set(reader,j);byWriter.set(writer,j);
      return Object.freeze({reader,writer,epoch});
    },
    /** A trusted host must resolve the reader and owner references server-side. */
    snapshot(owner,reader,{jobId,messageId,conversationId,generation,epoch,after=0}){
      checkedTime();ownerEntry(owner);
      const j=byReader.get(reader);
      if(!j||j.owner!==owner||j.jobId!==jobId||j.messageId!==messageId||
        j.conversationId!==conversationId||j.generation!==generation||j.epoch!==epoch)throw denied();
      return {epoch:j.epoch,...j.timeline.snapshot(after)};
    },
    feed(writer,bytes){return feed(writer,bytes);},
    finish(writer,meta){return finish(writer,meta);},
    /** Observe the exact already-created child. No spawn, kill, or stdin. */
    attachChild(writer,child){
      checkedTime();const j=fromWriter(writer);
      if(j.attached||j.status!=='running'||!child||typeof child.once!=='function'||
        !child.stdout||typeof child.stdout.on!=='function'||typeof child.stdout.off!=='function'||
        typeof child.exitCode==='number'||typeof child.signalCode==='string')throw denied();
      j.attached=true;
      const onData=bytes=>{try{feed(writer,bytes,true);}catch{child.stdout.off('data',onData);}};
      j.detachData=()=>child.stdout.off('data',onData);
      const end=meta=>{child.stdout.off('data',onData);try{finish(writer,meta,true);}catch{/* expired / revoked: do not resurrect */}};
      child.stdout.on('data',onData);
      child.once('error',()=>end({spawnFailed:true}));
      child.once('close',exitCode=>end({exitCode}));
    },
    /** Cancellation is local observation; scheduler still owns process stop. */
    cancelLocal(writer){const t=checkedTime();return internalFinish(fromWriter(writer),{cancelRequested:true},t);},
    revoke(owner){
      checkedTime();
      if(!owners.delete(owner))return false;
      for(const j of jobs.values())if(j.owner===owner)remove(j);
      return true;
    },
    sweep(){checkedTime();return {owners:owners.size,jobs:jobs.size};},
  });
}
