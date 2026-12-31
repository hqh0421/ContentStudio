import { modelOptions, effortOptions } from '../cli-model-ui.js';
import { api } from '../api.js';
import { esc, renderMd } from '../format.js';
import { badge, toast, openModal } from '../ui.js';
import { openSampleDetail } from './assets.js';
import { loadBrief, briefBlock, briefRail, bindBrief } from './brief.js';
import { openRunnerCenter, openRunnerLogModal } from '../runnerui.js';

const CHAT_ENGINE_KEY = 'cs.chat.engine'; // builtin | agy | codex | claude | qianzhi_harness
const CHAT_SKILL_KEY = 'cs.chat.skill';

/* 对话（C1-③ 0.4.30 建；0.4.38 极简高级风重排）：
   居中会话列、助手文档式排版、悬浮输入卡；大脑只做听懂/派活/汇报。 */

let pollTimer = null;
let cliStreamTimer = null;
let sending = false;
let pendingAtts = []; // 已上传待随消息发出的附件 {id, name, bytes}
let pollSig = ''; // 后台轮询上次看到的状态签名：变了才重绘对话流（任务卡、汇报、确认卡跟着更新）
let stickBottom = true; // 用户往上翻历史时，后台刷新不把对话流拽回底部
let drawerOpen = false; // 历史与任务侧栏默认收起，保持 Antigravity 级极简聚焦画布

const ENGINE_LABELS = {
  agy: '本机 AGY',
  codex: '本机 Codex',
  claude: '本机 Claude',
  codebuddy: '本机 WorkBuddy',
  qianzhi_harness: '内嵌 Qianzhi-Harness',
  builtin: '内置大脑'
};

const CONV_KEY = 'cs.chat.conversation_id';
function storedConversation() { const n = Number(localStorage.getItem(CONV_KEY) || 0); return n || null; }

function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round((n || 0) / 1024)) + 'KB'; }

function attChipsHtml() {
  if (!pendingAtts.length) return '';
  return `<div class="attach-chips" id="attach-chips">${pendingAtts.map(a => `
    <span class="attach-chip"><span class="grow" title="${esc(a.name)}">${esc(a.name)}</span><span class="muted">${fmtBytes(a.bytes)}</span>
      <button class="attach-x" data-attach-x="${a.id}" title="移除">×</button></span>`).join('')}</div>`;
}

function stopPoll() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (cliStreamTimer) { clearInterval(cliStreamTimer); cliStreamTimer = null; }
}

function shortTime(ts) { return ts ? String(ts).slice(11, 16) : ''; }

function statusBadge(status) {
  const map = {
    queued: ['排队中', 'b-neutral'], running: ['进行中', 'b-primary'],
    done: ['完成', 'b-green'], error: ['失败', 'b-rose'],
    interrupted: ['已中断', 'b-amber'], cancelled: ['已取消', 'b-neutral']
  };
  const [t, tone] = map[status] || [status, 'b-neutral'];
  return badge(t, tone);
}

function renderTaskPayload(payload, tasksById) {
  const ids = payload?.tasks || [];
  if (!ids.length) return '';
  const rows = ids.map(id => {
    const t = tasksById.get(id);
    if (!t) return `<div class="taskcard-row"><span class="mono">任务 #${id}</span> <span class="muted">排队中</span></div>`;
    const note = t.error || (t.progress && t.progress !== '完成' ? t.progress : '') || (t.status === 'done' ? '' : t.kind);
    return `<div class="taskcard-row">
      <span class="mono">任务 #${t.id}</span> ${statusBadge(t.status)}
      ${note ? `<span class="muted">${esc(note)}</span>` : ''}
      ${['queued', 'running'].includes(t.status) ? `<button class="btn btn-sm" data-task-cancel="${t.id}">取消</button>` : ''}
    </div>`;
  }).join('');
  return `<div class="taskcard"><div class="taskcard-title">任务卡</div>${rows}</div>`;
}

function fmtBody(text) {
  return renderMd(text);
}

