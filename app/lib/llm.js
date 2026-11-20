import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from './db.js';
import { log } from './logger.js';
import { externalFetch, publicNet } from './net.js';

const CONFIG_PATH = path.join(process.cwd(), 'config', 'agents.json');
const AGENTS = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

export const PROVIDERS = AGENTS.providers;
export const LIMITS = AGENTS.limits;
export const SKILLS = AGENTS.skills;

/**
 * 配置优先级：设置面板（DB）> 环境变量 > agents.json 默认值。
 * key 只从环境变量或设置面板取，永不回显明文。
 */
export function resolveConfig() {
  const providerId = getSetting('agent.provider', AGENTS.default_provider);
  const preset = PROVIDERS[providerId] || PROVIDERS.custom;

  const baseUrl = (getSetting('agent.base_url', '') || preset.base_url || '').replace(/\/+$/, '');
  const model = getSetting('agent.model', '') || preset.model || '';
  const dbKey = getSetting('agent.api_key', '');
  const envKey = process.env[preset.key_env] || process.env.LLM_API_KEY || '';
  const apiKey = dbKey || envKey;

  return {
    provider: providerId,
    label: preset.label,
    baseUrl,
    model,
    apiKey,
    // 服务商级附加请求参数（如智谱订阅档的 reasoning_effort），配置驱动、不硬编码。
    extraBody: preset.extra_body || {},
    keySource: dbKey ? 'settings' : envKey ? 'env' : '',
    ready: Boolean(baseUrl && model && apiKey)
  };
}

export function publicConfig() {
  const c = resolveConfig();
  return {
    provider: c.provider,
    label: c.label,
    baseUrl: c.baseUrl,
    model: c.model,
    keySource: c.keySource,
    keyTail: c.apiKey ? c.apiKey.slice(-4) : '',
    ready: c.ready,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({
      id, label: p.label, base_url: p.base_url, model: p.model, key_env: p.key_env
    })),
    limits: LIMITS,
    net: publicNet(),
    skills: Object.entries(SKILLS).map(([id, s]) => ({ id, label: s.label, skill_id: s.skill_id }))
  };
}

class LlmError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
  }
}

/** 单次 chat completion，OpenAI 兼容 /chat/completions */
export async function chat({ messages, tools, temperature, maxTokens, signal }) {
  const cfg = resolveConfig();
  if (!cfg.ready) {
    throw new LlmError('模型未配置：请在设置里填 Base URL、模型名与 API Key', 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.timeout_ms);
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

  const body = {
    model: cfg.model,
    messages,
    temperature: temperature ?? LIMITS.temperature,
    stream: false,
    ...cfg.extraBody
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  if (maxTokens) body.max_tokens = maxTokens;

  try {
    const res = await externalFetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    // undici 在极慢/卡住响应下，abort 未必中断 body 读取；用 race 兜底确保超时真正生效，
    // 避免任务永久挂起（实测长正文 + 高 reasoning 时遇到过）。
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => {
        reject(new LlmError(`模型调用超时或已取消（${LIMITS.timeout_ms / 1000}s）`, 504));
      }, { once: true });
    });
    const text = await Promise.race([res.text(), aborted]);
    if (!res.ok) {
      let detail = text.slice(0, 400);
      try {
        const j = JSON.parse(text);
        detail = j.error?.message || j.message || detail;
      } catch { /* 保留原始文本 */ }
      throw new LlmError(`模型接口返回 ${res.status}：${detail}`, 502);
    }

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LlmError('模型接口返回的不是合法 JSON，请确认 Base URL 指向兼容 /chat/completions 的服务', 502);
    }

    const choice = json.choices?.[0];
    if (!choice) throw new LlmError('模型未返回 choices，检查模型名是否正确', 502);

    log.debug('llm call ok', {
      model: cfg.model,
      prompt_tokens: json.usage?.prompt_tokens || 0,
      completion_tokens: json.usage?.completion_tokens || 0,
      finish_reason: choice.finish_reason || ''
    });

    return {
      message: choice.message || { role: 'assistant', content: '' },
      finishReason: choice.finish_reason,
      usage: json.usage || {}
    };
  } catch (err) {
    log.error('llm call failed', {
      model: cfg.model,
      status: err.status || 0,
      error: (err.message || String(err)).slice(0, 300)
    });
    if (err.name === 'AbortError') throw new LlmError(`模型调用超时（${LIMITS.timeout_ms / 1000}s）`, 504);
    if (err instanceof LlmError) throw err;
    throw new LlmError(`模型调用失败：${err.message}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

export { LlmError };
