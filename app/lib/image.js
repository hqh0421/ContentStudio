/**
 * 封面生成：同一个入口支持 ChatGPT（gpt-image-1 / dall-e-3，走本机代理）
 * 与智谱 CogView（直连）。产物落到 data/media/<article_id>/ 并写回稿件封面。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { db, DATA_DIR, getSetting } from './db.js';
import { externalFetch, fetchJson } from './net.js';
import { chatgptImage } from './mp-bridge.js';
import { plainText } from './content.js';

const OPENAI_BASE = 'https://api.openai.com/v1';
const ZHIPU_BASE = 'https://open.bigmodel.cn/api/paas/v4';

function envKey(name) {
  return process.env[name] || '';
}

function resolveKey(provider) {
  const own = getSetting('image.api_key', '');
  if (own) return { key: own, source: '设置面板（封面专用）' };
  const agentKey = getSetting('agent.api_key', '');
  const agentProvider = getSetting('agent.provider', 'zhipu');
  if (agentKey && agentProvider === provider) return { key: agentKey, source: '复用模型设置' };
  if (provider === 'openai') {
    return { key: envKey('OPENAI_API_KEY') || envKey('IMAGE_OPENAI_API_KEY'), source: '环境变量' };
  }
  return { key: envKey('GLM_API_KEY') || envKey('ZHIPU_API_KEY'), source: '环境变量' };
}

/** auto：填了 OpenAI key 就优先 ChatGPT，否则用智谱（免费且国内直连）。
    显式选 chatgpt 时走浏览器会话（opencli），无需任何 Key。 */
export function imageConfig() {
  const chosen = getSetting('image.provider', 'auto') || 'auto';
  const openai = resolveKey('openai');
  const zhipu = resolveKey('zhipu');
  let provider = chosen;
  if (provider === 'auto') provider = openai.key ? 'openai' : 'zhipu';

  if (provider === 'chatgpt') {
    return {
      provider: 'chatgpt', auto: chosen === 'auto',
      label: 'ChatGPT（浏览器会话·opencli）', model: 'chatgpt-web',
      baseUrl: '', apiKey: '', keySource: '无需 Key（Chrome 已登录 ChatGPT 即可）',
      ready: true,
      openaiKeyPresent: Boolean(openai.key), zhipuKeyPresent: Boolean(zhipu.key)
    };
  }

  // 换通道时忽略另一家的模型名，避免拿 cogview-3-flash 去请求 OpenAI
  const storedModel = getSetting('image.model', '');
  const defaultModel = provider === 'openai' ? 'gpt-image-1' : 'cogview-3-flash';
  const fits = storedModel && (provider === 'openai'
    ? /^(gpt-image|dall-e)/i.test(storedModel)
    : /^cogview/i.test(storedModel));
  const model = fits ? storedModel : defaultModel;
  const found = provider === 'openai' ? openai : zhipu;
  return {
    provider,
    auto: chosen === 'auto',
    label: provider === 'openai' ? 'ChatGPT / OpenAI' : '智谱 CogView',
    model,
    baseUrl: provider === 'openai' ? OPENAI_BASE : ZHIPU_BASE,
    apiKey: found.key,
    keySource: found.key ? found.source : '',
    ready: Boolean(found.key),
    openaiKeyPresent: Boolean(openai.key),
    zhipuKeyPresent: Boolean(zhipu.key)
  };
}

export function publicImage() {
  const c = imageConfig();
  return {
    provider: c.auto ? 'auto' : c.provider,
    effective: c.provider,
    label: c.label,
    model: c.model,
    ready: c.ready,
    keySource: c.keySource,
    keyTail: c.apiKey ? c.apiKey.slice(-4) : '',
    openaiKeyPresent: c.openaiKeyPresent,
    zhipuKeyPresent: c.zhipuKeyPresent
  };
}

const STYLE = '暖色编辑部视觉：暖纸色底、珊瑚橙点缀、极简几何与柔和光影，留白充足，'
  + '科技与商业气质，扁平插画质感，不要出现任何文字、字母、数字、水印或品牌 logo，'
  + '横版构图，主体居中偏右，适合作为公众号头条封面被裁切。';

export function buildPrompt(article, extra = '') {
  const core = `文章标题：${article.title}。摘要：${plainText(article.summary || article.content_md, 90) || '暂无'}。`;
  return `${STYLE}\n主题参考：${core}\n${String(extra || '').slice(0, 300)}`.trim();
}

