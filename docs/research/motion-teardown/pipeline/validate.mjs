// usage: node validate.mjs <cardsDir> [pacing-benchmark.json]
//   structural + consistency checks of every card (things the JSON Schema cannot express: id derivation, sums,
//   pacing numbers against the measured benchmark, recipe time ranges, leaked local paths). Exits 1 on failure.
import fs from 'node:fs';
import path from 'node:path';
const [cardsDir, benchPath] = process.argv.slice(2);
if (!cardsDir) { console.error('usage: node validate.mjs <cardsDir> [pacing-benchmark.json]'); process.exit(2); }
const bench = benchPath ? (JSON.parse(fs.readFileSync(benchPath, 'utf8')).rows || []) : [];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// user-profile paths, temp dirs and machine-specific working directory names must never enter an asset
const LOCAL_PATH = /[A-Za-z]:[\\/]+Users[\\/]|AppData|Local[\\/]Temp|\/tmp\/|\/home\/[^/]+\//i;
let failed = 0;
const keys = {};
for (const f of fs.readdirSync(cardsDir).filter((x) => x.endsWith('.json'))) {
  const p = path.join(cardsDir, f);
  const errs = [];
  let c;
  try { c = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { console.log(`FAIL ${f}: invalid JSON ${e.message}`); failed++; continue; }
  const it = c.item || {}, d = c.deconstruct || {}, v = c.video || {}, a = c.analysis || {};
  if (c.schema !== 'contentstudio.video-teardown/v1') errs.push('schema const');
  if (!/^vt-[a-z]+-[A-Za-z0-9_-]+$/.test(c.card_id || '')) errs.push('card_id pattern');
  if (c.card_id !== `vt-${it.source}-${it.external_id}`) errs.push('card_id != vt-<source>-<external_id>');
  for (const k of ['source', 'url', 'external_id', 'title', 'author', 'published_at', 'duration_sec', 'aspect']) if (it[k] === undefined || it[k] === '') errs.push('item.' + k + ' missing');
  if (!DATE.test(it.published_at || '')) errs.push('item.published_at not YYYY-MM-DD');
  if (!(it.duration_sec > 0)) errs.push('item.duration_sec');
  if (!/^https?:\/\/.+/.test(it.url || '')) errs.push('item.url');
  if (it.stats === undefined) errs.push('item.stats missing'); else for (const [k, x] of Object.entries(it.stats)) if (typeof x !== 'number') errs.push(`item.stats.${k} not number`);
  if (d.item_id !== `${it.source}:${it.external_id}`) errs.push('deconstruct.item_id != <source>:<external_id>');
  for (const k of ['hook', 'risk']) if (typeof d[k] !== 'string' || d[k].length < 10) errs.push('deconstruct.' + k + ' too short');
  for (const k of ['structure', 'evidence', 'borrow']) if (!Array.isArray(d[k]) || d[k].length < (k === 'structure' || k === 'evidence' ? 3 : 2)) errs.push('deconstruct.' + k + ' needs more items');
  const sm = v.shot_mix_percent;
  if (!sm) errs.push('video.shot_mix_percent missing'); else {
    if (!sm.basis) errs.push('shot_mix basis missing');
    const nums = Object.entries(sm).filter(([k, x]) => k !== 'basis' && typeof x === 'number');
    const sum = nums.reduce((s, [, x]) => s + x, 0);
    if (Math.abs(sum - 100) > 2) errs.push(`shot_mix sums to ${sum}`);
  }
  const pc = v.pacing || {};
  for (const k of ['duration_sec', 'hard_cuts', 'cuts_per_min', 'avg_shot_sec']) if (typeof pc[k] !== 'number') errs.push('video.pacing.' + k + ' not number');
  const b = bench.find((x) => x.id === it.external_id || x.id === 'yt_' + it.external_id);
  if (b && Math.abs(b.duration_sec - (pc.duration_sec || 0)) > 3) errs.push(`pacing.duration ${pc.duration_sec} vs measured ${b.duration_sec}`);
  if (b && typeof pc.hard_cuts === 'number' && pc.hard_cuts !== b.hard_cuts) errs.push(`pacing.hard_cuts ${pc.hard_cuts} vs measured ${b.hard_cuts} (copy metrics.json, do not count by hand)`);
  const recipes = v.motion_recipes;
  if (!Array.isArray(recipes) || recipes.length < 3) errs.push('motion_recipes < 3');
  else for (const [i, r] of recipes.entries()) {
    const t = Array.isArray(r.t_sec) ? r.t_sec : [r.t_sec];
    if (t.some((x) => typeof x !== 'number' || x < 0 || x > it.duration_sec + 1)) errs.push(`recipes[${i}].t_sec out of range`);
    if (!/^[a-z0-9_]+$/.test(r.recipe_key || '')) errs.push(`recipes[${i}].recipe_key pattern: ${r.recipe_key}`);
    for (const k of ['name', 'what', 'rebuild']) if (!r[k]) errs.push(`recipes[${i}].${k} missing`);
    keys[r.recipe_key] = (keys[r.recipe_key] || 0) + 1;
  }
  if (!v.text_system) errs.push('video.text_system missing');
  if (!v.adapt) errs.push('video.adapt missing');
  for (const k of ['method', 'analyzed_at', 'confidence']) if (!a[k]) errs.push('analysis.' + k + ' missing');
  const raw = fs.readFileSync(p, 'utf8');
  if (LOCAL_PATH.test(raw)) errs.push('contains local path or machine identifier');
  if (errs.length) { failed++; console.log(`FAIL ${f}: ${errs.join('; ')}`); }
  else console.log(`ok   ${f}  recipes=${recipes.length}  hook=${String(d.hook).length}字  structure=${d.structure.length}  mix=${Object.entries(sm).filter(([k]) => k !== 'basis').map(([k, x]) => k + ':' + x).join(',')}`);
}
console.log('\nrecipe keys used (' + Object.keys(keys).length + '):');
console.log(Object.entries(keys).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}×${n}`).join('  '));
console.log(`\n${failed} card(s) failed`);
process.exit(failed ? 1 : 0);
