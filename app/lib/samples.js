/**
 * 爆款样本：导入、轮询收敛、纠错、拆解卡（C1-② 0.4.29 建，C1-③ 0.4.30 从 server.js 抽出）。
 * 任务链（lib/tasks.js）与路由共用同一份实现——改口径只改这里。
 *
 * 状态靠轮询驱动不靠进程内任务表：samples.status='importing' 的行由 pollSampleStatus
 * 向媒体桥查询并就地收敛，平台重启后轮询自然续上。
 */
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, transaction, getSetting } from './db.js';
import { nowStamp } from './time.js';
import { log } from './logger.js';
import { mediaStatus, mediaExtract, mediaJob, mediaProcessFile } from './media.js';
import { parseWhisperJson, cleanTranscript, generateTeardownCard } from './teardown.js';
import { textSimilarity } from './content.js';

const SAMPLE_VIEW = `
  SELECT s.*, t.clean_text IS NOT NULL AS cleaned, t.raw_text IS NOT NULL AS has_transcript,
         c.status AS card_status
  FROM samples s
  LEFT JOIN transcripts t ON t.sample_id = s.id
  LEFT JOIN teardown_cards c ON c.sample_id = s.id`;

export function listSamples() {
  return db.prepare(`${SAMPLE_VIEW} ORDER BY s.created_at DESC`).all();
}

export function getSample(id) {
  return db.prepare(`${SAMPLE_VIEW} WHERE s.id = ?`).get(Number(id));
}

export function sampleDetail(id) {
  const sample = getSample(id);
  if (!sample) return null;
  const t = db.prepare('SELECT * FROM transcripts WHERE sample_id = ?').get(sample.id);
  const c = db.prepare('SELECT * FROM teardown_cards WHERE sample_id = ?').get(sample.id);
  return {
    sample,
    transcript: t ? {
      engine: t.engine, raw_text: t.raw_text, clean_text: t.clean_text,
      cleaned_at: t.cleaned_at, edited_by: t.edited_by,
      segments: t.segments_json ? JSON.parse(t.segments_json) : null
    } : null,
    card: c ? { status: c.status, card: JSON.parse(c.card_json), model: c.model, confirmed_at: c.confirmed_at } : null
  };
}

/** 提交代下：BV 校验 → URL 幂等（error 态复用重跑）→ 桥探测（在线 + 空闲 + 工具齐）→ 202。 */
export async function startSampleImport({ url, transcribe }) {
  url = String(url || '').trim();
  const bvid = (url.match(/BV[0-9A-Za-z]{8,12}/) || [])[0];
  if (!bvid) { const e = new Error('只支持 B 站链接（未能识别 BV 号）'); e.status = 400; throw e; }
  const dup = db.prepare('SELECT id, status, title FROM samples WHERE url = ?').get(url);
  if (dup && dup.status !== 'error') {
    const e = new Error(`该链接已在样本库（#${dup.id} ${dup.status === 'importing' ? '导入中' : dup.title || ''}）`);
    e.status = 409; e.sampleId = dup.id; throw e;
  }
  const health = await mediaStatus();
  if (!health.available) { const e = new Error(health.error); e.status = 502; throw e; }
  if (health.running) { const e = new Error('媒体桥已有任务在跑（一次只跑一个），稍后再试'); e.status = 409; throw e; }
  if (health.tools && Object.values(health.tools).some(v => !v)) {
    const e = new Error('媒体桥工具不齐（yt-dlp / whisper / ffmpeg / ffprobe），先在宿主机补齐再导入'); e.status = 502; throw e;
  }
  const r = await mediaExtract(url, transcribe !== false);
  if (dup) {
    db.prepare(`UPDATE samples SET bridge_job_id = ?, status = 'importing', error = NULL, updated_at = ? WHERE id = ?`)
      .run(r.jobId, nowStamp(), dup.id);
    return { sampleId: dup.id, bridgeJobId: r.jobId, reused: true };
  }
  const info = db.prepare(`
    INSERT INTO samples (account_id, platform, bvid, url, source_mode, bridge_job_id, status)
    VALUES ('main', 'bilibili', ?, ?, 'bridge', ?, 'importing')`).run(bvid, url, r.jobId);
  return { sampleId: Number(info.lastInsertRowid), bridgeJobId: r.jobId, reused: false };
}

/**
 * 用户上传文件（抖音 / 小红书 / 视频号等其余平台唯一合规取媒体方式，C1-② ⑤）。
 * 平台把文件落进共享卷 → 桥 /process-file 处理（probe → wav → 转写）→ 与代下同一套轮询收敛。
 * url 用 upload:// 伪协议占位（samples.url 非空约束），不做去重。
 */
