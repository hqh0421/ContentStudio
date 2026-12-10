/**
 * 一键成稿流水线：写稿 → 封面 → 推公众号草稿箱 → 拉运营数据。
 * 每一步都落库，前端轮询可见；单步 REST 与 Agent 工具复用同一批 lib 函数。
 */
import { randomUUID } from 'node:crypto';
import { nowStamp } from './time.js';
import { db } from './db.js';
import { getTrace } from './logger.js';
import { runSync } from './agent.js';
import { generateCover } from './image.js';
import { pushDraft, draftHistory, syncAll } from './wechat.js';
import { importMetrics } from './metrics-csv.js';

const STEP_LABELS = {
  draft: '生成正文',
  cover: '生成封面',
  push: '推送草稿箱',
  metrics: '拉取运营数据'
};
const ALL_STEPS = Object.keys(STEP_LABELS);

function persist(id, patch) {
  const fields = Object.keys(patch);
  if (!fields.length) return;
  db.prepare(`UPDATE pipeline_runs SET ${fields.map(f => `${f} = ?`).join(', ')} WHERE id = ?`)
    .run(...fields.map(f => patch[f]), id);
}

export function getPipeline(id) {
  const row = db.prepare('SELECT * FROM pipeline_runs WHERE id = ?').get(id);
  if (!row) return null;
  return {
    id: row.id,
    article_id: row.article_id,
    requested: JSON.parse(row.requested_json || '[]'),
    steps: JSON.parse(row.steps_json || '[]'),
    status: row.status,
    current_step: row.current_step,
    result: row.result_json ? JSON.parse(row.result_json) : null,
    error: row.error,
    trace_id: row.trace_id || '',
    created_at: row.created_at,
    finished_at: row.finished_at
  };
}

export function listPipelines(limit = 20) {
  return db.prepare(`SELECT id,article_id,status,current_step,error,trace_id,created_at,finished_at
                     FROM pipeline_runs ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit);
}

async function draftStep(articleId, options) {
  const before = db.prepare('SELECT title,summary,content_md FROM articles WHERE id = ?').get(articleId);
  // M-B2：样本参照（拆解卡要点随任务带入，全文由 agent 用 get_sample 取）
  const sampleIds = (Array.isArray(options.sample_ids) ? options.sample_ids : [])
    .map(Number).filter(Boolean).slice(0, 3);
  let sampleHint = '';
  for (const sid of sampleIds) {
    const c = db.prepare(`SELECT c.card_json FROM teardown_cards c WHERE c.sample_id = ? AND c.status = 'confirmed'`).get(sid);
    if (!c) continue;
    const card = JSON.parse(c.card_json);
    sampleHint += `\n参照样本 #${sid}「${db.prepare('SELECT title FROM samples WHERE id = ?').get(sid)?.title || ''}」：`
      + `钩子=${JSON.stringify(card.hook || {})}；骨架=${(card.structure || []).map(x => x.role).join('→')}；`
      + `标题公式=${card.title_formula || ''}；必须换壳=${JSON.stringify(card.re_shell || [])}。`;
  }
  const sampleRule = sampleIds.length
    ? `参照上述样本的钩子与骨架（需要全文转写可调 get_sample），但表达必须换壳：题材、案例、数据换成自己的，不允许照抄句式。`
    : '';
  const task = `为稿件 #${articleId}「${before.title}」写一篇可直接发布的公众号成稿。`
    + `调用 save_draft 必须传 article_id=${articleId} 写回这篇，不要新建。`
    + `角度参考：${before.summary || '按标题自行判断'}。正文要求小标题分段、开头给判断、结尾给行动建议。`
    + sampleHint + sampleRule
    + (options.task ? ` 补充要求：${String(options.task).slice(0, 300)}` : '');
  const run = await runSync({ skill: 'draft', task, params: { article_id: articleId, sample_ids: sampleIds } });
  const after = db.prepare('SELECT content_md,title FROM articles WHERE id = ?').get(articleId);
  const text = String(after.content_md || '');
  // 重跑场景常见：新稿与旧稿长度接近甚至更短，不能再用「必须更长」判定。
  // 真正要确认的是内容确实被写回且是一篇可用正文。
  const changed = text !== String(before.content_md || '');
  if (!(changed && text.length >= 300)) {
    if (run.error) throw new Error(`写作任务失败：${run.error}`);
    throw new Error('写作任务没有写回可用正文（内容未变化或过短）');
  }
  return { run_id: run.id, title: after.title, chars: text.length, replaced: true, sample_ids: sampleIds };
}

async function coverStep(articleId, options) {
  return generateCover({ article_id: articleId, prompt: options.cover_prompt || '' });
}

