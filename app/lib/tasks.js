/**
 * 任务账与拆任务链（C1-③ 0.4.30）。
 *
 * 大脑 delegate 出来的工作落 tasks 表；「拆」任务链是写死的确定性步骤：
 * 收链接 → 媒体桥代下/转写（复用 lib/samples.js 的轮询收敛）→ 模型写卡（唯一用模型的一步）。
 * 中途每步检查任务是否被取消；平台重启后 queued/running 由启动钩子标记 interrupted，
 * 用户可在对话里重新派一遍（桥侧未完成的工作会随轮询自然收敛或标错误）。
 */
import { db, transaction } from './db.js';
import { nowStamp } from './time.js';
import { log } from './logger.js';
import { startSampleImport, pollSampleStatus, getSample, saveTeardownCard } from './samples.js';
import { generateTeardownCard } from './teardown.js';
import { appendMessage, wakeForTask, addTokens, budgetInfo, ensureConversation } from './brain.js';
import { runSync, getRun } from './agent.js';
import { startPipeline, getPipeline } from './pipeline.js';
import { chat } from './llm.js';
import { sampleOverlap, sampleForAgent } from './samples.js';
import { refreshDiscover } from './discover.js';
import { normTitle as normTitleFn } from './content.js';

const POLL_INTERVAL_MS = 10_000;
const POLL_TIMEOUT_MS = 20 * 60 * 1000;

function taskRow(id) {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
}

function taskView(t) {
  if (!t) return null;
  return {
    id: t.id, agent: t.agent, kind: t.kind, title: t.title, status: t.status,
    input: t.input_json ? JSON.parse(t.input_json) : null,
    steps: t.steps_json ? JSON.parse(t.steps_json) : [],
    progress: t.progress, artifact: t.artifact_json ? JSON.parse(t.artifact_json) : null,
    tokens: t.tokens_json ? JSON.parse(t.tokens_json) : null,
    conversation_id: t.conversation_id, error: t.error,
    created_at: t.created_at, updated_at: t.updated_at
  };
}

