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

    addStep(taskId, 'import', 'running', '提交媒体桥');
    let imported;
    try {
      imported = await startSampleImport(input);
    } catch (err) {
      patchTask(taskId, { status: 'error', error: err.message });
      addStep(taskId, 'import', 'error', err.message);
      await wakeForTask(taskRow(taskId));
      return;
    }
    if (isCancelled(taskId)) return;
    addStep(taskId, 'import', 'done', `样本 #${imported.sampleId}${imported.reused ? '（失败复跑）' : ''}`);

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

export function startTeardownTask({ url, conversation_id, title }) {
  const taskId = createTask({ agent: '拆', kind: 'teardown', title, input: { url }, conversation_id });
  // 与 agent 执行器不同：任务账允许排队多个，桥侧单飞；这里直接异步开跑，靠轮询与桥 409 反馈排队
  runTeardownTask(taskId).catch(err => log.error('teardown task crashed', { taskId, error: err.message }));
  return { taskId };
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
  if (!['queued', 'running'].includes(t.status)) {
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

