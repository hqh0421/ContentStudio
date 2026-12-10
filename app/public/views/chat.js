import { api } from '../api.js';
import { esc } from '../format.js';
import { badge, toast } from '../ui.js';
import { openSampleDetail } from './assets.js';
import { loadBrief, briefBlock, briefRail, bindBrief } from './brief.js';

/* 对话（C1-③ 0.4.30 建；0.4.38 极简高级风重排）：
   居中会话列、助手文档式排版、悬浮输入卡；大脑只做听懂/派活/汇报。 */

let pollTimer = null;
let sending = false;
let pendingAtts = []; // 已上传待随消息发出的附件 {id, name, bytes}
let pollSig = ''; // 右栏轮询上次看到的状态签名：变了才重绘对话流（任务卡、汇报、确认卡跟着更新）
let stickBottom = true; // 用户往上翻历史时，后台刷新不把对话流拽回底部

const CONV_KEY = 'cs.chat.conversation_id';
function storedConversation() { const n = Number(localStorage.getItem(CONV_KEY) || 0); return n || null; }

function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round((n || 0) / 1024)) + 'KB'; }

function attChipsHtml() {
  if (!pendingAtts.length) return '';
  return `<div class="attach-chips" id="attach-chips">${pendingAtts.map(a => `
    <span class="attach-chip"><span class="grow" title="${esc(a.name)}">${esc(a.name)}</span><span class="muted">${fmtBytes(a.bytes)}</span>
      <button class="attach-x" data-attach-x="${a.id}" title="移除">×</button></span>`).join('')}</div>`;
}

function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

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
    return `<div class="taskcard-row">
      <span class="mono">任务 #${t.id}</span> ${statusBadge(t.status)}
      <span class="muted">${esc(t.progress || t.error || t.kind)}</span>
      ${['queued', 'running'].includes(t.status) ? `<button class="btn btn-sm" data-task-cancel="${t.id}">取消</button>` : ''}
    </div>`;
  }).join('');
  return `<div class="taskcard"><div class="taskcard-title">任务卡</div>${rows}</div>`;
}

function fmtBody(text) {
  // 极简 Markdown：**加粗** 与 `行内代码`；先转义防注入，再替换标记
  return esc(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code style="background:var(--surface-2);padding:1px 5px;border-radius:5px;font-family:var(--mono);font-size:12px">$1</code>');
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
    return `<div class="msg msg-user">
      <div class="msg-meta"><span>${esc(shortTime(m.created_at))}</span></div>
      <div class="msg-body">${fmtBody(m.content)}</div>
      ${attRow}
    </div>`;
  }
  if (m.role === 'system') {
    return `<div class="msg msg-system"><span class="msg-body">${esc(m.content)}</span></div>`;
  }
  return `<div class="msg msg-brain">
    <div class="brain-avatar">CS</div>
    <div class="brain-body">
      <div class="msg-meta"><b>大脑</b><span>${esc(shortTime(m.created_at))}</span><button class="msg-copy" title="复制这条回复">复制</button></div>
      <div class="msg-body">${fmtBody(m.content)}</div>
      ${extra}
    </div>
  </div>`;
}

