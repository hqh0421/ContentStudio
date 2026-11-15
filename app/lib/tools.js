import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { LIMITS } from './llm.js';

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

function saveDraft(input) {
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

async function searchHotTopics({ platforms } = {}) {
  const all = ['weibo', 'zhihu', 'baidu/hot', 'douyin', 'toutiao', 'bili'];
  const want = Array.isArray(platforms) && platforms.length
    ? all.filter(p => platforms.some(w => p.startsWith(String(w))))
    : all;

  const results = await Promise.all(want.map(async p => {
    try {
      const res = await fetch(`${HOT_BASE}/${p}`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) return { platform: p, error: `HTTP ${res.status}` };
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

  return { fetched_at: new Date().toISOString(), results };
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
  }
];

const HANDLERS = {
  list_recent_articles: listRecentArticles,
  get_performance_summary: getPerformanceSummary,
  list_topics: listTopics,
  search_hot_topics: searchHotTopics,
  save_topic: saveTopic,
  save_draft: saveDraft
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