function imageExt(buf) {
  if (buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  return '';
}

async function downloadImage(url) {
  const res = await externalFetch(url, { signal: AbortSignal.timeout(45000) });
  if (!res.ok) throw new Error(`封面下载失败：HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 10 * 1024 * 1024) throw new Error('封面超过 10MB，公众号素材上传会失败');
  return buf;
}

/** 供文章清单同步使用：下载微信 CDN 封面图，失败返回 null（不阻塞同步） */
export async function tryDownloadCover(url) {
  if (!url) return null;
  try {
    const buf = await downloadImage(url);
    return imageExt(buf) ? buf : null;
  } catch { return null; }
}

async function callProvider(cfg, prompt) {
  // ChatGPT 浏览器会话通道（opencli）：无 Key 依赖，桥把生成图落到 import/ 目录
  if (cfg.provider === 'chatgpt') {
    const r = await chatgptImage(prompt);
    if (!r.ok) throw new Error(`ChatGPT（浏览器会话）：${r.error}`);
    const buf = fs.readFileSync(path.join(DATA_DIR, 'import', path.basename(r.file)));
    if (!buf.length) throw new Error('ChatGPT 生成的封面文件为空，请重试');
    return buf;
  }
  const isOpenai = cfg.provider === 'openai';
  // 公众号首图按 2.35:1 裁切；方图会被切掉上下，所以智谱也出横版（2:1 最接近）。
  const body = isOpenai
    ? { model: cfg.model, prompt, n: 1, size: '1536x1024' }
    : { model: cfg.model, prompt, size: '1440x720' };

  const { res, json, text } = await fetchJson(`${cfg.baseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000)
  });

  if (!res.ok) {
    const detail = json?.error?.message || json?.error?.code || json?.msg || text.slice(0, 300);
    throw new Error(`${cfg.label} 图片接口 ${res.status}：${String(detail).slice(0, 300)}`);
  }
  const first = json?.data?.[0] || null;
  if (!first) throw new Error(`${cfg.label} 未返回图片：${text.slice(0, 200)}`);
  if (first.b64_json) return Buffer.from(first.b64_json, 'base64');
  if (first.url) return downloadImage(first.url);
  // 智谱有时在 chat/completions 形态下返回 content[0].url
  const alt = json?.choices?.[0]?.message?.content?.[0]?.url;
  if (alt) return downloadImage(alt);
  throw new Error('图片接口返回里既没有 b64_json 也没有 url');
}

export async function generateCover({ article_id, prompt, extra, styleOnly = false } = {}) {
  const id = Number(article_id);
  const article = db.prepare('SELECT id,title,summary,content_md,status FROM articles WHERE id = ?').get(id);
  if (!article) throw new Error(`稿件 #${article_id} 不存在`);

  const cfg = imageConfig();
  if (!cfg.ready) {
    throw new Error('封面通道未配置：在设置里填 OpenAI Key 或智谱 GLM Key');
  }
  const finalPrompt = String(prompt || (styleOnly ? STYLE : buildPrompt(article, extra))).slice(0, 1800);
  const buf = await callProvider(cfg, finalPrompt);
  const ext = imageExt(buf);
  if (!ext) throw new Error('生成的图片不是 PNG/JPEG，公众号素材不接收该格式');

  const dir = path.join(DATA_DIR, 'media', String(id));
  fs.mkdirSync(dir, { recursive: true });
  const file = `cover-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`;
  const abs = path.join(dir, file);
  fs.writeFileSync(abs, buf);

  const url = `/media/${id}/${file}`;
  db.prepare(`UPDATE articles SET cover_path = ?, updated_at = datetime('now','localtime') WHERE id = ?`)
    .run(url, id);
  db.prepare(`INSERT INTO cover_generations(article_id,provider,model,prompt,file_path,url,bytes)
              VALUES(?,?,?,?,?,?,?)`)
    .run(id, cfg.provider, cfg.model, finalPrompt, url, url, buf.length);

  return {
    article_id: id, url, bytes: buf.length,
    provider: cfg.provider, label: cfg.label, model: cfg.model,
    prompt: finalPrompt
  };
}

export function coverHistory(article_id) {
  return db.prepare(`SELECT id,provider,model,prompt,url,bytes,created_at
                     FROM cover_generations WHERE article_id = ? ORDER BY id DESC LIMIT 20`)
    .all(Number(article_id));
}
