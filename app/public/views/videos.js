import { api } from '../api.js';
import { esc, renderMd } from '../format.js';
import { card, badge, empty, openModal, toast } from '../ui.js';
import { openSettings } from '../agentui.js';
import { openRunnerCenter, openRunnerLogModal, jobStatusBadge } from '../runnerui.js';
import { applyEdits, spokenLines, mergeSpokenLines } from '../tts-script.js';
import { recordingPanel, bindRecordingPanel } from '../recording.js';

/** Review concrete, offset-bound edits. Applying is an explicit user action. */
async function showPronunciationReview(box, input, persist) {
  const snapshot = input?.value || '';
  if (!snapshot.trim()) { toast('脚本为空', 'err'); return; }
  const review = await api.post('/video-assets/tts/check', { text: snapshot });
  if (input.value !== snapshot || !box.isConnected) return;
  const suggestions = Array.isArray(review.suggestions) ? review.suggestions : [];
  if (!review.speechLines) { box.innerHTML='<div class="muted">未识别到可预检的口播段落，请确认口播稿格式。</div>'; return; }
  if (!suggestions.length) {
    box.innerHTML = `<div class="muted" style="font-size:12px">${badge('预检通过', 'b-green')} ${review.speechLines || 0} 段口播中未命中多音字或数字误读规则，非口播信息已跳过。</div>`;
    return;
  }
  const rows = suggestions.map((f,i) => `<div class="tts-review-row" data-review-row="${i}" style="padding:8px 0;border-bottom:1px solid var(--line-soft)">
    <div style="font-size:12px">${badge(f.safe ? '可直接应用' : '请核对','b-amber')} <b>${esc(f.before)}</b>（…${esc(f.context || '')}…）</div>
    <div class="muted" style="font-size:11px;margin:4px 0">${esc(f.risk || f.rule || '')} · ${esc(f.suggestion || '')}</div>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
      <span class="muted">替换为</span><input aria-label="替换 ${esc(f.before)}" data-review-value="${i}" value="${esc(f.replacement || '')}" placeholder="输入确认的口语替换" style="min-width:105px;flex:1;max-width:260px">
      <button class="btn btn-sm btn-primary" data-review-accept="${i}">接受并应用</button>
      <button class="btn btn-sm" data-review-keep="${i}">保留原文</button>
    </div>
  </div>`).join('');
  box.innerHTML = `<div class="vh-tts-res">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><b>口播预检 · ${suggestions.length} 处</b>
      <button class="btn btn-sm btn-primary" data-review-all ${suggestions.some(f=>f.safe && f.replacement) ? '' : 'disabled'}>批量应用明确替换</button></div>
    <div class="muted" style="font-size:11px">仅修改口播内容；不修改时间码、标题、分镜与实机节点。语义相关建议需逐条确认。</div>${rows}</div>`;
  const apply = async indexes => {
    if(!indexes.length)return;
    if (input.value !== snapshot) { toast('稿件已修改，请重新预检', 'err'); return; }
    const edits = indexes.map(i => ({ ...suggestions[i], replacement: box.querySelector(`[data-review-value="${i}"]`)?.value.trim() || '' }));
    if (edits.some(e=>!e.replacement)) { toast('请先填写接受的替换内容，或选择保留原文', 'err'); return; }
    let next;
    try { next=applyEdits(snapshot, edits); } catch(err) { toast(err.message,'err');return; }
    const buttons=[...box.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
    const wasDisabled=input.disabled;input.disabled=true;
    try {
      await persist(next);
      input.value=next;
      toast(`已应用 ${edits.length} 处修改`);
      await showPronunciationReview(box,input,persist);
    } catch(err) { toast(err.message || '应用失败','err');buttons.forEach(b=>b.disabled=false); }
    finally { input.disabled=wasDisabled; }
  };
  box.querySelectorAll('[data-review-accept]').forEach(btn=>btn.addEventListener('click',()=>apply([Number(btn.dataset.reviewAccept)])));
  box.querySelectorAll('[data-review-keep]').forEach(btn=>btn.addEventListener('click',()=>{btn.closest('[data-review-row]')?.remove();}));
  box.querySelector('[data-review-all]')?.addEventListener('click',()=>apply(suggestions.flatMap((f,i)=>f.safe&&f.replacement&&box.querySelector(`[data-review-row="${i}"]`)?[i]:[])));
}

const state = { tab: 'projects', prefillSlug: '' };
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

function confirmVideoProjectDelete(project, refresh, after=null) {
  if(!project?.canDelete){toast(project?.deleteReason || '该工程不能删除','err');return;}
  openModal({
    title:'删除未发表视频工程？',
    body:`<p>确定移除「${esc(project.title)}」？工程目录及其脚本、视频、封面和工程内剪映草稿会一起移至工作区 <code>.trash/video-projects</code>，并从资产台账移除。</p><p class="muted">共享声纹、形象素材及已发布平台内容不会被删除。需要时可以从回收区人工恢复。</p>`,
    okText:'删除', cancelText:'取消', width:480,
    onOk:async()=>{await api.del(`/video-assets/project/${encodeURIComponent(project.slug)}`);after?.();toast('已删除工程并同步本地回收区');await refresh();}
  });
}

async function openProjectDetail(slug, refresh) {
  const [d, manifest] = await Promise.all([
    api.get(`/video-assets/project/${encodeURIComponent(slug)}`),
    api.get(`/video-assets/project/${encodeURIComponent(slug)}/publish-manifest`).catch(() => ({ platforms: [] }))
  ]);
  const pubPlatforms = Array.isArray(manifest?.platforms) ? manifest.platforms : [];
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
      目录：<code>${esc(d.dir)}</code> · ${d.publicationProtected ? badge('已发表 · 保护', 'b-green') : badge('制作中', 'b-amber')}
      ${gateBadge(d.gateStatus)} ${d.hasJianying ? badge('含剪映草稿', 'b-green') : ''}
      ${d.publishedAt ? `· 发布日 ${esc(d.publishedAt)}` : ''}
      ${d.voiceRef ? `· 声纹 <code>${esc(d.voiceRef)}</code>` : ''}
      ${d.canDelete ? '<button type="button" class="btn btn-sm" id="pd-delete-project">删除工程</button>' : ''}
    </div>
    ${d.livePlatforms?.length ? `<div class="field"><label>全网分发实况（关联运营中台 SQLite 实时数据 · 合计 ${d.totalLiveViews} 触达 / ${d.totalLiveInteractions} 互动）</label>${renderLivePills(d.livePlatforms)}</div>` : ''}
    ${covers.length ? `<div class="field"><label>三规格配套封面（${covers.length} 张）</label><div class="vh-cover-strip">${covers.map(([lab, u]) => `<a class="vh-cover-box" href="${esc(u)}" target="_blank"><img src="${esc(u)}" alt="${esc(lab)}"><span>${esc(lab)}</span></a>`).join('')}</div></div>` : ''}
    <div class="field"><label>产品承接（productHook）</label><div>${esc(d.productHook || '未填写（过闸门必填）')}</div></div>
    <div class="field">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <label style="margin:0">口播脚本（script.md）</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn btn-sm" id="pd-script-mode" type="button" title="在排版阅读视图与纯文本编辑之间切换">✏️ 编辑</button>
          <button class="btn btn-sm" id="pd-check-script" type="button">🔍 多音字预检</button>
          <button class="btn btn-primary btn-sm" id="pd-save-script" type="button" style="display:none">💾 保存脚本</button>
          <button class="btn btn-sm" id="pd-to-colab" type="button">🎙 去 Colab 合成原声</button>
        </div>
      </div>
      <div id="pd-script-view" class="md-view" title="双击进入编辑模式">${renderMd(d.scriptMd || '') || '<span class="muted">暂无脚本，点右上角「编辑」开始写。</span>'}</div>
      <textarea id="pd-script-txt" style="display:none;width:100%;height:240px;font-size:12.5px;line-height:1.65">${esc(d.scriptMd || '')}</textarea>
      <div id="pd-script-check" style="margin-top:6px"></div>
    </div>
    ${recordingPanel(d)}
    ${findings ? `<div class="field"><label>发布闸门明细（${esc(d.gateReport?.checkedAt || '')}）</label>
      <div style="max-height:170px;overflow:auto;border:1px solid var(--line,#e5e5e5);border-radius:8px;padding:8px">${findings}</div></div>` : ''}
    ${pubPlatforms.length ? `<div class="field">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <label style="margin:0">🚀 多平台待发布铺稿（自动上传填表 · 严禁自动点最终发布）</label>
        <button class="btn btn-primary btn-sm" id="pd-stage-all" type="button" ${!manifest?.videoPath ? 'disabled' : ''}>🚀 一键铺稿 5 大平台</button>
      </div>
      <div id="pd-stage-list" style="display:grid;gap:8px">
        ${pubPlatforms.map(p => `<div data-stage-row="${esc(p.id)}" style="border:1px solid var(--line,#e5e5e5);border-radius:10px;padding:10px 12px;background:#fff;display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:260px">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px">
              <b>${esc(p.name)}</b>
              ${badge(p.coverSpec, 'b-blue')}
              <span class="muted" style="font-size:11.5px">${esc(p.account || '')}</span>
              <span data-stage-status="${esc(p.id)}" class="muted" style="font-size:11.5px"></span>
            </div>
            <div style="font-size:12.5px;font-weight:600;color:#111827;margin-bottom:2px">${esc(p.title || '')}</div>
            <div class="muted" style="font-size:11.5px;line-height:1.45">${esc((p.tags || []).map(t => '#' + t).join(' '))}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-shrink:0">
            <button class="btn btn-sm" type="button" data-copy-plat="${esc(p.id)}">复制文案</button>
            <button class="btn btn-sm" type="button" data-stage-plat="${esc(p.id)}" ${!manifest?.videoPath ? 'disabled' : ''}>铺稿到后台</button>
          </div>
        </div>`).join('')}
      </div>
    </div>` : ''}
    <div class="field">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
        <label style="margin:0">5 平台发布包（publish-pack.md）</label>
        ${d.publishPackMd ? `<button class="btn btn-sm" id="pd-pack-mode" type="button">查看原文</button>` : ''}
      </div>
      <div id="vp-pack-view" class="md-view">${d.publishPackMd ? renderMd(d.publishPackMd) : '<span class="muted">尚未生成发布包，点击下方「重跑发布闸门」一键生成。</span>'}</div>
      <textarea readonly id="vp-pack-txt" style="display:none;width:100%;height:210px;font-size:12px;line-height:1.6">${esc(d.publishPackMd || '')}</textarea>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">
      ${d.video16x9Url || d.video9x16Url ? '<button class="btn btn-sm" id="pd-play">播放成片</button>' : ''}
      ${d.srtUrl ? `<a class="btn btn-sm" href="${esc(d.srtUrl)}" download>下载 SRT</a>` : ''}
      ${d.publishPackMd ? '<button class="btn btn-sm" id="pd-copy">复制 5 端发布包</button>' : ''}
      <button class="btn btn-sm" id="pd-gate">重跑发布闸门</button>
      <button class="btn btn-primary btn-sm" id="pd-dispatch">派给本地 CLI 加工</button>
    </div>`;

  const modal = openModal({ title: d.title, sub: `视频工程 · ${d.episodeId}`, body, okText: '关闭', cancelText: '关闭', width: 780 });
  modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
  modal.wrap.querySelector('#pd-delete-project')?.addEventListener('click',()=>confirmVideoProjectDelete(d,refresh,()=>modal.close()));
  bindRecordingPanel(modal.wrap.querySelector('#pd-recordings'),d);
  const scriptEl = modal.wrap.querySelector('#pd-script-txt');
  const scriptView = modal.wrap.querySelector('#pd-script-view');
  const scriptModeBtn = modal.wrap.querySelector('#pd-script-mode');
  const saveScriptBtn = modal.wrap.querySelector('#pd-save-script');
  const scriptCheckBox = modal.wrap.querySelector('#pd-script-check');
  let editingScript = false;
  const setScriptEditing = (on) => {
    editingScript = Boolean(on);
    if (scriptView) {
      if (!editingScript) scriptView.innerHTML = renderMd(scriptEl?.value || '') || '<span class="muted">暂无脚本，点右上角「编辑」开始写。</span>';
      scriptView.style.display = editingScript ? 'none' : '';
    }
    if (scriptEl) scriptEl.style.display = editingScript ? '' : 'none';
    if (saveScriptBtn) saveScriptBtn.style.display = editingScript ? '' : 'none';
    if (scriptModeBtn) scriptModeBtn.textContent = editingScript ? '👁 预览' : '✏️ 编辑';
    if (editingScript) scriptEl?.focus();
  };
  scriptModeBtn?.addEventListener('click', () => setScriptEditing(!editingScript));
  scriptView?.addEventListener('dblclick', () => setScriptEditing(true));

  const packView = modal.wrap.querySelector('#vp-pack-view');
  const packTxt = modal.wrap.querySelector('#vp-pack-txt');
  const packModeBtn = modal.wrap.querySelector('#pd-pack-mode');
  let showPackRaw = false;
  packModeBtn?.addEventListener('click', () => {
    showPackRaw = !showPackRaw;
    if (packView) packView.style.display = showPackRaw ? 'none' : '';
    if (packTxt) packTxt.style.display = showPackRaw ? '' : 'none';
    packModeBtn.textContent = showPackRaw ? '👁 排版预览' : '查看原文';
  });

  let savedScript = d.scriptMd || '';
  const persistScript = async scriptMd => {
    const saved = await api.put(`/video-assets/project/${encodeURIComponent(slug)}/script`, { scriptMd, expectedScriptMd: savedScript });
    savedScript = saved.scriptMd ?? scriptMd;
    if(scriptView)scriptView.innerHTML=renderMd(scriptMd);
  };
  const saveScriptNow = async () => persistScript(scriptEl?.value ?? '');
  saveScriptBtn?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '保存中…';
    try {
      await saveScriptNow();
      toast('口播脚本已保存到 script.md');
      setScriptEditing(false);
      refresh();
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '💾 保存脚本'; }
  });
  modal.wrap.querySelector('#pd-check-script')?.addEventListener('click', async (e) => {
    const btn=e.currentTarget;btn.disabled=true;
    try { await showPronunciationReview(scriptCheckBox,scriptEl,persistScript); }
    catch(err){toast(err.message,'err');}
    finally{btn.disabled=false;}
  });
  modal.wrap.querySelector('#pd-to-colab')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      await saveScriptNow();
      state.tab = 'voices';
      state.prefillSlug = slug;
      toast('已保存脚本并切到 Colab 原声合成');
      modal.close();
      refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; }
  });
  modal.wrap.querySelector('#pd-play')?.addEventListener('click', () => openVideoPlayer(d.title, d.video16x9Url, d.video9x16Url));
  modal.wrap.querySelector('#pd-copy')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(d.publishPackMd);
    toast('已复制 5 平台发布包到剪贴板');
  });
  const platById = new Map(pubPlatforms.map(p => [p.id, p]));
  modal.wrap.querySelectorAll('[data-copy-plat]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const p = platById.get(btn.dataset.copyPlat);
      if (!p) return;
      const lines = [
        p.title ? `标题：${p.title}` : '',
        p.shortTitle && p.shortTitle !== p.title ? `短标题：${p.shortTitle}` : '',
        p.description ? `\n${p.description}` : '',
        p.pinnedComment ? `\n置顶评论：${p.pinnedComment}` : ''
      ].filter(Boolean).join('\n');
      await navigator.clipboard.writeText(lines);
      toast(`已复制 ${p.name} 专属标题与差异化文案`);
    });
  });
  const runStage = async (platformIds, triggerBtn) => {
    const oldTxt = triggerBtn?.textContent || '';
    if (triggerBtn) { triggerBtn.disabled = true; triggerBtn.textContent = '铺稿中…'; }
    for (const id of platformIds) {
      const st = modal.wrap.querySelector(`[data-stage-status="${id}"]`);
      if (st) { st.textContent = '⏳ 正在打开后台并上传填表…'; st.style.color = '#d97706'; }
    }
    try {
      const res = await api.post(`/video-assets/project/${encodeURIComponent(slug)}/stage-publish`, { platforms: platformIds });
      for (const r of (res.results || [])) {
        const st = modal.wrap.querySelector(`[data-stage-status="${r.platform}"]`);
        if (!st) continue;
        if (r.ok && !r.needsLogin) {
          st.textContent = `✅ ${r.message || '已铺稿，停在发布确认页'}`;
          st.style.color = '#059669';
        } else if (r.needsLogin) {
          st.textContent = `🔐 ${r.message || '未登录，已打开登录页'}`;
          st.style.color = '#d97706';
        } else {
          st.textContent = `❌ ${r.error || '铺稿失败'}`;
          st.style.color = '#dc2626';
        }
      }
      toast(res.ok ? '铺稿完成：已在 Chrome 停在发布确认页，请核对后手动点发布' : '部分平台待登录或需手动补传，请查看状态', res.ok ? 'ok' : 'err');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      if (triggerBtn) { triggerBtn.disabled = false; triggerBtn.textContent = oldTxt; }
    }
  };
  modal.wrap.querySelectorAll('[data-stage-plat]').forEach(btn => {
    btn.addEventListener('click', () => runStage([btn.dataset.stagePlat], btn));
  });
  modal.wrap.querySelector('#pd-stage-all')?.addEventListener('click', e => {
    runStage(pubPlatforms.map(p => p.id), e.currentTarget);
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
      defaultPrompt: `请处理视频工程 ${d.dir}（选题：${d.title}，产品承接：${d.productHook || '待补充'}）：按流程推进脚本/录屏/混剪，全网统一输出 16:9 横屏 2K 母版 + 3 套原生封面 + 剪映草稿（默认不出竖版），最后过 video-publish-gate。`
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
      <option value="video-studio-pipeline" ${(preset.defaultSkill || 'video-studio-pipeline') === 'video-studio-pipeline' ? 'selected' : ''}>video-studio-pipeline（全链路视频闭环：选题→脚本→录屏/动效→16:9 横屏母版→闸门）</option>
      <option value="agent-demo-video" ${preset.defaultSkill === 'agent-demo-video' ? 'selected' : ''}>agent-demo-video（纯实机录屏演示：网页 2x Retina / 桌面软件 → 16:9 纯正片横屏）</option>
      <option value="video-publish-gate" ${preset.defaultSkill === 'video-publish-gate' ? 'selected' : ''}>video-publish-gate（视频发布前自动闸门 + 5 端发布包）</option>
      <option value="wx-article-pipeline" ${preset.defaultSkill === 'wx-article-pipeline' ? 'selected' : ''}>wx-article-pipeline（公众号深度长文全流程）</option>
      <option value="">不限定技能（自由指令）</option>
    </select></div>
    <div class="field"><label>任务标题</label><input type="text" id="dp-title" value="${esc(preset.defaultTitle || '')}" placeholder="如：录一期 XX 产品 30 秒实机演示"></div>
    <div class="field"><label>任务指令</label><textarea id="dp-prompt" rows="5" placeholder="描述你想让本机 AGY / GPT CLI 完成的内容，例如：访问 https://qianzhi.top 录一段 25 秒纯正片 16:9 横屏演示，暖白纸面底。">${esc(preset.defaultPrompt || '')}</textarea></div>`;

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
            ${p.publicationProtected ? badge('已发表 · 保护', 'b-green') : badge('制作中', 'b-amber')}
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
          ${p.canDelete ? `<button class="btn btn-sm" data-delete-project="${esc(p.slug)}" style="color:#b43421" title="移入本地回收区">删除</button>` : `<span class="muted" style="font-size:11px" title="${esc(p.deleteReason || '禁止删除')}">${p.publicationProtected ? '发表保护' : '不可删除'}</span>`}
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

    const colab = data.colab || {};
    const cloudTts = data.cloudTts || {};
    const projOpts = data.projects.map(p => `<option value="${esc(p.slug)}">${esc(p.episodeId)} · ${esc(p.title.slice(0, 22))}</option>`).join('');
    bodyHtml = card('创始人声纹库（vault/voices · 已持久化入 SQLite）', `支持在线试听、切换默认母带与上传新录音（.wav / .mp3 / .m4a）`, `
      <div style="display:flex;justify-content:flex-end;margin-bottom:10px">
        <button class="btn btn-sm" id="v-upload-voice">+ 上传新声纹录音</button>
        <input type="file" id="v-voice-file" accept=".wav,.mp3,.m4a" hidden>
      </div>
      <div class="vh-voice-grid">${vCards || empty('暂无声纹母带')}</div>
    `) + card('原声克隆双通道（免费 Colab T4 / 极速云端 API · 统一 1.0× 原速零压缩）', '免费方案走 Google Colab T4（零费用）；追求一键直出可配置自己的云端声音克隆 API（硅基流动 / Fish Audio / 阿里云百炼 / 自建）', `
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px;padding:10px 12px;background:var(--surface-2,#faf7f2);border:1px solid var(--line,#e7e2da);border-radius:10px">
        <span style="font-size:12px;font-weight:700">通道 A · 免费 Colab T4：</span>
        <code>${esc(colab.currentJobId || '未生成')}</code>
        ${colab.driveReady ? badge('Drive 目录已配置', 'b-green') : badge('Drive 未配置', 'b-amber')}
        <span id="drive-auth-badge" class="badge b-amber">正在检测授权</span>
        <button class="btn btn-sm" id="drive-connect-btn" disabled>连接 Google Drive</button>
        <button class="btn btn-sm" id="drive-check-btn">检测连接</button>
        <div id="drive-auth-note" class="muted" style="flex-basis:100%;font-size:12px" role="status"></div>
        <div style="flex-basis:100%;display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-top:8px;border-top:1px dashed var(--line,#e2dbd0)">
          <span style="font-size:12px;font-weight:700">通道 B · 云端 API（BYOK）：</span>
          ${cloudTts.ready ? badge(`已就绪 · ${cloudTts.label.split(' ')[0]}`, 'b-green') : badge('未配置（可选）', 'b-neutral')}
          <button class="btn btn-sm" id="cloud-tts-cfg-btn">⚙️ 配置云端 API</button>
          <div style="margin-left:auto;display:flex;gap:6px;flex-wrap:wrap">
            ${colab.notebookUrl
              ? `<a class="btn btn-primary btn-sm" id="colab-jump-top" href="${esc(colab.notebookUrl)}" target="_blank" rel="noopener">🚀 跳转免费 Colab T4 ↗</a>`
              : `<button class="btn btn-sm" id="colab-cfg-btn">配置 Colab 链接</button>`}
            ${colab.notebookUrl ? `<button class="btn btn-sm" id="colab-cfg-btn" title="修改或替换为自己的 Colab Notebook 链接">改链接</button>` : ''}
          </div>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1.2fr 0.8fr 1fr;gap:10px;margin-bottom:10px">
        <div class="field" style="margin:0"><label>关联视频工程（一键载入脚本 & 换音预览目标）</label>
          <select id="tts-proj"><option value="">— 手动输入新脚本 —</option>${projOpts}</select>
        </div>
        <div class="field" style="margin:0"><label>期号 / Job 前缀</label><input type="text" id="tts-ep" value="${esc(data.projects[0]?.slug || 'ep002')}" placeholder="如：ep002"></div>
        <div class="field" style="margin:0"><label>选用声纹母带</label><select id="tts-voice">${voices.map(v => `<option value="${esc(v.id)}" ${v.is_default ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></div>
      </div>
      <div class="field"><label>口播脚本文本（自动按行拆段并执行多音字/吃字预检）</label>
        <textarea id="tts-input" rows="5" placeholder="选上方工程可一键载入 script.md，或直接粘贴口播台词（每行一句）…"></textarea>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-sm" id="tts-save-script-btn" title="把当前编辑的口播文本直接写回所选工程的 script.md">💾 保存回工程脚本</button>
        <button class="btn btn-sm" id="tts-check-btn">🔍 多音字预检</button>
        <button class="btn btn-primary btn-sm" id="tts-job-btn">① 免费 Colab：同步 Drive</button>
        ${colab.notebookUrl
          ? `<a class="btn btn-sm" id="colab-jump-btn" href="${esc(colab.notebookUrl)}" target="_blank" rel="noopener">② 跳转 Colab 运行 ↗</a>`
          : ''}
        <button class="btn btn-sm" id="colab-pull-btn">③ 从 Drive 拉回原声</button>
        <button class="btn btn-sm" id="colab-remix-btn" title="拉回原声并生成独立 16:9 换音预览，母版不变">🎬 16:9 换音预览</button>
        <button class="btn btn-sm" id="cloud-tts-run-btn" title="调用已配置的云端声音克隆 API 一键直出 1.0× 原声">⚡ 云端 API 一键直出</button>
      </div>
      ${colab.localAudioUrl ? `<div style="margin-top:10px;padding:8px 10px;border:1px solid var(--line,#e7e2da);border-radius:8px;font-size:12px">
        <div style="margin-bottom:4px"><b>最近已拉回原声：</b><code>${esc(colab.currentJobId)}.wav</code></div>
        <audio controls preload="none" src="${esc(colab.localAudioUrl)}" style="width:100%;height:34px"></audio>
      </div>` : ''}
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

  // TTS pronunciation guard & Colab T4 direct-jump loop
  const ttsBox = root.querySelector('#tts-result');
  let currentBinding=data.colab?.currentBinding||null;
  let activeColabJobId = currentBinding?.projectSlug ? '' : (data.colab?.currentJobId || '');
  const driveBadge=root.querySelector('#drive-auth-badge');
  const driveConnect=root.querySelector('#drive-connect-btn');
  const driveCheck=root.querySelector('#drive-check-btn');
  const driveNote=root.querySelector('#drive-auth-note');
  let drivePoll=null;
  const renderDrive=(s)=>{
    if(!driveBadge?.isConnected)return;
    const pending=s.code==='authorizing';
    driveBadge.textContent=s.ok?'Google Drive 已授权':pending?'等待 Google 授权':s.code==='missing_cli'?'CLI 未检测到':'Google Drive 未授权';
    driveBadge.className='badge '+(s.ok?'b-green':'b-amber');
    driveConnect.disabled=s.ok||pending||s.code==='missing_cli';
    driveConnect.textContent=s.ok?'已连接':pending?'授权中…':'连接 Google Drive';
    driveNote.textContent=s.message||'';
    if(drivePoll)clearTimeout(drivePoll);
    if(pending)drivePoll=setTimeout(checkDrive,2000);
  };
  async function checkDrive(){
    if(!driveBadge?.isConnected)return;
    try{renderDrive(await api.get('/video-assets/drive/status'));}
    catch{renderDrive({code:'auth_check_failed',message:'暂时无法检测授权状态，请重试。'});}
  }
  driveCheck?.addEventListener('click',checkDrive);
  driveConnect?.addEventListener('click',async()=>{
    driveConnect.disabled=true;
    try{renderDrive(await api.post('/video-assets/drive/connect',{}));}
    catch{renderDrive({code:'auth_check_failed',message:'无法启动 Google 授权，请重试。'});}
  });
  if(driveBadge)void checkDrive();
  let loadedScript = null, scriptLoadGeneration=0;
  const loadProjScript = async (slug, silent = false) => {
    const generation=++scriptLoadGeneration;
    activeColabJobId=currentBinding?.projectSlug===slug?currentBinding.jobId:(!slug&&!currentBinding?data.colab?.currentJobId||'':'');
    loadedScript=null;
    if(ttsBox)ttsBox.innerHTML='';
    if (!slug) {const input=root.querySelector('#tts-input');if(input)input.value='';return;}
    try {
      const detail = await api.get(`/video-assets/project/${encodeURIComponent(slug)}`);
      if(generation!==scriptLoadGeneration||!root.querySelector('#tts-proj')?.isConnected||(root.querySelector('#tts-proj')?.value!==slug&&!silent))return;
      const epInput = root.querySelector('#tts-ep');
      const txtEl = root.querySelector('#tts-input');
      const selEl = root.querySelector('#tts-proj');
      if (selEl) selEl.value = slug;
      if (epInput) epInput.value = slug;
      if (txtEl) {
        loadedScript = { slug, full:detail.scriptMd || '' };
        txtEl.value=spokenLines(loadedScript.full);
      }
      if (!silent) toast(`已载入工程脚本：${detail.title}`);
    } catch (err) { if (!silent) toast(err.message, 'err'); }
  };
  root.querySelector('#tts-proj')?.addEventListener('change', (e) => loadProjScript(e.currentTarget.value));
  root.querySelector('#tts-input')?.addEventListener('input',()=>{activeColabJobId='';});
  root.querySelector('#tts-voice')?.addEventListener('change',()=>{activeColabJobId='';});

  if (state.tab === 'voices' && state.prefillSlug) {
    const targetSlug = state.prefillSlug;
    state.prefillSlug = '';
    loadProjScript(targetSlug, true);
  }
  const persistTtsScript = async text => {
    const slug=root.querySelector('#tts-proj')?.value || '';
    if (!slug) return; // standalone draft stays editable in the TTS textarea
    if (!loadedScript || loadedScript.slug!==slug) throw Error('请先重新选择关联视频工程');
    const scriptMd=mergeSpokenLines(loadedScript.full,text);
    const saved=await api.put(`/video-assets/project/${encodeURIComponent(slug)}/script`,{scriptMd,expectedScriptMd:loadedScript.full});
    loadedScript={slug,full:saved.scriptMd??scriptMd};
    activeColabJobId='';
  };
  root.querySelector('#tts-save-script-btn')?.addEventListener('click', async (e) => {
    const slug = root.querySelector('#tts-proj')?.value || '';
    if (!slug) return toast('请先在上方「关联视频工程」选择要保存回哪个工程', 'err');
    const scriptMd = root.querySelector('#tts-input')?.value ?? '';
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '保存中…';
    try {
      await persistTtsScript(scriptMd);
      toast(`已写回 ${slug}/script.md`);
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '💾 保存回工程脚本'; }
  });
  root.querySelector('#colab-cfg-btn')?.addEventListener('click', () => {
    const curUrl = data.colab?.notebookUrl || '';
    openModal({
      title: '配置 Google Colab T4 Notebook 链接',
      sub: '留空则自动使用 drive_manifest.json 里的 AI_Studio_Runner.ipynb',
      okText: '保存',
      width: 560,
      body: `<div class="field"><label>Colab Notebook URL</label><input type="text" id="cb-url" value="${esc(curUrl)}" placeholder="https://colab.research.google.com/drive/..."></div>`,
      onOk: async (wrap) => {
        await api.post('/video-assets/colab/config', { notebookUrl: wrap.querySelector('#cb-url').value.trim() });
        toast('Colab 跳转链接已保存');
        refresh();
      }
    });
  });
  root.querySelector('#tts-check-btn')?.addEventListener('click', async (e) => {
    const btn=e.currentTarget;btn.disabled=true;
    try { await showPronunciationReview(ttsBox,root.querySelector('#tts-input'),persistTtsScript); }
    catch(err){toast(err.message,'err');}
    finally{btn.disabled=false;}
  });
  root.querySelector('#tts-job-btn')?.addEventListener('click', async (e) => {
    const scriptText = root.querySelector('#tts-input')?.value.trim();
    if (!scriptText) return toast('请先输入口播稿或从上方选一个工程', 'err');
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '生成并同步 Drive 中…';
    try {
      const r = await api.post('/video-assets/tts/prepare-job', {
        episodeId: root.querySelector('#tts-ep')?.value.trim() || 'ep_next',
        voiceId: root.querySelector('#tts-voice')?.value || '',
        projectSlug: root.querySelector('#tts-proj')?.value || '',
        scriptText,
        syncDrive: true
      });
      currentBinding=r.binding||null;
      if((root.querySelector('#tts-proj')?.value||'')!==(currentBinding?.projectSlug||'')){activeColabJobId='';return;}
      activeColabJobId = r.jobId;
      toast(r.driveSynced ? `已同步 Drive：${r.jobId}` : '本机任务单已生成，但尚未同步 Drive', r.driveSynced ? 'ok' : 'err');
      ttsBox.innerHTML = `<div class="${r.driveSynced ? 'run-done' : 'vh-tts-res'}">
        <b>${r.driveSynced ? '任务单已同步：' : '本机任务单已生成（Drive 未同步）：'}</b><code>${esc(r.jobId)}</code>（共 ${r.segmentsCount} 句 · 声纹：${esc(r.voiceName)} · 多音字提醒 ${r.warnings.length} 处）<br>
        <div style="margin:6px 0">${esc(r.driveNote || '')}</div>
        ${r.driveSynced && r.colabUrl ? `<a class="btn btn-primary btn-sm" href="${esc(r.colabUrl)}" target="_blank" rel="noopener">🚀 立即打开 Google Colab T4 点全部运行 ↗</a>` : '<div class="muted">请先完成 Drive 同步，避免 Colab 运行上一次的旧任务。</div>'}
      </div>`;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '① 生成任务单并同步 Drive'; }
  });
  const doPullColab = async (remix, btn, label) => {
    const slug = root.querySelector('#tts-proj')?.value || '';
    if (!activeColabJobId) return toast('请先为当前工程生成任务单；历史任务可先在手动模式试听。', 'err');
    if (remix && (!currentBinding||currentBinding.projectSlug!==slug||!slug)) return toast('请先在上方「关联视频工程」下拉框里选中要换音的工程', 'err');
    btn.disabled = true; btn.textContent = remix ? '生成独立换音预览中…' : '从 Drive 拉回原声中…';
    try {
      const r = await api.post('/video-assets/colab/pull', {
        jobId: activeColabJobId,
        projectSlug: slug,
        remix
      });
      toast(r.previewUrl ? `独立换音预览已生成，母版未改：${r.fileName}` : `原声已拉回：${r.fileName}`);
      const repSummary = r.report?.segments?.length
        ? `（${Number(r.report.total_duration || 0).toFixed(1)}s · ${r.report.segments.length} 句 · 最高语速 ${Math.max(...r.report.segments.map(s => Number(s.tempo || 1))).toFixed(2)}×）`
        : '';
      ttsBox.innerHTML = `<div class="run-done">
        <b>已从 Google Drive 拉回克隆原声：</b><code>${esc(r.fileName)}</code>${esc(repSummary)}${r.remixedMp4 ? ` · 独立预览 <code>${esc(r.remixedMp4)}</code>` : ''}
        ${r.notice ? `<div class="muted" style="margin-top:6px;color:#b45309">${esc(r.notice)}</div>` : ''}
        <audio controls autoplay src="${esc(r.audioUrl)}" style="width:100%;height:36px;margin-top:8px"></audio>
        ${r.previewUrl ? `<video controls preload="metadata" src="${esc(r.previewUrl)}" style="width:100%;max-height:340px;margin-top:8px"></video><div class="muted">独立换音预览，原母版未修改。</div><a class="btn btn-sm" href="${esc(r.previewUrl)}" target="_blank">打开预览文件</a>` : ''}
      </div>`;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = label; }
  };
  root.querySelector('#colab-pull-btn')?.addEventListener('click', (e) => doPullColab(false, e.currentTarget, '③ 从 Drive 拉回原声'));
  root.querySelector('#colab-remix-btn')?.addEventListener('click', (e) => doPullColab(true, e.currentTarget, '🎬 16:9 换音预览'));

  // Cloud Voice-Cloning API (BYOK) config & 1-click synthesis
  root.querySelector('#cloud-tts-cfg-btn')?.addEventListener('click', () => {
    const ct = data.cloudTts || {};
    const presets = ct.presets || [];
    const modal = openModal({
      title: '配置云端原声克隆 API（BYOK · 可选加速通道）',
      sub: '与免费 Google Colab T4 共存：不填则默认走免费 Colab；填了自己的 API Key 后可一键 5 秒直出 1.0× 原声',
      okText: '保存云端配置',
      width: 600,
      body: `
        <div class="field"><label>服务商预设</label>
          <select id="ct-provider">${presets.map(p => `<option value="${esc(p.id)}" ${p.id === ct.provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
          <span class="hint" id="ct-hint">${esc(presets.find(p => p.id === ct.provider)?.hint || '')}</span>
        </div>
        <div class="field"><label>接口地址（Base URL）</label><input id="ct-url" value="${esc(ct.baseUrl || '')}"></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>模型名（Model）</label><input id="ct-model" value="${esc(ct.model || '')}"></div>
          <div class="field"><label>音色 ID（硅基流动留空即零样本直传母带）</label><input id="ct-vid" value="${esc(ct.voiceId || '')}" placeholder="可选，Fish/百炼需填"></div>
        </div>
        <div class="field"><label>API Key（仅存本机 SQLite）</label><input type="password" id="ct-key" value="${ct.hasApiKey ? '__KEEP__' : ''}" placeholder="粘贴你的服务商 API Key"></div>
      `,
      onOk: async wrap => {
        await api.post('/video-assets/tts/cloud-config', {
          provider: wrap.querySelector('#ct-provider').value,
          baseUrl: wrap.querySelector('#ct-url').value.trim(),
          model: wrap.querySelector('#ct-model').value.trim(),
          voiceId: wrap.querySelector('#ct-vid').value.trim(),
          apiKey: wrap.querySelector('#ct-key').value
        });
        toast('云端原声 API 配置已保存');
        refresh();
      }
    });
    modal.wrap.querySelector('#ct-provider')?.addEventListener('change', (e) => {
      const p = presets.find(x => x.id === e.currentTarget.value);
      if (!p) return;
      modal.wrap.querySelector('#ct-url').value = p.baseUrl;
      modal.wrap.querySelector('#ct-model').value = p.model;
      modal.wrap.querySelector('#ct-hint').textContent = p.hint || '';
    });
  });
  root.querySelector('#cloud-tts-run-btn')?.addEventListener('click', async (e) => {
    const scriptText = root.querySelector('#tts-input')?.value.trim();
    if (!scriptText) return toast('请先选择工程或输入口播稿', 'err');
    if (!data.cloudTts?.ready) {
      toast('请先点上方「⚙️ 配置云端 API」填写你的 API Key', 'err');
      root.querySelector('#cloud-tts-cfg-btn')?.click();
      return;
    }
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = '云端原声合成中…';
    try {
      const r = await api.post('/video-assets/tts/cloud-synthesize', {
        episodeId: root.querySelector('#tts-ep')?.value.trim() || 'ep_next',
        projectSlug: root.querySelector('#tts-proj')?.value || '',
        voiceId: root.querySelector('#tts-voice')?.value || '',
        scriptText
      });
      activeColabJobId = r.jobId;
      currentBinding = r.binding || null;
      toast(`云端 1.0× 原声已合成：${r.report?.total_duration || ''}s`);
      ttsBox.innerHTML = `<div class="run-done">
        <b>云端 API 1.0× 原声合成完成：</b><code>${esc(r.fileName)}</code>（${esc(r.report?.total_duration || '')}s · ${r.report?.segments?.length || 0} 句 · 引擎 ${esc(r.report?.engine || '')}）
        <audio controls autoplay src="${esc(r.audioUrl)}" style="width:100%;height:36px;margin-top:8px"></audio>
      </div>`;
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '⚡ 云端 API 一键直出'; }
  });

  // Avatar quick dispatch
  root.querySelector('#av-gen-cover')?.addEventListener('click', () => {
    openDispatchModal({
      defaultTitle: '生成三规格原生封面 (16:9 + 4:3 + 3:4 · 轮换构图不重复动作)',
      defaultSkill: 'video-studio-pipeline',
      defaultPrompt: `请使用 ${data.root}\\vault\\avatars\\ 里的本人形象资产（优先轮换拍立得微笑卡片 / 实机英雄窗 / 不同姿势，不要每期重复同一斜指动作），为下一期视频一次性生成 16:9 (1920×1080)、4:3 (1440×1080 抖音横版)、3:4 (1080×1440 竖版) 三规格封面。`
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
  root.querySelectorAll('[data-delete-project]').forEach(el=>el.addEventListener('click',()=>confirmVideoProjectDelete(data.projects.find(p=>p.slug===el.dataset.deleteProject),refresh)));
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
