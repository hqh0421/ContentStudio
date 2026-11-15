import { api } from '../api.js';
import { esc, fmt, shortDate } from '../format.js';
import { card, badge, srcTile, empty } from '../ui.js';

const state = { tab: 'assets' };

function sourceTone(s) {
  if (s === '已导入') return 'b-green';
  if (s.startsWith('需')) return 'b-amber';
  return 'b-neutral';
}

export async function render(root, params, ctx) {
  const [assets, cfg] = await Promise.all([api.get('/assets'), api.get('/sources')]);
  ctx.setContext(`${cfg.imported.covers} 张封面 · ${cfg.imported.articles} 篇内容资产`);

  const tabs = `<div class="tabs">
    <button class="tab ${state.tab === 'assets' ? 'active' : ''}" data-tab="assets">内容资产</button>
    <button class="tab ${state.tab === 'sources' ? 'active' : ''}" data-tab="sources">站外信源</button>
  </div>`;

  let body = '';
  if (state.tab === 'assets') {
    body = card('封面与内容资产', `${assets.items.length} 张封面 · 来自已导入文章`, assets.items.length
      ? `<div class="cover-grid">${assets.items.map(a => `
        <a class="cover-card" href="#/create?id=${a.id}" style="color:inherit">
          <img src="${esc(a.cover_path)}" alt="${esc(a.title)}" loading="lazy">
          <div class="body"><div class="t">${esc(a.title)}</div>
          <div class="m"><span>${esc(shortDate(a.published_at))}</span><span>阅读 ${fmt(a.reads)}</span></div></div>
        </a>`).join('')}</div>`
      : empty('还没有封面。导入文章时会一并复制封面图。'),
      `<span class="muted">点击打开稿件</span>`);
  } else {
    const external = cfg.sources.filter(s => s.category === '海外社区' || s.category === '第三方情报');
    body = card('站外信源', `${external.length} 个 · 均未接入真实内容`, `
      <div class="view-note" style="margin-bottom:14px">MVP 只导入本地公众号数据。站外平台需要密钥或审批，接上之前不展示任何虚构内容。</div>
      <div class="scroll-x"><table>
        <thead><tr><th>平台</th><th>类别</th><th>接入方式</th><th>状态</th><th>限制</th></tr></thead>
        <tbody>${external.map(s => `<tr>
          <td><div class="src-inline">${srcTile(s, 'lg')}<span><b>${esc(s.name)}</b></span></div></td>
          <td>${esc(s.category)}</td><td>${esc(s.access)}</td><td>${badge(s.status, sourceTone(s.status))}</td>
          <td class="muted">${esc(s.note)}</td></tr>`).join('')}</tbody>
      </table></div>`, `<span class="muted">${external.filter(s => s.status === '已导入').length} 个已接入</span>`);
  }

  root.innerHTML = `
    <div class="stat-row">
      <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">文章</span></div><div class="stat-num">${cfg.imported.articles}</div><div class="stat-label">已导入文章</div><div class="stat-foot">含草稿与已下架</div></div>
      <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">全文</span></div><div class="stat-num">${cfg.imported.withContent}</div><div class="stat-label">有完整正文</div><div class="stat-foot">Markdown 原文</div></div>
      <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">封面</span></div><div class="stat-num">${assets.items.length}</div><div class="stat-label">封面与插图</div><div class="stat-foot">媒体文件在数据卷</div></div>
      <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">指标</span></div><div class="stat-num">${cfg.imported.withMetrics}</div><div class="stat-label">有阅读指标</div><div class="stat-foot">其余待后台补齐</div></div>
    </div>
    ${tabs}${body}`;

  root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => {
    state.tab = el.dataset.tab; render(root, params, ctx);
  }));
}
