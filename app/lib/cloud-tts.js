/**
 * 云端原声克隆 BYOK 适配层（可选加速方案，与免费 Google Colab T4 并行共存）
 *
 * 支持 4 类服务商（凭据仅存本地 SQLite settings，不进代码库）：
 *   1. siliconflow — 硅基流动 FunAudioLLM/CosyVoice2-0.5B（支持本地 WAV 零样本直传）
 *   2. fish_audio  — Fish Audio v1/tts（支持 reference_id 或本地参考音频）
 *   3. dashscope   — 阿里云百炼 CosyVoice v2（使用已复刻音色 voice_id）
 *   4. custom      — 自建 CosyVoice2 / IndexTTS / OpenAI 兼容语音服务
 *
 * 永久铁律：1.0x 原速零压缩 + 自然 0.28s 呼吸气口顺排 + -16 LUFS 广播响度标准化。
 */
import fs from 'node:fs';
import path from 'node:path';
import { getSetting, setSetting } from './db.js';
import { runCmdCapture } from './drive-cli.js';

export const CLOUD_TTS_PRESETS = {
  siliconflow: {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow (CosyVoice2 零样本)',
    baseUrl: 'https://api.siliconflow.cn/v1/audio/speech',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    needVoiceId: false,
    hint: '直接传本地声纹母带 WAV 零样本克隆，无需提前建音色，适合国内直连'
  },
  fish_audio: {
    id: 'fish_audio',
    label: 'Fish Audio (高质量克隆)',
    baseUrl: 'https://api.fish.audio/v1/tts',
    model: 'speech-1.6',
    needVoiceId: true,
    hint: '在 fish.audio 上传母带拿到 reference_id 填入即可，自然度高'
  },
  dashscope: {
    id: 'dashscope',
    label: '阿里云百炼 DashScope (CosyVoice)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/audio/speech',
    model: 'cosyvoice-v2',
    needVoiceId: true,
    hint: '填入百炼 API Key 与已复刻音色 voice_id，国内低延迟稳定'
  },
  custom: {
    id: 'custom',
    label: '自定义 / 自建 GPU 克隆接口 (OpenAI 兼容)',
    baseUrl: 'http://127.0.0.1:9880/v1/audio/speech',
    model: 'cosyvoice2',
    needVoiceId: false,
    hint: '可对接自建 CosyVoice2 / IndexTTS / GPT-SoVITS / 任意兼容 /v1/audio/speech 服务'
  }
};

export function getCloudTtsConfig({ includeKey = false } = {}) {
  const provider = String(getSetting('tts_cloud.provider', 'siliconflow') || 'siliconflow');
  const preset = CLOUD_TTS_PRESETS[provider] || CLOUD_TTS_PRESETS.siliconflow;
  const apiKey = String(getSetting('tts_cloud.api_key', '') || '').trim();
  const baseUrl = String(getSetting('tts_cloud.base_url', '') || '').trim() || preset.baseUrl;
  const model = String(getSetting('tts_cloud.model', '') || '').trim() || preset.model;
  const voiceId = String(getSetting('tts_cloud.voice_id', '') || '').trim();
  return {
    provider: preset.id,
    label: preset.label,
    baseUrl,
    model,
    voiceId,
    hasApiKey: Boolean(apiKey),
    ...(includeKey ? { apiKey } : {}),
    ready: Boolean(baseUrl && (apiKey || provider === 'custom') && (!preset.needVoiceId || voiceId)),
    presets: Object.values(CLOUD_TTS_PRESETS)
  };
}

export function saveCloudTtsConfig({ provider, baseUrl, model, voiceId, apiKey } = {}) {
  if (provider && CLOUD_TTS_PRESETS[provider]) {
    setSetting('tts_cloud.provider', provider);
  }
  if (typeof baseUrl === 'string') setSetting('tts_cloud.base_url', baseUrl.trim());
  if (typeof model === 'string') setSetting('tts_cloud.model', model.trim());
  if (typeof voiceId === 'string') setSetting('tts_cloud.voice_id', voiceId.trim());
  if (typeof apiKey === 'string' && apiKey.trim() !== '__KEEP__') {
    setSetting('tts_cloud.api_key', apiKey.trim());
  }
  return getCloudTtsConfig();
}