function renderMsg(m, tasksById) {
  const payload = m.payload || {};
  let extra = '';
  if (m.kind === 'task' || payload?.tasks?.length) extra += renderTaskPayload(m.kind === 'task' ? { tasks: [payload?.task_id] } : payload, tasksById);
  if (m.kind === 'decision' || payload?.sample_id) {
    const sid = payload?.sample_id;
    if (sid) {
      extra += `<div class="decisioncard">
        <div class="taskcard-title">确认卡 · 样本 #${sid}</div>
        <div class="muted" style="margin-bottom:8px">${esc(payload?.detail || m.content)}</div>
        <div class="btn-row">
          <button class="btn btn-primary btn-sm" data-confirm-card="${sid}">确认拆解卡</button>
          <button class="btn btn-sm" data-dismiss-card="${sid}">改完再确认</button>
          <button class="btn btn-sm" data-open-sample="${sid}">打开详情</button>
        </div>
        <div class="muted" style="font-size:11px;margin-top:6px">确认后这张卡才能被「定」（选题）与「写」（初稿）引用。</div>
      </div>`;
    }
  }
  if (m.role === 'user') {
    const atts = Array.isArray(payload?.attachments) ? payload.attachments : [];
    const attRow = atts.length ? `<div class="msg-atts">${atts.map(a => `
      <a class="attach-chip" href="/api/brain/attachments/${a.id}/download" target="_blank" rel="noopener">
        <span class="grow" title="${esc(a.name)}">${esc(a.name)}</span><span class="muted">${fmtBytes(a.bytes)}</span></a>`).join('')}</div>` : '';
    return `<div class="msg msg-user" title="${esc(shortTime(m.created_at))}">
      <div class="msg-body">${esc(m.content).replace(/\n/g, '<br>')}</div>
      ${attRow}
    </div>`;
  }
  if (m.role === 'system') {
    return `<div class="msg msg-system"><span class="msg-body">${esc(m.content)}</span></div>`;
  }
  const jobId = payload?.runner_job_id || '';
  const isCli = m.kind === 'cli_run' || Boolean(jobId);
  const cliStatus = payload?.status || 'done';
  const engLabel = ENGINE_LABELS[payload?.provider] || payload?.provider || '';
  // 像正常对话一样克制：只有在「进行中 / 失败 / 已中止」时才显示轻量状态行，完成后完全干净如普通消息
  const cliHead = (isCli && cliStatus !== 'done') ? `<div class="cli-head" data-cli-head="${esc(jobId)}">
    ${cliStatus === 'running'
      ? `<span class="cli-status running"><i class="cli-running-dot"></i><span data-cli-st>${esc(payload?.status_text || '正在思考…')}</span></span><button class="cli-stop-btn" data-runner-cancel="${esc(jobId)}">停止</button>`
      : (cliStatus === 'failed' ? `<span class="cli-status err">执行失败</span>` : `<span class="cli-status muted">已中止</span>`)}
  </div>` : '';
  const bodyHtml = m.content
    ? fmtBody(m.content)
    : (isCli && cliStatus === 'running'
      ? '<span class="muted">正在思考<span class="think-dots"><i></i><i></i><i></i></span></span>'
      : '');
  return `<div class="msg msg-brain" ${jobId ? `data-cli-job="${esc(jobId)}" data-cli-status="${esc(cliStatus)}"` : ''}>
    <img class="brain-avatar-img" src="/brand/logo.svg" alt="ContentStudio">
    <div class="brain-body">
      ${cliHead}
      <div class="msg-body md-chat">${bodyHtml}</div>
      ${extra}
      <div class="msg-actions">
        <span class="msg-time">${esc(shortTime(m.created_at))}${engLabel ? ` · ${esc(engLabel)}` : ''}</span>
        <button class="msg-copy" title="复制这条回复">复制</button>
        ${jobId ? `<button class="msg-copy" data-runner-log="${esc(jobId)}" title="查看原始终端日志">日志</button>` : ''}
      </div>
    </div>
  </div>`;
}

const HERO_CHIPS = [
  '策划并制作一期新视频（16:9 横屏 + 剪映草稿）',
  '录一段产品官网的 25 秒纯正片演示',
  '看看今天全网有什么值得写的选题'
];

