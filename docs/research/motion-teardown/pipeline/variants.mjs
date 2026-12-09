// usage: node variants.mjs <recipeDefs.json> <variants.json>
//   variants.json = { recipeKey: ["变体说明", ...] }  -> attached to the recipe as `variants` (sub-techniques that share one motion family)
import fs from 'node:fs';
const [defsPath, vPath] = process.argv.slice(2);
const defs = JSON.parse(fs.readFileSync(defsPath, 'utf8'));
const extra = JSON.parse(fs.readFileSync(vPath, 'utf8'));
let n = 0;
for (const [key, list] of Object.entries(extra)) {
  const r = defs.recipes.find((x) => x.key === key);
  if (!r) { console.log('skip unknown recipe', key); continue; }
  r.variants = [...new Set([...(r.variants || []), ...list])];
  n += list.length;
}
fs.writeFileSync(defsPath, JSON.stringify(defs, null, 1) + '\n', 'utf8');
console.log(`variants added/kept: ${n}; recipes with variants: ${defs.recipes.filter((r) => r.variants).length}`);
