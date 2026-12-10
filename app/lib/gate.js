/**
 * D-1 发布闸门（0.4.41 起由服务端真跑）。
 *
 * 此前 gate.json 的 10 项「脚本检查」只是 10 个让用户自己勾的复选框，前端无条件提交 PASS。
 * 现在能由平台数据判定的项在这里算出结果；登记发布时服务端重算一遍，脚本项不通过不放行。
 * 判定不了的项（依赖外部索引、终版文件、语义判断）保留人工确认，前端把勾选清单传回来逐项核对。
 *
 * 口径：阈值都走设置项 gate.*（默认值见 DEFAULTS）。账号私有口径不预置——
 * 禁字表没配就转人工确认，不替账号编一份。
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, getSetting } from './db.js';
import { nowStamp } from './time.js';
import { textSimilarity, normTitle } from './content.js';

const GATE = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'gate.json'), 'utf8'));
const MEDIA_DIR = path.join(DATA_DIR, 'media');

const DEFAULTS = {
  digest_max: 120,   // 公众号摘要字数上限
  overlap_fail: 0.15, // 稿件字符三元组被单篇旧文覆盖的比例：达到即不放行
  overlap_warn: 0.05, // 达到即需确认是引用还是重复
  link_suggest: 3     // 内链建议条数
};

export function publicGateConfig() {
  const out = { banned_words: String(getSetting('gate.banned_words', '') || '') };
  for (const k of Object.keys(DEFAULTS)) out[k] = num(k);
  return out;
}

function num(key) {
  const v = Number(getSetting(`gate.${key}`, DEFAULTS[key]));
  return Number.isFinite(v) ? v : DEFAULTS[key];
}

/** 去掉 Markdown 标记与空白后的正文；保留小标题文字（闸门要连标题行一起看）。 */
function bodyText(md) {
  return String(md || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[#*>`|_]/g, '')
    .replace(/\s+/g, '');
}

function trigrams(t) {
  const s = new Set();
  for (let i = 0; i < t.length - 2; i++) s.add(t.slice(i, i + 3));
  return s;
}

function bannedWords() {
  return String(getSetting('gate.banned_words', '') || '')
    .split(/[\n\r,，、;；]+/).map(s => s.trim()).filter(Boolean);
}

const MANUAL = { status: 'manual', detail: '这一项平台判定不了，请人工确认' };

/* 每个自动检查返回 { status: pass | fail | warn | manual, detail }。
   pass 不用管；fail 不放行；warn 与 manual 要用户逐项勾确认。 */
const AUTO = {
  banned_words(a, text) {
    const words = bannedWords();
    if (!words.length) return { status: 'manual', detail: '还没配置禁字表（设置 → ⑤ D-1 闸门口径），配好后这一项自动判定；现在请人工确认敏感词' };
    const hay = String(a.title || '') + String(a.summary || '') + text;
    const hits = words.filter(w => hay.includes(w));
    return hits.length
      ? { status: 'fail', detail: `命中 ${hits.length} 个禁字：${hits.slice(0, 12).join('、')}` }
      : { status: 'pass', detail: `按禁字表（${words.length} 个词）扫过标题、摘要与正文，未命中` };
  },

  digest_length(a) {
    const max = num('digest_max');
    const s = String(a.summary || '').trim();
    if (!s) return { status: 'manual', detail: `未填摘要，公众号会默认抓取正文开头；确认可以接受再勾选（上限 ${max} 字）` };
    const n = [...s].length;
    return n > max
      ? { status: 'fail', detail: `摘要 ${n} 字，超过公众号上限 ${max} 字` }
      : { status: 'pass', detail: `摘要 ${n}/${max} 字` };
  },

  title_numbers(a, text) {
    // 标题里的数字要能在正文里找到出处；写法不同（三十 / 30）会误报，所以是「需确认」而不是直接拦
    const uniq = [...new Set([...String(a.title || '').matchAll(/\d+(?:\.\d+)?/g)].map(m => String(Number(m[0]))))];
    if (!uniq.length) return { status: 'pass', detail: '标题里没有数字' };
    const missing = uniq.filter(n => !text.includes(n));
    return missing.length
      ? { status: 'warn', detail: `正文里找不到标题中的数字：${missing.join('、')}（写法不同的话勾选确认）` }
      : { status: 'pass', detail: `标题数字 ${uniq.join('、')} 都能在正文里找到` };
  },

  images(a) {
    const md = String(a.content_md || '');
    const refs = [
      ...[...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map(m => m[1]),
      ...[...md.matchAll(/<img[^>]+src=["']([^"']+)/gi)].map(m => m[1])
    ];
    if (!refs.length) return { status: 'pass', detail: '正文没有插图' };
    const local = refs.filter(r => r.startsWith('/media/'));
    const missing = local.filter(r => {
      const m = /^\/media\/(\d+)\/([^/?#]+)$/.exec(r);
      let file = '';
      try { file = decodeURIComponent(m?.[2] || ''); } catch { file = m?.[2] || ''; }
      return !m || !fs.existsSync(path.join(MEDIA_DIR, m[1], path.basename(file)));
    });
    return missing.length
      ? { status: 'fail', detail: `${missing.length} 张本地图片的文件不在了（推上去会是裂图）：${missing.slice(0, 3).join('、')}` }
      : { status: 'pass', detail: `插图 ${refs.length} 张，本地 ${local.length} 张文件都在` };
  },

  overlap(a, text) {
    if (text.length < 60) return { status: 'manual', detail: '正文太短，没法比对，请人工确认' };
    const A = trigrams(text);
    const rows = db.prepare("SELECT id, title, content_md FROM articles WHERE status = 'published' AND id <> ?").all(a.id);
    const top = [];
    for (const r of rows) {
      const B = trigrams(bodyText(r.content_md));
      if (!B.size) continue;
      let hit = 0;
      for (const g of A) if (B.has(g)) hit += 1;
      top.push({ id: r.id, title: r.title, ratio: hit / A.size });
    }
    top.sort((x, y) => y.ratio - x.ratio);
    const fail = num('overlap_fail'), warn = num('overlap_warn');
    const worst = top[0];
    if (!worst || worst.ratio < warn) {
      return { status: 'pass', detail: `与 ${top.length} 篇已发文章比对，最高重合 ${worst ? (worst.ratio * 100).toFixed(1) : 0}%（${(warn * 100).toFixed(0)}% 起才提示）` };
    }
    const list = top.slice(0, 3).filter(x => x.ratio >= warn)
      .map(x => `《${String(x.title || '').slice(0, 24)}》${(x.ratio * 100).toFixed(1)}%`).join('；');
    return {
      status: worst.ratio >= fail ? 'fail' : 'warn',
      detail: `与旧文重合偏高：${list}（≥${(fail * 100).toFixed(0)}% 不放行；其间请确认是引用还是重复）`,
      top: top.slice(0, 3)
    };
  },

  internal_links(a, text) {
    // 内链在公众号编辑器里手工挂，平台只负责按相关度给建议
    const rows = db.prepare("SELECT id, title, published_at, reads FROM articles WHERE status = 'published' AND id <> ?").all(a.id);
    if (!rows.length) return { status: 'manual', detail: '库里还没有已发文章，没有内链可挂，勾选确认即可' };
    const head = text.slice(0, 400);
    const title = normTitle(a.title);
    const scored = rows.map(r => ({
      id: r.id, title: r.title, published_at: r.published_at, reads: r.reads,
      score: textSimilarity(head, bodyText(r.content_md).slice(0, 400)) * 0.6 + textSimilarity(title, normTitle(r.title)) * 0.4
    })).sort((x, y) => y.score - x.score);
    const picks = scored.slice(0, num('link_suggest'));
    return {
      status: 'manual',
      detail: `建议挂这 ${picks.length} 条（在公众号编辑器里挂好再勾选确认）：${picks.map(p => `《${String(p.title || '').slice(0, 20)}》`).join('')}`,
      links: picks
    };
  }
};

/** 跑一遍闸门：每一项的判定结果、不放行的项、需要人工勾确认的项。 */
export function runGate(articleId) {
  const a = db.prepare('SELECT * FROM articles WHERE id = ?').get(Number(articleId));
  if (!a) { const e = new Error('文章不存在'); e.status = 404; throw e; }
  const text = bodyText(a.content_md);
  const items = [
    ...GATE.checks.map((c, i) => {
      const fn = c.auto && AUTO[c.auto];
      return { key: 'c' + i, name: c.name, hint: c.hint, mode: fn ? 'auto' : 'manual', ...(fn ? fn(a, text) : MANUAL) };
    }),
    ...GATE.manual.map((m, i) => ({ key: 'm' + i, name: m.name, hint: m.check, mode: 'manual', status: 'manual' }))
  ];
  return {
    article_id: a.id,
    title: a.title,
    at: nowStamp(),
    items,
    failing: items.filter(c => c.status === 'fail').map(c => c.name),
    needConfirm: items.filter(c => c.status === 'manual' || c.status === 'warn').map(c => c.key)
  };
}

/** 登记发布前的服务端校验：脚本项重算一遍，不通过不放行；要人工确认的项必须逐项勾到。 */
export function assertGate(articleId, confirmed = []) {
  const gate = runGate(articleId);
  if (gate.failing.length) {
    const e = new Error(`D-1 闸门未通过：${gate.failing.join('、')}`);
    e.status = 409; e.gate = gate; throw e;
  }
  const done = new Set(confirmed.map(String));
  const lack = gate.items.filter(c => gate.needConfirm.includes(c.key) && !done.has(c.key)).map(c => c.name);
  if (lack.length) {
    const e = new Error(`还有 ${lack.length} 项没确认：${lack.join('、')}`);
    e.status = 400; e.gate = gate; throw e;
  }
  return gate;
}
