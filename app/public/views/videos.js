import { api } from '../api.js';
import { esc } from '../format.js';
import { card, badge, empty, openModal, toast } from '../ui.js';
import { openSettings } from '../agentui.js';
import { openRunnerCenter, openRunnerLogModal, jobStatusBadge } from '../runnerui.js';

const state = { tab: 'projects' };
let jobPollTimer = null;

function stopJobPoll() {
  if (jobPollTimer) { clearTimeout(jobPollTimer); jobPollTimer = null; }
}

function fmtMB(bytes) {
  if (!bytes) return '—';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function gateBadge(status) {
  if (status === 'PASS') return badge('闸门 PASS', 'b-green');
  if (status === 'PASS_WITH_WARN') return badge('通过(有提示)', 'b-amber');
  if (status === 'FAIL') return badge('闸门 FAIL', 'b-rose');
  return badge('未过闸门', 'b-neutral');
}

function jobBadge(status) {
  if (status === 'running') return badge('执行中', 'b-primary');
  if (status === 'done') return badge('已完成', 'b-green');
  if (status === 'cancelled') return badge('已中止', 'b-neutral');
  return badge('失败', 'b-rose');
}

function openVideoPlayer(title, url16, url9) {
  const has16 = Boolean(url16);
  const has9 = Boolean(url9);
  const firstUrl = url16 || url9;
  const body = `
    <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center">
      ${has16 ? `<button class="btn btn-sm btn-primary" id="vp-16">16:9 横屏 (B站/YouTube)</button>` : ''}
      ${has9 ? `<button class="btn btn-sm ${has16 ? '' : 'btn-primary'}" id="vp-9">9:16 竖屏 (抖音/视频号)</button>` : ''}
      <a class="btn btn-sm" id="vp-dl" href="${esc(firstUrl)}" download style="margin-left:auto">下载当前视频</a>
    </div>
    <div style="background:#0b0f1a;border-radius:10px;overflow:hidden;display:flex;justify-content:center;align-items:center;min-height:360px">
      <video id="vp-el" src="${esc(firstUrl)}" controls autoplay style="max-width:100%;max-height:62vh;outline:none"></video>
    </div>`;
  const modal = openModal({ title, sub: '本地资产直连播放（支持拖动进度条）', body, okText: '关闭', cancelText: '关闭', width: 820 });
  modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
  const vEl = modal.wrap.querySelector('#vp-el');
  const dlEl = modal.wrap.querySelector('#vp-dl');
  const b16 = modal.wrap.querySelector('#vp-16');
  const b9 = modal.wrap.querySelector('#vp-9');
  b16?.addEventListener('click', () => {
    vEl.src = url16; dlEl.href = url16;
    b16.classList.add('btn-primary'); b9?.classList.remove('btn-primary');
  });
  b9?.addEventListener('click', () => {
    vEl.src = url9; dlEl.href = url9;
    b9.classList.add('btn-primary'); b16?.classList.remove('btn-primary');
  });
}

async function openProjectDetail(slug, refresh) {
  const d = await api.get(`/video-assets/project/${encodeURIComponent(slug)}`);
  const findings = (d.gateReport?.findings || []).map(f =>
    `<div style="font-size:12px;margin:4px 0">${badge(f.level, f.level === 'PASS' ? 'b-green' : f.level === 'WARN' ? 'b-amber' : 'b-rose')} <b>${esc(f.rule)}</b> · ${esc(f.msg)}</div>`
  ).join('');

  const body = `
    <div class="bm-meta">目录：<code>${esc(d.dir)}</code> · ${gateBadge(d.gateStatus)} ${d.hasJianying ? badge('含剪映草稿', 'b-green') : ''}</div>
    <div class="field"><label>产品承接（productHook）</label><div>${esc(d.productHook || '未填写（过闸门必填）')}</div></div>
    <div class="field"><label>口播脚本（script.md）</label>
      <textarea readonly style="width:100%;height:140px;font-size:12px">${esc(d.scriptMd || '暂无脚本')}</textarea></div>
    ${findings ? `<div class="field"><label>发布闸门明细（${esc(d.gateReport?.checkedAt || '')}）</label>
      <div style="max-height:170px;overflow:auto;border:1px solid var(--line,#e5e5e5);border-radius:8px;padding:8px">${findings}</div></div>` : ''}
    <div class="field"><label>5 平台发布包（publish-pack.md）</label>
      <textarea readonly id="vp-pack-txt" style="width:100%;height:190px;font-size:12px">${esc(d.publishPackMd || '尚未生成发布包，点击下方「重跑发布闸门」一键生成。')}</textarea></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
      ${d.video16x9Url || d.video9x16Url ? '<button class="btn btn-sm" id="pd-play">播放成片</button>' : ''}
      ${d.publishPackMd ? '<button class="btn btn-sm" id="pd-copy">复制 5 端发布包</button>' : ''}
      <button class="btn btn-sm" id="pd-gate">重跑发布闸门</button>
      <button class="btn btn-primary btn-sm" id="pd-dispatch">派给本地 CLI 加工</button>
    </div>`;

  const modal = openModal({ title: d.title, sub: `视频工程 · ${d.episodeId}`, body, okText: '关闭', cancelText: '关闭', width: 780 });
  modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
  modal.wrap.querySelector('#pd-play')?.addEventListener('click', () => openVideoPlayer(d.title, d.video16x9Url, d.video9x16Url));
  modal.wrap.querySelector('#pd-copy')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(d.publishPackMd);
    toast('已复制 5 平台发布包到剪贴板');
  });
  modal.wrap.querySelector('#pd-gate')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '闸门体检中…';
    try {
      const r = await api.post(`/video-assets/project/${encodeURIComponent(slug)}/gate`, {});
      toast(r.ok ? '闸门 PASS，5 端发布包已刷新' : '闸门未通过，请看打回项', r.ok ? 'ok' : 'err');
      modal.close(); refresh(); openProjectDetail(slug, refresh);
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '重跑发布闸门'; }
  });
  modal.wrap.querySelector('#pd-dispatch')?.addEventListener('click', () => {
    modal.close();
    openDispatchModal({
      defaultTitle: `加工视频工程 · ${d.title}`,
      defaultSkill: 'video-studio-pipeline',
      defaultPrompt: `请处理视频工程 ${d.dir}（选题：${d.title}，产品承接：${d.productHook || '待补充'}）：按流程推进脚本/录屏/混剪并输出 16:9 与 9:16 双母版及剪映草稿，最后过 video-publish-gate。`
    }, refresh);
  });
}

