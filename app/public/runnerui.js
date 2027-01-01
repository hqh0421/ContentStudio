/**
 * Desktop-App-Grade CLI & Execution Engine Connection Center
 * Zero-terminal UX for:
 *   - Switching Local CLI (AGY / Codex / Claude) <-> Commercial qianzhi-harness
 *   - Auto-detecting local CLIs, one-click install, browser OAuth login, live probe test
 *   - Live streaming terminal log viewer
 */
import { api } from './api.js';
import { esc } from './format.js';
import { badge, openModal, toast } from './ui.js';

export function jobStatusBadge(status) {
  if (status === 'running') return badge('执行中', 'b-primary');
  if (status === 'done') return badge('已完成', 'b-green');
  if (status === 'cancelled') return badge('已中止', 'b-neutral');
  return badge('失败', 'b-rose');
}

export async function updateRunnerPill(el) {
  if (!el) return;
  try {
    const r = await api.get('/runner/config');
    const isHarness = r.mode === 'qianzhi_harness';
    const dotCls = r.ready ? 'on' : 'warn';
    const label = isHarness
      ? (r.ready ? `Qianzhi-Harness · 就绪` : `Qianzhi-Harness · 待配 API`)
      : (r.ready ? `本机 ${r.cli_provider.toUpperCase()} · 已就绪` : `CLI ${r.cli_provider.toUpperCase()} · 未连接`);
    el.innerHTML = `<i class="r-dot ${dotCls}"></i><span>${esc(label)}</span>`;
    el.classList.toggle('is-ready', Boolean(r.ready));
    el.title = '点击打开「执行引擎与 CLI 连接中心」';
  } catch {
    el.innerHTML = `<i class="r-dot warn"></i><span>连接 CLI</span>`;
  }
}

export function openRunnerLogModal(jobId, { title, sub, onDone } = {}) {
  const modal = openModal({
    title: title || `执行日志 · ${jobId}`,
    sub: sub || '实时流式读取本机 CLI / qianzhi-harness 输出',
    okText: '关闭',
    cancelText: '后台运行',
    width: 760,
    body: `<div id="rj-meta" style="margin-bottom:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap"></div>
      <pre id="rj-log" class="runner-terminal">读取中…</pre>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px">
        <span class="muted" style="font-size:11px">任务产出与日志自动留痕在本地工作台</span>
        <button class="btn btn-sm" id="rj-cancel" style="display:none">中止任务</button>
      </div>`,
    onOk: () => true
  });
  const metaEl = modal.wrap.querySelector('#rj-meta');
  const logEl = modal.wrap.querySelector('#rj-log');
  const cancelBtn = modal.wrap.querySelector('#rj-cancel');
  let timer = null;

  cancelBtn.addEventListener('click', async () => {
    try { await api.post(`/runner/jobs/${jobId}/cancel`, {}); toast('已发送中止指令'); }
    catch (err) { toast(err.message, 'err'); }
  });

  const tick = async () => {
    if (!logEl.isConnected) { clearInterval(timer); return; }
    try {
      const j = await api.get(`/runner/jobs/${jobId}`);
      metaEl.innerHTML = `${jobStatusBadge(j.status)} <span class="muted">${esc(j.mode)} · <b>${esc(j.provider)}</b> · ${esc(j.skill || '自由指令')} · ${esc(j.created_at)}</span>`;
      logEl.textContent = j.log_text || '(等待输出…)';
      logEl.scrollTop = logEl.scrollHeight;
      cancelBtn.style.display = j.status === 'running' ? '' : 'none';
      if (j.status !== 'running') {
        clearInterval(timer);
        const pill = document.getElementById('runner-pill');
        if (pill) updateRunnerPill(pill);
        if (onDone) onDone(j);
      }
    } catch (err) {
      clearInterval(timer);
      logEl.textContent = '读取日志失败：' + err.message;
    }
  };
  timer = setInterval(tick, 1200);
  tick();
  return modal;
}