export function createTask({ agent, kind, title, input, conversation_id }) {
  const info = db.prepare(
    'INSERT INTO tasks (account_id, agent, kind, title, input_json, status, conversation_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('main', agent, kind, title || `${agent}任务`, JSON.stringify(input || {}), 'queued', conversation_id || null);
  return Number(info.lastInsertRowid);
}

function patchTask(id, patch) {
  const fields = Object.keys(patch);
  if (!fields.length) return;
  db.prepare(`UPDATE tasks SET ${fields.map(f => `${f} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...fields.map(f => patch[f]), nowStamp(), id);
}

function addStep(id, step, state, note = '') {
  const t = taskRow(id);
  const steps = t ? JSON.parse(t.steps_json || '[]') : [];
  steps.push({ step, state, note, at: nowStamp() });
  patchTask(id, { steps_json: JSON.stringify(steps), progress: `${step} ${state}${note ? ' · ' + note : ''}` });
  log.info('task step', { taskId: id, step, state, note: String(note).slice(0, 120) });
}

const isCancelled = (id) => (taskRow(id)?.status) === 'cancelled';

/** 「拆」任务链：导入（复用样本实现）→ 轮询就绪 → 写卡（draft）→ done + 唤醒大脑。 */
export async function runTeardownTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '排队完成，开始导入' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');

    addStep(taskId, 'import', 'running', input.sample_id ? '复用已有样本' : '提交媒体桥');
    let imported;
    try {
      imported = input.sample_id
        ? (() => {
            const s = getSample(Number(input.sample_id));
            if (!s) { const e = new Error(`样本 #${Number(input.sample_id)} 不存在`); e.status = 404; throw e; }
            return { sampleId: s.id, reused: true };
          })()
        : await startSampleImport(input);
    } catch (err) {
      patchTask(taskId, { status: 'error', error: err.message });
      addStep(taskId, 'import', 'error', err.message);
      await wakeForTask(taskRow(taskId));
      return;
    }
    if (isCancelled(taskId)) return;
    addStep(taskId, 'import', 'done', `样本 #${imported.sampleId}${imported.reused ? '（复用已有）' : ''}`);

    addStep(taskId, 'wait', 'running', '等待代下与转写（每 10 秒轮询）');
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    let sample = null;
    while (Date.now() < deadline) {
      if (isCancelled(taskId)) return;
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
      if (isCancelled(taskId)) return;
      sample = getSample(imported.sampleId);
      if (!sample) { const e = new Error('样本记录消失'); patchTask(taskId, { status: 'error', error: e.message }); addStep(taskId, 'wait', 'error', e.message); await wakeForTask(taskRow(taskId)); return; }
      const st = await pollSampleStatus(sample);
      patchTask(taskId, { progress: `${st.status}${st.error ? ' · ' + st.error : ''}` });
      if (st.status === 'ready') { addStep(taskId, 'wait', 'done', `${st.title || ''}（${st.uploader || ''}）`); break; }
      if (st.status === 'error') {
        patchTask(taskId, { status: 'error', error: st.error || '样本导入失败' });
        addStep(taskId, 'wait', 'error', st.error || '样本导入失败');
        await wakeForTask(taskRow(taskId));
        return;
      }
    }
    if (isCancelled(taskId)) return;
    sample = getSample(imported.sampleId);
    if (!sample || sample.status !== 'ready') {
      patchTask(taskId, { status: 'error', error: '等待转写超时（20 分钟），桥侧任务可能仍在跑，可稍后在素材页查看' });
      addStep(taskId, 'wait', 'error', '超时');
      await wakeForTask(taskRow(taskId));
      return;
    }

    if (budgetInfo().used >= budgetInfo().budget) {
      patchTask(taskId, { status: 'error', error: '已达今日 token 预算，写卡未执行；样本与转写稿已入库，可在素材页手工写卡' });
      addStep(taskId, 'card', 'error', '预算不足');
      await wakeForTask(taskRow(taskId));
      return;
    }

    // 已确认的卡不重拆：重拆会把 confirmed 降回 draft，用户拍板过的东西不能被任务静默覆盖
    const existingCard = db.prepare('SELECT status FROM teardown_cards WHERE sample_id = ?').get(imported.sampleId);
    if (existingCard?.status === 'confirmed') {
      addStep(taskId, 'card', 'done', '已有确认的拆解卡，跳过重拆');
      patchTask(taskId, {
        status: 'done',
        artifact_json: JSON.stringify({ sample_id: imported.sampleId, card_status: 'confirmed', skipped: '已确认，未重拆' }),
        progress: '完成（卡已确认，未重拆）'
      });
      await wakeForTask(taskRow(taskId));
      return;
    }

    addStep(taskId, 'card', 'running', '按转写稿生成拆解卡');
    const t2 = db.prepare('SELECT * FROM transcripts WHERE sample_id = ?').get(imported.sampleId);
    const text = t2?.clean_text || t2?.raw_text;
    if (!text) {
      patchTask(taskId, { status: 'error', error: '转写稿缺失，无法写卡' });
      addStep(taskId, 'card', 'error', '转写稿缺失');
      await wakeForTask(taskRow(taskId));
      return;
    }
    const { card, usage } = await generateTeardownCard({
      title: sample.title, uploader: sample.uploader, durationSec: sample.duration_sec, transcript: text
    });
    addTokens((usage.prompt_tokens || 0) + (usage.completion_tokens || 0));
    saveTeardownCard(imported.sampleId, card, usage);
    addStep(taskId, 'card', 'done', '拆解卡已生成（draft，待确认）');

    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({ sample_id: imported.sampleId, card_status: 'draft' }),
      progress: '完成'
    });
    appendMessage(t.conversation_id || ensureConversation(), 'brain', 'decision',
      `拆解卡待确认：${sample.title || input.url}`,
      { sample_id: imported.sampleId, actions: ['确认', '改完再确认'] });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    log.error('task failed', { taskId, error: err.message });
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'error', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 唤醒失败不掩盖任务错误 */ }
  }
}

export function startTeardownTask({ url, sample_id, conversation_id, title }) {
  const input = sample_id ? { sample_id: Number(sample_id) } : { url };
  const taskId = createTask({ agent: '拆', kind: 'teardown', title, input, conversation_id });
  // 与 agent 执行器不同：任务账允许排队多个，桥侧单飞；这里直接异步开跑，靠轮询与桥 409 反馈排队
  runTeardownTask(taskId).catch(err => log.error('teardown task crashed', { taskId, error: err.message }));
  return { taskId };
}

