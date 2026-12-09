// usage: node keys.mjs <cardsDir> <recipeDefs.json>  -> every recipe_key used in cards with its name / trigger, and whether the definitions map it
import fs from 'node:fs';
import path from 'node:path';
const [cardsDir, defsPath] = process.argv.slice(2);
const defs = JSON.parse(fs.readFileSync(defsPath, 'utf8'));
const known = new Set(defs.recipes.map((r) => r.key));
for (const r of defs.recipes) for (const a of r.aliases || []) known.add(a);
for (const list of Object.values(defs.aliases || {})) for (const a of list) known.add(a);
const seen = new Map();
for (const f of fs.readdirSync(cardsDir).filter((x) => x.endsWith('.json'))) {
  const c = JSON.parse(fs.readFileSync(path.join(cardsDir, f), 'utf8'));
  for (const r of c.video.motion_recipes || []) {
    if (!seen.has(r.recipe_key)) seen.set(r.recipe_key, { key: r.recipe_key, name: r.name, trigger: String(r.trigger || '').slice(0, 70), cards: [] });
    seen.get(r.recipe_key).cards.push(c.item.author);
  }
}
const rows = [...seen.values()].sort((a, b) => (known.has(a.key) ? 1 : 0) - (known.has(b.key) ? 1 : 0));
for (const r of rows) console.log(`${known.has(r.key) ? '   ' : 'NEW'} ${r.key.padEnd(34)} ${r.name}  | ${r.trigger}  | ${[...new Set(r.cards)].join('/')}`);
