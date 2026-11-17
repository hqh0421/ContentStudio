/**
 * 公众号后台导出 CSV 的文件名、「取最新一份」规则与 CSV 解析。
 * 纯文件系统逻辑，不依赖数据库，供运行版接口、导入脚本与宿主机桥接共用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { localStamp } from './time.js';

/**
 * 支持带引号、逗号、BOM 的 CSV。这是全项目唯一的 CSV 解析器：
 * 写库（metrics-csv.js）、导入脚本（import-wechat.mjs）、
 * 宿主机桥接（mp-bridge.mjs）都引用这一份。
 */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); field = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else if (c !== '\r') field += c;
  }
  row.push(field);
  if (row.some(x => x !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

export const CSV_FILES = [
  { key: 'publish', name: '发表记录.csv', label: '发表记录' },
  { key: 'cumulative', name: '文章累计.csv', label: '文章累计' },
  { key: 'daily', name: '文章明细.csv', label: '文章每日明细' },
  { key: 'overview', name: '每日总览.csv', label: '每日总览' },
  { key: 'readSources', name: '阅读来源.csv', label: '阅读来源' },
  { key: 'followSources', name: '关注来源.csv', label: '关注来源' },
  { key: 'conversions', name: '文章转化.csv', label: '单篇转化详情' },
  { key: 'comments', name: '文章评论.csv', label: '文章评论' },
  { key: 'promotions', name: '投流记录.csv', label: '投流记录' }
];

/** 扫描目录及其「每日数据」子目录，每类文件取 mtime 最新的一份。 */
export function discoverSources(...roots) {
  const dirs = roots.flatMap(root => [root, path.join(root, '每日数据')]);
  dirs.push('/import', '/import/每日数据');
  const found = new Map();
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const spec of CSV_FILES) {
      for (const e of entries) {
        if (!e.isFile() || e.name !== spec.name) continue;
        const file = path.join(dir, e.name);
        const stat = fs.statSync(file);
        const prev = found.get(spec.key);
        if (!prev || stat.mtimeMs > prev.mtimeMs) {
          found.set(spec.key, {
            ...spec, file, mtimeMs: stat.mtimeMs,
            mtime: localStamp(stat.mtime), bytes: stat.size
          });
        }
      }
    }
  }
  return CSV_FILES.map(f => found.get(f.key)).filter(Boolean);
}