/** 轮询签名：任务状态、待拍板、该会话最新一条消息。任一变化都说明对话流需要重绘。 */
function pollSignature(s) {
  return JSON.stringify([
    (s.tasks || []).map(t => [t.id, t.status]),
    (s.decisions || []).map(d => d.sample_id),
    s.lastMessageId || 0
  ]);
}

function railTasks(state) {
  const rows = state.tasks.slice(0, 6).map(t => `
    <div class="rail-row">
      <span class="mono">#${t.id}</span>${statusBadge(t.status)}
      <span class="grow muted" title="${esc(t.progress || t.error || '')}">${esc(t.title || t.kind || '')}</span>
      ${['queued', 'running'].includes(t.status) ? `<button class="btn btn-sm" data-task-cancel="${t.id}">取消</button>` : ''}
    </div>`).join('');
  return `<div class="rail-card" id="rail-tasks"><div class="rail-title"><span>任务账</span></div>${rows || '<div class="rail-empty">还没有任务。对话里派活后会在这里跟踪进度。</div>'}</div>`;
}

function railDecisions(state) {
  const rows = state.decisions.map(d => `
    <div class="rail-row">
      <span class="mono">#${d.sample_id}</span>
      <span class="grow" title="${esc(d.title || '')}">${esc((d.title || '').slice(0, 16)) || '样本'}</span>
      <button class="btn btn-sm" data-open-sample="${d.sample_id}">去确认</button>
    </div>`).join('');
  return `<div class="rail-card" id="rail-decisions"><div class="rail-title"><span>待拍板</span></div>${rows || '<div class="rail-empty">没有待确认的拆解卡。</div>'}</div>`;
}

function railBudget(state) {
  const pct = state.budget.budget ? Math.min(100, Math.round((state.budget.used / state.budget.budget) * 100)) : 0;
  return `<div class="rail-card rail-budget" id="rail-budget"><div class="rail-title"><span>今日 token 预算</span></div>
    <div class="rail-budget-num">${pct}%</div>
    <div class="rail-budget-sub">${state.budget.used} / ${state.budget.budget}</div>
    <div class="bar"><i style="width:${pct}%"></i></div></div>`;
}

function railConversations(convs, activeId) {
  const rows = convs.items.map(c => `
    <div class="rail-row chat-history-row${c.id === activeId ? ' active' : ''}">
      <button type="button" class="chat-history-select" data-conv="${c.id}" title="${esc(c.title || '未命名对话')}" ${c.id === activeId ? 'aria-current="true"' : ''}>
        <span class="grow">${esc(c.title || '未命名对话')}</span>
        <span class="muted chat-history-count">${c.message_count}条</span>
      </button>
      <button type="button" class="chat-history-delete" data-conv-delete="${c.id}" aria-label="删除对话：${esc(c.title || '未命名对话')}" title="删除对话">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6m4-6v6"/></svg>
      </button>
    </div>`).join('');
  return `<div class="rail-card" id="rail-history">
    <div class="rail-title"><span>对话历史</span></div>
    ${rows || '<div class="rail-empty">还没有对话。</div>'}</div>`;
}

