/**
 * 对话大脑（C1-③ 0.4.30）——统一入口，只做三件事：听懂、派活、汇报。
 *
 * 权限边界（module-plan §3.3，红线由代码守）：
 * - 工具只有六个：delegate / check_tasks / read_ledger / request_decision / open_panel / daily_brief（后五个只读或只出卡）；
 * - 大脑没有直接写业务数据的工具，派活是唯一产生工作的方式；
 * - 一轮最多派 3 件事；循环上限沿用薄执行器思路（这里 6 轮）；
 * - 日 token 预算（settings: brain.daily_budget，默认 200k），超了如实拒绝；
 * - 大脑只看摘要与最近消息（16 条），全文留在各 agent 自己的运行里。
 *
 * 内嵌 agent 七个：拆 / 找 / 定 / 写 / 发 / 管 / 数（见 BRAIN_AGENTS）。
 * 派活有两个入口、一套校验：对话里的 delegate 工具，和面板按钮的 delegateDirect（0.4.41）——
 * 后者不绕模型，但任务账、确认卡、模型未配置时的拒绝都走同一条路。
 */
import { db, getSetting, setSetting, transaction } from './db.js';
import { nowStamp } from './time.js';
import { log } from './logger.js';
import { chat, resolveConfig } from './llm.js';
import { startTask, listTasks } from './tasks.js';
import { dailyBrief } from './brief.js';
import { deleteNativeCliSession, isNativeSessionId } from './runner.js';

const MAX_ROUNDS = 6;
const MAX_DELEGATES_PER_TURN = 3;
const CONTEXT_MESSAGES = 16;
const BUDGET_DEFAULT = 200000;

/** C1 内嵌 agent 白名单：大脑派活只能是这张表里的名字与参数。 */
const BRAIN_AGENTS = {
  '拆': {
    kind: 'teardown',
    desc: '两种输入二选一：贴 B 站链接（url，平台代下音频→本地转写→出卡），或给已有样本编号（sample_id，上传/代下过的样本直接写卡）',
    input: ['url?|sample_id?']
  },
  '找': {
    kind: 'discover',
    desc: '聚合多源热点流（B 站公开榜单 + AI 订阅流），产出爆款候选看板与同现标记',
    input: ['sources?(可选，默认全源)']
  },
  '定': {
    kind: 'topics',
    desc: '按 wx-topic-scout 方法论产出选题卡写入选题库（可带 brief 侧重；可带 sample_ids 关参照的爆款样本，选题卡会记录参照）',
    input: ['brief?', 'sample_ids?']
  },
  '写': {
    kind: 'draft',
    desc: '为稿件写初稿：需要 article_id（已有稿）或 topic_id（从选题建稿）或 title（新建）。选题卡若带了参照样本，初稿会自动带入样本的钩子/骨架/标题公式并做重合检查',
    input: ['article_id?|topic_id?|title', 'brief?']
  },
  '发': {
    kind: 'publish',
    desc: '把稿件推送公众号草稿箱（默认先封面再推送，不会群发）。必须先出确认卡，用户确认后才执行',
    input: ['article_id', 'cover?(默认 true)']
  },
  '管': {
    kind: 'ops',
    desc: '平台运营值班：巡检热点流 / 对标账号覆盖 / 媒体桥与任务账，刷新热点、导入第三方榜单数据；不碰发布类操作',
    input: ['brief?']
  },
  '数': {
    kind: 'data',
    desc: '公众号数据：触发全量取数、查账号概览 / 单篇明细 / 来源分布 / 发表记录 / 评论、CSV 导入；口径如实不编数',
    input: ['brief?']
  }
};