export async function startSampleUpload({ buffer, filename, title, platform, transcribe }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) { const e = new Error('上传内容为空'); e.status = 400; throw e; }
  const OK_EXT = ['.mp4', '.m4v', '.mov', '.webm', '.flv', '.ts', '.m4a', '.mp3', '.aac', '.wav', '.flac', '.ogg'];
  const base = path.basename(String(filename || 'upload.bin')).replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(-80) || 'upload.bin';
  const ext = path.extname(base).toLowerCase();
  if (!OK_EXT.includes(ext)) {
    const e = new Error(`不支持的文件类型 ${ext || '(无后缀)'}，支持 ${OK_EXT.join(' ')}`);
    e.status = 400; throw e;
  }
  const health = await mediaStatus();
  if (!health.available) { const e = new Error(health.error); e.status = 502; throw e; }
  if (health.running) { const e = new Error('媒体桥已有任务在跑（一次只跑一个），稍后再试'); e.status = 409; throw e; }
  const relDir = `media_samples/up-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const absDir = path.join(DATA_DIR, relDir);
  fs.mkdirSync(absDir, { recursive: true });
  fs.writeFileSync(path.join(absDir, base), buffer);
  let r;
  try {
    r = await mediaProcessFile({ relDir, file: base, title: title || undefined, transcribe: transcribe !== false });
  } catch (err) {
    fs.rmSync(absDir, { force: true, recursive: true });
    throw err;
  }
  const url = `upload://${relDir}/${base}`;
  const info = db.prepare(`
    INSERT INTO samples (account_id, platform, url, title, source_mode, bridge_job_id, status, media_dir)
    VALUES ('main', ?, ?, ?, 'upload', ?, 'importing', ?)`)
    .run(String(platform || 'upload').slice(0, 24), url, (title || base).slice(0, 200), r.jobId, relDir);
  return { sampleId: Number(info.lastInsertRowid), bridgeJobId: r.jobId };
}

/**
 * 媒体保留期清理（C1-②）：转写稿与拆解卡是资产长留；原始音视频按保留期（设置 media.retention_days，
 * 默认 30 天）清。① 过期音频资产删文件删行；② 没有任何样本引用的孤儿上传目录（上传即写 media_dir，
 * 所以孤儿 = 真没主）超过保留期整目录删。幂等，每天跑一次也安全。
 */
export function sweepExpiredMedia() {
  const days = Number(getSetting('media.retention_days', 30)) || 30;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const removed = { files: 0, dirs: 0, errors: 0 };
  const rows = db.prepare(
    "SELECT id, rel_path FROM media_assets WHERE kind IN ('audio','wav') AND retention_until IS NOT NULL AND retention_until < ?"
  ).all(nowStamp().slice(0, 10));
  for (const r of rows) {
    try {
      const p = path.join(DATA_DIR, r.rel_path);
      if (p.startsWith(path.join(DATA_DIR, 'media_samples')) && fs.existsSync(p)) { fs.rmSync(p); removed.files++; }
      db.prepare('DELETE FROM media_assets WHERE id = ?').run(r.id);
    } catch { removed.errors++; }
  }
  const mediaRoot = path.join(DATA_DIR, 'media_samples');
  if (fs.existsSync(mediaRoot)) {
    for (const d of fs.readdirSync(mediaRoot)) {
      if (!/^up-/.test(d)) continue;
      const rel = `media_samples/${d}`;
      if (db.prepare('SELECT 1 x FROM samples WHERE media_dir = ? LIMIT 1').get(rel)) continue;
      const abs = path.join(mediaRoot, d);
      let old = false;
      try { old = (Date.now() - fs.statSync(abs).mtimeMs) > days * 86400000; } catch { continue; }
      if (old) { try { fs.rmSync(abs, { recursive: true, force: true }); removed.dirs++; } catch { removed.errors++; } }
    }
  }
  if (removed.files || removed.dirs || removed.errors) log.info('media sweep', removed);
  return { ...removed, cutoff, retention_days: days };
}