/** 「管」任务链（0.4.36）：平台运营操作走 agent 执行器（ops skill + 工具白名单）。
    红线不变：发布 / 推草稿箱类操作不在 ops 白名单里，任务只做巡检、刷新与导入。 */
export function startOpsTask({ brief, conversation_id, title }) {
  const taskId = createTask({
    agent: '管', kind: 'ops',
    title: title || (brief ? String(brief).slice(0, 30) : '平台运营巡检'),
    input: { brief: String(brief || '') }, conversation_id
  });
  runOpsTask(taskId).catch(err => log.error('ops task crashed', { taskId, error: err.message }));
  return { taskId };
}

async function runOpsTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '排队完成，开始执行' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    addStep(taskId, 'run', 'running', '调用平台运营 agent（ops skill）');
    const brief = String(input.brief || '').trim()
      || '巡检平台现状并汇报：任务账在跑什么、媒体桥是否在线、热点流新鲜度（刷新一次）、对标账号覆盖。发现异常如实报，不做 brief 之外的操作。';
    const r = await runSync({ skill: 'ops', task: brief });
    if (isCancelled(taskId)) return; // 取消了就保持 cancelled：模型那次调用收不回来，但任务账不再改写
    addTokens((r.usage?.prompt_tokens || 0) + (r.usage?.completion_tokens || 0));
    addStep(taskId, 'run', 'done', `run #${r.id} · ${r.skill} · 模型 ${r.model || '?'}`);
    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({
        run_id: r.id,
        summary: String(r.summary ?? r.result ?? '').slice(0, 1500),
        raw_keys: Object.keys(r)
      }),
      progress: '完成'
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    log.error('ops task failed', { taskId, error: err.message });
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'run', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 唤醒失败不掩盖任务错误 */ }
  }
}

/** 「数」任务链（0.4.37）：公众号数据任务，与「管」同构——agent 执行器 + wechat-data 手册 + 数据工具白名单。 */
export function startDataTask({ brief, conversation_id, title }) {
  const taskId = createTask({
    agent: '数', kind: 'data',
    title: title || (brief ? String(brief).slice(0, 30) : '公众号数据任务'),
    input: { brief: String(brief || '') }, conversation_id
  });
  runDataTask(taskId).catch(err => log.error('data task crashed', { taskId, error: err.message }));
  return { taskId };
}

async function runDataTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '排队完成，开始执行' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    addStep(taskId, 'run', 'running', '调用公众号数据 agent（wechat-data skill）');
    const brief = String(input.brief || '').trim()
      || '查询公众号数据现状并汇报：账号概览（近 30 天）、最近发表记录、最近评论几条。只查询不拉取；用户明确要更新数据时才触发 wechat_sync_data 并跟踪进度。';
    const r = await runSync({ skill: 'data', task: brief });
    if (isCancelled(taskId)) return;
    addTokens((r.usage?.prompt_tokens || 0) + (r.usage?.completion_tokens || 0));
    addStep(taskId, 'run', 'done', `run #${r.id} · ${r.skill} · 模型 ${r.model || '?'}`);
    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({
        run_id: r.id,
        summary: String(r.summary ?? r.result ?? '').slice(0, 1500),
        raw_keys: Object.keys(r)
      }),
      progress: '完成'
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    log.error('data task failed', { taskId, error: err.message });
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'run', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 唤醒失败不掩盖任务错误 */ }
  }
}

/* ---------- C2：定 / 写 / 发 接上大脑（0.4.31）----------
   复用既有实现：定 = agent.js runSync(topic skill)；写/发 = pipeline.js 的 draft / cover+push 步骤。
   「发」推草稿箱必须先出确认卡（红线，代码守）：任务停在 awaiting_confirmation，
   用户在对话里点确认后才执行；取消/忽略即 cancelled。 */

const PIPE_POLL_MS = 5000;
const PIPE_TIMEOUT_MS = 15 * 60 * 1000;

