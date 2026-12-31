/** Pure UI for an already-authorized public CLI snapshot. No API, raw log,
 * shell, model or hidden-reasoning access. Mount a new view for a new epoch.
 */
const labels=Object.freeze({agy:'AGY',codex:'Codex',codebuddy:'WorkBuddy Code'});
const statusLabels=Object.freeze({
  running:'执行中',done:'已完成',failed:'执行失败',unknown:'结果未确认',cancelled_local:'已取消本机任务'
});
const progressLabels=Object.freeze({
  provider_started:'任务已开始',public_update:'收到公开进度',
  provider_terminal_seen:'收到模型结束事件，正在确认结果',provider_failure_seen:'收到模型失败事件',
  provider_error_event:'收到模型异常事件'
});
const usageLabels=Object.freeze({input:'输入',output:'输出',cache_read:'缓存读取',cache_write:'缓存写入',total:'总计'});
const own=(obj,key)=>Object.hasOwn(obj,key);
const boundedInt=n=>Number.isSafeInteger(n)&&n>=0;
const epochOk=x=>typeof x==='string'&&/^[a-f0-9-]{36}$/i.test(x);
const make=(doc,tag,cls,text='')=>{const el=doc.createElement(tag);if(cls)el.className=cls;el.textContent=text;return el;};

function eventLabel(e){
  if(!e||!boundedInt(e.seq)||e.seq===0)return null;
  if(e.kind==='progress'&&own(progressLabels,e.code))return progressLabels[e.code];
  if(e.kind==='tool'&&e.state==='start')return '工具执行中';
  if(e.kind==='tool'&&e.state==='end')return '工具执行结束';
  // The terminal label comes from durable state, not an event list entry.
  return null;
}
function stateFor(snapshot,previous){
  const status=snapshot.status,durable=snapshot.durableStatus;
  if(status==='running'&&['reserved','claimed'].includes(durable))return 'running';
  if(status==='done'&&durable==='done'){
    const terminal=Array.isArray(snapshot.events)&&snapshot.events.slice(-256).some(e=>e?.kind==='terminal'&&e.status==='done'&&e.providerConfirmation==='success'&&boundedInt(e.seq)&&e.seq<=snapshot.sequence);
    if(terminal||previous==='done')return 'done';
  }
  if(status==='failed'&&durable==='failed')return 'failed';
  if(status==='cancelled_local'&&durable==='cancelled_local')return 'cancelled_local';
  return 'unknown';
}
function usageText(raw){
  if(!raw||typeof raw!=='object')return '';
  const values=Object.entries(usageLabels).filter(([k])=>own(raw,k)&&boundedInt(raw[k]))
    .map(([k,label])=>label+' '+raw[k].toLocaleString('zh-CN'));
  return values.length?'模型报告用量 · '+values.join(' / ')+'（非计费回执）':'';
}

export function mountPublicCliChatCandidate(root,{epoch,provider,onCancel}={}){
  if(!root?.ownerDocument||!epochOk(epoch)||!own(labels,provider)||typeof onCancel!=='function')throw Error('Invalid public chat view binding');
  const doc=root.ownerDocument;
  const head=make(doc,'div','cli-public-head');
  const engine=make(doc,'span','cli-public-engine',labels[provider]);
  const status=make(doc,'span','cli-public-state','等待公开状态');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const stop=make(doc,'button','cli-stop-btn cli-public-stop','停止');stop.type='button';stop.disabled=true;
  const answer=make(doc,'div','cli-public-answer');
  const notice=make(doc,'div','cli-public-notice');notice.hidden=true;
  const meter=make(doc,'div','cli-public-usage');meter.hidden=true;
  const activity=make(doc,'details','cli-public-activity');
  const summary=make(doc,'summary','','执行过程');
  const list=make(doc,'ol','cli-public-events');
  activity.append(summary,list);activity.hidden=true;
  head.append(engine,status,stop);
  root.classList.add('cli-public-chat');root.replaceChildren(head,activity,answer,notice,meter);
  let current=-1,state='waiting',durableTerminal=false,events=new Map(),disposed=false,cancelPhase='idle',stopMessage='',stopRevision=-1;
  let requestSerial=0;
  function updateStatus(){
    status.textContent=stopMessage||(own(statusLabels,state)?statusLabels[state]:'等待公开状态');
    status.dataset.state=state;
    stop.hidden=state!=='running';
    stop.disabled=state!=='running'||cancelPhase!=='idle';
  }
  stop.addEventListener('click',async()=>{
    if(disposed||state!=='running'||cancelPhase!=='idle')return;
    cancelPhase='sending';stopRevision=current;stopMessage='正在请求停止…';const serial=++requestSerial;updateStatus();
    try{
      await onCancel();
      if(!disposed&&serial===requestSerial&&state==='running'){cancelPhase='submitted';stopMessage='停止请求已提交，等待状态确认';updateStatus();}
    }catch{
      if(!disposed&&serial===requestSerial&&state==='running'){cancelPhase='unconfirmed';stopRevision=current;stopMessage='停止请求未确认，等待状态更新';updateStatus();}
    }
  });
  function update(snapshot){
    if(disposed||!snapshot||snapshot.epoch!==epoch||!boundedInt(snapshot.sequence)||
       snapshot.sequence<current||!Array.isArray(snapshot.events))return false;
    const next=stateFor(snapshot,state);
    // Once a durable terminal is shown, never replace it with a stale or
    // conflicting terminal in the same mounted epoch. An explicit fresh
    // authorized mount is needed after revocation/restart.
    if(durableTerminal)return next===state&&snapshot.sequence===current;
    if(snapshot.sequence===current&&next===state)return true;
    const first=snapshot.events.find(e=>boundedInt(e?.seq)&&e.seq>current);
    if(snapshot.reset===true||(current>=0&&first&&first.seq>current+1))events.clear();
    for(const event of snapshot.events.slice(-256)){
      const label=eventLabel(event);
      if(label&&event.seq<=snapshot.sequence)events.set(event.seq,label);
    }
    const ordered=[...events].sort((a,b)=>a[0]-b[0]).slice(-12);
    events=new Map(ordered);
    list.replaceChildren(...ordered.map(([,label])=>make(doc,'li','',label)));
    activity.hidden=ordered.length===0;summary.textContent='执行过程 · '+ordered.length+' 项';
    // A full answer snapshot is authoritative. Never concatenate deltas.
    const trustedProjection=next!=='unknown'||snapshot.durableStatus==='unknown';
    answer.textContent=trustedProjection&&typeof snapshot.answer==='string'?snapshot.answer.slice(0,32000):'';
    const warnings=[];
    if(next==='unknown')warnings.push('本轮结果尚未确认，请勿自动重试。');
    if(next==='cancelled_local')warnings.push('仅记录本机取消，未确认进程或模型服务端已停止。');
    if(snapshot.truncated===true)warnings.push('回复显示已截断。');
    notice.textContent=warnings.join(' ');notice.hidden=warnings.length===0;
    meter.textContent=usageText(snapshot.usage);meter.hidden=!meter.textContent;
    current=snapshot.sequence;state=next;
    durableTerminal=state!=='running'&&state===snapshot.durableStatus;
    if(state!=='running'||(cancelPhase==='unconfirmed'&&current>stopRevision)){
      requestSerial++;cancelPhase='idle';stopMessage='';
    }
    updateStatus();
    return true;
  }
  return Object.freeze({update,cursor:()=>({epoch,after:Math.max(0,current)}),
    dispose(){disposed=true;requestSerial++;root.replaceChildren();}});
}
