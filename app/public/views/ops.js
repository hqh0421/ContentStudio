import { api } from '../api.js';
import { openExternalUrl } from '../external-browser.js';
import { esc, fmt, pct, shortDate, statusLabel } from '../format.js';
import { card, badge, empty, toast, openModal, pager, bindPager } from '../ui.js';

const state = {
  scope: 'multi',        // multi = 全网 7 端总览 | wechat = 公众号深度分析
  mpPlat: 'all',         // 全网表格筛选：all | wechat | douyin | ...
  mpSort: 'views',       // views | date | interact
  mpQ: '',
  mpNotice: '',
  tab: 'articles', q: '', sort: 'reads', page: 1, notice: ''
};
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

function renderScopeSwitch() {
  return `<div class="ops-scope-bar">
    <div class="seg-switch" role="tablist">
      <button class="seg-btn ${state.scope === 'multi' ? 'active' : ''}" data-scope="multi">全网 7 端总览</button>
      <button class="seg-btn ${state.scope === 'wechat' ? 'active' : ''}" data-scope="wechat">公众号深度分析</button>
    </div>
    <span class="muted" style="font-size:11.5px">${state.scope === 'multi' ? '宿主机 opencli 统一只读采集 · 严守不自动发布红线' : '公众号 9 类导出 + 阅读来源 + 复盘结论回流'}</span>
  </div>`;
}

