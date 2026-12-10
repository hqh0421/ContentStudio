import { randomUUID } from 'node:crypto';
import { nowStamp } from './time.js';
import { db } from './db.js';
import { getTrace } from './logger.js';
import { chat, resolveConfig, LIMITS, SKILLS } from './llm.js';
import { buildSkillText, loadSkill } from './skills.js';
import { toolSchemas, runTool, saveDraft } from './tools.js';

const ACTIVE = new Map();
const MAX_CONCURRENT = 2;

const SYSTEM_RULES = `工作规则（必须遵守）：
1. 先调用工具读取真实数据，不要凭印象编造数字、标题或文章。
2. 只做与本账号定位相关的内容；与定位无关的热点直接忽略。
3. 任何需要落库的产出（选题卡、草稿）必须调用对应 save_* 工具写入，不要只在回答里贴 JSON。
4. 工具返回里没有的事实，标注「待核实」，不要补默认值。
5. 全部完成后，用不超过 3 句中文总结你产出了什么、还缺什么。`;

function systemPrompt(skillKey, task) {
  const cfgSkill = SKILLS[skillKey];
  const skill = loadSkill(cfgSkill.skill_id);
  const text = buildSkillText(cfgSkill.skill_id, cfgSkill.sections);
  return `你是 ContentStudio 工作台里的内容运营助手。

本次任务：${task || cfgSkill.task}

以下是你必须遵循的方法论（团队 skill：${skill?.name || cfgSkill.skill_id}）：
---
${text}
---

${SYSTEM_RULES}`;
}

function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return String(args ?? '').slice(0, 120);
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === 'string') out[k] = v.length > 80 ? `${v.slice(0, 80)}…` : v;
    else if (Array.isArray(v)) out[k] = `[${v.length} 项]`;
    else out[k] = v;
  }
  return JSON.stringify(out).slice(0, 240);
}

function cleanDraft(text) {
  return String(text || '')
    .trim()
    .replace(/^```(?:markdown|md)?\s*/i, '')
    .replace(/```\s*$/, '')
    .replace(/^\s{0,3}#\s+[^\n]*\n/, '')
    .trim();
}

/**
 * 小模型常忽略工具调用、直接把成稿贴在回复里。
 * 这时把回复正文当作 save_draft 的入参写回原稿，避免任务「看起来完成却没落库」。
 * 落库仍走 tools.js 的 saveDraft，保持唯一实现。
 */
async function autoSaveDraft(skillKey, task, params, text) {
  if (SKILLS[skillKey]?.output !== 'draft') return null;
  const id = Number(params?.article_id || String(task || '').match(/article_id=(\d+)/)?.[1] || 0);
  const md = cleanDraft(text);
  if (!id || md.length < 200) return null;
  const row = db.prepare('SELECT id,title,summary,status FROM articles WHERE id = ?').get(id);
  if (!row || !['draft', 'scheduled'].includes(row.status)) return null;
  return saveDraft({ article_id: id, title: row.title, content_md: md, summary: row.summary || '' });
}

function persistRun(id, patch) {
  const fields = Object.keys(patch);
  if (!fields.length) return;
  const sets = fields.map(f => `${f} = ?`).join(', ');
  db.prepare(`UPDATE agent_runs SET ${sets} WHERE id = ?`).run(...fields.map(f => patch[f]), id);
}

export function getRun(id) {
  const row = db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id);
  if (!row) return null;
  return {
    id: row.id,
    skill: row.skill_id,
    task: row.task,
    status: row.status,
    model: row.model,
    steps: JSON.parse(row.steps_json || '[]'),
    result: row.result_json ? JSON.parse(row.result_json) : null,
    error: row.error,
    trace_id: row.trace_id || '',
    usage: { prompt: row.prompt_tokens, completion: row.completion_tokens },
    created_at: row.created_at,
    finished_at: row.finished_at
  };
}

export function listRuns(limit = 20) {
  return db.prepare(`
    SELECT id, skill_id, task, status, model, error, trace_id, created_at, finished_at
    FROM agent_runs ORDER BY created_at DESC LIMIT ?
  `).all(limit);
}