function openJobLogModal(jobId, refresh) {
  const modal = openModal({
    title: `执行日志 · ${jobId}`,
    sub: '实时轮询本地 CLI / qianzhi-harness 输出',
    okText: '关闭', cancelText: '后台运行', width: 760,
    body: `<div id="rj-meta" style="margin-bottom:8px"></div>
      <pre id="rj-log" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;height:380px;overflow:auto;font-size:12px;line-height:1.5;white-space:pre-wrap">读取中…</pre>
      <div style="text-align:right;margin-top:10px"><button class="btn btn-sm" id="rj-cancel" style="display:none">中止任务</button></div>`,
    onOk: () => true
  });
  const metaEl = modal.wrap.querySelector('#rj-meta');
  const logEl = modal.wrap.querySelector('#rj-log');
  const cancelBtn = modal.wrap.querySelector('#rj-cancel');
  let alive = true;
  let timer = null;

  cancelBtn.addEventListener('click', async () => {
    try { await api.post(`/runner/jobs/${jobId}/cancel`, {}); toast('已发送中止指令'); }
    catch (err) { toast(err.message, 'err'); }
  });

  const tick = async () => {
    if (!alive || !logEl.isConnected) { clearInterval(timer); return; }
    try {
      const j = await api.get(`/runner/jobs/${jobId}`);
      metaEl.innerHTML = `${jobBadge(j.status)} <span class="muted">${esc(j.mode)} · ${esc(j.provider)} · ${esc(j.skill || '自由指令')} · ${esc(j.created_at)}</span>`;
      logEl.textContent = j.log_text || '(尚无输出)';
      logEl.scrollTop = logEl.scrollHeight;
      cancelBtn.style.display = j.status === 'running' ? '' : 'none';
      if (j.status !== 'running') {
        clearInterval(timer);
        if (refresh) refresh();
      }
    } catch (err) {
      clearInterval(timer);
      logEl.textContent = '读取失败：' + err.message;
    }
  };
  timer = setInterval(tick, 1200);
  tick();
}

