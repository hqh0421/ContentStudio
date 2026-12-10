/**
 * 浏览器回归（0.4.41）：用无头 Chrome 的 CDP 驱动真实页面，逐项断言界面行为。
 *
 * 为什么需要：冒烟只打接口；「右栏按钮 6 秒后失效」「切稿丢改动」「按钮点了没反应」这类问题
 * 只有页面真跑起来才看得见。本脚本不引第三方依赖，用 Node 自带的 WebSocket 直连 CDP。
 *
 * 前置（都在隔离环境里做，不要对着真实实例跑——会建稿、建任务、登记发布）：
 *   1) 起隔离实例：   cd app && node scripts/smoke-isolated.mjs --serve          （默认 8799）
 *   2) 起无头 Chrome：chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<临时目录> about:blank
 *   3) 跑本脚本：     node scripts/browser-check.mjs
 * 环境变量：BASE（默认 http://127.0.0.1:8799）、CDP（默认 http://127.0.0.1:9333）
 * 退出码：有 FAIL 为 1。脚本会在隔离库里留下两篇探针稿、一篇已登记发布的探针稿和几条已取消的任务，属预期。
 *
 * 模型未配置是本脚本的前提：好几项断言的就是「模型没配时如实提示」。隔离实例默认不配模型。
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = (process.env.BASE || 'http://127.0.0.1:8799').replace(/\/+$/, '');
const CDP = (process.env.CDP || 'http://127.0.0.1:9333').replace(/\/+$/, '');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const say = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const j = (url, opts) => fetch(url, opts).then(r => r.json());
const api = {
  get: async p => (await fetch(BASE + '/api' + p)).json(),
  post: (p, body) => fetch(BASE + '/api' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(r => r.json().then(data => ({ status: r.status, data }))),
  del: p => fetch(BASE + '/api' + p, { method: 'DELETE' }).then(r => r.json())
};

/* ---------- CDP 连接 ---------- */

async function pageWs() {
  for (let i = 0; i < 30; i++) {
    const list = await j(CDP + '/json/list').catch(() => []);
    const p = list.find(t => t.type === 'page');
    if (p?.webSocketDebuggerUrl) return p.webSocketDebuggerUrl;
    await sleep(500);
  }
  throw new Error(`CDP ${CDP} 上没有页面目标——无头 Chrome 起了吗（--remote-debugging-port）？`);
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP WebSocket 连不上')); });
  let id = 0;
  const pending = new Map();
  const events = [];
  // 故意触发的 400（模型未配置时点按钮）会在网络日志里留一条，不算脚本报错
  const expected = /\/api\/brain\/delegate/;
  ws.onmessage = ev => {
    const m = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') events.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !expected.test(m.params.entry.url || '')) {
      events.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
    }
  };
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evl = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.error || r.result?.exceptionDetails) throw new Error('页面内表达式出错: ' + JSON.stringify(r.error || r.result.exceptionDetails).slice(0, 400));
    return r.result.result.value;
  };
  return { send, evl, events, close: () => ws.close() };
}

const P = await connect(await pageWs());
await P.send('Page.enable');
await P.send('Runtime.enable');
await P.send('Log.enable');

