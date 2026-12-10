import fs from 'node:fs';
import { nowStamp } from './time.js';
import path from 'node:path';
import { db } from './db.js';
import { LIMITS } from './llm.js';
import { generateCover, coverHistory } from './image.js';
import { sampleForAgent, sampleOverlap } from './samples.js';
import { pushDraft, draftHistory, listRemoteDrafts, syncAll } from './wechat.js';
import { searchIntel as searchIntelSrc } from './intel.js';
import { listDiscover, refreshDiscover, importRankItems } from './discover.js';
import { mediaStatus } from './media.js';
import { listSkills } from './skills.js';

const SECTIONS = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'sections.json'), 'utf8'));
const SECTION_CODES = SECTIONS.sections.map(s => s.code);
const HOT_BASE = 'https://60s.viki.moe/v2';

function clip(text, max = LIMITS.max_tool_result_chars) {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  return s.length > max ? `${s.slice(0, max)}…（已截断）` : s;
}

/* ---------- 工具实现 ---------- */

function listRecentArticles({ limit = 20, order = 'reads' } = {}) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), 60);
  const orderBy = order === 'date' ? 'published_at DESC' : 'reads DESC';
  const rows = db.prepare(`
    SELECT no, title, published_at, reads, shares, follows, type, industry
    FROM articles
    WHERE status = 'published' AND reads IS NOT NULL
    ORDER BY ${orderBy}
    LIMIT ?
  `).all(n);
  return { count: rows.length, articles: rows };
}

function getPerformanceSummary() {
  const total = db.prepare(`
    SELECT COUNT(*) AS articles, SUM(reads) AS reads, SUM(shares) AS shares,
           SUM(follows) AS follows, MIN(published_at) AS first_at, MAX(published_at) AS last_at
    FROM articles WHERE status = 'published'
  `).get();

  const top = db.prepare(`
    SELECT no, title, published_at, reads, shares FROM articles
    WHERE status = 'published' AND reads IS NOT NULL
    ORDER BY reads DESC LIMIT 8
  `).all();

  const byType = db.prepare(`
    SELECT COALESCE(NULLIF(type,''),'未标注') AS type, COUNT(*) AS n,
           ROUND(AVG(reads)) AS avg_reads, MAX(reads) AS max_reads
    FROM articles WHERE status = 'published' AND reads IS NOT NULL
    GROUP BY type ORDER BY avg_reads DESC
  `).all();

  const uncovered = db.prepare(`
    SELECT COUNT(*) AS n FROM articles WHERE status = 'published' AND reads IS NULL
  `).get().n;

  const sources = db.prepare(`
    SELECT scene, SUM(reads) AS reads FROM read_sources GROUP BY scene ORDER BY reads DESC
  `).all();

  const followers = db.prepare(`
    SELECT source, SUM(follows) AS follows FROM follower_sources GROUP BY source ORDER BY follows DESC
  `).all();

  return { total, top, byType, uncovered, readSources: sources, followerSources: followers };
}

function listTopics() {
  const rows = db.prepare(`
    SELECT id, section, title, angle, status, origin FROM topics
    ORDER BY CASE status WHEN 'undecided' THEN 0 WHEN 'adopted' THEN 1 ELSE 2 END, id DESC
    LIMIT 40
  `).all();
  return { count: rows.length, topics: rows };
}

function saveTopic(input) {
  const title = String(input.title || '').trim();
  if (!title) throw new Error('save_topic 需要 title');
  const section = SECTION_CODES.includes(input.section) ? input.section : 'B';
  const dims = Array.isArray(input.five_dim) ? input.five_dim.slice(0, 5).map(Number) : [3, 3, 3, 3, 3];
  const refs = Array.isArray(input.refs) ? input.refs.slice(0, 6) : [];
  const info = db.prepare(`
    INSERT INTO topics(section, title, angle, risk, five_dim_json, refs_json, origin, run_id)
    VALUES(?, ?, ?, ?, ?, ?, 'agent', ?)
  `).run(
    section,
    title.slice(0, 120),
    String(input.angle || '').slice(0, 400),
    String(input.risk || '').slice(0, 200),
    JSON.stringify(dims),
    JSON.stringify(refs),
    input.run_id || null
  );
  return { id: Number(info.lastInsertRowid), section, title };
}

