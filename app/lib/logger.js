/**
 * 轻量结构化日志（0.4.25）
 *
 * 设计取舍：不引第三方日志库（winston/pino），保持零依赖、可被所有 lib 安全引用。
 * - 分级由 CS_LOG_LEVEL 控制（debug < info < warn < error，默认 info）
 * - 每次请求/异步任务有 traceId，由 AsyncLocalStorage 贯穿，跨模块可关联
 * - 双输出：stdout（Docker json-file 收集）+ DATA_DIR/logs/YYYY-MM-DD.log（按天轮转）
 * - 单行 JSON，便于 grep / 采集；敏感字段（apiKey/token/authorization）强制脱敏
 *
 * 用法：
 *   import { log, withTrace, getTrace } from './logger.js';
 *   log.info('task done', { run_id: id, ms: 12 });
 *   await withTrace('req', () => handler());   // 或 express 中间件：traceMiddleware
 */
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = LEVELS[String(process.env.CS_LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

let dayKey = '';
let stream = null;

function openStream() {
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (key === dayKey && stream) return;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch { /* 只读目录时退化为仅 stdout */ }
  if (stream) { try { stream.end(); } catch { /* ignore */ } }
  dayKey = key;
  try {
    stream = fs.createWriteStream(path.join(LOG_DIR, `contentstudio-${key}.log`), { flags: 'a' });
    stream.on('error', () => { stream = null; }); // 写盘失败不影响 stdout
  } catch {
    stream = null;
  }
}

const REDACT = /^(api[_-]?key|authorization|token|access[_-]?token|secret|password|cookie|set[_-]?cookie)$/i;
/** 递归脱敏：命中敏感键用 *** 替换；字符串值里的 Bearer xxx 也打码 */
function scrub(value, depth = 0) {
  if (depth > 5) return '[depth]';
  if (value == null) return value;
  if (Array.isArray(value)) return value.map(v => scrub(v, depth + 1));
  if (typeof value === 'string') {
    return value.replace(/(Bearer\s+)\S+/gi, '$1***').replace(/(api[_-]?key\s*[=:]\s*)\S+/gi, '$1***');
  }
  if (typeof value === 'object' && !(value instanceof Error)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = REDACT.test(k) ? '***' : scrub(v, depth + 1);
    return out;
  }
  return value;
}

const store = new AsyncLocalStorage();

/** 生成一次请求/任务的 traceId，格式 tr_<时间><随机>（短、可读、够唯一） */
export function newTrace(prefix = 'tr') {
  return `${prefix}_${Date.now().toString(36)}${randomUUID().slice(0, 4)}`;
}

/** 在某段异步作用域内绑定 traceId */
export function withTrace(trace, fn) {
  return store.run(trace, fn);
}

export function getTrace() {
  return store.getStore() || '';
}

/** 供 express 使用：从 X-Request-Id 继承或新建，并写入响应头便于用户报障时提供 */
export function traceMiddleware(req, res, next) {
  const trace = String(req.headers['x-request-id'] || '').slice(0, 64) || newTrace('req');
  res.setHeader('X-Request-Id', trace);
  store.run(trace, () => next());
}

function emit(level, msg, ctx) {
  if (LEVELS[level] < MIN) return;
  const rec = {
    ts: new Date().toISOString(),
    level: level.toUpperCase(),
    trace: getTrace(),
    msg: String(msg)
  };
  if (ctx && typeof ctx === 'object') {
    const clean = scrub(ctx);
    if (Object.keys(clean).length) rec.ctx = clean;
  }
  let line;
  try { line = JSON.stringify(rec); } catch { line = JSON.stringify({ ts: rec.ts, level: rec.level, trace: rec.trace, msg: String(msg) }); }
  const out = line + '\n';
  // 统一走 stdout：Docker json-file 会合并 stdout/stderr，双写会让 warn/error 在 docker logs 里重复。
  process.stdout.write(out);
  openStream();
  if (stream && !stream.destroyed) stream.write(out);
}

function makeLogger(scope = '') {
  const wrap = (level) => (msg, ctx) => emit(level, scope ? `[${scope}] ${msg}` : msg, ctx);
  return {
    debug: wrap('debug'),
    info: wrap('info'),
    warn: wrap('warn'),
    error: wrap('error'),
    /** 带 scope 的子 logger，便于按模块过滤：log.child('llm').error(...) */
    child: (name) => makeLogger(scope ? `${scope}:${name}` : name)
  };
}

export const log = makeLogger();
export default log;
