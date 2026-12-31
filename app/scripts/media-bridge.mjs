#!/usr/bin/env node
// 宿主机媒体桥（media bridge）· v1
// 职责：接收平台（容器内）的取媒体任务，在宿主机上执行「B 站链接 → 音频 → 带时间戳转写」，
//       产物写进与容器共享的卷（app/data/media_samples/<jobId>/），平台按 jobId 轮询。
//
// 与 mp-bridge.mjs 同一套路：只绑 127.0.0.1、X-Bridge-Token 鉴权、宿主机常驻、工具全在宿主机。
// 已固化的下载配方（2026-12-09 实测，见 .workbuddy/memory/2026-12-09.md）：
//   ① 循环 yt-dlp -g（挂代理）直到签出 akamaized 直链（国内 upos 镜像本机 DNS 被拦、代理 567）；
//   ② akamaized 拒全量 GET，必须 UA+Referer(+Origin) 用 Range 分段（1MB/段），每段落盘验字节数再拼接；
//   ③ 元数据 API 直连可用，取直链要走代理；音频取最低档（64kbps 对转写够用）。
// 转写：whisper.cpp v1.9.2 的 whisper-cli + small-q5_1 + `-l zh`（口播抽检结论：拆脚本够用；
//       同音字错与繁转简由平台侧的 GLM 纠错后处理兜底，不在桥内做模型调用）。
//
// 用法：node scripts/media-bridge.mjs
// 环境变量（全部可选，有默认值）：
//   MEDIA_BRIDGE_PORT   默认 19827
//   MEDIA_BRIDGE_TOKEN  默认 local-media-bridge-token（只绑本机，改掉以防本机其他进程误调）
//   MEDIA_TOOLS_DIR     默认 D:/AI/cs-tools（内含 yt-dlp/ 与 whisper/）
//   MEDIA_FFMPEG_DIR    默认 D:/AI/ffmpeg/bin（ffmpeg.exe / ffprobe.exe）
//   MEDIA_DATA_DIR      默认 <repo>/app/data（媒体样本写到这里，容器可见 /data）
//   MEDIA_PROXY         默认 http://127.0.0.1:7892
//   MEDIA_MAX_DURATION  默认 1800（秒，超长视频拒收）

import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.MEDIA_BRIDGE_PORT || 19827);
const TOKEN = process.env.MEDIA_BRIDGE_TOKEN || 'local-media-bridge-token';
const TOOLS = process.env.MEDIA_TOOLS_DIR || 'D:/AI/cs-tools';
const FFMPEG_DIR = process.env.MEDIA_FFMPEG_DIR || 'D:/AI/ffmpeg/bin';
const DATA_DIR = process.env.MEDIA_DATA_DIR || path.resolve(__dirname, '../../app/data');
const PROXY = process.env.MEDIA_PROXY || 'http://127.0.0.1:7892';
const MAX_DURATION = Number(process.env.MEDIA_MAX_DURATION || 1800);

const YT_DLP = path.join(TOOLS, 'yt-dlp/yt-dlp.exe');
const WHISPER = path.join(TOOLS, 'whisper/bin/Release/whisper-cli.exe');
const WHISPER_MODEL = path.join(TOOLS, 'whisper/models/ggml-small-q5_1.bin');
const FFMPEG = path.join(FFMPEG_DIR, 'ffmpeg.exe');
const FFPROBE = path.join(FFMPEG_DIR, 'ffprobe.exe');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AKAMAI_HOST = 'upos-hz-mirrorakam.akamaized.net';
const CHUNK = 1024 * 1024;

const jobs = new Map(); // id -> job
let running = null; // 单飞：一次只跑一个重任务

function log(...a) { console.log(new Date().toISOString(), ...a); }

function sh(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { try { p.kill(); } catch {} }, opts.timeoutMs || 300000);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e) }); });
  });
}

function curl(args, timeoutMs = 60000) {
  return sh('curl', args, { timeoutMs });
}

function parseBvid(input) {
  const m = String(input || '').match(/BV[0-9A-Za-z]{8,12}/);
  return m ? m[0] : null;
}