async function execute(runId, skillKey, task, params) {
  const cfgSkill = SKILLS[skillKey];
  const steps = [];
  const artifacts = [];
  let promptTokens = 0;
  let completionTokens = 0;

  const messages = [
    { role: 'system', content: systemPrompt(skillKey, task) },
    { role: 'user', content: task || cfgSkill.task }
  ];
  if (params && Object.keys(params).length) {
    messages.push({ role: 'user', content: `补充要求：${JSON.stringify(params, null, 1)}` });
  }

  const tools = toolSchemas(cfgSkill.tools);
  const allow = new Set(cfgSkill.tools || []);

  try {
    for (let turn = 0; turn < LIMITS.max_turns; turn += 1) {
      const res = await chat({ messages, tools });
      promptTokens += res.usage.prompt_tokens || 0;
      completionTokens += res.usage.completion_tokens || 0;

      const msg = res.message;
      const calls = msg.tool_calls || [];

      if (msg.content) {
        steps.push({ type: 'say', turn, text: String(msg.content).slice(0, 1500) });
      }

      if (!calls.length) {
        if (!artifacts.some(a => a.kind === 'draft')) {
          try {
            const auto = await autoSaveDraft(skillKey, task, params, msg.content);
            if (auto) {
              artifacts.push({ kind: 'draft', ...auto });
              steps.push({ type: 'tool', turn, name: 'save_draft', args: '自动写回（模型未调用工具）', status: 'ok' });
            }
          } catch (err) {
            steps.push({ type: 'tool', turn, name: 'save_draft', args: '自动写回', status: 'error', error: err.message });
          }
        }
        const result = {
          summary: String(msg.content || '').trim(),
          artifacts,
          turns: turn + 1
        };
        persistRun(runId, {
          status: 'done',
          steps_json: JSON.stringify(steps),
          result_json: JSON.stringify(result),
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          finished_at: nowStamp()
        });
        return result;
      }

      messages.push({
        role: 'assistant',
        content: msg.content || '',
        tool_calls: calls
      });

      for (const call of calls) {
        const name = call.function?.name;
        let args = {};
        try { args = JSON.parse(call.function?.arguments || '{}'); } catch { args = {}; }

        // 白名单校验：模型只能调用当前 skill 授权的工具
        if (allow.size && !allow.has(name)) {
          steps.push({ type: 'tool', turn, name, args: summarizeArgs(args), status: 'error', error: '该任务未授权此工具' });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: `错误：工具 ${name} 未授权给当前任务，可用工具：${[...allow].join(', ')}`
          });
          continue;
        }

        steps.push({ type: 'tool', turn, name, args: summarizeArgs(args), status: 'running' });
        const out = await runTool(name, args, { runId });
        const last = steps[steps.length - 1];
        last.status = out.ok ? 'ok' : 'error';
        last.ms = out.ms;
        if (!out.ok) last.error = out.error;

        const kind = {
          save_topic: 'topic', save_draft: 'draft',
          generate_cover: 'cover', push_wechat_draft: 'wechat_draft'
        }[name];
        if (out.ok && kind && out.raw && typeof out.raw === 'object') {
          artifacts.push({ kind, ...out.raw });
        }

        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: out.ok ? out.text : `错误：${out.error}`
        });
      }

      persistRun(runId, {
        steps_json: JSON.stringify(steps),
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens
      });
    }

    const result = {
      summary: `已达到最大轮次（${LIMITS.max_turns}），任务未完全收尾。`,
      artifacts,
      turns: LIMITS.max_turns
    };
    persistRun(runId, {
      status: 'done',
      steps_json: JSON.stringify(steps),
      result_json: JSON.stringify(result),
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      finished_at: nowStamp()
    });
    return result;
  } catch (err) {
    persistRun(runId, {
      status: 'failed',
      steps_json: JSON.stringify(steps),
      error: err.message,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      finished_at: nowStamp()
    });
    return { summary: '', artifacts, error: err.message, turns: steps.length };
  }
}

function createRun({ skill, task, params }, defaultSkill = 'topic') {
  const skillKey = SKILLS[skill] ? skill : defaultSkill;
  const cfg = resolveConfig();
  if (!cfg.ready) {
    const err = new Error('模型未配置：请先在设置里填写 Base URL、模型名与 API Key');
    err.status = 400;
    throw err;
  }
  if (ACTIVE.size >= MAX_CONCURRENT) {
    const err = new Error('已有任务在跑，稍后再试');
    err.status = 429;
    throw err;
  }
  const id = `run_${randomUUID().slice(0, 8)}`;
  db.prepare(`
    INSERT INTO agent_runs(id, skill_id, task, params_json, status, model, trace_id)
    VALUES(?, ?, ?, ?, 'running', ?, ?)
  `).run(id, SKILLS[skillKey].skill_id, task || SKILLS[skillKey].task, JSON.stringify(params || {}), cfg.model, getTrace() || null);
  return { id, skillKey, task, params, model: cfg.model };
}

export function startRun(input) {
  const r = createRun(input, 'topic');
  ACTIVE.set(r.id, true);
  execute(r.id, r.skillKey, r.task, r.params).finally(() => ACTIVE.delete(r.id));
  return { id: r.id, model: r.model, skill: SKILLS[r.skillKey].skill_id };
}

const SLOT_WAIT_MS = 10 * 60 * 1000;

/** 流水线 / 任务链内部同步等待一次 skill 执行，拿到产物再走下一步。
    执行器占满时排队等位置（最多 10 分钟），不直接失败——大脑派的「定」「写」不该因为
    「已有任务在跑」就报错。面板直接发起的 startRun 仍维持 429 语义。 */
export async function runSync(input) {
  const deadline = Date.now() + SLOT_WAIT_MS;
  let r;
  for (;;) {
    try { r = createRun(input, 'draft'); break; }
    catch (err) {
      if (err.status !== 429 || Date.now() > deadline) throw err;
      await new Promise(res => setTimeout(res, 500));
    }
  }
  ACTIVE.set(r.id, true);
  try {
    const result = await execute(r.id, r.skillKey, r.task, r.params);
    return { id: r.id, model: r.model, skill: SKILLS[r.skillKey].skill_id, ...result };
  } finally {
    ACTIVE.delete(r.id);
  }
}

export { SKILLS };
