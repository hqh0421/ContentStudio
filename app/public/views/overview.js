import { api } from '../api.js';
import { esc, fmt, pct, shortDate, statusLabel, statusTone, platformLabel } from '../format.js';
import { card, stat, badge, empty, spinner } from '../ui.js';
import { loadBrief, briefBlock, bindBrief } from './brief.js';

/** 本周的周数与起止日期（本地时间）。此前这里写死「第 46 周」。 */
function weekLabel(d = new Date()) {
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  // ISO 周数：周四所在的年份 + 与当年 1 月 4 日的整周差
  const thursday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3);
  const jan4 = new Date(thursday.getFullYear(), 0, 4);
  const week = 1 + Math.round(((thursday - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  const md = x => `${x.getMonth() + 1} 月 ${x.getDate()} 日`;
  return { week, range: `${md(monday)}–${md(sunday)}` };
}

export async function render(root, params, ctx) {
  const [ov, ins, brief] = await Promise.all([api.get('/overview'), api.get('/insights'), loadBrief()]);
  const t = ov.totals;
  const latest = ov.latest[0];
  ctx.setContext(`已发布 ${t.published} 篇 · 阅读 ${fmt(t.reads)}`);
  ctx.setSub(ov.sourceRange ? `数据区间 ${ov.sourceRange}` : '公众号本地导出');

  if (!t.total) {
    root.innerHTML = card('还没有数据', '先导入公众号文章与运营数据', empty('运行 <b>npm run import</b> 后再刷新。'));
    return;
  }

  const adopted = ins.items.filter(i => i.status === 'adopted').length;
  const undecided = ins.items.filter(i => i.status === 'undecided').length;
  const wk = weekLabel();
  const draft = ov.latestDraft;

  root.innerHTML = `
  <div class="hero">
    <div>
      <div class="hero-eyebrow">本周 · 第 ${wk.week} 周（${wk.range}）</div>
      <div class="hero-title sm">${latest ? esc(latest.title) : '从一篇旧文开始，拆出下一轮选题'}</div>
      <div class="hero-meta">
        ${latest ? `<span class="pill">最近发布 · ${esc(shortDate(latest.published_at))}</span>` : ''}
        <span class="pill">阅读 ${latest ? fmt(latest.reads) : '—'}</span>
        <span class="pill">指标覆盖 ${pct(ov.coverage)}</span>
      </div>
      <div class="hero-actions">
        ${draft ? `<a class="btn btn-primary" href="#/create?id=${draft.id}">继续创作</a>` : '<a class="btn btn-primary" href="#/create">去创作</a>'}
        <a class="btn" href="#/topics">去选题</a>
        <a class="btn" href="#/ops">看数据</a>
      </div>
    </div>
    <div class="hero-stats">
      <div class="hero-stat"><b>${t.published}</b><span>篇已发布</span></div>
      <div class="hero-stat"><b>${fmt(t.reads)}</b><span>累计阅读</span></div>
      <div class="hero-stat"><b>${ov.pendingTopics}</b><span>张选题待拍板</span></div>
    </div>
  </div>

  ${brief ? card('今天写什么', `${brief.date.slice(5).replace('-', ' 月 ')} 日 · 赛道内热点聚成 ${brief.directions} 个方向 · 已去掉与站内同题的`, briefBlock(brief), `<a class="btn btn-sm" href="#/assets">全部热点</a>`) : ''}

  <div class="stat-row">
    ${stat({ label: '累计阅读', num: fmt(t.reads), foot: `${t.measured} 篇已登记指标`, tone: 't-peach', icon: '阅读' })}
    ${stat({ label: '篇均阅读', num: fmt(t.avg), foot: '只计有指标的篇目', tone: 't-mint', icon: '篇均' })}
    ${stat({ label: '分享率', num: pct(t.shareRate, 2), foot: `分享 ${fmt(t.shares)}`, tone: 't-lilac', icon: '分享' })}
    ${stat({ label: '净增关注', num: fmt(t.follows), foot: '累计新增关注', tone: 't-sky', icon: '关注' })}
  </div>

  ${card('四步闭环', '选题 → 创作 → 发布 → 数据回流', `
    <div class="flow">
      <button class="flow-step" data-go="topics"><b>选题</b>${ov.pendingTopics} 张待拍板</button>
      <div class="arrow">→</div>
      <button class="flow-step" data-go="create"><b>创作</b>${t.drafts} 篇草稿</button>
      <div class="arrow">→</div>
      <button class="flow-step" data-go="ops"><b>发布</b>${t.published} 篇已发</button>
      <div class="arrow">→</div>
      <button class="flow-step" data-go="ops"><b>数据回流</b>${undecided} 条结论待处理</button>
    </div>`)}

  <div class="grid g3">
    ${card('当前主线', '最近一篇', latest ? `
      <div class="recent-row" style="padding-top:0">
        ${latest.cover_path ? `<img class="recent-thumb" src="${esc(latest.cover_path)}" alt="">` : ''}
        <div class="recent-body">
          <div class="recent-title" style="white-space:normal">${esc(latest.title)}</div>
          <div class="recent-meta">${esc(shortDate(latest.published_at))} · ${badge(statusLabel(latest.status), statusTone(latest.status))}</div>
        </div>
      </div>
      <div class="kv">
        <div>类型</div><div>${esc(latest.type || '未分类')}</div>
        <div>阅读</div><div class="mono">${fmt(latest.reads)}</div>
        <div>分享</div><div class="mono">${fmt(latest.shares)}</div>
        <div>操作</div><div><a class="btn btn-sm" href="#/create?id=${latest.id}">打开</a></div>
      </div>` : empty('暂无文章'))}

    ${card('本周待办', '', `
      <div class="list-row"><div class="idx">1</div><div class="body"><div class="ttl">拍板 ${ov.pendingTopics} 张选题</div><div class="muted">从已发高阅读文章提炼</div></div><a class="btn btn-sm" href="#/topics">去处理</a></div>
      <div class="list-row"><div class="idx">2</div><div class="body"><div class="ttl">${t.drafts} 篇草稿待完成</div><div class="muted">写完可直接站内预览</div></div><a class="btn btn-sm" href="#/create">去创作</a></div>
      <div class="list-row"><div class="idx">3</div><div class="body"><div class="ttl">补 ${t.published - t.measured} 篇缺失指标</div><div class="muted">缺口会拉低数据结论可信度</div></div><a class="btn btn-sm" href="#/ops">看缺口</a></div>`)}

    ${card('数据快照', ov.sourceRange || '', `
      <div class="kv">
        <div>指标覆盖</div><div><span class="mono">${pct(ov.coverage)}</span> · ${t.measured}/${t.published}</div>
        <div>收藏</div><div class="mono">${fmt(t.favorites)}</div>
        <div>已下架</div><div class="mono">${t.archived}</div>
        <div>上次导入</div><div>${esc(ov.lastImport || '未记录')}</div>
      </div>`)}
  </div>

  ${card('最近发布', `最近 ${ov.latest.length} 篇`, ov.latest.map(a => `
    <div class="recent-row">
      ${a.cover_path ? `<img class="recent-thumb" src="${esc(a.cover_path)}" alt="">` : '<div class="recent-thumb"></div>'}
      <div class="recent-body">
        <a class="recent-title" href="#/create?id=${a.id}" style="display:block;color:inherit">${esc(a.title)}</a>
        <div class="recent-meta"><span>${esc(shortDate(a.published_at))}</span><span>${esc(a.type || '未分类')}</span><span>阅读 ${fmt(a.reads)}</span></div>
      </div>
      ${badge(statusLabel(a.status), statusTone(a.status))}
    </div>`).join(''), `<a class="btn btn-sm" href="#/ops">全部 ${t.published} 篇</a>`)}

  ${card('数据结论', `最近 ${ins.items.length} 条 · ${adopted} 条已采纳`, ins.items.slice(0, 3).map(i => `
    <div class="insight${i.tone === 'amber' ? ' t-amber' : i.tone === 'rose' ? ' t-rose' : ''}">
      <div class="insight-f">${esc(i.finding)}</div>
      <div class="insight-b">依据：${esc(i.basis)}</div>
      <div class="insight-foot"><div class="inline-badges"><span class="pill">回流 → ${esc(i.target)}</span><span class="pill">${esc(i.action)}</span>${badge(i.status === 'adopted' ? '已采纳' : i.status === 'rejected' ? '已忽略' : '待处理', i.status === 'adopted' ? 'b-green' : i.status === 'rejected' ? 'b-rose' : 'b-amber')}</div><a class="btn btn-sm" href="#/ops">处理</a></div>
    </div>`).join(''), `<a class="btn btn-sm" href="#/ops">全部结论</a>`)}
  `;

  root.querySelectorAll('[data-go]').forEach(el => {
    el.addEventListener('click', () => { location.hash = '#/' + el.dataset.go; });
  });
  bindBrief(root, brief, () => render(root, params, ctx));
}
