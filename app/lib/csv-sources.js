/**
 * 公众号后台导出 CSV 的文件名与「取最新一份」规则。
 * 纯文件系统逻辑，不依赖数据库，供运行版接口与宿主机收集脚本共用。
 */
import fs from 'node:fs';
import path from 'node:path';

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
            mtime: stat.mtime.toISOString(), bytes: stat.size
          });
        }
      }
    }
  }
  return CSV_FILES.map(f => found.get(f.key)).filter(Boolean);
}