function fmtSec(sec) {
  if (sec == null || !Number.isFinite(Number(sec))) return '';
  const s = Math.round(Number(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function accSubtitle(a) {
  const name = a.display_name || a.name;
  const h = String(a.handle || '').trim();
  if (h && h.startsWith('@')) return `${name} · ${h}`;
  return name;
}

function accIdLine(a) {
  const parts = [];
  if (a.handle && a.handle.startsWith('@')) parts.push(a.handle);
  if (a.account_id) parts.push(`ID: ${a.account_id}`);
  return parts.join(' · ');
}

function renderDeepMetrics(p) {
  const chips = [];
  if (p.platform === 'xiaohongshu' && p.raw?.impressions != null) {
    chips.push(`<span>曝光 ${fmt(p.raw.impressions)}</span>`);
  }
  if (p.platform === 'wechat_channels' && p.raw?.heart_likes != null) {
    chips.push(`<span>红心 ${fmt(p.raw.heart_likes)} · 赞 ${fmt(p.raw.thumb_likes)}</span>`);
  }
  if (p.completion_5s != null) chips.push(`<span class="${p.completion_5s >= 0.45 ? 'hi' : ''}">5s完播 ${(p.completion_5s * 100).toFixed(1)}%</span>`);
  if (p.bounce_2s != null) chips.push(`<span>2s跳出 ${(p.bounce_2s * 100).toFixed(0)}%</span>`);
  if (p.ctr != null) chips.push(`<span class="${p.ctr >= 0.06 ? 'hi' : ''}">CTR ${(p.ctr * 100).toFixed(1)}%</span>`);
  if (p.avg_view_sec != null) chips.push(`<span>均看 ${Number(p.avg_view_sec).toFixed(1)}s</span>`);
  if (!chips.length && p.share_rate != null && p.platform === 'wechat') chips.push(`<span>分享率 ${pct(p.share_rate * 100, 2)}</span>`);
  if (!chips.length && p.duration_sec) chips.push(`<span>时长 ${fmtSec(p.duration_sec)}</span>`);
  return chips.length ? `<div class="mp-deep">${chips.join('')}</div>` : '<span class="muted">—</span>';
}

function fmtPctRatio(v, digits = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return `${(Number(v) * 100).toFixed(digits)}%`;
}

function openMultiPostDetail(p, meta) {
  const deep = p.raw?.deep || {};
  const hasDeep = Object.keys(deep).length > 0;
  const totalInteract = (p.likes || 0) + (p.comments || 0) + (p.favorites || 0) + (p.shares || 0);
  const interactRate = p.views > 0 ? totalInteract / p.views : null;
  const vLabel = meta.viewLabel || '播放';

  let cells;
  if (hasDeep) {
    cells = [
      ['播放量', fmt(p.views)],
      ['5 秒完播率', fmtPctRatio(deep.completion_rate_5s)],
      ['2 秒跳出率', fmtPctRatio(deep.bounce_rate_2s)],
      ['全片完播率', fmtPctRatio(deep.completion_rate)],
      ['平均播放秒数', deep.avg_view_second != null ? `${Number(deep.avg_view_second).toFixed(1)} 秒` : '—'],
      ['平均播放占比', fmtPctRatio(deep.avg_view_proportion, 2)],
      ['封面曝光', fmt(deep.cover_show)],
      ['封面点击率 CTR', fmtPctRatio(deep.cover_click_rate)],
      ['粉丝观看占比', fmtPctRatio(deep.fan_view_proportion)],
      ['主页访问', fmt(deep.homepage_visit_count)],
      ['净吸粉', fmt(deep.subscribe_count)],
      ['赞 / 评 / 藏 / 转', `${fmt(p.likes)} / ${fmt(p.comments)} / ${fmt(p.favorites)} / ${fmt(p.shares)}`]
    ];
  } else if (p.platform === 'xiaohongshu' && p.raw?.impressions != null) {
    cells = [
      ['观看数', fmt(p.views)],
      ['曝光量', fmt(p.raw.impressions)],
      ['封面点击率 CTR', fmtPctRatio(p.ctr)],
      ['平均观看时长', p.avg_view_sec != null ? `${Number(p.avg_view_sec).toFixed(1)} 秒` : '—'],
      ['点赞', fmt(p.likes)],
      ['收藏', fmt(p.favorites)],
      ['评论', fmt(p.comments)],
      ['分享', fmt(p.shares)],
      ['本篇涨粉', fmt(p.raw.followers_gained || 0)],
      ['发布时间', String(p.published_at || '—').slice(0, 16)]
    ];
  } else if (p.platform === 'wechat_channels' && p.raw?.heart_likes != null) {
    cells = [
      ['播放量', fmt(p.views)],
      ['推荐（小红心）', fmt(p.raw.heart_likes)],
      ['点赞（大拇指）', fmt(p.raw.thumb_likes)],
      ['评论', fmt(p.comments)],
      ['转发分享', fmt(p.shares)],
      ['综合互动率', interactRate != null ? fmtPctRatio(interactRate, 2) : '—'],
      ['发布时间', String(p.published_at || '—').slice(0, 16)],
      ['口径来源', '视频号助手 DOM']
    ];
  } else if (p.platform === 'x') {
    cells = [
      ['曝光量 (Views)', fmt(p.views)],
      ['点赞 (Likes)', fmt(p.likes)],
      ['转发 (Retweets)', fmt(p.shares)],
      ['回复 (Replies)', fmt(p.comments)],
      ['收藏 (Bookmarks)', fmt(p.favorites)],
      ['互动率', interactRate != null ? fmtPctRatio(interactRate, 2) : '—'],
      ['发布时间 (UTC+8)', String(p.published_at || '—').slice(0, 16)],
      ['口径说明', '推文信息流曝光，非视频播放']
    ];
  } else {
    cells = [
      [`${vLabel}量`, fmt(p.views)],
      ['点赞', fmt(p.likes)],
      ['评论', fmt(p.comments)],
      ['收藏', fmt(p.favorites)],
      ['转发 / 分享', fmt(p.shares)],
      ['综合互动率', interactRate != null ? fmtPctRatio(interactRate, 2) : '—'],
      ['视频时长', p.duration_sec ? fmtSec(p.duration_sec) : '—'],
      ['发布时间', String(p.published_at || '—').slice(0, 16)]
    ];
  }

  const diagNotes = [];
  if (p.platform === 'x') {
    diagNotes.push('X 的「曝光量 (Views)」是这条推文（含外链卡片）出现在信息流/搜索里的真实展示次数，不等同于视频播放。');
  }
  if (p.views < 50) {
    diagNotes.push(`当前样本量较小（< 50 ${vLabel}），仍处于冷启动首波推荐窗口，建议发完 24h 后再复刷一次看真实曲线。`);
  } else {
    if (hasDeep && deep.bounce_rate_2s > 0.55) diagNotes.push('2 秒跳出率偏高（> 55%），下期需进一步压紧前 2 秒反常识打断句与首帧视觉冲击。');
    if (hasDeep && deep.completion_rate_5s >= 0.45) diagNotes.push('5 秒完播率优秀（≥ 45%），说明前 5 秒黄金钩子有效，可复用同结构。');
    if (p.ctr != null && p.ctr >= 0.06) diagNotes.push(`封面点击率达到 ${fmtPctRatio(p.ctr)}，说明封面构图与大字钩子吸睛，可保留同风格。`);
    if (hasDeep && deep.cover_show > 100 && deep.cover_click_rate < 0.04) diagNotes.push('封面点击率偏低（< 4%），建议增大 3:4 封面红底主标题对比度。');
    if (interactRate != null && interactRate >= 0.05) diagNotes.push(`综合互动率达到 ${fmtPctRatio(interactRate, 1)}，表现突出，建议在评论区置顶 A/B 站队互动继续放大权重。`);
  }

  const fullDesc = p.raw?.desc || p.raw?.text || p.raw?.content || '';
  const isExt = /^https?:\/\//i.test(p.url || '');
  const body = `
    <div class="detail-wrap">
      <div class="detail-meta">
        <span class="mp-plat-tag" style="background:${meta.color}">${esc(meta.name)}</span>
        · ID <code>${esc(p.external_id)}</code>
        · 发布 ${esc(String(p.published_at || '—').slice(0, 16))}
        ${isExt ? `· <a href="${esc(p.url)}" target="_blank" rel="noopener">打开原作品 ↗</a>` : ''}
      </div>
      ${meta.metricNote ? `<div class="muted" style="font-size:11.5px;margin-bottom:10px">口径：${esc(meta.metricNote)}</div>` : ''}
      ${p.cover_url ? `<img class="mp-post-cover" src="${esc(p.cover_url)}" alt="封面预览" referrerpolicy="no-referrer">` : ''}
      <div class="detail-grid">${cells.map(([k, v]) => `<div class="detail-cell"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>
      ${diagNotes.length ? `<div class="mp-diag"><b>自动复盘诊断：</b><br>${diagNotes.map(n => `· ${esc(n)}`).join('<br>')}</div>` : ''}
      ${fullDesc ? `<h4 class="detail-h">原文简介 / 配文</h4><div class="mp-raw-desc">${esc(fullDesc)}</div>` : ''}
    </div>`;

  const modal = openModal({
    title: esc(String(p.title || '作品详情').slice(0, 44)),
    sub: `${meta.name} · 单条${meta.postLabel || '作品'}深度体检`,
    body,
    okText: isExt ? '打开原作品 ↗' : '关闭',
    cancelText: '关闭',
    width: 740,
    onOk: () => {
      if (isExt) void openExternalUrl(p.url);
      return true;
    }
  });
  if (!isExt) modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
}

/** 统一 6 端扫码/登录等待闭环：opencli 拉起 Chrome 登录页 → 弹窗展示实时二维码 → 每 3 秒轮询 → 登录即自动拉数 */
async function openMultiLoginModal(acc, onAuthed) {
  toast(`正在 Chrome 打开 ${acc.name} 登录页…`);
  let res;
  try {
    res = await api.post('/multi/login', { platform: acc.id });
  } catch (err) {
    toast(`无法唤起登录：${err.message}`, 'err');
    return;
  }
  if (res.loggedIn) {
    toast(`${acc.name} 已处于登录状态，开始自动拉数`);
    if (onAuthed) await onAuthed();
    return;
  }

  let done = false;
  let ticks = 0;
  let timer = null;
  const modal = openModal({
    title: `登录 / 扫码绑定 · ${acc.name}`,
    sub: '登录态由你的本机 Chrome 加密保管，ContentStudio 不导出也不保存任何 Cookie 或密码',
    body: `<div style="text-align:center">
      ${res.qr
        ? `<img id="ml-qr-img" src="${res.qr}" alt="${esc(acc.name)} 登录页" style="width:100%;max-height:360px;object-fit:contain;border:1px solid var(--line);border-radius:10px;background:#fff">`
        : `<div class="rc-box" style="margin:8px 0">已在 Chrome 前台打开 <code>${esc(res.url || acc.name)}</code>，请直接在浏览器完成扫码或登录。</div>`}
      <div id="ml-status" class="muted" style="font-size:12px;margin-top:12px;line-height:1.7">
        请手机扫码或在弹出的 Chrome 窗口完成登录（每 3 秒自动检测，通过后将自动关闭并开始采集）。
      </div>
    </div>`,
    okText: '我已登录，立即拉数',
    cancelText: '取消',
    width: 560,
    onOk: async () => {
      finish(true);
      return true;
    }
  });

  const finish = async (triggerPull) => {
    if (done) return;
    done = true;
    clearInterval(timer);
    observer.disconnect();
    modal.close();
    if (triggerPull && onAuthed) await onAuthed();
  };

  const observer = new MutationObserver(() => {
    if (!document.body.contains(modal.wrap) && !done) {
      done = true;
      clearInterval(timer);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true });

  timer = setInterval(async () => {
    ticks++;
    try {
      const ck = await api.post('/multi/login-check', { platform: acc.id });
      if (ck.loggedIn) {
        toast(`${acc.name} 登录成功，自动开始采集数据`);
        return finish(true);
      }
    } catch { /* 页面跳转中静默等待 */ }
    // 每 24 秒刷新一次登录截图（防止二维码过期）
    if (ticks % 8 === 0 && !done) {
      try {
        const again = await api.post('/multi/login', { platform: acc.id });
        if (again.loggedIn) {
          toast(`${acc.name} 登录成功，自动开始采集数据`);
          return finish(true);
        }
        const img = modal.wrap.querySelector('#ml-qr-img');
        if (img && again.qr) img.src = again.qr;
      } catch { /* 容错 */ }
    }
    if (ticks >= 100) {
      const stEl = modal.wrap.querySelector('#ml-status');
      if (stEl) stEl.textContent = '等待已超过 5 分钟，若已在浏览器登录请直接点右下角「我已登录，立即拉数」。';
      clearInterval(timer);
    }
  }, 3000);
}

function openPlatformDetail(acc, platPosts, runPull, onGoWechat) {
  const sumLikes = platPosts.reduce((s, p) => s + (p.likes || 0), 0);
  const sumComments = platPosts.reduce((s, p) => s + (p.comments || 0), 0);
  const sumFavs = platPosts.reduce((s, p) => s + (p.favorites || 0), 0);
  const sumShares = platPosts.reduce((s, p) => s + (p.shares || 0), 0);
  const totalInteract = sumLikes + sumComments + sumFavs + sumShares;
  const iRate = acc.total_views > 0 ? totalInteract / acc.total_views : null;
  const vLabel = acc.viewLabel || '播放';
  const pLabel = acc.postLabel || '作品';

  const cells = [
    ['粉丝数', fmt(acc.followers)],
    [`已入账${pLabel}`, fmt(acc.post_count)],
    [`累计${vLabel}`, fmt(acc.total_views)],
    ['累计互动', `${fmt(totalInteract)}${iRate != null ? ` (${fmtPctRatio(iRate, 1)})` : ''}`],
    ['点赞 / 评论', `${fmt(sumLikes)} / ${fmt(sumComments)}`],
    ['收藏 / 转发', `${fmt(sumFavs)} / ${fmt(sumShares)}`],
    ['封面规范', acc.coverSpec],
    ['标签策略', acc.tagStyle]
  ];

  const rowsHtml = platPosts.length ? `<div class="scroll-x"><table class="ops-table">
    <thead><tr><th>标题</th><th>发布时间</th><th>${esc(vLabel)}</th><th>赞</th><th>评</th><th>藏/转</th><th>操作</th></tr></thead>
    <tbody>${platPosts.slice(0, 20).map((p, idx) => `<tr>
      <td class="title-cell">${esc(String(p.title).slice(0, 36))}</td>
      <td class="mono">${esc(String(p.published_at || '—').slice(0, 16))}</td>
      <td class="mono"><b>${fmt(p.views)}</b></td>
      <td class="mono">${fmt(p.likes)}</td>
      <td class="mono">${fmt(p.comments)}</td>
      <td class="mono">${fmt((p.favorites || 0) + (p.shares || 0))}</td>
      <td><button class="btn btn-sm" data-modal-post="${idx}">体检</button></td>
    </tr>`).join('')}</tbody>
  </table></div>` : empty('该平台暂无已采集作品，点下方「立即刷新该平台」拉取');

  const idLine = accIdLine(acc);
  const body = `
    <div class="detail-wrap">
      <div class="detail-meta">
        账号 <b>${esc(acc.display_name || acc.name)}</b>
        ${idLine ? `· <code>${esc(idLine)}</code>` : ''}
        · 状态 ${acc.status === 'connected' ? '已同步' : (acc.status === 'error' ? '待检查' : '未采集')}
        ${acc.synced_at ? `· 上次同步 ${esc(acc.synced_at)}` : ''}
        ${acc.profile_url ? `· <a href="${esc(acc.profile_url)}" target="_blank" rel="noopener">打开创作者后台 ↗</a>` : ''}
      </div>
      ${acc.metricNote ? `<div class="muted" style="font-size:11.5px;margin-bottom:10px">口径：${esc(acc.metricNote)}</div>` : ''}
      ${acc.last_error ? `<div class="mp-err-tip" style="margin-bottom:12px">${esc(acc.last_error)}</div>` : ''}
      <div class="detail-grid">${cells.map(([k, v]) => `<div class="detail-cell"><div class="k">${esc(k)}</div><div class="v" style="font-size:13px">${esc(v)}</div></div>`).join('')}</div>
      <h4 class="detail-h">已入账${esc(pLabel)}明细（${platPosts.length} 条）</h4>
      ${rowsHtml}
    </div>`;

  const modal = openModal({
    title: `${acc.name} · 平台深度看板`,
    sub: `${accSubtitle(acc)} · ${acc.coverSpec}`,
    body,
    okText: acc.id === 'wechat' ? '进入公众号深度分析 →' : '立即刷新该平台',
    cancelText: '关闭',
    width: 780,
    onOk: async () => {
      modal.close();
      if (acc.id === 'wechat') onGoWechat();
      else await runPull([acc.id], null);
      return false;
    }
  });
  modal.wrap.querySelectorAll('[data-modal-post]').forEach(btn => {
    btn.addEventListener('click', () => {
      const p = platPosts[Number(btn.dataset.modalPost)];
      if (p) openMultiPostDetail(p, acc);
    });
  });
}

async function renderMultiView(root, params, ctx) {
  const ov = await api.get('/multi/overview');
  const tot = ov.totals;
  const metaMap = new Map(ov.accounts.map(a => [a.id, a]));
  ctx.setContext(`全网 ${tot.connectedCount}/${tot.platformCount} 端 · 播放/阅读 ${fmt(tot.totalViews)}`);

  const filtered = (ov.posts || [])
    .filter(p => state.mpPlat === 'all' || p.platform === state.mpPlat)
    .filter(p => !state.mpQ || String(p.title || '').toLowerCase().includes(state.mpQ.toLowerCase()))
    .slice()
    .sort((a, b) => {
      if (state.mpSort === 'date') return String(b.published_at || '').localeCompare(String(a.published_at || ''));
      if (state.mpSort === 'interact') {
        const ia = (a.likes || 0) + (a.comments || 0) + (a.favorites || 0) + (a.shares || 0);
        const ib = (b.likes || 0) + (b.comments || 0) + (b.favorites || 0) + (b.shares || 0);
        return ib - ia;
      }
      return (b.views || 0) - (a.views || 0);
    });

  // 同题多端实测对照：自动抓取 6 个新媒体视频/短贴平台最新一条作品横向对比
  const latestByPlat = [];
  for (const a of ov.accounts) {
    if (a.id === 'wechat') continue;
    const pList = (ov.posts || []).filter(p => p.platform === a.id);
    if (!pList.length) continue;
    const newest = pList.find(p => /2026|企业AI|落地/.test(p.title || '')) || pList[0];
    latestByPlat.push({ acc: a, post: newest });
  }
  latestByPlat.sort((a, b) => (b.post.views || 0) - (a.post.views || 0));
  const cmpMax = Math.max(1, ...latestByPlat.map(x => x.post.views || 0));

  // 各平台流量分布（聚焦 6 个短视频/海外平台，避免公众号历史 105 篇把其他平台压成 0%）
  const nonWxAccs = ov.accounts.filter(a => a.id !== 'wechat');
  const nonWxViews = nonWxAccs.reduce((s, a) => s + (a.total_views || 0), 0);
  const nonWxMax = Math.max(1, ...nonWxAccs.map(a => a.total_views || 0));

  const lastSyncTxt = ov.lastSyncAt ? `上次全网拉数 ${esc(ov.lastSyncAt.slice(5, 16))}` : '尚未拉取外部平台数据';

  root.innerHTML = `
  ${renderScopeSwitch()}

  <div class="toolbar sync-bar">
    <div class="toolbar-left">
      <b>全网 7 端运营指挥台</b>
      <span class="view-note">${lastSyncTxt} · 点击任意平台卡或作品行可钻取深度指标</span>
    </div>
    <div class="toolbar-right">
      <button class="btn btn-sm" id="mp-cfg-btn" title="扫码登录会自动识别账号 ID；这里仅用于多账号切换或手工覆盖">高级覆盖</button>
      <button class="btn btn-primary btn-sm" id="mp-sync-all">一键拉取全网数据</button>
    </div>
  </div>
  <div id="mp-sync-msg">${state.mpNotice ? `<div class="run-done" style="margin-bottom:14px">${esc(state.mpNotice)}</div>` : ''}</div>

  <div class="stat-row">
    <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">触达</span></div><div class="stat-num">${fmt(tot.totalViews)}</div><div class="stat-label">全网累计触达</div><div class="stat-foot">公 ${fmt(tot.wxReads ?? 0)} 阅 · 视频 ${fmt(tot.videoViews ?? 0)} 播 · X ${fmt(tot.xImpressions ?? 0)} 曝光</div></div>
    <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">互动</span></div><div class="stat-num">${fmt(tot.totalInteractions)}</div><div class="stat-label">全网总互动</div><div class="stat-foot">点赞/红心 + 评论 + 收藏 + 转发</div></div>
    <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">作品</span></div><div class="stat-num">${fmt(tot.totalPosts)}</div><div class="stat-label">已入账作品数</div><div class="stat-foot">公众号 ${ov.accounts[0]?.post_count || 0} + 新阵地 ${tot.totalPosts - (ov.accounts[0]?.post_count || 0)}</div></div>
    <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">阵地</span></div><div class="stat-num">${tot.connectedCount}/${tot.platformCount}</div><div class="stat-label">已连通平台</div><div class="stat-foot">均经本机 opencli 只读采集</div></div>
  </div>

  <div class="mp-bento">
    ${card('新阵地 6 端触达分布', `不含公众号存量 · 视频 ${fmt(tot.videoViews ?? 0)} 播 + X ${fmt(tot.xImpressions ?? 0)} 曝光 · 点击行快速筛选`, nonWxViews > 0
      ? `<div class="stack-bar" title="各新平台触达占比">${nonWxAccs.filter(a => a.total_views > 0).map(a => `<i style="width:${Math.max(2, Math.round(a.total_views / nonWxViews * 100))}%;background:${a.color}" title="${esc(a.name)} ${fmt(a.total_views)} ${esc(a.viewLabel || '播放')}"></i>`).join('')}</div>`
        + nonWxAccs.slice().sort((a, b) => b.total_views - a.total_views).map(a => {
          const share = nonWxViews ? Math.round(a.total_views / nonWxViews * 100) : 0;
          return `<div class="source-row" data-plat="${a.id}" style="cursor:pointer" title="${esc(a.metricNote || '')}">
            <span class="name"><i class="dot" style="background:${a.color}"></i>${esc(a.name)}</span>
            <div class="bar"><i style="width:${Math.round((a.total_views || 0) / nonWxMax * 100)}%;background:${a.color}"></i></div>
            <span class="n">${fmt(a.total_views)}<span class="muted" style="font-size:10px;margin-left:2px">${esc(a.viewLabel || '播')}</span></span>
            <span class="pct">${share}%</span>
          </div>`;
        }).join('')
      : empty('点击右上角「一键拉取全网数据」生成分布图'))}

    ${card('最新首发多端实测对照（点击单行看深度体检）', '按各平台真实口径标注（播放 / 观看 / 曝光），杜绝混算误读', latestByPlat.length
      ? latestByPlat.map((x, idx) => {
          const inter = (x.post.likes || 0) + (x.post.comments || 0) + (x.post.favorites || 0) + (x.post.shares || 0);
          const rate = x.post.views > 0 ? `${(inter / x.post.views * 100).toFixed(1)}%` : '—';
          const vLab = x.acc.viewLabel || '播';
          return `<div class="mp-cmp-row" data-cmp-plat="${x.acc.id}" data-cmp-id="${esc(x.post.external_id)}" title="${esc(x.acc.metricNote || '')}">
            <span><span class="mp-plat-tag" style="background:${x.acc.color}">${esc(x.acc.name)}</span></span>
            <div style="min-width:0">
              <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${idx === 0 && x.post.views > 0 ? '🏆 ' : ''}${esc(x.post.title)}</div>
              <div class="bar" style="margin-top:4px;height:5px"><i style="width:${Math.round((x.post.views || 0) / cmpMax * 100)}%;background:${x.acc.color}"></i></div>
            </div>
            <span class="mono" style="text-align:right"><b>${fmt(x.post.views)}</b> ${esc(vLab)}</span>
            <span class="mono muted" style="text-align:right">${fmt(inter)} 互</span>
            <span class="mono" style="text-align:right;color:${inter > 0 ? 'var(--green)' : 'var(--text-3)'}">互动 ${rate}</span>
          </div>`;
        }).join('')
      : empty('暂无可对比的新阵地作品'))}
  </div>

  <div class="mp-grid">
    ${ov.accounts.map(a => {
      const stBadge = a.status === 'connected' ? badge('已同步', 'b-green')
        : (a.status === 'error' ? badge('待检查', 'b-rose') : badge('未采集', 'b-amber'));
      const canPull = a.id !== 'wechat';
      const isSel = state.mpPlat === a.id;
      const sub = accSubtitle(a);
      const idTip = accIdLine(a);
      return `<div class="mp-card ${a.status === 'error' ? 'is-err' : ''} ${isSel ? 'is-selected' : ''}" style="--mp-c:${a.color}" data-open-plat="${a.id}" title="${esc(sub)}${idTip ? ` (${esc(idTip)})` : ''} · ${esc(a.metricNote || '')}">
        <div class="mp-head">
          <div class="mp-brand">
            <span class="mp-ico" style="background:${a.color}">${esc(a.short)}</span>
            <div style="min-width:0">
              <div class="mp-name">${esc(a.name)}</div>
              <div class="mp-handle" title="${esc(sub)}${idTip ? ` · ${esc(idTip)}` : ''}">${esc(sub)}</div>
            </div>
          </div>
          ${stBadge}
        </div>
        <div class="mp-metrics">
          <div class="mp-m"><div class="k">粉丝</div><div class="v">${fmt(a.followers)}</div></div>
          <div class="mp-m"><div class="k">${esc(a.postLabel || '作品')}</div><div class="v">${fmt(a.post_count)}</div></div>
          <div class="mp-m" title="${esc(a.metricNote || '')}"><div class="k">${esc(a.viewLabel || '播放')}</div><div class="v">${fmt(a.total_views)}</div></div>
        </div>
        ${a.last_error ? `<div class="mp-err-tip">${esc(a.last_error)}</div>` : ''}
        <div class="mp-foot">
          <span class="mp-spec" title="${esc(a.tagStyle)}">${esc(a.coverSpec)}</span>
          <div class="mp-foot-btns">
            ${canPull ? `<button class="btn btn-sm ${a.status === 'error' ? 'btn-primary' : ''}" data-login-one="${a.id}" data-stop="1" style="padding:2px 8px;font-size:11px">${a.status === 'connected' ? '登录' : '扫码登录'}</button>` : ''}
            ${canPull
              ? `<button class="btn btn-sm" data-pull-one="${a.id}" data-stop="1" style="padding:2px 8px;font-size:11px">刷新</button>`
              : `<button class="btn btn-sm" data-scope="wechat" data-stop="1" style="padding:2px 8px;font-size:11px">深度 →</button>`}
          </div>
        </div>
      </div>`;
    }).join('')}
  </div>

  ${card('全网作品表现明细', `${filtered.length} 条记录 · 各端已按真实口径标注（阅读 / 播放 / 观看 / 曝光），点「体检」查原始字段`, `
    <div class="toolbar" style="margin-bottom:10px;gap:10px;flex-wrap:wrap">
      <div class="mp-filters">
        <button class="mp-chip ${state.mpPlat === 'all' ? 'active' : ''}" data-plat="all">全部 ${ov.posts.length}</button>
        ${ov.accounts.map(a => {
          const cnt = ov.posts.filter(p => p.platform === a.id).length;
          return `<button class="mp-chip ${state.mpPlat === a.id ? 'active' : ''}" data-plat="${a.id}">${esc(a.name)} ${cnt}</button>`;
        }).join('')}
      </div>
      <div class="toolbar-right" style="gap:8px">
        <input class="search" type="text" id="mp-q" placeholder="搜标题…" value="${esc(state.mpQ)}" style="width:170px">
        <select id="mp-sort" style="width:auto">
          <option value="views" ${state.mpSort === 'views' ? 'selected' : ''}>按播放/曝光</option>
          <option value="date" ${state.mpSort === 'date' ? 'selected' : ''}>按发布时间</option>
          <option value="interact" ${state.mpSort === 'interact' ? 'selected' : ''}>按互动总量</option>
        </select>
      </div>
    </div>
    <div class="scroll-x"><table class="ops-table">
      <thead><tr><th>平台</th><th>标题</th><th>发布时间</th><th>触达量</th><th>赞</th><th>评</th><th>藏/转</th><th>深度留存指标</th><th>操作</th></tr></thead>
      <tbody>${filtered.length ? filtered.slice(0, 60).map((p, idx) => {
        const pm = metaMap.get(p.platform) || { name: p.platform, color: '#64748b', viewLabel: '播放' };
        const isExt = /^https?:\/\//i.test(p.url || '');
        const link = p.url
          ? `<a href="${esc(p.url)}" ${isExt ? 'target="_blank" rel="noopener"' : ''} style="color:inherit">${esc(p.title)}</a>`
          : esc(p.title);
        const likeTip = (p.platform === 'wechat_channels' && p.raw?.heart_likes != null)
          ? ` title="小红心推荐 ${p.raw.heart_likes} + 大拇指赞 ${p.raw.thumb_likes}"` : '';
        return `<tr>
          <td><span class="mp-plat-tag" style="background:${pm.color}">${esc(pm.name)}</span></td>
          <td class="title-cell">${link}</td>
          <td class="mono">${esc(String(p.published_at || '—').slice(0, 16))}</td>
          <td class="mono" title="${esc(pm.metricNote || '')}"><b>${fmt(p.views)}</b> <span class="muted" style="font-size:10.5px">${esc(pm.viewLabel || '播')}</span></td>
          <td class="mono"${likeTip}>${fmt(p.likes)}</td>
          <td class="mono">${fmt(p.comments)}</td>
          <td class="mono">${fmt((p.favorites || 0) + (p.shares || 0))}</td>
          <td>${renderDeepMetrics(p)}</td>
          <td><button class="btn btn-sm" data-post-idx="${idx}">体检</button></td>
        </tr>`;
      }).join('') : `<tr><td colspan="9">${empty('暂无作品数据，点右上角「一键拉取全网数据」即可从 Chrome 已登录后台采集')}</td></tr>`}</tbody>
    </table></div>
  `)}`;

  const runPull = async (platforms, triggerBtn) => {
    const msgBox = root.querySelector('#mp-sync-msg');
    if (triggerBtn) triggerBtn.disabled = true;
    const label = platforms ? platforms.map(k => metaMap.get(k)?.name || k).join(' / ') : '全网 6 端';
    msgBox.innerHTML = `<div class="run-pending" style="margin-bottom:14px">正在通过宿主机 opencli 采集「${esc(label)}」实时数据，请稍候…</div>`;
    try {
      const { job } = await api.post('/multi/sync', { platforms });
      let cur = job;
      let elapsed = 0;
      while (cur.status === 'running' && elapsed < 360000) {
        await new Promise(r => setTimeout(r, 2000));
        elapsed += 2000;
        const r = await api.get(`/multi/sync/${cur.id}`);
        cur = r.job;
        msgBox.innerHTML = `<div class="run-pending" style="margin-bottom:14px">正在采集「${esc(label)}」… 已耗时 ${Math.round(elapsed / 1000)}s</div>`;
      }
      if (cur.status === 'error') throw new Error(cur.error || '采集失败');
      const s = cur.summary || {};
      const errKeys = Object.keys(s.errors || {});
      state.mpNotice = `采集完成：成功同步 ${s.accountsSynced || 0} 个平台、入库 ${s.postsSaved || 0} 条作品`
        + (errKeys.length ? `（${errKeys.map(k => metaMap.get(k)?.name || k).join('、')} 需检查登录态）` : ' · 全部正常');
      toast(errKeys.length ? `完成，${errKeys.length} 端需核验登录` : '全网数据已更新');
      await render(root, params, ctx);
    } catch (err) {
      msgBox.innerHTML = `<div class="run-fail" style="margin-bottom:14px">${esc(err.message)}</div>`;
      toast('采集失败：' + err.message, 'err');
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }
  };

  root.querySelectorAll('[data-stop]').forEach(el => el.addEventListener('click', e => e.stopPropagation()));
  root.querySelectorAll('[data-scope]').forEach(el => el.addEventListener('click', () => {
    state.scope = el.dataset.scope;
    render(root, params, ctx);
  }));
  root.querySelectorAll('[data-plat]').forEach(el => el.addEventListener('click', () => {
    state.mpPlat = state.mpPlat === el.dataset.plat && el.dataset.plat !== 'all' ? 'all' : el.dataset.plat;
    render(root, params, ctx);
  }));
  root.querySelectorAll('[data-open-plat]').forEach(el => el.addEventListener('click', () => {
    const acc = metaMap.get(el.dataset.openPlat);
    if (!acc) return;
    const platPosts = (ov.posts || []).filter(p => p.platform === acc.id);
    openPlatformDetail(acc, platPosts, runPull, () => { state.scope = 'wechat'; render(root, params, ctx); });
  }));
  root.querySelectorAll('[data-cmp-id]').forEach(el => el.addEventListener('click', () => {
    const p = (ov.posts || []).find(x => x.platform === el.dataset.cmpPlat && String(x.external_id) === el.dataset.cmpId);
    const meta = metaMap.get(el.dataset.cmpPlat);
    if (p && meta) openMultiPostDetail(p, meta);
  }));
  root.querySelectorAll('[data-post-idx]').forEach(el => el.addEventListener('click', () => {
    const p = filtered[Number(el.dataset.postIdx)];
    const meta = p ? metaMap.get(p.platform) : null;
    if (p && meta) openMultiPostDetail(p, meta);
  }));
  root.querySelector('#mp-sort')?.addEventListener('change', e => {
    state.mpSort = e.target.value;
    render(root, params, ctx);
  });
  const qIn = root.querySelector('#mp-q');
  if (qIn) {
    let tmr = null;
    qIn.addEventListener('input', () => {
      clearTimeout(tmr);
      tmr = setTimeout(() => { state.mpQ = qIn.value.trim(); render(root, params, ctx); }, 240);
    });
  }

  root.querySelector('#mp-sync-all')?.addEventListener('click', e => runPull(null, e.currentTarget));
  root.querySelectorAll('[data-pull-one]').forEach(el => el.addEventListener('click', e => runPull([el.dataset.pullOne], e.currentTarget)));
  root.querySelectorAll('[data-login-one]').forEach(el => el.addEventListener('click', () => {
    const acc = metaMap.get(el.dataset.loginOne);
    if (acc) openMultiLoginModal(acc, () => runPull([acc.id], null));
  }));

  root.querySelector('#mp-cfg-btn')?.addEventListener('click', () => {
    const c = ov.config || {};
    const modal = openModal({
      title: '账号标识高级覆盖（通常无需手动填）',
      sub: '扫码登录或点击下方「自动识别」会直接从浏览器登录态/Cookie 抓取，留空即全自动识别；仅多账号切换时需手工覆盖。',
      okText: '保存覆盖',
      body: `
        <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
          <button class="btn btn-sm" id="mc-autodetect" type="button">✨ 从已登录浏览器自动识别</button>
        </div>
        <div class="field"><label>B 站 UID（登录态自动读取 DedeUserID）</label><input id="mc-bili" value="${esc(c.bilibiliUid || '')}" placeholder="留空即自动识别，如 12345678"></div>
        <div class="field"><label>YouTube 频道 ID（登录 Studio 自动读取 /channel/UC…）</label><input id="mc-yt" value="${esc(c.youtubeChannelId || '')}" placeholder="留空即自动识别，如 UCxxxxxxxxxxxx"></div>
        <div class="field"><label>X (Twitter) 用户名（登录 x.com 自动读取主页 handle）</label><input id="mc-x" value="${esc(c.xHandle || '')}" placeholder="留空即自动识别，如 your_handle"></div>
      `,
      onOk: async wrap => {
        await api.post('/multi/config', {
          bilibiliUid: wrap.querySelector('#mc-bili').value,
          youtubeChannelId: wrap.querySelector('#mc-yt').value,
          xHandle: wrap.querySelector('#mc-x').value
        });
        toast('账号覆盖配置已保存');
        await render(root, params, ctx);
      }
    });
    modal.wrap.querySelector('#mc-autodetect')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '识别中…';
      try {
        // 先清空手工值触发真实浏览器自动识别
        await api.post('/multi/config', { bilibiliUid: '', youtubeChannelId: '', xHandle: '' });
        modal.close();
        toast('正在从已登录浏览器自动识别 B站 / YouTube / X 账号…');
        await runPull(['bilibili', 'youtube', 'x'], null);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false; btn.textContent = '✨ 从已登录浏览器自动识别';
      }
    });
  });
}

export async function render(root, params, ctx) {
  if (state.scope === 'multi') {
    return renderMultiView(root, params, ctx);
  }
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
  ${renderScopeSwitch()}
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
  root.querySelectorAll('[data-scope]').forEach(el => el.addEventListener('click', () => { state.scope = el.dataset.scope; render(root, params, ctx); }));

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
