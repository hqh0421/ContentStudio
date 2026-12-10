import { api } from '../api.js';
import { esc, fmt, shortDate, statusLabel, statusTone, platformLabel } from '../format.js';
import { badge, openModal, toast, empty } from '../ui.js';
import { runTask, runPipeline } from '../agentui.js';

const previewPayload = md => ({ markdown: md, format: S.detail?.platform === 'wechat' ? 'wechat' : '' });

const S = { items: [], detail: null, edit: false, platform: 'all', previewHtml: '', gate: { checks: [], manual: [] }, dirty: false };
let saveTimer = null; // 自动保存的防抖句柄
let saving = null;    // 进行中的保存
let saveSeq = 0;      // 每次输入 +1；保存回来时编号没变才算存干净

/** 把编辑区当前内容同步进内存。之后不管编辑区还在不在（切了视图、切了预览），保存都读得到。 */
function syncFromDom(root) {
  if (!S.detail) return false;
  const title = root.querySelector('#ed-title');
  const md = root.querySelector('#ed-md');
  let changed = false;
  if (title && title.value !== (S.detail.title || '')) { S.detail.title = title.value; changed = true; }
  if (md && md.value !== (S.detail.content_md || '')) { S.detail.content_md = md.value; changed = true; }
  return changed;
}

function setSaveState(root, text, bad = false) {
  const el = root && root.querySelector('#save-state');
  if (!el) return;
  el.textContent = text;
  el.style.color = bad ? 'var(--rose)' : '';
}

