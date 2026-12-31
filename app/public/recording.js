import { esc } from './format.js';
import { toast } from './ui.js';

const MAX_BYTES=120*1024*1024, MAX_MS=10*60*1000;
const fmtTime=ms=>{const s=Math.floor(ms/1000);return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};
const options={audio:['audio/webm;codecs=opus','audio/webm'],video:['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm']};

/** A recording belongs to a fixed video project; does not replace its master or send it anywhere. */
export function recordingPanel(project) {
  return `<div class="field" id="pd-recordings"><label>口播录制 · 本地工程素材</label>
    <div class="muted" style="margin:5px 0">使用麦克风或摄像头录制，停止后先试听／预览，再确认保存。仅保存在本机，不自动上传、不替换成片。</div>
    ${project.canDelete?`<div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0">
      <button class="btn btn-sm" type="button" data-rec-start="audio">录口播音频</button>
      <button class="btn btn-sm" type="button" data-rec-start="video">录摄像头视频</button>
      <button class="btn btn-sm" type="button" data-rec-stop disabled>停止录制</button>
      <button class="btn btn-sm btn-primary" type="button" data-rec-save disabled>确认保存素材</button>
      <button class="btn btn-sm" type="button" data-rec-discard disabled>放弃本次</button>
    </div><div role="status" data-rec-status class="muted">未开始 · 单次最多 10 分钟 / 120 MB</div>
    <div data-rec-preview style="margin:8px 0"></div>`:'<div class="muted">已发表或状态不明确的工程仅允许查看已有录制素材。</div>'}
    <div data-rec-list style="display:grid;gap:8px;margin-top:8px"></div></div>`;
}