async function synthesizeOneSegment(cfg, { text, refAudioPath, refText }) {
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  let body;
  if (cfg.provider === 'siliconflow') {
    const b64 = refAudioPath && fs.existsSync(refAudioPath)
      ? `data:audio/wav;base64,${fs.readFileSync(refAudioPath).toString('base64')}`
      : '';
    body = {
      model: cfg.model || 'FunAudioLLM/CosyVoice2-0.5B',
      input: text,
      response_format: 'wav',
      sample_rate: 44100,
      speed: 1.0,
      ...(cfg.voiceId ? { voice: cfg.voiceId } : {}),
      ...(b64 && !cfg.voiceId ? { references: [{ audio: b64, text: refText || '' }] } : {})
    };
  } else if (cfg.provider === 'fish_audio') {
    body = {
      text,
      format: 'wav',
      latency: 'normal',
      ...(cfg.voiceId ? { reference_id: cfg.voiceId } : {})
    };
  } else {
    body = {
      model: cfg.model || 'cosyvoice-v2',
      input: text,
      voice: cfg.voiceId || 'default',
      response_format: 'wav',
      speed: 1.0
    };
  }

  const res = await fetch(cfg.baseUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000)
  });
  if (!res.ok) {
    const errTxt = (await res.text().catch(() => '')).slice(0, 260);
    throw Object.assign(new Error(`云端语音 API 请求失败 (${res.status})：${errTxt || res.statusText}`), { status: 502 });
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length < 256) throw Object.assign(new Error('云端语音 API 返回音频为空'), { status: 502 });
  return buf;
}

async function probeAudioDuration(file, cwd) {
  const r = await runCmdCapture('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { cwd });
  const d = Number(String(r.out || '').trim());
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/** 逐句调用云端克隆 API（1.0x 原速 + 0.28s 呼吸气口）并输出标准 48kHz -16 LUFS WAV 与 _report.json */
export async function synthesizeCloudTrack({ segments, refAudioPath, refText, outWavPath, cwd }) {
  const cfg = getCloudTtsConfig({ includeKey: true });
  if (!cfg.ready) {
    throw Object.assign(new Error(`云端原声 API 尚未配齐（${cfg.label}）：请先填写 API Key${cfg.presets.find(p => p.id === cfg.provider)?.needVoiceId ? ' 和音色 ID' : ''}`), { status: 400 });
  }
  const tmpDir = path.join(path.dirname(outWavPath), `_cloud_tmp_${Date.now().toString(36)}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const reportSegs = [];
  const concatParts = [];
  let cursor = 0.2;

  try {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const gap = i === 0 ? 0.2 : Number(seg.pause_before ?? 0.28);
      if (gap > 0.01) {
        const silFile = path.join(tmpDir, `sil_${String(i).padStart(2, '0')}.wav`);
        const sr = await runCmdCapture('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', gap.toFixed(3), '-c:a', 'pcm_s16le', silFile], { cwd });
        if (sr.code === 0) concatParts.push(silFile);
        if (i > 0) cursor += gap;
      }
      const rawBuf = await synthesizeOneSegment(cfg, { text: seg.text, refAudioPath, refText });
      const rawFile = path.join(tmpDir, `raw_${String(i).padStart(2, '0')}.wav`);
      const normSeg = path.join(tmpDir, `seg_${String(i).padStart(2, '0')}.wav`);
      fs.writeFileSync(rawFile, rawBuf);
      const cr = await runCmdCapture('ffmpeg', ['-y', '-i', rawFile, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', normSeg], { cwd });
      if (cr.code !== 0) throw new Error(`音频转码失败：${cr.err.slice(-220)}`);
      const dur = await probeAudioDuration(normSeg, cwd);
      const start = Number(cursor.toFixed(3));
      const end = Number((start + dur).toFixed(3));
      cursor = end;
      concatParts.push(normSeg);
      reportSegs.push({ id: seg.id, start, end, raw_dur: Number(dur.toFixed(2)), tempo: 1.0, fit_dur: Number(dur.toFixed(2)), text: seg.text });
    }

    const tailSil = path.join(tmpDir, 'sil_tail.wav');
    await runCmdCapture('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '0.45', '-c:a', 'pcm_s16le', tailSil], { cwd });
    concatParts.push(tailSil);

    const listFile = path.join(tmpDir, 'concat.txt');
    fs.writeFileSync(listFile, concatParts.map(p => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
    const mergedRaw = path.join(tmpDir, 'merged.wav');
    const mr = await runCmdCapture('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:a', 'pcm_s16le', mergedRaw], { cwd });
    if (mr.code !== 0) throw new Error(`音频拼接失败：${mr.err.slice(-220)}`);

    fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
    const lr = await runCmdCapture('ffmpeg', ['-y', '-i', mergedRaw, '-ac', '1', '-ar', '48000', '-af', 'highpass=f=70,loudnorm=I=-16:TP=-1.5:LRA=11', outWavPath], { cwd });
    if (lr.code !== 0) throw new Error(`响度标准化失败：${lr.err.slice(-220)}`);

    const totalDur = Number((await probeAudioDuration(outWavPath, cwd) || cursor + 0.45).toFixed(2));
    const report = { engine: `cloud:${cfg.provider}`, model: cfg.model, total_duration: totalDur, segments: reportSegs };
    const repPath = outWavPath.replace(/\.wav$/i, '_report.json');
    fs.writeFileSync(repPath, JSON.stringify(report, null, 2), 'utf8');
    return { outWavPath, report };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
