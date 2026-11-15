import { api } from '../api.js';
import { esc, fmt, pct, shortDate } from '../format.js';
import { card, badge, empty, toast } from '../ui.js';

const state = { q: '', sort: 'reads', notice: '' };

export async function render(root, params, ctx) {
  const [m, ov, ins, hist] = await Promise.all([
    api.get('/metrics'), api.get('/overview'), api.get('/insights'), api.get('/wechat/sync/history')
  ]);
  const lastSync = hist.items?.[0];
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
  const trendRows = (m.trend || []).slice(-7);
  const trendMax = Math.max(1, ...trendRows.map(x => x.reads_people || 0));
  const csvNote = m.csv?.files?.length
    ? `已发现 ${m.csv.files.length} 类后台导出${m.csv.lastImport ? ` · 上次导入 ${esc(m.csv.lastImport.slice(0, 16).replace('T', ' '))}` : ''}`
    : '把后台导出的 CSV 放进运营数据目录，或点「上传 CSV」';

  root.innerHTML = `
  <div class="toolbar sync-bar">
    <div class="toolbar-left"><b>公众号运营数据</b>
      <span class="view-note">${csvNote}${lastSync ? ` · 上次同步 ${esc(lastSync.created_at)}` : ''}</span></div>
    <div class="toolbar-right">
      <button class="btn btn-primary btn-sm" id="import-csv">导入最新导出数据</button>
      <button class="btn btn-sm" id="upload-csv">上传 CSV</button>
      <input type="file" id="csv-files" accept=".csv" multiple hidden>
      <button class="btn btn-sm" id="sync-recent">拉取最近 7 天</button>
      <button class="btn btn-sm" id="sync-missing">补历史缺口</button>
    </div>
  </div>
  <div id="sync-result">${state.notice ? `<div class="run-done" style="margin-bottom:12px">${esc(state.notice)}</div>` : ''}</div>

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

  ${trendRows.length ? card('近 7 天运营走势', `来自后台「每日总览」导出 · 截止 ${esc(trendRows[trendRows.length - 1].date)}`, `
    ${trendRows.map(x => `<div class="source-row"><span class="name mono">${esc(shortDate(x.date))}</span><div class="bar"><i style="width:${Math.round((x.reads_people || 0) / trendMax * 100)}%"></i></div><span class="n">${fmt(x.reads_people)} 阅读</span><span class="muted" style="font-size:10.5px;min-width:118px;text-align:right">+${fmt(x.follows)} 关注 · 累计 ${fmt(x.cumulative_follows)}</span></div>`).join('')}
  `) : ''}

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

  const describeImport = r => `已导入 ${r.files.length} 类导出：每日明细 ${r.daily.rows} 行 · 总览 ${r.overview.rows} 天 · 阅读来源 ${r.readSources.rows} 行 · 关注来源 ${r.followSources.rows} 行；补齐 ${r.articles.filled} 篇指标、${r.articles.msgidFilled} 个 msgid、${r.articles.dateFilled} 个发表日期`;
  const refresh = async msg => { state.notice = msg; await render(root, params, ctx); };

  const doImport = async btn => {
    const box = root.querySelector('#sync-result');
    btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在导入后台导出数据…</div>';
    try {
      const r = await api.post('/metrics/import', {});
      await refresh(describeImport(r));
      toast('运营数据已导入');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('导入失败，请看页面上的说明', 'err');
    } finally { btn.disabled = false; }
  };

  const doUpload = async (input, btn) => {
    const picked = [...input.files];
    if (!picked.length) return;
    const box = root.querySelector('#sync-result');
    btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在读取并导入 CSV…</div>';
    try {
      const files = await Promise.all(picked.map(async f => ({ name: f.name, text: await f.text() })));
      const r = await api.post('/metrics/import/upload', { files });
      await refresh(`上传 ${picked.length} 个文件 · ${describeImport(r)}`);
      toast('运营数据已导入');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('导入失败', 'err');
    } finally { btn.disabled = false; input.value = ''; }
  };

  const doSync = async (mode, btn) => {
    const box = root.querySelector('#sync-result');
    btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在从公众号后台取数…</div>';
    try {
      const r = await api.post('/wechat/sync', { mode, days: 7 });
      const a = r.articles || {};
      const u = r.users || {};
      const failed = (a.failed || []).length;
      box.innerHTML = `<div class="run-done" style="margin-bottom:12px">取回 ${a.okDays || 0}/${a.dates || 0} 天 · 匹配 ${a.matched || 0} 篇 · 写回 ${a.updated || 0} 篇`
        + `${u.follows != null ? ` · 新增关注 ${u.follows} / 取关 ${u.unfollows}` : ''}`
        + `${failed ? ` · ${failed} 天取数失败` : ''}</div>`;
      toast('数据已同步');
    } catch (err) {
      if (/48001|未授权/.test(err.message)) {
        box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">该公众号未开放数据接口，正在自动改用后台导出 CSV…</div>';
        try {
          const r = await api.post('/metrics/import', {});
          await refresh(`公众号数据接口未授权（48001），已自动改用后台导出 CSV：${describeImport(r)}`);
          toast('已改用 CSV 导入');
        } catch (e2) {
          box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}；CSV 导入也失败：${esc(e2.message)}</div>`;
          toast('两条数据通道都不可用', 'err');
        }
      } else {
        box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
        toast('同步失败，请看页面上的说明', 'err');
      }
    } finally { btn.disabled = false; }
  };
  root.querySelector('#import-csv')?.addEventListener('click', e => doImport(e.currentTarget));
  const uploadBtn = root.querySelector('#upload-csv');
  const csvInput = root.querySelector('#csv-files');
  if (uploadBtn && csvInput) {
    uploadBtn.addEventListener('click', () => csvInput.click());
    csvInput.addEventListener('change', () => doUpload(csvInput, uploadBtn));
  }
  const syncRecent = root.querySelector('#sync-recent');
  if (syncRecent) syncRecent.addEventListener('click', e => doSync('recent', e.currentTarget));
  const syncMissing = root.querySelector('#sync-missing');
  if (syncMissing) syncMissing.addEventListener('click', e => doSync('missing', e.currentTarget));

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