async function openDispatchModal(preset = {}, refresh) {
  const cfg = await api.get('/runner/config');
  const cliOpts = Object.values(cfg.clis || {}).map(c =>
    `<option value="${esc(c.id)}" ${c.id === cfg.cli_provider ? 'selected' : ''}>${esc(c.label)} ${c.available ? '✅' : '(未检测到)'}</option>`
  ).join('');

  const body = `
    <div class="view-note" style="margin-bottom:12px">
      平台只负责资产管理与派活，真正干活交给你本机最强的通用 CLI（AGY / Codex / Claude）；商业交付时在「设置」一键切到 <code>qianzhi-harness</code>。
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div class="field"><label>执行模式</label><select id="dp-mode">
        <option value="local_cli" ${cfg.mode === 'local_cli' ? 'selected' : ''}>本机 CLI 强脑模式</option>
        <option value="qianzhi_harness" ${cfg.mode === 'qianzhi_harness' ? 'selected' : ''}>商业托管 (qianzhi-harness)</option>
      </select></div>
      <div class="field"><label>本机 CLI 引擎</label><select id="dp-provider">${cliOpts}</select></div>
    </div>
    <div class="field"><label>调用技能（Skill）</label><select id="dp-skill">
      <option value="video-studio-pipeline" ${(preset.defaultSkill || 'video-studio-pipeline') === 'video-studio-pipeline' ? 'selected' : ''}>video-studio-pipeline（全链路视频闭环：选题→脚本→录屏/动效→双画幅→闸门）</option>
      <option value="agent-demo-video" ${preset.defaultSkill === 'agent-demo-video' ? 'selected' : ''}>agent-demo-video（纯实机录屏演示：网页 2x Retina / 桌面软件 → 纯正片双画幅）</option>
      <option value="video-publish-gate" ${preset.defaultSkill === 'video-publish-gate' ? 'selected' : ''}>video-publish-gate（视频发布前自动闸门 + 5 端发布包）</option>
      <option value="wx-article-pipeline" ${preset.defaultSkill === 'wx-article-pipeline' ? 'selected' : ''}>wx-article-pipeline（公众号深度长文全流程）</option>
      <option value="">不限定技能（自由指令）</option>
    </select></div>
    <div class="field"><label>任务标题</label><input type="text" id="dp-title" value="${esc(preset.defaultTitle || '')}" placeholder="如：录一期 XX 产品 30 秒实机演示"></div>
    <div class="field"><label>任务指令</label><textarea id="dp-prompt" rows="5" placeholder="描述你想让本机 AGY / GPT CLI 完成的内容，例如：访问 https://qianzhi.top 录一段 25 秒纯正片演示，横竖版都要，暖白纸面底。">${esc(preset.defaultPrompt || '')}</textarea></div>`;

  openModal({
    title: '派发任务给本地 CLI / Harness',
    sub: `工作目录：${cfg.studio_root}`,
    okText: '立即派发',
    width: 660,
    body,
    onOk: async (wrap) => {
      const prompt = wrap.querySelector('#dp-prompt').value.trim();
      if (!prompt) { toast('请填写任务指令', 'err'); return false; }
      const job = await api.post('/runner/dispatch', {
        mode: wrap.querySelector('#dp-mode').value,
        provider: wrap.querySelector('#dp-provider').value,
        skill: wrap.querySelector('#dp-skill').value,
        title: wrap.querySelector('#dp-title').value.trim(),
        prompt,
        workspace: cfg.studio_root
      });
      toast(`已派发至 ${job.provider}（${job.id}）`);
      if (refresh) refresh();
      openJobLogModal(job.id, refresh);
    }
  });
}

