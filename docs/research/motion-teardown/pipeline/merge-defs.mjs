// usage: node merge-defs.mjs <recipeDefs.json> <extraDefs.json>   -> merge extra categories / recipes / alias entries into the definitions
import fs from 'node:fs';
const [defsPath, extraPath] = process.argv.slice(2);
const defs = JSON.parse(fs.readFileSync(defsPath, 'utf8'));
const extra = JSON.parse(fs.readFileSync(extraPath, 'utf8'));
for (const c of extra.categories || []) if (!defs.categories.some((x) => x.id === c.id)) defs.categories.push(c);
for (const r of extra.recipes || []) {
  const i = defs.recipes.findIndex((x) => x.key === r.key);
  if (i >= 0) defs.recipes[i] = { ...defs.recipes[i], ...r }; else defs.recipes.push(r);
}
defs.aliases = defs.aliases || {};
for (const [k, list] of Object.entries(extra.aliases || {})) {
  if (!defs.recipes.some((r) => r.key === k)) { console.log('skip alias for unknown recipe', k); continue; }
  defs.aliases[k] = [...new Set([...(defs.aliases[k] || []), ...list])];
}
// whole-array sections (hook / structure patterns, rhythm tiers) are replaced wholesale when present
for (const k of ['hook_patterns', 'hook_observations', 'structure_patterns', 'rhythm_tiers']) if (Array.isArray(extra[k])) defs[k] = extra[k];
// keep recipes grouped by category so generated ids stay stable
const order = defs.categories.map((c) => c.id);
defs.recipes.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
fs.writeFileSync(defsPath, JSON.stringify(defs, null, 1) + '\n', 'utf8');
console.log(`categories=${defs.categories.length} recipes=${defs.recipes.length} aliases=${Object.values(defs.aliases).flat().length}`);
