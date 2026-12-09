import fs from 'node:fs';
import path from 'node:path';
// usage: node build-index.mjs <cardsDir> <recipeDefs.json> <outDir> [linkPrefixForCards]
//   -> cards-index.json / cards-index.md : one row per teardown card
//   -> motion-recipes.json / motion-recipes.md : curated recipe definitions + every observed instance (auto-collected from the cards)
//      + hook patterns / structure skeletons / rhythm tiers authored in the definitions file
const [cardsDir, defsPath, outDir, linkArg] = process.argv.slice(2);
const cardsLink = linkArg || '../cards/';   // where the generated markdown lives relative to the card markdown
fs.mkdirSync(outDir, { recursive: true });
const defs = JSON.parse(fs.readFileSync(defsPath, 'utf8'));
const wan = (n) => (typeof n !== 'number' ? '—' : n >= 1e8 ? (n / 1e8).toFixed(2) + ' 亿' : n >= 1e4 ? (n / 1e4).toFixed(1) + ' 万' : String(n));
const mmss = (s) => (typeof s !== 'number' ? '—' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const tsec = (t) => (Array.isArray(t) ? (t[1] > t[0] + 0.5 ? `${mmss(t[0])}–${mmss(t[1])}` : mmss(t[0])) : mmss(t));
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');

const cards = fs.readdirSync(cardsDir).filter((f) => f.endsWith('.json')).map((f) => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(cardsDir, f), 'utf8')) }));
// landscape first, then portrait; within a group by author, then publish date (keeps the numbering stable)
const orient = (a) => { const m = String(a).split(':').map(Number); return (m.length === 2 && m[1] ? m[0] / m[1] : 1) >= 1 ? 0 : 1; };
cards.sort((a, b) => orient(a.item.aspect) - orient(b.item.aspect) || a.item.author.localeCompare(b.item.author, 'zh') || String(a.item.published_at).localeCompare(String(b.item.published_at)));

// ---------- card index ----------
const rows = cards.map((c, i) => {
  const it = c.item, v = c.video, p = v.pacing || {}, sm = v.shot_mix_percent || {};
  return {
    n: i + 1, card_id: c.card_id, file: c.file, source: it.source, url: it.url, author: it.author, title: it.title, published_at: it.published_at,
    duration_sec: it.duration_sec, aspect: it.aspect, format: v.format, domain: v.domain || '', sponsor: v.sponsor || '',
    view: it.stats?.view, like: it.stats?.like, cuts_per_min: p.cuts_per_min, avg_shot_sec: p.avg_shot_sec, hard_cuts: p.hard_cuts,
    shot_mix: Object.fromEntries(Object.entries(sm).filter(([k]) => k !== 'basis')),
    recipe_keys: (v.motion_recipes || []).map((r) => r.recipe_key), confidence: c.analysis?.confidence,
  };
});
fs.writeFileSync(path.join(outDir, 'cards-index.json'), JSON.stringify({ schema: 'contentstudio.teardown-index/v1', generated_at: defs.generated_at, note: '播放等计数为 2026-12-08 采集的公开数字；节奏指标来自 480p 分析副本上的镜头切点检测，口径见各卡 analysis 段。', cards: rows }, null, 1), 'utf8');

const md = [];
md.push('| # | UP 主 | 标题 | 形态 | 日期 | 时长 | 画幅 | 播放 | 切/分 | 均镜 | 主要画面构成 | 拆解卡 |');
md.push('|:--|:--|:--|:--|--:|--:|:--|--:|--:|--:|:--|:--|');
for (const r of rows) {
  const mix = Object.entries(r.shot_mix).sort((a, b) => b[1] - a[1]).filter(([, x]) => typeof x === 'number' && x >= 10).slice(0, 3).map(([k, x]) => `${k} ${x}%`).join('，');
  const mdName = r.file.replace(/\.json$/, '.md');
  md.push(`| ${r.n} | ${esc(r.author)} | ${esc(clip(r.title, 26))} | ${esc(r.format)} | ${r.published_at} | ${mmss(r.duration_sec)} | ${r.aspect} | ${wan(r.view)} | ${r.cuts_per_min ?? '—'} | ${r.avg_shot_sec ?? '—'} | ${esc(mix)} | [卡](${cardsLink}${mdName}) |`);
}
fs.writeFileSync(path.join(outDir, 'cards-index.md'), md.join('\n') + '\n', 'utf8');

