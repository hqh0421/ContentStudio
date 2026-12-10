/**
 * 每日候选「今天写什么」（0.4.41）。
 *
 * 口径（如实）：
 * - 候选 = 赛道内热点（discover_items.relevant = 1：AI 行业订阅流，或标题命中赛道词且没命中噪音词）聚成「方向」：
 *   相近标题跨源同现的归到一起。排序 = 跨源同现优先，其余按信号分（榜单条目加「持续在榜」小加分）。
 *   赛道外内容不进候选——不是不火，是不属于这个赛道。
 * - 站内已有同题（选题库里待拍板/已采纳的，或任何状态的稿件）的方向不重复推荐，剔除条数如实带回。
 * - 账号类型表现 = 已发布且有阅读数的文章，按类型算中位阅读与阅读占比；类型取第一段
 *   （「热点深度/风险案例」计入「热点深度」）；每类不足 2 篇有指标的标 small，不据此下结论。不补 0、不估算。
 * - 热点流多久没刷新如实标：超过 2 天提示先刷新；单条超过 10 天没在榜上见过就不再推荐。
 * - 纯规则统计，不调模型；点了「转选题」才派给「定」。
 */
import { db } from './db.js';
import { nowStamp } from './time.js';
import { listDiscover, similarTitles, discoverCounts, trackKeywords } from './discover.js';
import { normTitle, textSimilarity } from './content.js';

const DUP_SIM = 0.55;             // 与选题库「已发查重」同一阈值（server.js /api/topics）
const STALE_AFTER_DAYS = 2;
const MAX_UNSEEN_DAYS = 10;

const median = nums => {
  const s = [...nums].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0;
};

const daysSince = stamp => {
  const t = Date.parse(String(stamp || '').replace(' ', 'T'));
  return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 86400000) : null;
};

/** 类型归并：复合类型取第一段，空类型记「未分类」。
    账号的类型字段写法很杂（实测 32 种、一多半只出现过一次），不归并的话统计全是孤类。 */
export function typeFamily(type) {
  return String(type || '').split(/[\/／＋+、，,]/)[0].trim() || '未分类';
}

/** 账号类型表现：只算已发布且有阅读数的篇目；样本够的（n ≥ 2）排前面、按中位阅读降序。 */
export function typePerformance() {
  const rows = db.prepare("SELECT type, reads FROM articles WHERE status = 'published' AND reads IS NOT NULL").all();
  const groups = new Map();
  let total = 0;
  for (const r of rows) {
    const reads = Number(r.reads) || 0;
    total += reads;
    const key = typeFamily(r.type);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(reads);
  }
  return [...groups].map(([type, reads]) => {
    const sum = reads.reduce((s, x) => s + x, 0);
    return {
      type, n: reads.length, median_reads: Math.round(median(reads)),
      reads_share: total ? +((sum / total) * 100).toFixed(1) : 0,
      small: reads.length < 2
    };
  }).sort((a, b) => (a.small - b.small) || b.median_reads - a.median_reads || b.n - a.n);
}

/** 建议角度：只拿样本够的类说话；都不够就如实说样本小。 */
function angleOf(types) {
  const solid = types.filter(t => !t.small);
  if (!solid.length) return { type: null, text: '账号类型样本还小（没有哪类攒够 2 篇有阅读数的），角度先按你习惯的来' };
  const best = solid[0];
  return {
    type: best.type,
    text: `你账号「${best.type}」中位阅读最高（${best.median_reads}，${best.n} 篇有指标）——优先考虑往这类上靠`
  };
}

function existingTitles() {
  const rows = [
    ...db.prepare("SELECT title FROM topics WHERE status IN ('undecided','adopted')").all(),
    ...db.prepare('SELECT title FROM articles').all()
  ];
  return rows.map(r => normTitle(r.title)).filter(Boolean);
}

function sameTopic(title, norms) {
  const tn = normTitle(title);
  if (!tn) return false;
  const head = tn.slice(0, 12);
  return norms.some(n => n === tn
    || (head.length >= 4 && n.slice(0, 12) === head)
    || textSimilarity(tn, n) >= DUP_SIM);
}

/** 「转选题」派给「定」时的一句话任务。界面按钮与大脑派活共用这一处。 */
export function topicBrief(c) {
  const parts = [`从今天的热点出 3 张选题卡（借鉴钩子与结构，换壳成我们账号的题材）：《${c.title}》 ${c.url}`];
  if (c.twins?.length) parts.push(`同现：${c.twins.map(t => `《${t.title}》（${t.source}）`).join('、')}`);
  if (c.angle?.type) parts.push(`账号上「${c.angle.type}」类中位阅读最高，优先考虑这个角度`);
  return parts.join('；');
}

export function dailyBrief(limit = 3) {
  const want = Math.min(Math.max(Number(limit) || 3, 1), 8);
  const norms = existingTitles();
  const types = typePerformance();
  // 候选池取全部赛道内条目（订阅流条目分数普遍低于榜单，池子小了行业动态会被挤掉），再按在榜新鲜度截一刀
  const pool = listDiscover({ limit: 300, track: true })
    .filter(x => (daysSince(x.last_seen_at) ?? 0) <= MAX_UNSEEN_DAYS);

  const used = new Set();
  const directions = [];
  let excluded = 0;
  for (const lead of pool) {
    if (used.has(lead.id)) continue;
    used.add(lead.id);
    if (sameTopic(lead.title, norms)) { excluded += 1; continue; }
    const twins = pool.filter(x => !used.has(x.id) && similarTitles(x.title, lead.title));
    twins.forEach(t => used.add(t.id));
    const m = lead.metrics || {};
    directions.push({
      key: String(lead.id),
      title: lead.title, url: lead.url, source: lead.source, platform: lead.platform, author: lead.author || '',
      score: lead.score, times_seen: lead.times_seen, matched: lead.matched || [],
      metrics: { plays: m.plays ?? null, likes: m.likes ?? null, comments: m.comments ?? null },
      twins: twins.map(t => ({ title: t.title, url: t.url, source: t.source })),
      cross: [lead.source, ...twins.map(t => t.source)].filter((v, i, a) => a.indexOf(v) === i).length > 1
    });
  }
  // 跨源同现的方向排前面（多个平台都在讲的事更值得写）；其余按信号分，榜单条目另加「持续在榜」的小加分。
  // 订阅流的 times_seen 只是「还挂在订阅里」的次数，不代表热度，所以不给它加。
  const rank = d => (d.cross ? 1000 : 0) + d.score + (d.metrics.plays ? Math.min(d.times_seen, 5) * 2 : 0);
  directions.sort((a, b) => rank(b) - rank(a));

  const angle = angleOf(types);
  const counts = discoverCounts();
  const age = daysSince(counts.last_seen_at);
  const candidates = directions.slice(0, want).map(c => ({ ...c, angle, topic_brief: topicBrief({ ...c, angle }) }));
  return {
    date: nowStamp().slice(0, 10),
    generated_at: nowStamp(),
    candidates,
    directions: directions.length,
    excluded,
    types,
    angle,
    fresh: {
      last_seen_at: counts.last_seen_at,
      age_days: age == null ? null : Math.floor(age),
      stale: age == null || age > STALE_AFTER_DAYS
    },
    keywords: trackKeywords().map(k => k.word)
  };
}
