/** Standalone local synthetic preview: no product router, vendor CLI, login,
 * network tool, user data or dispatch path. Only the fixed fixture below can run.
 * Test injection is a host dependency, never an HTTP/env switch. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fingerprintNativeBinary} from './cli-enrollment-candidate.js';
import {createCliOperationPreview} from './cli-operation-preview-candidate.js';
import {createCliChatBindingCandidate} from './cli-chat-durable-binding-candidate.js';
import {createPublicCliJobRegistry} from './cli-public-job-registry-candidate.js';
import {isDesktopHttpRequest,resolveLocalRunnerWorkspace} from './native-http-boundary.js';
import {createSyntheticFileExchange} from './cli-file-exchange-preview-candidate.js';
import {createSyntheticSelectedImport,nativeSelectedImportPrompt} from './cli-selected-import-preview-candidate.js';

const FIXTURE_PROMPT='演示公开回答、模拟工具事件及本地任务回执；不调用真实 CLI、模型或网络。';
const ANSWER='这是固定合成回答。没有调用真实模型。';
const fixtureScript=`
const assert=require('node:assert/strict');
const allowed=['systemroot','windir','systemdrive','homedrive','homepath','userprofile','temp','tmp','path','userdomain','username'];
for(const k of Object.keys(process.env)) assert(allowed.includes(k.toLowerCase()));
if(process.platform==='win32'){
 assert.equal(process.env.PATH,'');assert.equal(process.env.USERPROFILE,process.cwd());
 assert.equal(process.env.TEMP,process.cwd());assert.equal(process.env.TMP,process.cwd());
 assert.equal(process.env.USERNAME,'fixture');assert.equal(process.env.USERDOMAIN,'SYNTHETIC');
}
const emit=x=>process.stdout.write(JSON.stringify(x)+'\\n');
emit({event:'init'});
emit({event:'step_update',step_update:{step_type:'tool',state:'ACTIVE',step_index:1}});
setTimeout(()=>emit({event:'step_update',step_update:{step_type:'agent_response',state:'ACTIVE',text_delta:'这是固定合成回答。'}}),350);
setTimeout(()=>emit({event:'step_update',step_update:{step_type:'tool',state:'DONE',step_index:1}}),700);
setTimeout(()=>emit({event:'step_update',step_update:{step_type:'agent_response',state:'ACTIVE',text_delta:'没有调用真实模型。'}}),1050);
setTimeout(()=>{process.stderr.write('SYNTHETIC_PRIVATE_STDERR_CANARY');emit({event:'result',result:{status:'SUCCESS',response:${JSON.stringify(ANSWER)},usage:{input_tokens:7,output_tokens:3}}})},1800);
`;
const approvedInput=Buffer.from('CONTENTSTUDIO_SYNTHETIC_APPROVED_INPUT_V1\n','utf8');
const privateInput=Buffer.from('CONTENTSTUDIO_SYNTHETIC_PRIVATE_CANARY_V1\n','utf8');
const approvedDigest=createHash('sha256').update(approvedInput).digest('hex');
const publicDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../public');
const publicFiles=new Map([
  ['/','cli-operation-preview.html'],['/cli-operation-preview.html','cli-operation-preview.html'],
  ['/cli-operation-preview-page.js','cli-operation-preview-page.js'],['/cli-operation-preview.css','cli-operation-preview.css'],
  ['/cli-public-chat-candidate.js','cli-public-chat-candidate.js'],['/cli-public-chat-candidate.css','cli-public-chat-candidate.css']
]);
const token=()=>randomBytes(32).toString('hex');
function send(res,status,body){
  if(res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
}
const denied=res=>send(res,409,{error:'Synthetic operation preview unavailable'});
async function jsonBody(req){
  if(req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()!=='application/json')throw Error('JSON required');
  let size=0;const parts=[];
  for await(const part of req){size+=part.length;if(size>1024)throw Error('Body too large');parts.push(part);}
  const body=JSON.parse(Buffer.concat(parts).toString('utf8'));
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Object required');
  return body;
}

export function createSyntheticOperationHttp({db,workspace,confirmNative,confirmExportNative=null,fixtureBinary=process.execPath,sandboxHelper=null,selectedImport=false,confirmImportNative=null,now=()=>performance.now()}={}){
  if(!db||typeof confirmNative!=='function')throw Error('Trusted synthetic host required');
  const root=resolveLocalRunnerWorkspace(workspace);
  const osMode=sandboxHelper!==null;
  const binary=fs.realpathSync.native(osMode?sandboxHelper:fixtureBinary);
  if(osMode){
    if(process.platform!=='win32'||typeof sandboxHelper!=='string'||path.normalize(sandboxHelper).toLowerCase()!==binary.toLowerCase()||
      path.basename(binary).toLowerCase()!=='contentstudio.exe'||path.basename(root)!=='workspace'||
      !/^cs-operation-(preview|http)-/.test(path.basename(path.dirname(root))))throw Error('Only trusted isolated native fixture allowed');
  }else if(binary!==fs.realpathSync.native(process.execPath))throw Error('Only this Node fixture runtime allowed');
  function exactFixture(name,expected){
    const target=path.join(root,name);
    // The native fixture additionally checks Win32 file handles, link count,
    // reparse flags, share mode and fixed bytes before staging.
    const before=fs.lstatSync(target);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==expected.length||
       fs.realpathSync.native(target).toLowerCase()!==target.toLowerCase())throw Error('Fixture input identity changed');
    const fd=fs.openSync(target,'r');
    try{const opened=fs.fstatSync(fd);if(opened.dev!==before.dev||opened.ino!==before.ino||opened.nlink!==1||
       !fs.readFileSync(fd).equals(expected))throw Error('Fixture input bytes changed');}
    finally{fs.closeSync(fd);}
  }
  if(osMode)for(const [name,bytes] of [['fixture-input.txt',approvedInput],['fixture-private.txt',privateInput]]){
    try{fs.writeFileSync(path.join(root,name),bytes,{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
    exactFixture(name,bytes);
  }
  const selected=selectedImport&&osMode?createSyntheticSelectedImport({root,helper:binary}):null;
  if(selectedImport&&!selected)throw Error('Selected native fixture required');
  const initial=fingerprintNativeBinary(binary);
  // Recheck the exact fixture binary, not a user supplied CLI. No PATH scan.
  function lookupIdentity(provider){
    if(provider!=='agy')throw Error('Only synthetic AGY protocol fixture');
    if(osMode){exactFixture('fixture-input.txt',approvedInput);exactFixture('fixture-private.txt',privateInput);}
    const now=fingerprintNativeBinary(binary);
    if(now.sha256!==initial.sha256||now.size!==initial.size)throw Error('Fixture runtime changed');
    return {provider:'agy',kind:'native-executable',source:osMode?'synthetic-appcontainer-fixture':'synthetic-node-fixture',path:binary,...now};
  }
  const store=createCliChatBindingCandidate({db});
  const cid=Number(db.prepare("INSERT INTO conversations(account_id,title) VALUES('main','isolated synthetic operation')").run().lastInsertRowid);
  const scope=store.enroll({accountId:'main',conversationId:cid});
  let request=Object.freeze({jobId:'fixture-'+randomUUID(),provider:'agy',prompt:osMode?FIXTURE_PROMPT+'\n合成只读输入 fixture-input.txt SHA-256: '+approvedDigest:FIXTURE_PROMPT,
    title:'Synthetic operation',workspace:root,model:'fixture-model',effort:'medium'});
  const baseRequest=request;
  const record=lookupIdentity(request.provider);
  let summary=Object.freeze({synthetic:true,provider:'agy',model:request.model,effort:request.effort,
    prompt:request.prompt,workspace:root,fixturePath:record.path,sha256:record.sha256,
    scriptSha256:osMode?null:createHash('sha256').update(fixtureScript).digest('hex'),
    executionBoundary:osMode?'windows-appcontainer':'synthetic-node-only',inputSha256:osMode?approvedDigest:null});
  const baseSummary=summary;
  let phase='idle',challenge=null,ref=null,handle=null,disposed=false,selection=null,expires=0;
  const children=new Set();let selectedCompletion=null;
  function exportBinding(){
    if(!selected||!selection||!selectedCompletion||!handle||phase!=='done'||children.size!==0||
       selectedCompletion.jobId!==handle.binding.jobId||selectedCompletion.jobId!==request.jobId||
       selectedCompletion.manifestSha256!==selection.digest||store.status(handle.binding).status!=='done')throw Error('Selected result not settled');
    selected.verify(selection);return selectedCompletion;
  }
  const exchange=osMode&&typeof confirmExportNative==='function'?createSyntheticFileExchange({root,helper:binary,confirmNative:confirmExportNative,now,currentBinding:selected?exportBinding:null,canCleanup:()=>children.size===0}):null;
  let closing=null;
  function stopChild(child){
    if(!children.has(child))return;
    if(osMode){try{if(!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.end('cancel\n');}catch{}}
    else{try{child.kill('SIGTERM')}catch{}}
  }
  const flow=createCliOperationPreview({store,registry:createPublicCliJobRegistry(),
    lookupIdentity,configuredWorkspace:()=>root,clock:now,confirmNative:async(spec,{signal})=>{
      if(!selected)return confirmNative(spec,{signal});
      const bound=selection;if(!bound||!spec.request.prompt.endsWith(bound.digest))return false;
      selected.verify(bound);
      if(await confirmNative(spec,{signal})!==true||signal.aborted||now()>=expires)return false;
      selected.verify(bound);
      const confirm=confirmImportNative??((s,o)=>nativeSelectedImportPrompt(binary,s,o));
      if(await confirm(bound,{signal})!==true||signal.aborted||now()>=expires)return false;
      return selected.verify(bound);
    },
    spawnChild:(spec,binding,env)=>{
      if(spec.request!==undefined && spec.request.provider==='agy'&&spec.request.prompt===request.prompt&&
          spec.request.workspace===root&&spec.request.model==='fixture-model'&&spec.request.effort==='medium'&&
          spec.request.jobId===request.jobId&&store.status(binding).status==='claimed'){
        lookupIdentity('agy');
        if(selected){if(!selection||!spec.request.prompt.endsWith(selection.digest))throw Error('Selection binding missing');selected.verify(selection);}
        if(exchange)exchange.recordLaunch({jobId:binding.jobId,manifestSha256:selected?selection.digest:approvedDigest});
        const child=spawn(binary,selected?['--run-cli-os-import-fixture',root,...(exchange?['--output-nonce',exchange.nonce]:[]),...selection.proofs]:osMode?['--run-cli-os-operation-fixture',root,...(exchange?[exchange.nonce]:[])]:['-e',fixtureScript],
          {cwd:root,env,shell:false,windowsHide:true,stdio:[osMode?'pipe':'ignore','pipe','pipe']});
        child.stdin?.on('error',()=>{});
        const launched=selected?Object.freeze({jobId:binding.jobId,manifestSha256:selection.digest}):null;
        children.add(child);child.once('close',(code,signal)=>{
          children.delete(child);
          if(launched&&code===0&&!signal)selectedCompletion=launched;
          if(exchange&&(['revoked','cancelled_local','failed','unknown'].includes(phase)||code!==0||signal))exchange.revoke();
        });return child;
      }
      throw Error('Synthetic fixture scope mismatch');
    },requestStop:stopChild});
  function expire(){if(selected&&phase==='prepared'&&now()>=expires){flow.revoke();ref=null;challenge=null;selection=null;request=baseRequest;summary=baseSummary;phase='idle';}}
  function state(){
    expire();let snapshot=null;
    if(handle){
      try{snapshot=handle.read();if(snapshot.status!=='running')phase=snapshot.status;}
      catch{handle=null;phase='revoked';}
    }
    const settled=phase==='done'&&children.size===0&&(!selected||!!selectedCompletion);
    return {phase,summary,snapshot,selection:selected?{available:selected.available,approved:selection?.manifest??null}:null,export:exchange?.state(settled)??null};
  }
  function done(){return state().phase==='done'&&children.size===0&&(!selected||!!selectedCompletion);}
  function revoke(){challenge=null;ref=null;exchange?.revoke();flow.revoke();handle=null;phase='revoked';}
  const server=createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('Cache-Control','no-store');
    if(!isDesktopHttpRequest(req))return send(res,403,{error:'Local preview request rejected'});
    if(disposed)return denied(res);
    if(req.method==='GET'&&publicFiles.has(req.url)){
      const file=publicFiles.get(req.url);
      const type=file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript';
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
      return res.end(fs.readFileSync(path.join(publicDir,file)));
    }
    if(req.method==='GET'&&req.url==='/api/operation/state')return send(res,200,state());
    if(req.method!=='POST'||!['/api/operation/prepare','/api/operation/confirm','/api/operation/revoke','/api/operation/cancel','/api/operation/export-prepare','/api/operation/export-confirm'].includes(req.url))return denied(res);
    try{
      const body=await jsonBody(req);
      if(req.url==='/api/operation/export-prepare'){
        if(!exchange||Object.keys(body).length)return denied(res);
        return send(res,200,exchange.prepare(done()));
      }
      if(req.url==='/api/operation/export-confirm'){
        if(!exchange||Object.keys(body).join(',')!=='challenge')return denied(res);
        await exchange.confirm(body.challenge,done);return send(res,200,state());
      }
      if(req.url==='/api/operation/prepare'){
        expire();if(phase!=='idle')return denied(res);
        if(selected){
          if(Object.keys(body).join(',')!=='selected')return denied(res);
          const chosen=selected.choose(body.selected);
          const next=Object.freeze({...baseRequest,prompt:FIXTURE_PROMPT+'\nSelected synthetic manifest SHA-256: '+chosen.digest});
          const nextRef=flow.prepare(scope,next);
          selection=chosen;request=next;ref=nextRef;summary=Object.freeze({...baseSummary,prompt:request.prompt});
        }else{
          if(Object.keys(body).length)return denied(res);
          ref=flow.prepare(scope,request);
        }
        challenge=token();expires=now()+120000;phase='prepared';
        return send(res,200,{challenge,summary,selection:selection?.manifest??null});
      }
      if(req.url==='/api/operation/confirm'){
        expire();if(phase!=='prepared'||Object.keys(body).join(',')!=='challenge'||body.challenge!==challenge)return denied(res);
        const once=ref;challenge=null;ref=null;phase='confirming';
        try{
          const run=await flow.confirmAndStart(once);
          if(phase!=='confirming'||disposed){run.revoke();return denied(res);}
          handle=run;phase='running';return send(res,200,state());
        }catch{if(phase==='confirming')phase='denied';return denied(res);}
      }
      if(Object.keys(body).length)return denied(res);
      if(req.url==='/api/operation/revoke'){revoke();return send(res,200,state());}
      if(!handle||phase!=='running')return denied(res);
      handle.cancel();return send(res,200,state());
    }catch{return denied(res);}
  });
  server.requestTimeout=5000;server.headersTimeout=5000;server.maxRequestsPerSocket=32;
  return Object.freeze({server,
    close(){
      if(closing)return closing;
      disposed=true;revoke();
      const waits=[...children].map(child=>new Promise(resolve=>{
        if(!children.has(child))return resolve();
        child.once('close',resolve);stopChild(child);
      }));
      server.close();server.closeIdleConnections();
      closing=Promise.all(waits).then(()=>exchange?.cleanup());return closing;
    },
  });
}
