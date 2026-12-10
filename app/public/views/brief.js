import { api } from '../api.js';
import { esc, fmt } from '../format.js';
import { badge, empty, toast } from '../ui.js';
import { dispatchToBrain } from '../agentui.js';

/* 「今天写什么」（0.4.41）：对话空状态 / 对话右栏 / 总览页共用这一份渲染。
   数据来自 GET /api/brain/brief（纯规则统计，不调模型）；「转选题」= 直接派「定」（需要模型，未配置时如实提示）。 */

const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, data: undefined };
// 设置面板保存后（赛道词表、每日刷新时间可能变了）由 agentui.js 发这个事件，缓存作废
window.addEventListener('cs:settings-saved', () => { cache = { at: 0, data: undefined }; });

/** 取候选。对话页每次轮询重绘都会来取，5 分钟内复用同一份；接口失败不缓存（返回 null，调用方不渲染这一块）。 */
export async function loadBrief({ fresh = false } = {}) {
  if (!fresh && cache.data !== undefined && Date.now() - cache.at < CACHE_MS) return cache.data;
  try { cache = { at: Date.now(), data: await api.get('/brain/brief') }; }
  catch { cache = { at: 0, data: undefined }; return null; }
  return cache.data;
}

function factsOf(c) {
  const out = [`信号分 ${c.score}`, `见榜 ${c.times_seen} 次`];
  if (c.metrics?.plays) out.push(`播放 ${fmt(c.metrics.plays)}`);
  return out.join(' · ');
}
function candRow(c) {
  const crossN = new Set([c.source, ...(c.twins || []).map(t => t.source)]).size;
  return `
    <div class="brief-cand">
      <div class="brief-main">
        <a class="brief-title" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title)}</a>
        <div class="brief-why">
          ${(c.matched || []).slice(0, 3).map(k => badge(k, 'b-neutral')).join('')}
          ${c.cross ? badge(`跨 ${crossN} 源同现`, 'b-amber') : ''}
          <span class="muted">${esc(factsOf(c))}</span>
        </div>
        ${c.twins?.length ? `<div class="brief-twins muted">同现：${c.twins.map(t => `《${esc(t.title)}》·${esc(t.source)}`).join('；')}</div>` : ''}
      </div>
      <button class="btn btn-primary btn-sm" data-brief-topic="${esc(c.key)}">转选题</button>
    </div>`;
}

/** 账号类型表现：样本够的（n ≥ 2）逐类列出中位阅读；不足 2 篇的归成一颗「样本小」，不逐个下结论。 */
function typesLine(brief) {
  if (!brief.types.length) return '<div class="view-note">账号还没有带阅读数的已发文章，类型表现暂无数据。</div>';
  const solid = brief.types.filter(t => !t.small);
  const small = brief.types.filter(t => t.small);
  return `<div class="brief-types">
    ${solid.map(t => `<span class="pill" title="占账号阅读 ${t.reads_share}%">「${esc(t.type)}」中位 ${t.median_reads} · ${t.n} 篇</span>`).join('')}
    ${small.length ? `<span class="pill" title="${esc(small.map(t => t.type).join('、'))}">${small.length} 类样本小（不足 2 篇）</span>` : ''}
  </div>`;
}

/** 完整块（对话空状态、总览页）：候选方向 + 一句话理由 + 账号类型表现 + 建议角度。 */
export function briefBlock(brief) {
  if (!brief) return '';
  return `<div class="brief" data-brief>
    <div class="brief-head"><b>今天写什么</b>
      <span class="muted">赛道内热点聚成 ${brief.directions} 个方向${brief.excluded ? ` · 已去掉 ${brief.excluded} 个与站内同题的` : ''}</span></div>
    ${brief.fresh.stale ? `<div class="notice">热点流已经 ${brief.fresh.age_days ?? '?'} 天没刷新了，候选可能过时。 <button class="btn btn-sm" data-brief-refresh>现在刷新</button></div>` : ''}
    ${brief.candidates.length ? brief.candidates.map(candRow).join('')
      : `${empty('赛道内还没有可推荐的热点。')}<div style="text-align:center"><button class="btn btn-sm" data-brief-refresh>刷新热点流</button></div>`}
    <div class="brief-foot">
      ${typesLine(brief)}
      <div class="view-note">${esc(brief.angle.text)}</div>
    </div>
  </div>`;
}

/** 右栏紧凑版：只列标题、一条关键事实与「转选题」。 */
export function briefRail(brief) {
  if (!brief) return '';
  const rows = brief.candidates.map(c => `
    <div class="rail-row brief-rail-row">
      <div class="grow">
        <div class="brief-rail-title" title="${esc(c.title)}">${esc(c.title)}</div>
        <div class="muted brief-rail-meta">${c.cross ? '跨源同现 · ' : ''}${esc(factsOf(c))}</div>
      </div>
      <button class="btn btn-sm" data-brief-topic="${esc(c.key)}">转选题</button>
    </div>`).join('');
  return `<div class="rail-card" id="rail-brief">
    <div class="rail-title"><span>今天写什么</span><a class="rail-link" href="#/assets" title="去「素材 → 发现爆款」看完整看板">全部热点</a></div>
    ${rows || `<div class="rail-empty">赛道内还没有可推荐的热点。 <button class="btn btn-sm" data-brief-refresh>刷新</button></div>`}
  </div>`;
}

export function bindBrief(root, brief, rerender) {
  root.querySelectorAll('[data-brief-topic]').forEach(el => el.addEventListener('click', () => {
    const c = (brief?.candidates || []).find(x => x.key === el.dataset.briefTopic);
    if (c) dispatchToBrain({ agent: '定', input: { brief: c.topic_brief }, title: `今天写什么：${c.title.slice(0, 24)}` });
  }));
  root.querySelectorAll('[data-brief-refresh]').forEach(el => el.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = '拉取中…';
    try {
      const r = await api.post('/discover/refresh', {});
      toast(`热点流已刷新 · 入库 ${r.imported} 条${r.errors.length ? ` · ${r.errors.length} 个源失败` : ''}`);
      cache = { at: 0, data: undefined }; // 数据变了，下一帧重新取候选
      rerender();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false; btn.textContent = old;
    }
  }));
}
