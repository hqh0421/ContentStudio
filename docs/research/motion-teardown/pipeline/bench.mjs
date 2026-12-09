// usage: node bench.mjs <framesDir> <out.json> [cardsDir]
//   pacing benchmark from every <framesDir>/<id>/metrics.json written by analyze.mjs.
//   Author / title / URL come from the teardown cards when <cardsDir> is given. Also writes <out>.md (a table).
import fs from 'node:fs';
import path from 'node:path';
const [framesDir, outPath, cardsDir] = process.argv.slice(2);
if (!framesDir || !outPath) { console.error('usage: node bench.mjs <framesDir> <out.json> [cardsDir]'); process.exit(2); }
const cards = new Map();
if (cardsDir) for (const f of fs.readdirSync(cardsDir).filter((x) => x.endsWith('.json'))) { const c = JSON.parse(fs.readFileSync(path.join(cardsDir, f), 'utf8')); cards.set(c.item.external_id, c); }
const rows = [];
for (const d of fs.readdirSync(framesDir)) {
  const f = path.join(framesDir, d, 'metrics.json');
  if (!fs.existsSync(f)) continue;
  const m = JSON.parse(fs.readFileSync(f, 'utf8'));
  const c = cards.get(d.replace(/^yt_/, '')) || {};
  const it = c.item || {};
  const dur = m.duration_sec;
  const curve = m.hard_cuts_per_15s || [];
  const times = m.hard_cut_times || [];
  const first2min = curve.slice(0, 8).reduce((a, b) => a + b, 0);
  // opening rhythm: when the first hard cut lands and how many land inside the first 15 / 30 s
  rows.push({ id: d, author: it.author || '', title: (it.title || '').slice(0, 60), url: it.url || '', duration_sec: dur,
    hard_cuts: m.hard_cuts.count, cuts_per_min: m.hard_cuts.per_min, avg_shot_sec: m.hard_cuts.avg_shot_sec,
    any_changes_per_min: m.any_changes.per_min, cuts_in_first_2min: first2min,
    first_cut_sec: times.length ? +times[0].toFixed(1) : null,
    cuts_first_15s: times.filter((t) => t < 15).length, cuts_first_30s: times.filter((t) => t < 30).length,
    view: it.stats?.view, like: it.stats?.like, sampled_size: `${m.width}x${m.height}`, curve });
}
rows.sort((a, b) => b.cuts_per_min - a.cuts_per_min);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const wan = (n) => (typeof n !== 'number' ? '—' : n >= 1e8 ? (n / 1e8).toFixed(1) + ' 亿' : n >= 1e4 ? (n / 1e4).toFixed(1) + ' 万' : String(n));
fs.writeFileSync(outPath, JSON.stringify({ schema: 'contentstudio.pacing-benchmark/v1', note: '镜头切点来自 analyze.mjs 对 480p 分析副本的检测：硬切阈值 0.3，任意画面变化阈值 0.12。数值用于节奏对比，不是逐帧剪辑表；连续动画与 CG 融合的片子会被读成很慢。', rows }, null, 1) + '\n', 'utf8');
const md = ['| UP 主 | 标题 | 时长 | 硬切数 | 切/分 | 均镜(秒) | 画面变化/分 | 首个硬切(秒) | 前 15 秒刀数 | 前 30 秒刀数 | 播放 |', '|:--|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|'];
for (const r of rows) md.push(`| ${r.author} | ${r.title.replace(/\|/g, '｜').slice(0, 16)} | ${mmss(r.duration_sec)} | ${r.hard_cuts} | ${r.cuts_per_min} | ${r.avg_shot_sec} | ${r.any_changes_per_min} | ${r.first_cut_sec ?? '—'} | ${r.cuts_first_15s} | ${r.cuts_first_30s} | ${wan(r.view)} |`);
fs.writeFileSync(outPath.replace(/\.json$/, '.md'), md.join('\n') + '\n', 'utf8');
console.log(`rows=${rows.length} -> ${outPath}`);
