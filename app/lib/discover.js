/**
 * 发现爆款（C3 0.4.32）：多源热点流 + 规则信号分 + 同现聚合。
 *
 * 设计口径（如实）：
 * - 数据 = 公开榜单与订阅流的「可见计数快照」，不是第三方数据，没有保密条款问题；
 * - 信号分是规则统计（透明公式，见 scoreOf），样本量 = 每源前 N 条，小样本不下结论；
 * - 多源同现：相近标题出现在 ≥2 个源时打「同现」标记并加分——跨平台都在讲的事更值得看；
 * - 单源失败不影响其它源，错误如实带回。
 * 存储按 URL 幂等 upsert：times_seen 是「持续在榜」信号，比单次快照更硬。
 */
import { db, getSetting } from './db.js';
import { nowStamp } from './time.js';
import { log } from './logger.js';
import { externalFetch } from './net.js';
import { fetchBilibiliBoard, BILIBILI_BOARDS } from './bilibili.js';
import { parseFeed } from './intel.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';

/** 辅助订阅流（AI 赛道向）：B 站是主战场，RSS 做跨源同现的参照系。 */
const RSS_SOURCES = [
  { id: 'rss-sspai', label: '少数派', url: 'https://sspai.com/feed' },
  { id: 'rss-openai', label: 'OpenAI News', url: 'https://openai.com/news/rss.xml' },
  { id: 'rss-google-ai', label: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/' }
];

export function discoverSources() {
  return [
    ...BILIBILI_BOARDS.map(b => ({ id: b.id, label: b.label, platform: 'bilibili', kind: 'board' })),
    ...RSS_SOURCES.map(r => ({ id: r.id, label: r.label, platform: 'web', kind: 'rss' }))
  ];
}

/* ---------- 赛道相关度（0.4.41）----------
   路线图 C3 写了「按 AI 赛道筛」，此前没有实现：B 站全站热门按信号分排在最前，对 AI 博主是噪音。
   相关度是纯规则，三条：① 来源本身就是 AI 行业订阅流 → 赛道内；② 标题命中噪音词 → 赛道外；
   ③ 标题命中赛道关键词 → 赛道内。两张词表都能在设置里改。
   不相关的内容不是「不火」，只是不属于这个赛道——看板默认只看赛道内，可切到全部。 */
const TRACK_SOURCES = new Set(['rss-openai', 'rss-google-ai']);
const DEFAULT_TRACK_KEYWORDS = [
  'AI', '人工智能', '大模型', 'LLM', 'AIGC', 'Agent', '智能体', 'GPT', 'ChatGPT', 'OpenAI', 'Gemini', 'Claude',
  'DeepSeek', 'Kimi', '豆包', '通义', '文心', 'Copilot', 'Cursor', '机器学习', '深度学习', '算力', '芯片',
  '提示词', '数字人', '具身智能', '机器人'
];
/* 噪音词默认表：只收「AI + 娱乐形态」的复合写法，不收「动画」「游戏」这种裸词——
   裸词会把「AI 动画工具盘点」「AI 游戏行业」这类正经行业题一起误杀。
   表是按 2026-12-10 的榜单快照定的，样本不大；不合口味就在设置里改。 */
const DEFAULT_NOISE_KEYWORDS = [
  'AI动画', 'AI动漫', 'AI漫剧', 'AI短剧', 'AI翻唱', 'AI影视', 'AI制作人', '全民制作人', '全民AI制作人',
  'AI微电影', 'AI电影', 'AI歌曲', 'AI音乐', 'AI舞蹈', 'AI写真'
];

let trackCache = { key: null, list: [] };
let noiseCache = { key: null, list: [] };

/** 切分设置里的词表：换行或逗号分隔。空串 = 用默认词表。 */
function wordList(raw, fallback) {
  const key = String(raw || '').trim();
  return key ? [...new Set(key.split(/[\n\r,，、;；]+/).map(s => s.trim()).filter(Boolean))] : fallback;
}

/** 赛道关键词：设置项 discover.track_keywords 优先，没配用默认的 AI 赛道词表。
    英文词按整词匹配（避免 AI 命中 said / email 里的 ai），中文词直接包含。 */
export function trackKeywords() {
  const key = String(getSetting('discover.track_keywords', '') || '').trim();
  if (trackCache.key !== key) {
    trackCache = {
      key,
      list: wordList(key, DEFAULT_TRACK_KEYWORDS).map(word => ({ word, re: /^[a-z0-9]+$/i.test(word) ? new RegExp(`(^|[^a-z0-9])${word}(?![a-z0-9])`, 'i') : null }))
    };
  }
  return trackCache.list;
}

/** 噪音词：标题命中就判为赛道外，哪怕同时命中赛道关键词。B 站的 AI 动画 / AI 翻唱 / 全民 AI 制作人
    这类娱乐内容标题里都有「AI」，对写行业的人是噪音（0.4.41 实测：赛道内前四条全是这种）。
    设置项 discover.noise_keywords 优先，空串用默认表；不分大小写、按子串匹配。 */
export function noiseKeywords() {
  const key = String(getSetting('discover.noise_keywords', '') || '').trim().toLowerCase();
  if (noiseCache.key !== key) noiseCache = { key, list: wordList(key, DEFAULT_NOISE_KEYWORDS).map(w => w.toLowerCase()) };
  return noiseCache.list;
}

export function trackRelevance(item) {
  if (TRACK_SOURCES.has(item.source)) return { relevant: 1, matched: ['AI 订阅流'] }; // 行业订阅流本身就是赛道，不做噪音过滤
  const title = String(item.title || '');
  if (noiseKeywords().some(w => title.toLowerCase().includes(w))) return { relevant: 0, matched: [] };
  const matched = trackKeywords().filter(k => (k.re ? k.re.test(title) : title.includes(k.word))).map(k => k.word);
  return { relevant: matched.length ? 1 : 0, matched };
}

/** 用当前词表重算全部条目的赛道相关度：刷新后、改词表后、启动时各跑一次（几百条，瞬间完成）。
    信号分顺带按当前时间重算——新近度会衰减，也顺手修正 0.4.41 之前订阅流条目一律 0 分的旧账。 */
export function backfillTrack() {
  const rows = db.prepare('SELECT id, source, title, relevant, matched, score, metrics_json FROM discover_items').all();
  const up = db.prepare('UPDATE discover_items SET relevant = ?, matched = ?, score = ? WHERE id = ?');
  let changed = 0;
  for (const r of rows) {
    const rel = trackRelevance(r);
    const matched = JSON.stringify(rel.matched);
    const score = scoreOf({ metrics: r.metrics_json ? JSON.parse(r.metrics_json) : {} });
    if (r.relevant !== rel.relevant || r.matched !== matched || r.score !== score) {
      up.run(rel.relevant, matched, score, r.id);
      changed += 1;
    }
  }
  return changed;
}

export function discoverCounts() {
  const c = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(relevant), 0) AS relevant, MAX(last_seen_at) AS last_seen_at FROM discover_items').get();
  return { total: c.total, relevant: c.relevant, last_seen_at: c.last_seen_at || '' };
}