export async function openRunnerCenter(afterChange) {
  const modal = openModal({
    title: '执行引擎与 CLI 连接中心',
    sub: '所有 CLI 检测、安装、授权登录、连通测试都在这里点选完成（无需手动开命令行，后续封装桌面 .exe 直接沿用此界面）。',
    okText: '完成',
    cancelText: '关闭',
    width: 760,
    body: '<div id="rc-root" class="app-loading">正在扫描本机 CLI 状态…</div>',
    onOk: () => true
  });
  modal.wrap.querySelector('[data-close]')?.style.setProperty('display', 'none');
  const container = modal.wrap.querySelector('#rc-root');
  let cfg;
  try { cfg = await api.get('/runner/config?refresh=1'); }
  catch (err) { container.innerHTML = `<div class="notice">${esc(err.message)}</div>`; return; }

  async function paint(fresh = false) {
    if (fresh) cfg = await api.get('/runner/config?refresh=1');
    const isLocal = cfg.mode !== 'qianzhi_harness';
    const cliList = Object.values(cfg.clis || {});

    const cliCards = cliList.map(c => {
      const isActive = isLocal && cfg.cli_provider === c.id;
      return `
      <div class="cli-card ${isActive ? 'is-active' : ''} ${c.available ? 'is-ready' : ''}">
        <div class="cli-card-top">
          <div class="cli-name"><i class="r-dot ${c.available ? 'on' : 'off'}"></i><b>${esc(c.label)}</b></div>
          ${isActive ? badge('当前默认', 'b-primary') : (c.available ? badge('已安装', 'b-green') : badge('未安装', 'b-neutral'))}
        </div>
        <div class="cli-sub">${esc(c.sub || '')}</div>
        <div class="cli-meta" title="${esc(c.path || '')}">${c.available ? esc(c.version || c.path) : (c.installPkg ? `包名：${esc(c.installPkg)}` : '需安装官方桌面/CLI 客户端')}</div>
        <div class="cli-actions">
          ${c.available ? `
            ${isActive ? '' : `<button class="btn btn-primary btn-sm" data-set-cli="${esc(c.id)}">设为默认</button>`}
            <button class="btn btn-sm" data-test-cli="${esc(c.id)}">测连通</button>
            <button class="btn btn-sm" data-login-cli="${esc(c.id)}">唤起登录</button>
          ` : (c.installPkg
            ? `<button class="btn btn-primary btn-sm" data-install-cli="${esc(c.id)}">一键安装</button>`
            : `<span class="muted" style="font-size:11px">请先安装客户端后点刷新</span>`
          )}
        </div>
        <div class="cli-probe" id="probe-${esc(c.id)}"></div>
      </div>`;
    }).join('');

    const hInfo = cfg.harness || {};
    container.innerHTML = `
      <div class="mode-grid">
        <div class="mode-card ${isLocal ? 'active' : ''}" data-pick-mode="local_cli">
          <div class="mode-title"><span>⚡ 本机强脑 CLI</span>${isLocal ? badge('使用中', 'b-primary') : ''}</div>
          <div class="mode-desc">直接调用本机已装的 AGY / GPT Codex / WorkBuddy CLI 与全套本地 Skills，自用算力天花板。</div>
        </div>
        <div class="mode-card ${!isLocal ? 'active' : ''}" data-pick-mode="qianzhi_harness">
          <div class="mode-title"><span>🧠 内嵌 Qianzhi-Harness SDK</span>${!isLocal ? badge('使用中', 'b-primary') : ''}</div>
          <div class="mode-desc">无需装 AGY/Codex CLI，直接进程内跑自家 Qianzhi-Harness SDK + 用户自带大模型 API（支持 5 层护栏与 SQLite 断点）。</div>
        </div>
      </div>

      <div class="rc-box" style="margin-bottom:14px;${!isLocal ? 'border-color:var(--primary);background:#FFFBF7' : ''}">
        <div class="rc-sec-head" style="margin-bottom:8px">
          <b>内嵌 Qianzhi-Harness SDK（零 CLI · 自带大模型 API）</b>
          <div style="display:flex;gap:6px;align-items:center">
            ${hInfo.available ? badge(`SDK v${hInfo.version || '0.4'}`, 'b-green') : badge('SDK 未安装', 'b-rose')}
            ${hInfo.llmReady ? badge(`${hInfo.llmModel || '模型就绪'}`, 'b-sky') : badge('待配模型 API Key', 'b-amber')}
          </div>
        </div>
        <div class="muted" style="font-size:11.5px;margin-bottom:10px;line-height:1.6">
          模型凭据直接复用右上角 <b>「设置 → ① 写作模型」</b> 里填写的 Base URL / Model / API Key（支持 DeepSeek / 智谱 / OpenAI / Ollama 本地模型）。
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <label style="font-size:11.5px;color:var(--text-2)">模型约束档位</label>
          <select id="rc-h-profile" style="width:auto">
            <option value="balanced" ${(cfg.harness_profile || 'balanced') === 'balanced' ? 'selected' : ''}>balanced（推荐·通用强模型）</option>
            <option value="guarded" ${cfg.harness_profile === 'guarded' ? 'selected' : ''}>guarded（小模型/严格护栏）</option>
            <option value="autonomous" ${cfg.harness_profile === 'autonomous' ? 'selected' : ''}>autonomous（旗舰推理模型）</option>
          </select>
          <button class="btn btn-primary btn-sm" id="rc-h-test">测内嵌 SDK 连通</button>
          <button class="btn btn-sm" id="rc-open-llm">去配大模型 API Key →</button>
        </div>
        <details style="margin-top:10px">
          <summary style="font-size:11px;color:var(--text-3);cursor:pointer">高级：可选切换至企业远端 qianzhi-harness 地址（留空即走本地内嵌 SDK）</summary>
          <div style="display:grid;grid-template-columns:1.5fr 1fr auto;gap:8px;align-items:center;margin-top:8px">
            <input type="text" id="rc-h-url" value="${esc(cfg.harness_url || '')}" placeholder="留空=内嵌 SDK；填地址=远端 http://.../api/runs">
            <input type="password" id="rc-h-tok" autocomplete="off" placeholder="${cfg.harness_has_token ? '已存 Token，留空不改' : 'Bearer Token（可选）'}">
            <button class="btn btn-sm" id="rc-h-save">保存</button>
          </div>
        </details>
        <div class="cli-probe" id="probe-harness" style="margin-top:6px"></div>
      </div>

      <div class="rc-sec-head">
        <b>本机 CLI 连接状态（可选强脑）</b>
        <button class="btn btn-sm" id="rc-rescan">重新扫描本机 CLI</button>
      </div>
      <div class="cli-grid">${cliCards}</div>
      ${cfg.enrollmentPreview ? '<div class="rc-box" style="margin-top:12px" id="rc-enrollment"><b>本地 CLI 文件身份登记</b><p class="muted">仅登记文件身份，未授权登录、模型、安装或执行。确认后需在 Windows 原生窗口亲自选择。</p><div id="rc-enrollment-list"></div></div>' : ''}

      <div class="rc-box" style="margin-top:14px">
        <div class="rc-sec-head" style="margin-bottom:8px">
          <b>本地视频与 AI 资产工坊目录</b>
          ${cfg.studio_exists ? badge('目录就绪', 'b-green') : badge('目录未找到', 'b-rose')}
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input type="text" id="rc-root-input" value="${esc(cfg.studio_root || '')}" style="flex:1">
          <button class="btn btn-sm" id="rc-save-root">保存路径</button>
        </div>
      </div>
    `;

    if(cfg.enrollmentPreview){
      // Disable legacy native action controls in explicit preview, in addition to the server gate.
      container.querySelectorAll('[data-test-cli],[data-login-cli],[data-install-cli],#rc-h-test').forEach(el=>{el.disabled=true;el.title='身份登记预览，不允许执行';});
      const box=container.querySelector('#rc-enrollment-list');
      try {
        const state=await api.get('/runner/enrollment');
        if(!state.enabled){box.textContent='原生确认服务不可用，请使用独立桌面预览入口。';}
        else if(!state.candidates.length){box.textContent='未发现可登记的原生可执行文件。npm 安装、客户端内部组件暂不支持此流程。';}
        else for(const candidate of state.candidates){
          const row=document.createElement('div');row.style.marginTop='8px';
          const detail=document.createElement('p');detail.textContent=`${candidate.provider} · ${candidate.file}`;detail.style.overflowWrap='anywhere';row.append(detail);
          const button=document.createElement('button');button.className='btn btn-sm';
          const confirmed=state.confirmed?.[candidate.provider]?.path===candidate.file;
          button.textContent=confirmed?'撤销身份登记':'登记此文件';row.append(button);
          const status=document.createElement('div');status.className='muted';status.setAttribute('role','status');row.append(status);box.append(row);
          button.addEventListener('click',async()=>{
            button.disabled=true;
            try {
              if(confirmed){await api.post('/runner/enrollment/revoke',{provider:candidate.provider});status.textContent='已撤销';await paint(true);return;}
              const preview=await api.post('/runner/enrollment/preview',{provider:candidate.provider,file:candidate.file});
              status.textContent='等待 Windows 原生确认（默认拒绝）…';
              const reply=await api.post('/runner/enrollment/confirm',{challenge:preview.challenge});
              status.textContent=reply.accepted?'身份已登记，未授予执行权限。':'未登记：已拒绝、过期或文件变化。';
              if(reply.accepted)await paint(true);
            }catch{status.textContent='登记失败，未授予任何权限。';}finally{button.disabled=false;}
          });
        }
      }catch{box.textContent='无法读取原生身份登记状态。';}
    }
    const syncTop = () => {
      const pill = document.getElementById('runner-pill');
      if (pill) updateRunnerPill(pill);
      window.dispatchEvent(new CustomEvent('cs:runner-changed'));
      if (afterChange) afterChange();
    };

    container.querySelectorAll('[data-pick-mode]').forEach(el => el.addEventListener('click', async () => {
      const nextMode = el.dataset.pickMode;
      if (nextMode === cfg.mode) return;
      await api.post('/settings', { 'runner.mode': nextMode });
      toast(nextMode === 'qianzhi_harness' ? '已切换至商业托管模式 (qianzhi-harness)' : '已切换至本机强脑模式 (Local CLI)');
      await paint(true);
      syncTop();
    }));

    container.querySelector('#rc-rescan')?.addEventListener('click', async () => {
      toast('正在重新扫描本机 CLI…');
      await paint(true);
      syncTop();
    });

    container.querySelectorAll('[data-set-cli]').forEach(el => el.addEventListener('click', async () => {
      const id = el.dataset.setCli;
      await api.post('/settings', { 'runner.mode': 'local_cli', 'runner.cli_provider': id });
      toast(`已设为默认执行器：${id.toUpperCase()}`);
      await paint(true);
      syncTop();
    }));

    container.querySelectorAll('[data-test-cli]').forEach(el => el.addEventListener('click', async () => {
      const id = el.dataset.testCli;
      const outEl = container.querySelector(`#probe-${id}`);
      el.disabled = true; el.textContent = '探测中…';
      if (outEl) outEl.innerHTML = '<span class="muted">正在发送极简只读探针（最多 35s）…</span>';
      try {
        const r = await api.post('/runner/test', { mode: 'local_cli', provider: id });
        if (r.ok) {
          if (outEl) outEl.innerHTML = `<span style="color:#2E9E6B">✅ 连通成功 · ${(r.ms / 1000).toFixed(1)}s · 回复：${esc(r.reply)}</span>`;
          toast(`${id.toUpperCase()} 连通成功`);
        } else {
          if (outEl) outEl.innerHTML = `<span style="color:#D2453C">❌ ${esc(r.error || '探测失败')}</span>`;
        }
      } catch (err) {
        if (outEl) outEl.innerHTML = `<span style="color:#D2453C">❌ ${esc(err.message)}</span>`;
      } finally {
        el.disabled = false; el.textContent = '测连通';
      }
    }));

    container.querySelectorAll('[data-install-cli]').forEach(el => el.addEventListener('click', async () => {
      const id = el.dataset.installCli;
      try {
        const job = await api.post('/runner/install', { provider: id });
        toast(`开始安装 ${id}…`);
        openRunnerLogModal(job.id, {
          title: `一键安装 ${id.toUpperCase()} CLI`,
          sub: '安装完成后自动刷新连接状态',
          onDone: async (doneJob) => {
            if (doneJob.status === 'done') toast(`${id.toUpperCase()} 安装成功！`);
            await paint(true);
            syncTop();
          }
        });
      } catch (err) { toast(err.message, 'err'); }
    }));

    container.querySelectorAll('[data-login-cli]').forEach(el => el.addEventListener('click', async () => {
      const id = el.dataset.loginCli;
      try {
        const job = await api.post('/runner/login', { provider: id });
        openRunnerLogModal(job.id, {
          title: `登录授权 · ${id.toUpperCase()} CLI`,
          sub: id==='codebuddy'?'请在弹出的官方终端选择登录站点并完成认证；终端已打开不代表登录成功，回来后点测连通。':'请在弹出的浏览器窗口完成授权（若未自动弹窗可点击下方日志中的链接）',
          onDone: async () => { await paint(true); syncTop(); }
        });
      } catch (err) { toast(err.message, 'err'); }
    }));

    container.querySelector('#rc-save-root')?.addEventListener('click', async () => {
      const v = container.querySelector('#rc-root-input').value.trim();
      if (!v) return;
      await api.post('/settings', { 'runner.studio_root': v });
      toast('视频资产工坊目录已保存');
      await paint(true);
      syncTop();
    });

    container.querySelector('#rc-h-profile')?.addEventListener('change', async (e) => {
      await api.post('/settings', { 'runner.harness_profile': e.target.value });
      toast(`已切换内嵌 Harness 档位：${e.target.value}`);
    });

    container.querySelector('#rc-open-llm')?.addEventListener('click', () => {
      modal.close();
      document.getElementById('settings')?.click();
    });

    const runHarnessProbe = async () => {
      const outEl = container.querySelector('#probe-harness');
      if (outEl) outEl.innerHTML = '<span class="muted">正在通过内嵌 Qianzhi-Harness SDK 实测你的大模型 API…</span>';
      try {
        const r = await api.post('/runner/test', { mode: 'qianzhi_harness' });
        if (outEl) {
          outEl.innerHTML = r.ok
            ? `<span style="color:#2E9E6B">✅ 已连通 (${r.ms}ms · ${esc(r.reply)})</span>`
            : `<span style="color:#D2453C">❌ ${esc(r.error)}</span>`;
        }
        if (r.ok) toast('内嵌 Qianzhi-Harness SDK 连通成功');
      } catch (err) {
        if (outEl) outEl.innerHTML = `<span style="color:#D2453C">❌ ${esc(err.message)}</span>`;
      }
    };

    container.querySelector('#rc-h-test')?.addEventListener('click', runHarnessProbe);

    container.querySelector('#rc-h-save')?.addEventListener('click', async () => {
      const url = container.querySelector('#rc-h-url').value.trim();
      const tok = container.querySelector('#rc-h-tok').value.trim();
      const patch = { 'runner.harness_url': url };
      if (tok) patch['runner.harness_token'] = tok;
      await api.post('/settings', patch);
      toast(url ? '已保存远端 Harness 地址' : '已切回本地内嵌 Qianzhi-Harness SDK');
      await paint(true);
      syncTop();
    });
  }

  await paint(false);
}
