/**
 * 对标账号内容（0.4.2）。
 *
 * 两条获取通道，落同一张表，url 全局唯一做幂等键：
 *   1. 桥拉后台「查找文章」列表 —— 只有标题/链接/时间，不含正文（正文按需抓）；
 *   2. 手动粘贴链接 / 点开详情 —— 抓公开文章页（mp.weixin.qq.com 是公开网页），
 *      解析标题 / 账号名 / 发布时间 / 正文。
 *
 * 边界（如实声明）：对方阅读量 / 分享 / 粉丝数据不在微信客户端外暴露，
 * 本模块拿不到也不估算；对标对比只能做内容结构层面（PRD v1.2 §3.1 #7 同口径）。
 */
import { db } from './db.js';
import { externalFetch } from './net.js';

const MP_HOST = 'mp.weixin.qq.com';

export function isMpArticleUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname.toLowerCase() !== MP_HOST) return false;
    return u.pathname === '/s' || u.pathname === '/s/' || /^\/s\?/.test(u.pathname + u.search) ||
      /^\/s[/?]/.test(u.pathname);
  } catch { return false; }
}

function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/[ \t\r]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/** 从 id="js_content" 的 div 起做配平提取（正则解不了嵌套 div）。 */
function extractJsContent(html) {
  const anchor = html.indexOf('id="js_content"');
  if (anchor < 0) return '';
  const start = html.lastIndexOf('<div', anchor);
  if (start < 0) return '';
  let depth = 0, i = start;
  const re = /<\/?div\b/g;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) { i = re.lastIndex; break; }
  }
  if (depth !== 0) return '';
  return html.slice(start, i);
}

function cleanContent(html) {
  return decodeEntities(String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe)[\s\S]*?<\/\1>/gi, '')
    // 公众号图片懒加载：真实地址在 data-src
    .replace(/(\s)data-src(=| =)/gi, '$1src=')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\sstyle\s*=\s*"[^"]*"/gi, ''))
    .trim();
}

function match1(html, patterns) {
  for (const p of patterns) {
    const m = html.match(p);
    if (m && m[1]) return decodeEntities(m[1]).trim();
  }
  return '';
}

export function parseArticlePage(html) {
  const title = match1(html, [
    // 标题容器一般是 h1#activity-name，宽松匹配任意标签；标题内是纯文本，取到第一个闭合即可
    /<[a-z0-9]+[^>]*id="activity-name"[^>]*>([\s\S]*?)<\/[a-z0-9]+>/i,
    /<meta property="og:title" content="([^"]+)"/i,
    /<title>([\s\S]*?)<\/title>/i
  ]).replace(/\s+/g, ' ');
  const accountName = match1(html, [
    /<[^>]+id="js_name"[^>]*>([\s\S]*?)<\/(span|a|strong)>/i,
    /<meta name="author" content="([^"]+)"/i
  ]).replace(/\s+/g, ' ');
  const cover = match1(html, [/<meta property="og:image" content="([^"]+)"/i, /var msg_cdn_url = '([^']+)'/]);
  const digest = match1(html, [/var msg_desc = '([^']*)'/, /<meta property="og:description" content="([^"]*)"/i]);

  let publishedAt = match1(html, [/id="publish_time"[^>]*>([\s\S]*?)<\//i, /var createTime = ['"]([^'"]+)['"]/, /publish_time['"]?\s*[:=]\s*['"]([^'"]+)['"]/]);
  if (!publishedAt) {
    const ct = html.match(/var ct = ["'](\d{10})["']/) || html.match(/["']ct["']\s*:\s*["']?(\d{10})/);
    if (ct) publishedAt = new Date(Number(ct[1]) * 1000).toISOString().slice(0, 16).replace('T', ' ');
  }

  const rawContent = extractJsContent(html);
  return {
    title: title || '(未取到标题)',
    accountName,
    publishedAt,
    digest,
    cover,
    contentHtml: cleanContent(rawContent),
    contentText: stripTags(rawContent).slice(0, 20000)
  };
}

export async function fetchArticlePage(url) {
  if (!isMpArticleUrl(url)) throw new Error('只支持 mp.weixin.qq.com 文章链接（避免抓取任意网页）');
  const res = await externalFetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36', 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(30000)
  }, { useProxy: false });
  const html = await res.text();
  if (/环境异常|验证码|操作过于频繁|verify/.test(html.slice(0, 4000)) && !/js_content/.test(html)) {
    throw new Error('微信拒绝了这次抓取（环境校验），稍后再试或直接在浏览器打开文章复制正文');
  }
  const parsed = parseArticlePage(html);
  if (!parsed.contentHtml) throw new Error('文章页里没有取到正文（可能是分享参数失效或页面结构变化）');
  return parsed;
}

/** 幂等 upsert：url 唯一键；已有记录只补空字段，不覆盖既有正文。 */
export function upsertBenchmarkArticle(row) {
  const exists = db.prepare('SELECT id, content_fetched_at FROM benchmark_articles WHERE url = ?').get(row.url);
  if (exists) {
    db.prepare(`UPDATE benchmark_articles SET
      title = CASE WHEN ? != '' THEN ? ELSE title END,
      account_id = COALESCE(?, account_id),
      account_name = CASE WHEN ? != '' THEN ? ELSE account_name END,
      published_at = COALESCE(?, published_at),
      digest = CASE WHEN ? != '' THEN ? ELSE digest END,
      cover = CASE WHEN ? != '' THEN cover END,
      content_html = CASE WHEN ? != '' THEN ? ELSE content_html END,
      content_text = CASE WHEN ? != '' THEN ? ELSE content_text END,
      fetched_via = CASE WHEN ? != '' THEN ? ELSE fetched_via END,
      content_fetched_at = COALESCE(?, content_fetched_at)
      WHERE id = ?`).run(
      row.title || '', row.title || '',
      row.account_id ?? null,
      row.account_name || '', row.account_name || '',
      row.published_at || null,
      row.digest || '', row.digest || '',
      row.cover || '',
      row.content_html || '', row.content_html || '',
      row.content_text || '', row.content_text || '',
      row.fetched_via || '', row.fetched_via || '',
      row.content_fetched_at || null,
      exists.id
    );
    return { id: exists.id, created: false };
  }
  const out = db.prepare(`INSERT INTO benchmark_articles
    (account_id, account_name, title, url, published_at, digest, cover, content_html, content_text, fetched_via, content_fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.account_id ?? null, row.account_name || '', row.title, row.url,
    row.published_at || null, row.digest || '', row.cover || '',
    row.content_html || '', row.content_text || '',
    row.fetched_via || 'bridge', row.content_fetched_at || null
  );
  return { id: Number(out.lastInsertRowid), created: true };
}
