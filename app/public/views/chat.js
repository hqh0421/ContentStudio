import { api } from '../api.js';
import { esc } from '../format.js';
import { badge, empty, toast } from '../ui.js';
import { openSampleDetail } from './assets.js';

/* 对话（C1-③ 0.4.30）：统一入口。大脑只做听懂/派活/汇报；
   任务卡与确认卡内嵌在消息流里，右侧任务账每 6 秒刷新一次。 */

let pollTimer = null;
let sending = false;

const CONV_KEY = 'cs.chat.conversation_id';
function storedConversation() { const n = Number(localStorage.getItem(CONV_KEY) || 0); return n || null; }

function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

function kindBadge(role, kind) {
  if (role === 'user') return badge('你', 'b-neutral');
  if (role === 'system') return badge('系统', 'b-amber');
  if (kind === 'decision') return badge('确认卡', 'b-amber');
  if (kind === 'task') return badge('任务', 'b-primary');
  return badge('大脑', 'b-green');
}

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

function renderMsg(m, tasksById, refresh) {
  const isUser = m.role === 'user';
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
  return `
    <div class="msg ${isUser ? 'msg-user' : m.role === 'system' ? 'msg-system' : 'msg-brain'}">
      <div class="msg-head">${kindBadge(m.role, m.kind)}<span class="muted" style="font-size:11px">${esc(m.created_at || '')}</span></div>
      <div class="msg-body">${esc(m.content)}</div>
      ${extra}
    </div>`;
}

function railTasks(state) {
  const rows = state.tasks.slice(0, 6).map(t => `
    <div class="rail-row">
      <span class="mono">#${t.id}</span>${statusBadge(t.status)}
      <span class="grow muted" title="${esc(t.progress || t.error || '')}">${esc(t.title || t.kind || '')}</span>
      ${['queued', 'running'].includes(t.status) ? `<button class="btn btn-sm" data-task-cancel="${t.id}">取消</button>` : ''}
    </div>`).join('');
  return `<div class="rail-card" id="rail-tasks"><div class="rail-title">任务账</div>${rows || '<div class="rail-empty">还没有任务。对话里派活后会在这里跟踪进度。</div>'}</div>`;
}

function railDecisions(state) {
  const rows = state.decisions.map(d => `
    <div class="rail-row">
      <span class="mono">#${d.sample_id}</span>
      <span class="grow" title="${esc(d.title || '')}">${esc((d.title || '').slice(0, 16)) || '样本'}</span>
      <button class="btn btn-sm" data-open-sample="${d.sample_id}">去确认</button>
    </div>`).join('');
  return `<div class="rail-card" id="rail-decisions"><div class="rail-title">待拍板</div>${rows || '<div class="rail-empty">没有待确认的拆解卡。</div>'}</div>`;
}

function railBudget(state) {
  const pct = state.budget.budget ? Math.min(100, Math.round((state.budget.used / state.budget.budget) * 100)) : 0;
  return `<div class="rail-card rail-budget" id="rail-budget"><div class="rail-title">今日 token 预算</div>
    <div class="rail-budget-num">${pct}%</div>
    <div class="rail-budget-sub">${state.budget.used} / ${state.budget.budget}</div>
    <div class="bar"><i style="width:${pct}%"></i></div></div>`;
}

function railConversations(convs, activeId) {
  const rows = convs.items.map(c => `
    <div class="rail-row" data-conv="${c.id}" style="cursor:pointer;${c.id === activeId ? 'background:rgba(224,82,45,.07);border-radius:7px;' : ''}">
      <span class="grow" title="${esc(c.title || '未命名对话')}">${esc((c.title || '未命名对话').slice(0, 16))}</span>
      <span class="muted" style="font-size:10.5px;flex:0 0 auto">${c.message_count}条</span>
    </div>`).join('');
  return `<div class="rail-card" id="rail-history">
    <div class="rail-title" style="display:flex;justify-content:space-between;align-items:center">对话历史
      <button class="btn btn-sm" id="conv-new">＋新对话</button></div>
    ${rows || '<div class="rail-empty">还没有对话。</div>'}</div>`;
}

