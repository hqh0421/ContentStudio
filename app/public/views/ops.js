import { api } from '../api.js';
import { esc, fmt, pct, shortDate } from '../format.js';
import { card, badge, empty } from '../ui.js';

const state = { q: '', sort: 'reads' };

export async function render(root, params, ctx) {
  const [m, ov, ins] = await Promise.all([api.get('/metrics'), api.get('/overview'), api.get('/insights')]);
  const t = ov.totals;
  ctx.setContext(`阅读 ${fmt(t.reads)} · 分享率 ${pct(t.shareRate, 2)}`);

  const rows = m.articles
    .filter(a => !state.q || a.title.includes(state.q) || (a.type || '').includes(state.q))
    .slice()
    .sort((a, b) => state.sort === 'date'
      ? String(b.published_at || '').localeCompare(String(a.published_at || ''))
      : (b.reads ?? -1) - (a.reads ?? -1));
  const maxReads = Math.max(1, ...m.articles.map(a => a.reads || 0));
  const srcMax = Math.max(1, ...m.sources.map(s => s.reads || 0));
  const folMax = Math.max(1, ...m.followers.map(f => f.follows || 0));
  const adopted = ins.items.filter(i => i.status === 'adopted').length;

  root.innerHTML = `
  <div class="stat-row">
    <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">阅读</span></div><div class="stat-num">${fmt(t.reads)}</div><div class="stat-label">累计阅读</div><div class="stat-foot">${t.measured} 篇有指标</div></div>
    <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">分享</span><span class="stat-delta">${pct(t.shareRate, 2)}</span></div><div class="stat-num">${fmt(t.shares)}</div><div class="stat-label">累计分享</div><div class="stat-foot">分享率 = 分享 / 阅读</div></div>
    <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">关注</span></div><div class="stat-num">${fmt(t.follows)}</div><div class="stat-label">累计新增关注</div><div class="stat-foot">来自 all_articles 累计值</div></div>
    <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">覆盖</span><span class="stat-delta ${m.coverage < 80 ? 'down' : ''}">${pct(m.coverage)}</span></div><div class="stat-num">${t.measured}/${t.published}</div><div class="stat-label">指标覆盖</div><div class="stat-foot">缺口会让结论失真</div></div>
  </div>

  <div class="grid g21">
    <div>
      ${card('单篇表现', `${m.articles.length} 篇 · 阅读 / 分享 / 关注`, `
        <div class="toolbar" style="margin-bottom:8px">
          <div class="toolbar-left"><input class="search" type="text" id="q" placeholder="搜标题或类型" value="${esc(state.q)}"></div>
          <div class="toolbar-right"><select id="sort" style="width:auto"><option value="reads" ${state.sort === 'reads' ? 'selected' : ''}>按阅读</option><option value="date" ${state.sort === 'date' ? 'selected' : ''}>按日期</option></select></div>
        </div>
        <div class="scroll-x"><table class="ops-table">
          <thead><tr><th>标题</th><th>日期</th><th>阅读</th><th>分享</th><th>关注</th><th>分享率</th></tr></thead>
          <tbody>${rows.length ? rows.map(a => `<tr>
            <td class="title-cell"><a href="#/create?id=${a.id}" style="color:inherit"><span>${esc(a.title)}</span></a><div class="muted" style="font-size:10.5px">${esc(a.type || '未分类')}</div></td>
            <td class="mono">${esc(shortDate(a.published_at))}</td>
            <td><span class="readbar"><i style="width:${Math.round((a.reads || 0) / maxReads * 100)}%"></i></span><span class="mono">${fmt(a.reads)}</span></td>
            <td class="mono">${fmt(a.shares)}</td>
            <td class="mono">${fmt(a.follows)}</td>
            <td>${a.share_rate != null ? pct(a.share_rate, 2) : '—'}</td>
          </tr>`).join('') : `<tr><td colspan="6">${empty('没有匹配的篇目')}</td></tr>`}</tbody>
        </table></div>`)}
    </div>
    <div>
      ${card('阅读来源', m.sources.length ? m.sources[0].period_start + ' ~ ' + m.sources[0].period_end : '', m.sources.length
        ? m.sources.map(s => `<div class="source-row"><span class="name">${esc(s.scene)}</span><div class="bar"><i style="width:${Math.round((s.reads || 0) / srcMax * 100)}%"></i></div><span class="n">${fmt(s.reads)}</span></div>`).join('')
        : empty('还没有阅读来源 CSV'))}
      ${card('关注来源', m.followers.length ? '累计新增关注' : '', m.followers.length
        ? m.followers.map(f => `<div class="source-row"><span class="name">${esc(f.source)}</span><div class="bar green"><i style="width:${Math.round((f.follows || 0) / folMax * 100)}%"></i></div><span class="n">${fmt(f.follows)}</span></div>`).join('')
        : empty('还没有关注来源 CSV'))}
    </div>
  </div>

  <div class="grid g2">
    ${card('类型表现', '按篇均阅读排序', m.byType.length ? m.byType.map(x => `<div class="type-row"><span>${esc(x.type)}<span class="muted" style="font-size:10.5px"> · ${x.n} 篇</span></span><span class="mono">篇均 ${fmt(x.avg_reads)} · 最高 ${fmt(x.max_reads)}</span></div>`).join('') : empty('暂无数据'))}
    ${card('发布节奏', '按周汇总，阅读为累计值相加', m.byWeek.length ? m.byWeek.slice(-10).map(w => `<div class="source-row"><span class="name">${esc(w.week)}</span><div class="bar"><i style="width:${Math.min(100, Math.round((w.n || 0) / 6 * 100))}%"></i></div><span class="n">${w.n} 篇</span></div>`).join('') : empty('暂无日期数据'))}
  </div>

  ${card('数据结论 · 回流下一轮', `${ins.items.length} 条 · ${adopted} 条已采纳`, ins.items.length ? ins.items.map(i => `
    <div class="insight ${i.tone === 'amber' ? 't-amber' : i.tone === 'rose' ? 't-rose' : ''}">
      <div class="insight-f">${esc(i.finding)}</div>
      <div class="insight-b">依据：${esc(i.basis)} · 置信度 ${esc(i.confidence)}</div>
      <div class="insight-foot">
        <div class="inline-badges"><span class="pill">回流 → ${esc(i.target)}</span><span class="pill">${esc(i.action)}</span>${badge(i.status === 'adopted' ? '已采纳' : i.status === 'rejected' ? '已忽略' : '待处理', i.status === 'adopted' ? 'b-green' : i.status === 'rejected' ? 'b-rose' : 'b-amber')}</div>
        <div class="btn-row">${i.status === 'undecided' ? `<button class="btn btn-sm" data-adopt="${i.id}">采纳</button><button class="btn btn-sm" data-reject="${i.id}">忽略</button>` : `<button class="btn btn-sm" data-reset="${i.id}">撤回</button>`}${i.target === '选题' ? `<button class="btn btn-sm" data-topic="${i.id}">转成选题</button>` : ''}</div>
      </div>
    </div>`).join('') : empty('暂无结论：先补齐指标'))}
  `;

  const q = root.querySelector('#q');
  if (q) {
    let timer = null;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = q.value.trim(); render(root, params, ctx); }, 260);
    });
  }
  root.querySelector('#sort')?.addEventListener('change', e => { state.sort = e.target.value; render(root, params, ctx); });
  root.querySelectorAll('[data-adopt]').forEach(el => el.addEventListener('click', async () => {
    await api.post(`/insights/${el.dataset.adopt}/adopt`, { status: 'adopted' });
    render(root, params, ctx);
  }));
  root.querySelectorAll('[data-reject]').forEach(el => el.addEventListener('click', async () => {
    await api.post(`/insights/${el.dataset.reject}/adopt`, { status: 'rejected' });
    render(root, params, ctx);
  }));
  root.querySelectorAll('[data-reset]').forEach(el => el.addEventListener('click', async () => {
    await api.post(`/insights/${el.dataset.reset}/adopt`, { status: 'undecided' });
    render(root, params, ctx);
  }));
  root.querySelectorAll('[data-topic]').forEach(el => el.addEventListener('click', async () => {
    const item = ins.items.find(x => x.id === el.dataset.topic);
    if (!item) return;
    const quoted = item.finding.match(/《(.+?)》/);
    try {
      await api.post('/topics', {
        section: 'B',
        title: (quoted ? quoted[1] : item.finding).slice(0, 32),
        angle: item.action,
        risk: '来自数据结论，复用前先换壳并复核口径'
      });
      toast('已转成选题 · 去选题库拍板');
      location.hash = '#/topics';
    } catch (err) { toast(err.message, 'err'); }
  }));
}