export function saveDraft(input) {
  const title = String(input.title || '').trim();
  const md = String(input.content_md || '').trim();
  if (!title) throw new Error('save_draft 需要 title');
  if (!md) throw new Error('save_draft 需要 content_md');

  const platform = input.platform === 'xiaohongshu' ? 'xiaohongshu' : 'wechat';
  const summary = String(input.summary || md.replace(/[#*>`]/g, '').slice(0, 140));
  const titleNorm = title.toLowerCase().replace(/\s+/g, '');
  const targetId = Number(input.article_id) || 0;

  // 指定稿件：写回原稿，不新建，避免一次初稿变成两篇
  if (targetId) {
    const row = db.prepare('SELECT id, title, title_norm, status FROM articles WHERE id = ?').get(targetId);
    if (row) {
      if (row.status !== 'draft' && row.status !== 'scheduled') {
        throw new Error(`稿件 #${targetId} 状态为 ${row.status}，只能写回草稿或待发布稿件`);
      }
      const conflict = titleNorm !== row.title_norm
        ? db.prepare('SELECT id FROM articles WHERE title_norm = ? AND id <> ?').get(titleNorm, targetId)
        : null;
      const finalTitle = conflict ? row.title : title;
      const finalNorm = conflict ? row.title_norm : titleNorm;
      db.prepare(`UPDATE articles SET title = ?, title_norm = ?, summary = ?, content_md = ?,
                  updated_at = datetime('now','localtime') WHERE id = ?`)
        .run(finalTitle.slice(0, 200), finalNorm, summary, md, targetId);
      return { id: targetId, updated: true, title: finalTitle, note: conflict ? '标题与已有稿件重复，保留原标题，只更新正文' : '' };
    }
  }

  const exists = db.prepare('SELECT id FROM articles WHERE title_norm = ?').get(titleNorm);
  if (exists) return { id: exists.id, existed: true, title };

  const info = db.prepare(`
    INSERT INTO articles(title, title_norm, platform, status, summary, content_md, source)
    VALUES(?, ?, ?, 'draft', ?, ?, 'agent')
  `).run(title.slice(0, 200), titleNorm, platform, summary, md);
  return { id: Number(info.lastInsertRowid), existed: false, title, platform };
}

function getArticle({ article_id } = {}) {
  const row = db.prepare(`SELECT id,title,platform,status,summary,content_md,cover_path,published_at,reads,shares
                          FROM articles WHERE id = ?`).get(Number(article_id));
  if (!row) throw new Error(`稿件 #${article_id} 不存在`);
  return { ...row, content_md: String(row.content_md || '').slice(0, 6000) };
}

async function generateCoverTool({ article_id, prompt } = {}) {
  return generateCover({ article_id, prompt: prompt || '' });
}

async function pushWechatDraft({ article_id, update_media_id = '' } = {}) {
  const history = draftHistory(Number(article_id));
  return pushDraft(article_id, { update_media_id: update_media_id || history[0]?.media_id || '' });
}

async function listWechatDrafts({ offset = 0, count = 10, article_id } = {}) {
  const out = await listRemoteDrafts(offset, count);
  if (article_id) out.local = draftHistory(Number(article_id));
  return out;
}

async function fetchWechatMetrics({ mode = 'recent', days = 7 } = {}) {
  return syncAll({ mode, days: Number(days) || 7 });
}

function listCovers({ article_id } = {}) {
  return { covers: coverHistory(Number(article_id)) };
}

function listBenchmarkArticles({ limit = 15, account } = {}) {
  const rows = db.prepare(`
    SELECT account_name, title, digest, published_at, url, fetched_via
    FROM benchmark_articles
    ${account ? 'WHERE account_name LIKE ?' : ''}
    ORDER BY published_at DESC, id DESC LIMIT ?`)
    .all(...(account ? [`%${account}%`] : []), Math.max(1, Math.min(Number(limit) || 15, 40)));
  const accounts = db.prepare('SELECT name FROM benchmark_accounts ORDER BY created_at DESC').all();
  return {
    trackedAccounts: accounts.map(a => a.name),
    note: rows.length ? '对标账号已发内容（标题/摘要/时间），借壳与去重时参考；对方阅读量拿不到' : '还没有对标文章',
    items: rows
  };
}

async function searchHotTopics({ platforms, keyword } = {}) {
  const all = ['weibo', 'zhihu', 'baidu/hot', 'douyin', 'toutiao', 'bili'];
  const want = Array.isArray(platforms) && platforms.length
    ? all.filter(p => platforms.some(w => p.startsWith(String(w))))
    : all;

  const results = await Promise.all(want.map(async p => {
    try {
      const res = await fetch(`${HOT_BASE}/${p}`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) return { platform: p, error: `HTTP ${res.status}（该免费榜已被限流，改用 search_intel 行业源）` };
      const json = await res.json();
      const items = (json.data || []).slice(0, 10).map(x => ({
        title: x.title || x.name || '',
        hot: x.hot_value ?? x.hot ?? null
      }));
      return { platform: p, items };
    } catch (err) {
      return { platform: p, error: err.message };
    }
  }));

  return { fetched_at: nowStamp(), results };
}

/** 检索免费行业情报源（HN + RSS）。选题对话的主力检索工具。 */
async function searchIntel({ keyword = '', sources, limit = 8 } = {}) {
  return searchIntelSrc({ keyword, sources, limit });
}

/* ---------- 工具声明（OpenAI function schema） ---------- */

const DEFINITIONS = [
  {
    name: 'list_recent_articles',
    description: '查本账号已发布文章（标题、日期、阅读、分享、类型）。选题前必须调用，避免与历史重复。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '返回条数，1-60，默认 20' },
        order: { type: 'string', enum: ['reads', 'date'], description: '排序：reads 按阅读量，date 按发布时间' }
      }
    }
  },
  {
    name: 'get_performance_summary',
    description: '拿账号整体表现：总阅读、Top 文章、各内容类型平均阅读、阅读来源、关注来源。用于判断什么题值得做。',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'list_topics',
    description: '查选题库已有卡片，避免重复立题。',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'search_hot_topics',
    description: '抓中文平台实时热搜（微博/知乎/百度/抖音/头条/B站），用于找可借壳的公共话题。',
    parameters: {
      type: 'object',
      properties: {
        platforms: {
          type: 'array',
          items: { type: 'string', enum: ['weibo', 'zhihu', 'baidu', 'douyin', 'toutiao', 'bili'] },
          description: '限定平台，不传则全部'
        }
      }
    }
  },
  {
    name: 'search_intel',
    description: '检索免费行业情报源（Hacker News 全文 + 少数派/OpenAI/Google AI/The Verge RSS），按关键词拿真实标题与摘要。选题找壳、验证热点、查有没有人聊过某话题时用。只作选题信号，成稿引用须另核事实。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '检索词，如「AI agent 成本」；留空取各源最新' },
        sources: { type: 'array', items: { type: 'string', enum: ['hn', 'rss'] }, description: '限定源类型，不传则全部' },
        limit: { type: 'integer', description: '每源条数，默认 8' }
      }
    }
  },
  {
    name: 'list_benchmark_articles',
    description: '查对标账号最近发的内容（标题/摘要/发布时间）。选题时用于借壳参考与查重，避免与对标号撞题。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '返回条数，1-40，默认 15' },
        account: { type: 'string', description: '限定某个对标账号名（模糊匹配），不传则全部' }
      }
    }
  },
  {
    name: 'save_topic',
    description: '把一张选题卡写入选题库（待人工拍板）。每张卡调用一次。',
    parameters: {
      type: 'object',
      properties: {
        section: { type: 'string', enum: SECTION_CODES, description: '分区：A 生产队列 / B 种子库 / C 常青资产 / D 火过的公式 / F 垂类矩阵' },
        title: { type: 'string', description: '选题标题，具体到能直接开写' },
        angle: { type: 'string', description: '切入角度与核心论点' },
        five_dim: {
          type: 'array', items: { type: 'integer' }, minItems: 5, maxItems: 5,
          description: '五维打分各 1-5：受众面 / 借壳度 / 差异化 / 可验证性 / 复用价值'
        },
        risk: { type: 'string', description: '风险或需要核实的点' },
        refs: {
          type: 'array',
          items: {
            type: 'object',
            properties: { source: { type: 'string' }, note: { type: 'string' } }
          },
          description: '参考依据：来源名 + 具体信号'
        }
      },
      required: ['section', 'title', 'angle']
    }
  },
  {
    name: 'get_sample',
      description: '读取一条爆款样本：元数据、脚本拆解卡（钩子/结构/金句/标题公式/借鉴与换壳）、转写稿节选。写初稿前参照样本时用。',
      parameters: { type: 'object', properties: { sample_id: { type: 'number' } }, required: ['sample_id'] }
    },
    {
      name: 'similarity_check',
      description: '初稿与样本的重合检查（字符二元组相似度，0~1）。写完初稿后自查一次，重合偏高必须换壳。',
      parameters: {
        type: 'object',
        properties: {
          article_id: { type: 'number', description: '初稿稿件 id（与 sample_id 二选一必填）' },
          sample_id: { type: 'number', description: '参照样本 id' },
          text: { type: 'string', description: '或直接给要检查的文本' }
        }
      }
    },
    {
      name: 'list_samples',
      description: '列出样本库现状（标题/状态/拆解卡状态），选题时挑可参照的样本用。',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } }
    },
    {
      name: 'discover_items',
      description: '查多源热点流看板（B 站三榜 + AI 订阅流聚合）：标题、来源、互动数、在榜次数 times_seen、透明信号分。找爆款方向用。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回条数，默认 20，上限 100' },
          source: { type: 'string', description: '限定来源 id（如 bilibili-popular / rss-sspai），不传则全部' },
          sort: { type: 'string', enum: ['score', 'recent'], description: 'score 按信号分（默认），recent 按最新' }
        }
      }
    },
    {
      name: 'discover_refresh',
      description: '刷新多源热点流（拉 B 站公开榜单与 AI 订阅流并按 URL 幂等入库）。返回入库数与失败源清单，失败源如实标注。',
      parameters: {
        type: 'object',
        properties: { sources: { type: 'array', items: { type: 'string' }, description: '限定源 id，不传则全源' } }
      }
    },
    {
      name: 'benchmark_accounts',
      description: '查对标账号清单（分组、启用状态、上次拉取时间、样本数）。检查对标覆盖面用。',
      parameters: { type: 'object', properties: {} }
    },
    {
      name: 'import_rank_items',
      description: '把第三方榜单数据（手工记录或导出表格）导入热点库：items 数组，每行 {title, url 必填, source?, plays?, likes?, comments?}。URL 幂等，重复导入不产生重复条目。',
      parameters: {
        type: 'object',
        properties: { items: { type: 'array', items: { type: 'object' }, description: '榜单行数组' } },
        required: ['items']
      }
    },
    {
      name: 'media_status',
      description: '查宿主机媒体桥状态：是否在线、是否忙、下载/转写工具是否齐。要拆视频样本前先看这个。',
      parameters: { type: 'object', properties: {} }
    },
    {
      name: 'skill_list',
      description: '列出平台已安装的技能（内置 + 用户导入 app/data/skills 的 .md）。回答「有哪些能力/技能」用。',
      parameters: { type: 'object', properties: {} }
    },
    {
      name: 'task_list',
      description: '查最近的任务账（任务号、agent、状态、进度）。巡检平台在跑什么用。',
      parameters: { type: 'object', properties: {} }
    },
  {
    name: 'save_draft',
    description: '把写完的初稿存成草稿稿件。若任务给了稿件 id，必须传 article_id 写回原稿，不要新建。',
    parameters: {
      type: 'object',
      properties: {
        article_id: { type: 'integer', description: '要写回的稿件 id；任务里给了就必填' },
        title: { type: 'string', description: '文章标题' },
        platform: { type: 'string', enum: ['wechat', 'xiaohongshu'] },
        content_md: { type: 'string', description: 'Markdown 正文' },
        summary: { type: 'string', description: '摘要' }
      },
      required: ['title', 'content_md']
    }
  },
  {
    name: 'get_article',
    description: '读指定稿件的标题、摘要、正文、封面与状态。生成封面或推草稿前必须先读。',
    parameters: {
      type: 'object',
      properties: { article_id: { type: 'integer', description: '稿件 id' } },
      required: ['article_id']
    }
  },
  {
    name: 'generate_cover',
    description: '按稿件主题生成公众号封面图（ChatGPT 或智谱 CogView），保存到素材库并写回稿件封面。',
    parameters: {
      type: 'object',
      properties: {
        article_id: { type: 'integer', description: '稿件 id' },
        prompt: { type: 'string', description: '自定义绘图提示词；留空则按标题与摘要自动构造' }
      },
      required: ['article_id']
    }
  },
  {
    name: 'list_covers',
    description: '查某篇稿件历史生成过的封面。',
    parameters: {
      type: 'object',
      properties: { article_id: { type: 'integer' } },
      required: ['article_id']
    }
  },
  {
    name: 'push_wechat_draft',
    description: '把稿件（含封面与正文图片）推送到微信公众号草稿箱。已有草稿则更新，不重复新建。',
    parameters: {
      type: 'object',
      properties: {
        article_id: { type: 'integer', description: '稿件 id' },
        update_media_id: { type: 'string', description: '指定要更新的草稿 media_id；留空则自动复用已推送过的' }
      },
      required: ['article_id']
    }
  },
  {
    name: 'list_wechat_drafts',
    description: '列出公众号后台草稿箱现有草稿，以及本篇稿件在本站的推送记录。',
    parameters: {
      type: 'object',
      properties: {
        offset: { type: 'integer' }, count: { type: 'integer' }, article_id: { type: 'integer' }
      }
    }
  },
  {
    name: 'fetch_wechat_metrics',
    description: '从公众号 datacube 拉取文章阅读/分享/收藏与用户增减数据，写回本站运营指标。',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['recent', 'missing'], description: 'recent 刷新最近 N 天；missing 补历史缺口' },
        days: { type: 'integer', description: 'recent 模式的天数，1-30，默认 7' }
      }
    }
  }
];

