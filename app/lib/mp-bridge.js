/**
 * 平台（Docker 内）调用宿主机 opencli 桥的唯一出口。
 *
 * 分工：宿主机脚本负责「登录态 / 扫码 / 后台取数 / 双写 CSV」，
 * 本模块只负责转发，服务端路由拿到结果后复用 importMetrics() 写库。
 * 不走境外代理：host.docker.internal 是容器到宿主机的内网地址。
 */
import fs from 'node:fs';
import { validBridgeToken } from './mp-bridge-boundary.js';

const IN_DOCKER = fs.existsSync('/.dockerenv');
const DEFAULT_BRIDGE = IN_DOCKER ? 'http://host.docker.internal:19826' : 'http://127.0.0.1:19826';
const BASE = (process.env.MP_BRIDGE_URL || DEFAULT_BRIDGE).replace(/\/$/, '');
const TOKEN = process.env.MP_BRIDGE_TOKEN;
delete process.env.MP_BRIDGE_TOKEN;

export function bridgeInfo() {
  return { url: BASE, tokenConfigured: validBridgeToken(TOKEN) };
}

function friendly(err) {
  const m = String(err?.message || err);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|Timeout|timed out|AbortError|TypeError/i.test(m)) {
    return '宿主机桥接服务未启动或不可达。请在宿主机运行 node scripts/mp-bridge.mjs（或 start-mp-bridge.cmd），并确认 Chrome 浏览器桥扩展在线';
  }
  return m;
}

async function call(path, { method = 'GET', body = null, timeout = 30000 } = {}) {
  if (!validBridgeToken(TOKEN)) throw new Error('MP_BRIDGE_TOKEN is not configured; start ContentStudio through the desktop launcher or configure the host bridge');
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'X-Bridge-Token': TOKEN,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout), redirect: 'error'
    });
  } catch (err) { throw new Error(friendly(err)); }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`宿主机桥接返回异常（HTTP ${res.status}）：${text.slice(0, 160)}`); }
  if (!res.ok) throw new Error(friendly(new Error(data.error || `HTTP ${res.status}`)));
  return data;
}

/** 登录态探测：桥不可用时返回 available:false，不算接口错误。 */
export async function mpHealth() {
  try {
    const data = await call('/health', { timeout: 3000 });
    return { available: data.ok === true };
  } catch { return { available: false }; }
}
export async function mpStatus() {
  try { return { available: true, ...(await call('/status', { timeout: 20000 })) }; }
  catch (err) {
    return { available: false, loggedIn: false, error: friendly(err), url: BASE };
  }
}

/** 未登录时打开扫码页并回传二维码 PNG（data URL）。 */
export function mpLogin() {
  return call('/login', { method: 'POST', body: {}, timeout: 120000 });
}

/** 取数进度（桥内存态）。桥不可用或尚未开始取数时返回 null，调用方据此忽略即可。 */
export async function mpProgress() {
  try { return await call('/progress', { timeout: 8000 }); }
  catch { return null; }
}

/** 触发后台取数 + 网盘/平台双写；scope=all|pub|web，耗时 1~3 分钟。 */
export function mpRefresh(scope = 'all') {
  return call('/refresh', { method: 'POST', body: { scope }, timeout: 600000 });
}

/** 对标账号：按名称搜索公众号拿 fakeid（后台「查找文章」通道）。 */
export function benchmarkSearch(query) {
  return call('/benchmark-search', { method: 'POST', body: { query }, timeout: 60000 });
}

/** 对标账号：分页拉对方已发文章列表（标题/链接/时间，公开信息）。桥内自带分批与频控保护。 */
export function benchmarkList(fakeid, count = 20) {
  return call('/benchmark-list', { method: 'POST', body: { fakeid, count }, timeout: 300000 });
}

/**
 * 本账号文章清单（数据权威级第一来源）：按昵称搜自己的 fakeid 后拉已发列表，
 * publish_time 为微信记录的实际刊出时间。count 默认 100，桥内分批 + 频控。
 */
export function ownArticles(nickname, count = 100) {
  return call('/own-articles', { method: 'POST', body: { nickname, count }, timeout: 300000 });
}

/**
 * ChatGPT 封面生成（能走 opencli 就不走官方 API）：驱动 Chrome 里已登录的
 * chatgpt.com 会话画图，图片由桥落到平台数据卷 import/ 目录，返回文件名。
 * 耗时约 30~120 秒。
 */
export function chatgptImage(prompt) {
  return call('/chatgpt-image', { method: 'POST', body: { prompt }, timeout: 330000 });
}

/** 多平台浏览器桥探活（抖音 / B站 / YouTube / X / 小红书 / 视频号）。 */
export async function multiStatus() {
  try { return { available: true, ...(await call('/multi/status', { timeout: 15000 })) }; }
  catch (err) { return { available: false, error: friendly(err), url: BASE }; }
}

/** 多平台只读运营数据采集：由宿主机 opencli 拉回标准化账号与作品指标。 */
export function multiPull(opts = {}, {strictScoped=false} = {}) {
  return call('/multi/pull', { method: 'POST', body: opts, timeout: 420000, redirect: strictScoped?'error':'follow' });
}

/** 唤起前台 Chrome 登录页并回传扫码截图（不保存 Cookie，凭证留在用户 Chrome）。 */
export function multiLogin(platform) {
  return call('/multi/login', { method: 'POST', body: { platform }, timeout: 120000 });
}

/** 轮询检测指定平台是否已在 Chrome 完成扫码/登录。 */
export function multiLoginCheck(platform) {
  return call('/multi/login-check', { method: 'POST', body: { platform }, timeout: 30000 });
}

/** 辅助铺稿：打开各平台创作者上传页、自动上传成片并填好标题/文案/标签，严格停在人工点发布之前。 */
export function multiStagePublish(payload) {
  return call('/multi/stage-publish', { method: 'POST', body: payload, timeout: 180000 });
}
