/**
 * 统一出口：所有外部 HTTP 请求都走这里。
 * 代理只对配置里的境外域名生效（默认 OpenAI / ChatGPT），国内接口直连，
 * 这样微信与智谱的出口 IP 保持稳定，也允许在设置面板即时改代理而不重启。
 */
import fs from 'node:fs';
import { fetch as undiciFetch, ProxyAgent } from 'undici';
import { getSetting } from './db.js';
import { log } from './logger.js';

const IN_DOCKER = process.env.CS_IN_DOCKER === '1' || fs.existsSync('/.dockerenv');
const DEFAULT_PROXY = IN_DOCKER ? 'http://host.docker.internal:7892' : 'http://127.0.0.1:7892';
const DEFAULT_HOSTS = 'api.openai.com,chatgpt.com,api.deepseek.com';

const agents = new Map();

export function proxySettings() {
  const enabled = String(getSetting('net.proxy_enabled', process.env.CS_PROXY_ENABLED ?? '1')) !== '0';
  const url = getSetting('net.proxy_url', '') || process.env.CONTENTSTUDIO_PROXY || DEFAULT_PROXY;
  const hosts = String(getSetting('net.proxy_hosts', '') || process.env.CS_PROXY_HOSTS || DEFAULT_HOSTS)
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return { enabled, url, hosts, inDocker: IN_DOCKER };
}

function dispatcher(url) {
  if (!agents.has(url)) agents.set(url, new ProxyAgent(url));
  return agents.get(url);
}

export function needsProxy(target) {
  const { enabled, url, hosts } = proxySettings();
  if (!enabled || !url) return false;
  const host = new URL(target).hostname.toLowerCase();
  return hosts.some(h => host === h || (h.startsWith('.') && host.endsWith(h)));
}

/**
 * @param {string} target 完整 URL
 * @param {object} init  undici fetch 参数
 * @param {{useProxy?: boolean}} opts true 强制走代理 / false 强制直连
 */
const RETRYABLE = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT'
]);

/** 只保留 host + path，剥掉 query（可能含 access_token / key） */
function safeTarget(target) {
  try {
    const u = new URL(target);
    return `${u.hostname}${u.pathname}`.slice(0, 160);
  } catch {
    return String(target).split('?')[0].slice(0, 160);
  }
}

export async function externalFetch(target, init = {}, opts = {}) {
  const use = opts.useProxy === true || (opts.useProxy !== false && needsProxy(target));
  const safe = safeTarget(target);
  const finalInit = { ...init };
  if (use) finalInit.dispatcher = dispatcher(proxySettings().url);
  try {
    return await undiciFetch(target, finalInit);
  } catch (err) {
    const code = err.cause?.code || err.code || '';
    // Windows Docker 的 DNS 转发会偶发 EAI_AGAIN；此时由宿主机代理解析域名即可自愈。
    if (!use && RETRYABLE.has(code) && opts.useProxy !== false && proxySettings().enabled) {
      log.warn('net retry via proxy', { target: safe, code, proxy: Boolean(proxySettings().url) });
      try {
        return await undiciFetch(target, { ...init, dispatcher: dispatcher(proxySettings().url) });
      } catch (err2) {
        log.error('net proxy retry failed', { target: safe, code: err2.cause?.code || err2.code || '', error: String(err2.message || '').slice(0, 200) });
        err2.message = `${err2.message}（直连 ${code}，代理重试仍失败）`;
        throw err2;
      }
    }
    if (code) err.message = `${err.message}（${code}）`;
    log.error('net request failed', { target: safe, code, proxied: use, error: String(err.message || '').slice(0, 200) });
    throw err;
  }
}

export async function fetchJson(target, init = {}, opts = {}) {
  const res = await externalFetch(target, init, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 由调用方按 HTTP 状态处理 */ }
  return { res, json, text };
}

export function publicNet() {
  const s = proxySettings();
  return {
    enabled: s.enabled,
    url: s.url,
    hosts: s.hosts,
    inDocker: s.inDocker,
    openaiProxied: s.enabled && s.hosts.includes('api.openai.com')
  };
}