export async function render(root, params, ctx) {
  stopPoll();
  const keepInput = root.querySelector('#chat-input')?.value || '';

  const storedId = storedConversation();
  const [msgs, state, convs] = await Promise.all([
    api.get('/brain/messages' + (storedId ? `?conversation_id=${storedId}` : '')),
    api.get('/brain/state'),
    api.get('/brain/conversations')
  ]);
  const activeId = (storedId && convs.items.some(c => c.id === storedId)) ? storedId : (msgs.conversationId || null);
  localStorage.setItem(CONV_KEY, String(activeId || ''));
  const tasksById = new Map(state.tasks.map(t => [t.id, t]));

  const feed = msgs.items.length
    ? msgs.items.map(m => renderMsg(m, tasksById)).join('')
    : `<div class="notice">跟大脑说你要做什么。例如：贴一条 B 站链接说「拆这条」——它会派给「拆」：代下音频 → 本地转写 → 出脚本拆解卡，几分钟内汇报。也可以让它基于已有样本写卡、定选题、起初稿。</div>`;

  root.innerHTML = `
    <div class="chat-layout">
      <section class="chat-main">
        <div class="card chat-shell">
          <div class="chat-feed" id="chat-feed">${feed}</div>
          <div class="chat-composer">
            <textarea id="chat-input" rows="3" placeholder="跟大脑说你要做什么…（例：拆这条 https://www.bilibili.com/video/BV…）">${esc(keepInput)}</textarea>
            <div class="composer-side">
              <button class="btn btn-primary" id="chat-send" ${sending ? 'disabled' : ''}>${sending ? '思考中…' : '发送'}</button>
              <div class="composer-hint">Ctrl+Enter 发送 · 改稿、确认、发布都由你拍板</div>
            </div>
          </div>
        </div>
      </section>
      <aside class="chat-rail">
        ${railConversations(convs, activeId)}
        ${railTasks(state)}
        ${railDecisions(state)}
        ${railBudget(state)}
      </aside>
    </div>`;

  const feedEl = root.querySelector('#chat-feed');
  feedEl.scrollTop = feedEl.scrollHeight;

  const refresh = () => render(root, params, ctx);

  root.querySelector('#chat-send')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const input = root.querySelector('#chat-input');
    const text = (input?.value || '').trim();
    if (!text) { toast('先说点什么', 'err'); return; }
    sending = true;
    btn.disabled = true; btn.textContent = '大脑思考中…';
    try {
      const r = await api.post('/brain/chat', { text, conversation_id: storedConversation() || undefined });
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
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); root.querySelector('#chat-send')?.click(); }
  });

  root.querySelector('#conv-new')?.addEventListener('click', async () => {
    try {
      const r = await api.post('/brain/conversations', {});
      localStorage.setItem(CONV_KEY, String(r.id));
      toast(`已开新对话 #${r.id}，上下文从零开始`);
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  });
  root.querySelectorAll('[data-conv]').forEach(el => el.addEventListener('click', () => {
    localStorage.setItem(CONV_KEY, el.dataset.conv);
    refresh();
  }));

  root.querySelectorAll('[data-open-sample]').forEach(el => el.addEventListener('click', () => {
    openSampleDetail(el.dataset.openSample, refresh);
  }));
  root.querySelectorAll('[data-confirm-card]').forEach(el => el.addEventListener('click', async () => {
    try {
      await api.post(`/samples/${el.dataset.confirmCard}/card`, { action: 'confirm' });
      toast('拆解卡已确认，可被选题与初稿引用');
      await api.post('/brain/chat', { text: `我已确认样本 #${el.dataset.confirmCard} 的拆解卡。` }).catch(() => {});
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));
  root.querySelectorAll('[data-dismiss-card]').forEach(el => el.addEventListener('click', async () => {
    try {
      await api.post(`/samples/${el.dataset.dismissCard}/card`, { action: 'dismiss' });
      toast('已标为改完再确认'); refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));
  root.querySelectorAll('[data-task-cancel]').forEach(el => el.addEventListener('click', async () => {
    try {
      await api.post(`/tasks/${el.dataset.taskCancel}/cancel`, {});
      toast('任务已取消'); refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));

  pollTimer = setInterval(async () => {
    try {
      const s = await api.get('/brain/state');
      const anchor = root.querySelector('#rail-tasks');
      if (!anchor) { stopPoll(); return; }
      anchor.outerHTML = railTasks(s);
      const d = root.querySelector('#rail-decisions');
      if (d) d.outerHTML = railDecisions(s);
      const b = root.querySelector('#rail-budget');
      if (b) b.outerHTML = railBudget(s);
    } catch { /* 轮询失败静默 */ }
  }, 6000);
}