export function startTask({ agent, kind, title, input, conversation_id }) {
  const conv = conversation_id || ensureConversation();
  if (agent === '拆' || kind === 'teardown') {
    const out = startTeardownTask({ url: input?.url, sample_id: input?.sample_id, conversation_id: conv, title });
    return { taskId: out.taskId ?? out.id, awaiting: false };
  }
  if (agent === '管' || kind === 'ops') {
    const taskId = createTask({ agent: '管', kind: 'ops', title, input: input || {}, conversation_id: conv });
    runOpsTask(taskId).catch(err => log.error('ops task crashed', { taskId, error: err.message }));
    return { taskId, awaiting: false };
  }
  if (agent === '数' || kind === 'data') {
    const taskId = createTask({ agent: '数', kind: 'data', title, input: input || {}, conversation_id: conv });
    runDataTask(taskId).catch(err => log.error('data task crashed', { taskId, error: err.message }));
    return { taskId, awaiting: false };
  }
  if (agent === '找' || kind === 'discover') {
    const taskId = createTask({ agent: '找', kind: 'discover', title, input: input || {}, conversation_id: conv });
    runDiscoverTask(taskId).catch(err => log.error('discover task crashed', { taskId, error: err.message }));
    return { taskId, awaiting: false };
  }
  if (agent === '定' || kind === 'topics') {
    const taskId = createTask({ agent: '定', kind: 'topics', title, input: input || {}, conversation_id: conv });
    runTopicsTask(taskId).catch(err => log.error('topics task crashed', { taskId, error: err.message }));
    return { taskId, awaiting: false };
  }
  if (agent === '写' || kind === 'draft') {
    const taskId = createTask({ agent: '写', kind: 'draft', title, input: input || {}, conversation_id: conv });
    runDraftTask(taskId).catch(err => log.error('draft task crashed', { taskId, error: err.message }));
    return { taskId, awaiting: false };
  }
  if (agent === '发' || kind === 'publish') {
    const articleId = Number(input?.article_id) || 0;
    if (!articleId) { const e = new Error('「发」需要 article_id'); e.status = 400; throw e; }
    const row = db.prepare('SELECT id, title FROM articles WHERE id = ?').get(articleId);
    if (!row) { const e = new Error(`稿件 #${articleId} 不存在`); e.status = 404; throw e; }
    const taskId = createTask({ agent: '发', kind: 'publish', title: title || `推送稿件 #${articleId}`, input: input || {}, conversation_id: conv });
    patchTask(taskId, { status: 'awaiting_confirmation', progress: '等待用户确认推送草稿箱' });
    appendMessage(conv, 'brain', 'decision',
      `稿件《${row.title}》待推送公众号草稿箱。确认后执行${input?.cover === false ? '推送' : '封面 + 推送'}；不会群发，仅写入草稿箱。`,
      { task_id: taskId, article_id: articleId, actions: ['确认推送', '取消'] });
    return { taskId, awaiting: true };
  }
  const e = new Error(`没有叫「${agent}」的 agent`); e.status = 400; throw e;
}

/** 拍板：发布任务在对话确认卡上点确认后才真正执行。 */
export function confirmTask(id, action) {
  const t = taskRow(id);
  if (!t) { const e = new Error('任务不存在'); e.status = 404; throw e; }
  if (t.status !== 'awaiting_confirmation') { const e = new Error(`任务不在待确认状态（当前 ${t.status}）`); e.status = 400; throw e; }
  if (action === 'confirm') {
    patchTask(id, { status: 'queued', progress: '已确认，开始执行' });
    appendMessage(t.conversation_id || ensureConversation(), 'system', 'text', `任务 #${id} 已确认，开始执行。`);
    if (t.kind === 'publish') runPublishTask(id).catch(err => log.error('publish task crashed', { taskId: id, error: err.message }));
    return { ok: true, status: 'queued' };
  }
  if (action === 'dismiss') {
    patchTask(id, { status: 'cancelled', progress: '用户选择暂不执行' });
    appendMessage(t.conversation_id || ensureConversation(), 'system', 'text', `任务 #${id} 已取消（暂不执行）。`);
    return { ok: true, status: 'cancelled' };
  }
  const e = new Error('action 只支持 confirm / dismiss'); e.status = 400; throw e;
}