export async function render(root, params, ctx) {
  stopPoll();
  const keepInput = root.querySelector('#chat-input')?.value || '';

  const storedId = storedConversation();
  const [msgs, state, convs, cfg, brief, runnerCfg] = await Promise.all([
    api.get('/brain/messages' + (storedId ? `?conversation_id=${storedId}` : '')),
    api.get('/brain/state' + (storedId ? `?conversation_id=${storedId}` : '')),
    api.get('/brain/conversations'),
    api.get('/agent/config').catch(() => ({ data: { config: {} } })),
    loadBrief(),
    api.get('/runner/config').catch(() => ({ mode: 'local_cli', cli_provider: 'agy', clis: {} }))
  ]);
  const profiles=runnerCfg.cli_model_profiles||{};
  const activeEngine = localStorage.getItem(CHAT_ENGINE_KEY) || (runnerCfg.ready ? (runnerCfg.mode === 'qianzhi_harness' ? 'qianzhi_harness' : runnerCfg.cli_provider) : 'builtin');
  const activeSkill = localStorage.getItem(CHAT_SKILL_KEY) || '';
  const activeId = (storedId && convs.items.some(c => c.id === storedId)) ? storedId : (msgs.conversationId || null);
  localStorage.setItem(CONV_KEY, String(activeId || ''));
  const modelName = cfg.data?.config?.model || '';
  const tasksById = new Map(state.tasks.map(t => [t.id, t]));

  const activeConv = convs.items.find(c => c.id === activeId);
  const convTitle = activeConv?.title || (msgs.items.length ? '当前对话' : '新对话');
  const runningCnt = state.tasks.filter(t => ['queued', 'running'].includes(t.status)).length;
  const pendingDecCnt = state.decisions.length;
  const drawerBadge = runningCnt
    ? `<i class="r-dot on" style="width:6px;height:6px;flex:0 0 6px"></i>${runningCnt} 进行中`
    : (pendingDecCnt ? `<i class="r-dot warn" style="width:6px;height:6px;flex:0 0 6px"></i>${pendingDecCnt} 待确认` : `${convs.items.length} 条会话`);

  // 空会话：Antigravity 式极简居中欢迎态，不堆大卡片
  const feed = msgs.items.length
    ? msgs.items.map(m => renderMsg(m, tasksById)).join('')
    : `<div class="chat-hero">
        <img class="chat-hero-logo" src="/brand/logo.svg" alt="ContentStudio">
        <h3>今天想推进什么？</h3>
        <p>直接发指令即可派活，支持粘贴截图、拖入附件，或随时展开右上角查看历史与任务。</p>
        <div class="chat-chips">${HERO_CHIPS.map(p => `<button class="chat-chip" data-prompt="${esc(p)}">${esc(p)}</button>`).join('')}</div>
      </div>`;

  // 重绘前记下输入框是否有焦点、对话流滚在哪，重绘后还原（后台刷新不打断正在输入的人）
  const prevFeed = root.querySelector('#chat-feed');
  if (!prevFeed) stickBottom = true;
  const prevTop = prevFeed ? prevFeed.scrollTop : 0;
  const prevDrawerTop = root.querySelector('.chat-drawer-body')?.scrollTop || 0;
  const hadFocus = prevFeed && document.activeElement?.id === 'chat-input';

  root.innerHTML = `
    <div class="chat-layout ${drawerOpen ? 'drawer-open' : ''}">
      <section class="chat-main">
        <div class="chat-subbar">
          <div class="chat-subbar-left">
            <span class="chat-conv-title" title="${esc(convTitle)}">${esc(convTitle.slice(0, 32))}</span>
          </div>
          <div class="chat-subbar-right">
            <button class="chat-ghost-btn" id="conv-new" title="开启全新对话">＋ 新对话</button>
            <button class="chat-ghost-btn ${drawerOpen ? 'active' : ''}" id="chat-drawer-toggle" title="展开/收起对话历史、任务账与今日选题">
              <span>历史与任务</span>
              <span class="chat-pill-meta">${drawerBadge}</span>
            </button>
          </div>
        </div>

        <div class="chat-feed" id="chat-feed"><div class="chat-col">${feed}</div></div>

        <div class="chat-dock">
          <div class="chat-composer">
            ${attChipsHtml()}
            <textarea id="chat-input" rows="1" placeholder="发消息给大脑…（Enter 发送，Shift+Enter 换行，支持粘贴图片）">${esc(keepInput)}</textarea>
            <div class="composer-foot">
              <div class="composer-left">
                <button class="composer-iconbtn" id="attach-add" title="添加附件（图片 / 文档 / 音视频）">＋</button>
                <input type="file" id="attach-file" multiple hidden>
                <select class="chat-ghost-sel" id="chat-engine" title="切换执行大脑">
                  <option value="agy" ${activeEngine === 'agy' ? 'selected' : ''}>本机 AGY${runnerCfg.clis?.agy?.available ? '' : ' (未装)'}</option>
                  <option value="codex" ${activeEngine === 'codex' ? 'selected' : ''}>本机 Codex${runnerCfg.clis?.codex?.available ? '' : ' (未装)'}</option>
                  <option value="codebuddy" ${activeEngine === 'codebuddy' ? 'selected' : ''}>本机 WorkBuddy${runnerCfg.clis?.codebuddy?.available ? '' : ' (未装)'}</option>
                  <option value="qianzhi_harness" ${activeEngine === 'qianzhi_harness' ? 'selected' : ''}>内嵌 Qianzhi-Harness</option>
                  <option value="builtin" ${activeEngine === 'builtin' ? 'selected' : ''}>内置大脑${modelName ? ` · ${esc(modelName)}` : ''}</option>
                </select>
                ${profiles[activeEngine] ? `<select class="chat-ghost-sel" id="chat-model" title="模型：在连接设置登记目录">${modelOptions(profiles[activeEngine])}</select><select class="chat-ghost-sel" id="chat-effort" title="思考强度">${effortOptions(profiles[activeEngine])}</select>` : ''}
                ${activeEngine !== 'builtin' ? `<select class="chat-ghost-sel" id="chat-skill" title="可选：限定技能">
                  <option value="" ${activeSkill === '' ? 'selected' : ''}>自动技能</option>
                  <option value="video-studio-pipeline" ${activeSkill === 'video-studio-pipeline' ? 'selected' : ''}>视频全链路</option>
                  <option value="agent-demo-video" ${activeSkill === 'agent-demo-video' ? 'selected' : ''}>产品录屏</option>
                  <option value="video-publish-gate" ${activeSkill === 'video-publish-gate' ? 'selected' : ''}>发布闸门</option>
                  <option value="wx-article-pipeline" ${activeSkill === 'wx-article-pipeline' ? 'selected' : ''}>公众号流水线</option>
                </select>` : ''}
              </div>
              <div class="composer-right">
                <button class="composer-send" id="chat-send" title="发送（Enter）" ${sending ? 'disabled' : ''}>↑</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <aside class="chat-drawer" id="chat-drawer" aria-hidden="${drawerOpen ? 'false' : 'true'}">
        <div class="chat-drawer-head">
          <b>历史与任务</b>
          <button class="chat-ghost-btn" id="chat-drawer-close" title="收起侧栏">✕</button>
        </div>
        <div class="chat-drawer-body" tabindex="0" aria-label="历史与任务列表">
          ${railConversations(convs, activeId)}
          ${railTasks(state)}
          ${state.decisions.length ? railDecisions(state) : '<div id="rail-decisions" hidden></div>'}
          ${briefRail(brief)}
          ${railBudget(state)}
        </div>
      </aside>
    </div>`;

  const feedEl = root.querySelector('#chat-feed');
  feedEl.scrollTop = stickBottom ? feedEl.scrollHeight : prevTop;
  root.querySelector('.chat-drawer-body').scrollTop = prevDrawerTop;
  // 往上翻历史后不再自动贴底；滚回底部附近恢复跟随
  feedEl.addEventListener('scroll', () => {
    stickBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 80;
  }, { passive: true });
  pollSig = pollSignature(state);

  const refresh = () => render(root, params, ctx);
  bindBrief(root, brief, refresh);

  const inputEl = root.querySelector('#chat-input');
  const sendBtn = root.querySelector('#chat-send');
  const autoSize = () => {
    if (!inputEl) return;
    inputEl.style.height = 'auto';
    const next = Math.min(inputEl.scrollHeight, 160);
    inputEl.style.height = next + 'px';
    inputEl.style.overflowY = inputEl.scrollHeight > 160 ? 'auto' : 'hidden';
  };
  const syncSend = () => { if (sendBtn) sendBtn.disabled = sending || (!(inputEl?.value || '').trim() && !pendingAtts.length); };
  if (inputEl) {
    autoSize(); syncSend();
    inputEl.addEventListener('input', () => { autoSize(); syncSend(); });
    if (hadFocus) { inputEl.focus(); inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length); }
  }

  // ---- 附件：＋ 选择、Ctrl+V 粘贴（截图 / 文件）、chips 移除；上传后随下一条消息发出 ----
  async function uploadAttachment(file) {
    const qs = new URLSearchParams({ filename: file.name, conversation_id: storedConversation() || '' });
    const res = await fetch(`/api/brain/attachments?${qs}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    pendingAtts.push({ id: data.id, name: data.name, bytes: data.bytes });
    const box = root.querySelector('#attach-chips');
    if (box) box.outerHTML = attChipsHtml();
    bindAttachX(root, syncSend);
    syncSend();
  }
  async function handleFiles(files) {
    for (const f of files.slice(0, 8)) {
      if (f.size > 60 * 1024 * 1024) { toast(`「${f.name}」超过 60MB，暂不支持`, 'err'); continue; }
      try { await uploadAttachment(f); toast(`附件已就绪：${f.name}`); }
      catch (err) { toast(`「${f.name}」上传失败：${err.message}`, 'err'); }
    }
    syncSend();
  }
  root.querySelector('#attach-add')?.addEventListener('click', () => root.querySelector('#attach-file')?.click());
  root.querySelector('#attach-file')?.addEventListener('change', (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (files.length) handleFiles(files);
  });
  inputEl?.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (!files.length) return;               // 纯文本粘贴走默认行为
    e.preventDefault();
    handleFiles(files);
  });
  bindAttachX(root, syncSend);
  root.querySelector('#attach-mic')?.addEventListener('click', () => toast('语音输入（ASR）即将开放，按钮先占个位'));

  function bindAttachX(scope, after) {
    scope.querySelectorAll('[data-attach-x]').forEach(b => b.addEventListener('click', () => {
      pendingAtts = pendingAtts.filter(a => String(a.id) !== b.dataset.attachX);
      const box = scope.querySelector('#attach-chips');
      if (box) box.outerHTML = attChipsHtml();
      bindAttachX(scope, after);
      after();
    }));
  }

  root.querySelector('#chat-engine')?.addEventListener('change', (e) => {
    localStorage.setItem(CHAT_ENGINE_KEY, e.target.value);
    refresh();
  });
  const modelPick=root.querySelector('#chat-model'), effortPick=root.querySelector('#chat-effort');
  async function saveSelection(model,effort){
    modelPick.disabled=true;effortPick.disabled=true;
    try{
      const r=await api.post('/runner/model-selection',{provider:activeEngine,model,effort});
      profiles[activeEngine]=r.selection;
      effortPick.innerHTML=effortOptions(r.selection);
    }catch(err){toast(err.message,'err');refresh();}
    finally{modelPick.disabled=false;effortPick.disabled=false;}
  }
  modelPick?.addEventListener('change',()=>saveSelection(modelPick.value,''));
  effortPick?.addEventListener('change',()=>saveSelection(modelPick.value,effortPick.value));
  root.querySelector('#chat-skill')?.addEventListener('change', (e) => {
    localStorage.setItem(CHAT_SKILL_KEY, e.target.value);
  });
  root.querySelector('#chat-cli-mgr')?.addEventListener('click', () => openRunnerCenter(refresh));

  root.querySelector('#chat-send')?.addEventListener('click', async () => {
    const text = (inputEl?.value || '').trim();
    if ((!text && !pendingAtts.length) || sending || modelPick?.disabled || effortPick?.disabled) return;
    const pickedEngine = root.querySelector('#chat-engine')?.value || 'builtin';
    if (pickedEngine !== 'builtin') {
      const pickedSkill = root.querySelector('#chat-skill')?.value || '';
      sending = true;
      stickBottom = true;
      if (sendBtn) sendBtn.disabled = true;
      try {
        const r = await api.post('/brain/cli-chat', {
          text: text || '（看附件）',
          conversation_id: storedConversation() || undefined,
          attachment_ids: pendingAtts.map(a => a.id),
          mode: pickedEngine === 'qianzhi_harness' ? 'qianzhi_harness' : 'local_cli',
          provider: pickedEngine,
          skill: pickedSkill
        });
        pendingAtts = [];
        if (r.conversationId) localStorage.setItem(CONV_KEY, String(r.conversationId));
        if (inputEl) { inputEl.value = ''; autoSize(); }
      } catch (err) {
        toast(err.message, 'err');
      }
      sending = false;
      refresh();
      return;
    }
    sending = true;
    stickBottom = true;
    if (sendBtn) sendBtn.disabled = true;
    // 思考中的临时气泡：刷新后由真实回复替换
    const think = document.createElement('div');
    think.className = 'msg msg-brain msg-thinking';
    think.innerHTML = '<img class="brain-avatar-img" src="/brand/logo.svg" alt="CS"><div>正在思考<span class="think-dots"><i></i><i></i><i></i></span></div>';
    feedEl.appendChild(think);
    feedEl.scrollTop = feedEl.scrollHeight;
    try {
      const r = await api.post('/brain/chat', {
        text: text || '（看附件）',
        conversation_id: storedConversation() || undefined,
        attachment_ids: pendingAtts.map(a => a.id)
      });
      pendingAtts = [];
      if (r.panel?.kind === 'sample') {
        try { await openSampleDetail(r.panel.id, refresh); } catch { /* 面板打开失败不影响对话 */ }
      }
    } catch (err) {
      toast(err.message, 'err');
    }
    sending = false;
    refresh();
  });
  root.querySelector('#chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); root.querySelector('#chat-send')?.click(); }
  });
  root.querySelectorAll('.chat-chip').forEach(el => el.addEventListener('click', () => {
    if (!inputEl) return;
    inputEl.value = el.dataset.prompt || '';
    autoSize(); syncSend(); inputEl.focus();
  }));
  root.querySelectorAll('.msg-copy').forEach(b => b.addEventListener('click', async () => {
    const txt = b.closest('.brain-body')?.querySelector('.msg-body')?.textContent || '';
    try { await navigator.clipboard.writeText(txt); toast('已复制'); } catch { toast('复制失败', 'err'); }
  }));

  const toggleDrawer = (force) => {
    drawerOpen = typeof force === 'boolean' ? force : !drawerOpen;
    const lay = root.querySelector('.chat-layout');
    const dr = root.querySelector('#chat-drawer');
    const btn = root.querySelector('#chat-drawer-toggle');
    lay?.classList.toggle('drawer-open', drawerOpen);
    btn?.classList.toggle('active', drawerOpen);
    dr?.setAttribute('aria-hidden', drawerOpen ? 'false' : 'true');
  };
  root.querySelector('#chat-drawer-toggle')?.addEventListener('click', () => toggleDrawer());
  root.querySelector('#chat-drawer-close')?.addEventListener('click', () => toggleDrawer(false));

  root.querySelectorAll('#conv-new').forEach(btn => btn.addEventListener('click', async () => {
    try {
      const r = await api.post('/brain/conversations', {});
      localStorage.setItem(CONV_KEY, String(r.id));
      stickBottom = true;
      toast(`已开新对话 #${r.id}，上下文从零开始`);
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));

  // 事件委托：右栏每 6 秒被整块换掉，绑在按钮上的监听会随旧元素一起失效，所以统一挂在布局容器上
  root.querySelector('.chat-layout').addEventListener('click', async (e) => {
    const el = e.target.closest('[data-task-cancel],[data-open-sample],[data-confirm-card],[data-dismiss-card],[data-conv-delete],[data-conv],[data-runner-cancel],[data-runner-log]');
    if (!el) return;
    try {
      if (el.hasAttribute('data-runner-cancel')) {
        await api.post(`/runner/jobs/${el.dataset.runnerCancel}/cancel`, {});
        toast('已中止本机 CLI 执行'); refresh();
      } else if (el.hasAttribute('data-runner-log')) {
        openRunnerLogModal(el.dataset.runnerLog, { title: `终端日志 · ${el.dataset.runnerLog}`, onDone: refresh });
      } else if (el.hasAttribute('data-task-cancel')) {
        await api.post(`/tasks/${el.dataset.taskCancel}/cancel`, {});
        toast('任务已取消'); refresh();
      } else if (el.hasAttribute('data-open-sample')) {
        await openSampleDetail(el.dataset.openSample, refresh);
      } else if (el.hasAttribute('data-confirm-card')) {
        await api.post(`/samples/${el.dataset.confirmCard}/card`, { action: 'confirm' });
        toast('拆解卡已确认，可被选题与初稿引用');
        // 告诉大脑一声（它的回话会随轮询自动出现在对话流里），不阻塞界面
        api.post('/brain/chat', { text: `我已确认样本 #${el.dataset.confirmCard} 的拆解卡。`, conversation_id: storedConversation() || undefined }).catch(() => {});
        refresh();
      } else if (el.hasAttribute('data-dismiss-card')) {
        await api.post(`/samples/${el.dataset.dismissCard}/card`, { action: 'dismiss' });
        toast('已标为改完再确认'); refresh();
      } else if (el.hasAttribute('data-conv-delete')) {
        if (sending) { toast('请等待当前消息发送完成后再删除对话', 'err'); return; }
        const id = Number(el.dataset.convDelete);
        const selected = convs.items.find(c => c.id === id);
        if (!selected || !Number.isSafeInteger(id) || id <= 0) return;
        openModal({
          title: '删除对话？',
          body: `<p>确定删除「${esc(selected.title || '未命名对话')}」及其消息？此操作不可撤销。</p><p class="muted">同时移除已绑定的 AGY/Codex 原生会话。未绑定的旧 CLI 记录无法自动匹配；保留任务记录和创作素材。</p>`,
          okText: '删除', cancelText: '取消', width: 420,
          onOk: async () => {
            if (sending) throw new Error('请等待当前消息发送完成后再删除对话');
            const result = await api.del(`/brain/conversations/${id}`);
            if (storedConversation() === id) {
              localStorage.removeItem(CONV_KEY);
              pendingAtts = [];
              const currentInput = root.querySelector('#chat-input');
              if (currentInput) currentInput.value = '';
              stickBottom = true;
            }
            toast(result.unlinkedCliRuns ? `对话已删除，清理 ${result.deletedNativeSessions || 0} 个原生会话；有旧调用未绑定，未自动清理` : `对话已删除，清理 ${result.deletedNativeSessions || 0} 个原生会话`);
            await refresh();
          }
        });
      } else if (el.hasAttribute('data-conv')) {
        localStorage.setItem(CONV_KEY, el.dataset.conv);
        stickBottom = true;
        refresh();
      }
    } catch (err) { toast(err.message, 'err'); }
  });

  // 行内流式更新正在执行的本机 CLI / Harness 对话气泡（零弹窗、零整页闪烁、不抢输入框焦点）
  const activeCliNodes = [...root.querySelectorAll('[data-cli-job][data-cli-status="running"]')];
  if (activeCliNodes.length) {
    cliStreamTimer = setInterval(async () => {
      if (!feedEl.isConnected) { stopPoll(); return; }
      let finishedAny = false;
      for (const node of activeCliNodes) {
        const jid = node.dataset.cliJob;
        if (!jid || node.dataset.cliStatus !== 'running') continue;
        try {
          const j = await api.get(`/runner/jobs/${encodeURIComponent(jid)}`);
          const bodyEl = node.querySelector('.msg-body');
          const stEl = node.querySelector('[data-cli-st]');
          if (stEl && j.live_status) stEl.textContent = j.live_status;
          const clean = (j.clean_reply || '').trim();
          if (bodyEl && clean) {
            bodyEl.innerHTML = fmtBody(clean);
            if (stickBottom) feedEl.scrollTop = feedEl.scrollHeight;
          }
          if (j.status !== 'running') {
            node.dataset.cliStatus = j.status;
            finishedAny = true;
          }
        } catch { /* ignore transient poll */ }
      }
      if (finishedAny) {
        clearInterval(cliStreamTimer);
        cliStreamTimer = null;
        refresh();
      }
    }, 450);
  }

  pollTimer = setInterval(async () => {
    try {
      if (root.querySelector('[data-cli-job][data-cli-status="running"]')) return;
      const cid = storedConversation();
      const s = await api.get('/brain/state' + (cid ? `?conversation_id=${cid}` : ''));
      const anchor = root.querySelector('#rail-tasks');
      if (!anchor) { stopPoll(); return; }
      anchor.outerHTML = railTasks(s);
      const d = root.querySelector('#rail-decisions');
      if (d) d.outerHTML = railDecisions(s);
      const b = root.querySelector('#rail-budget');
      if (b) b.outerHTML = railBudget(s);
      // 任务状态变了，或服务端写进了新消息（任务汇报 / 确认卡 / 系统提示）→ 重绘对话流。
      // 发送进行中不重绘，等回话回来由发送逻辑自己刷新。
      const sig = pollSignature(s);
      const fresh = sig !== pollSig;
      pollSig = sig;
      if (fresh && !sending) refresh();
    } catch { /* 轮询失败静默 */ }
  }, 6000);
}
