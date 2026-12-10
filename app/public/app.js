import { api } from './api.js';
import { go, route } from './nav.js';
import { esc } from './format.js';
import { openSettings } from './agentui.js';

const routes = {
  chat: () => import('./views/chat.js'),
  overview: () => import('./views/overview.js'),
  topics: () => import('./views/topics.js'),
  create: () => import('./views/create.js'),
  assets: () => import('./views/assets.js'),
  ops: () => import('./views/ops.js')
};

const titles = {
  chat: ['对话', '统一入口 · 大脑派活'],
  overview: ['总览', '结果与待办'],
  topics: ['选题', '可用选题与信源'],
  create: ['创作', '稿件、编辑与预览'],
  assets: ['素材', '内容资产与站外信源'],
  ops: ['运营', '公众号数据与结论']
};

const viewEl = document.getElementById('view');
const titleEl = document.getElementById('view-title');
const subEl = document.getElementById('view-sub');
const contextEl = document.getElementById('context-pill');
const noteEl = document.getElementById('side-import');

const ctx = {
  go,
  setTitle(title, sub = '') { titleEl.textContent = title; subEl.textContent = sub; },
  setContext(text) { contextEl.textContent = text; },
  setSub(text) { subEl.textContent = text; }
};

function activeNav(name) {
  document.querySelectorAll('.nav-item').forEach(el => {
    const on = el.dataset.route === name;
    el.classList.toggle('active', on);
    if (on) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

function fatal(message) {
  viewEl.innerHTML = `<div class="fatal"><h2>页面没能加载</h2><p class="muted">${esc(message)}</p>
    <pre>请确认服务仍在运行，然后点右上角「刷新」。</pre></div>`;
}

let rendering = false;

async function render() {
  const { name, params } = route();
  const key = routes[name] ? name : 'chat';
  activeNav(key);
  const [t, sub] = titles[key];
  ctx.setTitle(t, sub);
  if (!routes[key]) { go('/chat'); return; }
  rendering = true;
  viewEl.innerHTML = '<div class="app-loading">加载中…</div>';
  try {
    const mod = await routes[key]();
    if (!rendering) return;
    await mod.render(viewEl, params, ctx);
  } catch (err) {
    console.error(err);
    if (err.status === 401) fatal('需要登录：请刷新页面并输入访问账号。');
    else fatal(err.message || '未知错误');
  } finally {
    rendering = false;
  }
}

async function boot() {
  try {
    const info = await api.get('/sources');
    const imp = info.imported;
    contextEl.textContent = `已导入 ${imp.articles} 篇 · ${imp.withMetrics} 篇有指标`;
    noteEl.textContent = info.lastImport ? `上次导入 ${info.lastImport}` : '尚未导入数据';
    document.getElementById('side-note').innerHTML =
      `<b>数据源</b><br>${info.nickname ? esc(info.nickname) + ' · 本地数据' : '公众号本地数据'}<br><span id="side-import">${info.lastImport ? '上次导入 ' + esc(info.lastImport) : '尚未导入数据'}</span>`;
  } catch (err) {
    contextEl.textContent = '数据未就绪';
    noteEl.textContent = err.message;
  }
  await render();
}

document.querySelectorAll('.nav-item').forEach(el => {
  el.addEventListener('click', () => go('/' + el.dataset.route));
});
document.getElementById('refresh').addEventListener('click', () => render());
document.getElementById('settings').addEventListener('click', () => openSettings(() => render()));
window.addEventListener('hashchange', render);
window.addEventListener('DOMContentLoaded', () => {});

boot();