export function bindRecordingPanel(panel,project) {
  if(!panel)return;
  const apiPath='/api/video-assets/project/'+encodeURIComponent(project.slug)+'/recordings';
  const status=panel.querySelector('[data-rec-status]'), preview=panel.querySelector('[data-rec-preview]');
  const out=panel.querySelector('[data-rec-list]');
  const starts=[...panel.querySelectorAll('[data-rec-start]')],stop=panel.querySelector('[data-rec-stop]'),save=panel.querySelector('[data-rec-save]'),discard=panel.querySelector('[data-rec-discard]');
  let phase='idle',stream=null,recorder=null,blob=null,blobUrl='',kind='',recordId='',chunks=[],size=0,started=0,timer=null,disposed=false,generation=0;
  const view=message=>{if(status)status.textContent=message;};
  const renderState=()=>{starts.forEach(b=>b.disabled=phase!=='idle');if(stop)stop.disabled=phase!=='recording';if(save)save.disabled=phase!=='ready';if(discard)discard.disabled=phase!=='ready';};
  const release=()=>{if(timer){clearInterval(timer);timer=null;}if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}};
  const resetPreview=()=>{if(blobUrl){URL.revokeObjectURL(blobUrl);blobUrl='';}preview?.replaceChildren();};
  const play=(source,live=false)=>{preview.replaceChildren();const el=document.createElement(kind==='video'?'video':'audio');el.style.maxWidth='100%';el.style.maxHeight='42vh';el.controls=!live;el.autoplay=live;el.muted=live;el.playsInline=true;if(live)el.srcObject=source;else el.src=source;preview.append(el);};
  const clear=()=>{generation++;release();resetPreview();blob=null;chunks=[];size=0;recorder=null;recordId='';phase='idle';renderState();};
  const stopRecording=()=>{if(phase!=='recording')return;phase='stopping';renderState();view('正在结束录制…');if(recorder?.state!=='inactive')recorder.stop();release();};
  const modal=panel.closest('.modal-backdrop');
  const guardClose=e=>{if(e.target!==modal&&!e.target.closest('[data-close]'))return;if(phase==='saving'){e.stopPropagation();view('正在保存，请稍候。');return;}if(['requesting','recording','stopping','ready'].includes(phase)&&!window.confirm('关闭将放弃当前未保存的录制，是否继续？')){e.stopPropagation();}};
  modal?.addEventListener('click',guardClose,true);
  const dispose=()=>{if(disposed)return;disposed=true;generation++;if(recorder&&recorder.state!=='inactive'){try{recorder.stop();}catch{}}release();resetPreview();blob=null;chunks=[];observer.disconnect();modal?.removeEventListener('click',guardClose,true);window.removeEventListener('pagehide',dispose);};
  const observer=new MutationObserver(()=>{if(!panel.isConnected)dispose();});observer.observe(document.body,{childList:true,subtree:true});window.addEventListener('pagehide',dispose,{once:true});
  async function list() {
    try{
      const r=await fetch(apiPath,{cache:'no-store'});if(!r.ok)throw Error('录制素材读取失败');
      const data=await r.json();if(disposed)return;
      out.innerHTML=(data.items||[]).map(x=>`<div style="border:1px solid var(--line-soft);border-radius:8px;padding:8px"><b>${x.kind==='audio'?'口播音频':'摄像头视频'}</b> <span class="muted">${esc(x.createdAt)} · ${(x.bytes/1048576).toFixed(1)} MB</span><br>
        ${x.kind==='audio'?'<audio controls preload="none" style="width:100%"':'<video controls preload="none" style="max-width:100%;max-height:240px"'} src="${esc(x.url)}"></${x.kind==='audio'?'audio':'video'}> <a class="btn btn-sm" href="${esc(x.url)}" download="${esc(x.filename)}">下载原始素材</a></div>`).join('')||'<span class="muted">暂无录制素材</span>';
    }catch(e){if(!disposed)out.textContent=e.message;}
  }
  async function start(type){
    if(disposed||phase!=='idle')return;
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder||!window.isSecureContext){view('当前浏览器或地址不支持本地录制，请使用本机 Chrome / Edge / Firefox。');return;}
    const mime=options[type].find(m=>MediaRecorder.isTypeSupported(m));
    if(!mime){view('当前浏览器不支持 WebM 录制，请使用 Chrome、Edge 或 Firefox。');return;}
    phase='requesting';renderState();kind=type;const token=++generation;view('等待麦克风'+(type==='video'?'和摄像头':'')+'权限…');
    try{
      const acquired=await navigator.mediaDevices.getUserMedia({audio:true,video:type==='video'?{width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:30}}:false});
      if(disposed||token!==generation){acquired.getTracks().forEach(t=>t.stop());return;}
      stream=acquired;chunks=[];size=0;recordId=crypto.randomUUID();
      const current=new MediaRecorder(stream,{mimeType:mime,audioBitsPerSecond:128000,...(type==='video'?{videoBitsPerSecond:2000000}:{})});recorder=current;
      current.ondataavailable=e=>{if(disposed||token!==generation||!e.data?.size)return;chunks.push(e.data);size+=e.data.size;if(size>=MAX_BYTES-2*1024*1024)stopRecording();};
      current.onstop=()=>{if(disposed||token!==generation)return;release();resetPreview();if(size>MAX_BYTES||!size){const tooLarge=size>MAX_BYTES;clear();view(tooLarge?'录制超过大小限制，请缩短后重试。':'未录制到有效内容。');return;}blob=new Blob(chunks,{type:mime.split(';')[0]});chunks=[];blobUrl=URL.createObjectURL(blob);play(blobUrl);phase='ready';renderState();view('录制已停止 · '+fmtTime(performance.now()-started)+' · 试听/预览后确认保存');};
      current.onerror=()=>{if(token!==generation||disposed)return;clear();view('录制设备异常，本次未保存。');};
      acquired.getTracks().forEach(t=>t.addEventListener('ended',()=>{if(token===generation&&phase==='recording')stopRecording();},{once:true}));
      if(type==='video')play(stream,true);
      started=performance.now();current.start(1000);phase='recording';renderState();view('录制中 ● 00:00');
      timer=setInterval(()=>{const elapsed=performance.now()-started;view('录制中 ● '+fmtTime(elapsed));if(elapsed>=MAX_MS)stopRecording();},250);
    }catch(e){if(disposed||token!==generation)return;clear();view(e.name==='NotAllowedError'?'未获得设备权限，请允许本机麦克风/摄像头后重试。':e.name==='NotFoundError'?'没有检测到所需录制设备。':'无法开始录制，请检查设备或浏览器权限。');}
  }
  starts.forEach(b=>b.addEventListener('click',()=>start(b.dataset.recStart)));
  stop?.addEventListener('click',stopRecording);
  discard?.addEventListener('click',()=>{if(phase==='ready'){clear();view('本次录制已放弃，未写入工程。');}});
  save?.addEventListener('click',async()=>{
    if(disposed||phase!=='ready'||!blob)return;
    phase='saving';renderState();view('正在保存本地工程素材…');
    try{
      const res=await fetch(apiPath+'?kind='+kind+'&id='+encodeURIComponent(recordId),{method:'POST',headers:{'Content-Type':blob.type},body:blob});
      const result=await res.json();if(!res.ok)throw Error(result.error||'保存失败');
      if(disposed)return;clear();view('已保存独立录制素材。');toast('录制素材已保存到当前工程');await list();
    }catch(e){if(!disposed){phase='ready';renderState();view('保存失败，可重试：'+e.message);}}
  });
  renderState();void list();
}