/** 轮询 pipeline 直到 done/failed，把每步进度同步进任务账。 */
async function pollPipeline(pipelineId, taskId) {
  const deadline = Date.now() + PIPE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (isCancelled(taskId)) return null;
    await new Promise(r => setTimeout(r, PIPE_POLL_MS));
    if (isCancelled(taskId)) return null;
    const pipe = getPipeline(pipelineId);
    if (!pipe) throw new Error('流水线记录消失');
    const okSteps = (pipe.steps || []).filter(x => x.status === 'ok').map(x => x.label);
    patchTask(taskId, { progress: pipe.current_step ? `执行中：${pipe.current_step}` : `已完成 ${okSteps.length}/${(pipe.steps || []).length} 步` });
    if (pipe.status === 'done') return pipe;
    if (pipe.status === 'failed') throw new Error(pipe.error || '流水线失败（详见流水线记录）');
  }
  throw new Error('流水线轮询超时（15 分钟）');
}

function createArticleFromTopic(topic) {
  const title = String(topic.title || '').trim();
  if (!title) throw new Error('选题没有标题，无法建稿');
  const titleNorm = normTitleFn(title);
  const dup = db.prepare('SELECT id FROM articles WHERE title_norm = ?').get(titleNorm);
  if (dup) { const e = new Error(`已存在同名文章（#${dup.id}）`); e.status = 409; throw e; }
  const info = db.prepare(`INSERT INTO articles(title,title_norm,platform,status,content_md,summary,type,topic,industry,source)
                           VALUES(?,?,?, 'draft','','',?,?, 'manual')`)
    .run(title, titleNorm, topic.platform || 'wechat', title, topic.angle || '', topic.industry || '');
  return Number(info.lastInsertRowid);
}

/** 「定」：跑既有选题 agent（topic skill），产物 = 新增选题卡。 */
export async function runTopicsTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '选题调研运行中' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    addStep(taskId, 'run', 'running', '调用选题 agent（含热点/信源检索）');
    const run = await runSync({
      skill: 'topic',
      task: input.brief || '按 wx-topic-scout 方法论，先读本账号已发文章与表现数据，再结合当前热点，产出 3 张可直接开写的选题卡，写入选题库等待拍板。'
    });
    const usage = getRun(run.id)?.usage || {};
    addTokens((usage.prompt || 0) + (usage.completion || 0));
    const topicIds = (run.artifacts || []).filter(a => a.kind === 'topic').map(a => a.topic_id ?? a.id).filter(Boolean);
    // M-B2：样本参照链路——本任务带了 sample_ids 时，把参照关系写进新选题卡 refs_json
    const sampleIds = (Array.isArray(input.sample_ids) ? input.sample_ids : []).map(Number).filter(Boolean).slice(0, 3);
    for (const tid of topicIds) {
      if (!sampleIds.length) continue;
      const row = db.prepare('SELECT refs_json FROM topics WHERE id = ?').get(tid);
      if (!row) continue;
      const refs = JSON.parse(row.refs_json || '[]');
      for (const sid of sampleIds) {
        const sm = db.prepare('SELECT id, title, url FROM samples WHERE id = ?').get(sid);
        if (sm) refs.push({ type: 'sample', sample_id: sm.id, title: sm.title, url: sm.url });
      }
      db.prepare('UPDATE topics SET refs_json = ? WHERE id = ?').run(JSON.stringify(refs.slice(0, 8)), tid);
    }
    addStep(taskId, 'run', 'done', `新增 ${topicIds.length} 张选题卡（run ${run.id}）${sampleIds.length ? ` · 参照样本 ${sampleIds.join('/')}` : ''}`);
    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({ run_id: run.id, topic_ids: topicIds, sample_ids: sampleIds }),
      tokens_json: JSON.stringify(usage),
      progress: `完成 · 新增 ${topicIds.length} 张选题卡${sampleIds.length ? `（参照样本 ${sampleIds.join('/')}）` : ''}`
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'error', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 不掩盖任务错误 */ }
  }
}

