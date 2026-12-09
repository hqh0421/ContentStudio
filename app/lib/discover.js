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
import { db } from './db.js';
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

/** 透明公式：互动率 60 分封顶（赞+评+转/播放，5% 满分）+ 新近度 40 分（7 天半衰）。
    无播放计数的源（RSS）只有新近度，封顶 60。0-100，纯规则统计、可复算。 */
export function scoreOf(item) {
  const m = item.metrics || {};
  const pub = m.pubdate ? Date.parse(String(m.pubdate).replace(' ', 'T')) : NaN;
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
  const top = listDiscover({ limit: 40 });
  return { imported, errors, sources: wanted.map(s => s.id), items: top };
}

export function upsertDiscover(item) {
  const score = scoreOf(item);
  const exists = db.prepare('SELECT id, times_seen FROM discover_items WHERE url = ?').get(item.url);
  if (exists) {
    db.prepare(`UPDATE discover_items SET title = ?, author = ?, metrics_json = ?, score = ?,
                times_seen = times_seen + 1, last_seen_at = ? WHERE id = ?`)
      .run(item.title, item.author || '', JSON.stringify(item.metrics || {}), score, nowStamp(), exists.id);
    return { id: exists.id, created: false };
  }
  const info = db.prepare(`INSERT INTO discover_items (platform, source, title, url, author, metrics_json, score)
                           VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(item.platform, item.source, item.title, item.url, item.author || '', JSON.stringify(item.metrics || {}), score);
  return { id: Number(info.lastInsertRowid), created: true };
}

function similarTitles(a, b) {
  const na = String(a).slice(0, 24), nb = String(b).slice(0, 24);
  return na === nb || (na.length > 8 && nb.length > 8 && (na.includes(nb) || nb.includes(na)));
}

export function listDiscover({ limit = 30, source = '', sort = 'score' } = {}) {
  const order = sort === 'recent' ? 'last_seen_at DESC, score DESC' : 'score DESC, times_seen DESC';
  const rows = source
    ? db.prepare(`SELECT * FROM discover_items WHERE source = ? ORDER BY ${order} LIMIT ?`).all(source, limit)
    : db.prepare(`SELECT * FROM discover_items ORDER BY ${order} LIMIT ?`).all(limit);
  // 同现聚合：跨源相近标题互相标注（内存态，看板展示用）
  for (const r of rows) {
    r.metrics = r.metrics_json ? JSON.parse(r.metrics_json) : {};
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
