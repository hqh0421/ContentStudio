/**
 * 补齐公众号指标的命令行入口。
 * 取 token、datacube 取数、标题匹配与写库都收敛在 lib/wechat.js（唯一真源），
 * 这里只负责参数与输出，避免同一套逻辑在 CLI 和服务端各存一份。
 *
 *   node scripts/fetch-wechat-metrics.mjs --dry-run            # 只看能补多少，不写库
 *   node scripts/fetch-wechat-metrics.mjs                      # 补历史缺口
 *   node scripts/fetch-wechat-metrics.mjs --recent --days 14   # 刷新最近 14 天
 */
import { syncArticleMetrics } from '../lib/wechat.js';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const mode = args.includes('--recent') ? 'recent' : 'missing';
const daysArg = args.find(a => a.startsWith('--days='));
const days = Number(daysArg?.split('=')[1]) || 7;

async function main() {
  const r = await syncArticleMetrics({ mode, days, dryRun: DRY });
  console.log(`模式 ${r.mode} · 查询 ${r.dates} 个日期 · 成功 ${r.okDays} 天`);
  if (r.samples.length) {
    console.log('匹配样例：');
    r.samples.forEach(s => console.log('  ' + s));
  }
  if (r.failed.length) {
    console.log('取数失败（前 5 条）：');
    r.failed.forEach(x => console.log('  ' + x));
  }
  console.log(`匹配 ${r.matched} 篇${DRY ? '（dry-run，未写库）' : `，已写回 ${r.updated} 篇`}`);
  if (!r.matched && r.okDays === 0) {
    console.log('提示：如果错误是 40164，请到公众号后台把本机出口 IP 加入白名单后重试。');
  }
}

main().catch(err => {
  console.error('失败：' + err.message);
  process.exit(1);
});