const HANDLERS = {
  list_recent_articles: listRecentArticles,
  get_performance_summary: getPerformanceSummary,
  list_topics: listTopics,
  search_hot_topics: searchHotTopics,
  search_intel: searchIntel,
  list_benchmark_articles: listBenchmarkArticles,
  save_topic: saveTopic,
  get_sample: (a) => sampleForAgent(Number(a?.sample_id)),
  similarity_check: (a) => {
    const sampleId = Number(a?.sample_id) || 0;
    if (!sampleId) throw new Error('similarity_check 需要 sample_id');
    let text = String(a?.text || '');
    if (!text && a?.article_id) {
      const row = db.prepare('SELECT content_md FROM articles WHERE id = ?').get(Number(a.article_id));
      if (!row) throw new Error(`稿件 #${a.article_id} 不存在`);
      text = String(row.content_md || '');
    }
    if (!text) throw new Error('similarity_check 需要 article_id 或 text');
    return sampleOverlap(text, sampleId);
  },
  list_samples: (a) => {
    const rows = db.prepare(`
      SELECT s.id, s.title, s.uploader, s.status, c.status AS card_status
      FROM samples s LEFT JOIN teardown_cards c ON c.sample_id = s.id
      ORDER BY s.id DESC LIMIT ?`).all(Math.max(1, Math.min(Number(a?.limit) || 10, 30)));
    return { count: rows.length, items: rows, note: 'confirmed 的样本才能被初稿正式参照；draft 待确认' };
  },
  discover_items: (a) => listDiscover({
    limit: Math.max(1, Math.min(Number(a?.limit) || 20, 100)),
    source: String(a?.source || ''),
    sort: a?.sort === 'recent' ? 'recent' : 'score'
  }),
  discover_refresh: async (a) => refreshDiscover(Array.isArray(a?.sources) ? a.sources : null),
  benchmark_accounts: () => {
    const rows = db.prepare(`
      SELECT b.id, b.name, b.group_name, b.enabled, b.last_pull_at,
             (SELECT COUNT(*) FROM benchmark_articles ba WHERE ba.account_id = b.id) AS articles
      FROM benchmark_accounts b ORDER BY b.id`).all();
    return { count: rows.length, items: rows };
  },
  import_rank_items: (a) => {
    const rows = Array.isArray(a?.items) ? a.items : [];
    if (!rows.length) throw new Error('import_rank_items 需要 items 数组（每行 title/url 必填）');
    return importRankItems(rows);
  },
  media_status: () => mediaStatus(),
  skill_list: () => ({ count: listSkills().length, items: listSkills() }),
  task_list: () => {
    const rows = db.prepare('SELECT id, agent, kind, title, status, progress FROM tasks ORDER BY id DESC LIMIT 8').all();
    return { count: rows.length, items: rows };
  },
  save_draft: saveDraft,
  get_article: getArticle,
  generate_cover: generateCoverTool,
  list_covers: listCovers,
  push_wechat_draft: pushWechatDraft,
  list_wechat_drafts: listWechatDrafts,
  fetch_wechat_metrics: fetchWechatMetrics
};

export function toolSchemas(names) {
  const allow = names && names.length ? new Set(names) : null;
  return DEFINITIONS
    .filter(d => !allow || allow.has(d.name))
    .map(d => ({ type: 'function', function: d }));
}

export async function runTool(name, args, ctx = {}) {
  const fn = HANDLERS[name];
  if (!fn) return { error: `未知工具 ${name}` };
  const started = Date.now();
  try {
    let input = args || {};
    if (typeof input === 'string') {
      try { input = JSON.parse(input); } catch { input = {}; }
    }
    const raw = await fn({ ...input, run_id: ctx.runId });
    // raw 保留对象给内部收集产物；text 才是喂给模型的内容
    return { ok: true, ms: Date.now() - started, raw, text: clip(raw) };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err.message };
  }
}

export { DEFINITIONS as TOOL_DEFINITIONS };