const BRAIN_SYSTEM = `你是 ContentStudio 工作台的「大脑」——统一入口。你只做三件事：
1. 听懂用户要什么；2. 把活派给合适的内嵌 agent（delegate 工具）；3. 把结果讲清楚。
你自己不写稿、不拆片、不直接改任何业务数据；下载/转写/渲染都只能通过派活完成。

可派的 agent（名字必须逐字一致）：
${Object.entries(BRAIN_AGENTS).map(([name, a]) => `- 「${name}」：${a.desc}；入参 ${a.input.join(', ')}`).join('\n')}

工作规则：
1. 用户贴了 B 站链接（含 BV 号）并要求拆解/分析/拆脚本 → 派「拆」，一次一条；用户要求处理/重拆已有样本并给出样本编号 → 派「拆」带 sample_id；派完立刻告诉用户已派、大概要多久（转写约 2~5 分钟）。
2. 没有明确链接的任务不要乱派；答不上来的事实先 read_ledger 再说，工具返回里没有的数字标「待核实」。
3. 任务完成后系统会唤醒你汇报；汇报引用任务账里的真实状态，不要编造进度。
4. 需要用户拍板的事项用 request_decision 出确认卡（例如：拆解卡确认、贵任务前置确认）。
5. 每轮最多派 3 件事；超出预算会直接失败，如实告知用户。
6. **按需求选 agent，不要凭感觉**：
   - 拆视频 / 出拆解卡 → 「拆」；
   - 写选题卡 → 「定」；写文章初稿 → 「写」；推草稿箱 → 「发」（要确认卡）；
   - 热点流 / 对标账号覆盖 / 榜单导入（B 站榜与第三方榜）→ 「管」；
   - **公众号数据一切问题（概览 / 单篇明细 / 完读率 / 来源分布 / 发表记录 / 评论 / 触发全量取数 / CSV 导入）→ 只能派「数」，永远不要派给「管」**；
   - 用户要的东西在两个 agent 都沾边时，按需求关键词里更具体的一方派，并在派活 brief 里只写该 agent 职责内的事，不要自行加需求。
8. 用户问「今天写什么 / 有什么值得写 / 有什么热点」→ 先调 daily_brief（只读、纯规则统计），按候选方向逐条给一句话理由
   （命中了哪些赛道词、是否跨源同现、播放量），并带上账号类型表现那句建议。要出选题卡必须等用户点头，再派「定」并在 brief 里写明用户选的那条。
9. 回复用简体中文，短句、有判断、不堆术语；面板按钮是给用户的兜底，你在回复里可以提醒对应面板入口。`;

/* ---------- 会话与消息 ---------- */

export function ensureConversation() {
  let row = db.prepare("SELECT id FROM conversations WHERE account_id = 'main' ORDER BY id DESC LIMIT 1").get();
  if (!row) {
    const info = db.prepare("INSERT INTO conversations (account_id, title) VALUES ('main', '主线对话')").run();
    row = { id: Number(info.lastInsertRowid) };
  }
  return row.id;
}

export function conversationExists(id) {
  return !!db.prepare('SELECT 1 x FROM conversations WHERE id = ?').get(Number(id));
}

export function createConversation(title = null) {
  const info = db.prepare('INSERT INTO conversations (account_id, title) VALUES (?, ?)')
    .run('main', title ? String(title).slice(0, 40) : null);
  return Number(info.lastInsertRowid);
}