function openNewProjectModal(refresh) {
  const body = `
    <div class="field"><label>工程目录名（slug，英文/数字/短横线）</label><input type="text" id="np-slug" placeholder="如：ep003-bid-agent-demo"></div>
    <div class="field"><label>视频标题</label><input type="text" id="np-title" placeholder="如：30秒实机看懂标书Agent怎么拆200页招标文件"></div>
    <div class="field"><label>承接产品（productHook · 必挂可承接产品）</label><input type="text" id="np-product" placeholder="如：千智云标书 Agent 在线原型 / Watermark Studio 本地版"></div>
    <div class="field"><label>黄金 5 秒开头打断句（可选）</label><textarea id="np-hook" rows="2" placeholder="0.0s 直击痛点或反常识，严禁「大家好」"></textarea></div>`;
  openModal({
    title: '新建视频工程',
    sub: '在 CreatorVideoStudio/projects/ 下生成标准工程骨架（project.json + script.md + asset-ledger.json）',
    okText: '创建工程',
    width: 560,
    body,
    onOk: async (wrap) => {
      const slug = wrap.querySelector('#np-slug').value.trim();
      const title = wrap.querySelector('#np-title').value.trim();
      if (!slug || !title) { toast('目录名和标题都要填', 'err'); return false; }
      await api.post('/video-assets/projects', {
        slug, title,
        productHook: wrap.querySelector('#np-product').value.trim(),
        hookLine: wrap.querySelector('#np-hook').value.trim()
      });
      toast(`工程 ${slug} 已创建`);
      refresh();
    }
  });
}