/** 发布时间解析：B 站给的是本地「YYYY-MM-DD HH:MM」（无时区），订阅流给的是标准格式
    （「Wed, 09 Dec 2026 18:00:00 GMT」）。0.4.41 之前只按 B 站那种格式解析，订阅流条目一律解析失败
    → 新近度记 0 分，看板上永远沉底——「订阅流按新近度计分、封顶 60」从没生效过。 */
function parsePub(raw) {
  const s = String(raw || '');
  if (!s) return NaN;
  const direct = Date.parse(s);
  return Number.isFinite(direct) ? direct : Date.parse(s.replace(' ', 'T'));
}

/** 透明公式：互动率 60 分封顶（赞+评+转/播放，5% 满分）+ 新近度 40 分（7 天半衰）。
    无播放计数的源（RSS）只有新近度，封顶 60。0-100，纯规则统计、可复算。 */
export function scoreOf(item) {
  const m = item.metrics || {};
  const pub = m.pubdate ? parsePub(m.pubdate) : NaN;
  const ageDays = Number.isFinite(pub) ? Math.max(0, (Date.now() - pub) / 86400000) : null;
  const fresh = ageDays == null ? 0 : 40 * Math.exp(-ageDays / 7);
  const plays = Number(m.plays) || 0;
  if (plays > 0) {
    const eng = ((Number(m.likes) || 0) + (Number(m.comments) || 0) + (Number(m.shares) || 0)) / plays;
    return Math.round(60 * Math.min(1, eng / 0.05) + fresh);
  }
  return Math.round(Math.min(60, fresh * 1.5));
}