export function deleteConversation(id, { deleteNative = deleteNativeCliSession, allowNativeCleanup = false } = {}) {
  const cid = Number(id);
  if (!conversationExists(cid)) { const e = new Error(`会话 #${cid} 不存在`); e.status = 404; throw e; }
  // Synchronous within the single local server: do not allow another request to
  // start/resume a CLI session between ownership checks and deleting the history.
  const runningTask = db.prepare("SELECT 1 FROM tasks WHERE conversation_id = ? AND status IN ('queued', 'running', 'awaiting_confirmation') LIMIT 1").get(cid);
  const runningCli = db.prepare(`
      SELECT 1 FROM messages m JOIN runner_jobs j
      ON j.id = json_extract(CASE WHEN json_valid(m.payload_json) THEN m.payload_json ELSE '{}' END, '$.runner_job_id')
      WHERE m.conversation_id = ? AND j.status = 'running' LIMIT 1
    `).get(cid);
  if (runningTask || runningCli) {
    const e = new Error('该对话仍有任务正在执行，请先停止或等待任务结束');
    e.status = 409;
    throw e;
  }
  const nativeProviders = new Set(['agy', 'codex']);
  const bindings = [];
  const legacyRuns = new Set();
  const addBinding = (owner, provider, session) => {
    if (!nativeProviders.has(provider) || !session) return;
    if (!isNativeSessionId(session)) {
      if (owner === cid) { const e = new Error('对话含无效原生会话 ID，拒绝联动删除'); e.status = 409; throw e; }
      return;
    }
    bindings.push({ owner, provider, session: session.toLowerCase() });
  };
  for (const row of db.prepare("SELECT key,value FROM settings WHERE key LIKE 'conv.cli_session.%'").all()) {
    const parts = /^conv\.cli_session\.(\d+)\.(agy|codex)$/.exec(row.key);
    if (parts) addBinding(Number(parts[1]), parts[2], row.value);
  }
  for (const m of db.prepare("SELECT id,conversation_id,payload_json FROM messages WHERE kind='cli_run' AND payload_json IS NOT NULL").all()) {
    let payload; try { payload = JSON.parse(m.payload_json); } catch { continue; }
    if (!payload || !nativeProviders.has(payload.provider)) continue;
    const session = payload.session_id;
    if (!session && m.conversation_id === cid) legacyRuns.add(m.id);
    addBinding(m.conversation_id, payload.provider, session);
  }
  const byKey = new Map();
  for (const b of bindings) if (b.owner === cid) byKey.set(b.provider + ':' + b.session, b);
  const plan = [...byKey.values()];
  if (plan.length && !allowNativeCleanup) { const e = new Error('请在本机 ContentStudio 中删除原生 CLI 会话'); e.status = 403; throw e; }
  for (const b of plan) {
    if (bindings.some(x => x.owner !== cid && x.provider === b.provider && x.session === b.session)) {
      const e = new Error('原生会话被其他对话引用，拒绝删除共享会话'); e.status = 409; throw e;
    }
  }

  // A successful native cleanup is recorded before proceeding to the next one.
  // If a later cleanup fails, preserve the local history; retry skips completed IDs.
  let cleaned = 0;
  for (const b of plan) {
    const marker = `conv.cli_deleted.${cid}.${b.provider}.${b.session}`;
    if (getSetting(marker, '') !== '1') {
      try { deleteNative(b.provider, b.session); }
      catch (cause) {
        const e = new Error(`原生会话已清理 ${cleaned}/${plan.length}；本地对话保留，请恢复 CLI 后重试（${cause.message || '清理失败'}）`);
        e.status = 409; throw e;
      }
      setSetting(marker, '1');
    }
    cleaned++;
  }
  return transaction(() => {
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(cid);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(cid);
    db.prepare("DELETE FROM settings WHERE key LIKE ? OR key LIKE ?").run(`conv.cli_session.${cid}.%`, `conv.cli_deleted.${cid}.%`);
    return { deletedNativeSessions: cleaned, unlinkedCliRuns: legacyRuns.size };
  });
}

export function listConversations(limit = 30) {
  return db.prepare(`
    SELECT c.id, c.title, c.created_at,
           (c.summary IS NOT NULL AND c.summary != '') AS has_summary,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
    FROM conversations c
    ORDER BY c.id DESC LIMIT ?`).all(Number(limit) || 30);
}

function conversationSummary(conversationId) {
  const row = db.prepare('SELECT summary FROM conversations WHERE id = ?').get(conversationId);
  return row?.summary || '';
}

/** 对话摘要压缩（module-plan C2-⑥）：超过 20 条后，把最旧的消息滚动压缩进 conversations.summary。
    账本不丢（消息都在），只是大脑的上下文用摘要 + 最近 16 条。压缩失败降级为首行拼接，不阻塞对话。 */
