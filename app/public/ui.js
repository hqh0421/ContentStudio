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
