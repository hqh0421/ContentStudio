/**
 * 宿主机执行：把公众号后台最新导出的 CSV 复制进 app/data/import/（容器挂载的数据卷）。
 *
 * 只复制文件、不打开数据库，避免与运行中的容器同时写 SQLite。
 * 用法：cd app && node scripts/collect-csv.mjs
 * 可用 WECHAT_CSV_DIR 覆盖源目录；复制后在工作台「运营」点「导入最新导出数据」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSources } from '../lib/csv-sources.js';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 默认源 = 项目内 csv 双写目录（2026-12-10 起不再引用网盘地址）；WECHAT_CSV_DIR 可覆盖
const SRC = process.env.WECHAT_CSV_DIR || path.join(APP_DIR, 'data', 'csv');
const DEST = path.join(APP_DIR, 'data', 'import');

fs.mkdirSync(DEST, { recursive: true });
const sources = discoverSources(SRC);
if (!sources.length) {
  console.error(`没有在 ${SRC} 找到可识别的导出 CSV`);
  process.exit(1);
}
for (const s of sources) {
  const to = path.join(DEST, s.name);
  fs.copyFileSync(s.file, to);
  console.log(`${s.label.padEnd(8)} ${String(s.bytes).padStart(7)}B  ${s.mtime.slice(0, 10)}  <- ${s.file}`);
}
console.log(`\n已复制 ${sources.length} 个文件到 ${DEST}`);
console.log('接着在工作台「运营」页点「导入最新导出数据」，或调用 POST /api/metrics/import');
