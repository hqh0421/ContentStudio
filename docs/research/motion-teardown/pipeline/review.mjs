// usage: node review.mjs <cardsDir> <id...>   -> compact human-readable dump of the given cards (for proof-reading)
import fs from 'node:fs';
import path from 'node:path';
const [cardsDir, ...ids] = process.argv.slice(2);
const W = +(process.env.W || 600); // max characters printed per long field
const s = (x) => { x = typeof x === 'string' ? x : JSON.stringify(x); return x.length > W ? x.slice(0, W) + '…' : x; };
const mmss = (t) => (Array.isArray(t) ? `${Math.floor(t[0] / 60)}:${String(Math.floor(t[0] % 60)).padStart(2, '0')}–${Math.floor(t[1] / 60)}:${String(Math.floor(t[1] % 60)).padStart(2, '0')}` : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`);
const sec = process.env.SECTIONS ? process.env.SECTIONS.split(',') : ['meta', 'hook', 'structure', 'mix', 'pacing', 'recipes', 'text', 'vi', 'adapt', 'evidence', 'borrow', 'risk', 'analysis'];
for (const id of ids) {
  const c = JSON.parse(fs.readFileSync(path.join(cardsDir, id + '.json'), 'utf8'));
  const it = c.item, v = c.video, d = c.deconstruct, a = c.analysis;
  console.log(`\n===== ${id}`);
  if (sec.includes('meta')) {
    console.log(`${it.author} | ${it.title} | ${it.published_at} | ${it.duration_sec}s | ${it.aspect} | ${it.url}`);
    console.log(`stats ${s(it.stats)} | collected ${it.stats_collected_at} | res ${it.original_resolution} | author_id ${it.author_id}`);
    console.log(`format: ${v.format} | domain: ${v.domain} | native: ${v.native_platform} | sponsor: ${v.sponsor}`);
    console.log(`DIGEST: ${it.digest}`);
  }
  if (sec.includes('hook')) console.log(`HOOK: ${d.hook}`);
  if (sec.includes('structure')) { console.log('STRUCTURE:'); d.structure.forEach((x) => console.log('  - ' + s(x))); }
  if (sec.includes('mix')) console.log(`MIX: ${s(v.shot_mix_percent)}`);
  if (sec.includes('pacing')) { const p = v.pacing; console.log(`PACING: dur ${p.duration_sec} cuts ${p.hard_cuts} cpm ${p.cuts_per_min} asl ${p.avg_shot_sec} | notes: ${s(p.rhythm_notes)}`); }
  if (sec.includes('recipes')) { console.log('RECIPES:'); v.motion_recipes.forEach((r) => console.log(`  ${mmss(r.t_sec).padEnd(11)} ${r.recipe_key} | ${r.name} | 触发: ${s(r.trigger)}`)); }
  if (sec.includes('text')) console.log(`TEXT: ${s(v.text_system)}`);
  if (sec.includes('vi')) console.log(`VI: ${s(v.visual_identity)}`);
  if (sec.includes('adapt')) console.log(`ADAPT: ${s(v.adapt)}`);
  if (sec.includes('evidence')) { console.log('EVIDENCE:'); d.evidence.forEach((x) => console.log('  - ' + s(x))); }
  if (sec.includes('borrow')) { console.log('BORROW:'); d.borrow.forEach((x) => console.log('  - ' + s(x))); }
  if (sec.includes('risk')) console.log(`RISK: ${s(d.risk)}`);
  if (sec.includes('analysis')) console.log(`ANALYSIS: ${s(a)}`);
}