function maybeCompressHistory(conversationId) {
  const total = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ?').get(conversationId).n;
  if (total <= 20) return;
  const overflow = db.prepare(
    'SELECT role, kind, content FROM messages WHERE conversation_id = ? ORDER BY id ASC LIMIT ?'
  ).all(conversationId, total - 16);
  if (overflow.length < 4) return;
  const prev = conversationSummary(conversationId);
  const digest = overflow.map(m => `${m.role}/${m.kind}: ${String(m.content).slice(0, 120)}`).join('\n');
  try {
    assertBudget();
    const res = chat({ messages: [
      { role: 'system', content: '把一段工作对话压缩成 ≤200 字的纪要：保留了哪些决定、派了什么任务、还欠什么。只输出纪要正文。' },
      { role: 'user', content: `已有纪要：${prev || '（无）'}\n\n新消息：\n${digest}` }
    ], temperature: 0.2, maxTokens: 400 });
    addTokens((res.usage.prompt_tokens || 0) + (res.usage.completion_tokens || 0));
    db.prepare('UPDATE conversations SET summary = ? WHERE id = ?').run(String(res.message?.content || '').trim(), conversationId);
    log.info('conversation compressed', { conversationId, overflow: overflow.length });
  } catch (err) {
    // 降级：截断拼接，不阻塞
    db.prepare('UPDATE conversations SET summary = ? WHERE id = ?')
      .run((prev + '\n' + digest).slice(-800), conversationId);
    log.warn('conversation compress fallback', { conversationId, error: err.message });
  }
}