/** 输入即记脏，停手 1.2 秒后自动保存（0.4.41 修：此前未保存的修改切页即丢）。 */
function noteInput(root) {
  if (!S.edit || !syncFromDom(root)) return;
  S.dirty = true;
  saveSeq += 1;
  setSaveState(root, '有未保存的修改…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveEdits(root).catch(() => { /* 失败原因已写在编辑区状态里 */ }); }, 1200);
}

/** 把内存里的修改写到服务端。进行中又有新输入不算存完，防抖会再存一次。 */
function saveEdits(root = null) {
  if (saving) return saving;
  if (!S.detail || !S.dirty) return Promise.resolve();
  const id = S.detail.id;
  const seq = saveSeq;
  const payload = { title: String(S.detail.title || '').trim(), content_md: S.detail.content_md || '' };
  if (!payload.title) {
    setSaveState(root, '标题是空的，暂不能保存', true);
    return Promise.reject(new Error('标题不能为空'));
  }
  saving = (async () => {
    const saved = await api.patch('/articles/' + id, payload);
    if (saveSeq === seq) S.dirty = false;
    const idx = S.items.findIndex(a => a.id === id);
    if (idx >= 0) S.items[idx] = { ...S.items[idx], title: saved.title };
    const rowTitle = root && root.querySelector(`.draft[data-id="${id}"] .draft-title`);
    if (rowTitle) rowTitle.textContent = saved.title;
    setSaveState(root, S.dirty ? '还有新的修改没保存…' : `已自动保存 ${new Date().toTimeString().slice(0, 8)}`);
    return saved;
  })().catch(err => {
    setSaveState(root, `保存失败：${err.message}（点「保存」重试）`, true);
    throw err;
  }).finally(() => { saving = null; });
  return saving;
}

/** 做别的操作之前先把修改存掉；存不住就停在编辑区，返回 false。 */
async function flushEdits(root) {
  if (!S.dirty) return true;
  clearTimeout(saveTimer);
  try { await saveEdits(root); return true; }
  catch (err) { toast(`这篇还有修改没保存成功：${err.message}`, 'err'); return false; }
}

// 切到别的视图时编辑区已经不在页面上了：保存读的是内存里的内容，照常发出
window.addEventListener('hashchange', () => { if (S.dirty) saveEdits().catch(() => {}); });
// 关页或刷新前还有没存下的修改：让浏览器弹一次确认
window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

function visibleItems() {
  const rank = s => (s === 'draft' ? 0 : s === 'scheduled' ? 1 : 2);
  return S.items
    .filter(a => S.platform === 'all' || a.platform === S.platform)
    .slice()
    .sort((a, b) => rank(a.status) - rank(b.status) || String(b.published_at || '').localeCompare(String(a.published_at || '')) || b.id - a.id);
}

function draftRow(a) {
  return `<button class="draft ${S.detail && a.id === S.detail.id ? 'active' : ''}" data-id="${a.id}">
    <div class="body">
      <div class="draft-title">${esc(a.title)}</div>
      <div class="draft-meta">
        <span class="plat-badge ${a.platform === 'xiaohongshu' ? 'xhs' : 'wx'}">${platformLabel(a.platform)}</span>
        ${badge(statusLabel(a.status), statusTone(a.status))}
        <span>${esc(shortDate(a.published_at))}</span>
      </div>
      <small>${a.reads != null ? '阅读 ' + fmt(a.reads) : '暂无指标'}</small>
    </div>
  </button>`;
}

function readerHtml(d, html) {
  const isXhs = d.platform === 'xiaohongshu';
  return `<div class="reader-wrap"><div class="reader ${isXhs ? 'xhs-reader' : ''}">
    ${d.cover_path ? `<img class="reader-cover" src="${esc(d.cover_path)}" alt="">` : ''}
    <div class="pv-body">${html || '<p class="muted">正文为空，切到编辑写点什么。</p>'}</div>
  </div></div>`;
}

function mainHtml() {
  const d = S.detail;
  if (!d) return `<div class="workbench-main">${empty('左侧还没有稿件。点「新建稿件」开始。')}</div>`;
  const canEdit = d.status === 'draft' || d.status === 'scheduled';
  const bodyLen = String(d.content_md || '').replace(/^#.*$/m, '').replace(/\s+/g, '').length;
  const isBlank = canEdit && bodyLen < 80;
  const titleRow = `<div class="editor-head">
    <div>
      <div class="toolbar-left" style="margin-bottom:6px">
        <span class="plat-badge ${d.platform === 'xiaohongshu' ? 'xhs' : 'wx'}">${platformLabel(d.platform)}</span>
        ${badge(statusLabel(d.status), statusTone(d.status))}
        <span class="view-note">${esc(d.published_at || '未登记发布日期')} · ${d.reads != null ? '阅读 ' + fmt(d.reads) : '暂无指标'}</span>
      </div>
      ${canEdit && S.edit
        ? `<input class="editor-title" id="ed-title" value="${esc(d.title)}" placeholder="标题">`
        : `<div class="reader-title">${esc(d.title)}</div>`}
    </div>
    <div class="toolbar-right">
      ${canEdit ? `<div class="seg"><button class="${!S.edit ? 'active' : ''}" data-mode="preview">预览</button><button class="${S.edit ? 'active' : ''}" data-mode="edit">编辑</button></div>` : ''}
      ${canEdit && S.edit ? `<button class="btn btn-primary btn-sm" id="save">保存</button>` : ''}
      ${canEdit ? `<button class="btn btn-sm" id="publish">发布登记</button>` : ''}
      ${canEdit ? `<button class="btn btn-sm" id="del-article" style="color:var(--rose)">删除</button>` : ''}
    </div>
  </div>`;

  const pushed = d.wechat_drafts && d.wechat_drafts.length;
  const flowBar = canEdit ? `<div class="flow-bar">
    <span class="flow-tag">成稿流水线</span>
    <button class="btn btn-primary btn-sm" id="one-click">一键成稿</button>
    <button class="btn btn-sm" id="gen-draft">写正文</button>
    <button class="btn btn-sm" id="gen-cover">生成封面</button>
    <button class="btn btn-sm" id="push-draft">推草稿箱</button>
    <span class="flow-state">${d.cover_path ? '封面已生成' : '封面待生成'} · ${pushed ? '草稿箱已推送' : '草稿箱未推送'}</span>
  </div>` : '';

  const body = canEdit && S.edit
    ? `<textarea class="md-area" id="ed-md" placeholder="# 标题&#10;&#10;正文支持 Markdown，图片用 ![](/media/...)">${esc(d.content_md || '')}</textarea>
       <div class="editor-foot"><span id="save-state" class="view-note">${S.dirty ? '有未保存的修改…' : '修改会自动保存'}</span>
       <button class="btn btn-sm" id="preview-now">刷新预览</button></div>`
    : readerHtml(d, S.previewHtml || d.html);

  return `<div class="workbench-main">${titleRow}${flowBar}${body}</div>`;
}

function paint(root) {
  const list = visibleItems();
  root.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-left">
        <div class="seg">
          <button class="${S.platform === 'all' ? 'active' : ''}" data-platform="all">全部</button>
          <button class="${S.platform === 'wechat' ? 'active' : ''}" data-platform="wechat">公众号</button>
          <button class="${S.platform === 'xiaohongshu' ? 'active' : ''}" data-platform="xiaohongshu">小红书</button>
        </div>
        <span class="view-note">${list.length} 篇 · ${list.filter(a => a.status === 'draft').length} 篇草稿</span>
      </div>
      <div class="toolbar-right"><button class="btn btn-primary btn-sm" id="new-draft">新建稿件</button></div>
    </div>
    <div class="workbench">
      <aside class="workbench-side">
        <div class="side-h"><b>稿件</b><span class="view-note">${list.length} 篇</span></div>
        <div class="draft-list">${list.length ? list.map(draftRow).join('') : empty('该平台暂无稿件')}</div>
      </aside>
      ${mainHtml()}
    </div>`;
  bind(root);
}

async function openArticle(id, root) {
  S.detail = await api.get('/articles/' + id);
  S.edit = S.detail.status === 'draft';
  S.previewHtml = '';
  paint(root);
}

function bind(root) {
  root.querySelectorAll('.draft').forEach(el => el.addEventListener('click', async () => {
    // 这一篇还有没存下的修改：先存再切，存不住就留在编辑区
    if (!(await flushEdits(root))) return;
    openArticle(el.dataset.id, root);
  }));
  root.querySelectorAll('[data-platform]').forEach(el => el.addEventListener('click', () => {
    S.platform = el.dataset.platform; paint(root);
  }));
  root.querySelector('#ed-title')?.addEventListener('input', () => noteInput(root));
  root.querySelector('#ed-md')?.addEventListener('input', () => noteInput(root));
  root.querySelectorAll('[data-mode]').forEach(el => el.addEventListener('click', async () => {
    if (el.dataset.mode === 'edit' && S.edit) return;
    if (el.dataset.mode === 'preview' && S.edit) {
      noteInput(root);
      const md = S.detail.content_md;
      saveEdits(root).catch(() => {});
      try {
        const r = await api.post('/render', previewPayload(md));
        S.previewHtml = r.html;
      } catch { S.previewHtml = ''; }
      S.edit = false;
    } else {
      S.edit = true;
    }
    paint(root);
  }));
  const previewNow = root.querySelector('#preview-now');
  if (previewNow) previewNow.addEventListener('click', async () => {
    noteInput(root);
    const md = S.detail.content_md;
    saveEdits(root).catch(() => {});
    const r = await api.post('/render', previewPayload(md));
    S.previewHtml = r.html;
    S.edit = false;
    paint(root);
  });
  const refresh = async () => {
    const fresh = await api.get(`/articles/${S.detail.id}`);
    S.detail = fresh;
    S.previewHtml = fresh.html || '';
    S.edit = false;
    const idx = S.items.findIndex(a => a.id === fresh.id);
    if (idx >= 0) S.items[idx] = { ...S.items[idx], title: fresh.title, cover_path: fresh.cover_path };
    paint(root);
  };

  const oneClick = root.querySelector('#one-click');
  if (oneClick) oneClick.addEventListener('click', () => {
    const d = S.detail;
    const stepRows = [
      ['draft', '生成正文', '按稿件标题写回这篇'],
      ['cover', '生成封面', '出图并写回稿件封面'],
      ['push', '推送草稿箱', '上传封面与正文，写入公众号后台'],
      ['metrics', '拉取运营数据', '刷新阅读 / 分享 / 关注']
    ].map(([k, n, h]) => `<label class="checkline"><input type="checkbox" data-step="${k}" checked><span><b>${n}</b><span class="view-note"> · ${h}</span></span></label>`).join('');
    openModal({
      title: '一键成稿',
      sub: '按顺序执行。推草稿箱只是把内容存到公众号后台，不会群发，也不会改动已发布文章。',
      okText: '开始执行',
      width: 580,
      body: `<div class="view-note" style="margin-bottom:6px">本次要跑的步骤</div>
        <div class="gate-list">${stepRows}</div>
        <div class="field" style="margin-top:12px"><label>写作补充要求（可选）</label><input type="text" id="p-task" placeholder="例如：结合最近的 AI 编程工具动态"></div>
        <div class="field"><label>封面提示词（可选）</label><input type="text" id="p-cover" placeholder="留空按标题自动构造"></div>
        <div class="field"><label>数据同步范围</label><select id="p-mode"><option value="recent">最近 7 天</option><option value="missing">补历史缺口</option></select></div>`,
      onOk: async (wrap) => {
        const steps = [...wrap.querySelectorAll('[data-step]')].filter(x => x.checked).map(x => x.dataset.step);
        if (!steps.length) { toast('至少选一个步骤', 'err'); return false; }
        if (!(await flushEdits(root))) return false;
        await runPipeline({
          article_id: d.id,
          steps,
          options: {
            task: wrap.querySelector('#p-task').value.trim(),
            cover_prompt: wrap.querySelector('#p-cover').value.trim(),
            metrics_mode: wrap.querySelector('#p-mode').value
          },
          onDone: async () => { await refresh(); toast('成稿流水线已结束'); }
        });
      }
    });
  });

  const genCover = root.querySelector('#gen-cover');
  if (genCover) genCover.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '出图中…';
    try {
      const r = await api.post('/covers/generate', { article_id: S.detail.id });
      await refresh();
      toast(`${r.label} 封面已生成`);
    } catch (err) { toast(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = '生成封面'; }
  });

  const pushDraft = root.querySelector('#push-draft');
  if (pushDraft) pushDraft.addEventListener('click', () => {
    const d = S.detail;
    openModal({
      title: '推送到公众号草稿箱',
      sub: '会把封面上传为公众号永久素材，正文里的本地图片转成微信域名，然后写入草稿箱。不会群发。',
      okText: '确认推送',
      width: 560,
      body: `${d.cover_path
        ? `<img class="pipe-cover" src="${esc(d.cover_path)}" alt="封面">`
        : '<div class="run-fail">这篇还没有封面，先点「生成封面」。</div>'}
        <div class="view-note">已推送过的稿件会更新同一条草稿，不会重复新建。</div>
        <div id="push-err" class="run-fail" style="display:none;margin-top:10px"></div>`,
      onOk: async (wrap) => {
        if (!(await flushEdits(root))) return false;
        try {
          await api.post('/wechat/push-draft', { article_id: d.id });
          await refresh();
          toast('已推送到公众号草稿箱，到后台草稿箱里预览并手工发布');
        } catch (err) {
          const box = wrap.querySelector('#push-err');
          box.textContent = err.message;
          box.style.display = 'block';
          toast('推送失败，请看弹层里的说明', 'err');
          return false;
        }
      }
    });
  });

  const genDraft = root.querySelector('#gen-draft');
  if (genDraft) genDraft.addEventListener('click', async () => {
    const d = S.detail;
    if (!(await flushEdits(root))) return;
    runTask({
      skill: 'draft',
      task: `为稿件 #${d.id}「${d.title}」写一篇公众号初稿。调用 save_draft 时必须传 article_id=${d.id} 写回这篇，不要新建稿件。角度参考：${d.summary || '按标题自行判断'}。`,
      onDone: async () => {
        try {
          const fresh = await api.get(`/articles/${d.id}`);
          S.detail = fresh;
          S.previewHtml = fresh.html || '';
          S.edit = false;
          paint(root);
          toast('初稿已写入，切到预览或编辑查看');
        } catch (err) { toast(err.message, 'err'); }
      }
    });
  });

  const save = root.querySelector('#save');
  if (save) save.addEventListener('click', async () => {
    clearTimeout(saveTimer);
    noteInput(root);
    try {
      await saveEdits(root);
      toast(S.dirty ? '已保存；之后的修改会继续自动保存' : '已保存');
      if (!S.dirty) {
        const fresh = await api.get('/articles/' + S.detail.id);
        S.detail = fresh;
        const idx = S.items.findIndex(a => a.id === fresh.id);
        if (idx >= 0) S.items[idx] = { ...S.items[idx], title: fresh.title };
        S.edit = false; S.previewHtml = fresh.html || '';
        paint(root);
      }
    } catch (err) { toast(err.message, 'err'); }
  });
  const delBtn = root.querySelector('#del-article');
  if (delBtn) delBtn.addEventListener('click', () => {
    openModal({
      title: '删除这篇稿件？',
      sub: '删除 = 物理移除、不可恢复（含封面历史与草稿推送记录）。已发布稿件服务端会拒绝。',
      okText: '确认删除',
      onOk: async () => {
        await api.del('/articles/' + S.detail.id);
        toast('已删除');
        const res = await api.get('/articles?limit=500');
        S.items = res.items;
        const first = S.items.find(a => a.status === 'draft') || S.items[0];
        S.detail = first ? await api.get('/articles/' + first.id) : null;
        S.edit = !!(S.detail && S.detail.status === 'draft');
        S.previewHtml = '';
        if (S.ctx) S.ctx.setContext(`${res.total} 篇稿件 · ${S.items.filter(a => a.status === 'draft').length} 篇草稿`);
        paint(root);
      }
    });
  });
  const pub = root.querySelector('#publish');
  if (pub) pub.addEventListener('click', async () => {
    const d = S.detail;
    if (!(await flushEdits(root))) return;
    let gate;
    try { gate = await api.get(`/gate/check/${d.id}`); }
    catch (err) { toast(err.message, 'err'); return; }
    const tone = s => s === 'pass' ? 'b-green' : s === 'fail' ? 'b-rose' : 'b-amber';
    const label = s => s === 'pass' ? '通过' : s === 'fail' ? '未通过' : '需确认';
    // 平台判定通过的脚本项不用勾；没通过的改完再来；需确认的项与人工项逐项勾
    const line = c => `<label class="checkline"><input type="checkbox" data-confirm="${c.key}" ${(c.status === 'pass' || c.status === 'fail') ? 'disabled' : ''}><span><b>${esc(c.name)}</b> ${badge(label(c.status), tone(c.status))}<span class="view-note"> · ${esc(c.detail || c.hint)}</span></span></label>`;
    const auto = gate.items.filter(c => c.mode === 'auto');
    const manual = gate.items.filter(c => c.mode !== 'auto');
    const d0 = new Date();
    const today = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
    const modal = openModal({
      title: '登记发布',
      sub: gate.failing.length
        ? `有 ${gate.failing.length} 项脚本检查没通过，先改稿再来。发布动作仍在公众号后台手工完成，这里只登记结果。`
        : '脚本检查由平台判定；需确认的项和人工项勾齐后才能登记。发布动作在公众号后台手工完成，这里只登记结果。',
      okText: '登记为已发布',
      width: 660,
      body: `<div class="view-note" style="margin-bottom:8px">脚本检查（平台已判定）</div>
        <div class="gate-list">${auto.map(line).join('')}</div>
        <div class="view-note" style="margin:12px 0 4px">人工确认</div>
        <div class="gate-list">${manual.map(line).join('')}</div>
        <div class="field" style="margin-top:10px"><label>发布日期</label><input type="date" id="p-date" value="${today}"></div>
        <div class="field"><label>文章链接（可选）</label><input type="text" id="p-url" placeholder="https://mp.weixin.qq.com/s/..."></div>`,
      onOk: async (wrap) => {
        const need = new Set(gate.needConfirm);
        const done = [...wrap.querySelectorAll('[data-confirm]')].filter(x => x.checked).map(x => x.dataset.confirm);
        const missing = [...need].filter(k => !done.includes(k));
        if (missing.length) { toast(`还有 ${missing.length} 项没确认`, 'err'); return false; }
        const updated = await api.post(`/articles/${d.id}/publish`, {
          manual_confirmed: done,
          published_at: wrap.querySelector('#p-date').value,
          url: wrap.querySelector('#p-url').value.trim()
        });
        S.detail = updated; S.edit = false; S.previewHtml = '';
        const idx = S.items.findIndex(a => a.id === updated.id);
        if (idx >= 0) S.items[idx] = { ...S.items[idx], status: 'published', published_at: updated.published_at };
        toast('已登记发布');
        paint(root);
      }
    });
    if (gate.failing.length) {
      const ok = modal.wrap.querySelector('[data-ok]');
      if (ok) ok.disabled = true;
    }
  });
  const newDraft = root.querySelector('#new-draft');
  if (newDraft) newDraft.addEventListener('click', async () => {
    const ts = new Date().toTimeString().slice(0, 5).replace(':', '');
    try {
      const a = await api.post('/articles', {
        title: `未命名稿件 ${ts}`,
        platform: S.platform === 'xiaohongshu' ? 'xiaohongshu' : 'wechat',
        content_md: '## 开头\n\n先写一句判断。\n'
      });
      toast('已创建草稿');
      // 列表同步：新草稿立即出现在左侧，顶部计数一并更新
      const res = await api.get('/articles?limit=500');
      S.items = res.items;
      if (S.ctx) S.ctx.setContext(`${res.total} 篇稿件 · ${S.items.filter(x => x.status === 'draft').length} 篇草稿`);
      await openArticle(a.id, root);
    } catch (err) { toast(err.message, 'err'); }
  });
}

export async function render(root, params, ctx) {
  S.ctx = ctx;
  const [res, cfg] = await Promise.all([api.get('/articles?limit=500'), api.get('/sources')]);
  S.items = res.items;
  S.gate = cfg.gate || { checks: [], manual: [] };
  ctx.setContext(`${res.total} 篇稿件 · ${S.items.filter(a => a.status === 'draft').length} 篇草稿`);
  const id = params.get('id');
  const first = S.items.find(a => a.status === 'draft') || S.items[0];
  let target = id || (first && first.id);
  if (target) {
    try {
      S.detail = await api.get('/articles/' + target);
    } catch {
      // 目标稿件已不存在（如刚删除后刷新）：回退到列表第一篇，避免整页报错
      target = first && first.id;
      S.detail = target ? await api.get('/articles/' + target) : null;
    }
    S.edit = !!(S.detail && S.detail.status === 'draft');
    S.previewHtml = '';
  } else {
    S.detail = null; S.edit = false;
  }
  paint(root);
}
