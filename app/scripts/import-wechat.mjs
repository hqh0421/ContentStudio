import fs from 'node:fs';
import path from 'node:path';
import { db, transaction, setSetting, DATA_DIR } from '../lib/db.js';
import { parseCsv, discoverSources, DEFAULT_SOURCE_DIR } from '../lib/metrics-csv.js';

// 历史文章档案根目录（wx公众号/文章/…）。WECHAT_SOURCE 可覆盖；
// 2026-12-10 起默认不再指向网盘地址——档案在别的机器/目录时用 env 指定
const BASE = process.env.WECHAT_SOURCE || path.join(DATA_DIR, 'archive');
const WX = path.join(BASE, 'wx公众号');
const ARTICLE_DIR = path.join(WX, '文章');
const OPS = path.join(WX, '运营');
const MEDIA_ROOT = path.join(DATA_DIR, 'media');

/* CSV 解析与数据源发现统一走 lib/metrics-csv.js；每类文件自动取最新导出。 */
const CSV_FILES = new Map(discoverSources(DEFAULT_SOURCE_DIR).map(s => [s.key, s.file]));
const csvRows = key => {
  const file = CSV_FILES.get(key);
  return file ? parseCsv(fs.readFileSync(file, 'utf8')) : [];
};

/**
 * 构建期标题归一：写进 articles.title_norm（UNIQUE 主键），必须保持历史稳定，
 * 因此不直接复用运行时的 content.normTitle（后者多归一「」），否则全量重导会撞主键。
 * 运行时按标题匹配走内存里的 normTitle，不依赖这一列。
 */
function norm(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/[*~`#|]/g, '')
    .replace(/[“”"'‘’「」：:，,。.、；;！!？?（）()《》〈〉【】\[\]\-—–_\s]/g, '')
    .toLowerCase();
}

function stripMd(s) {
  return String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDate(text) {
  if (!text) return null;
  const s = String(text);
  const full = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (full) return `${full[1]}-${String(full[2]).padStart(2, '0')}-${String(full[3]).padStart(2, '0')}`;
  const stamped = s.match(/(\d{1,2})-(\d{1,2})(?:\s+\d{1,2}:\d{2})?\s*(?:发表|发布|定时|成稿|修订)/);
  if (stamped) {
    const m = Number(stamped[1]), d = Number(stamped[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const md = s.match(/(?:^|[（(、\s])(\d{1,2})-(\d{1,2})(?=\s|[）)、，,;；（(]|$)/);
  if (md) {
    const m = Number(md[1]), d = Number(md[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `2026-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return null;
}

function readIndex() {
  const file = path.join(OPS, '已发文章索引.md');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map(s => s.trim());
    const no = Number(cells[0]);
    let title = (cells[1] || '').replace(/~~/g, '').replace(/\*\*/g, '').trim();
    if (!title) continue;
    const typeCell = cells[2] || '';
    const hook = cells[3] || '';
    const note = cells[4] || '';
    out.push({ no, title, type: stripMd(typeCell).slice(0, 40), hook, note });
  }
  return out;
}

function readWeek() {
  const file = path.join(OPS, '周复盘表.md');
  if (!fs.existsSync(file)) return new Map();
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const map = new Map();
  for (const line of lines) {
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map(s => s.trim());
    const no = Number(cells[0]);
    if (!no) continue;
    const date = parseDate(cells[2]);
    const reads = Number(String(cells[4] || '').replace(/[^\d]/g, '')) || null;
    map.set(no, { date, reads, type: cells[3] || '', note: cells[5] || '' });
  }
  return map;
}

function collectMarkdown(dir) {
  const list = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (f.toLowerCase().endsWith('.md')) {
        let title = path.basename(f, '.md');
        try {
          const head = fs.readFileSync(p, 'utf8').slice(0, 3000);
          const m = head.match(/^#\s+(.+)$/m);
          if (m) title = m[1].trim();
        } catch { /* keep filename */ }
        list.push({ path: p, title, norm: norm(title), dir: path.dirname(p) });
      }
    }
  };
  walk(dir);
  return list;
}

function buildLookup(mdList) {
  const exact = new Map();
  for (const m of mdList) if (!exact.has(m.norm)) exact.set(m.norm, m);
  return exact;
}

