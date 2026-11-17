import { esc } from './format.js';

export function card(title, sub, body, right = '') {
  return `<div class="card"><div class="card-h"><div><div class="card-t">${title}</div>${sub ? `<div class="card-sub">${sub}</div>` : ''}</div>${right}</div>${body}</div>`;
}

export function stat({ tone = 't-peach', label, num, foot = '', delta = '', down = false, icon = '' }) {
  return `<div class="stat ${tone}">
    <div class="stat-top"><span class="stat-ico">${esc(icon || label.slice(0, 2))}</span>${delta ? `<span class="stat-delta${down ? ' down' : ''}">${esc(delta)}</span>` : ''}</div>
    <div class="stat-num${num === '未登记' ? ' na' : ''}">${num}</div>
    <div class="stat-label">${esc(label)}</div>
    ${foot ? `<div class="stat-foot">${foot}</div>` : ''}
  </div>`;
}

export function srcTile(source, cls = '') {
  if (!source) return '';
  return `<span class="src-tile ${cls}" style="--c:${esc(source.color || '#8C7A67')}">${esc(source.short || '?')}</span>`;
}

export function badge(text, tone = 'b-neutral') {
  return `<span class="badge ${tone}">${esc(text)}</span>`;
}

export function empty(text) {
  return `<div class="empty-state">${text}</div>`;
}

/* 通用分页条：最多露 5 个页码（首尾 + 当前±2），中间省略号。
   id 用于同页多处分页区分事件，onChange 收目标页码。 */
export function pager(page, totalPages, id) {
  if (totalPages <= 1) return '';
  const wins = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= 2) wins.push(p);
  }
  const nums = [];
  let prev = 0;
  for (const p of wins) {
    if (p - prev > 1) nums.push('<span class="pager-gap">…</span>');
    nums.push(`<button class="pager-btn${p === page ? ' active' : ''}" data-pager="${esc(id)}" data-page="${p}">${p}</button>`);
    prev = p;
  }
  return `<div class="pager">
    <button class="pager-btn" data-pager="${esc(id)}" data-page="${Math.max(1, page - 1)}" ${page === 1 ? 'disabled' : ''} aria-label="上一页">‹</button>
    ${nums.join('')}
    <button class="pager-btn" data-pager="${esc(id)}" data-page="${Math.min(totalPages, page + 1)}" ${page === totalPages ? 'disabled' : ''} aria-label="下一页">›</button>
    <span class="pager-note">${page} / ${totalPages} 页</span>
  </div>`;
}

export function bindPager(root, id, onChange) {
  root.querySelectorAll(`[data-pager="${id}"]`).forEach(el =>
    el.addEventListener('click', () => onChange(Number(el.dataset.page))));
}

let toastTimer = null;
export function toast(msg, type = 'ok') {
  const old = document.querySelector('.toast');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'err' ? ' err' : ' ok');
  el.textContent = msg;
  document.body.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 3200);
}

export function openModal({ title, sub = '', body = '', okText = '确定', cancelText = '取消', onOk = null, width = 520 }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal" style="width:min(100%,${width}px)" role="dialog" aria-modal="true">
    <h3>${title}</h3>${sub ? `<div class="sub">${sub}</div>` : ''}
    <div class="modal-body">${body}</div>
    <div class="modal-foot">
      <button class="btn btn-sm" data-close>${cancelText}</button>
      <button class="btn btn-primary btn-sm" data-ok>${okText}</button>
    </div>
  </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  const ok = wrap.querySelector('[data-ok]');
  ok.addEventListener('click', async () => {
    if (!onOk) return close();
    ok.disabled = true;
    ok.textContent = '处理中…';
    try {
      const keep = await onOk(wrap);
      if (keep !== false) close();
    } catch (err) {
      toast(err.message || '操作失败', 'err');
    } finally {
      ok.disabled = false;
      ok.textContent = okText;
    }
  });
  return { close, wrap };
}

export function spinner(text = '加载中…') {
  return `<div class="app-loading">${esc(text)}</div>`;
}
