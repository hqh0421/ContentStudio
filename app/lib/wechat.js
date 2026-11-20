/**
 * 微信公众号服务端能力：access_token、永久素材、草稿箱、datacube 数据。
 * 所有写外部的动作都收敛在这里，供 REST、Agent 工具与流水线共用。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { File } from 'node:buffer';
import { FormData as UndiciFormData } from 'undici';
import { db, DATA_DIR, getSetting } from './db.js';
import { log } from './logger.js';
import { externalFetch, fetchJson } from './net.js';
import { normTitle, renderMarkdown, plainText } from './content.js';
import { renderWechat } from './wechat-format.js';
import { assertClean, checkRendered } from './render-check.js';

const API = 'https://api.weixin.qq.com';
let tokenCache = { token: '', expiresAt: 0 };

function fileCredentials() {
  const file = path.join(os.homedir(), '.wx-gzh-credentials.env');
  if (!fs.existsSync(file)) return {};
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

export function credentials() {
  const local = fileCredentials();
  const appid = getSetting('wechat.appid', '') || process.env.WECHAT_APPID || local.WECHAT_APPID || '';
  const secret = getSetting('wechat.appsecret', '') || process.env.WECHAT_APPSECRET || local.WECHAT_APPSECRET || '';
  return { appid, secret, source: getSetting('wechat.appid', '') ? '设置面板' : process.env.WECHAT_APPID ? '环境变量' : '本机凭据文件' };
}

export function publicWechat() {
  const c = credentials();
  return {
    ready: Boolean(c.appid && c.secret),
    appid: c.appid ? `${c.appid.slice(0, 6)}…${c.appid.slice(-4)}` : '',
    source: (c.appid && c.secret) ? c.source : '',
    author: getSetting('wechat.author', '') || '千智启源',
    nickname: getSetting('wechat.nickname', ''),
    cachedToken: Boolean(tokenCache.token && tokenCache.expiresAt > Date.now())
  };
}

function friendly(code, msg) {
  const text = String(msg || '');
  if (code === 40164) {
    const ip = text.match(/invalid ip ([\d.]+)/)?.[1] || '当前出口 IP';
    return `公众号后台未放行本机出口 IP ${ip}。到「设置与开发 → 基本配置 → IP 白名单」把 ${ip} 加进去，保存后点「重新检测」即可。（错误 40164）`;
  }
  if (code === 40013) return 'AppID 不正确（40013）';
  if (code === 40125) return 'AppSecret 不正确或已重置（40125）';
  if (code === 48001) return '公众号数据 / 发布 / 评论接口未开放（48001）：当前是未认证的个人主体订阅号，微信自 2025-07 起不向个人主体开放这类接口，且个人主体无法做微信认证。草稿箱与素材接口正常；运营数据请走后台导出 CSV。若要官方实时接口，需把账号变更为企业主体并完成微信认证';
  if (code === 45009) return '接口调用超过限额，稍后再试（45009）';
  return `${code || '未知错误'} ${text}`.trim();
}

function assertOk(json, label) {
  if (json?.errcode) {
    log.warn('wechat api error', { api: label, errcode: json.errcode, errmsg: String(json.errmsg || '').slice(0, 200) });
    throw new Error(`${label}失败：${friendly(json.errcode, json.errmsg)}`);
  }
  return json;
}

export async function accessToken(force = false) {
  if (!force && tokenCache.token && tokenCache.expiresAt > Date.now()) return tokenCache.token;
  const { appid, secret } = credentials();
  if (!appid || !secret) throw new Error('公众号凭据未配置：在设置里填 AppID / AppSecret');
  const url = `${API}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appid)}&secret=${encodeURIComponent(secret)}`;
  const { res, json, text } = await fetchJson(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`取 access_token 失败：HTTP ${res.status} ${text.slice(0, 160)}`);
  assertOk(json, '取 access_token');
  if (!json.access_token) throw new Error(`取 access_token 失败：${text.slice(0, 200)}`);
  tokenCache = {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(60, Number(json.expires_in || 7200) - 300) * 1000
  };
  return tokenCache.token;
}

async function wx(pathname, { method = 'GET', body, query = {}, form, retry = true } = {}) {
  const token = await accessToken();
  const url = new URL(API + pathname);
  url.searchParams.set('access_token', token);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);

  const init = { method, signal: AbortSignal.timeout(60000) };
  if (form) init.body = form;
  else if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const { res, json, text } = await fetchJson(url.toString(), init);
  if (!res.ok) throw new Error(`微信接口 HTTP ${res.status}：${text.slice(0, 200)}`);
  if (json?.errcode === 40001 && retry) {
    tokenCache = { token: '', expiresAt: 0 };
    return wx(pathname, { method, body, query, form, retry: false });
  }
  return assertOk(json || {}, pathname);
}

function localFile(articleId, coverPath) {
  if (!coverPath) return null;
  const rel = String(coverPath).replace(/^\/media\//, '');
  const abs = path.join(DATA_DIR, 'media', rel);
  if (!abs.startsWith(path.join(DATA_DIR, 'media') + path.sep)) return null;
  return fs.existsSync(abs) ? abs : null;
}

function multipart(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
  // 必须用 undici 自带的 FormData：全局 FormData 传进 undici.fetch 会被当成普通字符串
  const form = new UndiciFormData();
  form.append('media', new File([buf], path.basename(filePath), { type: mime }));
  return form;
}

export async function uploadPermanentImage(filePath) {
  if (!fs.existsSync(filePath)) throw new Error(`封面文件不存在：${filePath}`);
  const stat = fs.statSync(filePath);
  if (stat.size > 10 * 1024 * 1024) throw new Error('封面超过 10MB，微信素材接口会拒绝');
  const json = await wx('/cgi-bin/material/add_material', {
    method: 'POST', query: { type: 'image' }, form: multipart(filePath)
  });
  if (!json.media_id) throw new Error('素材上传没返回 media_id');
  return { media_id: json.media_id, url: json.url || '' };
}

async function uploadContentImage(filePath) {
  const json = await wx('/cgi-bin/media/uploadimg', { method: 'POST', form: multipart(filePath) });
  return json.url || '';
}

/** 把正文里的本地 /media 图片换成微信自有域名 URL，否则草稿箱预览会丢图。 */
async function inlineImages(html, articleId) {
  const refs = [...html.matchAll(/<img[^>]+src="(\/media\/[^"]+)"/gi)];
  let out = html;
  const uploaded = [];
  for (const m of refs.slice(0, 20)) {
    const rel = m[1].replace(/^\/media\//, '');
    const abs = path.join(DATA_DIR, 'media', rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const url = await uploadContentImage(abs);
      if (!url) continue;
      out = out.split(m[1]).join(url);
      uploaded.push(rel);
    } catch { /* 单张图失败不阻塞整篇，保留原 src 由人工处理 */ }
  }
  return { html: out, uploaded };
}

export function buildDraftArticle(row, { author, thumb_media_id, content_html, source_url } = {}) {
  const digest = plainText(row.summary || row.content_md, 110);
  return {
    title: String(row.title || '').slice(0, 64),
    author: String(author || getSetting('wechat.author', '') || '千智启源').slice(0, 16),
    digest,
    // 草稿箱正文走账号定稿排版（含底部签名块），与本地 `排版终版.html` 同一份样式
    content: content_html || renderWechat(row.content_md),
    content_source_url: source_url || '',
    thumb_media_id,
    need_open_comment: 0,
    only_fans_can_comment: 0
  };
}

export async function pushDraft(articleId, { update_media_id = '', author = '', source_url = '' } = {}) {
  const id = Number(articleId);
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(id);
  if (!row) throw new Error(`稿件 #${articleId} 不存在`);
  if (!String(row.content_md || '').trim()) throw new Error('正文为空，先写初稿或手动补正文');
  if (row.platform !== 'wechat') throw new Error('目前只有公众号稿件支持推送草稿箱');

  // 推送闸门：渲染后先校验，残留 Markdown（### / ** / 孤立 *）就直接拒绝，
  // 必须在任何外部写操作（上传素材）之前，避免拦截了却白传封面。
  const rendered = renderWechat(row.content_md);
  assertClean(rendered, `稿件 #${id} 正文`);

  const cover = localFile(id, row.cover_path);
  if (!cover) throw new Error('这篇还没有本地封面，先点「生成封面」');
  const material = await uploadPermanentImage(cover);
  const inlined = await inlineImages(rendered, id);
  const article = buildDraftArticle(row, {
    author, thumb_media_id: material.media_id,
    content_html: inlined.html, source_url
  });

  let mediaId;
  if (update_media_id) {
    await wx('/cgi-bin/draft/update', {
      method: 'POST',
      body: { media_id: update_media_id, index: 0, articles: article }
    });
    mediaId = update_media_id;
  } else {
    const json = await wx('/cgi-bin/draft/add', { method: 'POST', body: { articles: [article] } });
    mediaId = json.media_id;
    if (!mediaId) throw new Error('草稿箱没返回 media_id');
  }

  db.prepare(`INSERT INTO wechat_drafts(article_id,media_id,title,thumb_media_id,status,response_json)
              VALUES(?,?,?,?,'pushed',?)
              ON CONFLICT(article_id,media_id) DO UPDATE SET
                title=excluded.title, thumb_media_id=excluded.thumb_media_id,
                status='pushed', updated_at=datetime('now','localtime')`)
    .run(id, mediaId, row.title, material.media_id, JSON.stringify({ media_id: mediaId }));

  return {
    article_id: id, media_id: mediaId, title: row.title,
    thumb_media_id: material.media_id, cover_url: material.url || row.cover_path,
    inlined_images: inlined.uploaded, updated: Boolean(update_media_id)
  };
}

/** 撤回误推的草稿：只删公众号草稿箱里那一条，本地记录标为 deleted 留痕。 */
export async function deleteDraft(mediaId) {
  if (!mediaId) throw new Error('缺少 media_id');
  await wx('/cgi-bin/draft/delete', { method: 'POST', body: { media_id: String(mediaId) } });
  db.prepare(`UPDATE wechat_drafts SET status='deleted', updated_at=datetime('now','localtime') WHERE media_id=?`)
    .run(String(mediaId));
  return { media_id: String(mediaId), deleted: true };
}

export function draftHistory(articleId) {
  return db.prepare(`SELECT id,media_id,title,status,pushed_at,updated_at
                     FROM wechat_drafts WHERE article_id = ? AND status != 'deleted' ORDER BY id DESC LIMIT 20`)
    .all(Number(articleId));
}

export async function listRemoteDrafts(offset = 0, count = 10) {
  const json = await wx('/cgi-bin/draft/batchget', {
    method: 'POST', body: { offset, count, no_content: 1 }
  });
  return {
    total_count: json.total_count ?? 0,
    item_count: json.item_count ?? 0,
    items: (json.item || []).map(x => ({
      media_id: x.media_id,
      title: x.content?.news_item?.[0]?.title || '',
      update_time: x.update_time || null
    }))
  };
}

/**
 * 复核草稿箱：拉取线上草稿正文，用底层 render-check 逐条检查残留 Markdown。
 * 只读，不改任何外部数据。供运营页「复核草稿箱」按钮与冒烟调用。
 */
export async function auditDrafts({ count = 20 } = {}) {
  const list = await wx('/cgi-bin/draft/batchget', {
    method: 'POST', body: { offset: 0, count: Math.min(20, Math.max(1, Number(count) || 20)), no_content: 0 }
  });
  const items = [];
  for (const it of (list.item || [])) {
    const title = it.content?.news_item?.[0]?.title || '';
    let html = '';
    let error = '';
    try {
      const got = await wx('/cgi-bin/draft/get', { method: 'POST', body: { media_id: it.media_id } });
      html = got.news_item?.[0]?.content || '';
      const check = checkRendered(html);
      items.push({
        media_id: it.media_id, title, clean: check.ok,
        issues: check.issues, count: check.count,
        update_time: it.update_time || null
      });
      continue;
    } catch (err) { error = err.message || String(err); }
    items.push({ media_id: it.media_id, title, clean: false, error, issues: [], count: 0, update_time: it.update_time || null });
  }
  return {
    total: list.total_count ?? items.length,
    checked: items.length,
    dirty: items.filter(x => !x.clean).length,
    items, source: 'wechat-api/draft/get'
  };
}

function dateRange(days) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < days; i += 1) {
    const x = new Date(d.getTime() - i * 86400000);
    const p = n => String(n).padStart(2, '0');
    out.push(`${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`);
  }
  return out;
}

