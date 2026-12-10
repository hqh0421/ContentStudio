/**
 * 公众号后台导出 CSV 的唯一解析 / 入库入口。
 *
 * 背景：该 AppID 的 datacube / freepublish / comment 数据接口均返回 48001（未授权），
 * 草稿箱与素材接口正常。因此运营数据以「后台导出 CSV」为权威来源：导入脚本、
 * REST 接口、发布记录拉取、单篇详情拉取、一键流水线的拉数据步骤全部复用本模块，
 * 不再各自写第二份 CSV 解析与写库逻辑。支持九类导出（见 csv-sources.js）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, setSetting } from './db.js';
import { normTitle } from './content.js';
import { nowStamp, localStamp } from './time.js';
import { CSV_FILES, discoverSources, parseCsv } from './csv-sources.js';

export { discoverSources, parseCsv } from './csv-sources.js';

/** 容器内数据卷中的固定投放目录，宿主机把最新导出复制进来即可。 */
export const IMPORT_DIR = path.join(DATA_DIR, 'import');
/** 宿主机上后台导出的原始目录（仅宿主机脚本使用，容器内不存在）。默认 = 项目内 csv 双写目录（2026-12-10 起不再引用网盘地址）。 */
export const DEFAULT_SOURCE_DIR = process.env.WECHAT_CSV_DIR || IMPORT_DIR;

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
  const rows = db.prepare(`SELECT id,title,title_norm,msgid,published_at,reads,shares,follows,favorites FROM articles`).all();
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
        return spec ? { ...spec, file: `上传:${t.name}`, text: t.text, mtime: localStamp(new Date()), bytes: t.text.length } : null;
      }).filter(Boolean)
    : discoverSources(root);
  const read = key => {
    const s = sources.find(x => x.key === key);
    if (!s) return [];
    const text = s.text ?? fs.readFileSync(s.file, 'utf8');
    return parseCsv(text);
  };

  const data = Object.fromEntries(CSV_FILES.map(f => [f.key, read(f.key)]));
  const idx = articleIndex();
  const stats = {
    root: texts ? '前端上传' : root, dryRun, overwrite,
    files: sources.map(s => ({ key: s.key, label: s.label, file: s.file, mtime: s.mtime, rows: data[s.key].length })),
    articles: { matched: 0, filled: 0, overwritten: 0, msgidFilled: 0, dateFilled: 0, filledFromConversions: 0 },
    daily: { rows: data.daily.length },
    overview: { rows: data.overview.length },
    readSources: { rows: data.readSources.length },
    followSources: { rows: data.followSources.length },
    publishRecords: { rows: data.publish.length, matched: 0, upserted: 0 },
    details: { rows: data.conversions.length, matched: 0, upserted: 0 },
    comments: { rows: data.comments.length, matched: 0, upserted: 0 },
    promotions: { rows: data.promotions.length, upserted: 0 },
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

  /* 发表记录：完整落后台记录表（含未匹配到本地文章的两条），并关联 article_id */
  const recordKey = r => String(r.msgid || '').trim() || `title:${normTitle(r['标题'] || '')}`;
  const publishRows = data.publish.map(r => {
    const a = matchArticle(idx, r);
    if (a) stats.publishRecords.matched++;
    return {
      msgid: recordKey(r), title: String(r['标题'] || ''),
      published_at: normDate(r['发表日期']), publish_type: String(r['发表类型'] || ''),
      article_id: a?.id ?? null, url: '', source: 'csv', pulled_at: nowStamp()
    };
  }).filter(r => r.msgid && r.msgid !== 'title:');
  stats.publishRecords.upserted = publishRows.length;

  /* 单篇详情：后台「文章转化」导出，含完读率、阅读时长、点赞在看、分享回流 */
  const detailRows = data.conversions.map(r => {
    const a = matchArticle(idx, r);
    if (a) stats.details.matched++;
    return {
      msgid: recordKey(r), article_id: a?.id ?? null, title: String(r['标题'] || ''),
      published_at: normDate(r['发表日期']), captured_at: String(r['抓取时间'] || ''),
      read_uv: num(r.read_uv), follow_after_read_uv: num(r.follow_after_read_uv),
      share_uv: num(r.share_uv), collection_uv: num(r.collection_uv),
      finished_read_ratio: num(r.finished_read_pv_ratio), avg_read_time: num(r.avg_article_read_time),
      like_cnt: num(r.like_cnt), zaikan_cnt: num(r.zaikan_cnt), comment_cnt: num(r.comment_cnt),
      listen_uv: num(r.listen_uv), st_send_uv: num(r.st_send_uv), st_read_pv: num(r.st_read_pv),
      st_fans_share_pv: num(r.st_fans_share_pv), st_all_share_pv: num(r.st_all_share_pv),
      st_read_in_share_scene_pv: num(r.st_read_in_share_scene_pv), source: 'csv'
    };
  }).filter(r => r.msgid && r.msgid !== 'title:');
  stats.details.upserted = detailRows.length;

  /* 转化数据是单篇快照，只用来填补 articles 的空缺（阅读 / 分享 / 收藏），绝不覆盖已有累计值。
     文章累计.csv 的分享列微信导出常留空，分享人数以转化快照 share_uv 为准（0.4.9 起）。 */
  const conversionFill = [];
  for (const r of data.conversions) {
    const a = matchArticle(idx, r);
    if (!a) continue;
    const patch = {};
    if (a.reads == null) {
      const uv = num(r.read_uv);
      if (uv != null && uv > 0) { patch.reads = uv; stats.articles.filledFromConversions++; }
    }
    if (a.shares == null) {
      const su = num(r.share_uv);
      if (su != null) patch.shares = su;
    }
    if (a.favorites == null) {
      const cu = num(r.collection_uv);
      if (cu != null) patch.favorites = cu;
    }
    // 读后关注人数 = 这篇文章实际带来的关注转化，与「累计新增关注」同口径可回填
    if (a.follows == null) {
      const fu = num(r.follow_after_read_uv);
      if (fu != null) patch.follows = fu;
    }
    if (Object.keys(patch).length) conversionFill.push({ id: a.id, ...patch });
  }

  /* 评论：按标题关联文章，保留后台的精选 / 置顶 / 作者回复 */
  const commentRows = data.comments.map(r => {
    const a = matchArticle(idx, { msgid: '', '标题': r['文章标题'] });
    if (a) stats.comments.matched++;
    return {
      article_id: a?.id ?? null, comment_id: String(r['评论ID'] || '').trim(),
      article_title: String(r['文章标题'] || ''), article_published_at: String(r['发表时间'] || ''),
      nickname: String(r['昵称'] || ''), commented_at: String(r['评论时间'] || ''),
      content: String(r['内容'] || ''), likes: num(r['点赞']),
      featured: String(r['精选'] || ''), pinned: String(r['置顶'] || ''),
      author_reaction: String(r['作者回应'] || ''), author_replied: String(r['作者回复'] || ''),
      reply: String(r['回复'] || ''), article_comment_total: num(r['文章评论总数']),
      pulled_at: String(r['拉取时间'] || '')
    };
  }).filter(r => r.comment_id);
  stats.comments.upserted = commentRows.length;

  /* 投流记录（当前导出为空表，保留能力） */
  const promotionRows = data.promotions.map(r => {
    const a = matchArticle(idx, { msgid: '', '标题': r['文章标题'] });
    return {
      date: normDate(r['日期']), article_id: a?.id ?? null, title: String(r['文章标题'] || ''),
      beans: num(r['豆数']), cny: num(r['约合人民币']),
      observed_follows: num(r['当日观察新增关注']), note: String(r['备注'] || '')
    };
  }).filter(r => r.date);
  stats.promotions.upserted = promotionRows.length;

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
    const updPublishRecord = db.prepare(`INSERT INTO wechat_publish_records(
        msgid,title,published_at,publish_type,article_id,url,source,pulled_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(msgid) DO UPDATE SET title=excluded.title, published_at=excluded.published_at,
        publish_type=excluded.publish_type, article_id=COALESCE(excluded.article_id,wechat_publish_records.article_id),
        url=COALESCE(NULLIF(excluded.url,''),wechat_publish_records.url),
        source=excluded.source, pulled_at=excluded.pulled_at`);
    const updDetail = db.prepare(`INSERT INTO article_details(
        msgid,article_id,title,published_at,captured_at,read_uv,follow_after_read_uv,share_uv,collection_uv,
        finished_read_ratio,avg_read_time,like_cnt,zaikan_cnt,comment_cnt,listen_uv,
        st_send_uv,st_read_pv,st_fans_share_pv,st_all_share_pv,st_read_in_share_scene_pv,source)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(msgid) DO UPDATE SET article_id=COALESCE(excluded.article_id,article_details.article_id),
        title=excluded.title, published_at=excluded.published_at, captured_at=excluded.captured_at,
        read_uv=excluded.read_uv, follow_after_read_uv=excluded.follow_after_read_uv,
        share_uv=excluded.share_uv, collection_uv=excluded.collection_uv,
        finished_read_ratio=excluded.finished_read_ratio, avg_read_time=excluded.avg_read_time,
        like_cnt=excluded.like_cnt, zaikan_cnt=excluded.zaikan_cnt, comment_cnt=excluded.comment_cnt,
        listen_uv=excluded.listen_uv, st_send_uv=excluded.st_send_uv, st_read_pv=excluded.st_read_pv,
        st_fans_share_pv=excluded.st_fans_share_pv, st_all_share_pv=excluded.st_all_share_pv,
        st_read_in_share_scene_pv=excluded.st_read_in_share_scene_pv, source=excluded.source`);
    const updComment = db.prepare(`INSERT INTO article_comments(
        article_id,comment_id,article_title,article_published_at,nickname,commented_at,content,likes,
        featured,pinned,author_reaction,author_replied,reply,article_comment_total,pulled_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(comment_id) DO UPDATE SET
        article_id=COALESCE(excluded.article_id,article_comments.article_id),
        article_title=excluded.article_title, nickname=excluded.nickname,
        commented_at=excluded.commented_at, content=excluded.content, likes=excluded.likes,
        featured=excluded.featured, pinned=excluded.pinned, author_reaction=excluded.author_reaction,
        author_replied=excluded.author_replied, reply=excluded.reply,
        article_comment_total=excluded.article_comment_total, pulled_at=excluded.pulled_at`);
    const updPromotion = db.prepare(`INSERT INTO promotion_records(
        date,article_id,title,beans,cny,observed_follows,note) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(date,title) DO UPDATE SET article_id=COALESCE(excluded.article_id,promotion_records.article_id),
        beans=excluded.beans, cny=excluded.cny, observed_follows=excluded.observed_follows, note=excluded.note`);
    const fillReads = db.prepare('UPDATE articles SET reads=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=? AND reads IS NULL');
    const fillShareFav = db.prepare(`UPDATE articles SET shares=COALESCE(?, shares), favorites=COALESCE(?, favorites), follows=COALESCE(?, follows),
        updated_at=datetime('now','localtime') WHERE id=?`);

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
      for (const p of conversionFill) {
        if (p.reads != null) fillReads.run(p.reads, p.id);
        if (p.shares != null || p.favorites != null || p.follows != null) fillShareFav.run(p.shares ?? null, p.favorites ?? null, p.follows ?? null, p.id);
      }
      for (const r of publishRows) {
        updPublishRecord.run(r.msgid, r.title, r.published_at, r.publish_type,
          r.article_id, r.url, r.source, r.pulled_at);
      }
      for (const r of detailRows) {
        updDetail.run(r.msgid, r.article_id, r.title, r.published_at, r.captured_at,
          r.read_uv, r.follow_after_read_uv, r.share_uv, r.collection_uv,
          r.finished_read_ratio, r.avg_read_time, r.like_cnt, r.zaikan_cnt, r.comment_cnt,
          r.listen_uv, r.st_send_uv, r.st_read_pv, r.st_fans_share_pv, r.st_all_share_pv,
          r.st_read_in_share_scene_pv, r.source);
      }
      for (const r of commentRows) {
        updComment.run(r.article_id, r.comment_id, r.article_title, r.article_published_at,
          r.nickname, r.commented_at, r.content, r.likes, r.featured, r.pinned,
          r.author_reaction, r.author_replied, r.reply, r.article_comment_total, r.pulled_at);
      }
      for (const r of promotionRows) {
        updPromotion.run(r.date, r.article_id, r.title, r.beans, r.cny, r.observed_follows, r.note);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }

    const latest = data.overview.map(r => normDate(r['日期'])).filter(Boolean).sort();
    db.prepare(`INSERT INTO wechat_sync_runs(kind,date_from,date_to,matched,updated,error)
                VALUES('csv-import',?,?,?,?,NULL)`)
      .run(latest[0] || '', latest[latest.length - 1] || '', stats.articles.matched, stats.articles.filled + stats.articles.overwritten);
    setSetting('last_csv_import_at', nowStamp());
  }
  return stats;
}
