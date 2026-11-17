import { api } from '../api.js';
import { esc, fmt, pct, shortDate, statusLabel } from '../format.js';
import { card, badge, empty, toast, openModal, pager, bindPager } from '../ui.js';

const state = { tab: 'articles', q: '', sort: 'reads', page: 1, notice: '' };
const PAGE_SIZE = 15;        // 单篇表现每页行数
const PUB_PAGE_SIZE = 10;    // 发布记录每页行数
const SOURCE_TOP = 8;        // 阅读来源聚合后最多露出的场景数

/* 阅读来源 CSV 是「每天 × 每场景」的明细（可达数百行），必须按场景聚合后再展示 */
function aggregateSources(rows, key, valKey) {
  const byKey = {};
  rows.forEach(r => { byKey[r[key]] = (byKey[r[key]] || 0) + (r[valKey] || 0); });
  return Object.entries(byKey)
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n);
}

function topWithRest(rows, topN) {
  if (rows.length <= topN) return rows;
  const rest = rows.slice(topN).reduce((s, r) => s + r.n, 0);
  return [...rows.slice(0, topN), { name: `其余 ${rows.length - topN} 类`, n: rest, isRest: true }];
}

function barRows(rows, { max, tone = '', unit = '', noteKey = null } = {}) {
  const m = max || Math.max(1, ...rows.map(r => r.n));
  return rows.map(r => `<div class="source-row"><span class="name"${r.isRest ? ' style="color:#A3937F"' : ''}>${esc(r.name)}</span><div class="bar ${tone}"><i style="width:${Math.round(r.n / m * 100)}%"></i></div><span class="n">${fmt(r.n)}${unit}</span>${noteKey ? `<span class="muted" style="font-size:10.5px;min-width:118px;text-align:right">${esc(r[noteKey])}</span>` : ''}</div>`).join('');
}

