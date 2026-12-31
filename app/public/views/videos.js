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

const PLAT_NAMES = {
  douyin: ['抖音', '播'], wechat_channels: ['视频号', '播'], xiaohongshu: ['小红书', '观'],
  bilibili: ['B站', '播'], youtube: ['YouTube', '播'], x: ['X', '曝光']
};

function renderLivePills(livePlatforms = []) {
  if (!livePlatforms.length) return '';
  return `<div class="vh-live-row">${livePlatforms.map(p => {
    const [nm, unit] = PLAT_NAMES[p.platform] || [p.platform, '播'];
    const label = `${nm} ${p.views}${unit}`;
    return p.url
      ? `<a class="vh-plat-pill" href="${esc(p.url)}" target="_blank" rel="noopener" title="打开 ${esc(nm)} 原帖 ↗">${esc(label)}</a>`
      : `<span class="vh-plat-pill">${esc(label)}</span>`;
  }).join('')}</div>`;
}

async function openProjectDetail(slug, refresh) {
  const d = await api.get(`/video-assets/project/${encodeURIComponent(slug)}`);
  const findings = (d.gateReport?.findings || []).map(f =>
    `<div style="font-size:12px;margin:4px 0">${badge(f.level, f.level === 'PASS' ? 'b-green' : f.level === 'WARN' ? 'b-amber' : 'b-rose')} <b>${esc(f.rule)}</b> · ${esc(f.msg)}</div>`
  ).join('');
  const covers = [
    ['16:9 横封面 (B站/YouTube)', d.cover16x9Url],
    ['4:3 横封面 (抖音)', d.cover4x3Url],
    ['3:4 竖封面 (视频号/小红书)', d.cover3x4Url]
  ].filter(([, u]) => Boolean(u));

  const body = `
    <div class="bm-meta">
      目录：<code>${esc(d.dir)}</code> · ${d.status === 'published' ? badge('已全网发布', 'b-green') : badge('制作中', 'b-amber')}
      ${gateBadge(d.gateStatus)} ${d.hasJianying ? badge('含剪映草稿', 'b-green') : ''}
      ${d.publishedAt ? `· 发布日 ${esc(d.publishedAt)}` : ''}
      ${d.voiceRef ? `· 声纹 <code>${esc(d.voiceRef)}</code>` : ''}
    </div>
    ${d.livePlatforms?.length ? `<div class="field"><label>全网分发实况（关联运营中台 SQLite 实时数据 · 合计 ${d.totalLiveViews} 触达 / ${d.totalLiveInteractions} 互动）</label>${renderLivePills(d.livePlatforms)}</div>` : ''}
    ${covers.length ? `<div class="field"><label>三规格配套封面（${covers.length} 张）</label><div class="vh-cover-strip">${covers.map(([lab, u]) => `<a class="vh-cover-box" href="${esc(u)}" target="_blank"><img src="${esc(u)}" alt="${esc(lab)}"><span>${esc(lab)}</span></a>`).join('')}</div></div>` : ''}
    <div class="field"><label>产品承接（productHook）</label><div>${esc(d.productHook || '未填写（过闸门必填）')}</div></div>
    <div class="field"><label>口播脚本（script.md）</label>
      <textarea readonly style="width:100%;height:140px;font-size:12px">${esc(d.scriptMd || '暂无脚本')}</textarea></div>
    ${findings ? `<div class="field"><label>发布闸门明细（${esc(d.gateReport?.checkedAt || '')}）</label>
      <div style="max-height:170px;overflow:auto;border:1px solid var(--line,#e5e5e5);border-radius:8px;padding:8px">${findings}</div></div>` : ''}
    <div class="field"><label>5 平台发布包（publish-pack.md）</label>
      <textarea readonly id="vp-pack-txt" style="width:100%;height:190px;font-size:12px">${esc(d.publishPackMd || '尚未生成发布包，点击下方「重跑发布闸门」一键生成。')}</textarea></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
      ${d.video16x9Url || d.video9x16Url ? '<button class="btn btn-sm" id="pd-play">播放成片</button>' : ''}
      ${d.srtUrl ? `<a class="btn btn-sm" href="${esc(d.srtUrl)}" download>下载 SRT</a>` : ''}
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
        <option value="qianzhi_harness" ${cfg.mode === 'qianzhi_harness' ? 'selected' : ''}>内嵌 Qianzhi-Harness SDK（自带大模型 API · 零 CLI）</option>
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

function openWorkspaceModal(data, refresh) {
  const cur = data.root || data.suggestedRoot || '';
  const body = `
    <div class="view-note" style="margin-bottom:12px">
      像 Obsidian / 剪映一样，指定一个你本机的专用文件夹作为<b>唯一资产仓库</b>。大视频、声纹、人像底片都留在你硬盘里，ContentStudio 自动建好标准目录结构并把元数据持久化到 SQLite。
    </div>
    <div class="field">
      <label>专属资产文件夹路径（不存在会自动创建）</label>
      <div style="display:flex;gap:8px">
        <input type="text" id="ws-dir" value="${esc(cur)}" placeholder="如：D:\\ContentStudioVault" style="flex:1">
        <button class="btn btn-sm" id="ws-browse" type="button">📁 浏览文件夹</button>
      </div>
      <span class="hint">自动初始化：<code>projects/</code>（工程）· <code>vault/voices/</code>（声纹）· <code>vault/avatars/</code>（形象）· <code>vault/library/</code>（Demo/动效/音效）</span>
    </div>`;
  const modal = openModal({
    title: data.initialized ? '切换或新建资产工作区' : '第 1 步：指定你的专属视频资产文件夹',
    sub: '新用户首次使用只需点一次，所有声纹、人像、工程和素材都会按标准目录自动归位',
    okText: '一键初始化并绑定',
    width: 600,
    body,
    onOk: async (wrap) => {
      const dir = wrap.querySelector('#ws-dir').value.trim();
      if (!dir) { toast('请先选择或填写文件夹路径', 'err'); return false; }
      const r = await api.post('/video-assets/workspace/init', { dir });
      toast(`工作区已就绪：${r.root}`);
      refresh();
    }
  });
  modal.wrap.querySelector('#ws-browse')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '等待选择…';
    try {
      const r = await api.post('/video-assets/workspace/browse', { initialDir: modal.wrap.querySelector('#ws-dir').value.trim() });
      if (!r.supported) toast(r.reason || '请手动输入路径', 'err');
      else if (!r.cancelled && r.path) modal.wrap.querySelector('#ws-dir').value = r.path;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '📁 浏览文件夹'; }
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
  const voices = data.voices || [];
  const avatars = data.avatars || [];
  const lib = data.media || { demos: [], motion: [], sfx: [] };
  const defVoice = voices.find(v => v.is_default) || voices[0];
  ctx.setContext(`${data.stats.projects} 个工程（已发 ${data.stats.publishedProjects || 0}）· ${voices.length} 声纹 · ${avatars.length} 形象 · ${engineLabel}`);

  const statsHtml = `
    <div class="stat-row">
      <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">工程</span></div><div class="stat-num">${data.stats.projects}</div><div class="stat-label">视频工程</div><div class="stat-foot">已全网发布 ${data.stats.publishedProjects || 0} 期 · 含三规格封面</div></div>
      <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">声纹</span></div><div class="stat-num">${voices.length}</div><div class="stat-label">创始人声纹库</div><div class="stat-foot">默认：${esc(defVoice ? defVoice.name.slice(0, 14) : '未配置')}</div></div>
      <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">形象</span></div><div class="stat-num">${avatars.length}</div><div class="stat-label">形象与人像底片</div><div class="stat-foot">锁死本人脸 · 封面/数字人共用</div></div>
      <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">资产</span></div><div class="stat-num">${data.stats.mediaCount || 0}</div><div class="stat-label">Demo / 动效 / 音效</div><div class="stat-foot">已入 SQLite · ${esc(data.root)}</div></div>
    </div>`;

  const actionBar = `
    <div class="toolbar" style="margin-bottom:12px">
      <div class="toolbar-left">
        <div class="tabs" style="margin:0">
          ${[
            ['projects', `视频工程 (${data.projects.length})`],
            ['voices', `声纹与口播 (${voices.length})`],
            ['avatars', `形象与封面 (${avatars.length})`],
            ['library', `资产库 (${(data.stats.mediaCount || 0) + data.outputs.length})`],
            ['jobs', `CLI 执行 (${jobs.length})`]
          ].map(([k, v]) =>
            `<button class="tab ${state.tab === k ? 'active' : ''}" data-vtab="${k}">${v}</button>`).join('')}
        </div>
      </div>
      <div class="toolbar-right" style="display:flex;gap:8px">
        <button class="btn btn-sm" id="v-workspace" title="查看、切换或初始化本地资产工作区文件夹">📁 工作区</button>
        <button class="btn btn-sm" id="v-sync" title="重新扫描本地 studio 目录并同步进 SQLite">同步资产</button>
        <button class="btn btn-sm" id="v-new-proj">+ 新建工程</button>
        <button class="btn btn-primary btn-sm" id="v-dispatch">⚡ 派活给 ${esc(runner.mode === 'qianzhi_harness' ? 'Harness' : runner.cli_provider.toUpperCase())}</button>
      </div>
    </div>`;

  let bodyHtml = '';
  if (!data.exists || !data.initialized) {
    const defDir = data.root || data.suggestedRoot || 'C:\\ContentStudioVault';
    bodyHtml = card('欢迎使用视频与数字资产工坊 · 先指定一个专属文件夹', '像剪映 / Obsidian 一样，选好本地文件夹后一键自动初始化标准目录，随时可换电脑迁移', `
      <div style="display:grid;grid-template-columns:1.3fr 1fr;gap:18px;align-items:start">
        <div>
          <div class="field">
            <label>专属资产文件夹路径（不存在会自动创建）</label>
            <div style="display:flex;gap:8px">
              <input type="text" id="ob-dir" value="${esc(defDir)}" style="flex:1">
              <button class="btn btn-sm" id="ob-browse" type="button">📁 浏览文件夹</button>
            </div>
          </div>
          <button class="btn btn-primary" id="ob-init" type="button">✨ 一键创建并绑定我的工作区</button>
        </div>
        <div class="rc-box" style="font-size:12px;line-height:1.8">
          <b>初始化后会自动建好 4 个专用目录：</b><br>
          · <code>projects/</code> — 每期视频工程、三规格封面与 5 端发布包<br>
          · <code>vault/voices/</code> — 个人声纹母带库与口播参考<br>
          · <code>vault/avatars/</code> — 个人头像、抠图贴纸与数字人底片<br>
          · <code>vault/library/</code> — 产品 Demo 录屏 / SVG 动效 / 音效库
        </div>
      </div>
    `);
  } else if (state.tab === 'projects') {
    const rows = data.projects.map(p => `
      <tr>
        <td class="title-cell">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${p.status === 'published' ? badge('已全网发布', 'b-green') : badge('制作中', 'b-amber')}
            <b>${esc(p.title)}</b>
          </div>
          <div class="muted" style="font-size:11px;margin-top:2px">${esc(p.episodeId)}${p.publishedAt ? ` · 发布 ${esc(p.publishedAt)}` : ''} · 承接：${esc(p.productHook || '未填')}</div>
          ${p.livePlatforms?.length ? renderLivePills(p.livePlatforms) : ''}
        </td>
        <td>
          ${p.video16x9Url ? badge('16:9 终版', 'b-primary') : ''}
          ${p.video9x16Url ? badge('9:16 竖屏', 'b-sky') : ''}
          ${p.cover16x9Url && p.cover4x3Url && p.cover3x4Url ? badge('3套封面', 'b-green') : ''}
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
    bodyHtml = card('视频工程与已发台账（已入 SQLite 索引）', `统一真源 ${data.root}\\projects · 实时关联 6 端播放与曝光数据`, `
      <div class="scroll-x"><table class="ops-table">
        <thead><tr><th>工程与全网分发实况</th><th>已就绪资产</th><th>发布闸门</th><th>操作</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="4">${empty('还没有视频工程，点击右上角「+ 新建工程」或「派活」开始第一期。')}</td></tr>`}</tbody>
      </table></div>`);
  } else if (state.tab === 'voices') {
    const vCards = voices.map(v => `
      <div class="vh-voice-card ${v.is_default ? 'is-default' : ''}">
        <div class="vh-card-top">
          <div>
            <b>${esc(v.name)}</b>
            <div class="muted" style="font-size:11px;margin-top:2px">
              ${v.duration_sec ? `${v.duration_sec}s · ` : ''}${v.sample_rate ? `${Math.round(v.sample_rate / 1000)}kHz · ` : ''}${v.snr_db ? `SNR ${v.snr_db}dB · ` : ''}${fmtMB(v.bytes)}
            </div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            ${v.drive_file_id ? badge('Drive 已同步', 'b-sky') : ''}
            ${v.is_default ? badge('默认主声纹', 'b-green') : `<button class="btn btn-sm" data-set-voice="${esc(v.id)}">设为默认</button>`}
          </div>
        </div>
        <div class="muted" style="font-size:11.5px;margin:6px 0">${esc(v.style || '本地声纹母带')}</div>
        <audio controls preload="none" src="${esc(v.url)}" style="width:100%;height:34px;margin:4px 0 6px"></audio>
        ${v.ref_text ? `<div class="vh-ref-txt">参考文本：${esc(v.ref_text)}</div>` : ''}
      </div>`).join('');

    bodyHtml = card('创始人声纹库（vault/voices · 已持久化入 SQLite）', `支持在线试听、切换默认母带与上传新录音（.wav / .mp3 / .m4a）`, `
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn btn-sm" id="v-upload-voice">+ 上传新声纹录音</button>
        <input type="file" id="v-voice-file" accept=".wav,.mp3,.m4a" hidden>
      </div>
      <div class="vh-voice-grid">${vCards || empty('暂无声纹母带')}</div>
    `) + card('口播多音字预检 & Colab T4 克隆派活', '直接复用 gate/tts_pronunciation_guard.py 检查「得/落/26年/量词」陷阱，并一键生成 cloud-studio/jobs/current_job.json', `
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:10px">
        <div class="field" style="margin:0"><label>期号 / Episode</label><input type="text" id="tts-ep" value="ep002" placeholder="如：ep002"></div>
        <div class="field" style="margin:0"><label>任务标题</label><input type="text" id="tts-title" placeholder="如：EP002 口播干声渲染"></div>
        <div class="field" style="margin:0"><label>选用声纹</label><select id="tts-voice">${voices.map(v => `<option value="${esc(v.id)}" ${v.is_default ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label>口播脚本文本（支持直接粘贴试测）</label>
        <textarea id="tts-input" rows="5" placeholder="粘贴口播稿，例如：到26年底了，原来一单得花十五分钟，今年落出来的三套系统已经跑顺了。"></textarea>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-sm" id="tts-check-btn">🔍 多音字 / 吃字预检</button>
        <button class="btn btn-primary btn-sm" id="tts-job-btn">🎙 生成 Colab 口播任务单</button>
        <button class="btn btn-sm" id="tts-sync-drive-btn">⚡ 派给本机 CLI 同步 Google Drive</button>
      </div>
      <div id="tts-result" style="margin-top:12px"></div>
    `);
  } else if (state.tab === 'avatars') {
    const aCards = avatars.map(a => `
      <div class="cover-card">
        <div class="vh-avatar-stage">
          <img src="${esc(a.url)}" alt="${esc(a.name)}">
        </div>
        <div class="body">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <div class="t">${esc(a.name)}</div>
            ${badge(a.role === 'cover_cutout' ? '透明抠图' : (a.role === 'reference' ? '原照锚点' : '统一头像'), a.role === 'cover_cutout' ? 'b-primary' : 'b-sky')}
          </div>
          <div class="muted" style="font-size:11px;margin:5px 0;line-height:1.5">${esc(a.note || '')}</div>
          <div class="m">${(a.tags || []).map(t => `<span class="pill" style="padding:1px 7px;font-size:10px">${esc(t)}</span>`).join('')}<span>${fmtMB(a.bytes)}</span></div>
          <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
            <a class="btn btn-sm" href="${esc(a.url)}" target="_blank">看大图</a>
            <a class="btn btn-sm" href="${esc(a.url)}" download>下载</a>
          </div>
        </div>
      </div>`).join('');

    bodyHtml = card('创始人形象与人像底片库（vault/avatars · 锁死本人脸）', '全网头像、冬装斜指透明抠图与人脸基准原照统一管理，封面与数字人共用', `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" id="av-gen-cover">⚡ 按本人脸生成三规格封面 (16:9 + 4:3 + 3:4)</button>
          <button class="btn btn-sm" id="av-gen-lipsync">⚡ 派发数字人口型任务 (Ditto / LatentSync)</button>
        </div>
        <div>
          <button class="btn btn-sm" id="v-upload-avatar">+ 上传新形象底片</button>
          <input type="file" id="v-avatar-file" accept=".png,.jpg,.jpeg,.webp" hidden>
        </div>
      </div>
      <div class="cover-grid">${aCards || empty('暂无形象底片')}</div>
    `);
  } else if (state.tab === 'library') {
    const demoCards = lib.demos.map(o => `
      <div class="cover-card" style="cursor:pointer" data-out-url="${esc(o.url)}" data-out-name="${esc(o.name)}" data-out-aspect="16:9">
        <div style="background:#0f172a;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden">
          <video src="${esc(o.url)}#t=0.5" muted preload="metadata" style="width:100%;height:100%;object-fit:contain"></video>
          <span style="position:absolute;top:8px;left:8px">${badge('实机 Demo', 'b-green')}</span>
        </div>
        <div class="body"><div class="t">${esc(o.name)}</div>
        <div class="m"><span>${fmtMB(o.bytes)}</span><span>${esc(o.updated_at)}</span></div></div>
      </div>`).join('');

    const motionRows = lib.motion.map(m => `
      <tr>
        <td><b>${esc(m.name)}</b></td>
        <td>${badge(m.ext.replace('.', '').toUpperCase(), m.ext === '.mp4' ? 'b-primary' : 'b-sky')}</td>
        <td class="mono">${fmtMB(m.bytes)}</td>
        <td>${m.ext === '.mp4'
          ? `<button class="btn btn-sm" data-out-url="${esc(m.url)}" data-out-name="${esc(m.name)}" data-out-aspect="16:9">播放</button>`
          : `<a class="btn btn-sm" href="${esc(m.url)}" target="_blank">浏览器预览 ↗</a>`}</td>
      </tr>`).join('');

    const sfxRows = lib.sfx.map(s => `
      <tr>
        <td><b>${esc(s.name)}</b></td>
        <td class="mono">${fmtMB(s.bytes)}</td>
        <td style="width:320px"><audio controls preload="none" src="${esc(s.url)}" style="width:100%;height:30px"></audio></td>
      </tr>`).join('');

    const outCards = data.outputs.map(o => `
      <div class="cover-card" style="cursor:pointer" data-out-url="${esc(o.url)}" data-out-name="${esc(o.name)}" data-out-aspect="${esc(o.aspect)}">
        <div style="background:#0f172a;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden">
          <video src="${esc(o.url)}#t=0.5" muted preload="metadata" style="width:100%;height:100%;object-fit:contain"></video>
          <span style="position:absolute;top:8px;left:8px">${badge(o.aspect, o.aspect === '9:16' ? 'b-amber' : 'b-primary')}</span>
        </div>
        <div class="body"><div class="t">${esc(o.name)}</div>
        <div class="m"><span>${fmtMB(o.bytes)}</span><span>${esc(o.updatedAt)}</span></div></div>
      </div>`).join('');

    bodyHtml = card('真实系统产品 Demo 录屏（vault/library/demos）', `共 ${lib.demos.length} 支 · 点击在线播放`, demoCards ? `<div class="cover-grid">${demoCards}</div>` : empty('暂无 Demo 录屏'))
      + card('自有 SVG 动效组件（vault/library/motion）', `共 ${lib.motion.length} 个`, `<div class="scroll-x"><table class="ops-table"><thead><tr><th>组件文件</th><th>格式</th><th>大小</th><th>操作</th></tr></thead><tbody>${motionRows || `<tr><td colspan="4">${empty('暂无动效组件')}</td></tr>`}</tbody></table></div>`)
      + card('无版权音效库（vault/library/sfx）', `共 ${lib.sfx.length} 条 · 直接试听`, `<div class="scroll-x"><table class="ops-table"><thead><tr><th>音效名称</th><th>大小</th><th>试听</th></tr></thead><tbody>${sfxRows || `<tr><td colspan="3">${empty('暂无音效')}</td></tr>`}</tbody></table></div>`)
      + (outCards ? card('历史成品视频库（output/）', `共 ${data.outputs.length} 支`, `<div class="cover-grid">${outCards}</div>`) : '');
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
  root.querySelector('#v-workspace')?.addEventListener('click', () => openWorkspaceModal(data, refresh));
  root.querySelector('#ob-browse')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '等待选择…';
    try {
      const r = await api.post('/video-assets/workspace/browse', { initialDir: root.querySelector('#ob-dir').value.trim() });
      if (!r.supported) toast(r.reason || '请手动输入路径', 'err');
      else if (!r.cancelled && r.path) root.querySelector('#ob-dir').value = r.path;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '📁 浏览文件夹'; }
  });
  root.querySelector('#ob-init')?.addEventListener('click', async (e) => {
    const dir = root.querySelector('#ob-dir')?.value.trim();
    if (!dir) return toast('请先指定文件夹路径', 'err');
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '初始化中…';
    try {
      const r = await api.post('/video-assets/workspace/init', { dir });
      toast(`工作区已创建并绑定：${r.root}`);
      refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '✨ 一键创建并绑定我的工作区'; }
  });
  root.querySelector('#v-sync')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '同步中…';
    try {
      const r = await api.post('/video-assets/sync', {});
      toast(`已同步入 SQLite：${r.counts.projects} 工程 · ${r.counts.voices} 声纹 · ${r.counts.avatars} 形象 · ${r.counts.media} 素材`);
      refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '同步资产'; }
  });
  root.querySelector('#v-new-proj')?.addEventListener('click', () => openNewProjectModal(refresh));
  root.querySelector('#v-dispatch')?.addEventListener('click', () => openDispatchModal({}, refresh));

  // Voice bank actions
  root.querySelectorAll('[data-set-voice]').forEach(el => el.addEventListener('click', async () => {
    await api.post(`/video-assets/voices/${encodeURIComponent(el.dataset.setVoice)}/default`, {});
    toast('已设为默认声纹母带（同步更新 voices.json）');
    refresh();
  }));
  const uploadBin = async (kind, file) => {
    const qs = new URLSearchParams({ kind, filename: file.name, name: file.name.replace(/\.[^.]+$/, '') });
    const res = await fetch(`/api/video-assets/upload?${qs}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
    });
    const out = await res.json().catch(() => null);
    if (!res.ok) throw new Error(out?.error || `HTTP ${res.status}`);
    return out;
  };
  root.querySelector('#v-upload-voice')?.addEventListener('click', () => root.querySelector('#v-voice-file')?.click());
  root.querySelector('#v-voice-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try { await uploadBin('voice', f); toast(`声纹已入库：${f.name}`); refresh(); }
    catch (err) { toast(err.message, 'err'); }
  });
  root.querySelector('#v-upload-avatar')?.addEventListener('click', () => root.querySelector('#v-avatar-file')?.click());
  root.querySelector('#v-avatar-file')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    try { await uploadBin('avatar', f); toast(`形象底片已入库：${f.name}`); refresh(); }
    catch (err) { toast(err.message, 'err'); }
  });

  // TTS pronunciation guard & Colab job prep
  const ttsBox = root.querySelector('#tts-result');
  root.querySelector('#tts-check-btn')?.addEventListener('click', async (e) => {
    const text = root.querySelector('#tts-input')?.value.trim();
    if (!text) return toast('请先粘贴一段口播稿', 'err');
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const r = await api.post('/video-assets/tts/check', { text });
      const warns = (r.warnings || []).map(w =>
        `<div style="font-size:12px;margin:4px 0">${badge('风险', 'b-amber')} <b>${esc(w.match)}</b>（…${esc(w.context || '')}…）→ ${esc(w.risk)} · 建议：${esc(w.suggestion)}</div>`
      ).join('');
      ttsBox.innerHTML = `<div class="vh-tts-res">
        <div style="margin-bottom:6px"><b>读音清洗后（tts_text）：</b>${r.warnings?.length ? badge(`${r.warnings.length} 处提醒`, 'b-amber') : badge('零多音字风险', 'b-green')}</div>
        <div class="mp-raw-desc" style="margin-bottom:8px">${esc(r.tts_text)}</div>
        ${warns || '<div class="muted" style="font-size:12px">未命中高危多音字或年份误读陷阱，可直接下发 Colab T4 渲染。</div>'}
      </div>`;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; }
  });
  root.querySelector('#tts-job-btn')?.addEventListener('click', async (e) => {
    const scriptText = root.querySelector('#tts-input')?.value.trim();
    if (!scriptText) return toast('请先输入口播稿', 'err');
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const r = await api.post('/video-assets/tts/prepare-job', {
        episodeId: root.querySelector('#tts-ep')?.value.trim() || 'ep_next',
        title: root.querySelector('#tts-title')?.value.trim() || '',
        voiceId: root.querySelector('#tts-voice')?.value || '',
        scriptText
      });
      toast(`Colab 任务单已写入：${r.jobId}`);
      ttsBox.innerHTML = `<div class="run-done">
        <b>任务单已生成：</b><code>${esc(r.jobFile)}</code><br>
        选用声纹：<b>${esc(r.voiceName)}</b> · 多音字提醒 ${r.warnings.length} 处。点右侧「派给本机 CLI 同步 Google Drive」即可推上 Colab T4 渲染。
      </div>`;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; }
  });
  root.querySelector('#tts-sync-drive-btn')?.addEventListener('click', () => {
    openDispatchModal({
      defaultTitle: '同步最新口播任务单到 Google Drive 并拉起 Colab T4',
      defaultSkill: 'video-studio-pipeline',
      defaultPrompt: `请把 ${data.root}\\cloud-studio\\jobs\\current_job.json 同步上传到 Google Drive AI_Studio/jobs/，确认主声纹 hqh_voice_master_v2.wav 在云端就绪，并汇报 Colab 渲染状态与成品回拉路径。`
    }, refresh);
  });

  // Avatar quick dispatch
  root.querySelector('#av-gen-cover')?.addEventListener('click', () => {
    openDispatchModal({
      defaultTitle: '基于本人脸底片生成三规格封面 (16:9 + 4:3 + 3:4)',
      defaultSkill: 'video-studio-pipeline',
      defaultPrompt: `请严格使用 ${data.root}\\vault\\avatars\\portrait_winter_pointing_cutout.png（冬装本人脸透明抠图）作为人物底片，按白板工作台原创视觉规范，为下一期视频一次性生成 16:9 (1920×1080)、4:3 (1440×1080 抖音横版)、3:4 (1080×1440 竖版) 三规格封面。`
    }, refresh);
  });
  root.querySelector('#av-gen-lipsync')?.addEventListener('click', () => {
    openDispatchModal({
      defaultTitle: '生成创始人数字人口型片段 (Ditto / LatentSync)',
      defaultSkill: 'video-studio-pipeline',
      defaultPrompt: `请使用 ${data.root}\\vault\\avatars\\avatar_real_photo.jpg 与默认声纹 ${data.root}\\vault\\voices\\hqh_voice_master_v2.wav，通过 cloud-studio/scripts/video_ditto.py 生成数字人口播片段。`
    }, refresh);
  });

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
