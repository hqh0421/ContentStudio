import { api } from './api.js';
import { go } from './nav.js';
import { esc } from './format.js';
import { openModal, toast } from './ui.js';

const TOOL_LABELS = {
  list_recent_articles: '读历史文章',
  get_performance_summary: '算账号表现',
  list_topics: '查选题库',
  search_hot_topics: '抓热搜',
  search_intel: '检索行业情报源',
  save_topic: '写选题卡',
  save_draft: '存草稿',
  get_article: '读稿件',
  generate_cover: '生成封面',
  list_covers: '查封面记录',
  push_wechat_draft: '推公众号草稿箱',
  list_wechat_drafts: '查草稿箱',
  fetch_wechat_metrics: '拉取运营数据'
};

function statusLine(ok, text) {
  return `<span class="conn-pill ${ok ? 'on' : 'off'}">${ok ? '已就绪' : '待配置'}</span><span class="view-note">${esc(text)}</span>`;
}

/** 设置面板：模型 / 代理 / 封面 / 公众号四段，共用一个入口。 */
export async function openSettings(afterSave) {
  let conn;
  try { conn = await api.get('/connections'); }
  catch (err) { toast(err.message, 'err'); return; }

  const cfg = conn.model;
  const net = conn.net || {};
  const image = conn.image || {};
  const wx = conn.wechat || {};
  const opts = cfg.providers.map(p =>
    `<option value="${esc(p.id)}" ${p.id === cfg.provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('');
  const preset = cfg.providers.find(p => p.id === cfg.provider) || {};
  const keyHint = cfg.keySource
    ? `已设置（${cfg.keySource === 'env' ? '环境变量' : '设置面板'}，尾号 ${esc(cfg.keyTail)}）。留空沿用。`
    : '未设置。密钥只存在本机，不会回显。';

  const body = `
    <div class="settings-group">
      <div class="settings-h"><b>① 写作模型</b>${statusLine(cfg.ready, `${esc(cfg.model || '未选模型')} · ${esc(cfg.label || '')}`)}</div>
      <div class="field"><label>服务商</label><select id="a-provider">${opts}</select></div>
      <div class="field"><label>Base URL</label><input type="text" id="a-base" autocomplete="off" value="${esc(cfg.baseUrl || preset.base_url || '')}" placeholder="https://open.bigmodel.cn/api/paas/v4"></div>
      <div class="field"><label>模型名</label><input type="text" id="a-model" autocomplete="off" value="${esc(cfg.model || preset.model || '')}" placeholder="glm-4-flash"></div>
      <div class="field"><label>API Key</label><input type="password" id="a-key" autocomplete="off" placeholder="留空不修改">
        <div class="hint">${keyHint}</div></div>
    </div>

    <div class="settings-group">
      <div class="settings-h"><b>② 本机代理</b>${statusLine(net.openaiProxied, 'ChatGPT 调用走代理')}</div>
      <label class="checkline"><input type="checkbox" id="n-enabled" ${net.enabled ? 'checked' : ''}><span>启用代理（境外接口才走，国内接口直连）</span></label>
      <div class="field"><label>代理地址</label><input type="text" id="n-url" autocomplete="off" value="${esc(net.url || '')}" placeholder="http://host.docker.internal:7892"></div>
      <div class="field"><label>走代理的域名</label><input type="text" id="n-hosts" autocomplete="off" value="${esc((net.hosts || []).join(', '))}">
        <div class="hint">逗号分隔；默认 api.openai.com。填了 OpenAI Key 就会由 ChatGPT 生成正文与封面。</div></div>
    </div>

    <div class="settings-group">
      <div class="settings-h"><b>③ 封面生成</b>${statusLine(image.ready, `${esc(image.label || '')} · ${esc(image.model || '')}`)}</div>
      <div class="field"><label>通道</label><select id="i-provider">
        <option value="auto" ${image.provider === 'auto' ? 'selected' : ''}>自动（有 OpenAI Key 用 ChatGPT，否则用智谱）</option>
        <option value="chatgpt" ${image.provider === 'chatgpt' ? 'selected' : ''}>ChatGPT（浏览器会话·opencli，无需 Key）</option>
        <option value="openai" ${image.provider === 'openai' ? 'selected' : ''}>ChatGPT / OpenAI</option>
        <option value="zhipu" ${image.provider === 'zhipu' ? 'selected' : ''}>智谱 CogView</option>
      </select></div>
      <div class="field"><label>图片模型</label><input type="text" id="i-model" autocomplete="off" value="${esc(image.model === 'gpt-image-1' || image.model === 'cogview-3-flash' || image.model === 'chatgpt-web' ? '' : (image.model || ''))}" placeholder="留空用通道默认（gpt-image-1 / cogview-3-flash）"></div>
      <div class="field"><label>封面专用 Key</label><input type="password" id="i-key" autocomplete="off" placeholder="留空则复用写作模型或环境变量的 Key">
        <div class="hint">OpenAI Key 填这里就会用 ChatGPT 出图；填 __clear__ 可清除。</div></div>
    </div>

    <div class="settings-group">
      <div class="settings-h"><b>④ 公众号</b>${statusLine(wx.ready, wx.ready ? `${esc(wx.appid)} · ${esc(wx.source || '')}` : '填 AppID / AppSecret 后可推草稿箱、拉数据')}</div>
      <div class="field"><label>AppID</label><input type="text" id="w-appid" autocomplete="off" placeholder="${wx.appid ? '已配置 ' + esc(wx.appid) + '，留空不修改' : 'wx...' }"></div>
      <div class="field"><label>AppSecret</label><input type="password" id="w-secret" autocomplete="off" placeholder="${wx.ready ? '已配置，留空不修改' : '在公众号后台「基本配置」里查看'}"></div>
      <div class="field"><label>作者名</label><input type="text" id="w-author" autocomplete="off" value="${esc(wx.author || '')}"></div>
      <div class="field"><label>公众号昵称（「从微信同步文章」按它定位账号）</label><input type="text" id="w-nickname" autocomplete="off" value="${esc(wx.nickname || '')}" placeholder="后台显示的账号名，如：做AI落地的Hassan"></div>
    </div>

    <div class="conn-test"><button class="btn btn-sm" type="button" id="conn-test">检测全部连接</button><span id="conn-result" class="view-note"></span></div>
  `;

  const modal = openModal({
    title: '连接设置',
    sub: '写作、封面、草稿箱、数据四条链路都在这里配。改完立即生效，不用重启。',
    okText: '保存设置',
    width: 620,
    body,
    onOk: async (wrap) => {
      const base = wrap.querySelector('#a-base').value.trim();
      const model = wrap.querySelector('#a-model').value.trim();
      if (!base || !model) { toast('Base URL 与模型名都要填', 'err'); return false; }
      await api.post('/agent/config', {
        provider: wrap.querySelector('#a-provider').value,
        base_url: base,
        model,
        api_key: wrap.querySelector('#a-key').value
      });
      const settings = {
        'net.proxy_enabled': wrap.querySelector('#n-enabled').checked ? '1' : '0',
        'net.proxy_url': wrap.querySelector('#n-url').value.trim(),
        'net.proxy_hosts': wrap.querySelector('#n-hosts').value.trim(),
        'image.provider': wrap.querySelector('#i-provider').value,
        'wechat.author': wrap.querySelector('#w-author').value.trim(),
        'wechat.nickname': wrap.querySelector('#w-nickname').value.trim()
      };
      const iModel = wrap.querySelector('#i-model').value.trim();
      const iKey = wrap.querySelector('#i-key').value.trim();
      const wAppid = wrap.querySelector('#w-appid').value.trim();
      const wSecret = wrap.querySelector('#w-secret').value.trim();
      if (iModel) settings['image.model'] = iModel;
      if (iKey) settings['image.api_key'] = iKey;
      if (wAppid) settings['wechat.appid'] = wAppid;
      if (wSecret) settings['wechat.appsecret'] = wSecret;
      await api.post('/settings', settings);
      toast('设置已保存');
      if (afterSave) afterSave();
    }
  });

  const sel = modal.wrap.querySelector('#a-provider');
  sel.addEventListener('change', () => {
    const p = cfg.providers.find(x => x.id === sel.value);
    if (!p) return;
    modal.wrap.querySelector('#a-base').value = p.base_url || '';
    modal.wrap.querySelector('#a-model').value = p.model || '';
  });

  modal.wrap.querySelector('#conn-test').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const out = modal.wrap.querySelector('#conn-result');
    btn.disabled = true;
    out.textContent = '检测中…';
    try {
      const r = await api.post('/connections/test', { target: 'all' });
      const bits = [];
      bits.push(`模型 ${r.model?.ok ? '连通' : '未通'}`);
      bits.push(`封面 ${r.image?.ok ? '就绪' : '缺 Key'}`);
      bits.push(`公众号 ${r.wechat?.ok ? '连通' : '未通'}`);
      out.textContent = bits.join(' · ');
      if (!r.wechat?.ok && r.wechat?.message) toast(r.wechat.message, 'err');
      else if (!r.model?.ok && r.model?.message) toast(r.model.message, 'err');
      else if (r.wechat?.ok && r.model?.ok) toast('全部连接正常');
    } catch (err) { out.textContent = err.message; }
    finally { btn.disabled = false; }
  });
}

function renderSteps(run) {
  const rows = (run.steps || []).map(s => {
    if (s.type === 'say') return `<div class="run-say">${esc(s.text)}</div>`;
    const tone = s.status === 'error' ? 'err' : s.status === 'running' ? 'run' : 'ok';
    const label = TOOL_LABELS[s.name] || s.name;
    return `<div class="run-step ${tone}"><span class="run-dot"></span><b>${esc(label)}</b>
      <span class="run-args">${esc(s.args || '')}</span>
      ${s.ms ? `<span class="run-ms">${s.ms}ms</span>` : ''}
      ${s.error ? `<span class="run-err">${esc(s.error)}</span>` : ''}</div>`;
  }).join('');

  const status = run.status === 'done'
    ? `<div class="run-done">完成 · 产出 ${run.result?.artifacts?.length || 0} 项</div>`
    : run.status === 'failed'
      ? `<div class="run-fail">失败：${esc(run.error || '未知错误')}</div>`
      : `<div class="run-pending">执行中…</div>`;
  return rows + status;
}

/** 任务弹层的唯一轮询实现：写作任务与一键流水线共用。 */
function pollModal({ title, sub, initial, poll, render, done, doneTitle, onDone }) {
  const modal = openModal({
    title, sub, okText: '关闭', cancelText: '后台运行', width: 640,
    body: `<div id="poll-box" class="run-steps">${initial}</div>`,
    onOk: () => true
  });
  const box = modal.wrap.querySelector('#poll-box');
  let timer = null;
  let alive = true;
  let finished = false;

  const tick = async () => {
    if (!alive) return;
    try {
      const state = await poll();
      if (!box.isConnected) { alive = false; clearInterval(timer); return; }
      box.innerHTML = render(state);
      box.scrollTop = box.scrollHeight;
      if (done(state) && !finished) {
        finished = true;
        clearInterval(timer);
        const h3 = modal.wrap.querySelector('h3');
        const cancel = modal.wrap.querySelector('[data-close]');
        if (h3) h3.textContent = doneTitle(state);
        if (cancel) cancel.style.display = 'none';
        if (onDone) onDone(state);
      }
    } catch (err) {
      clearInterval(timer);
      if (box.isConnected) box.innerHTML = `<div class="run-fail">读取进度失败：${esc(err.message)}</div>`;
    }
  };
  timer = setInterval(tick, 1500);
  tick();
  return modal;
}

/** 发起一次写作 / 交付任务。 */
export async function runTask({ skill, task, onDone }) {
  let cfg;
  try { cfg = (await api.get('/agent/config')).config; }
  catch (err) { toast(err.message, 'err'); return; }
  if (!cfg.ready) { toast('先配好模型再跑', 'err'); openSettings(); return; }

  let started;
  try { started = await api.post('/agent/run', { skill, task }); }
  catch (err) { toast(err.message, 'err'); return; }

  pollModal({
    title: '正在执行',
    sub: `${esc(cfg.model)} · 任务 ${esc(started.id)}`,
    initial: '<div class="run-pending">已提交，等待第一步…</div>',
    poll: () => api.get(`/agent/runs/${started.id}`),
    render: renderSteps,
    done: s => s.status !== 'running',
    doneTitle: s => s.status === 'done' ? '已完成' : '执行失败',
    onDone: (run) => {
      const n = run.result?.artifacts?.length || 0;
      if (run.status === 'done') { toast(n ? `完成，产出 ${n} 项` : '完成'); if (onDone) onDone(run); }
      else toast(run.error || '任务失败', 'err');
    }
  });
}

function renderPipeline(run) {
  const rows = (run.steps || []).map(s => {
    const tone = s.status === 'error' ? 'err' : s.status === 'running' ? 'run' : 'ok';
    return `<div class="run-step ${tone}"><span class="run-dot"></span><b>${esc(s.label)}</b>
      <span class="run-args">${esc(s.detail || '')}</span>
      ${s.ms ? `<span class="run-ms">${s.ms}ms</span>` : ''}
      ${s.error ? `<span class="run-err">${esc(s.error)}</span>` : ''}</div>`;
  }).join('');
  const result = run.result || {};
  const media = result.push?.media_id;
  const extra = media ? `<div class="run-say">草稿箱 media_id：${esc(media)} · 到公众号后台草稿箱即可预览并手工发布。</div>` : '';
  const cover = result.cover?.url
    ? `<img class="pipe-cover" src="${esc(result.cover.url)}" alt="生成的封面">` : '';
  const status = run.status === 'done'
    ? `<div class="run-done">流水线完成 · ${(run.steps || []).filter(s => s.status === 'ok').length}/${(run.requested || []).length} 步成功</div>`
    : run.status === 'failed'
      ? `<div class="run-fail">中断：${esc(run.error || '')}</div>`
      : `<div class="run-pending">执行中…</div>`;
  return cover + rows + extra + status;
}

/** 一键成稿：写正文 → 封面 → 草稿箱 → 拉数据。 */
export async function runPipeline({ article_id, steps, options = {}, onDone }) {
  let started;
  try { started = await api.post('/pipeline/run', { article_id, steps, options }); }
  catch (err) { toast(err.message, 'err'); return; }
  pollModal({
    title: '正在成稿',
    sub: `稿件 #${article_id} · ${(started.steps || []).length} 个步骤 · ${esc(started.id)}`,
    initial: '<div class="run-pending">已提交，等待第一步…</div>',
    poll: () => api.get(`/pipeline/runs/${started.id}`),
    render: renderPipeline,
    done: s => s.status !== 'running',
    doneTitle: s => s.status === 'done' ? '已完成' : '流水线中断',
    onDone: (run) => {
      const ok = (run.steps || []).filter(s => s.status === 'ok').length;
      toast(run.status === 'done' ? `完成 ${ok} 步` : (run.error || '流水线中断'), run.status === 'done' ? 'ok' : 'err');
      if (onDone) onDone(run);
    }
  });
}

/**
 * 面板按钮 = 给大脑发一句预设的话（module-plan §5.3）。
 * 模型未配置时返回 false，调用方走旧路径兜底——老用法不退化。
 */
export async function askBrain(text) {
  try {
    const cfg = await api.get('/agent/config');
    if (!cfg?.config?.ready) return false;
  } catch { return false; }
  sessionStorage.setItem('brain-pending', text);
  go('/chat');
  return true;
}
