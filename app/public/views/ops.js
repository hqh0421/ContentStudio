import { api } from '../api.js';
import { esc, fmt, pct, shortDate, statusLabel } from '../format.js';
import { card, badge, empty, toast, openModal, pager, bindPager } from '../ui.js';

const state = { tab: 'articles', q: '', sort: 'reads', page: 1, notice: '' };
const PAGE_SIZE = 15;        // 单篇表现每页行数
const PUB_PAGE_SIZE = 10;    // 发布记录每页行数

/* 低频数据操作收进「数据工具」，运营页主路径只剩一个按钮：一键更新数据。
   一键已覆盖后台取数九类 + 单篇详情 + 入库 + 文章清单，下面这些是补漏用的。 */
const TOOLS = [
  { key: 'import', label: '导入本地导出数据', desc: '运营数据目录里最新的九类后台 CSV' },
  { key: 'upload', label: '上传 CSV', desc: '手工挑后台导出文件，单个不超过 2MB' },
  { key: 'pub', label: '只刷发表记录', desc: '后台发表清单：标题、msgid、发表时间' },
  { key: 'web', label: '只刷每日数据', desc: '近 30 天趋势、阅读来源、关注来源、文章累计' },
  { key: 'missing', label: '补更早的历史缺口', desc: '后台只留 30 天，更早的要用本地 CSV 补' },
  { key: 'articles', label: '同步文章清单', desc: '新文章入库、按刊出时间校正日期' },
  { key: 'audit', label: '复核草稿箱排版', desc: '只读检查线上草稿的 Markdown 残留' }
];
let popHandler = null;       // 数据工具下拉的外部点击关闭（每次 render 前解绑旧的）

function barRows(rows, { max, tone = '', unit = '', noteKey = null } = {}) {
  const m = max || Math.max(1, ...rows.map(r => r.n));
  return rows.map(r => `<div class="source-row"><span class="name"${r.isRest ? ' style="color:#A3937F"' : ''}>${esc(r.name)}</span><div class="bar ${tone}"><i style="width:${Math.round(r.n / m * 100)}%"></i></div><span class="n">${fmt(r.n)}${unit}</span>${noteKey ? `<span class="muted" style="font-size:10.5px;min-width:118px;text-align:right">${esc(r[noteKey])}</span>` : ''}</div>`).join('');
}

/* 发布节奏辅助：周编号翻译成人话（第 N 周 + 起止日期），条长按最大周归一化 */
const mmdd = d => String(d || '').slice(5, 10);   // "09-01"
const rhythmMax = rows => Math.max(1, ...rows.map(r => r.n || 0));
const rhythmRange = w => (w.week_start && w.week_end) ? `${mmdd(w.week_start)} ~ ${mmdd(w.week_end)}` : '';
const rhythmSub = rows => {
  if (!rows.length) return '按周统计已发布篇数';
  const total = rows.reduce((s, r) => s + (r.n || 0), 0);
  const busiest = rows.reduce((a, b) => (b.n || 0) > (a.n || 0) ? b : a);
  return `按周统计已发布篇数 · 周均 ${(total / rows.length).toFixed(1)} 篇 · 最多的一周 ${busiest.n} 篇`;
};

// 来源构成色板：阅读来源走暖色，关注来源走蓝绿系，与账号视觉基线一致
const SRC_COLORS = ['#E0522D', '#F2A03D', '#E0A94B', '#D8836B', '#9FB7A8', '#8CA9C7', '#C4B8AC'];
const FOL_COLORS = ['#0A78D1', '#4A9BD8', '#7DBBE0', '#AFD2EC'];