/** 桥 done → 解析转写并入库；error → 落错误。幂等，可反复调用。 */function finalizeSampleFromBridge(sample, job) {
  if (job.status === 'error') {
    db.prepare("UPDATE samples SET status = 'error', error = ?, updated_at = ? WHERE id = ?")
      .run(String(job.error || '桥任务失败').slice(0, 400), nowStamp(), sample.id);
    return { status: 'error', error: job.error };
  }
  if (job.status !== 'done') return { status: job.status, steps: job.steps };

  const dirRel = job.dirRel || `media_samples/${job.id}`;
  const absDir = path.join(DATA_DIR, dirRel);
  const retentionDays = Number(getSetting('media.retention_days', 30)) || 30;
  const retentionUntil = new Date(Date.now() + retentionDays * 86400000).toISOString().slice(0, 10);
  let segs = null;
  let rawText = '';
  if (job.outputs?.transcriptJson) {
    const p = path.join(absDir, job.outputs.transcriptJson);
    if (fs.existsSync(p)) {
      segs = parseWhisperJson(fs.readFileSync(p, 'utf8'));
      if (segs) rawText = segs.map(s => s.text).join('\n');
    }
  }
  const txtPath = job.outputs?.transcriptTxt ? path.join(absDir, job.outputs.transcriptTxt) : null;
  if (!segs && txtPath && fs.existsSync(txtPath)) {
    rawText = fs.readFileSync(txtPath, 'utf8').trim();
  }
  if (!rawText) {
    db.prepare("UPDATE samples SET status = 'error', error = '桥任务完成但转写产物缺失', updated_at = ? WHERE id = ?")
      .run(nowStamp(), sample.id);
    return { status: 'error', error: '转写产物缺失' };
  }

  transaction(() => {
    db.prepare(`UPDATE samples SET title = ?, uploader = ?, duration_sec = ?, media_dir = ?, audio_path = ?,
                status = 'ready', error = NULL, updated_at = ? WHERE id = ?`)
      .run(job.meta?.title || '', job.meta?.uploader || '', job.duration || null,
           dirRel, job.outputs?.audio ? `${dirRel}/${job.outputs.audio}` : null, nowStamp(), sample.id);
    db.prepare('DELETE FROM transcripts WHERE sample_id = ?').run(sample.id);
    db.prepare('INSERT INTO transcripts (sample_id, engine, segments_json, raw_text) VALUES (?, ?, ?, ?)')
      .run(sample.id, 'whisper-small-q5_1', segs ? JSON.stringify(segs) : null, rawText);
    db.prepare('DELETE FROM media_assets WHERE sample_id = ?').run(sample.id);
    const ins = db.prepare('INSERT INTO media_assets (sample_id, kind, rel_path, bytes, source, retention_until) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [kind, file] of [
      ['audio', job.outputs?.audio], ['wav', job.outputs?.wav],
      ['transcript', job.outputs?.transcriptTxt], ['transcript_srt', job.outputs?.transcriptSrt]
    ]) {
      if (!file) continue;
      const p = path.join(absDir, file);
      // 原始音视频按保留期清（转写稿与拆解卡是资产，长留）；期数可在设置 media.retention_days 调
      ins.run(sample.id, kind, `${dirRel}/${file}`, fs.existsSync(p) ? fs.statSync(p).size : null, 'bridge',
        (kind === 'audio' || kind === 'wav') ? retentionUntil : null);
    }
  });
  log.info('sample finalized', { sampleId: sample.id, bvid: job.bvid, title: job.meta?.title });
  return { status: 'ready' };
}

/** 轮询一次：importing 才去向桥查询；其余状态直接返回现状。桥不可达时如实带 pollError。 */
export async function pollSampleStatus(sample) {
  if (sample.status !== 'importing' || !sample.bridge_job_id) {
    return { status: sample.status, error: sample.error, steps: null };
  }
  let job;
  try { job = (await mediaJob(sample.bridge_job_id)).job; }
  catch (err) { return { status: 'importing', steps: null, pollError: err.message }; }
  const out = finalizeSampleFromBridge(sample, job);
  const fresh = getSample(sample.id);
  return { ...out, steps: job.steps || [], meta: job.meta || null,
    status: fresh.status, error: fresh.error, title: fresh.title, uploader: fresh.uploader };
}

export async function cleanSampleTranscript(sample, force = false) {
  const t = db.prepare('SELECT * FROM transcripts WHERE sample_id = ?').get(sample.id);
  if (!t?.raw_text) { const e = new Error('还没有转写稿，先等代下任务完成'); e.status = 400; throw e; }
  if (t.cleaned_at && !force) { const e = new Error('已有纠错稿，重跑请带 force:true'); e.status = 409; throw e; }
  const clean = await cleanTranscript(t.raw_text);
  db.prepare('UPDATE transcripts SET clean_text = ?, cleaned_at = ?, edited_by = 0 WHERE sample_id = ?')
    .run(clean, nowStamp(), sample.id);
  return { ok: true, chars: clean.length };
}

