// usage: node schema-check.mjs <schema.json> <card.json | cardsDir> ...
//   dependency-free checker for the subset of JSON Schema (draft 2020-12) used by this project's schemas:
//   type, const, enum, pattern, minLength, minimum, minItems, maxItems, items, required, properties,
//   additionalProperties, oneOf, format=uri.  Exits 1 when any document fails.
import fs from 'node:fs';
import path from 'node:path';

const [schemaPath, ...targets] = process.argv.slice(2);
if (!schemaPath || !targets.length) { console.error('usage: node schema-check.mjs <schema.json> <card.json | cardsDir> ...'); process.exit(2); }
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const TYPES = { object: isObj, array: Array.isArray, string: (v) => typeof v === 'string', number: (v) => typeof v === 'number' && Number.isFinite(v), integer: (v) => Number.isInteger(v), boolean: (v) => typeof v === 'boolean', null: (v) => v === null };
const typeName = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const hasType = (v, t) => [].concat(t).some((x) => TYPES[x](v));

function validate(v, s, at, errs) {
  if (s.type !== undefined && !hasType(v, s.type)) { errs.push(`${at}: 应为 ${[].concat(s.type).join('|')}，实际 ${typeName(v)}`); return; }
  if (s.const !== undefined && v !== s.const) errs.push(`${at}: 必须等于 ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${at}: 必须是 ${s.enum.join(' / ')} 之一`);
  if (typeof v === 'string') {
    if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) errs.push(`${at}: 不符合 ${s.pattern}`);
    if (s.minLength !== undefined && [...v].length < s.minLength) errs.push(`${at}: 少于 ${s.minLength} 个字符`);
    if (s.format === 'uri') { try { new URL(v); } catch { errs.push(`${at}: 不是合法 URL`); } }
  }
  if (typeof v === 'number' && s.minimum !== undefined && v < s.minimum) errs.push(`${at}: 小于 ${s.minimum}`);
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${at}: 少于 ${s.minItems} 项`);
    if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${at}: 多于 ${s.maxItems} 项`);
    if (s.items) v.forEach((x, i) => validate(x, s.items, `${at}[${i}]`, errs));
  }
  if (isObj(v)) {
    for (const k of s.required || []) if (!(k in v)) errs.push(`${at}: 缺少必填项 "${k}"`);
    const props = s.properties || {};
    for (const [k, sub] of Object.entries(props)) if (k in v) validate(v[k], sub, at ? `${at}.${k}` : k, errs);
    const extra = Object.keys(v).filter((k) => !(k in props));
    if (s.additionalProperties === false) for (const k of extra) errs.push(`${at}: 多出的字段 "${k}"`);
    else if (isObj(s.additionalProperties)) for (const k of extra) validate(v[k], s.additionalProperties, `${at}.${k}`, errs);
  }
  if (s.oneOf) {
    const matched = s.oneOf.filter((sub) => { const e = []; validate(v, sub, at, e); return e.length === 0; }).length;
    if (matched !== 1) errs.push(`${at}: 必须恰好符合 ${s.oneOf.length} 个分支之一（符合 ${matched} 个）`);
  }
}

const files = [];
for (const t of targets) {
  if (fs.statSync(t).isDirectory()) for (const f of fs.readdirSync(t).filter((x) => x.endsWith('.json')).sort()) files.push(path.join(t, f));
  else files.push(t);
}
let bad = 0;
for (const f of files) {
  const errs = [];
  validate(JSON.parse(fs.readFileSync(f, 'utf8')), schema, '', errs);
  if (errs.length) { bad++; console.log(`FAIL ${path.basename(f)}`); for (const e of errs) console.log(`   - ${e}`); }
  else console.log(`ok   ${path.basename(f)}`);
}
console.log(`${files.length - bad}/${files.length} 份文档符合 ${schema.title || schema.$id || path.basename(schemaPath)}`);
process.exit(bad ? 1 : 0);
