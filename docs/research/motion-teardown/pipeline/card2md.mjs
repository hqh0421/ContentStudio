import fs from 'node:fs';
import path from 'node:path';
// usage: node card2md.mjs <cardsDir> <outDir>  -> renders every *.json card to a same-named .md
const [cardsDir, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const mmss = (s) => (typeof s !== 'number' ? String(s) : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const wan = (n) => (typeof n !== 'number' ? '—' : n >= 1e8 ? (n / 1e8).toFixed(2) + ' 亿' : n >= 1e4 ? (n / 1e4).toFixed(1) + ' 万' : String(n));
const list = (a) => (Array.isArray(a) ? a : []).map((x) => `- ${x}`).join('\n');
const li = (a) => (a && typeof a === 'object' && !Array.isArray(a)) ? Object.entries(a).filter(([k]) => k !== 'basis').map(([k, v]) => `- **${k}**：${Array.isArray(v) ? v.join('；') : v}`).join('\n') : '';
// fields below may arrive as a string, an array or an object depending on who wrote the card
const arr = (a) => (Array.isArray(a) ? a : a && typeof a === 'object' ? Object.values(a) : a ? [a] : []);
const block = (a) => (typeof a === 'string' ? a : Array.isArray(a) ? a.map((x) => `- ${x}`).join('\n') : li(a));
// a table cell must stay on one line and must not contain pipes
const cell = (x) => String(x ?? '').replace(/\|/g, '\\|').replace(/\s*\n+\s*/g, ' ').trim();

for (const f of fs.readdirSync(cardsDir).filter((x) => x.endsWith('.json'))) {
  const c = JSON.parse(fs.readFileSync(path.join(cardsDir, f), 'utf8'));
  const it = c.item || {}, d = c.deconstruct || {}, v = c.video || {}, a = c.analysis || {};
  const p = v.pacing || {};
  const st = it.stats || {};
  const lines = [];
  lines.push(`# ${it.title || ''}`);
  lines.push('');
  lines.push(`> ${it.author || ''} · ${it.source || ''} · ${it.published_at || ''} · ${mmss(it.duration_sec)} · ${it.aspect || ''} · ${wan(st.view ?? it.stats?.view)} 播放`);
  lines.push(`> ${it.url || ''}`);
  lines.push('');
  lines.push(`**一句话**：${it.digest || ''}`);
  lines.push('');
  lines.push('## 钩子');
  lines.push(d.hook || '');
  lines.push('');
  lines.push('## 结构时间轴');
  lines.push(list(d.structure));
  lines.push('');
  lines.push('## 画面构成');
  const sm = v.shot_mix_percent || {};
  lines.push(Object.entries(sm).filter(([k]) => k !== 'basis').map(([k, x]) => `${k} ${x}%`).join(' · '));
  if (sm.basis) lines.push(`\n> ${sm.basis}`);
  lines.push('');
  lines.push('## 剪辑节奏');
  lines.push(`时长 ${mmss(p.duration_sec ?? it.duration_sec)}；硬切点 ${p.hard_cuts ?? '—'} 个，每分钟 ${p.cuts_per_min ?? '—'} 刀，平均镜头 ${p.avg_shot_sec ?? '—'} 秒。`);
  if (Array.isArray(p.rhythm_curve_per_15s)) lines.push(`\n每 15 秒切点数：${p.rhythm_curve_per_15s.join(' ')}`);
  if (p.rhythm_notes) lines.push(`\n${p.rhythm_notes}`);
  lines.push('');
  lines.push('## 动效手法清单');
  lines.push('| 时间 | 手法 | 触发时机 | 画面里是什么 | 怎么复刻 |');
  lines.push('|:--|:--|:--|:--|:--|');
  for (const r of v.motion_recipes || []) {
    const t = Array.isArray(r.t_sec) ? (r.t_sec[1] && r.t_sec[1] !== r.t_sec[0] ? `${mmss(r.t_sec[0])}–${mmss(r.t_sec[1])}` : mmss(r.t_sec[0])) : mmss(r.t_sec);
    lines.push(`| ${t} | ${cell(r.name)}${r.recipe_key ? ` \`${r.recipe_key}\`` : ''} | ${cell(r.trigger)} | ${cell(r.what)} | ${cell(r.rebuild)} |`);
  }
  lines.push('');
  lines.push('## 文字系统');
  lines.push(block(v.text_system) || '—');
  lines.push('');
  lines.push('## 视觉识别');
  const vi = (v.visual_identity && typeof v.visual_identity === 'object' && !Array.isArray(v.visual_identity)) ? v.visual_identity : { summary: v.visual_identity };
  if (vi.palette_guess) lines.push(`色板（目测）：${arr(vi.palette_guess).join('、')}`);
  if (vi.palette_note) lines.push(`\n> ${vi.palette_note}`);
  if (vi.motifs) lines.push(`\n反复出现的视觉母题：${arr(vi.motifs).join('、')}`);
  const viRest = Object.entries(vi).filter(([k]) => !['palette_guess', 'palette_note', 'motifs'].includes(k));
  if (viRest.length) lines.push(`\n${viRest.map(([k, x]) => `- **${k}**：${Array.isArray(x) ? x.join('；') : x}`).join('\n')}`);
  lines.push('');
  lines.push(`## 声音\n${block(v.sound) || '【未验证：未做音频分析】'}`);
  lines.push('');
  lines.push('## 可借壳点');
  lines.push(block(d.borrow) || '—');
  lines.push('');
  lines.push('## 风险');
  lines.push(block(d.risk) || '—');
  lines.push('');
  lines.push('## 三平台改造');
  lines.push(block(v.adapt) || '—');
  lines.push('');
  lines.push('## 可核对依据');
  lines.push(block(d.evidence) || '—');
  lines.push('');
  lines.push('---');
  lines.push(`分析日期 ${a.analyzed_at || ''} · 置信度：${a.confidence || ''}`);
  lines.push(`\n方法：${a.method || ''}`);
  if (a.limits) lines.push(`\n局限：${arr(a.limits).join('；')}`);
  fs.writeFileSync(path.join(outDir, f.replace(/\.json$/, '.md')), lines.join('\n') + '\n', 'utf8');
  console.log('wrote', f.replace(/\.json$/, '.md'));
}