export async function render(root, params, ctx) {
  const [m, ov, ins, hist, pubs] = await Promise.all([
    api.get('/metrics'), api.get('/overview'), api.get('/insights'),
    api.get('/wechat/sync/history'), api.get('/publications')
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
  const adopted = ins.items.filter(i => i.status === 'adopted').length;
  const trendRows = (m.trend || []).slice(-7);
  const csvNote = m.csv?.files?.length
    ? `已发现 ${m.csv.files.length} 类后台导出${m.csv.lastImport ? ` · 上次导入 ${esc(m.csv.lastImport.slice(0, 16).replace('T', ' '))}` : ''}`
    : '把后台导出的 CSV 放进运营数据目录，或点「上传 CSV」';

  /* 板块一：单篇表现（分页） */
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  state.page = Math.min(Math.max(1, state.page), totalPages);
  const pageRows = rows.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);

  /* 板块二：来源与走势（聚合后展示） */
  const sceneRows = topWithRest(aggregateSources(m.sources, 'scene', 'reads'), SOURCE_TOP);
  const folRows = topWithRest(aggregateSources(m.followers, 'source', 'follows'), SOURCE_TOP);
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
        ${card('发布节奏', '按周汇总，阅读为累计值相加', m.byWeek.length ? m.byWeek.slice(-10).map(w => `<div class="source-row"><span class="name">${esc(w.week)}</span><div class="bar"><i style="width:${Math.min(100, Math.round((w.n || 0) / 6 * 100))}%"></i></div><span class="n">${w.n} 篇</span></div>`).join('') : empty('暂无日期数据'))}
      </div>
    </div>`;
  }

  if (state.tab === 'sources') {
    tabBody = `
    <div class="grid g3">
      ${card('阅读来源', m.sources.length ? `按场景聚合 · ${esc(m.sources[0].period_start)} ~ ${esc(m.sources[0].period_end)}` : '', m.sources.length
        ? barRows(sceneRows)
        : empty('还没有阅读来源 CSV'))}
      ${card('关注来源', m.followers.length ? '按来源聚合 · 累计新增关注' : '', m.followers.length
        ? barRows(folRows, { tone: 'green' })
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
      <div class="muted" style="font-size:11px;margin-top:10px">点顶部「拉取发布记录」刷新；「单篇表现」板块每行「查看」可看该篇完读率、阅读时长、评论与每日明细。</div>`
        : empty('还没有发布记录，点「拉取发布记录」'))}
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
      <span class="view-note">${csvNote}${lastSync ? ` · 上次同步 ${esc(lastSync.created_at)}` : ''}</span></div>
    <div class="toolbar-right">
      <button class="btn btn-primary btn-sm" id="mp-refresh">从后台刷新数据</button>
      <button class="btn btn-sm" id="import-csv">导入最新导出数据</button>
      <button class="btn btn-sm" id="upload-csv">上传 CSV</button>
      <input type="file" id="csv-files" accept=".csv" multiple hidden>
      <button class="btn btn-sm" id="pull-pubs">拉取发布记录</button>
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

  ${tabsHtml}
  ${tabBody}`;
  bindPager(root, 'ops-articles', p => { state.page = p; render(root, params, ctx); });
  bindPager(root, 'ops-pubs', p => { state.pubPage = p; render(root, params, ctx); });

  const describeImport = r => `已导入 ${r.files?.length ?? 0} 类导出：发布记录 ${r.publishRecords?.rows ?? 0} 条 · 单篇详情 ${r.details?.rows ?? 0} 篇 · 评论 ${r.comments?.rows ?? 0} 条 · 每日明细 ${r.daily?.rows ?? 0} 行 · 总览 ${r.overview?.rows ?? 0} 天；补齐 ${(r.articles?.filled ?? 0) + (r.articles?.filledFromConversions ?? 0)} 篇指标（其中转化数据补 ${r.articles?.filledFromConversions ?? 0} 篇）、${r.articles?.msgidFilled ?? 0} 个 msgid、${r.articles?.dateFilled ?? 0} 个发表日期`;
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
          reject(new Error('等待扫码超时，请重新点「从后台刷新数据」'));
        }
      }
    }, 3000);
  });

  const doBackendRefresh = async btn => {
    const box = root.querySelector('#sync-result');
    btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在检查公众号后台登录态…</div>';
    try {
      let st = await api.get('/metrics/mp-status');
      if (!st.available) throw new Error(st.error || '宿主机桥接不可用');
      if (!st.loggedIn) {
        const qr = await api.post('/metrics/mp-login', {});
        if (!qr.qr) throw new Error(qr.message || '未能取得登录二维码');
        box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">等待扫码登录公众号后台…</div>';
        await waitForQrLogin(qr);
        st = await api.get('/metrics/mp-status');
        if (!st.loggedIn) throw new Error('扫码后仍未检测到登录态，请稍等片刻重试');
      }
      box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">登录态已确认，正在从后台取数（约 1~3 分钟）…</div>';
      const r = await api.post('/metrics/mp-refresh', {});
      if (!r.ok) throw new Error(r.message || '后台取数未成功');
      if (r.importError) throw new Error(`CSV 已同步，但导入数据库失败：${r.importError}`);
      const failed = (r.steps || []).filter(s => !s.ok).map(s => s.label);
      await refresh(`已从公众号后台取数并双写同步（网盘 + 平台各一份）· ${describeImport(r.imported)}`
        + (failed.length ? ` · 未取到：${failed.join('、')}（保留原数据）` : ''));
      toast('后台数据已刷新并入库');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('后台刷新未完成，请看页面说明', 'err');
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
        box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">该公众号没有数据统计接口权限，正在自动改用后台导出 CSV…</div>';
        try {
          const r = await api.post('/metrics/import', {});
          await refresh(`数据接口未开放（48001，个人主体订阅号无此权限），已自动改用后台导出 CSV：${describeImport(r)}`);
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
  const doPullPubs = async btn => {
    const box = root.querySelector('#sync-result');
    btn.disabled = true;
    box.innerHTML = '<div class="run-pending" style="margin-bottom:12px">正在拉取公众号发布记录…</div>';
    try {
      const r = await api.post('/publications/pull', {});
      const via = r.source === 'csv'
        ? '在线发布接口未开放（48001，个人主体订阅号无此权限），已自动改用后台导出 CSV'
        : '来自公众号在线发布接口';
      await refresh(`${via} · 共 ${r.total} 条，已匹配 ${r.matched} 篇本地文章${r.unmatched ? ` · ${r.unmatched} 条待匹配` : ''}`);
      toast('发布记录已更新');
    } catch (err) {
      box.innerHTML = `<div class="run-fail" style="margin-bottom:12px">${esc(err.message)}</div>`;
      toast('拉取失败，请看页面上的说明', 'err');
    } finally { btn.disabled = false; }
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

  root.querySelector('#mp-refresh')?.addEventListener('click', e => doBackendRefresh(e.currentTarget));
  root.querySelector('#pull-pubs')?.addEventListener('click', e => doPullPubs(e.currentTarget));
  root.querySelectorAll('[data-detail]').forEach(el => el.addEventListener('click', () => openDetail(Number(el.dataset.detail))));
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
