import { api } from './api.js';
import { go } from './nav.js';
import { esc } from './format.js';
import { openModal, toast } from './ui.js';
import { modelOptions, effortOptions, parseCatalog } from './cli-model-ui.js';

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
  const gate = conn.gate || {};
  const disc = conn.discover || {};
  const runner = conn.runner || { mode: 'local_cli', cli_provider: 'agy', clis: {} };
  const profiles = structuredClone(runner.cli_model_profiles || {});
  const cliSummary = Object.values(runner.clis || {}).map(c => `${c.id}:${c.available ? '就绪' : '未装'}`).join(' · ');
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

    <div class="settings-group">
      <div class="settings-h"><b>⑤ D-1 闸门口径</b>${statusLine(!!gate.banned_words, gate.banned_words ? `禁字表已配置（${gate.banned_words.split(/[\n,，、;；]+/).filter(s => s.trim()).length} 个词）` : '未配置禁字表，「禁字扫描」转人工确认')}</div>
      <div class="field"><label>禁字表（换行或逗号分隔）</label><textarea id="g-banned" rows="4" placeholder="平台禁词、行业敏感词、自己不用的词；留空则「禁字扫描」每次转人工确认">${esc(gate.banned_words || '')}</textarea></div>
      <div class="field"><label>摘要字数上限（公众号）</label><input type="number" id="g-digest" min="1" max="300" value="${Number(gate.digest_max) || 120}"></div>
      <div class="field"><label>与旧文重合率：达到多少不放行 / 多少起提示</label><input type="text" id="g-overlap" value="${gate.overlap_fail ?? 0.15} / ${gate.overlap_warn ?? 0.05}" placeholder="0.15 / 0.05">
        <div class="hint">填两个 0–1 之间的数，用 / 隔开；0.15 表示稿件的字符三元组有 15% 能在某一篇旧文里找到。两个阈值都是平台默认值，按你的 SOP 口径改。</div></div>
    </div>

    <div class="settings-group">
      <div class="settings-h"><b>⑥ 今天写什么</b>${statusLine((disc.counts?.relevant || 0) > 0, disc.custom ? `自定义赛道词表（${disc.keywords.length} 个词）· 赛道内 ${disc.counts?.relevant ?? 0} 条` : `默认 AI 赛道词表（${disc.keywords.length} 个词）· 赛道内 ${disc.counts?.relevant ?? 0} 条`)}</div>
      <div class="field"><label>赛道关键词（换行或逗号分隔）</label><textarea id="d-keywords" rows="4" placeholder="留空用默认的 AI 赛道词表：AI、人工智能、大模型、智能体、GPT …">${esc(disc.custom || '')}</textarea>
        <div class="hint">「发现爆款」默认只显示标题命中这些词、或来自 AI 订阅流的条目；保存后按新词表把已有条目重算一遍。英文词按整词匹配。</div></div>
      <div class="field"><label>噪音词（命中就不算赛道内）</label><textarea id="d-noise" rows="3" placeholder="留空用默认表：AI动画、AI翻唱、AI影视、AI制作人 …">${esc(disc.noiseCustom || '')}</textarea>
        <div class="hint">B 站的 AI 动画、AI 翻唱这类娱乐内容标题里也有「AI」，不剔掉的话每日候选前几条全是它们。</div></div>
      <div class="field"><label>每天几点自动刷新热点流（HH:MM）</label><input type="text" id="d-time" value="${esc(disc.auto_time || '08:50')}" placeholder="08:50">
        <div class="hint">只读公开榜单与订阅流，不碰桥和公众号后台。${disc.auto_last_result ? `上次：${esc(disc.auto_last_result)}` : '还没自动刷新过。'}</div></div>
    </div>

    <div class="settings-group">
      <div class="settings-h"><b>⑦ 执行引擎与视频资产库（双模）</b>${statusLine(runner.ready, runner.mode === 'qianzhi_harness' ? `商业模式 · qianzhi-harness` : `本机强脑模式 · ${esc(runner.cli_provider)} (${cliSummary})`)}</div>
      <div class="field"><label>执行模式</label><select id="r-mode">
        <option value="local_cli" ${runner.mode === 'local_cli' ? 'selected' : ''}>本机 CLI 强脑模式（自用：直接调本机 AGY / GPT Codex）</option>
        <option value="qianzhi_harness" ${runner.mode === 'qianzhi_harness' ? 'selected' : ''}>商业托管模式（客户交付：接入 qianzhi-harness 多 Agent 编排）</option>
      </select></div>
      <div class="field"><label>本机默认 CLI</label><select id="r-cli">
        <option value="agy" ${runner.cli_provider === 'agy' ? 'selected' : ''}>Antigravity (agy) ${runner.clis?.agy?.available ? '✅ 已检测到' : '❌ 未检测到'}</option>
        <option value="codex" ${runner.cli_provider === 'codex' ? 'selected' : ''}>OpenAI Codex / GPT (codex) ${runner.clis?.codex?.available ? '✅ 已检测到' : '（点顶栏「连接 CLI」可一键安装）'}</option>
        <option value="codebuddy" ${runner.cli_provider === 'codebuddy' ? 'selected' : ''}>腾讯 WorkBuddy Code ${runner.clis?.codebuddy?.available ? '· 已安装' : '· 未安装'}</option>
      </select></div>
      <div class="field"><label>当前 CLI 模型目录（每个 CLI 单独保存）</label>
        <textarea id="r-catalog" rows="4" placeholder="model-id | low,medium,high"></textarea>
        <div class="hint" id="r-effort-hint"></div><button class="btn btn-sm" type="button" id="r-catalog-apply">更新可选目录</button> <button class="btn btn-sm" type="button" id="r-catalog-import" hidden>导入 CLI 声明的型号</button>
        <div class="hint">从官方模型列表登记实际可见的模型 ID 及支持强度，每行一项。不代表账号已获授权；登记不消耗模型额度。留空沿用 CLI 默认。</div>
        ${runner.cli_legacy_model ? '<div class="hint">旧版跨 CLI 共用模型已停用，请在对应 CLI 重新登记选择。</div>':''}
      </div>
      <div class="field"><label>CLI 模型</label><select id="r-model"></select></div>
      <div class="field"><label>思考强度（按所选模型支持项）</label><select id="r-effort"></select></div>
      <div class="field"><label>本地视频资产工坊根目录（CreatorVideoStudio）</label><input type="text" id="r-root" value="${esc(runner.studio_root || 'D:\\AI\\creator-video-studio')}">
        <div class="hint">${runner.studio_exists ? '✅ 目录存在，资产中台可直接扫描预览' : '⚠️ 目录未找到，请核对路径'}</div></div>
      <div class="field"><label>商业化 qianzhi-harness 接口地址（切商业模式时必填）</label><input type="text" id="r-harness-url" value="${esc(runner.harness_url || '')}" placeholder="http://127.0.0.1:8090/api/runs"></div>
      <div class="field"><label>qianzhi-harness Token（可选）</label><input type="password" id="r-harness-token" autocomplete="off" placeholder="${runner.harness_has_token ? '已配置，留空不修改' : '留空不填'}"></div>
    </div>

    <div class="conn-test"><button class="btn btn-sm" type="button" id="conn-test">检测全部连接</button><span id="conn-result" class="view-note"></span></div>
  `;

  const modal = openModal({
    title: '连接设置',
    sub: '写作、封面、草稿箱、数据、闸门口径、每日候选都在这里配。改完立即生效，不用重启。',
    okText: '保存设置',
    width: 620,
    body,
    onOk: async (wrap) => {
      try { captureProfile(); } catch(err) {toast(err.message,'err');return false;}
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
      settings['gate.banned_words'] = wrap.querySelector('#g-banned').value.trim();
      const digestMax = Number(wrap.querySelector('#g-digest').value);
      if (Number.isInteger(digestMax) && digestMax > 0) settings['gate.digest_max'] = String(digestMax);
      const [failAt, warnAt] = wrap.querySelector('#g-overlap').value.split('/').map(s => Number(s.trim()));
      if (failAt > 0 && failAt < 1 && warnAt > 0 && warnAt < 1 && failAt > warnAt) {
        settings['gate.overlap_fail'] = String(failAt);
        settings['gate.overlap_warn'] = String(warnAt);
      }
      settings['discover.track_keywords'] = wrap.querySelector('#d-keywords').value.trim();
      settings['discover.noise_keywords'] = wrap.querySelector('#d-noise').value.trim();
      const hm = wrap.querySelector('#d-time').value.trim();
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) settings['discover.auto_time'] = hm;
      settings['runner.mode'] = wrap.querySelector('#r-mode').value;
      settings['runner.cli_provider'] = wrap.querySelector('#r-cli').value;
      settings['runner.cli_model_profiles'] = JSON.stringify(profiles);
      const studioRootVal = wrap.querySelector('#r-root').value.trim();
      if (studioRootVal) settings['runner.studio_root'] = studioRootVal;
      settings['runner.harness_url'] = wrap.querySelector('#r-harness-url').value.trim();
      const hToken = wrap.querySelector('#r-harness-token').value.trim();
      if (hToken) settings['runner.harness_token'] = hToken;
      await api.post('/settings', settings);
      window.dispatchEvent(new CustomEvent('cs:settings-saved')); // 赛道词表可能变了：「今天写什么」的缓存作废
      toast('设置已保存');
      if (afterSave) afterSave();
    }
  });

  const cliSel=modal.wrap.querySelector('#r-cli'), catalogEl=modal.wrap.querySelector('#r-catalog');
  const modelSel=modal.wrap.querySelector('#r-model'), effortSel=modal.wrap.querySelector('#r-effort');
  let profileProvider=cliSel.value;
  const vendorImport=modal.wrap.querySelector('#r-catalog-import');
  function drawSelections(p){modelSel.innerHTML=modelOptions(p);effortSel.innerHTML=effortOptions(p);}
  function loadProfile(){
    const p=profiles[profileProvider] ||= {model:'',effort:'',catalog:[]};
    catalogEl.value=p.catalog.map(m=>m.id+(m.efforts.length?' | '+m.efforts.join(','):'')).join('\n');
    modal.wrap.querySelector('#r-effort-hint').textContent='CLI 支持的参数范围：'+(runner.cli_efforts?.[profileProvider]||[]).join(', ')+'（具体模型以官方列表为准）';
    vendorImport.hidden=!(runner.cli_declared_catalog?.[profileProvider]||[]).length;
    const commands={agy:'agy models（CLI 加载的模型目录）',codex:'Codex 原生 /model',codebuddy:'CodeBuddy 原生 /model list'};
    modal.wrap.querySelector('#r-effort-hint').textContent+='；查看型号：'+commands[profileProvider];
    drawSelections(p);
  }
  function captureProfile(){
    const p=profiles[profileProvider];
    const catalog=parseCatalog(catalogEl.value,runner.cli_efforts?.[profileProvider]||[]);
    const model=catalog.some(m=>m.id===modelSel.value)?modelSel.value:'';
    const effort=catalog.find(m=>m.id===model)?.efforts.includes(effortSel.value)?effortSel.value:'';
    profiles[profileProvider]={catalog,model,effort};return profiles[profileProvider];
  }
  loadProfile();
  cliSel.addEventListener('change',()=>{try{captureProfile();profileProvider=cliSel.value;loadProfile();}catch(err){cliSel.value=profileProvider;toast(err.message,'err');}});
  modal.wrap.querySelector('#r-catalog-apply').addEventListener('click',()=>{try{drawSelections(captureProfile());}catch(err){toast(err.message,'err');}});
  vendorImport.addEventListener('click',()=>{
    try {
      const p=captureProfile(), seen=new Set(p.catalog.map(m=>m.id));
      for(const id of runner.cli_declared_catalog?.[profileProvider]||[]) if(!seen.has(id))p.catalog.push({id,efforts:[]});
      loadProfile();toast('已导入厂商声明型号，账号权限及各模型强度仍需用户确认');
    } catch(err) {toast(err.message,'err');}
  });
  modelSel.addEventListener('change',()=>{const p=profiles[profileProvider];p.model=modelSel.value;p.effort='';effortSel.innerHTML=effortOptions(p);});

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
 * 面板按钮 = 直接给任务账派活（0.4.41 改；此前是往对话页塞一句预设话术，0.4.38 重写对话页后没人读它，
 * 模型没配时更是静默无反应）。现在不绕模型：入参校验、任务账、确认卡与对话里派活是同一套（服务端 delegateDirect）。
 * 成功后跳到对话页（任务卡在那里跟踪）；失败如实 toast，返回 false。
 */
export async function dispatchToBrain({ agent, input = {}, title = '' }) {
  try {
    const r = await api.post('/brain/delegate', {
      agent, input, title,
      conversation_id: Number(localStorage.getItem('cs.chat.conversation_id') || 0) || undefined
    });
    toast(`已派「${agent}」（任务 #${r.taskId}）${r.awaiting ? ' · 等你在对话里确认' : ''}`);
  } catch (err) { toast(err.message, 'err'); return false; }
  go('/chat');
  return true;
}
