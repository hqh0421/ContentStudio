import { randomUUID } from 'node:crypto';
import { db } from './db.js';
import { chat, resolveConfig, LIMITS, SKILLS } from './llm.js';
import { buildSkillText, loadSkill } from './skills.js';
import { toolSchemas, runTool } from './tools.js';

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
    usage: { prompt: row.prompt_tokens, completion: row.completion_tokens },
    created_at: row.created_at,
    finished_at: row.finished_at
  };
}

export function listRuns(limit = 20) {
  return db.prepare(`
    SELECT id, skill_id, task, status, model, error, created_at, finished_at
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
          finished_at: new Date().toISOString()
        });
        return;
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

        if (out.ok && (name === 'save_topic' || name === 'save_draft')) {
          artifacts.push({ kind: name === 'save_topic' ? 'topic' : 'draft', ...out.raw });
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
      finished_at: new Date().toISOString()
    });
  } catch (err) {
    persistRun(runId, {
      status: 'failed',
      steps_json: JSON.stringify(steps),
      error: err.message,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      finished_at: new Date().toISOString()
    });
  }
}

export function startRun({ skill, task, params }) {
  const skillKey = SKILLS[skill] ? skill : 'topic';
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
    INSERT INTO agent_runs(id, skill_id, task, params_json, status, model)
    VALUES(?, ?, ?, ?, 'running', ?)
  `).run(id, SKILLS[skillKey].skill_id, task || SKILLS[skillKey].task, JSON.stringify(params || {}), cfg.model);

  ACTIVE.set(id, true);
  execute(id, skillKey, task, params).finally(() => ACTIVE.delete(id));

  return { id, model: cfg.model, skill: SKILLS[skillKey].skill_id };
}

export { SKILLS };
