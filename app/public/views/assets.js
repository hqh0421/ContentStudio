import { api } from '../api.js';
import { esc, fmt, shortDate } from '../format.js';
import { card, badge, srcTile, empty, openModal, toast } from '../ui.js';

const state = { tab: 'assets', limit: 24, bm: { accountId: 0 } };
const COVER_BATCH = 24;

function sourceTone(s) {
  if (s === '已导入') return 'b-green';
  if (s.startsWith('需')) return 'b-amber';
  return 'b-neutral';
}

/* ---------- 对标账号板块 ---------- */

function bmBody(accounts, articles) {
  const acctChips = accounts.items.map(a => `
    <button class="chip ${state.bm.accountId === a.id ? 'active' : ''}" data-bm-acct="${a.id}">
      ${esc(a.name)}<span class="n">${a.articles}</span>
    </button>`).join('');
  const rows = articles.items.length ? articles.items.map(a => `
    <tr>
      <td class="mono">${esc(shortDate(a.published_at) || '—')}</td>
      <td>${esc(a.account_name || '未登记')}</td>
      <td class="title-cell"><span>${esc(a.title)}</span></td>
      <td class="muted" style="max-width:220px"><span style="display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">${esc(a.digest || '')}</span></td>
      <td>${badge(a.fetched_via === 'manual' ? '手动导入' : '后台拉取', a.fetched_via === 'manual' ? 'b-green' : 'b-neutral')}${a.has_content ? '' : ' <span class="muted" style="font-size:10px">无正文</span>'}</td>
      <td class="btn-row">
        <button class="btn btn-sm" data-bm-view="${a.id}">查看</button>
        <a class="btn btn-sm" href="${esc(a.url)}" target="_blank" rel="noopener">原文</a>
        <button class="btn btn-sm" data-bm-del="${a.id}">删除</button>
      </td>
    </tr>`).join('') : '';
  return card('对标账号内容', `共 ${articles.total} 篇 · 桥拉列表（标题/链接/时间）· 手动导入含正文`, `
    <div class="toolbar" style="margin-bottom:10px">
      <div class="toolbar-left">
        <div class="chips">
          <button class="chip ${state.bm.accountId === 0 ? 'active' : ''}" data-bm-acct="0">全部<span class="n">${articles.total}</span></button>
          ${acctChips}
        </div>
      </div>
      <div class="toolbar-right">
        <button class="btn btn-sm" id="bm-add">新增对标账号</button>
        <button class="btn btn-sm" id="bm-pull">拉取最新（走后台桥）</button>
        <button class="btn btn-primary btn-sm" id="bm-import">粘贴链接导入</button>
      </div>
    </div>
    <div class="view-note" style="margin-bottom:10px">
      拉取借用你后台的「查找文章」通道，只需自己后台已登录（运营页可扫码），不需要对方授权；
      频控严格，每次拉最新 20 篇。对方阅读量在微信客户端外拿不到，对比只做内容结构。
    </div>
    ${accounts.items.length ? '' : '<div class="notice" style="margin-bottom:10px">还没有对标账号，先点「新增对标账号」。</div>'}
    <div class="scroll-x"><table class="ops-table">
      <thead><tr><th>时间</th><th>账号</th><th>标题</th><th>摘要</th><th>来源</th><th>操作</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6">${empty('还没有对标文章。拉取或粘贴链接导入后出现在这里。')}</td></tr>`}</tbody>
    </table></div>`);
}

function bindBenchmark(root, refresh) {
  root.querySelectorAll('[data-bm-acct]').forEach(el => el.addEventListener('click', () => {
    state.bm.accountId = Number(el.dataset.bmAcct); refresh();
  }));

  root.querySelector('#bm-add')?.addEventListener('click', () => {
    const modal = openModal({
      title: '新增对标账号',
      sub: '登记对方公众号名称。桥在线时会顺带解析 fakeid；不在线也可以先登记，拉取时自动解析。',
      okText: '添加',
      body: '<div class="field"><label>公众号名称</label><input type="text" id="bm-name" placeholder="对方显示的账号名"></div>',
      onOk: async (wrap) => {
        const name = wrap.querySelector('#bm-name').value.trim();
        if (!name) { toast('名称不能为空', 'err'); return false; }
        const r = await api.post('/benchmark/accounts', { name });
        toast(r.fakeidResolved ? `已添加并解析到账号（${r.resolvedVia}）` : '已添加（桥不在线，未解析 fakeid，拉取时会自动补）');
        refresh();
      }
    });
    setTimeout(() => modal.wrap.querySelector('#bm-name')?.focus(), 50);
  });

  root.querySelector('#bm-pull')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const targets = state.bm.accountId
      ? accounts.items.filter(a => a.id === state.bm.accountId)
      : accounts.items;
    if (!targets.length) { toast('先新增对标账号', 'err'); return; }
    btn.disabled = true; btn.textContent = '拉取中…';
    try {
      const results = [];
      for (const a of targets) {
        results.push(await api.post(`/benchmark/accounts/${a.id}/pull`, { count: 20 }).then(
          r => `「${a.name}」取 ${r.fetched} 篇 · 新增 ${r.added}${r.note ? `（${r.note}）` : ''}`,
          err => `「${a.name}」失败：${err.message}`
        ));
      }
      const joined = results.join(' · ');
      toast(joined.length > 200 ? joined.slice(0, 200) + '…' : joined, /失败/.test(joined) ? 'err' : 'ok');
      refresh();
    } finally { btn.disabled = false; btn.textContent = '拉取最新（走后台桥）'; }
  });

  root.querySelector('#bm-import')?.addEventListener('click', () => {
    const opts = accounts.items.map(a => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
    const modal = openModal({
      title: '粘贴对标文章链接',
      sub: '公众号文章页是公开网页，粘贴 mp.weixin.qq.com 链接即可抓标题、账号名、发布时间与正文。',
      okText: '导入',
      width: 560,
      body: `<div class="field"><label>文章链接</label><input type="url" id="bm-url" placeholder="https://mp.weixin.qq.com/s/..."></div>
        <div class="field"><label>归入对标账号（可选，留空按文章页识别）</label>
          <select id="bm-acct-name"><option value="">自动识别</option>${opts}</select></div>`,
      onOk: async (wrap) => {
        const url = wrap.querySelector('#bm-url').value.trim();
        if (!url) { toast('请粘贴链接', 'err'); return false; }
        const r = await api.post('/benchmark/import-url', {
          url, account_name: wrap.querySelector('#bm-acct-name').value
        });
        toast(`${r.created ? '已导入' : '已更新'}：${r.title.slice(0, 24)}…（${r.chars} 字）`);
        refresh();
      }
    });
    setTimeout(() => modal.wrap.querySelector('#bm-url')?.focus(), 50);
  });

  root.querySelectorAll('[data-bm-view]').forEach(el => el.addEventListener('click', async () => {
    const a = await api.get(`/benchmark/articles/${el.dataset.bmView}`);
    const meta = `${esc(a.account_name || '未登记账号')} · ${esc(a.published_at || '时间未取到')} · 来源 ${a.fetched_via === 'manual' ? '手动导入' : '后台拉取'}`;
    const body = a.content_html
      ? `<div class="bm-meta">${meta}</div><div class="bm-content">${a.content_html}</div>`
      : `<div class="bm-meta">${meta}</div>
         <div class="notice" style="margin-bottom:10px">这篇只有列表信息（标题/链接/时间），还没抓正文。</div>
         <div style="text-align:center"><button class="btn btn-sm" id="bm-fetch-content">抓取正文</button>
         <a class="btn btn-sm" href="${esc(a.url)}" target="_blank" rel="noopener">浏览器打开原文</a></div>`;
    const modal = openModal({ title: a.title, sub: '对标文章', body, okText: '关闭', cancelText: '关闭', width: 720 });
    modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
    modal.wrap.querySelector('#bm-fetch-content')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '抓取中…';
      try {
        const r = await api.post('/benchmark/import-url', { url: a.url, account_name: a.account_name || '' });
        toast(`正文已抓取（${r.chars} 字）`);
        modal.close();
        el.click();
      } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '抓取正文'; }
    });
  }));

  root.querySelectorAll('[data-bm-del]').forEach(el => el.addEventListener('click', async () => {
    await api.del(`/benchmark/articles/${el.dataset.bmDel}`);
    toast('已删除'); refresh();
  }));
}

/* ---------- 主渲染 ---------- */

export async function render(root, params, ctx) {
  const [assets, cfg] = await Promise.all([api.get('/assets'), api.get('/sources')]);
  ctx.setContext(`${cfg.imported.covers} 张封面 · ${cfg.imported.articles} 篇内容资产`);

  const tabs = `<div class="tabs">
    ${[['assets', '内容资产'], ['sources', '站外信源'], ['benchmark', '对标账号']].map(([k, v]) =>
      `<button class="tab ${state.tab === k ? 'active' : ''}" data-tab="${k}">${v}</button>`).join('')}
  </div>`;

  let body = '';
  if (state.tab === 'assets') {
    const shown = assets.items.slice(0, state.limit);
    const remaining = assets.items.length - shown.length;
    body = card('封面与内容资产', `${assets.items.length} 张封面 · 来自已导入文章`, assets.items.length
      ? `<div class="cover-grid">${shown.map(a => `
        <a class="cover-card" href="#/create?id=${a.id}" style="color:inherit">
          <img src="${esc(a.cover_path)}" alt="${esc(a.title)}" loading="lazy">
          <div class="body"><div class="t">${esc(a.title)}</div>
          <div class="m"><span>${esc(shortDate(a.published_at))}</span><span>阅读 ${fmt(a.reads)}</span></div></div>
        </a>`).join('')}</div>
        ${remaining > 0 ? `<div style="text-align:center;margin-top:14px"><button class="btn btn-sm" id="more-assets">加载更多（还有 ${remaining} 张）</button></div>` : ''}`
      : empty('还没有封面。导入文章时会一并复制封面图。'),
      `<span class="muted">点击打开稿件</span>`);
  } else if (state.tab === 'sources') {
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
  } else {
    const [accounts, articles] = await Promise.all([
      api.get('/benchmark/accounts'),
      api.get('/benchmark/articles' + (state.bm.accountId ? `?account_id=${state.bm.accountId}` : ''))
    ]);
    body = bmBody(accounts, articles);
  }

  root.innerHTML = `
    <div class="stat-row">
      <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">文章</span></div><div class="stat-num">${cfg.imported.articles}</div><div class="stat-label">已导入文章</div><div class="stat-foot">含草稿与已下架</div></div>
      <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">全文</span></div><div class="stat-num">${cfg.imported.withContent}</div><div class="stat-label">有完整正文</div><div class="stat-foot">Markdown 原文</div></div>
      <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">封面</span></div><div class="stat-num">${assets.items.length}</div><div class="stat-label">封面与插图</div><div class="stat-foot">媒体文件在数据卷</div></div>
      <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">指标</span></div><div class="stat-num">${cfg.imported.withMetrics}</div><div class="stat-label">有阅读指标</div><div class="stat-foot">其余待后台补齐</div></div>
    </div>
    ${tabs}${body}`;

  const refresh = () => render(root, params, ctx);
  root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => {
    state.tab = el.dataset.tab; render(root, params, ctx);
  }));
  root.querySelector('#more-assets')?.addEventListener('click', () => {
    state.limit += COVER_BATCH; render(root, params, ctx);
  });
  if (state.tab === 'benchmark') bindBenchmark(root, refresh);
}
