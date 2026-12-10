/**
 * 平台（Docker 内）调用宿主机媒体桥的唯一出口（C1-② 0.4.29）。
 *
 * 分工：宿主机 media-bridge.mjs 负责「B 站链接 → 音频 → whisper 带时间戳转写」，
 * 产物写进共享卷 app/data/media_samples/<jobId>/（容器内 /data/...），
 * 本模块只转发与轮询，服务端路由负责入库。
 * 不走境外代理：host.docker.internal 是容器到宿主机的内网地址；
 * yt-dlp 的代理在桥进程内部自行处理（MEDIA_PROXY）。
 */
const BASE = (process.env.MEDIA_BRIDGE_URL || 'http://host.docker.internal:19827').replace(/\/$/, '');
const TOKEN = process.env.MEDIA_BRIDGE_TOKEN || 'local-media-bridge-token';

export function mediaBridgeInfo() {
  return { url: BASE, tokenDefault: TOKEN === 'local-media-bridge-token' };
}

function friendly(err) {
  const m = String(err?.message || err);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|Timeout|timed out|AbortError|TypeError/i.test(m)) {
    return '宿主机媒体桥未启动或不可达。请在宿主机运行 node scripts/media-bridge.mjs（或 scripts/start-media-bridge.cmd），并确认 D:/AI/cs-tools 工具在位';
  }
  return m;
}

async function call(path, { method = 'GET', body = null, timeout = 30000 } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'X-Bridge-Token': TOKEN,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout)
    });
  } catch (err) { throw new Error(friendly(err)); }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`媒体桥返回异常（HTTP ${res.status}）：${text.slice(0, 160)}`); }
  if (!res.ok) throw new Error(friendly(new Error(data.error || `HTTP ${res.status}`)));
  return data;
}

/** 媒体桥健康与工具在位探测；不可用时 available:false，不算接口错误。 */
export async function mediaStatus() {
  try { return { available: true, ...(await call('/health', { timeout: 8000 })) }; }
  catch (err) {
    return { available: false, error: friendly(err), url: BASE };
  }
}

/** 提交拆解任务：{url, transcribe} → 202 {jobId}（busy 时桥回 409，错误原样抛给路由）。 */
export function mediaExtract(url, transcribe = true) {
  return call('/extract', { method: 'POST', body: { url, transcribe }, timeout: 30000 });
}

/** 处理共享卷里已落盘的用户上传文件：{relDir, file?, title?, transcribe?} → 202 {jobId}。 */
export function mediaProcessFile(payload) {
  return call('/process-file', { method: 'POST', body: payload, timeout: 30000 });
}

/** 轮询任务状态：{job:{id,status,steps,error,meta,duration,outputs,...}}。 */
export function mediaJob(jobId) {
  return call(`/job/${encodeURIComponent(jobId)}`, { timeout: 15000 });
}