// ① 循环 -g 直到 akamaized；代理失败自动回退直连（本机直连 B 站 API 可用，代理不是常开）
async function getAkamaiUrl(bvid, tries = 12) {
  for (let i = 1; i <= tries; i++) {
    const useProxy = PROXY && i % 2 === 1; // 奇数次带代理，偶数次直连，交替试探
    const args = ['-f', 'ba/b', '--no-playlist', '-g', ...(useProxy ? ['--proxy', PROXY] : []), `https://www.bilibili.com/video/${bvid}`];
    const r = await sh(YT_DLP, args, { timeoutMs: 120000 });
    const url = (r.out || '').trim().split('\n').filter(Boolean).pop();
    const host = url ? new URL(url).host : '';
    if (r.code === 0 && host === AKAMAI_HOST) return url;
    log(`  -g try${i}${useProxy ? '(proxy)' : '(direct)'} host=${host || '(none)'}`);
  }
  return null;
}

async function contentRangeTotal(url) {
  const r = await curl(['-s', '--max-time', '30', '-e', 'https://www.bilibili.com/', '-H', 'Origin: https://www.bilibili.com', '-A', UA, '-r', '0-0', '-o', 'NUL', '-D', '-', url]);
  const m = (r.out || '').split('\r\n').find((l) => l.toLowerCase().startsWith('content-range:'));
  if (!m) return null;
  const spec = m.split(':').slice(1).join(':').trim().split(/\s+/).pop();
  const total = Number(spec.split('/')[1]);
  return Number.isFinite(total) ? total : null;
}

// ② Range 分段下载，每段落盘验字节数，失败重试
async function rangedDownload(url, dest, total, onStep) {
  const fd = fs.openSync(dest, 'w');
  fs.closeSync(fd); // 截断
  let start = 0;
  let failStreak = 0;
  while (start < total) {
    const end = Math.min(start + CHUNK, total) - 1;
    const want = end - start + 1;
    const part = dest + '.part';
    const r = await curl(['-s', '--max-time', '90', '--retry', '2', '-e', 'https://www.bilibili.com/', '-H', 'Origin: https://www.bilibili.com', '-A', UA, '-r', `${start}-${end}`, '-o', part, url]);
    const got = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (r.code === 0 && got === want) {
      fs.appendFileSync(dest, fs.readFileSync(part));
      fs.rmSync(part, { force: true });
      start = end + 1;
      failStreak = 0;
      if (onStep && start % (CHUNK * 4) === 0) onStep(`已下载 ${Math.round((start / total) * 100)}%`);
    } else {
      failStreak += 1;
      if (onStep) onStep(`分段 ${start}-${end} 失败（${got}/${want}），重试 ${failStreak}`);
      if (failStreak > 8) return { ok: false, error: `分段下载连续失败：${start}-${end}（${got}/${want}）` };
    }
  }
  const size = fs.statSync(dest).size;
  return size === total ? { ok: true } : { ok: false, error: `体积不符：${size}/${total}` };
}

async function ffprobeDuration(file) {
  const r = await sh(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { timeoutMs: 60000 });
  const d = Number((r.out || '').trim());
  return Number.isFinite(d) ? d : null;
}

async function toWav16k(src, dest) {
  const r = await sh(FFMPEG, ['-y', '-v', 'error', '-i', src, '-ar', '16000', '-ac', '1', dest], { timeoutMs: 300000 });
  return r.code === 0 && fs.existsSync(dest);
}

async function transcribe(wav, outBase, onStep) {
  const r = await sh(WHISPER, ['-m', WHISPER_MODEL, '-f', wav, '-l', 'zh', '-otxt', '-osrt', '-oj', '-of', outBase], { timeoutMs: 1800000 });
  return r;
}

async function fetchMeta(bvid) {
  // 元数据：先带代理，失败回退直连（代理不是常开，本机直连 B 站 API 可用）
  let r = await sh(YT_DLP, ['-J', '--no-playlist', '--proxy', PROXY, `https://www.bilibili.com/video/${bvid}`], { timeoutMs: 120000 });
  if (r.code !== 0) {
    log('  meta 代理失败，回退直连');
    r = await sh(YT_DLP, ['-J', '--no-playlist', `https://www.bilibili.com/video/${bvid}`], { timeoutMs: 120000 });
  }
  if (r.code !== 0) return { ok: false, error: '元数据获取失败：' + (r.err || r.out || '').slice(-200) };
  try {
    const j = JSON.parse(r.out);
    return { ok: true, meta: { bvid, title: j.title || '', uploader: j.uploader || '', duration: Math.round(j.duration || 0), webpage: j.webpage_url || `https://www.bilibili.com/video/${bvid}` } };
  } catch (e) { return { ok: false, error: '元数据解析失败：' + e.message }; }
}

