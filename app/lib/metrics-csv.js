/**
 * 公众号后台导出 CSV 的唯一解析 / 入库入口。
 *
 * 背景：该 AppID 的 datacube 数据接口返回 48001（未授权），草稿箱与素材接口正常。
 * 因此运营数据以「后台导出 CSV」为权威来源：导入脚本、REST 接口、一键流水线
 * 的拉数据步骤全部复用本模块，不再各自写第二份 CSV 解析与写库逻辑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, setSetting } from './db.js';
import { normTitle } from './content.js';
import { CSV_FILES, discoverSources } from './csv-sources.js';

export { discoverSources } from './csv-sources.js';

/** 容器内数据卷中的固定投放目录，宿主机把最新导出复制进来即可。 */
export const IMPORT_DIR = path.join(DATA_DIR, 'import');
/** 宿主机上后台导出的原始目录（仅宿主机脚本使用，容器内不存在）。 */
export const DEFAULT_SOURCE_DIR = process.env.WECHAT_CSV_DIR ||
  'D:/千智启源/BaiduSyncdisk/千智启源/自媒体运营/wx公众号/运营/数据';

/** 支持带引号、逗号、BOM 的 CSV；import-wechat.mjs 也引用这一份。 */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); field = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else if (c !== '\r') field += c;
  }
  row.push(field);
  if (row.some(x => x !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export function normDate(s) {
  const m = String(s || '').match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

function num(v) {
  const s = String(v ?? '').replace(/[^\d.-]/g, '');
  return s === '' ? null : Number(s);
}

function pick(...vals) {
  for (const v of vals) { const n = num(v); if (n != null) return n; }
  return null;
}

function articleIndex() {
  const rows = db.prepare(`SELECT id,title,title_norm,msgid,published_at,reads,shares,favorites FROM articles`).all();
  const byTitle = new Map();
  const byMsgid = new Map();
  for (const r of rows) {
    const k = normTitle(r.title);
    if (k) byTitle.set(k, r);
    if (r.msgid) byMsgid.set(String(r.msgid), r);
  }
  return { byTitle, byMsgid };
}

function matchArticle(idx, row) {
  const byId = row.msgid ? idx.byMsgid.get(String(row.msgid)) : null;
  if (byId) return byId;
  const key = normTitle(row['标题'] || '');
  if (key && idx.byTitle.has(key)) return idx.byTitle.get(key);
  // 后台导出偶尔在标题前后带全角括号或截断，退一步用前 12 字前缀匹配
  if (key.length >= 12) {
    for (const [k, v] of idx.byTitle) if (k.startsWith(key.slice(0, 12))) return v;
  }
  return null;
}

/**
 * 把解析好的六类 CSV 写回库。
 * 默认只填补空缺（reads IS NULL），不覆盖已有指标，避免新旧口径混用把历史数字改小。
 */
export function importMetrics({ root = IMPORT_DIR, dryRun = false, overwrite = false, texts = null } = {}) {
  const sources = texts
    ? texts.map(t => {
        const spec = CSV_FILES.find(f => t.name === f.name || t.name.startsWith(f.name.replace('.csv', '')));
        return spec ? { ...spec, file: `上传:${t.name}`, text: t.text, mtime: new Date().toISOString(), bytes: t.text.length } : null;
      }).filter(Boolean)
    : discoverSources(root);
  const read = key => {
    const s = sources.find(x => x.key === key);
    if (!s) return [];
    const text = s.text ?? fs.readFileSync(s.file, 'utf8');
    return parseCsv(text);
  };

  const data = {
    publish: read('publish'), cumulative: read('cumulative'), daily: read('daily'),
    overview: read('overview'), readSources: read('readSources'), followSources: read('followSources')
  };
  const idx = articleIndex();
  const stats = {
    root: texts ? '前端上传' : root, dryRun, overwrite,
    files: sources.map(s => ({ key: s.key, label: s.label, file: s.file, mtime: s.mtime, rows: data[s.key].length })),
    articles: { matched: 0, filled: 0, overwritten: 0, msgidFilled: 0, dateFilled: 0 },
    daily: { rows: data.daily.length },
    overview: { rows: data.overview.length },
    readSources: { rows: data.readSources.length },
    followSources: { rows: data.followSources.length },
    samples: []
  };

  /* 发表记录：补 msgid 与发表日期，不动状态 */
  const pubPatches = [];
  for (const r of data.publish) {
    const a = matchArticle(idx, r);
    if (!a) continue;
    const date = normDate(r['发表日期']);
    const msgid = String(r.msgid || '').trim();
    const patch = { id: a.id };
    if (!a.msgid && msgid) { patch.msgid = msgid; stats.articles.msgidFilled++; }
    if (!a.published_at && date) { patch.published_at = date; stats.articles.dateFilled++; }
    if (patch.msgid || patch.published_at) pubPatches.push(patch);
  }

  /* 文章累计：按 msgid / 标题匹配，默认只填空缺 */
  const metricPatches = [];
  for (const r of data.cumulative) {
    const a = matchArticle(idx, r);
    if (!a) continue;
    stats.articles.matched++;
    const reads = pick(r['阅读次数'], r['阅读人数']);
    if (reads == null) continue;
    if (a.reads != null && !overwrite) continue;
    if (a.reads != null) stats.articles.overwritten++; else stats.articles.filled++;
    metricPatches.push({
      id: a.id, reads,
      shares: pick(r['分享次数'], r['分享人数']),
      favorites: pick(r['收藏次数']),
      msgid: String(r.msgid || '') || null,
      title: String(r['标题'] || a.title)
    });
    if (stats.samples.length < 5) stats.samples.push(`#${a.id} ${String(r['标题'] || a.title).slice(0, 22)} 阅读 ${reads}`);
  }

  if (!dryRun) {
    const updPub = db.prepare(`UPDATE articles SET msgid=COALESCE(?,msgid), published_at=COALESCE(?,published_at),
        updated_at=datetime('now','localtime') WHERE id=?`);
    const updMetric = db.prepare(`UPDATE articles SET reads=?, shares=?, favorites=?,
        msgid=COALESCE(?,msgid), updated_at=datetime('now','localtime') WHERE id=?`);
    const updDaily = db.prepare(`INSERT INTO metrics_daily(date,msgid,title,reads_people,reads,shares_people,shares,favorites,delivered)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(date,msgid) DO UPDATE SET
        title=excluded.title, reads_people=excluded.reads_people, reads=excluded.reads,
        shares_people=excluded.shares_people, shares=excluded.shares,
        favorites=excluded.favorites, delivered=excluded.delivered`);
    const updOverview = db.prepare(`INSERT INTO metrics_overview(date,follows,unfollows,net_follows,cumulative_follows,
        reads_people,reads,shares_people,shares) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(date) DO UPDATE SET follows=excluded.follows, unfollows=excluded.unfollows,
        net_follows=excluded.net_follows, cumulative_follows=excluded.cumulative_follows,
        reads_people=excluded.reads_people, reads=excluded.reads,
        shares_people=excluded.shares_people, shares=excluded.shares`);
    const updRead = db.prepare(`INSERT INTO read_sources(period_start,period_end,scene,reads,shares)
        VALUES(?,?,?,?,?) ON CONFLICT(period_start,period_end,scene) DO UPDATE SET
        reads=excluded.reads, shares=excluded.shares`);
    const updFollow = db.prepare(`INSERT INTO follower_sources(date,code,source,follows,unfollows)
        VALUES(?,?,?,?,?) ON CONFLICT(date,code) DO UPDATE SET
        follows=excluded.follows, unfollows=excluded.unfollows`);

    db.exec('BEGIN');
    try {
      for (const p of pubPatches) updPub.run(p.msgid || null, p.published_at || null, p.id);
      for (const p of metricPatches) updMetric.run(p.reads, p.shares, p.favorites, p.msgid, p.id);
      for (const r of data.daily) {
        updDaily.run(normDate(r['日期']), String(r.msgid || ''), String(r['标题'] || ''),
          num(r['阅读人数']), num(r['阅读次数']), num(r['分享人数']), num(r['分享次数']),
          num(r['收藏次数']), num(r['送达人数']));
      }
      for (const r of data.overview) {
        const d = normDate(r['日期']);
        if (!d) continue;
        updOverview.run(d, num(r['新增关注']), num(r['取消关注']), num(r['净增关注']),
          num(r['累计关注']), num(r['阅读人数']), num(r['阅读次数']), num(r['分享人数']), num(r['分享次数']));
      }
      for (const r of data.readSources) {
        const s = normDate(r['统计起']), e = normDate(r['统计止']);
        if (!s || !e) continue;
        updRead.run(s, e, String(r['场景'] || ''), num(r['阅读人数']), num(r['分享人数']));
      }
      for (const r of data.followSources) {
        const d = normDate(r['日期']);
        if (!d) continue;
        updFollow.run(d, String(r['来源码'] || ''), String(r['来源'] || ''), num(r['新增关注']), num(r['取消关注']));
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }

    const latest = data.overview.map(r => normDate(r['日期'])).filter(Boolean).sort();
    db.prepare(`INSERT INTO wechat_sync_runs(kind,date_from,date_to,matched,updated,error)
                VALUES('csv-import',?,?,?,?,NULL)`)
      .run(latest[0] || '', latest[latest.length - 1] || '', stats.articles.matched, stats.articles.filled + stats.articles.overwritten);
    setSetting('last_csv_import_at', new Date().toISOString());
  }
  return stats;
}