/** 「写」：定位/新建稿件 → pipeline draft 步（复用 runSync 写稿与落库校验）。 */
export async function runDraftTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '定位稿件' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    let articleId = Number(input.article_id) || 0;
    if (!articleId && input.topic_id) {
      const topic = db.prepare('SELECT * FROM topics WHERE id = ?').get(Number(input.topic_id));
      if (!topic) throw new Error(`选题 #${input.topic_id} 不存在`);
      addStep(taskId, 'article', 'running', `从选题「${topic.title}」建稿`);
      articleId = createArticleFromTopic(topic);
      addStep(taskId, 'article', 'done', `稿件 #${articleId}`);
    }
    if (!articleId && input.title) {
      articleId = createArticleFromTopic({ title: input.title, angle: input.brief || '', platform: 'wechat' });
      addStep(taskId, 'article', 'done', `稿件 #${articleId}`);
    }
    if (!articleId) throw new Error('「写」需要 article_id / topic_id / title 之一');
    const row = db.prepare('SELECT title FROM articles WHERE id = ?').get(articleId);
    if (!row) throw new Error(`稿件 #${articleId} 不存在`);

    addStep(taskId, 'draft', 'running', '写稿（pipeline draft 步）');
    const pipe = startPipeline({ article_id: articleId, steps: ['draft'], options: { task: input.brief || '' } });
    const done = await pollPipeline(pipe.id, taskId);
    if (!done) return; // 任务已取消：保持 cancelled，不再往下走
    const draftInfo = (done.result || {}).draft || {};
    const sampleIds = (done.result?.draft || {}).sample_ids || [];
    addStep(taskId, 'draft', 'done', draftInfo.error || `正文 ${(done.result?.draft || {}).chars || 0} 字`);

    // 写稿那次调用是整条链里最贵的，必须计入日预算（此前只记了出标题候选的那一次）
    const draftUsage = draftInfo.run_id ? getRun(draftInfo.run_id)?.usage : null;
    if (draftUsage) addTokens((draftUsage.prompt || 0) + (draftUsage.completion || 0));

    // M-B2：重合检查（确定性，Dice 大字符组，与选题查重同一实现）
    let overlap = [];
    if (sampleIds.length) {
      const row = db.prepare('SELECT content_md FROM articles WHERE id = ?').get(articleId);
      for (const sid of sampleIds) {
        try { overlap.push(sampleOverlap(String(row?.content_md || ''), sid)); } catch { /* 单样本失败不阻塞 */ }
      }
      addStep(taskId, 'overlap', 'done', overlap.map(o => `样本#${o.sample_id} ${o.score} ${o.verdict}`).join(' · ') || '—');
    }

    // 标题候选：一次小模型调用；样本带标题公式时按公式出
    let titleCandidates = [];
    try {
      const row = db.prepare('SELECT title, summary, content_md FROM articles WHERE id = ?').get(articleId);
      const formula = sampleIds.length
        ? JSON.stringify(sampleForAgent(sampleIds[0])?.teardown?.title_formula || '')
        : '';
      const res = await chat({
        messages: [
          { role: 'system', content: '为公众号文章出 3 个标题候选：句式不同、长度 ≤30 字、不夸大不标题党。只输出 JSON 数组，如 ["标题1","标题2","标题3"]。' },
          { role: 'user', content: `现有标题：${row?.title || ''}\n正文开头：${String(row?.content_md || '').slice(0, 600)}${formula ? `\n参照样本的标题公式：${formula}` : ''}` }
        ],
        temperature: 0.7, maxTokens: 300
      });
      addTokens((res.usage.prompt_tokens || 0) + (res.usage.completion_tokens || 0));
      const raw = String(res.message?.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
      const parsed = JSON.parse(raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1));
      if (Array.isArray(parsed)) titleCandidates = parsed.slice(0, 3).map(String);
      addStep(taskId, 'titles', 'done', `候选 ${titleCandidates.length} 个`);
    } catch (err) {
      addStep(taskId, 'titles', 'error', String(err.message || err).slice(0, 120));
    }

    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({
        article_id: articleId, pipeline_id: pipe.id, chars: draftInfo.chars || null,
        overlap, title_candidates: titleCandidates, sample_ids: sampleIds
      }),
      progress: `完成 · 初稿已写回${overlap.length ? ` · 重合 ${overlap.map(o => o.score).join('/')}` : ''}`
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'error', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 不掩盖任务错误 */ }
  }
}

