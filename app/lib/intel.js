/**
 * 统一情报源检索（选题对话的数据源入口）。
 *
 * 只接免鉴权、免费、实测可直连的公开源；任何需要密钥/采购/授权的一律不碰。
 * 全部请求复用 net.js externalFetch（统一出口 + 代理自愈），不另起网络栈。
 *
 * 源（见 config/sources.json 对应 DS 编号）：
 *   - DS-15 Hacker News：Algolia 公开 API，关键词全文检索（免鉴权）
 *   - DS-07 行业 RSS：少数派 / OpenAI News / Google AI Blog / The Verge / HN RSS
 *
 * 边界（如实声明）：
 *   - 只取公开标题 / 摘要 / 链接 / 时间，不做正文全文抓取；
 *   - 这是「选题信号」，不是可引用的事实源 —— 成稿引用须另行核实；
 *   - 单源失败不影响其它源，结果里如实标注 failed。
 */
import { externalFetch } from './net.js';
import { nowStamp } from './time.js';

const HN_API = 'https://hn.algolia.com/api/v1/search';

/** 免费 RSS 源。name 中文展示名，key 用于 sources.json 对照，category 便于按定位筛。 */
const RSS_FEEDS = [
  { id: 'rss-sspai', name: '少数派', url: 'https://sspai.com/feed', lang: 'zh' },
  { id: 'rss-openai', name: 'OpenAI News', url: 'https://openai.com/news/rss.xml', lang: 'en' },
  { id: 'rss-google-ai', name: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/', lang: 'en' },
  { id: 'rss-verge', name: 'The Verge', url: 'https://www.theverge.com/rss/index.xml', lang: 'en' },
  { id: 'rss-hn', name: 'Hacker News', url: 'https://hnrss.org/frontpage', lang: 'en' }
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';

function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&#34;/g, '"')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')              // 摘要里的 HTML 标签去掉
    .replace(/[ \t\r]+/g, ' ').trim();
}

function pick(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return m ? decodeXml(m[1]) : '';
}

/** 解析 RSS2.0 / Atom 的最小实现；返回 [{title,url,summary,publishedAt}]。 */
export function parseFeed(xml, limit = 12) {
  const out = [];
  const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const b = m[2];
    // RSS: <link>url</link>；Atom: <link href="url" .../>
    let url = pick(b, 'link');
    if (!url) {
      const lm = b.match(/<link[^>]*href=["']([^"']+)["']/i);
      url = lm ? decodeXml(lm[1]) : '';
    }
    const title = pick(b, 'title');
    if (!title) continue;
    out.push({
      title,
      url,
      summary: pick(b, 'description') || pick(b, 'summary') || '',
      publishedAt: pick(b, 'pubDate') || pick(b, 'published') || pick(b, 'updated') || ''
    });
  }
  return out;
}

async function getText(url, ms = 20000) {
  const res = await externalFetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(ms)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** 关键词匹配：标题+摘要命中任一关键词即保留（不区分大小写）。 */
function matches(text, keywords) {
  if (!keywords.length) return true;
  const lower = text.toLowerCase();
  return keywords.some(k => lower.includes(String(k).toLowerCase()));
}

/**
 * 检索情报信号。
 * @param {object} opts
 *   - keyword: 检索词（HN 全文 / RSS 标题摘要过滤），空则取各源最新
 *   - sources: ['hn','rss'] 子集，默认全部
 *   - limit: 每源条数，默认 8
 */
export async function searchIntel({ keyword = '', sources = ['hn', 'rss'], limit = 8 } = {}) {
  const kw = String(keyword || '').trim();
  const keywords = kw ? kw.split(/[\s,，]+/).filter(Boolean) : [];
  const want = Array.isArray(sources) && sources.length ? sources : ['hn', 'rss'];
  const tasks = [];

  if (want.includes('hn')) {
    tasks.push((async () => {
      try {
        const q = encodeURIComponent(kw || 'AI agent enterprise');
        const json = JSON.parse(await getText(`${HN_API}?query=${q}&tags=story&hitsPerPage=${limit * 2}`));
        const items = (json.hits || [])
          .map(h => ({
            title: h.title || h.story_title || '',
            url: h.url || (h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : ''),
            summary: h.story_text ? String(h.story_text).replace(/<[^>]+>/g, ' ').slice(0, 300) : '',
            publishedAt: h.created_at || '',
            score: h.points ?? null
          }))
          .filter(x => x.title && matches(`${x.title} ${x.summary}`, keywords))
          .slice(0, limit);
        return { id: 'hn', name: 'Hacker News', ok: true, count: items.length, items };
      } catch (err) {
        return { id: 'hn', name: 'Hacker News', ok: false, error: err.message, items: [] };
      }
    })());
  }

  if (want.includes('rss')) {
    for (const feed of RSS_FEEDS) {
      tasks.push((async () => {
        try {
          const items = parseFeed(await getText(feed.url), limit * 2)
            .filter(x => matches(`${x.title} ${x.summary}`, keywords))
            .slice(0, limit);
          return { id: feed.id, name: feed.name, ok: true, count: items.length, items };
        } catch (err) {
          return { id: feed.id, name: feed.name, ok: false, error: err.message, items: [] };
        }
      })());
    }
  }

  const results = await Promise.all(tasks);
  const ok = results.filter(r => r.ok);
  const total = ok.reduce((n, r) => n + r.count, 0);
  return {
    keyword: kw,
    fetched_at: nowStamp(),
    source_count: results.length,
    ok_count: ok.length,
    total,
    sources: results
  };
}

/** 供前端展示的源清单（与 config/sources.json 的 DS 编号对应）。 */
export function intelSourceList() {
  return [
    { id: 'hn', ds: 'DS-15', name: 'Hacker News', access: '公开 API · 免鉴权', kind: 'hn' },
    ...RSS_FEEDS.map(f => ({ id: f.id, ds: 'DS-07', name: f.name, access: 'RSS · 公开摘要', kind: 'rss', lang: f.lang }))
  ];
}