async function load(url) {
  await P.send('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  await P.send('Page.navigate', { url });
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    const ready = await P.evl(`document.readyState === 'complete' && !document.querySelector('#view .app-loading') && (document.querySelector('#view')?.innerText || '').trim().length > 20`).catch(() => false);
    if (ready) return;
  }
  throw new Error('页面没渲染出来: ' + url);
}
const until = async (expr, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await P.evl(expr).catch(() => false)) return true; await sleep(300); } return false; };
const click = sel => P.evl(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
const text = sel => P.evl(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
const toastText = () => until(`document.querySelector('.toast')`, 4000).then(() => text('.toast'));
const taskCount = async () => (await api.get('/tasks')).items.length;
const section = name => console.log(`\n${name}`);

/** 往隔离库里插一条 running 的探针任务。直接写库而不是派真任务，是因为真任务几秒后就自己跑完了，
    没法稳定地等「一轮轮询之后按钮还能用」。库的位置问平台要（/api/system/status），不写死路径；
    只适用于宿主机直跑的隔离实例——容器方式下那是容器内路径，宿主机打不开。 */
const seedTask = async (title, conversationId) => {
  const dir = (await api.get('/system/status')).data_dir;
  const db = new DatabaseSync(path.join(dir, 'contentstudio.db'));
  try {
    const r = db.prepare(`INSERT INTO tasks (account_id, agent, kind, title, input_json, status, steps_json, progress, conversation_id)
                          VALUES ('main', '拆', 'teardown', ?, '{}', 'running', '[]', '进行中（回归探针）', ?)`).run(title, conversationId);
    return Number(r.lastInsertRowid);
  } finally {
    db.close();
  }
};

/* ================= 第一批：评审实测缺陷的修复 ================= */

section('T1–T6 评审实测缺陷');
{
  await load(BASE + '/');
  const t1 = await P.evl(`({ activeNav: document.querySelector('.nav-item.active')?.dataset.route, hash: location.hash })`);
  say('T1 默认进对话', t1.activeNav === 'chat', JSON.stringify(t1));

  // 右栏每 6 秒被整块换掉：等一轮轮询之后，按钮还得能用
  const conv = (await api.get('/brain/messages')).conversationId;
  await P.evl(`localStorage.setItem('cs.chat.conversation_id', ${JSON.stringify(String(conv))})`);
  const id2 = await seedTask('回归探针：待取消 A', conv);
  await load(BASE + '/#/chat');
  await sleep(7500);
  const clicked = await P.evl(`(() => { const b = document.querySelector('#rail-tasks [data-task-cancel="${id2}"]'); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
  await sleep(1500);
  const st2 = (await api.get(`/tasks/${id2}`)).status;
  say('T2 右栏「取消」在轮询之后仍可用', clicked === 'clicked' && st2 === 'cancelled', `${clicked} → ${st2}`);

  // 服务端写进会话的消息（这里是取消通知）要自动出现，不用用户做任何操作
  const id3 = await seedTask('回归探针：待取消 B', conv);
  await sleep(500);
  const mark = `任务 #${id3} 已取消`;
  const before = await P.evl(`document.querySelector('#chat-feed').innerText.includes(${JSON.stringify(mark)})`);
  await api.post(`/tasks/${id3}/cancel`, {});
  const shown = await until(`document.querySelector('#chat-feed').innerText.includes(${JSON.stringify(mark)})`, 9500);
  say('T3 服务端新消息自动出现在对话流', before === false && shown, shown ? '一轮轮询内出现（未做任何操作）' : '9.5 秒内没出现');

  const stamp = Date.now().toString(36);
  const mk = t => api.post('/articles', { title: t, platform: 'wechat', content_md: `## ${t}\n\n原始正文。\n` });
  const a = (await mk('回归探针稿A-' + stamp)).data;
  const b = (await mk('回归探针稿B-' + stamp)).data;
  await load(`${BASE}/#/create?id=${a.id}`);
  await P.evl(`(() => { const t = document.querySelector('#ed-md'); t.value += '\\n\\nAUTOSAVE-MARK-1 停手后应自动保存。'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const stateText = await text('#save-state');
  await sleep(2200);
  const autoSaved = String((await api.get(`/articles/${a.id}`)).content_md || '').includes('AUTOSAVE-MARK-1');
  const stateAfter = await text('#save-state');
  say('T4a 停手 1.2 秒自动保存', autoSaved && /自动保存/.test(stateText + stateAfter), `状态「${stateText}」→「${stateAfter}」· 服务端已存:${autoSaved}`);
  await P.evl(`(() => { const t = document.querySelector('#ed-md'); t.value += '\\n\\nFLUSH-MARK-2 输入后立刻切到别的稿。'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.draft[data-id="${b.id}"]').click(); return true; })()`);
  await sleep(1500);
  await click(`.draft[data-id="${a.id}"]`);
  await sleep(1500);
  const back = await P.evl(`({ edit: !!document.querySelector('#ed-md'), has1: (document.querySelector('#ed-md')?.value || '').includes('AUTOSAVE-MARK-1'), has2: (document.querySelector('#ed-md')?.value || '').includes('FLUSH-MARK-2') })`);
  const serverHas2 = String((await api.get(`/articles/${a.id}`)).content_md || '').includes('FLUSH-MARK-2');
  say('T4b 未保存就切稿不丢', back.edit && back.has1 && back.has2 && serverHas2, `${JSON.stringify(back)} 服务端:${serverHas2}`);

  await load(BASE + '/#/overview');
  const ov = await api.get('/overview');
  const t5 = await P.evl(`({ eyebrow: document.querySelector('.hero-eyebrow')?.textContent, cta: document.querySelector('.hero-actions a')?.getAttribute('href') })`);
  say('T5 总览周数按真实日期算、「继续创作」指向最新草稿', /第 \d+ 周（.+–.+）/.test(t5.eyebrow || '') && (ov.latestDraft ? t5.cta === '#/create?id=' + ov.latestDraft.id : true), `${t5.eyebrow} · ${t5.cta}`);
  say('T6 全程无脚本报错', P.events.length === 0, P.events.length ? P.events.slice(0, 5).join(' | ') : '0 条');
  P.events.length = 0;
}

/* ================= 第二批：0.4.41 的新界面 ================= */

section('T7 素材 → 发现爆款（赛道筛）');
{
  await load(BASE + '/#/assets');
  await until(`document.querySelector('.ops-table')`, 8000);
  const active = (await text('.chip.active[data-dv-track]')).trim();
  say('T7a 默认 chip 是「只看赛道」', /只看赛道/.test(active), active);
  const head = (await text('.ops-table thead')).replace(/\s+/g, ' ').trim();
  say('T7b 表头有「赛道」列', /赛道/.test(head) && /同现/.test(head), head);
  const rowsTrack = await P.evl(`document.querySelectorAll('.ops-table tbody tr').length`);
  const dashInTrack = await P.evl(`[...document.querySelectorAll('.ops-table tbody tr')].filter(tr => (tr.children[1]?.textContent || '').trim() === '—').length`);
  say('T7c 赛道视图里没有「—」行', rowsTrack > 0 && dashInTrack === 0, `rows ${rowsTrack}, dash ${dashInTrack}`);
  const ctx = await text('#context-pill');
  say('T7d 顶部上下文显示 赛道内 N/M', /赛道内 \d+\/\d+/.test(ctx), ctx);
  await click('[data-dv-track="0"]');
  await until(`document.querySelector('.chip.active[data-dv-track="0"]')`, 6000);
  await sleep(400);
  const rowsAll = await P.evl(`document.querySelectorAll('.ops-table tbody tr').length`);
  const dashAll = await P.evl(`[...document.querySelectorAll('.ops-table tbody tr')].filter(tr => (tr.children[1]?.textContent || '').trim() === '—').length`);
  say('T7e 切到「全部」后出现赛道外的行', rowsAll !== rowsTrack && dashAll > 0, `rows ${rowsAll}, dash ${dashAll}`);
  await click('[data-dv-track="1"]');
  await until(`document.querySelector('.chip.active[data-dv-track="1"]')`, 6000);
  await sleep(300);
  say('T7f 切回「只看赛道」', (await P.evl(`document.querySelectorAll('.ops-table tbody tr').length`)) === rowsTrack);
}

section('T8 素材页按钮直接派活（模型未配置）');
{
  const n0 = await taskCount();
  if (!(await click('[data-dv-topic]'))) { say('T8（看板没有可点的行，跳过）', true); }
  else {
    const t = await toastText();
    say('T8a 「转选题」：toast 说明模型未配置', /模型未配置/.test(t), t);
    say('T8b 没有静默跳到对话页', (await P.evl('location.hash')) === '#/assets');
    say('T8c 没有产生注定失败的任务', (await taskCount()) === n0);
    await click('[data-dv-tear]');
    const t2 = await toastText();
    say('T8d 「拆这条」：同样如实提示', /模型未配置/.test(t2), t2);
  }
  say('T8e 无脚本报错', P.events.length === 0, P.events.join(' | ').slice(0, 300));
  P.events.length = 0;
}

section('T9 对话页右栏「今天写什么」');
let mainConv = 0;
{
  // 需要一个有消息的会话：没有就用直派接口造一条带任务卡的消息，再把任务取消
  let withMsgs = (await api.get('/brain/conversations')).items.find(c => c.message_count > 0);
  if (!withMsgs) {
    const d = await api.post('/brain/delegate', { agent: '找', input: {}, title: '回归探针：造一条消息' });
    await api.post(`/tasks/${d.data.taskId}/cancel`, {});
    withMsgs = { id: d.data.conversationId };
  }
  mainConv = withMsgs.id;
  await P.evl(`localStorage.setItem('cs.chat.conversation_id', ${JSON.stringify(String(mainConv))})`);
  await load(BASE + '/#/chat');
  await until(`document.querySelector('#rail-tasks')`, 8000);
  say('T9a 选中的会话有消息（不是欢迎语空状态）', !(await P.evl(`!!document.querySelector('.chat-hero')`)), `会话 #${mainConv}`);
  const brief = await api.get('/brain/brief');
  say('T9b 右栏有「今天写什么」卡', await P.evl(`!!document.querySelector('#rail-brief')`));
  const btns = await P.evl(`document.querySelectorAll('#rail-brief [data-brief-topic]').length`);
  say('T9c 右栏候选数 = 接口候选数', btns === brief.candidates.length, `按钮 ${btns} · 接口 ${brief.candidates.length}`);
  const n0 = await taskCount();
  if (btns) {
    await click('#rail-brief [data-brief-topic]');
    const t = await toastText();
    say('T9d 右栏「转选题」：模型未配置时如实提示、不建任务', /模型未配置/.test(t) && (await taskCount()) === n0, t);
  }
  say('T9e 无脚本报错', P.events.length === 0, P.events.join(' | ').slice(0, 300));
  P.events.length = 0;
}

section('T10 新对话 → 欢迎语下的完整块');
{
  const before = Number(await P.evl(`localStorage.getItem('cs.chat.conversation_id')`));
  await click('#conv-new');
  await until(`Number(localStorage.getItem('cs.chat.conversation_id')) !== ${before} && document.querySelector('.chat-hero')`, 8000);
  const cid = Number(await P.evl(`localStorage.getItem('cs.chat.conversation_id')`));
  const brief = await api.get('/brain/brief');
  say('T10a 新会话是空状态且带完整块', cid !== mainConv && (await P.evl(`!!document.querySelector('.chat-hero .brief[data-brief]')`)));
  const n = await P.evl(`document.querySelectorAll('.chat-hero .brief-cand').length`);
  say('T10b 完整块里有候选行与「转选题」', n === brief.candidates.length && (await P.evl(`document.querySelectorAll('.chat-hero [data-brief-topic]').length`)) === brief.candidates.length, `候选 ${brief.candidates.length}`);
  say('T10c 标题是「今天写什么」', /今天写什么/.test(await text('.chat-hero h3')), await text('.chat-hero h3'));
  say('T10d 完整块里有账号类型表现', /中位|样本小|暂无数据/.test(await text('.chat-hero .brief-foot')), (await text('.chat-hero .brief-foot')).replace(/\s+/g, ' ').slice(0, 100));
  const refresh = await P.evl(`document.querySelectorAll('.chat-hero [data-brief-refresh]').length`);
  say(`T10e 热点流过时时给出刷新入口（当前 stale=${brief.fresh.stale}）`, !brief.fresh.stale || refresh > 0, `刷新按钮 ${refresh}`);
  await api.del('/brain/conversations/' + cid);
  await P.evl(`localStorage.setItem('cs.chat.conversation_id', ${JSON.stringify(String(mainConv))})`);
  say('T10f 无脚本报错', P.events.length === 0, P.events.join(' | ').slice(0, 300));
  P.events.length = 0;
}

section('T11 总览页「今天写什么」卡');
{
  await load(BASE + '/#/overview');
  await until(`document.querySelector('[data-brief]') || document.querySelector('.hero')`, 8000);
  await sleep(400);
  const title = await P.evl(`document.querySelector('[data-brief]')?.closest('.card')?.querySelector('.card-t')?.textContent || ''`);
  say('T11 总览有「今天写什么」卡', title.includes('今天写什么') && (await text('[data-brief]')).length > 20, title);
  say('T11 无脚本报错', P.events.length === 0, P.events.join(' | ').slice(0, 300));
  P.events.length = 0;
}

section('T12 设置面板 ⑤ 闸门 与 ⑥ 今天写什么');
{
  await click('#settings');
  await until(`document.querySelector('.modal')`, 6000);
  await sleep(300);
  const h = await P.evl(`[...document.querySelectorAll('.settings-h b')].map(b => b.textContent).join(' | ')`);
  say('T12a 设置分组含 ⑤ 与 ⑥', /⑤ D-1 闸门口径/.test(h) && /⑥ 今天写什么/.test(h), h);
  const ids = await P.evl(`['g-banned','g-digest','g-overlap','d-keywords','d-noise','d-time'].map(id => !!document.getElementById(id)).join(',')`);
  say('T12b ⑤ 的三项与 ⑥ 的三项输入都在', ids === 'true,true,true,true,true,true', ids);
  await click('.modal [data-close]');
  await sleep(300);
}

section('T13 发布登记弹层（D-1 闸门）');
{
  // 每次随机成句：登记过的探针稿已是「已发文章」，内容雷同会被重合率拦下
  const words = ['清晨', '港口', '列车', '灯塔', '茶园', '远山', '集市', '码头', '果园', '书屋', '石桥', '溪水', '麦田', '星空', '海风', '松林', '古镇', '渔船', '炊烟', '渡口'];
  const pick = () => words[Math.floor(Math.random() * words.length)];
  const body = Array.from({ length: 30 }, () => `${pick()}时分，${pick()}边的${pick()}映着${pick()}，守塔人编号${Math.floor(Math.random() * 1e6)}沿${pick()}走过。`).join('');
  const created = (await api.post('/articles', { title: `回归探针发布稿-${Date.now().toString(36)}`, platform: 'wechat', content_md: `## 探针小节\n\n${body}`, summary: '这是一段用于验证闸门流程的摘要。' })).data;
  const gate = await api.get(`/gate/check/${created.id}`);
  say('T13a 探针稿的脚本项全部通过', gate.failing.length === 0, `不放行 ${JSON.stringify(gate.failing)} · 需确认 ${gate.needConfirm.length}`);
  await load(`${BASE}/#/create?id=${created.id}`);
  await until(`document.querySelector('#publish')`, 8000);
  await click('#publish');
  await until(`document.querySelector('.modal [data-confirm]')`, 8000);
  await sleep(300);
  const n = await P.evl(`document.querySelectorAll('.modal [data-confirm]').length`);
  const disabled = await P.evl(`document.querySelectorAll('.modal [data-confirm]:disabled').length`);
  const bodyText = (await text('.modal .modal-body')).replace(/\s+/g, ' ');
  say('T13b 弹层列出 13 项、通过项禁用勾选、分两栏', n === 13 && disabled > 0 && /脚本检查（平台已判定）/.test(bodyText) && /人工确认/.test(bodyText), `共 ${n} 项 · 禁用 ${disabled}`);
  await click('.modal [data-ok]');
  const t1 = await toastText();
  say('T13c 一项没勾就点确定 → 提示还有几项没确认、弹层不关', /没确认/.test(t1) && (await P.evl(`!!document.querySelector('.modal [data-confirm]')`)), t1);
  await P.evl(`document.querySelectorAll('.modal [data-confirm]:not(:disabled)').forEach(x => { x.checked = true; }); document.querySelectorAll('.toast').forEach(t => t.remove());`);
  await click('.modal [data-ok]');
  const t2 = await until(`document.querySelector('.toast') && /已登记发布|没确认|失败|未通过/.test(document.querySelector('.toast').textContent)`, 8000).then(() => text('.toast'));
  await until(`!document.querySelector('.modal')`, 8000);
  const status = (await api.get('/articles/' + created.id)).status;
  say('T13d 勾齐后登记成功 → 稿件变为已发布', /已登记发布/.test(t2) && status === 'published', `${t2} · status ${status}`);
  say('T13e 无脚本报错', P.events.length === 0, P.events.join(' | ').slice(0, 300));
  P.events.length = 0;
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'} · pass ${results.length - failed.length} · fail ${failed.length}`);
P.close();
process.exit(failed.length ? 1 : 0);
