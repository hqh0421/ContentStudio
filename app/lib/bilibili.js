/**
 * B 站公开榜单（C3 0.4.32）——「找爆款」的主数据通道。
 *
 * 口径与边界（2026-12-09 实测，见 .workbuddy/memory/2026-12-09.md）：
 * - 只读公开榜单接口（热门 / 全站排行 / 知识区排行），未登录可读，直连可用（不走代理）；
 * - 关键词搜索接口被拦、单条详情 412 —— 一律不碰；
 * - 只取标题 / UP 主 / 链接 / 公开计数（播放·点赞·评论·转发·弹幕）/ 发布时间，不下视频；
 * - 单 IP 单日实测可用不代表长期可用，接口变化时如实报错，不伪造数据。
 * 全部走 net.js externalFetch（统一出口），bilibili 不在代理名单 → 直连。
 */
import { externalFetch } from './net.js';
import { log } from './logger.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

export const BILIBILI_BOARDS = [
  { id: 'bilibili-popular', label: 'B 站热门', api: 'https://api.bilibili.com/x/web-interface/popular?ps=20' },
  { id: 'bilibili-rank', label: 'B 站全站排行', api: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all' },
  { id: 'bilibili-rank-knowledge', label: 'B 站知识区排行', api: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=36&type=all' }
];

async function getJson(api, timeoutMs = 15000) {
  const res = await externalFetch(api, {
    headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`B 站接口返回非 JSON（HTTP ${res.status}）`); }
  if (j.code !== 0) throw new Error(`B 站接口 code=${j.code}（${j.message || '未知'}）`);
  return j.data;
}

function normalizeCard(source, v) {
  const bvid = v.bvid || '';
  if (!bvid) return null;
  return {
    platform: 'bilibili',
    source,
    title: String(v.title || '').trim(),
    url: `https://www.bilibili.com/video/${bvid}`,
    author: v.owner?.name || '',
    metrics: {
      plays: v.stat?.view ?? null,
      likes: v.stat?.like ?? null,
      comments: v.stat?.reply ?? null,
      shares: v.stat?.share ?? null,
      danmaku: v.stat?.danmaku ?? null,
      pubdate: v.pubdate ? new Date(v.pubdate * 1000).toISOString().slice(0, 16).replace('T', ' ') : null,
      duration_sec: v.duration ?? null
    }
  };
}

/** 拉一块榜单，返回归一化条目；单板失败抛错由聚合层汇总。 */
export async function fetchBilibiliBoard(boardId) {
  const board = BILIBILI_BOARDS.find(b => b.id === boardId);
  if (!board) throw new Error(`未知 B 站榜单：${boardId}`);
  const data = await getJson(board.api);
  const list = Array.isArray(data?.list) ? data.list : Array.isArray(data) ? data : [];
  const items = list.map(v => normalizeCard(board.id, v)).filter(Boolean);
  log.info('bilibili board fetched', { board: board.id, count: items.length });
  return { source: board.id, label: board.label, items };
}