async function fetchRss(source) {
  const meta = RSS_SOURCES.find(r => r.id === source);
  const res = await externalFetch(meta.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
  const xml = await res.text();
  const items = parseFeed(xml, 15).map(e => ({
    platform: 'web',
    source: meta.id,
    title: e.title,
    url: e.url,
    author: meta.label,
    metrics: { pubdate: e.publishedAt || null }
  }));
  return { source: meta.id, label: meta.label, items };
}

/** 拉全部/指定源 → 归一化 → 幂等入库（times_seen 累加）→ 返回聚合结果。 */
export async function refreshDiscover(requested) {
  const wanted = Array.isArray(requested) && requested.length
    ? discoverSources().filter(s => requested.includes(s.id))
    : discoverSources();
  const errors = [];
  let imported = 0;
  for (const s of wanted) {
    try {
      const out = s.kind === 'board' ? await fetchBilibiliBoard(s.id) : await fetchRss(s.id);
      for (const item of out.items) { upsertDiscover(item); imported += 1; }
    } catch (err) {
      errors.push({ source: s.id, error: String(err.message || err).slice(0, 160) });
      log.warn('discover source failed', { source: s.id, error: err.message });
    }
  }
  // 刷新完用当前关键词把全部条目的赛道相关度重算一遍，候选只取赛道内的
  backfillTrack();
  const top = listDiscover({ limit: 40, track: true });
  return { imported, errors, sources: wanted.map(s => s.id), items: top };
}

export function upsertDiscover(item) {
  const score = scoreOf(item);
  const rel = trackRelevance(item);
  const matched = JSON.stringify(rel.matched);
  const exists = db.prepare('SELECT id, times_seen FROM discover_items WHERE url = ?').get(item.url);
  if (exists) {
    db.prepare(`UPDATE discover_items SET title = ?, author = ?, metrics_json = ?, score = ?, relevant = ?, matched = ?,
                times_seen = times_seen + 1, last_seen_at = ? WHERE id = ?`)
      .run(item.title, item.author || '', JSON.stringify(item.metrics || {}), score, rel.relevant, matched, nowStamp(), exists.id);
    return { id: exists.id, created: false };
  }
  const info = db.prepare(`INSERT INTO discover_items (platform, source, title, url, author, metrics_json, score, relevant, matched)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(item.platform, item.source, item.title, item.url, item.author || '', JSON.stringify(item.metrics || {}), score, rel.relevant, matched);
  return { id: Number(info.lastInsertRowid), created: true };
}

/** 两条标题算不算「同一件事」：前 24 字相同，或一方包含另一方（都要长于 8 字）。看板同现标记与每日候选聚方向共用。 */
export function similarTitles(a, b) {
  const na = String(a).slice(0, 24), nb = String(b).slice(0, 24);
  return na === nb || (na.length > 8 && nb.length > 8 && (na.includes(nb) || nb.includes(na)));
}

/** track=true 只取赛道内的条目（看板默认）；同现聚合在返回的这批行之间互相标注（内存态，看板展示用）。 */
export function listDiscover({ limit = 30, source = '', sort = 'score', track = false } = {}) {
  const order = sort === 'recent' ? 'last_seen_at DESC, score DESC' : 'score DESC, times_seen DESC';
  const where = [];
  const params = [];
  if (source) { where.push('source = ?'); params.push(source); }
  if (track) where.push('relevant = 1');
  const rows = db.prepare(`SELECT * FROM discover_items ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`)
    .all(...params, limit);
  for (const r of rows) {
    r.metrics = r.metrics_json ? JSON.parse(r.metrics_json) : {};
    r.matched = r.matched ? JSON.parse(r.matched) : [];
    const twins = rows.filter(x => x.id !== r.id && x.platform !== r.platform && similarTitles(x.title, r.title));
    if (twins.length) r.cross_source = [...new Set(twins.map(x => x.source))];
  }
  return rows;
}

/** 第三方/手工榜单导入：JSON 行数组（title/url 必填），按 URL 幂等入库，标 source=rank-file。 */
export function importRankItems(items = []) {
  let added = 0, updated = 0, skipped = 0;
  for (const it of (Array.isArray(items) ? items : [])) {
    const title = String(it?.title || '').trim();
    const url = String(it?.url || '').trim();
    if (!title || !/^https?:\/\//.test(url)) { skipped += 1; continue; }
    const item = {
      platform: String(it.platform || 'rank-file'),
      source: 'rank-file',
      title, url,
      author: String(it.author || '').trim(),
      metrics: it.metrics && typeof it.metrics === 'object' ? it.metrics : {}
    };
    const r = upsertDiscover(item);
    r.created ? added += 1 : updated += 1;
  }
  return { added, updated, skipped };
}
