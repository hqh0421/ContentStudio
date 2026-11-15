/**
 * 用公众号 datacube 接口补齐文章指标。
 * 只读公众号、只更新 articles 的 reads / shares / favorites，不改标题与正文。
 *
 *   node scripts/fetch-wechat-metrics.mjs --dry-run    # 只看能补多少，不写库
 *   node scripts/fetch-wechat-metrics.mjs              # 真写
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DRY = process.argv.includes('--dry-run');
const DB_PATH = process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'contentstudio.db');

function readCreds() {
  const appid = process.env.WECHAT_APPID || '';
  const secret = process.env.WECHAT_APPSECRET || '';
  if (appid && secret) return { appid, secret };

  const file = path.join(os.homedir(), '.wx-gzh-credentials.env');
  if (!fs.existsSync(file)) {
    throw new Error(`未找到凭据：${file}（需要 WECHAT_APPID / WECHAT_APPSECRET）`);
  }
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.+?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (!env.WECHAT_APPID || !env.WECHAT_APPSECRET) {
    throw new Error('凭据文件里缺 WECHAT_APPID 或 WECHAT_APPSECRET');
  }
  return { appid: env.WECHAT_APPID, secret: env.WECHAT_APPSECRET };
}

async function getToken({ appid, secret }) {
  const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${appid}&secret=${secret}`;
  const json = await fetch(url).then(r => r.json());
  if (!json.access_token) {
    const hint = json.errcode === 40164
      ? '\n→ 到公众号后台「设置与开发 → 基本配置 → IP 白名单」把当前出口 IP 加入白名单后重试。'
      : json.errcode === 40013
        ? '\n→ AppID 不正确。'
        : json.errcode === 40125
          ? '\n→ AppSecret 不正确或已重置。'
          : '';
    throw new Error(`取 access_token 失败：${json.errcode} ${json.errmsg}${hint}`);
  }
  return json.access_token;
}

function norm(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/[*~`#|]/g, '')
    .replace(/[“”"'‘’「」：:，,。.、；;！!？?（）()《》〈〉【】\[\]\-—–_\s]/g, '')
    .toLowerCase();
}

async function fetchSummary(token, date) {
  const res = await fetch(`https://api.weixin.qq.com/datacube/getarticlesummary?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ begin_date: date, end_date: date })
  });
  const json = await res.json();
  if (json.errcode) {
    return { error: `${json.errcode} ${json.errmsg}`, list: [] };
  }
  return { list: json.list || [] };
}

async function main() {
  const creds = readCreds();
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');

  const missing = db.prepare(`
    SELECT id, no, title, title_norm, published_at
    FROM articles
    WHERE status = 'published' AND reads IS NULL AND published_at IS NOT NULL
    ORDER BY published_at
  `).all();

  console.log(`待补指标：${missing.length} 篇`);
  if (!missing.length) { db.close(); return; }

  const token = await getToken(creds);
  console.log('access_token 已获取');

  const dates = [...new Set(missing.map(a => a.published_at))];
  console.log(`涉及 ${dates.length} 个发布日期，逐日查询 datacube…`);

  const byDate = new Map();
  let okDays = 0;
  const failedDays = [];

  for (const date of dates) {
    const r = await fetchSummary(token, date);
    if (r.error) { failedDays.push(`${date}: ${r.error}`); continue; }
    okDays += 1;
    byDate.set(date, r.list);
    await new Promise(res => setTimeout(res, 220));
  }

  // 标题归一化索引：同一天可能有多篇
  const updates = [];
  for (const art of missing) {
    const list = byDate.get(art.published_at) || [];
    const hit = list.find(x => norm(x.title) === art.title_norm)
      || list.find(x => norm(x.title).startsWith(art.title_norm.slice(0, 12)) && art.title_norm.length >= 8);
    if (!hit) continue;
    updates.push({
      id: art.id,
      no: art.no,
      title: art.title,
      reads: Number(hit.int_page_read_count) || 0,
      shares: Number(hit.share_count) || 0,
      favorites: Number(hit.add_to_fav_count) || 0,
      msgid: String(hit.msgid || '')
    });
  }

  console.log(`数据日成功 ${okDays}/${dates.length}，匹配到 ${updates.length} 篇`);
  if (failedDays.length) {
    console.log('失败日期（前 8 条）：');
    failedDays.slice(0, 8).forEach(x => console.log('  ' + x));
  }

  if (!updates.length) {
    console.log('没有可写入的匹配。可能是历史数据超出接口可查范围，或标题差异过大。');
    db.close();
    return;
  }

  if (DRY) {
    console.log('\n[dry-run] 将写入：');
    updates.slice(0, 15).forEach(u => console.log(`  #${u.no} 阅读 ${u.reads} 分享 ${u.shares} 收藏 ${u.favorites}  ${u.title.slice(0, 28)}`));
    console.log(`共 ${updates.length} 篇，未写库。`);
    db.close();
    return;
  }

  const stmt = db.prepare(`
    UPDATE articles SET reads = ?, shares = ?, favorites = ?,
      msgid = COALESCE(NULLIF(?, ''), msgid),
      updated_at = datetime('now','localtime')
    WHERE id = ?
  `);
  const daily = db.prepare(`
    INSERT INTO metrics_daily(date, msgid, title, reads, shares, favorites)
    VALUES(?, ?, ?, ?, ?, ?)
    ON CONFLICT(date, msgid) DO UPDATE SET
      reads = excluded.reads, shares = excluded.shares, favorites = excluded.favorites
  `);

  db.exec('BEGIN');
  try {
    for (const u of updates) {
      stmt.run(u.reads, u.shares, u.favorites, u.msgid, u.id);
      if (u.msgid) {
        const art = missing.find(a => a.id === u.id);
        daily.run(art.published_at, u.msgid, u.title, u.reads, u.shares, u.favorites);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const after = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(reads) AS with_reads, SUM(reads) AS reads
    FROM articles WHERE status = 'published'
  `).get();
  console.log(`\n已写入 ${updates.length} 篇`);
  console.log(`当前：${after.total} 篇已发布，${after.with_reads} 篇有指标，累计阅读 ${after.reads}`);
  console.log('注：公众号接口不返回「单篇带来的关注数」，follows 保持原值不动。');
  db.close();
}

main().catch(err => {
  console.error('失败：' + err.message);
  process.exit(1);
});