// ---------- recipe instances ----------
// aliases live in the definitions file: per-recipe `aliases` and/or a top-level { canonicalKey: [keys used in cards] } map
const byAlias = new Map();
for (const r of defs.recipes) for (const a of [r.key, ...(r.aliases || [])]) byAlias.set(a, r.key);
for (const [canonical, list] of Object.entries(defs.aliases || {})) { if (!byAlias.has(canonical)) byAlias.set(canonical, canonical); for (const a of list) byAlias.set(a, canonical); }
const instances = {}, unmapped = {};
for (const c of cards) for (const r of c.video.motion_recipes || []) {
  const inst = { card_id: c.card_id, author: c.item.author, title: c.item.title, t_sec: r.t_sec, name: r.name, trigger: r.trigger || '', what: r.what || '', rebuild: r.rebuild || '', raw_key: r.recipe_key };
  const key = byAlias.get(r.recipe_key);
  if (!key) { (unmapped[r.recipe_key] ||= []).push(inst); continue; }
  (instances[key] ||= []).push(inst);
}
const recipes = defs.recipes.map((r, i) => ({ ...r, id: r.id || `MR-${String(i + 1).padStart(3, '0')}`, instances: instances[r.key] || [], instance_count: (instances[r.key] || []).length }));
const unused = recipes.filter((r) => !r.instance_count).map((r) => r.key);
const out = { ...defs, cards_covered: cards.map((c) => c.card_id), total_instances: Object.values(instances).reduce((s, a) => s + a.length, 0), recipes };
fs.writeFileSync(path.join(outDir, 'motion-recipes.json'), JSON.stringify(out, null, 1), 'utf8');

// ---------- recipe markdown ----------
const R = [];
R.push(`# 动效配方库（motion-recipes）`);
R.push('');
R.push(`> 由 ${cards.length} 张视频拆解卡提炼，共 ${recipes.length} 个手法、${out.total_instances} 处带时间戳的实例，另有 ${defs.hook_patterns?.length ?? 0} 种开头钩子、${defs.structure_patterns?.length ?? 0} 种整片结构骨架（${defs.generated_at}）。本文件由脚本从 \`motion-recipes.json\` 生成，改内容请改 JSON 的定义部分。`);
R.push('');
R.push('**怎么读**：「默认参数」是建议起始值（标注了来源：实测 = 本批片子里量到的；惯例 = 公开的设计规范或行业惯例；判断 = 我们的取舍建议），不是硬性标准。「纯动效可复刻」表示用 HTML/CSS/SVG 就能做；「需实拍素材」表示离不开拍摄，纯动效片只能找替代。');
R.push('');
R.push('## 分类总览');
R.push('');
R.push('| 类 | 手法数 | 实例数 | 手法 |');
R.push('|:--|--:|--:|:--|');
for (const cat of defs.categories) {
  const rs = recipes.filter((r) => r.category === cat.id);
  R.push(`| ${cat.id} ${cat.name} | ${rs.length} | ${rs.reduce((s, r) => s + r.instance_count, 0)} | ${rs.map((r) => r.name).join('、')} |`);
}
R.push('');
R.push('## 使用最多的手法');
R.push('');
R.push('| 手法 | 出现在几条片 | 实例数 |');
R.push('|:--|--:|--:|');
for (const r of [...recipes].sort((a, b) => new Set(b.instances.map((x) => x.card_id)).size - new Set(a.instances.map((x) => x.card_id)).size).slice(0, 15)) {
  R.push(`| ${r.id} ${r.name} \`${r.key}\` | ${new Set(r.instances.map((x) => x.card_id)).size} | ${r.instance_count} |`);
}
R.push('');
for (const cat of defs.categories) {
  const rs = recipes.filter((r) => r.category === cat.id);
  if (!rs.length) continue;
  R.push(`## ${cat.id} · ${cat.name}`);
  R.push('');
  R.push(cat.intro ? `${cat.intro}\n` : '');
  R.push('| ID | 手法 | 什么时候用 | 复刻成本 | 实例 |');
  R.push('|:--|:--|:--|:--|--:|');
  for (const r of rs) R.push(`| ${r.id} | ${r.name} \`${r.key}\` | ${esc(clip(r.trigger, 60))} | ${r.cost} | ${r.instance_count} |`);
  R.push('');
  for (const r of rs) {
    R.push(`### ${r.id} · ${r.name} \`${r.key}\``);
    R.push('');
    R.push(`- **是什么**：${r.definition}`);
    R.push(`- **什么时候用**：${r.trigger}`);
    R.push(`- **默认参数**：${Object.entries(r.params).map(([k, v]) => `${k}=${v}`).join('；')}`);
    R.push(`- **怎么复刻**：${r.build}`);
    if (r.variants?.length) R.push(`- **变体**：${r.variants.join('；')}`);
    if (r.hyperframes) R.push(`- **HyperFrames**：${r.hyperframes}`);
    R.push(`- **可移植性**：${r.portability}（复刻成本：${r.cost}）`);
    if (r.caution) R.push(`- **注意**：${r.caution}`);
    if (r.instances.length) {
      const perCard = new Map();
      for (const x of r.instances) { if (!perCard.has(x.card_id)) perCard.set(x.card_id, { author: x.author, title: x.title, t: [] }); perCard.get(x.card_id).t.push(tsec(x.t_sec)); }
      R.push(`- **实例**（${r.instance_count} 处）：${[...perCard.values()].map((x) => `${x.author}《${clip(x.title, 18)}》${x.t.slice(0, 4).join('、')}${x.t.length > 4 ? ` 等 ${x.t.length} 处` : ''}`).join('；')}`);
    } else R.push(`- **实例**：${r.evidence ? `未单列为动效条目。${r.evidence}` : `本批片里未观察到（${r.evidence || '仅来自制作方法调研'}）`}`);
    R.push('');
  }
}
fs.writeFileSync(path.join(outDir, 'motion-recipes.md'), R.join('\n') + '\n', 'utf8');