function matchArticle(list, titleNorm) {
  return list.find(x => normTitle(x.title) === titleNorm)
    || (titleNorm.length >= 8 && list.find(x => normTitle(x.title).startsWith(titleNorm.slice(0, 12))));
}

/**
 * 拉取 datacube 并写回本地指标。mode=missing 补历史缺口，mode=recent 刷新最近 N 天。
 * 与原导入脚本共用同一套标题归一化与写库逻辑，不再保留第二份实现。
 */
export async function syncArticleMetrics({ mode = 'recent', days = 7, dryRun = false } = {}) {
  await accessToken();
  const dates = mode === 'missing'
    ? [...new Set(db.prepare(`SELECT published_at FROM articles
        WHERE status='published' AND reads IS NULL AND published_at IS NOT NULL
        ORDER BY published_at`).all().map(r => r.published_at))].slice(0, 60)
    : dateRange(Math.min(Math.max(Number(days) || 7, 1), 30));

  const byDate = new Map();
  const failed = [];
  for (const date of dates) {
    try {
      const json = await wx('/datacube/getarticlesummary', {
        method: 'POST', body: { begin_date: date, end_date: date }
      });
      byDate.set(date, json.list || []);
    } catch (err) {
      failed.push(`${date}: ${err.message}`);
    }
  }
  if (byDate.size === 0 && failed.length) throw new Error(failed[0]);

  const candidates = db.prepare(`SELECT id,no,title,title_norm,published_at,reads FROM articles
                                 WHERE status='published' AND published_at IS NOT NULL`).all();
  const updates = [];
  for (const art of candidates) {
    const list = byDate.get(art.published_at);
    if (!list) continue;
    if (mode === 'missing' && art.reads != null) continue;
    const hit = matchArticle(list, art.title_norm);
    if (!hit) continue;
    updates.push({
      id: art.id, date: art.published_at, title: art.title,
      reads: Number(hit.int_page_read_count) || 0,
      shares: Number(hit.share_count) || 0,
      favorites: Number(hit.add_to_fav_count) || 0,
      msgid: String(hit.msgid || '')
    });
  }

  const result = {
    mode, dates: dates.length, okDays: byDate.size,
    matched: updates.length, updated: 0, failed: failed.slice(0, 5),
    dryRun,
    samples: updates.slice(0, 5).map(u => `#${u.id} ${u.title.slice(0, 24)} 阅读 ${u.reads}`)
  };
  if (dryRun || !updates.length) return result;

  const stmt = db.prepare(`UPDATE articles SET reads=?, shares=?, favorites=?,
      msgid=COALESCE(NULLIF(?,''),msgid), updated_at=datetime('now','localtime') WHERE id=?`);
  const daily = db.prepare(`INSERT INTO metrics_daily(date,msgid,title,reads,shares,favorites)
      VALUES(?,?,?,?,?,?) ON CONFLICT(date,msgid) DO UPDATE SET
      reads=excluded.reads, shares=excluded.shares, favorites=excluded.favorites`);
  db.exec('BEGIN');
  try {
    for (const u of updates) {
      stmt.run(u.reads, u.shares, u.favorites, u.msgid, u.id);
      if (u.msgid) daily.run(u.date, u.msgid, u.title, u.reads, u.shares, u.favorites);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  result.updated = updates.length;
  return result;
}

export async function syncUserSummary({ days = 7 } = {}) {
  await accessToken();
  const dates = dateRange(Math.min(Math.max(Number(days) || 7, 1), 30));
  const items = [];
  for (const date of dates) {
    try {
      const json = await wx('/datacube/getusersummary', {
        method: 'POST', body: { begin_date: date, end_date: date }
      });
      for (const x of json.list || []) {
        items.push({ date, follows: Number(x.new_user) || 0, unfollows: Number(x.cancel_user) || 0 });
      }
    } catch { /* 单日失败不影响整体 */ }
  }
  if (items.length) {
    const stmt = db.prepare(`INSERT INTO follower_sources(date,code,source,follows,unfollows)
      VALUES(?,'USER_SUMMARY','公众号总体',?,?)
      ON CONFLICT(date,code) DO UPDATE SET follows=excluded.follows, unfollows=excluded.unfollows`);
    db.exec('BEGIN');
    try { for (const x of items) stmt.run(x.date, x.follows, x.unfollows); db.exec('COMMIT'); }
    catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  const sum = items.reduce((a, x) => ({ follows: a.follows + x.follows, unfollows: a.unfollows + x.unfollows }), { follows: 0, unfollows: 0 });
  return { days: dates.length, rows: items.length, ...sum };
}

export async function syncAll(options = {}) {
  const articles = await syncArticleMetrics(options);
  let users = null;
  if (options.dryRun) users = { skipped: true };
  else {
    try { users = await syncUserSummary({ days: options.days || 7 }); }
    catch (err) { users = { error: err.message }; }
  }
  const result = { articles, users };
  db.prepare(`INSERT INTO wechat_sync_runs(kind,date_from,date_to,matched,updated,error)
              VALUES(?,?,?,?,?,?)`)
    .run(options.mode || 'recent',
      options.mode === 'missing' ? '' : dateRange(options.days || 7).slice(-1)[0],
      new Date().toISOString().slice(0, 10),
      articles.matched, articles.updated, articles.failed?.[0] || null);
  return result;
}

/* ---------------- 发布记录 / 单篇详情（在线通道；48001 时由上层降级 CSV） ---------------- */

/** 把 freepublish 返回的一条记录归一成与「发表记录.csv」一致的形状。 */
function normalizePublished(item) {
  const news = item?.content?.news_item?.[0] || {};
  const stamp = Number(item?.update_time || 0);
  return {
    msgid: String(item?.article_id || news.msgid || '').trim(),
    title: String(news.title || ''),
    url: String(news.url || ''),
    published_at: stamp ? new Date(stamp * 1000).toISOString().slice(0, 10) : '',
    publish_type: '发表',
    source: 'wechat-api'
  };
}

/**
 * 在线拉全部已发表记录并写 wechat_publish_records。
 * 公众号未认证时 freepublish/batchget 返回 48001，错误原样抛给上层决定降级。
 */
export async function pullPublicationRecords({ maxPages = 10 } = {}) {
  const all = [];
  for (let page = 0; page < maxPages; page++) {
    const json = await wx('/cgi-bin/freepublish/batchget', {
      method: 'POST', body: { offset: page * 20, count: 20, no_content: 1 }
    });
    const items = (json.item || []).map(normalizePublished).filter(x => x.msgid);
    all.push(...items);
    if (items.length < 20 || all.length >= Number(json.total_count || 0)) break;
  }
  const idx = new Map(db.prepare('SELECT id,title_norm FROM articles').all().map(r => [r.title_norm, r.id]));
  const write = db.prepare(`INSERT INTO wechat_publish_records(
      msgid,title,published_at,publish_type,article_id,url,source,pulled_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(msgid) DO UPDATE SET title=excluded.title, published_at=excluded.published_at,
      publish_type=excluded.publish_type, article_id=COALESCE(excluded.article_id,wechat_publish_records.article_id),
      url=COALESCE(NULLIF(excluded.url,''),wechat_publish_records.url),
      source=excluded.source, pulled_at=excluded.pulled_at`);
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const r of all) {
      write.run(r.msgid, r.title, r.published_at, r.publish_type,
        idx.get(normTitle(r.title)) ?? null, r.url, r.source, now);
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  const total = db.prepare('SELECT COUNT(*) n FROM wechat_publish_records').get().n;
  return { fetched: all.length, total, source: 'wechat-api' };
}

/** 在线读一篇已发表文章的正文与链接（不含指标；指标通道仍是 datacube / CSV）。 */
export async function fetchPublishedArticle(articleId) {
  const json = await wx('/cgi-bin/freepublish/get', {
    method: 'POST', body: { article_id: String(articleId) }
  });
  const news = json?.news_item?.[0] || json?.content?.news_item?.[0] || {};
  return {
    article_id: String(articleId), title: String(news.title || ''),
    url: String(news.url || ''), digest: String(news.digest || ''),
    content_html: String(news.content || ''), source: 'wechat-api'
  };
}

/** 设置面板用：只做只读探测，不写任何外部数据。 */
export async function checkConnection() {
  const c = credentials();
  if (!c.appid || !c.secret) return { ok: false, message: '未配置 AppID / AppSecret' };
  try {
    await accessToken(true);
    const drafts = await listRemoteDrafts(0, 1);
    return { ok: true, message: '公众号接口已连通', draftCount: drafts.total_count, appid: publicWechat().appid };
  } catch (err) {
    return { ok: false, message: err.message, appid: publicWechat().appid };
  }
}
