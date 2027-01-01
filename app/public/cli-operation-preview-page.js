import {mountPublicCliChatCandidate} from './cli-public-chat-candidate.js';
const $=id=>document.getElementById(id);
let selectedMode=false,challenge=null,exportChallenge=null,view=null,epoch=null,loading=false;
const labels={idle:'可准备固定合成任务。',prepared:'请核对范围，再主动申请原生确认。',confirming:'等待 Windows 原生确认。默认拒绝。',running:'合成任务执行中。',done:'合成任务已完成，真实模型调用为零。',denied:'未获批准，未派发任务。',revoked:'预览已撤销，不会再次派发。',cancelled_local:'已提交本地取消。',failed:'合成任务失败。',unknown:'任务结果未确认，不自动重试。'};
async function call(action,body){
 const r=await fetch('/api/operation/'+action,{...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),cache:'no-store',credentials:'same-origin'});
 if(!r.ok)throw Error('Preview unavailable');return r.json();
}
function draw(state){
 const x=state.summary;if(!x?.synthetic)throw Error('Not a synthetic preview');
 selectedMode=!!state.selection;
 $('selection-card').hidden=!selectedMode;
 if(selectedMode){
   const list=$('selection-list');
   if(!list.children.length)for(const item of state.selection.available){const label=document.createElement('label'),box=document.createElement('input'),txt=document.createElement('span');box.type='checkbox';box.value=item.id;txt.textContent=item.name+' · '+item.size+' bytes · '+item.sha256;label.append(box,txt);list.append(label);}
   for(const box of list.querySelectorAll('input')){box.disabled=state.phase!=='idle';if(state.selection.approved)box.checked=state.selection.approved.some(x=>x.id===box.value);}
   $('selection-status').textContent=state.selection.approved?'已绑定本次选择；确认后才运行。':'请选择一项或多项。';
 }
 const output=state.export;
 $('export-card').hidden=!output;
 if(output){
   const detail=[['固定目标',output.filename],['字节数',output.size],['SHA-256',output.sha256],...(output.binding?[['任务',output.binding.jobId],['输入清单 SHA-256',output.binding.manifestSha256]]:[])];
   $('export-spec').replaceChildren(...detail.flatMap(([k,v])=>{const a=document.createElement('dt'),b=document.createElement('dd');a.textContent=k;b.textContent=String(v);return[a,b]}));
   $('export-prepare').disabled=output.phase!=='ready';
   $('export-confirm').disabled=output.phase!=='prepared'||!exportChallenge;
   $('export-status').textContent=({idle:'等待执行完成和隔离结果认证。',ready:'结果在隔离区，尚未导出。',prepared:'待独立原生确认，尚未导出。',confirming:'等待 Windows 确认（默认拒绝）。',exported:'合成结果已导出，未覆盖既有文件。',blocked:'未批准或导出结果未确认，不自动重试。',revoked:'导出授权已撤销。'})[output.phase]||({exported_cleanup_pending:'合成文件已导出，但隔离区清理未确认；不会重复导出。',revoked_cleanup_pending:'授权已撤销，但隔离区清理未确认。'})[output.phase]||'导出不可用。';
 }

 const fields=[['协议示例','AGY 合成事件'],['模型',x.model],['推理档位',x.effort],['工作目录',x.workspace],
    ['合成运行时',x.fixturePath],['文件 SHA-256',x.sha256],['执行边界',x.executionBoundary==='windows-appcontainer'?'Windows AppContainer':'合成 Node（非 OS 隔离）'],
    x.inputSha256?['输入 SHA-256',x.inputSha256]:['脚本 SHA-256',x.scriptSha256]];
 $('spec').replaceChildren(...fields.flatMap(([k,v])=>{const a=document.createElement('dt'),b=document.createElement('dd');a.textContent=k;b.textContent=String(v);return[a,b]}));
 $('prompt').textContent=x.prompt;
 $('status').textContent=labels[state.phase]||'预览不可用。';
 $('prepare').disabled=state.phase!=='idle'||(selectedMode&&!$('selection-list').querySelector('input:checked'));
 $('confirm').disabled=state.phase!=='prepared'||!challenge;
 $('revoke').disabled=['idle','revoked','denied'].includes(state.phase);
 if(state.snapshot){
   if(epoch!==state.snapshot.epoch){view?.dispose();epoch=state.snapshot.epoch;view=mountPublicCliChatCandidate($('timeline'),{epoch,provider:'agy',onCancel:async()=>{draw(await call('cancel',{}))}})}
   view.update(state.snapshot);
 }else if(view){view.dispose();view=null;epoch=null;}
}
async function refresh(){if(loading)return;loading=true;try{draw(await call('state'))}catch{$('status').textContent='预览服务已结束或不可用。';for(const id of ['prepare','confirm','revoke','export-prepare','export-confirm'])$(id).disabled=true;view?.dispose();view=null;}finally{loading=false}}
$('prepare').addEventListener('click',async()=>{$('prepare').disabled=true;try{const prepared=await call('prepare',selectedMode?{selected:[...$('selection-list').querySelectorAll('input:checked')].map(x=>x.value)}:{});challenge=prepared.challenge;await refresh()}catch{await refresh()}});
$('confirm').addEventListener('click',async()=>{const once=challenge;challenge=null;$('confirm').disabled=true;try{draw(await call('confirm',{challenge:once}))}catch{await refresh()}});
$('revoke').addEventListener('click',async()=>{challenge=null;exportChallenge=null;try{draw(await call('revoke',{}))}catch{await refresh()}});
$('export-prepare').addEventListener('click',async()=>{$('export-prepare').disabled=true;try{const p=await call('export-prepare',{});exportChallenge=p.challenge;await refresh()}catch{await refresh()}});
$('export-confirm').addEventListener('click',async()=>{const once=exportChallenge;exportChallenge=null;$('export-confirm').disabled=true;try{draw(await call('export-confirm',{challenge:once}))}catch{await refresh()}});
$('selection-list').addEventListener('change',()=>refresh());
refresh();setInterval(refresh,500);