function findMarkdown(title, exact, mdList, no) {
  const n = norm(title);
  if (exact.has(n)) return exact.get(n);
  const base = n.replace(/（.*$/, '').replace(/\(.*$/, '');
  for (const m of mdList) {
    if (m.norm === base) return m;
  }
  if (no) {
    const dirHit = mdList.filter(m => new RegExp(`(^|[\\\\/])${no}、`).test(m.path));
    if (dirHit.length === 1) return dirHit[0];
    if (dirHit.length > 1) {
      dirHit.sort((a, b) => commonPrefix(b.norm, n) - commonPrefix(a.norm, n));
      return dirHit[0];
    }
  }
  let best = null, bestScore = 0;
  for (const m of mdList) {
    const score = commonPrefix(m.norm, n);
    if (score > bestScore) { bestScore = score; best = m; }
  }
  return bestScore >= 8 ? best : null;
}

function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function pickNumber(...vals) {
  for (const v of vals) {
    if (v === null || v === undefined || v === '') continue;
    const n = Number(String(v).replace(/[^\d.-]/g, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return null;
}

function copyMedia(articleId, dir, markdown) {
  const outDir = path.join(MEDIA_ROOT, String(articleId));
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  let coverPath = null;
  if (dir && fs.existsSync(dir)) {
    const files = fs.readdirSync(dir);
    const cover = files.find(f => /封面/.test(f) && /\.(png|jpe?g|webp)$/i.test(f));
    if (cover) {
      const ext = path.extname(cover).toLowerCase();
      fs.copyFileSync(path.join(dir, cover), path.join(outDir, 'cover' + ext));
      coverPath = `/media/${articleId}/cover${ext}`;
    }
  }
  let md = String(markdown || '');
  if (dir && md) {
    const refs = new Set();
    const re = /!\[[^\]]*\]\(([^)\s]+)/g;
    let m;
    while ((m = re.exec(md))) {
      const raw = m[1].replace(/^<|>$/g, '');
      if (/^https?:|^data:/.test(raw)) continue;
      let name = raw.split('/').pop();
      try { name = decodeURIComponent(name); } catch { /* ignore */ }
      if (name) refs.add(name);
    }
    for (const name of refs) {
      const src = path.join(dir, name);
      if (!fs.existsSync(src)) continue;
      const safeName = path.basename(name);
      fs.copyFileSync(src, path.join(outDir, safeName));
      md = md.split(name).join(safeName);
      md = md.split(encodeURIComponent(name)).join(safeName);
    }
  }
  return { md, coverPath };
}

function sectionFor(type) {
  const t = String(type || '');
  if (/案例|实录|手记/.test(t)) return 'F';
  if (/方法|架构|成本|提示词|评估/.test(t)) return 'C';
  if (/观点|组织/.test(t)) return 'D';
  if (/热点|快评|资讯|政策/.test(t)) return 'B';
  return 'B';
}

function upsertArticle(rec) {
  const existing = db.prepare('SELECT id, source FROM articles WHERE title_norm = ?').get(rec.titleNorm);
  if (existing) {
    if (existing.source === 'wechat-import') {
      // 指标列用 COALESCE 保护：数据源（文章累计等）只覆盖近期文章，
      // 缺数时保留库内已有值，绝不能把老文章的累计阅读抹成 NULL（0.4.7 修复的覆盖率回退根因）。
      db.prepare(`UPDATE articles SET no=?, title=?, platform=?, status=?, published_at=?, type=?, topic=?, industry=?,
        summary=?, content_md=?, reads=COALESCE(?, reads), shares=COALESCE(?, shares),
        follows=COALESCE(?, follows), favorites=COALESCE(?, favorites), msgid=?, source='wechat-import',
        updated_at=datetime('now','localtime') WHERE id=?`)
        .run(rec.no, rec.title, 'wechat', rec.status, rec.publishedAt, rec.type, rec.topic, rec.industry,
          rec.summary, rec.contentMd, rec.reads, rec.shares, rec.follows, rec.favorites, rec.msgid, existing.id);
    }
    return { id: existing.id, created: false };
  }
  const info = db.prepare(`INSERT INTO articles(no,title,title_norm,platform,status,published_at,type,topic,industry,
      summary,content_md,reads,shares,follows,favorites,msgid,source)
      VALUES(?,?,?,'wechat',?,?,?,?,?,?,?,?,?,?,?,?,'wechat-import')`)
    .run(rec.no, rec.title, rec.titleNorm, rec.status, rec.publishedAt, rec.type, rec.topic, rec.industry,
      rec.summary, rec.contentMd, rec.reads, rec.shares, rec.follows, rec.favorites, rec.msgid);
  return { id: Number(info.lastInsertRowid), created: true };
}

/* ---------- load sources ---------- */
const indexRows = readIndex();
const week = readWeek();
const mdList = collectMarkdown(ARTICLE_DIR);
const exact = buildLookup(mdList);

const allPath = path.join(BASE, '运营脚本/all_articles.json');
const all = fs.existsSync(allPath) ? JSON.parse(fs.readFileSync(allPath, 'utf8')).articles || [] : [];
const allByTitle = new Map(all.map(a => [norm(a.title), a]));

const cumulative = new Map();
const detail = new Map();
for (const r of csvRows('cumulative')) cumulative.set(norm(r['标题']), r);
for (const r of csvRows('daily')) {
  const k = norm(r['标题']);
  const prev = detail.get(k) || {};
  const reads = Number(String(r['阅读次数'] || '').replace(/[^\d]/g, '')) || 0;
  if (!prev.reads || reads > prev.reads) detail.set(k, { ...r, reads });
}

const report = {
  generated_at: new Date().toISOString(),
  source: BASE,
  counts: { index: indexRows.length, week: week.size, markdown: mdList.length, all_articles: all.length },
  articles: 0, withContent: 0, withMetrics: 0, covers: 0,
  missing: { content: [], date: [], metrics: [] },
  conflicts: []
};

const todayStr = new Date().toISOString().slice(0, 10);

transaction(() => {
  for (const row of indexRows) {
    const md = findMarkdown(row.title, exact, mdList, row.no);
    const w = week.get(row.no);
    const a = allByTitle.get(norm(row.title));
    const cum = cumulative.get(norm(row.title));
    const det = detail.get(norm(row.title));

    const publishedAt = w?.date || parseDate(row.note) || parseDate(a?.date || '') || null;
    const note = `${row.note} ${w?.note || ''}`;
    // 状态判定原则（ADR-8 微信优先，用户 2026-11-17 强调）：
    // 「草稿/发表」不靠本地索引备注文字猜——「已推草稿箱」这类工作状态曾被误判为 draft（#67）。
    // 有发表日期 = published；未来日期 = scheduled；下架 = archived。
    // 是否真正发表，以微信已发清单为准（同步任务 runWechatArticleSync 会校正状态）。
    let status = 'published';
    if (/下架/.test(row.title + note)) status = 'archived';
    else if (publishedAt && publishedAt > todayStr) status = 'scheduled';

    const reads = pickNumber(a?.reads, cum?.['阅读次数'], cum?.['阅读人数'], det?.reads, w?.reads);
    const shares = pickNumber(a?.shares, cum?.['分享次数'], det?.['分享次数']);
    const follows = pickNumber(a?.follows);
    const favorites = pickNumber(cum?.['收藏次数'], det?.['收藏次数']);
    const msgid = det?.msgid || cum?.msgid || (row.note.match(/msgid\s*`?([\w-]+)`?/) || [])[1] || null;

    let contentMd = md ? fs.readFileSync(md.path, 'utf8') : '';
    let summary = stripMd(contentMd);
    if (summary.startsWith(row.title)) summary = summary.slice(row.title.length).replace(/^[\s：:，,。.\-—]+/, '');
    summary = summary.slice(0, 150);
    const typeShort = String(a?.type || row.type || w?.type || '').split(/[（(]/)[0].trim().slice(0, 14);

    const rec = {
      no: row.no,
      title: row.title,
      titleNorm: norm(row.title),
      status,
      publishedAt,
      type: typeShort,
      topic: a?.topic || '',
      industry: a?.industry || '',
      summary,
      contentMd,
      reads,
      shares,
      follows,
      favorites,
      msgid
    };
    const saved = upsertArticle(rec);
    if (md) {
      const media = copyMedia(saved.id, md.dir, contentMd);
      db.prepare(`UPDATE articles SET content_md=?, cover_path=?, media_dir=? WHERE id=?`)
        .run(media.md, media.coverPath, String(saved.id), saved.id);
      rec.contentMd = media.md;
      if (media.coverPath) report.covers++;
    }
    report.articles++;
    if (contentMd) report.withContent++;
    if (reads != null) report.withMetrics++;
    if (!md) report.missing.content.push(`${row.no}. ${row.title}`);
    if (!publishedAt) report.missing.date.push(`${row.no}. ${row.title}`);
    if (reads == null) report.missing.metrics.push(`${row.no}. ${row.title}`);
  }

  /* CSV 明细：与 lib/metrics-csv.js 共用同一批解析结果，字段口径保持一致 */
  for (const r of csvRows('daily')) {
    db.prepare(`INSERT INTO metrics_daily(date,msgid,title,reads_people,reads,shares_people,shares,favorites,delivered)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(date,msgid) DO UPDATE SET title=excluded.title, reads_people=excluded.reads_people,
      reads=excluded.reads, shares_people=excluded.shares_people, shares=excluded.shares,
      favorites=excluded.favorites, delivered=excluded.delivered`)
      .run(r['日期'], r['msgid'], r['标题'], Number(r['阅读人数']) || null, Number(r['阅读次数']) || null,
        Number(r['分享人数']) || null, Number(r['分享次数']) || null, Number(r['收藏次数']) || null, Number(r['送达人数']) || null);
  }
  for (const r of csvRows('overview')) {
    db.prepare(`INSERT INTO metrics_overview(date,follows,unfollows,net_follows,cumulative_follows,
      reads_people,reads,shares_people,shares) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(date) DO UPDATE SET follows=excluded.follows, unfollows=excluded.unfollows,
      net_follows=excluded.net_follows, cumulative_follows=excluded.cumulative_follows,
      reads_people=excluded.reads_people, reads=excluded.reads,
      shares_people=excluded.shares_people, shares=excluded.shares`)
      .run(r['日期'], Number(r['新增关注']) || null, Number(r['取消关注']) || null, Number(r['净增关注']) || null,
        Number(r['累计关注']) || null, Number(r['阅读人数']) || null, Number(r['阅读次数']) || null,
        Number(r['分享人数']) || null, Number(r['分享次数']) || null);
  }
  for (const r of csvRows('readSources')) {
    db.prepare(`INSERT INTO read_sources(period_start,period_end,scene,reads,shares) VALUES(?,?,?,?,?)
      ON CONFLICT(period_start,period_end,scene) DO UPDATE SET reads=excluded.reads, shares=excluded.shares`)
      .run(r['统计起'], r['统计止'], r['场景'], Number(r['阅读人数']) || null, Number(r['分享人数']) || null);
  }
  for (const r of csvRows('followSources')) {
    db.prepare(`INSERT INTO follower_sources(date,code,source,follows,unfollows) VALUES(?,?,?,?,?)
      ON CONFLICT(date,code) DO UPDATE SET follows=excluded.follows, unfollows=excluded.unfollows`)
      .run(r['日期'], r['来源码'], r['来源'], Number(r['新增关注']) || null, Number(r['取消关注']) || null);
  }

  /* 选题种子：从真实高阅读文章提炼复盘候选 */
  const topicCount = db.prepare('SELECT COUNT(*) AS n FROM topics').get().n;
  if (!topicCount) {
    const top = db.prepare(`SELECT id,title,topic,type,reads FROM articles
      WHERE status='published' AND reads IS NOT NULL ORDER BY reads DESC LIMIT 6`).all();
    for (const a of top) {
      db.prepare(`INSERT INTO topics(section,title,angle,status,refs_json,five_dim_json,risk,source_article_id)
        VALUES(?,?,?,'undecided',?,?,?,?)`)
        .run(sectionFor(a.type), (a.topic || a.title).slice(0, 30), `复盘候选 · 已发文章阅读 ${a.reads}`,
          JSON.stringify([a.id]), JSON.stringify([4, 4, 4, 4, 3]), '复用前先换壳，避免同质化', a.id);
    }
  }

  setSetting('last_import_at', new Date().toISOString().slice(0, 19).replace('T', ' '));
  const dates = indexRows.map(r => week.get(r.no)?.date || parseDate(r.note)).filter(Boolean).sort();
  if (dates.length) setSetting('source_range', `${dates[0]} ~ ${dates[dates.length - 1]}`);
});

fs.writeFileSync(path.join(DATA_DIR, 'import-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log('IMPORT OK');
console.log(JSON.stringify(report.counts));
console.log(`articles=${report.articles} content=${report.withContent} metrics=${report.withMetrics} covers=${report.covers}`);
console.log(`missing content=${report.missing.content.length} date=${report.missing.date.length} metrics=${report.missing.metrics.length}`);
console.log(`report: ${path.join(DATA_DIR, 'import-report.json')}`);
db.close();