export async function render(root, params, ctx) {
  const [m, ov, ins, pubs] = await Promise.all([
    api.get('/metrics'), api.get('/overview'), api.get('/insights'), api.get('/publications')
  ]);
  const t = ov.totals;
  ctx.setContext(`阅读 ${fmt(t.reads)} · 分享率 ${pct(t.shareRate, 2)}`);

  const rows = m.articles
    .filter(a => !state.q || a.title.includes(state.q) || (a.type || '').includes(state.q))
    .slice()
    .sort((a, b) => state.sort === 'date'
      ? String(b.published_at || '').localeCompare(String(a.published_at || ''))
      : (b.reads ?? -1) - (a.reads ?? -1));
  const maxReads = Math.max(1, ...m.articles.map(a => a.reads || 0));
  // 来源卡数据：服务端已按「最新完整 30 天窗口」过滤并算好 pct（滚动快照窗口互相重叠，不能跨窗口求和）
  const srcMax = Math.max(1, ...m.sources.map(s => s.reads || 0));
  const folMax = Math.max(1, ...m.followers.map(f => f.follows || 0));
  const srcTotal = m.sources.reduce((s, x) => s + (x.reads || 0), 0);
  const folTotal = m.followers.reduce((s, x) => s + (x.follows || 0), 0);
  const adopted = ins.items.filter(i => i.status === 'adopted').length;
  const trendRows = (m.trend || []).slice(-7);
  // 顶部只留「数据保鲜」一行：上次更新、导出就绪情况、指标覆盖，替代原来一屏按钮的说明
  const csvCount = m.csv?.files?.length ?? 0;
  const lastFull = m.lastFullSync ? `上次更新 ${esc(m.lastFullSync.slice(5, 16))}` : '还没跑过一键更新';
  const syncNote = `${lastFull} · ${csvCount ? `${csvCount} 类后台导出就绪` : '本地还没有后台导出'} · 已发 ${m.articles.length} 篇 / ${t.measured} 篇有指标`;

  /* 板块一：单篇表现（分页） */
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  state.page = Math.min(Math.max(1, state.page), totalPages);
  const pageRows = rows.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);

  /* 板块二：来源与走势（服务端已按最新完整窗口聚合，前端不再跨窗口求和） */
  const trendMax = Math.max(1, ...trendRows.map(x => x.reads_people || 0));

  /* 板块三：发布与结论（发布记录分页） */
  const pubTotal = Math.max(1, Math.ceil(pubs.items.length / PUB_PAGE_SIZE));
  state.pubPage = Math.min(Math.max(1, state.pubPage || 1), pubTotal);
  const pubRows = pubs.items.slice((state.pubPage - 1) * PUB_PAGE_SIZE, state.pubPage * PUB_PAGE_SIZE);

  const tabsHtml = `<div class="tabs section-tabs">
    ${[['articles', `单篇表现 ${m.articles.length}`], ['sources', '来源与走势'], ['records', `发布与结论 ${pubs.total}`]].map(([k, v]) =>
      `<button class="tab ${state.tab === k ? 'active' : ''}" data-tab="${k}">${v}</button>`).join('')}
  </div>`;

  let tabBody = '';
  if (state.tab === 'articles') {
    tabBody = `
    <div class="grid g21">
      <div>
        ${card('单篇表现', `${rows.length} 篇匹配 · 阅读 / 分享 / 关注`, `
        <div class="toolbar" style="margin-bottom:8px">
          <div class="toolbar-left"><input class="search" type="text" id="q" placeholder="搜标题或类型" value="${esc(state.q)}"></div>
          <div class="toolbar-right"><select id="sort" style="width:auto"><option value="reads" ${state.sort === 'reads' ? 'selected' : ''}>按阅读</option><option value="date" ${state.sort === 'date' ? 'selected' : ''}>按日期</option></select></div>
        </div>
        <div class="scroll-x"><table class="ops-table">
          <thead><tr><th>标题</th><th>日期</th><th>阅读</th><th>分享</th><th>关注</th><th>分享率</th><th>详情</th></tr></thead>
          <tbody>${pageRows.length ? pageRows.map(a => `<tr>
            <td class="title-cell"><a href="#/create?id=${a.id}" style="color:inherit"><span>${esc(a.title)}</span></a><div class="muted" style="font-size:10.5px">${esc(a.type || '未分类')}</div></td>
            <td class="mono">${esc(shortDate(a.published_at))}</td>
            <td><span class="readbar"><i style="width:${Math.round((a.reads || 0) / maxReads * 100)}%"></i></span><span class="mono">${fmt(a.reads)}</span></td>
            <td class="mono">${fmt(a.shares)}</td>
            <td class="mono">${fmt(a.follows)}</td>
            <td>${a.share_rate != null ? pct(a.share_rate, 2) : '—'}</td>
            <td><button class="btn btn-sm" data-detail="${a.id}">查看</button></td>
          </tr>`).join('') : `<tr><td colspan="7">${empty('没有匹配的篇目')}</td></tr>`}</tbody>
        </table></div>
        ${pager(state.page, totalPages, 'ops-articles')}`)}
      </div>
      <div>
        ${card('类型表现', '按篇均阅读排序', m.byType.length ? m.byType.map(x => `<div class="type-row"><span>${esc(x.type)}<span class="muted" style="font-size:10.5px"> · ${x.n} 篇</span></span><span class="mono">篇均 ${fmt(x.avg_reads)} · 最高 ${fmt(x.max_reads)}</span></div>`).join('') : empty('暂无数据'))}
        ${card('发布节奏', rhythmSub(m.byWeek), m.byWeek.length ? m.byWeek.slice(-10).map(w => `
          <div class="source-row rhythm-row">
            <span class="name">第 ${esc(String(w.week).split('-')[1])} 周<i class="rhythm-range">${esc(rhythmRange(w))}</i></span>
            <div class="bar"><i style="width:${Math.round((w.n || 0) / rhythmMax(m.byWeek) * 100)}%"></i></div>
            <span class="n">${w.n} 篇</span>
          </div>`).join('') : empty('暂无日期数据'))}
      </div>
    </div>`;
  }

  if (state.tab === 'sources') {
    tabBody = `
    <div class="grid g3">
      ${card('阅读来源', m.sources.length ? `最近完整 30 天 · ${esc(m.sources[0].period_start)} ~ ${esc(m.sources[0].period_end)} · 合计 ${fmt(srcTotal)} 次` : '', m.sources.length
        ? `<div class="stack-bar" title="各场景阅读占比">${m.sources.map((s, i) => `<i style="width:${s.pct}%;background:${SRC_COLORS[i % SRC_COLORS.length]}" title="${esc(s.scene)} ${s.pct}%"></i>`).join('')}</div>`
          + m.sources.map((s, i) => `<div class="source-row"><span class="name"><i class="dot" style="background:${SRC_COLORS[i % SRC_COLORS.length]}"></i>${esc(s.scene)}</span><div class="bar"><i style="width:${Math.round((s.reads || 0) / srcMax * 100)}%"></i></div><span class="n">${fmt(s.reads)}</span><span class="pct">${s.pct}%</span></div>`).join('')
        : empty('还没有阅读来源 CSV'))}
      ${card('关注来源', m.followers.length ? `累计新增关注 · 合计 ${fmt(folTotal)} 人` : '', m.followers.length
        ? `<div class="stack-bar" title="各渠道关注占比">${m.followers.map((f, i) => `<i style="width:${f.pct}%;background:${FOL_COLORS[i % FOL_COLORS.length]}" title="${esc(f.source)} ${f.pct}%"></i>`).join('')}</div>`
          + m.followers.map((f, i) => `<div class="source-row"><span class="name"><i class="dot" style="background:${FOL_COLORS[i % FOL_COLORS.length]}"></i>${esc(f.source)}</span><div class="bar green"><i style="width:${Math.round((f.follows || 0) / folMax * 100)}%"></i></div><span class="n">${fmt(f.follows)}</span><span class="pct">${f.pct}%</span></div>`).join('')
        : empty('还没有关注来源 CSV'))}
      ${card('近 7 天走势', trendRows.length ? `来自后台「每日总览」· 截止 ${esc(trendRows[trendRows.length - 1].date)}` : '', trendRows.length
        ? barRows(trendRows.map(x => ({ name: shortDate(x.date), n: x.reads_people || 0, note: `+${fmt(x.follows)} 关注` })), { max: trendMax, noteKey: 'note' })
        : empty('还没有每日总览导出'))}
    </div>`;
  }

  if (state.tab === 'records') {
    tabBody = `
    <div class="grid g21">
      <div>
        ${card('发布记录', `${pubs.total} 条后台发表记录 · 已匹配 ${pubs.matched} 篇 · 单篇详情 ${m.extra?.articleDetails ?? 0} 篇 · 评论 ${m.extra?.comments ?? 0} 条`, pubs.items.length
        ? `<div class="scroll-x"><table class="ops-table">
        <thead><tr><th>标题</th><th>发表日期</th><th>msgid</th><th>关联</th></tr></thead>
        <tbody>${pubRows.map(p => `<tr>
          <td class="title-cell"><span>${esc(p.title)}</span></td>
          <td class="mono">${esc(shortDate(p.published_at))}</td>
          <td class="mono">${esc(p.msgid)}</td>
          <td>${p.article_id ? `<a href="#/create?id=${p.article_id}" style="color:inherit">#${p.article_id}</a>` : badge('未匹配', 'b-amber')}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      ${pager(state.pubPage, pubTotal, 'ops-pubs')}
      <div class="muted" style="font-size:11px;margin-top:10px">口径说明：「发表日期」是后台**发表动作日**——定时发表的文章可能比实际见刊日早一天（实际见刊日以「单篇表现」的索引登记为准）；「未匹配」= 该篇还没进站内稿件库（常见于新文章：先在「已发文章索引」把待发改成已发，再按 deploy.md §5 跑导入）。点顶部「拉取发表记录」从公众号后台刷新；「单篇表现」板块每行「查看」可看该篇完读率、阅读时长、评论与每日明细。</div>`
        : empty('还没有发表记录，点「拉取发表记录」'))}
      </div>
      <div>
        ${card('数据结论 · 回流下一轮', `${ins.items.length} 条 · ${adopted} 条已采纳`, ins.items.length ? ins.items.map(i => `
    <div class="insight ${i.tone === 'amber' ? 't-amber' : i.tone === 'rose' ? 't-rose' : ''}">
      <div class="insight-f">${esc(i.finding)}</div>
      <div class="insight-b">依据：${esc(i.basis)} · 置信度 ${esc(i.confidence)}</div>
      <div class="insight-foot">
        <div class="inline-badges"><span class="pill">回流 → ${esc(i.target)}</span><span class="pill">${esc(i.action)}</span>${badge(i.status === 'adopted' ? '已采纳' : i.status === 'rejected' ? '已忽略' : '待处理', i.status === 'adopted' ? 'b-green' : i.status === 'rejected' ? 'b-rose' : 'b-amber')}</div>
        <div class="btn-row">${i.status === 'undecided' ? `<button class="btn btn-sm" data-adopt="${i.id}">采纳</button><button class="btn btn-sm" data-reject="${i.id}">忽略</button>` : `<button class="btn btn-sm" data-reset="${i.id}">撤回</button>`}${i.target === '选题' ? `<button class="btn btn-sm" data-topic="${i.id}">转成选题</button>` : ''}</div>
      </div>
    </div>`).join('') : empty('暂无结论：先补齐指标'))}
      </div>
    </div>`;
  }

  root.innerHTML = `
  <div class="toolbar sync-bar">
    <div class="toolbar-left"><b>公众号运营数据</b>
      <span class="view-note">${syncNote}</span></div>
    <div class="toolbar-right">
      <div class="tools-wrap">
        <button class="btn btn-primary btn-sm" id="full-sync">一键更新数据</button>
        <button class="btn btn-sm" id="data-tools" aria-haspopup="true">数据工具</button>
        <div class="tools-pop" id="tools-pop" hidden>
          ${TOOLS.map(x => `<button class="tools-item" data-tool="${x.key}"><b>${x.label}</b><span>${x.desc}</span></button>`).join('')}
        </div>
      </div>
      <input type="file" id="csv-files" accept=".csv" multiple hidden>
    </div>
  </div>
  <div id="sync-result">${state.notice ? `<div class="run-done" style="margin-bottom:12px">${esc(state.notice)}</div>` : ''}</div>

  <div class="stat-row">
    <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">阅读</span></div><div class="stat-num">${fmt(t.reads)}</div><div class="stat-label">累计阅读</div><div class="stat-foot">${t.measured} 篇有指标</div></div>
    <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">分享</span><span class="stat-delta">${pct(t.shareRate, 2)}</span></div><div class="stat-num">${fmt(t.shares)}</div><div class="stat-label">累计分享</div><div class="stat-foot">分享率 = 分享 / 阅读</div></div>
    <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">关注</span></div><div class="stat-num">${fmt(t.follows)}</div><div class="stat-label">累计新增关注</div><div class="stat-foot">来自 all_articles 累计值</div></div>
    <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">覆盖</span><span class="stat-delta ${m.coverage < 80 ? 'down' : ''}">${pct(m.coverage)}</span></div><div class="stat-num">${t.measured}/${t.published}</div><div class="stat-label">指标覆盖</div><div class="stat-foot">缺口会让结论失真</div></div>
  </div>

  ${tabsHtml}
  ${tabBody}`;
  bindPager(root, 'ops-articles', p => { state.page = p; render(root, params, ctx); });
  bindPager(root, 'ops-pubs', p => { state.pubPage = p; render(root, params, ctx); });

  const describeImport = r => `已导入 ${r.files?.length ?? 0} 类导出：发布记录 ${r.publishRecords?.rows ?? 0} 条 · 单篇详情 ${r.details?.rows ?? 0} 篇 · 评论 ${r.comments?.rows ?? 0} 条 · 每日明细 ${r.daily?.rows ?? 0} 行 · 总览 ${r.overview?.rows ?? 0} 天；补齐 ${(r.articles?.filled ?? 0) + (r.articles?.filledFromConversions ?? 0)} 篇指标（其中转化数据补 ${r.articles?.filledFromConversions ?? 0} 篇）、${r.articles?.msgidFilled ?? 0} 个 msgid、${r.articles?.dateFilled ?? 0} 个发表日期`;
  const refresh = async msg => { state.notice = msg; await render(root, params, ctx); };

  /* 复核线上草稿箱正文：底层 render-check 逐条查残留 Markdown，只读不改线上数据。 */
  const doAuditDrafts = async btn => {
    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '复核中…'; }
    try {
      const r = await api.post('/wechat/audit-drafts', {});
      const rows = (r.items || []).map(it => {
        const ok = it.clean;
        const tag = ok ? badge('干净', 'b-green')
          : badge(it.error ? '读取失败' : `${it.count} 处残留`, 'b-rose');
        const detail = ok
          ? '<span class="muted">排版无残留 Markdown</span>'
          : (it.error ? `<span class="muted">${esc(it.error)}</span>`
            : it.issues.slice(0, 4).map(x => `<div class="muted" style="font-size:11px">· ${esc(x.label)}：…${esc(x.excerpt)}…</div>`).join(''));
        return `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;gap:12px;align-items:center">
            <b style="font-size:13px">${esc(it.title || '无标题')}</b>${tag}</div>
          <div style="margin-top:5px">${detail}</div></div>`;
      }).join('');
      const head = `<div style="font-size:13px;margin-bottom:8px">共复核 <b>${r.checked ?? 0}</b> 条草稿，
        <b style="color:${r.dirty ? 'var(--rose)' : 'var(--green)'}">${r.dirty || 0} 条</b>有问题</div>`;
      const auditModal = openModal({
        title: '草稿箱排版复核',
        sub: '检查线上草稿正文是否残留 ## / ### / ** 等 Markdown 标记 · 只读',
        body: head + (rows || '<div class="muted">草稿箱为空</div>'),
        okText: '重新复核', cancelText: '关闭', width: 620,
        onOk: async () => { auditModal.close(); await doAuditDrafts(btn); return false; }
      });
      toast(r.dirty ? `发现 ${r.dirty} 条草稿排版有问题` : '草稿箱排版全部干净');
    } catch (err) {
      toast('复核失败：' + (err.message || '未知错误'), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = original; }
    }
  };

  const doImport = async btn => {
    const box = root.querySelector('#sync-result');
    if (btn) btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在导入后台导出数据…</div>';
    try {
      const r = await api.post('/metrics/import', {});
      await refresh(describeImport(r));
      toast('运营数据已导入');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('导入失败，请看页面上的说明', 'err');
    } finally { if (btn) btn.disabled = false; }
  };

  /* 从微信同步文章清单（0.4.6 / 0.4.8 改异步任务 / 0.4.13 补扫码引导）：数据权威级第一来源。
     POST 立即拿 jobId，轮询进度——长挂同步请求经 Docker 代理易被掐断（0.4.6 线上实测）。
     未登录时与取数按钮共用同一条扫码链路。 */
  const runSyncArticles = async (btn, nickname) => {
    const box = root.querySelector('#sync-result');
    if (btn) btn.disabled = true;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    let summary = null;
    try {
      let st = await api.get('/metrics/mp-status');
      if (!st.available) throw new Error(st.error || '宿主机桥接不可用');
      if (!st.loggedIn) {
        const qr = await api.post('/metrics/mp-login', {});
        // 桥判定登录态其实有效（首次探测可能瞬时失败）——不阻断，直接继续
        if (!qr.qr && !/仍有效|已直接进入/.test(qr.message || '')) throw new Error(qr.message || '未能取得登录二维码');
        if (qr.qr) {
          box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">等待扫码登录公众号后台…</div>';
          await waitForQrLogin(qr);
          st = await api.get('/metrics/mp-status');
          if (!st.loggedIn) throw new Error('扫码后仍未检测到登录态，请稍等片刻重试');
        }
      }
      const start = await api.post('/articles/sync-from-wechat', { nickname, count: 100 });
      const jobId = start.jobId;
      let elapsed = 0;
      let job = null;
      while (elapsed < 480000) {
        await wait(2500); elapsed += 2500;
        box.innerHTML = `<div class="run-pending" style="margin-bottom:12px">正在从微信后台拉取本账号全量文章清单…（已等待 ${Math.round(elapsed / 1000)} 秒）</div>`;
        job = await api.get('/articles/sync-from-wechat/' + jobId);
        if (job.status !== 'running') break;
      }
      if (!job || job.status === 'running') throw new Error('同步超时（8 分钟），请稍后重试');
      if (job.status === 'error') throw new Error(job.error || '同步失败');
      const r = job.result;
      const lines = [`拉到 ${r.fetched} 篇（后台总量 ${r.accountTotal ?? '—'}）· 匹配站内 ${r.matched} 篇 · 新入库 ${r.created.length} 篇`];
      if (r.dateChanges.length) {
        lines.push(`按微信刊出时间校正日期 ${r.dateChanges.length} 篇：`
          + r.dateChanges.slice(0, 5).map(d => `#${d.id} ${d.before || '未登记'} → ${d.after}`).join('；')
          + (r.dateChanges.length > 5 ? '…' : ''));
      }
      if (r.created.length) {
        lines.push('新入库：' + r.created.map(c => `#${c.id}《${c.title}》${c.published_at ? `（${c.published_at.slice(0, 10)}）` : ''}`).join('、'));
      }
      summary = lines.join(' · ');
      await refresh(summary);
      toast('微信文章清单已同步，日期以微信为准');
      return summary;
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('微信同步未完成，请看页面说明', 'err');
      return null;
    } finally { if (btn) btn.disabled = false; }
  };
  /* 账号昵称只问一次：一键更新、文章清单同步都靠它认账号（设置面板里改了以设置为准）。 */
  const askNickname = () => new Promise((resolve, reject) => {
    let settled = false;
    const modal = openModal({
      title: '填一次账号昵称',
      sub: '拉本账号已发清单、按微信实际刊出时间校正日期都要靠它识别账号。存一次即可，之后不再问。',
      okText: '开始',
      body: '<div class="field"><label>本账号昵称（公众号后台右上角显示的账号名）</label><input type="text" id="fs-nick" placeholder="如：做AI落地的Hassan"></div>',
      onOk: wrap => {
        const v = wrap.querySelector('#fs-nick').value.trim();
        if (!v) { toast('昵称不能为空', 'err'); return false; }
        try { localStorage.setItem('cs.wechat.nickname', v); } catch { /* 忽略 */ }
        settled = true;
        resolve(v);
      }
    });
    // openModal 没有取消回调：靠弹层从 body 移除判断「取消」
    const observer = new MutationObserver(() => {
      if (!document.body.contains(modal.wrap)) {
        observer.disconnect();
        if (!settled) reject(new Error('已取消'));
      }
    });
    observer.observe(document.body, { childList: true });
    setTimeout(() => modal.wrap.querySelector('#fs-nick')?.focus(), 50);
  });

  const doSyncArticles = async btn => {
    // 昵称以服务端设置优先（设置面板④公众号里可改），浏览器缓存只是兜底
    let saved = '';
    try { saved = (await api.get('/connections')).wechat?.nickname || ''; } catch { /* 忽略 */ }
    if (!saved) saved = localStorage.getItem('cs.wechat.nickname') || '';
    if (!saved) {
      try { saved = await askNickname(); } catch { return; }
    }
    return runSyncArticles(btn, saved);
  };

  /* 平台点拉取 → 未登录弹二维码 → 扫码后自动继续取数。
     登录态始终留在用户的 Chrome 会话里，平台不导出也不保存 cookie。 */
  const waitForQrLogin = qr => new Promise((resolve, reject) => {
    let done = false, ticks = 0, timer = null;
    const modal = openModal({
      title: '扫码登录公众号后台',
      sub: '登录态由你的 Chrome 保管，平台只借用会话，不保存 cookie',
      body: `<div style="text-align:center">
        <img id="mp-qr-img" src="${qr.qr}" alt="公众号后台登录二维码" style="width:100%;max-width:340px;border:1px solid var(--border-strong);border-radius:10px">
        <div class="muted" style="font-size:12px;margin-top:12px;line-height:1.7">用微信扫码并在手机上确认登录。<br>扫码后会自动继续取数，请勿关闭 Chrome 里打开的公众号标签页。</div>
      </div>`,
      okText: '我已扫码，继续', cancelText: '取消', width: 480,
      onOk: async () => { finish('manual'); return true; }
    });
    const observer = new MutationObserver(() => {
      if (!document.body.contains(modal.wrap)) {
        observer.disconnect();
        if (!done) { done = true; clearInterval(timer); reject(new Error('已取消扫码')); }
      }
    });
    observer.observe(document.body, { childList: true });
    const finish = how => {
      if (done) return;
      done = true; clearInterval(timer); observer.disconnect(); modal.close(); resolve(how);
    };
    timer = setInterval(async () => {
      ticks++;
      try {
        const st = await api.get('/metrics/mp-status');
        if (st.loggedIn) return finish('auto');
      } catch { /* 桥短暂不可用，继续等 */ }
      if (ticks % 20 === 0) {
        try {
          const again = await api.post('/metrics/mp-login', {});
          const img = modal.wrap.querySelector('#mp-qr-img');
          if (img && again.qr) img.src = again.qr;
        } catch { /* 二维码仍可继续用 */ }
      }
      if (ticks >= 100) {
        clearInterval(timer);
        if (!done) {
          done = true; observer.disconnect(); modal.close();
          reject(new Error('等待扫码超时，请重新点取数按钮'));
        }
      }
    }, 3000);
  });

  /* 单项补拉（数据工具里的低频项）共用这一条 opencli 链路：查登录态 → 必要时扫码 →
     桥按 scope 选 skill 脚本取数 → 网盘/平台双写 → 入库。一键更新走下面的 runFullSync。 */
  const SCOPE_TEXT = {
    pub: { check: '正在检查后台登录态，准备刷新发表记录…', run: '正在从公众号后台读取发表记录…', done: '已从公众号后台刷新发表记录' },
    web: { check: '正在检查后台登录态，准备刷新每日数据…', run: '正在从公众号后台读取每日数据、来源与文章累计（约 1 分钟）…', done: '已从公众号后台刷新每日数据 / 阅读来源 / 关注来源 / 文章累计' }
  };
  const doBackendRefresh = async (btn, scope = 'web', hint = '') => {
    const text = SCOPE_TEXT[scope] || SCOPE_TEXT.web;
    const box = root.querySelector('#sync-result');
    if (btn) btn.disabled = true;
    box.innerHTML = `<div class="run-pending" style="margin-bottom:12px">${text.check}</div>`;
    try {
      let st = await api.get('/metrics/mp-status');
      if (!st.available) throw new Error(st.error || '宿主机桥接不可用');
      if (!st.loggedIn) {
        const qr = await api.post('/metrics/mp-login', {});
        // 桥判定登录态其实有效（首次探测可能瞬时失败）——不阻断，直接继续
        if (!qr.qr && !/仍有效|已直接进入/.test(qr.message || '')) throw new Error(qr.message || '未能取得登录二维码');
        if (qr.qr) {
          box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">等待扫码登录公众号后台…</div>';
          await waitForQrLogin(qr);
          st = await api.get('/metrics/mp-status');
          if (!st.loggedIn) throw new Error('扫码后仍未检测到登录态，请稍等片刻重试');
        }
      }
      box.innerHTML = `<div class="run-pending" style="margin-bottom:12px">${text.run}</div>`;
      const r = await api.post('/metrics/mp-refresh', { scope });
      if (!r.ok) throw new Error(r.message || '后台取数未成功');
      if (r.importError) throw new Error(`CSV 已同步，但导入数据库失败：${r.importError}`);
      const failed = (r.steps || []).filter(s => !s.ok).map(s => s.label);
      const windowNote = scope === 'web'
        ? (hint === 'missing'
          ? ' · 后台取数窗口约 30 天，窗口内按增量补齐；更早的历史缺口用「数据工具 › 导入本地导出数据」补'
          : ' · 后台取数窗口约 30 天，按增量写库')
        : '';
      await refresh(`${text.done}并双写同步（网盘 + 平台各一份）· ${describeImport(r.imported)}${windowNote}`
        + (failed.length ? ` · 未取到：${failed.join('、')}（保留原数据）` : ''));
      toast('后台数据已刷新并入库');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('后台刷新未完成，请看页面说明', 'err');
    } finally { if (btn) btn.disabled = false; }
  };

  /* 刷新进度的实时渲染：7 步固定清单（排队 / 进行中 / 完成 / 未取到），
     桥侧步骤由桥的 /progress 实时推进，平台侧步骤跑完即补。
     失败项标红并保留 detail——「未取到」必须如实显示，不能静默当成功。 */
  const renderProgress = (box, job = {}) => {
    const steps = job.steps || [];
    const done = steps.filter(s => s.ok === true).length;
    const failed = steps.filter(s => s.ok === false).length;
    const head = [job.phase || '正在更新', job.current ? `正在跑「${job.current}」` : '',
      steps.length ? `已完成 ${done}/${steps.length} 步` : '',
      failed ? `${failed} 项未取到` : ''].filter(Boolean).join(' · ');
    const rows = steps.map(s => {
      const cls = s.ok === true ? 'ok' : s.ok === false ? 'err' : (job.current && s.label === job.current ? 'run' : '');
      const detail = s.detail || (s.ok === null ? '排队中' : '');
      return `<div class="run-step ${cls}"><i class="run-dot"></i><b>${esc(s.label)}</b><span class="run-args" title="${esc(detail)}">${esc(detail)}</span></div>`;
    }).join('');
    box.innerHTML = `<div class="run-say" style="margin-bottom:8px">${esc(head)}</div>
      <div class="run-steps" style="max-height:none">${rows}</div>`;
  };

  /* 一键更新（0.4.22）：一个是按钮跑完整条链——扫码 → 后台取数（九类 + 单篇详情 + 评论）
     → 双写 → 入库 → 文章清单与日期校正。长任务走 jobId 轮询，逐步骤显示进度。 */
  const runFullSync = async btn => {
    const box = root.querySelector('#sync-result');
    if (btn) { btn.disabled = true; btn.textContent = '更新中…'; }
    const wait = ms => new Promise(r => setTimeout(r, ms));
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在检查公众号后台登录态…</div>';
    try {
      let st = await api.get('/metrics/mp-status');
      if (!st.available) throw new Error(st.error || '宿主机桥接不可用');
      if (!st.loggedIn) {
        const qr = await api.post('/metrics/mp-login', {});
        // 桥判定登录态其实有效（首次探测可能瞬时失败）——不阻断，直接继续
        if (!qr.qr && !/仍有效|已直接进入/.test(qr.message || '')) throw new Error(qr.message || '未能取得登录二维码');
        if (qr.qr) {
          box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">等待扫码登录公众号后台…</div>';
          await waitForQrLogin(qr);
          st = await api.get('/metrics/mp-status');
          if (!st.loggedIn) throw new Error('扫码后仍未检测到登录态，请稍等片刻重试');
        }
      }
      let nickname = '';
      try { nickname = (await api.get('/connections')).wechat?.nickname || ''; } catch { /* 忽略 */ }
      if (!nickname) nickname = localStorage.getItem('cs.wechat.nickname') || '';
      if (!nickname) nickname = await askNickname();

      renderProgress(box, { phase: '正在启动更新' });
      const start = await api.post('/metrics/full-sync', { nickname });
      let job = null;
      for (let elapsed = 0; elapsed < 900000; elapsed += 2000) {
        await wait(2000);
        job = await api.get('/metrics/full-sync/' + start.jobId);
        renderProgress(box, job);
        if (job.status !== 'running') break;
      }
      if (!job || job.status === 'running') throw new Error('更新超时（15 分钟），请稍后重试');
      if (job.status === 'error') {
        renderProgress(box, job);
        box.insertAdjacentHTML('afterbegin', `<div class="run-fail" style="margin-bottom:10px">${esc(job.error || '更新未完成')}</div>`);
        toast('更新未完成，请看页面说明', 'err');
        return;
      }
      const failedSteps = (job.steps || []).filter(s => s.ok === false);
      const okCount = (job.steps || []).filter(s => s.ok === true).length;
      const total = (job.steps || []).length;
      const articleStep = (job.steps || []).find(s => s.label.startsWith('文章清单'));
      await refresh(`一键更新完成：${okCount}/${total} 步成功`
        + ` · ${describeImport(job.imported || {})}`
        + (articleStep ? ` · ${articleStep.detail}` : '')
        + (failedSteps.length ? ` · 未取到：${failedSteps.map(s => s.label).join('、')}（保留原数据）` : ''));
      toast(failedSteps.length ? `更新完成，${failedSteps.length} 项未取到` : '运营数据已全部更新');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('更新未完成，请看页面说明', 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '一键更新数据'; }
    }
  };

  const doUpload = async (input, btn) => {
    const picked = [...input.files];
    if (!picked.length) return;
    const box = root.querySelector('#sync-result');
    if (btn) btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在读取并导入 CSV…</div>';
    try {
      const files = await Promise.all(picked.map(async f => ({ name: f.name, text: await f.text() })));
      const r = await api.post('/metrics/import/upload', { files });
      await refresh(`上传 ${picked.length} 个文件 · ${describeImport(r)}`);
      toast('运营数据已导入');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('导入失败', 'err');
    } finally { if (btn) btn.disabled = false; input.value = ''; }
  };

  const openDetail = async id => {
    let b;
    try { b = await api.get(`/articles/${id}/detail`); }
    catch (err) { return toast(err.message, 'err'); }
    const a = b.article, d = b.detail || {};
    const val = (v, suffix = '') => v == null ? '—' : `${fmt(v)}${suffix}`;
    const cells = [
      ['累计阅读', fmt(a.reads)], ['累计分享', fmt(a.shares)],
      ['新增关注', fmt(a.follows)], ['收藏', fmt(a.favorites)],
      ['单篇阅读人数', val(d.read_uv)], ['读后关注', val(d.follow_after_read_uv)],
      ['完读率', d.finished_read_ratio != null ? pct(d.finished_read_ratio * 100, 1) : '—'],
      ['平均阅读时长', val(d.avg_read_time, ' 秒')],
      ['点赞', val(d.like_cnt)], ['在看', val(d.zaikan_cnt)],
      ['评论数', val(d.comment_cnt)], ['听全文', val(d.listen_uv)],
      ['分享回流阅读', val(d.st_read_in_share_scene_pv)],
      ['后台评论条数', b.comments.length ? String(b.comments.length) : '—']
    ];
    const body = `
      <div class="detail-wrap">
      <div class="detail-meta">msgid ${esc(a.msgid || b.record?.msgid || '未登记')} · 发表 ${esc(a.published_at || b.record?.published_at || '未登记')} · ${esc(statusLabel(a.status))}${d.source ? ` · 详情来源 ${esc(d.source)}` : ' · 暂无单篇转化导出'}${b.record?.url ? ` · <a href="${esc(b.record.url)}" target="_blank" rel="noopener">原文链接</a>` : ''}</div>
      <div class="detail-grid">${cells.map(([k, v]) => `<div class="detail-cell"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>
      <h4 class="detail-h">每日明细 · 最近 ${b.daily.length} 天</h4>
      ${b.daily.length ? `<div class="scroll-x"><table class="ops-table"><thead><tr><th>日期</th><th>阅读人数</th><th>阅读次数</th><th>分享</th><th>收藏</th></tr></thead>
        <tbody>${b.daily.map(x => `<tr><td class="mono">${esc(x.date)}</td><td class="mono">${fmt(x.reads_people)}</td><td class="mono">${fmt(x.reads)}</td><td class="mono">${fmt(x.shares)}</td><td class="mono">${fmt(x.favorites)}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="muted" style="font-size:11.5px">这篇没有每日明细导出</div>'}
      <h4 class="detail-h">读者评论 · ${b.comments.length} 条</h4>
      ${b.comments.length ? b.comments.slice(0, 6).map(c => `<div class="detail-comment"><div class="who">${esc(c.nickname || '匿名')} <span class="muted">${esc(c.commented_at || '')}${c.likes ? ` · ${fmt(c.likes)} 赞` : ''}${c.pinned === '是' ? ' · 置顶' : ''}</span></div><div class="txt">${esc(c.content)}</div>${c.reply ? `<div class="reply">作者回复：${esc(c.reply)}</div>` : ''}</div>`).join('')
        : '<div class="muted" style="font-size:11.5px">后台评论导出里没有这篇</div>'}
      ${b.registered ? `<div class="detail-meta" style="margin-top:12px">站内发布登记：${esc(b.registered.published_at || '')} · 闸门 ${esc(b.registered.gate_verdict || '')} · ${esc(b.registered.manual_publish || '')}</div>` : ''}
      </div>
    `;
    const modal = openModal({
      title: esc(String(a.title).slice(0, 42)),
      sub: '单篇详情 · 累计指标 + 后台转化 + 每日明细 + 评论',
      body, okText: '重新拉取这一篇', cancelText: '关闭', width: 760,
      onOk: async () => {
        const r = await api.post(`/articles/${id}/detail/pull`, {});
        toast(r.source === 'csv' ? '在线单篇接口未授权，已用后台导出刷新' : '已刷新单篇详情');
        modal.close();
        openDetail(id);
        return false;
      }
    });
  };

  /* 主路径：一个按钮。低频补漏操作收进「数据工具」下拉，点完自动收起。 */
  root.querySelector('#full-sync')?.addEventListener('click', e => runFullSync(e.currentTarget));
  const toolsPop = root.querySelector('#tools-pop');
  const csvInput = root.querySelector('#csv-files');
  root.querySelector('#data-tools')?.addEventListener('click', e => {
    e.stopPropagation();
    if (toolsPop) toolsPop.hidden = !toolsPop.hidden;
  });
  if (popHandler) document.removeEventListener('click', popHandler);
  popHandler = () => { const p = root.querySelector('#tools-pop'); if (p) p.hidden = true; };
  document.addEventListener('click', popHandler);
  toolsPop?.querySelectorAll('[data-tool]').forEach(el => el.addEventListener('click', () => {
    const key = el.dataset.tool;
    toolsPop.hidden = true;
    // 菜单项不参与按钮态：进度与结果统一显示在下方的 #sync-result
    if (key === 'import') return doImport(null);
    if (key === 'upload') { csvInput.value = ''; return csvInput.click(); }
    if (key === 'articles') return doSyncArticles(null);
    if (key === 'audit') return doAuditDrafts(null);
    return doBackendRefresh(null, key === 'missing' ? 'web' : key, key === 'missing' ? 'missing' : '');
  }));
  csvInput?.addEventListener('change', () => doUpload(csvInput, null));

  root.querySelectorAll('[data-detail]').forEach(el => el.addEventListener('click', () => openDetail(Number(el.dataset.detail))));

  root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => { state.tab = el.dataset.tab; render(root, params, ctx); }));

  const q = root.querySelector('#q');
  if (q) {
    let timer = null;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = q.value.trim(); state.page = 1; render(root, params, ctx); }, 260);
    });
  }
  root.querySelector('#sort')?.addEventListener('change', e => { state.sort = e.target.value; state.page = 1; render(root, params, ctx); });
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