function findMediaFile(dir) {
  const exts = ['.mp4', '.m4v', '.mov', '.webm', '.flv', '.ts', '.m4a', '.mp3', '.aac', '.wav', '.flac', '.ogg'];
  const hit = fs.readdirSync(dir).find((f) => exts.some((e) => f.toLowerCase().endsWith(e)) && !f.endsWith('.part'));
  return hit ? path.join(dir, hit) : null;
}

async function runJob(job) {
  job.status = 'running';
  const step = (s, state = 'done', note = '') => {
    job.steps.push({ step: s, state, note, at: new Date().toISOString() });
    log(`[${job.id}] ${s} ${state} ${note}`);
  };
  let dir;
  let srcFile;

  try {
    if (job.input.relDir) {
      // 平台已把用户上传的文件放进共享卷：跳过元数据与下载，直接处理。
      if (!/^media_samples\/[A-Za-z0-9_\-]+$/.test(String(job.input.relDir))) throw new Error('relDir 不合法');
      dir = path.join(DATA_DIR, job.input.relDir);
      if (!fs.existsSync(dir)) throw new Error('目录不存在（应由平台先落盘）');
      srcFile = job.input.file ? path.join(dir, path.basename(String(job.input.file))) : findMediaFile(dir);
      if (!srcFile || !fs.existsSync(srcFile)) throw new Error('目录里没有可处理的音视频文件');
      step('probe', 'running');
      const dur0 = await ffprobeDuration(srcFile);
      if (!dur0) throw new Error('ffprobe 校验失败（不支持的格式或文件损坏）');
      if (dur0 > MAX_DURATION) throw new Error(`时长 ${Math.round(dur0)}s 超过上限 ${MAX_DURATION}s`);
      job.duration = dur0;
      job.meta = { title: job.input.title || path.basename(srcFile), uploader: '用户上传', duration: Math.round(dur0) };
      step('probe', 'done', `${dur0.toFixed(1)}s`);
    } else {
      const bvid = parseBvid(job.input.url || job.input.bvid);
      if (!bvid) throw new Error('只支持 B 站链接（未能识别 BV 号）');
      job.bvid = bvid;
      dir = path.join(DATA_DIR, 'media_samples', job.id);
      fs.mkdirSync(dir, { recursive: true });

      step('meta', 'running');
      const meta = await fetchMeta(bvid);
      if (!meta.ok) throw new Error(meta.error);
      job.meta = meta.meta;
      if (meta.meta.duration > MAX_DURATION) throw new Error(`视频 ${meta.meta.duration}s 超过上限 ${MAX_DURATION}s`);
      step('meta', 'done', `${meta.meta.title}（${meta.meta.duration}s，${meta.meta.uploader}）`);

      step('resolve', 'running', '循环取直链直到 akamaized');
      const url = await getAkamaiUrl(bvid);
      if (!url) throw new Error('多次尝试未拿到 akamaized 直链（CDN 轮换策略失效，需人工核查）');
      step('resolve', 'done');

      step('download', 'running');
      const total = await contentRangeTotal(url);
      if (!total) throw new Error('取不到 Content-Range 总长');
      srcFile = path.join(dir, 'audio.m4a');
      const dl = await rangedDownload(url, srcFile, total, (n) => step('download', 'running', n));
      if (!dl.ok) throw new Error(dl.error);
      step('download', 'done', `audio.m4a ${total}B`);

      step('probe', 'running');
      const dur = await ffprobeDuration(srcFile);
      if (!dur) throw new Error('ffprobe 校验失败（文件不完整？）');
      job.duration = dur;
      step('probe', 'done', `${dur.toFixed(1)}s`);
    }

    step('wav', 'running');
    const wav = path.join(dir, 'audio16k.wav');
    if (!(await toWav16k(srcFile, wav))) throw new Error('ffmpeg 抽 16kHz 单声道失败');
    step('wav', 'done');

    const baseName = path.basename(srcFile);
    if (job.input.transcribe !== false) {
      step('transcribe', 'running', 'whisper small-q5_1 -l zh（长片需数分钟）');
      const base = path.join(dir, 'transcript');
      const tr = await transcribe(wav, base, () => {});
      const txt = base + '.txt';
      const json = base + '.json';
      if (!fs.existsSync(txt)) throw new Error('转写无输出：' + (tr.err || '').slice(-300));
      job.outputs = { audio: baseName, wav: 'audio16k.wav', transcriptTxt: 'transcript.txt', transcriptJson: fs.existsSync(json) ? 'transcript.json' : null, transcriptSrt: fs.existsSync(base + '.srt') ? 'transcript.srt' : null };
      step('transcribe', 'done', `${((job.duration || 0) / 60).toFixed(1)} 分钟音频转写完成`);
    } else {
      job.outputs = { audio: baseName, wav: 'audio16k.wav' };
    }

    job.status = 'done';
    job.finishedAt = new Date().toISOString();
    step('done', 'done');
  } catch (e) {
    job.status = 'error';
    job.error = String(e.message || e);
    job.finishedAt = new Date().toISOString();
    job.steps.push({ step: 'error', state: 'error', note: job.error, at: new Date().toISOString() });
    log(`[${job.id}] ERROR ${job.error}`);
  }
}