const HERO_CHIPS = [
  '拆这条视频：https://www.bilibili.com/video/BV…',
  '让「管」巡检一下平台',
  '查公众号近 30 天概览',
  '看看今天有什么值得写的'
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
    <div class="rail-row clickable${c.id === activeId ? ' active' : ''}" data-conv="${c.id}" title="${esc(c.title || '未命名对话')}">
      <span class="grow">${esc((c.title || '未命名对话').slice(0, 16))}</span>
      <span class="muted" style="font-size:10.5px;flex:0 0 auto">${c.message_count}条</span>
    </div>`).join('');
  return `<div class="rail-card" id="rail-history">
    <div class="rail-title"><span>对话历史</span><button class="btn btn-sm" id="conv-new">＋ 新对话</button></div>
    ${rows || '<div class="rail-empty">还没有对话。</div>'}</div>`;
}

export async function render(root, params, ctx) {
  stopPoll();
  const keepInput = root.querySelector('#chat-input')?.value || '';

  const storedId = storedConversation();
  const [msgs, state, convs, cfg, brief] = await Promise.all([
    api.get('/brain/messages' + (storedId ? `?conversation_id=${storedId}` : '')),
    api.get('/brain/state' + (storedId ? `?conversation_id=${storedId}` : '')),
    api.get('/brain/conversations'),
    api.get('/agent/config').catch(() => ({ data: { config: {} } })),
    loadBrief()
  ]);
  const activeId = (storedId && convs.items.some(c => c.id === storedId)) ? storedId : (msgs.conversationId || null);
  localStorage.setItem(CONV_KEY, String(activeId || ''));
  const modelName = cfg.data?.config?.model || '';
  const tasksById = new Map(state.tasks.map(t => [t.id, t]));

  // 空会话：欢迎语 + 今天写什么（完整块）；有消息的会话：候选放右栏紧凑卡，不挤对话流
  const feed = msgs.items.length
    ? msgs.items.map(m => renderMsg(m, tasksById)).join('')
    : `<div class="chat-hero">
        <div class="chat-hero-mark">CS</div>
        <h3>今天写什么？</h3>
        <p>贴一条 B 站链接说「拆这条」，或者让「管」巡检平台、「数」查公众号数据——发完我来派活与汇报。</p>
        <div class="chat-chips">${HERO_CHIPS.map(p => `<button class="chat-chip" data-prompt="${esc(p)}">${esc(p)}</button>`).join('')}</div>
        ${briefBlock(brief)}
      </div>`;

  // 重绘前记下输入框是否有焦点、对话流滚在哪，重绘后还原（后台刷新不打断正在输入的人）
  const prevFeed = root.querySelector('#chat-feed');
  if (!prevFeed) stickBottom = true; // 刚进对话页（别的页跳过来、或面板按钮刚派了活）：从最新一条看起
  const prevTop = prevFeed ? prevFeed.scrollTop : 0;
  const hadFocus = prevFeed && document.activeElement?.id === 'chat-input';

  root.innerHTML = `
    <div class="chat-layout">
      <section class="chat-main">
        <div class="chat-feed" id="chat-feed"><div class="chat-col">${feed}</div></div>
        <div class="chat-composer">
          ${attChipsHtml()}
          <textarea id="chat-input" rows="1" placeholder="给大脑派活…（可粘贴截图或拖入附件，/ 后跟指令）">${esc(keepInput)}</textarea>
          <div class="composer-foot">
            <div class="composer-left">
              <button class="composer-iconbtn" id="attach-add" title="添加附件（图片 / 文档 / 音视频）">＋</button>
              <input type="file" id="attach-file" multiple hidden>
              <button class="composer-iconbtn mic" id="attach-mic" disabled title="语音输入（ASR）即将开放">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
              </button>
            </div>
            <div class="composer-right">
              <span class="composer-model" title="当前模型">${esc(modelName)}</span>
              <span class="composer-context">会话 #${activeId ?? '—'} · Enter 发送 · 改稿与发布由你拍板</span>
              <button class="composer-send" id="chat-send" title="发送" ${sending ? 'disabled' : ''}>↑</button>
            </div>
          </div>
        </div>
      </section>
      <aside class="chat-rail">
        ${msgs.items.length ? briefRail(brief) : ''}
        ${railConversations(convs, activeId)}
        ${railTasks(state)}
        ${railDecisions(state)}
        ${railBudget(state)}
      </aside>
    </div>`;

  const feedEl = root.querySelector('#chat-feed');
  feedEl.scrollTop = stickBottom ? feedEl.scrollHeight : prevTop;
  // 往上翻历史后不再自动贴底；滚回底部附近恢复跟随
  feedEl.addEventListener('scroll', () => {
    stickBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 80;
  }, { passive: true });
  pollSig = pollSignature(state);

  const refresh = () => render(root, params, ctx);
  bindBrief(root, brief, refresh);

  const inputEl = root.querySelector('#chat-input');
  const sendBtn = root.querySelector('#chat-send');
  const autoSize = () => { if (!inputEl) return; inputEl.style.height = 'auto'; inputEl.style.height = Math.min(inputEl.scrollHeight, 180) + 'px'; };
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

  root.querySelector('#chat-send')?.addEventListener('click', async () => {
    const text = (inputEl?.value || '').trim();
    if ((!text && !pendingAtts.length) || sending) return;
    sending = true;
    stickBottom = true;
    if (sendBtn) sendBtn.disabled = true;
    // 思考中的临时气泡：刷新后由真实回复替换
    const think = document.createElement('div');
    think.className = 'msg msg-brain msg-thinking';
    think.innerHTML = '<div class="brain-avatar">CS</div><div>正在思考<span class="think-dots"><i></i><i></i><i></i></span></div>';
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

  root.querySelector('#conv-new')?.addEventListener('click', async () => {
    try {
      const r = await api.post('/brain/conversations', {});
      localStorage.setItem(CONV_KEY, String(r.id));
      stickBottom = true;
      toast(`已开新对话 #${r.id}，上下文从零开始`);
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  });

  // 事件委托：右栏每 6 秒被整块换掉，绑在按钮上的监听会随旧元素一起失效，所以统一挂在布局容器上
  root.querySelector('.chat-layout').addEventListener('click', async (e) => {
    const el = e.target.closest('[data-task-cancel],[data-open-sample],[data-confirm-card],[data-dismiss-card],[data-conv]');
    if (!el) return;
    try {
      if (el.hasAttribute('data-task-cancel')) {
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
      } else if (el.hasAttribute('data-conv')) {
        localStorage.setItem(CONV_KEY, el.dataset.conv);
        stickBottom = true;
        refresh();
      }
    } catch (err) { toast(err.message, 'err'); }
  });

  pollTimer = setInterval(async () => {
    try {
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