export async function render(root, params, ctx) {
  stopJobPoll();
  const [data, runner, jobsRes] = await Promise.all([
    api.get('/video-assets'),
    api.get('/runner/config'),
    api.get('/runner/jobs?limit=30')
  ]);
  const jobs = jobsRes.items || [];
  const engineLabel = runner.mode === 'qianzhi_harness'
    ? 'qianzhi-harness（商业模式）'
    : `本地 CLI · ${runner.cli_provider}`;
  ctx.setContext(`${data.stats.projects} 个视频工程 · ${data.stats.videos} 支成片 · 执行器：${engineLabel}`);

  const statsHtml = `
    <div class="stat-row">
      <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">工程</span></div><div class="stat-num">${data.stats.projects}</div><div class="stat-label">视频工程</div><div class="stat-foot">${esc(data.root)}</div></div>
      <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">成片</span></div><div class="stat-num">${data.stats.videos}</div><div class="stat-label">已产出 MP4</div><div class="stat-foot">支持 16:9 / 9:16 预览</div></div>
      <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">闸门</span></div><div class="stat-num">${data.stats.gatePassed}/${data.stats.projects}</div><div class="stat-label">发布闸门通过</div><div class="stat-foot">${data.stats.jianyingDrafts} 个含剪映草稿</div></div>
      <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">大脑</span></div><div class="stat-num" style="font-size:20px;line-height:36px">${esc(runner.mode === 'qianzhi_harness' ? 'Harness' : runner.cli_provider.toUpperCase())}</div><div class="stat-label">${runner.ready ? '执行引擎就绪' : '待配置执行器'}</div><div class="stat-foot">${runner.mode === 'qianzhi_harness' ? '商业托管模式' : '本机强脑模式'}</div></div>
    </div>`;

  const actionBar = `
    <div class="toolbar" style="margin-bottom:12px">
      <div class="toolbar-left">
        <div class="tabs" style="margin:0">
          ${[['projects', `视频工程 (${data.projects.length})`], ['library', `录屏与成片库 (${data.outputs.length})`], ['jobs', `CLI 执行记录 (${jobs.length})`]].map(([k, v]) =>
            `<button class="tab ${state.tab === k ? 'active' : ''}" data-vtab="${k}">${v}</button>`).join('')}
        </div>
      </div>
      <div class="toolbar-right" style="display:flex;gap:8px">
        <button class="btn btn-sm" id="v-settings">切执行模式</button>
        <button class="btn btn-sm" id="v-new-proj">+ 新建工程</button>
        <button class="btn btn-primary btn-sm" id="v-dispatch">⚡ 派活给 ${esc(runner.mode === 'qianzhi_harness' ? 'Harness' : runner.cli_provider.toUpperCase())}</button>
      </div>
    </div>`;

  let bodyHtml = '';
  if (!data.exists) {
    bodyHtml = card('未找到视频资产工坊目录', data.root, empty('请在右上角「设置 → ⑦ 执行引擎与视频资产库」核对 CreatorVideoStudio 本地路径。'));
  } else if (state.tab === 'projects') {
    const rows = data.projects.map(p => `
      <tr>
        <td class="title-cell">
          <span><b>${esc(p.title)}</b></span>
          <div class="muted" style="font-size:11px">${esc(p.episodeId)} · 承接：${esc(p.productHook || '未填')} · ${esc(p.updatedAt)}</div>
        </td>
        <td>
          ${p.video16x9Url ? badge('16:9 2K', 'b-primary') : ''}
          ${p.video9x16Url ? badge('9:16 竖屏', 'b-sky') : ''}
          ${p.srtUrl ? badge('SRT', 'b-neutral') : ''}
          ${p.hasJianying ? badge('剪映草稿', 'b-green') : ''}
        </td>
        <td>${gateBadge(p.gateStatus)}</td>
        <td class="btn-row">
          ${p.video16x9Url || p.video9x16Url ? `<button class="btn btn-sm" data-play="${esc(p.slug)}">播放</button>` : ''}
          <button class="btn btn-sm" data-detail="${esc(p.slug)}">详情 / 发布包</button>
          <button class="btn btn-sm" data-gate="${esc(p.slug)}">过闸门</button>
        </td>
      </tr>`).join('');
    bodyHtml = card('视频工程资产台账', `扫描自 ${data.root}\\projects`, `
      <div class="scroll-x"><table class="ops-table">
        <thead><tr><th>工程与产品承接</th><th>已就绪资产</th><th>发布闸门</th><th>操作</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4">${empty('还没有视频工程，点击右上角「+ 新建工程」或「派活」开始第一期。')}</td></tr>`}</tbody>
      </table></div>`);
  } else if (state.tab === 'library') {
    const outCards = data.outputs.map(o => `
      <div class="cover-card" style="cursor:pointer" data-out-url="${esc(o.url)}" data-out-name="${esc(o.name)}" data-out-aspect="${esc(o.aspect)}">
        <div style="background:#0f172a;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden">
          <video src="${esc(o.url)}#t=0.5" muted preload="metadata" style="width:100%;height:100%;object-fit:contain"></video>
          <span style="position:absolute;top:8px;left:8px">${badge(o.aspect, o.aspect === '9:16' ? 'b-amber' : 'b-primary')}</span>
        </div>
        <div class="body"><div class="t">${esc(o.name)}</div>
        <div class="m"><span>${fmtMB(o.bytes)}</span><span>${esc(o.updatedAt)}</span></div></div>
      </div>`).join('');
    const demoRows = data.demos.map(dm => `
      <tr>
        <td><b>${esc(dm.title)}</b><div class="muted" style="font-size:11px">${esc(dm.slug)} · 主题 ${esc(dm.theme)} · ${dm.includeIntro ? '含片头' : '纯正片'}</div></td>
        <td>${dm.videos.map(v => `<button class="btn btn-sm" data-out-url="${esc(v.url)}" data-out-name="${esc(v.name)}" data-out-aspect="${esc(v.aspect)}">${esc(v.aspect)} (${fmtMB(v.bytes)})</button>`).join(' ') || '—'}</td>
        <td>${dm.sheetUrl ? `<a class="btn btn-sm" href="${esc(dm.sheetUrl)}" target="_blank">4×4 质检图</a>` : ''}
            ${dm.sharpUrl ? `<a class="btn btn-sm" href="${esc(dm.sharpUrl)}" target="_blank">1:1 清晰帧</a>` : ''}</td>
      </tr>`).join('');
    bodyHtml = card('成品视频库（output/）', `共 ${data.outputs.length} 支 · 点击直接播放`, outCards ? `<div class="cover-grid">${outCards}</div>` : empty('暂无成品 MP4'))
      + card('实机录屏底片与质检记录（demos/）', `共 ${data.demos.length} 组`, `
        <div class="scroll-x"><table class="ops-table">
          <thead><tr><th>录屏项目</th><th>生成版本</th><th>帧级质检图</th></tr></thead>
          <tbody>${demoRows || `<tr><td colspan="3">${empty('暂无录屏项目')}</td></tr>`}</tbody>
        </table></div>`);
  } else {
    const jRows = jobs.map(j => `
      <tr>
        <td class="title-cell"><b>${esc(j.title || j.id)}</b><div class="muted" style="font-size:11px">${esc(j.id)} · ${esc(j.created_at)}</div></td>
        <td>${badge(j.mode === 'qianzhi_harness' ? 'Harness' : '本地 CLI', 'b-neutral')} <b>${esc(j.provider)}</b></td>
        <td><code>${esc(j.skill || '自由指令')}</code></td>
        <td>${jobBadge(j.status)}</td>
        <td class="btn-row">
          <button class="btn btn-sm" data-jlog="${esc(j.id)}">查看日志</button>
          ${j.status === 'running' ? `<button class="btn btn-sm" data-jcancel="${esc(j.id)}">中止</button>` : ''}
        </td>
      </tr>`).join('');
    bodyHtml = card('外部执行队列（本机 CLI / qianzhi-harness）', `最近 ${jobs.length} 条记录`, `
      <div class="scroll-x"><table class="ops-table">
        <thead><tr><th>任务</th><th>执行引擎</th><th>技能</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${jRows || `<tr><td colspan="5">${empty('还没有通过中台派发过 CLI 任务，点击右上角「⚡ 派活」试一次。')}</td></tr>`}</tbody>
      </table></div>`);
  }

  root.innerHTML = `${statsHtml}${actionBar}${bodyHtml}`;
  const refresh = () => render(root, params, ctx);

  root.querySelectorAll('[data-vtab]').forEach(el => el.addEventListener('click', () => {
    state.tab = el.dataset.vtab; refresh();
  }));
  root.querySelector('#v-settings')?.addEventListener('click', () => openRunnerCenter(refresh));
  root.querySelector('#v-new-proj')?.addEventListener('click', () => openNewProjectModal(refresh));
  root.querySelector('#v-dispatch')?.addEventListener('click', () => openDispatchModal({}, refresh));

  root.querySelectorAll('[data-play]').forEach(el => el.addEventListener('click', () => {
    const p = data.projects.find(x => x.slug === el.dataset.play);
    if (p) openVideoPlayer(p.title, p.video16x9Url, p.video9x16Url);
  }));
  root.querySelectorAll('[data-detail]').forEach(el => el.addEventListener('click', () => openProjectDetail(el.dataset.detail, refresh)));
  root.querySelectorAll('[data-gate]').forEach(el => el.addEventListener('click', async () => {
    el.disabled = true; el.textContent = '体检中…';
    try {
      const r = await api.post(`/video-assets/project/${encodeURIComponent(el.dataset.gate)}/gate`, {});
      toast(r.ok ? '闸门 PASS，发布包已更新' : '闸门 FAIL，点详情查看打回项', r.ok ? 'ok' : 'err');
      refresh();
    } catch (err) { toast(err.message, 'err'); el.disabled = false; el.textContent = '过闸门'; }
  }));

  root.querySelectorAll('[data-out-url]').forEach(el => el.addEventListener('click', () => {
    const is9 = el.dataset.outAspect === '9:16';
    openVideoPlayer(el.dataset.outName, is9 ? '' : el.dataset.outUrl, is9 ? el.dataset.outUrl : '');
  }));
  root.querySelectorAll('[data-jlog]').forEach(el => el.addEventListener('click', () => openRunnerLogModal(el.dataset.jlog, { onDone: refresh })));
  root.querySelectorAll('[data-jcancel]').forEach(el => el.addEventListener('click', async () => {
    await api.post(`/runner/jobs/${el.dataset.jcancel}/cancel`, {});
    toast('已中止'); refresh();
  }));

  if (state.tab === 'jobs' && jobs.some(j => j.status === 'running')) {
    jobPollTimer = setTimeout(refresh, 2500);
  }
}