export function appendMessage(conversationId, role, kind, content, payload = null, tokens = null) {
  const info = db.prepare(
    'INSERT INTO messages (conversation_id, role, kind, content, payload_json, tokens_json) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(conversationId, role, kind, content, payload ? JSON.stringify(payload) : null, tokens ? JSON.stringify(tokens) : null);
  return Number(info.lastInsertRowid);
}

export function listMessages(conversationId, limit = 20) {
  const rows = db.prepare(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?'
  ).all(conversationId, limit);
  return rows.reverse().map(m => ({
    id: m.id, role: m.role, kind: m.kind, content: m.content,
    payload: m.payload_json ? JSON.parse(m.payload_json) : null,
    tokens: m.tokens_json ? JSON.parse(m.tokens_json) : null,
    created_at: m.created_at
  }));
}

/* ---------- 日 token 预算（§3.3：超了如实拒绝，不偷偷继续） ---------- */

function budgetKey() { return `brain.tokens_${nowStamp().slice(0, 10)}`; }

export function budgetInfo() {
  const budget = Number(getSetting('brain.daily_budget', BUDGET_DEFAULT)) || BUDGET_DEFAULT;
  const used = Number(getSetting(budgetKey(), 0)) || 0;
  return { budget, used, date: nowStamp().slice(0, 10) };
}

export function addTokens(n) {
  if (!n) return;
  const info = budgetInfo();
  setSetting(budgetKey(), info.used + n);
}

function assertBudget() {
  const info = budgetInfo();
  if (info.used >= info.budget) {
    const e = new Error(`已达今日 token 预算（${info.used}/${info.budget}），明天再试或在设置里调大 brain.daily_budget`);
    e.status = 429; throw e;
  }
}

/* ---------- 台账摘要（大脑只看摘要，不看全文） ---------- */

function ledgerSummary() {
  const counts = {
    samples: db.prepare("SELECT COUNT(*) n FROM samples WHERE status = 'ready'").get().n,
    confirmedCards: db.prepare("SELECT COUNT(*) n FROM teardown_cards WHERE status = 'confirmed'").get().n,
    topics: db.prepare('SELECT COUNT(*) n FROM topics').get().n,
    articles: db.prepare('SELECT COUNT(*) n FROM articles').get().n
  };
  const recentSamples = db.prepare(
    "SELECT s.id, s.title, s.status, c.status AS card_status FROM samples s LEFT JOIN teardown_cards c ON c.sample_id = s.id ORDER BY s.id DESC LIMIT 5"
  ).all();
  const pendingDecisions = db.prepare(`
    SELECT s.id, s.title FROM samples s JOIN teardown_cards c ON c.sample_id = s.id
    WHERE c.status = 'draft' ORDER BY c.id DESC LIMIT 5`).all();
  return { counts, recentSamples, pendingDecisions, tasks: listTasks(5).map(t => ({
    id: t.id, agent: t.agent, kind: t.kind, title: t.title, status: t.status, progress: t.progress
  })) };
}

/* ---------- 派活：大脑的 delegate 工具与面板按钮共用同一套校验 ---------- */

function badInput(text) { const e = new Error(text); e.status = 400; throw e; }

/** 要模型才能干的活：模型没配就不建任务（建了也只会失败，白占任务账、白跑一趟媒体桥）。 */
const NEEDS_MODEL = new Set(['teardown', 'topics', 'draft', 'ops', 'data']);

export function launchTask(agentName, input, title, conversationId) {
  const agent = BRAIN_AGENTS[agentName];
  if (!agent) badInput(`没有叫「${agentName}」的 agent。可用：${Object.keys(BRAIN_AGENTS).join('、')}`);
  const params = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (agent.kind === 'teardown' && !Number(params.sample_id) && !/BV[0-9A-Za-z]{8,12}/.test(String(params.url || ''))) {
    badInput('「拆」需要 B 站链接（BV 号）或已有样本编号（sample_id）');
  }
  if (agent.kind === 'draft' && !Number(params.article_id) && !Number(params.topic_id) && !String(params.title || '').trim()) {
    badInput('「写」需要 article_id / topic_id / title 之一');
  }
  if (agent.kind === 'publish' && !Number(params.article_id)) badInput('「发」需要 article_id');
  return startTask({
    agent: agentName, kind: agent.kind,
    title: title || `${agentName}：${String(params.url || params.title || ('稿件#' + (params.article_id || ''))).slice(0, 50)}`,
    input: params, conversation_id: conversationId
  });
}

/** 面板按钮直接派活（0.4.41）：不绕模型，但校验、任务账、确认卡与 delegate 工具是同一套。
    - 需要模型的 agent 在模型未配置时如实拒绝（400），不留注定失败的任务；
    - 「发」照旧先出确认卡——按钮也绕不过发布确认；
    - 在对话里落一条带任务卡的记录，任务汇报与确认卡才有地方出现。 */
export function delegateDirect({ agent, input, title, conversation_id } = {}) {
  const meta = BRAIN_AGENTS[agent];
  if (!meta) badInput(`没有叫「${agent}」的 agent。可用：${Object.keys(BRAIN_AGENTS).join('、')}`);
  if (NEEDS_MODEL.has(meta.kind) && !resolveConfig().ready) {
    badInput('模型未配置：先在设置里填写 Base URL、模型名与 API Key，再派这件事');
  }
  const cid = (conversation_id && conversationExists(conversation_id)) ? Number(conversation_id) : ensureConversation();
  const out = launchTask(agent, input, title, cid);
  const said = `已从面板派出「${agent}」：${out.title}${out.awaiting ? '。需要你确认后才会执行' : '。完成后在这里汇报'}`;
  const messageId = appendMessage(cid, 'brain', 'text', said, { tasks: [out.taskId], via: 'panel' });
  // 会话还没有标题（面板先进来的）时补一个，对话历史里认得出
  db.prepare("UPDATE conversations SET title = ? WHERE id = ? AND (title IS NULL OR title = '')")
    .run(`面板：${agent} ${String(title || '').slice(0, 18)}`, cid);
  return { taskId: out.taskId, awaiting: Boolean(out.awaiting), conversationId: cid, messageId, said };
}

/* ---------- 大脑的五个工具 ---------- */

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'delegate',
      description: '把一件事派给内嵌 agent。只在用户给出可执行输入时调用；派完立即向用户汇报已派与预计耗时。',
      parameters: {
        type: 'object',
        properties: {
          agent: { type: 'string', enum: Object.keys(BRAIN_AGENTS), description: 'agent 名' },
          input: { type: 'object', properties: { url: { type: 'string', description: 'B 站视频链接（与 sample_id 二选一）' }, sample_id: { type: 'number', description: '已有样本编号（上传或代下过的样本，与 url 二选一）' } } },
          title: { type: 'string', description: '一句话任务标题' }
        },
        required: ['agent', 'input']
      }
    }
  },
  { type: 'function', function: { name: 'check_tasks', description: '看最近任务账的进度与状态（只读）', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'read_ledger', description: '读账本摘要：样本/选题/稿件计数、最近样本、待拍板、最近任务（只读）', parameters: { type: 'object', properties: {} } } },
  {
    type: 'function',
    function: {
      name: 'request_decision',
      description: '需要用户拍板时出一张确认卡（例如拆解卡确认）。不代替用户点确认。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          detail: { type: 'string' },
          sample_id: { type: 'number', description: '关联的样本（拆解卡确认时填）' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_panel',
      description: '请界面打开某条记录的工作区详情（样本/拆解卡）。',
      parameters: {
        type: 'object',
        properties: { kind: { type: 'string', enum: ['sample'] }, id: { type: 'number' } },
        required: ['kind', 'id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'daily_brief',
      description: '「今天写什么」的候选方向（只读）：赛道内热点聚成的方向 + 账号类型表现。用户问今天写什么、有什么值得写时先调它，不要凭记忆编热点。',
      parameters: { type: 'object', properties: {} }
    }
  }
];

const TOOL_NAMES = TOOLS.map(t => t.function.name).join(' / ');

/* ---------- 一个回合 ---------- */

async function dispatchTool(name, args, ctx) {
  switch (name) {
    case 'delegate': {
      if (!BRAIN_AGENTS[args?.agent]) return { ok: false, text: `没有叫「${args?.agent}」的 agent。可用：${Object.keys(BRAIN_AGENTS).join('、')}` };
      if (ctx.delegates >= MAX_DELEGATES_PER_TURN) {
        return { ok: false, text: `本轮已派满 ${MAX_DELEGATES_PER_TURN} 件事，这件事等下一轮再说` };
      }
      let out;
      try { out = launchTask(args.agent, args.input, args.title, ctx.conversationId); }
      catch (err) {
        // 入参不全：告诉模型缺什么、该问用户什么，不消耗本轮的派活名额
        const ask = { teardown: '请用户补一个', draft: '先问用户要写哪篇（或从哪张选题卡建稿），不要猜', publish: '先问用户推哪篇稿件' }[BRAIN_AGENTS[args.agent].kind];
        return { ok: false, text: ask ? `${err.message}。${ask}` : err.message };
      }
      const agent = BRAIN_AGENTS[args.agent];
      ctx.delegates += 1;
      ctx.taskIds.push(out.taskId);
      const waitNote = out.awaiting ? '已在对话里出确认卡，用户确认后才会执行。' : '完成后我会汇报。';
      return { ok: true, text: `已派给「${args.agent}」（任务 #${out.taskId}）。${agent.desc}。${waitNote}` };
    }
    case 'check_tasks':
      return { ok: true, text: JSON.stringify(listTasks(8).map(t => ({ id: t.id, agent: t.agent, kind: t.kind, title: t.title, status: t.status, progress: t.progress }))) };
    case 'read_ledger':
      return { ok: true, text: JSON.stringify(ledgerSummary()) };
    case 'request_decision': {
      const id = appendMessage(ctx.conversationId, 'brain', 'decision',
        String(args.title || '请拍板'), { detail: args.detail || '', sample_id: args.sample_id || null, actions: ['确认', '改完再确认'] });
      ctx.decisionIds.push(id);
      return { ok: true, text: `确认卡已出（消息 #${id}），等用户点选。` };
    }
    case 'open_panel': {
      const kind = args.kind === 'sample' ? 'sample' : null;
      if (!kind || !Number(args.id)) return { ok: false, text: 'open_panel 需要 kind=sample 和数字 id' };
      ctx.panel = { kind, id: Number(args.id) };
      return { ok: true, text: `界面将打开样本 #${args.id} 的详情。` };
    }
    case 'daily_brief': {
      const b = dailyBrief(3);
      return { ok: true, text: JSON.stringify({
        候选: b.candidates.map(c => ({
          标题: c.title, 链接: c.url, 来源: c.source, 信号分: c.score,
          命中赛道词: c.matched, 跨源同现: c.cross, 同现条目: c.twins.map(t => `${t.source}：${t.title}`),
          播放: c.metrics.plays
        })),
        账号类型表现: b.types.slice(0, 6),
        建议角度: b.angle.text,
        热点流: b.fresh.stale ? `已 ${b.fresh.age_days ?? '?'} 天没刷新，候选可能过时` : `最近一次刷新 ${b.fresh.last_seen_at}`,
        与站内已有题目重复而剔除: b.excluded
      }) };
    }
    default:
      return { ok: false, text: `未知工具 ${name}。可用：${TOOL_NAMES}` };
  }
}

/**
 * 大脑一个回合：用户一句话 → 循环（≤MAX_ROUNDS）→ 最终回复落库。
 * 返回 { reply, messages }；路由把 reply 相关卡片带给前端。
 */
export async function brainTurn(userText, conversationId = null, attachmentIds = null) {
  const cfg = resolveConfig();
  if (!cfg.ready) {
    const e = new Error('模型未配置：请先在设置里填写 Base URL、模型名与 API Key');
    e.status = 400; throw e;
  }
  assertBudget();
  const cid = (conversationId && conversationExists(conversationId)) ? Number(conversationId) : ensureConversation();
  let atts = [];
  if (Array.isArray(attachmentIds) && attachmentIds.length) {
    for (const aid of attachmentIds.slice(0, 8)) {
      const row = db.prepare('SELECT id, name, bytes, mime FROM attachments WHERE id = ?').get(Number(aid));
      if (row) atts.push(row);
    }
  }
  appendMessage(cid, 'user', 'text', String(userText).slice(0, 2000),
    atts.length ? { attachments: atts } : null);
  // 会话标题取首条用户消息；有了就不覆盖
  if (!db.prepare('SELECT title FROM conversations WHERE id = ?').get(cid)?.title) {
    db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(String(userText).slice(0, 24), cid);
  }
  maybeCompressHistory(cid);

  const ctx = { conversationId: cid, delegates: 0, taskIds: [], decisionIds: [], panel: null };
  const summary = conversationSummary(cid);
  const history = listMessages(cid, CONTEXT_MESSAGES)
    .slice(0, -1) // 刚插的用户消息由下面显式带上
    // 部分兼容端点拒绝非开头的 system 消息：system/task/decision 统一映射为 user + [kind] 前缀
    .map(m => ({ role: m.role === 'brain' ? 'assistant' : 'user', content: m.kind === 'text' ? m.content : `[${m.kind}] ${m.content}` }));
  const messages = [
    { role: 'system', content: `${BRAIN_SYSTEM}\n\n当前台账摘要：${JSON.stringify(ledgerSummary())}${summary ? `\n\n此前对话纪要：${summary}` : ''}` },
    ...history,
    { role: 'user', content: atts.length
      ? `${String(userText)}\n[用户附带附件：${atts.map(a => `${a.name}（${a.bytes}B，附件 id=${a.id}）`).join('；')}。附件内容读取通道尚未接入，回复时说明已收到即可，不要编造附件内容]`
      : String(userText) }
  ];

  let promptTokens = 0, completionTokens = 0, final = '';
  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const res = await chat({ messages, tools: TOOLS, temperature: 0.4 });
      promptTokens += res.usage.prompt_tokens || 0;
      completionTokens += res.usage.completion_tokens || 0;
      const msg = res.message;
      const calls = msg.tool_calls || [];
      if (msg.content) final = String(msg.content).trim();
      if (!calls.length) break;
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
      for (const call of calls) {
        const out = await dispatchTool(call.function?.name, safeParse(call.function?.arguments), ctx);
        messages.push({ role: 'tool', tool_call_id: call.id, content: out.ok ? out.text : `错误：${out.text}` });
        log.info('brain tool', { tool: call.function?.name, ok: out.ok });
      }
      messages.push({ role: 'user', content: '（继续：按上面的工具结果向用户汇报，或继续派活）' });
    }
    if (!final) final = '这一轮工具调用到上限还没收尾，先告诉我你想推进哪件事。';
  } finally {
    addTokens(promptTokens + completionTokens);
  }

  appendMessage(cid, 'brain', 'text', final,
    { tasks: ctx.taskIds, decisions: ctx.decisionIds, panel: ctx.panel },
    { prompt: promptTokens, completion: completionTokens });

  return {
    reply: final,
    conversationId,
    taskIds: ctx.taskIds,
    decisionIds: ctx.decisionIds,
    panel: ctx.panel,
    budget: budgetInfo()
  };
}