async function pushStep(articleId, options) {
  const history = draftHistory(articleId);
  const updateId = options.new_draft ? '' : (history[0]?.media_id || '');
  return pushDraft(articleId, { update_media_id: updateId, author: options.author || '' });
}

/**
 * 拉数据：优先公众号 datacube；账号没有数据统计权限（48001）时，
 * 自动降级到「后台导出 CSV」通道，让四步流水线仍然全绿且不伪造数据。
 */
async function metricsStep(options) {
  try {
    const out = await syncAll({
      mode: options.metrics_mode || 'recent',
      days: Number(options.metrics_days) || 7,
      dryRun: false
    });
    return { source: 'api', ...out };
  } catch (err) {
    if (!/48001|未授权|api unauthorized/i.test(err.message)) throw err;
    const csv = importMetrics({ overwrite: Boolean(options.csv_overwrite) });
    if (!csv.files.length) {
      throw new Error(`${err.message}；且没有找到后台导出的 CSV，请先在运营页导入一次数据`);
    }
    return { source: 'csv', fallback_reason: err.message, ...csv };
  }
}

const HANDLERS = {
  draft: draftStep,
  cover: coverStep,
  push: pushStep,
  metrics: metricsStep
};

async function execute(id, articleId, steps, options) {
  const records = [];
  const result = {};
  let fatal = '';

  for (const key of steps) {
    const step = { key, label: STEP_LABELS[key], status: 'running', started_at: nowStamp() };
    records.push(step);
    persist(id, { steps_json: JSON.stringify(records), current_step: key });
    const started = Date.now();
    try {
      const out = await HANDLERS[key](articleId, options);
      step.status = 'ok';
      step.ms = Date.now() - started;
      step.detail = summarize(key, out);
      result[key] = out;
    } catch (err) {
      step.status = 'error';
      step.ms = Date.now() - started;
      step.error = err.message;
      result[key] = { error: err.message };
      // 写稿失败后面没有意义，其余步骤失败继续跑完并如实汇总
      if (key === 'draft') { fatal = err.message; break; }
    }
    persist(id, { steps_json: JSON.stringify(records) });
  }

  persist(id, {
    steps_json: JSON.stringify(records),
    status: fatal ? 'failed' : 'done',
    current_step: '',
    error: fatal || '',
    result_json: JSON.stringify(result),
    finished_at: nowStamp()
  });
}

function summarize(key, out) {
  if (!out || out.error) return out?.error || '';
  if (key === 'draft') return `正文 ${out.chars} 字`;
  if (key === 'cover') return `${out.label} · ${Math.round(out.bytes / 1024)}KB`;
  if (key === 'push') return `草稿 media_id ${String(out.media_id).slice(0, 16)}…${out.updated ? '（已更新）' : ''}`;
  if (key === 'metrics') {
    if (out.source === 'csv') {
      const filled = (out.articles?.filled || 0) + (out.articles?.filledFromConversions || 0);
      return `在线数据接口未开放（个人主体订阅号无此权限），已改由后台导出 CSV 补入：${out.files?.length || 0} 类 / ${out.daily?.rows || 0} 行明细 · ${out.publishRecords?.rows || 0} 条发布记录 · ${out.details?.rows || 0} 篇单篇详情 · ${out.comments?.rows || 0} 条评论 · 新补 ${filled} 篇指标`;
    }
    return `补回 ${out.articles?.matched || 0} 篇 · 失败 ${out.articles?.failed?.length || 0} 天`;
  }
  return '';
}

export function startPipeline({ article_id, steps, options = {} } = {}) {
  const id = Number(article_id);
  const row = db.prepare('SELECT id,status FROM articles WHERE id = ?').get(id);
  if (!row) {
    const err = new Error(`稿件 #${article_id} 不存在`);
    err.status = 404;
    throw err;
  }
  const want = Array.isArray(steps) && steps.length
    ? [...new Set(steps.filter(s => ALL_STEPS.includes(s)))]
    : ALL_STEPS;
  if (!want.length) {
    const err = new Error('没有选择任何步骤');
    err.status = 400;
    throw err;
  }
  const runId = `pipe_${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO pipeline_runs(id,article_id,requested_json,steps_json,status,current_step,trace_id)
              VALUES(?,?,?,'[]','running','',?)`)
    .run(runId, id, JSON.stringify(want), getTrace() || null);
  execute(runId, id, want, options).catch(err => {
    persist(runId, { status: 'failed', error: err.message, finished_at: nowStamp() });
  });
  return { id: runId, article_id: id, steps: want };
}

export { ALL_STEPS, STEP_LABELS };