export async function generateSampleCard(sample) {
  const t = db.prepare('SELECT * FROM transcripts WHERE sample_id = ?').get(sample.id);
  const text = t?.clean_text || t?.raw_text;
  if (!text) { const e = new Error('还没有转写稿，先等代下任务完成'); e.status = 400; throw e; }
  const { card, usage } = await generateTeardownCard({
    title: sample.title, uploader: sample.uploader, durationSec: sample.duration_sec, transcript: text
  });
  saveTeardownCard(sample.id, card, usage);
  return { card, usage };
}

export function saveTeardownCard(sampleId, card, usage = {}) {
  db.prepare(`INSERT INTO teardown_cards (sample_id, status, card_json, model)
              VALUES (?, 'draft', ?, ?)
              ON CONFLICT(sample_id) DO UPDATE SET status = 'draft', card_json = excluded.card_json,
                model = excluded.model, confirmed_at = NULL`)
    .run(sampleId, JSON.stringify(card), 'glm');
  log.info('teardown card saved', { sampleId, usage });
  return card;
}

export function setCardStatus(sampleId, action) {
  if (action === 'confirm') {
    const out = db.prepare(`UPDATE teardown_cards SET status = 'confirmed', confirmed_at = ? WHERE sample_id = ? AND status = 'draft'`)
      .run(nowStamp(), sampleId);
    if (!out.changes) { const e = new Error('没有待确认的拆解卡（可能已确认过）'); e.status = 400; throw e; }
    return { ok: true, status: 'confirmed' };
  }
  if (action === 'dismiss') {
    db.prepare(`UPDATE teardown_cards SET status = 'dismissed' WHERE sample_id = ?`).run(sampleId);
    return { ok: true, status: 'dismissed' };
  }
  const e = new Error('action 只支持 confirm / dismiss'); e.status = 400; throw e;
}

export function deleteSample(id) {
  transaction(() => {
    db.prepare('DELETE FROM transcripts WHERE sample_id = ?').run(id);
    db.prepare('DELETE FROM teardown_cards WHERE sample_id = ?').run(id);
    db.prepare('DELETE FROM media_assets WHERE sample_id = ?').run(id);
    db.prepare('DELETE FROM samples WHERE id = ?').run(id);
  });
}

/** 给「写」agent 的样本上下文：元数据 + 拆解卡要点 + 转写稿（截断）。sample 不存在抛 404。 */
export function sampleForAgent(sampleId) {
  const detail = sampleDetail(sampleId);
  if (!detail) { const e = new Error(`样本 #${sampleId} 不存在`); e.status = 404; throw e; }
  const { sample, transcript, card } = detail;
  const c = card?.card || null;
  return {
    sample_id: sample.id,
    title: sample.title,
    uploader: sample.uploader,
    duration_sec: sample.duration_sec,
    url: sample.url,
    card_status: card?.status || null,
    teardown: c ? {
      summary: c.summary,
      hook: c.hook,
      structure: c.structure,
      signature_phrases: c.signature_phrases,
      title_formula: c.title_formula,
      ending: c.ending,
      borrow: c.borrow,
      re_shell: c.re_shell
    } : null,
    transcript_excerpt: String(transcript?.clean_text || transcript?.raw_text || '').slice(0, 2400)
  };
}

/** 初稿与样本的重合检查：字符二元组 Dice（与选题查重同一实现）。
    口径如实：这是文本重合度不是抄袭判定，≥0.5 提示换壳，<0.2 提示关联太弱。 */
export function sampleOverlap(articleText, sampleId) {
  const detail = sampleDetail(sampleId);
  if (!detail) { const e = new Error(`样本 #${sampleId} 不存在`); e.status = 404; throw e; }
  const sampleText = detail.transcript?.clean_text || detail.transcript?.raw_text || '';
  const score = sampleText ? textSimilarity(articleText, sampleText) : 0;
  const verdict = score >= 0.5 ? '重合偏高：结构与句式贴得太近，必须换壳再发'
    : score >= 0.2 ? '重合适中：借鉴了骨架，表达已是自己的'
    : '关联较弱：几乎看不出参照了这条样本';
  return {
    sample_id: sampleId,
    sample_title: detail.sample.title,
    sample_url: detail.sample.url,
    score: +score.toFixed(3),
    verdict,
    re_shell: detail.card?.card?.re_shell || null
  };
}