function startJob(input) {
  let bvid = null;
  if (!input.relDir) {
    bvid = parseBvid(input.url || input.bvid);
    if (!bvid) return { error: '只支持 B 站链接（未能识别 BV 号）' };
  } else if (!/^media_samples\/[A-Za-z0-9_\-]+$/.test(String(input.relDir))) {
    return { error: 'relDir 不合法' };
  }
  if (running) return { error: '已有任务在跑，稍后再试', busy: true };
  const id = crypto.randomBytes(6).toString('hex');
  const job = { id, bvid, input, status: 'queued', steps: [], createdAt: new Date().toISOString() };
  jobs.set(id, job);
  running = id;
  runJob(job).finally(() => { running = null; });
  return { job };
}

function jobView(job) {
  const { id, bvid, status, steps, error, meta, duration, outputs, createdAt, finishedAt } = job;
  // dirRel：产物实际所在目录（代下任务 = media_samples/<id>；上传任务 = 平台指定的 up-* 目录）。
  // 平台收敛入库按它找转写产物，不能写死 jobId。
  const dirRel = job.input?.relDir || `media_samples/${id}`;
  return { id, bvid, status, steps, error, meta, duration, outputs, createdAt, finishedAt, dirRel };
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  if (req.headers['x-bridge-token'] !== TOKEN) return json(401, { error: 'token 不符' });
  const u = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/health') {
    return json(200, { ok: true, dataDir:path.resolve(DATA_DIR), running: running || null, jobs: jobs.size, tools: { ytDlp: fs.existsSync(YT_DLP), whisper: fs.existsSync(WHISPER), model: fs.existsSync(WHISPER_MODEL), ffmpeg: fs.existsSync(FFMPEG), ffprobe: fs.existsSync(FFPROBE) } });
  }
  if (req.method === 'POST' && (u.pathname === '/extract' || u.pathname === '/process-file')) {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      let input = {};
      try { input = JSON.parse(body || '{}'); } catch { return json(400, { error: 'body 不是 JSON' }); }
      const r = startJob(input);
      if (r.error) return json(r.busy ? 409 : 400, { error: r.error });
      json(202, { jobId: r.job.id, job: jobView(r.job) });
    });
    return;
  }
  const m = u.pathname.match(/^\/job\/([0-9a-f]+)$/);
  if (req.method === 'GET' && m) {
    const job = jobs.get(m[1]);
    if (!job) return json(404, { error: 'job 不存在' });
    return json(200, { job: jobView(job) });
  }
  json(404, { error: 'no such route' });
});

for (const f of [YT_DLP, WHISPER, WHISPER_MODEL, FFMPEG, FFPROBE]) {
  if (!fs.existsSync(f)) log('WARN 工具不存在：', f);
}
fs.mkdirSync(path.join(DATA_DIR, 'media_samples'), { recursive: true });
server.listen(PORT, '127.0.0.1', () => log(`media-bridge listening on 127.0.0.1:${PORT}（DATA_DIR=${DATA_DIR}）`));