// ---------- hook / structure patterns (authored sections in the definitions file; card references are resolved and checked here) ----------
if (defs.hook_patterns?.length || defs.structure_patterns?.length || defs.rhythm_tiers?.length) {
  const byCard = new Map(cards.map((c) => [c.card_id, c]));
  const link = (id) => { const c = byCard.get(id); if (!c) { console.log('WARN pattern refers to unknown card', id); return `〔未知卡 ${id}〕`; } return `[${esc(c.item.author)}《${esc(clip(c.item.title, 16))}》](${cardsLink}${c.file.replace(/\.json$/, '.md')})`; };
  const P = [];
  P.push(`## 开头钩子类型`);
  P.push('');
  P.push(`> 由 ${cards.length} 条片子的前 15 秒归纳，共 ${defs.hook_patterns.length} 种。一条片子可能同时符合两种，这里按最主要的那个归类。`);
  P.push('');
  P.push('| ID | 钩子类型 | 一句话做法 | 出现在几条片 |');
  P.push('|:--|:--|:--|--:|');
  for (const h of defs.hook_patterns) P.push(`| ${h.id} | ${h.name} | ${esc(clip(h.how, 70))} | ${h.cards.length} |`);
  P.push('');
  for (const h of defs.hook_patterns) {
    P.push(`### ${h.id} · ${h.name}`);
    P.push('');
    P.push(`- **怎么做**：${h.how}`);
    P.push(`- **例子**：${h.example}`);
    P.push(`- **怎么复用**：${h.reuse}`);
    P.push(`- **实例**：${h.cards.map(link).join('；')}`);
    P.push('');
  }
  if (defs.hook_observations?.length) { P.push('**跨片观察**'); P.push(''); for (const o of defs.hook_observations) P.push(`- ${o}`); P.push(''); }
  P.push(`## 整片结构骨架`);
  P.push('');
  P.push(`> 把 ${cards.length} 条片子归成 ${defs.structure_patterns.length} 种骨架。写脚本时先选骨架，再往每一拍里挑上面的手法。`);
  P.push('');
  P.push('| ID | 骨架 | 适用 | 节奏 | 实例数 |');
  P.push('|:--|:--|:--|:--|--:|');
  for (const s of defs.structure_patterns) P.push(`| ${s.id} | ${s.name} | ${esc(s.applies)} | ${esc(s.pacing)} | ${s.cards.length} |`);
  P.push('');
  for (const s of defs.structure_patterns) {
    P.push(`### ${s.id} · ${s.name}`);
    P.push('');
    P.push(`- **适用**：${s.applies}`);
    P.push(`- **骨架**：${s.beats.map((b, i) => `${i + 1}. ${b}`).join('；')}`);
    P.push(`- **动效集中在**：${s.graphics}`);
    P.push(`- **广告位**：${s.ads}`);
    P.push(`- **收尾**：${s.ending}`);
    P.push(`- **节奏**：${s.pacing}`);
    if (s.variants?.length) P.push(`- **变体**：${s.variants.join('；')}`);
    P.push(`- **怎么复用**：${s.reuse}`);
    P.push(`- **实例**：${s.cards.map(link).join('；')}`);
    P.push('');
  }
  if (defs.rhythm_tiers?.length) {
    P.push(`## 节奏分档`);
    P.push('');
    P.push('| 档 | 名称 | 切/分 | 特征 | 片子 |');
    P.push('|:--|:--|:--|:--|:--|');
    for (const t of defs.rhythm_tiers) P.push(`| ${t.id} | ${t.name} | ${esc(t.range)} | ${esc(t.note)} | ${t.cards.map(link).join('、')} |`);
    P.push('');
  }
  fs.appendFileSync(path.join(outDir, 'motion-recipes.md'), P.join('\n'), 'utf8');
}

console.log(`cards=${cards.length} recipes=${recipes.length} instances=${out.total_instances}`);
console.log(`keys used in cards but not defined (${Object.keys(unmapped).length}): ${Object.entries(unmapped).map(([k, a]) => `${k}×${a.length}`).join(' ') || 'none'}`);
console.log(`defined but unobserved (${unused.length}): ${unused.join(' ') || 'none'}`);
