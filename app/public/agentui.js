import { api } from './api.js';
import { esc } from './format.js';
import { openModal, toast } from './ui.js';

/** 模型配置弹层。未配置时由调用方拉起，也可从顶栏「设置」进入。 */
export async function openSettings(afterSave) {
  let cfg;
  try {
    cfg = (await api.get('/agent/config')).config;
  } catch (err) {
    toast(err.message, 'err');
    return;
  }

  const opts = cfg.providers
    .map(p => `<option value="${esc(p.id)}" ${p.id === cfg.provider ? 'selected' : ''}>${esc(p.label)}</option>`)
    .join('');
  const preset = cfg.providers.find(p => p.id === cfg.provider) || {};

  const keyHint = cfg.keySource
    ? `当前已设置（${cfg.keySource === 'env' ? '环境变量' : '设置面板'}，尾号 ${esc(cfg.keyTail)}）。留空则沿用。`
    : '未设置。密钥只存在本机数据库，不会回显。';

  openModal({
    title: '模型设置',
    sub: '走 OpenAI 兼容的 /chat/completions 接口；换一家只改这三项。',
    okText: '保存',
    width: 560,
    body: `
      <div class="field"><label>服务商</label><select id="a-provider">${opts}</select></div>
      <div class="field"><label>Base URL</label><input type="text" id="a-base" value="${esc(cfg.baseUrl || preset.base_url || '')}" placeholder="https://api.deepseek.com/v1"></div>
      <div class="field"><label>模型名</label><input type="text" id="a-model" value="${esc(cfg.model || preset.model || '')}" placeholder="deepseek-chat"></div>
      <div class="field"><label>API Key</label><input type="password" id="a-key" autocomplete="off" placeholder="留空不修改">
        <div class="hr-text" style="margin-top:6px">${keyHint}</div></div>`,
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
      toast('已保存');
      if (afterSave) afterSave();
    }
  });

  const sel = document.querySelector('#a-provider');
  if (sel) {
    sel.addEventListener('change', () => {
      const p = cfg.providers.find(x => x.id === sel.value);
      if (!p) return;
      document.querySelector('#a-base').value = p.base_url || '';
      document.querySelector('#a-model').value = p.model || '';
    });
  }
}

function renderSteps(run) {
  const rows = (run.steps || []).map(s => {
    if (s.type === 'say') {
      return `<div class="run-say">${esc(s.text)}</div>`;
    }
    const tone = s.status === 'error' ? 'err' : s.status === 'running' ? 'run' : 'ok';
    const label = { list_recent_articles: '读历史文章', get_performance_summary: '算账号表现', list_topics: '查选题库', search_hot_topics: '抓热搜', save_topic: '写选题卡', save_draft: '存草稿' }[s.name] || s.name;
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

/**
 * 发起一次 skill 任务，弹层里实时显示步骤。
 * 未配置模型时引导到设置，不空跑。
 */
export async function runTask({ skill, task, onDone }) {
  let cfg;
  try {
    cfg = (await api.get('/agent/config')).config;
  } catch (err) {
    toast(err.message, 'err');
    return;
  }
  if (!cfg.ready) {
    toast('先配好模型再跑', 'err');
    openSettings();
    return;
  }

  let started;
  try {
    started = await api.post('/agent/run', { skill, task });
  } catch (err) {
    toast(err.message, 'err');
    return;
  }

  const modal = openModal({
    title: '正在跑',
    sub: `${esc(cfg.model)} · 任务 ${esc(started.id)}`,
    okText: '关闭',
    cancelText: '后台运行',
    width: 640,
    body: `<div id="run-steps" class="run-steps"><div class="run-pending">已提交，等待第一步…</div></div>`,
    onOk: () => true
  });

  const box = modal.wrap.querySelector('#run-steps');
  let timer = null;
  let alive = true;

  const poll = async () => {
    if (!alive) return;
    try {
      const run = await api.get(`/agent/runs/${started.id}`);
      if (!box.isConnected) { alive = false; clearInterval(timer); return; }
      box.innerHTML = renderSteps(run);
      box.scrollTop = box.scrollHeight;
      if (run.status !== 'running') {
        clearInterval(timer);
        const h3 = modal.wrap.querySelector('h3');
        const cancelBtn = modal.wrap.querySelector('[data-close]');
        if (run.status === 'done') {
          if (h3) h3.textContent = '已完成';
          if (cancelBtn) cancelBtn.style.display = 'none';
          const n = run.result?.artifacts?.length || 0;
          toast(n ? `完成，产出 ${n} 项` : '完成');
          if (onDone) onDone(run);
        } else {
          if (h3) h3.textContent = '执行失败';
          if (cancelBtn) cancelBtn.style.display = 'none';
          toast(run.error || '任务失败', 'err');
        }
      }
    } catch (err) {
      clearInterval(timer);
      if (box.isConnected) box.innerHTML = `<div class="run-fail">读取进度失败：${esc(err.message)}</div>`;
    }
  };

  timer = setInterval(poll, 1500);
  poll();
}