function safeParse(s) {
  try { return JSON.parse(s || '{}'); } catch { return {}; }
}

/* ---------- 任务唤醒：任务做完大脑被叫醒一次（§3.1） ---------- */

export async function wakeForTask(task) {
  const conversationId = task.conversation_id || ensureConversation();
  const artifact = task.artifact_json ? JSON.parse(task.artifact_json) : {};
  appendMessage(conversationId, 'system', 'task',
    `任务 #${task.id}（${task.agent}/${task.kind}）${task.status === 'done' ? '已完成' : `结束：${task.status}`}`,
    { task_id: task.id, ...artifact });
  if (!resolveConfig().ready) return; // 模型未配：账本消息已足够，不硬造汇报
  try {
    assertBudget();
    const messages = [
      { role: 'system', content: BRAIN_SYSTEM },
      { role: 'user', content: `任务账事件：${JSON.stringify({ id: task.id, agent: task.agent, kind: task.kind, status: task.status, title: task.title, progress: task.progress, artifact })}\n用两三句话向用户汇报结果与下一步（若拆解卡已生成，提醒需要确认）。` }
    ];
    const res = await chat({ messages, temperature: 0.4 });
    addTokens((res.usage.prompt_tokens || 0) + (res.usage.completion_tokens || 0));
    appendMessage(conversationId, 'brain', 'text', String(res.message?.content || '').trim() || '任务已结束。', { task_id: task.id });
  } catch (err) {
    log.warn('brain wake failed', { taskId: task.id, error: err.message });
  }
}

/* ---------- 状态接口 ---------- */

export function brainState(conversationId = null) {
  const cid = (conversationId && conversationExists(conversationId)) ? Number(conversationId) : ensureConversation();
  // 会话里最新一条消息的编号：前端轮询靠它发现新消息（任务汇报、确认卡、系统提示）
  const last = db.prepare('SELECT id FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1').get(cid);
  const decisions = db.prepare(`
    SELECT s.id AS sample_id, s.title, c.id AS card_id, c.created_at
    FROM samples s JOIN teardown_cards c ON c.sample_id = s.id
    WHERE c.status = 'draft' ORDER BY c.id DESC LIMIT 10`).all();
  return {
    conversationId: cid,
    lastMessageId: last ? last.id : 0,
    tasks: listTasks(8).map(t => ({ id: t.id, agent: t.agent, kind: t.kind, title: t.title, status: t.status, progress: t.progress, error: t.error })),
    decisions,
    budget: budgetInfo()
  };
}