/** 「发」：确认后执行 封面(可选) + 推草稿箱。确认卡已在 startTask 时出。 */
export async function runPublishTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '执行推送' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    const articleId = Number(input.article_id);
    const steps = input.cover === false ? ['push'] : ['cover', 'push'];
    addStep(taskId, 'pipeline', 'running', `执行 ${steps.join(' + ')}`);
    const pipe = startPipeline({ article_id: articleId, steps, options: input.options || {} });
    const done = await pollPipeline(pipe.id, taskId);
    if (!done) return; // 任务已取消：保持 cancelled，不再往下走
    const pushInfo = (done.result || {}).push || {};
    addStep(taskId, 'pipeline', 'done', pushInfo.media_id ? `草稿 media_id ${String(pushInfo.media_id).slice(0, 16)}…` : '推送完成');
    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({ article_id: articleId, pipeline_id: pipe.id }),
      progress: '完成 · 已写入公众号草稿箱（未群发）'
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'error', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 不掩盖任务错误 */ }
  }
}

/** 「找」：多源热点流聚合（B 站公开榜单 + 订阅流），确定性代码为主，产物 = 候选快照 + 同现标记。 */
export async function runDiscoverTask(taskId) {
  patchTask(taskId, { status: 'running', progress: '多源热点流聚合中' });
  try {
    const t = taskRow(taskId);
    const input = JSON.parse(t.input_json || '{}');
    addStep(taskId, 'refresh', 'running', '拉取榜单与订阅流');
    const out = await refreshDiscover(input.sources || null);
    if (isCancelled(taskId)) return;
    addStep(taskId, 'refresh', out.errors.length ? 'done' : 'done',
      `入库 ${out.imported} 条 · 失败源 ${out.errors.length} 个${out.errors.length ? '：' + out.errors.map(e => e.source).join('、') : ''}`);
    const top = out.items.slice(0, 5).map(x => ({
      title: x.title, url: x.url, source: x.source, score: x.score,
      cross: x.cross_source || null
    }));
    patchTask(taskId, {
      status: 'done',
      artifact_json: JSON.stringify({ imported: out.imported, errors: out.errors, top }),
      progress: `完成 · 看板前 5：${top.slice(0, 2).map(x => x.title.slice(0, 18)).join(' / ') || '—'}`
    });
    await wakeForTask(taskRow(taskId));
  } catch (err) {
    patchTask(taskId, { status: 'error', error: String(err.message || err).slice(0, 400) });
    addStep(taskId, 'error', 'error', err.message);
    try { await wakeForTask(taskRow(taskId)); } catch { /* 不掩盖任务错误 */ }
  }
}

/** 启动钩子：重启后 queued/running 的任务标记 interrupted（§3.4），对话里会有一条系统消息。 */
export function markInterruptedTasks() {
  const rows = db.prepare("SELECT id, conversation_id FROM tasks WHERE status IN ('queued', 'running')").all();
  for (const t of rows) {
    patchTask(t.id, { status: 'interrupted', progress: '平台重启，任务中断（可重新派）' });
    if (t.conversation_id) {
      appendMessage(t.conversation_id, 'system', 'text', `任务 #${t.id} 因平台重启中断，需要的话对我说一声重新派。`);
    }
  }
  if (rows.length) log.warn('tasks interrupted on boot', { count: rows.length });
  return rows.length;
}

export function cancelTask(id) {
  const t = taskRow(id);
  if (!t) { const e = new Error('任务不存在'); e.status = 404; throw e; }
  if (!['queued', 'running', 'awaiting_confirmation'].includes(t.status)) {
    const e = new Error(`任务已是 ${t.status}，无需取消`); e.status = 400; throw e;
  }
  patchTask(id, { status: 'cancelled', progress: '已取消' });
  // 桥侧任务无法远程取消（单飞继续），样本行如实标取消，避免轮询误收敛
  const input = JSON.parse(t.input_json || '{}');
  const s = db.prepare('SELECT id, status FROM samples WHERE url = ?').get(String(input.url || '').trim());
  if (s && s.status === 'importing') {
    db.prepare("UPDATE samples SET status = 'error', error = '任务已取消', updated_at = ? WHERE id = ?").run(nowStamp(), s.id);
  }
  appendMessage(t.conversation_id || ensureConversation(), 'system', 'text', `任务 #${id} 已取消。`);
  return { ok: true, status: 'cancelled' };
}

export function listTasks(limit = 10) {
  return db.prepare('SELECT * FROM tasks ORDER BY id DESC LIMIT ?').all(limit).map(taskView);
}

export function getTask(id) {
  return taskView(taskRow(id));
}

