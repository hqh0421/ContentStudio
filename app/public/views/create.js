import { api } from '../api.js';
import { esc, fmt, shortDate, statusLabel, statusTone, platformLabel } from '../format.js';
import { badge, openModal, toast, empty } from '../ui.js';
import { runTask } from '../agentui.js';

const S = { items: [], detail: null, edit: false, platform: 'all', previewHtml: '', gate: { checks: [], manual: [] } };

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
      ${isBlank ? `<button class="btn btn-sm" id="gen-draft">写初稿</button>` : ''}
      ${canEdit && S.edit ? `<button class="btn btn-primary btn-sm" id="save">保存</button>` : ''}
      ${canEdit ? `<button class="btn btn-sm" id="publish">发布登记</button>` : ''}
    </div>
  </div>`;

  const body = canEdit && S.edit
    ? `<textarea class="md-area" id="ed-md" placeholder="# 标题&#10;&#10;正文支持 Markdown，图片用 ![](/media/...)">${esc(d.content_md || '')}</textarea>
       <div class="editor-foot"><span class="view-note">Markdown · 图片沿用 /media 路径 · 保存后可在预览里看排版</span>
       <button class="btn btn-sm" id="preview-now">刷新预览</button></div>`
    : readerHtml(d, S.previewHtml || d.html);

  return `<div class="workbench-main">${titleRow}${body}</div>`;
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
  root.querySelectorAll('.draft').forEach(el => el.addEventListener('click', () => openArticle(el.dataset.id, root)));
  root.querySelectorAll('[data-platform]').forEach(el => el.addEventListener('click', () => {
    S.platform = el.dataset.platform; paint(root);
  }));
  root.querySelectorAll('[data-mode]').forEach(el => el.addEventListener('click', async () => {
    if (el.dataset.mode === 'edit' && S.edit) return;
    if (el.dataset.mode === 'preview' && S.edit) {
      const title = root.querySelector('#ed-title')?.value ?? S.detail.title;
      const md = root.querySelector('#ed-md')?.value ?? S.detail.content_md;
      S.detail.title = title;
      S.detail.content_md = md;
      try {
        const r = await api.post('/render', { markdown: md });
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
    const md = root.querySelector('#ed-md').value;
    const r = await api.post('/render', { markdown: md });
    S.previewHtml = r.html;
    S.edit = false;
    paint(root);
  });
  const genDraft = root.querySelector('#gen-draft');
  if (genDraft) genDraft.addEventListener('click', () => {
    const d = S.detail;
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
    const title = root.querySelector('#ed-title').value.trim();
    const md = root.querySelector('#ed-md').value;
    try {
      S.detail = await api.patch('/articles/' + S.detail.id, { title, content_md: md });
      const idx = S.items.findIndex(a => a.id === S.detail.id);
      if (idx >= 0) S.items[idx] = { ...S.items[idx], title: S.detail.title };
      S.edit = false; S.previewHtml = '';
      toast('已保存');
      paint(root);
    } catch (err) { toast(err.message, 'err'); }
  });
  const pub = root.querySelector('#publish');
  if (pub) pub.addEventListener('click', () => {
    openModal({
      title: '登记发布',
      sub: '发布动作在公众号后台手工完成；这里只登记结果。闸门 10 项与 3 项人工确认全部勾选才可登记。',
      okText: '登记为已发布',
      width: 620,
      body: `<div class="view-note" style="margin-bottom:8px">D-1 脚本检查（逐项确认）</div>
        <div class="gate-list">${S.gate.checks.map((c, i) => `<label class="checkline"><input type="checkbox" data-gate="${i}"><span><b>${esc(c.name)}</b><span class="view-note"> · ${esc(c.hint)}</span></span></label>`).join('')}</div>
        <div class="view-note" style="margin:12px 0 4px">人工确认</div>
        <div class="gate-list">${S.gate.manual.map((m, i) => `<label class="checkline"><input type="checkbox" data-manual="${i}"><span><b>${esc(m.name)}</b><span class="view-note"> · ${esc(m.check)}</span></span></label>`).join('')}</div>
        <div class="field" style="margin-top:10px"><label>发布日期</label><input type="date" id="p-date" value="${new Date().toISOString().slice(0, 10)}"></div>
        <div class="field"><label>文章链接（可选）</label><input type="text" id="p-url" placeholder="https://mp.weixin.qq.com/s/..."></div>`,
      onOk: async (wrap) => {
        const gate = [...wrap.querySelectorAll('[data-gate]')];
        const manual = [...wrap.querySelectorAll('[data-manual]')];
        const missing = gate.filter(x => !x.checked).length + manual.filter(x => !x.checked).length;
        if (missing) { toast(`还有 ${missing} 项未确认`, 'err'); return false; }
        const updated = await api.post(`/articles/${S.detail.id}/publish`, {
          gate_verdict: 'PASS', manual_confirm: true,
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
      await openArticle(a.id, root);
    } catch (err) { toast(err.message, 'err'); }
  });
}

export async function render(root, params, ctx) {
  const [res, cfg] = await Promise.all([api.get('/articles?limit=500'), api.get('/sources')]);
  S.items = res.items;
  S.gate = cfg.gate || { checks: [], manual: [] };
  ctx.setContext(`${res.total} 篇稿件 · ${S.items.filter(a => a.status === 'draft').length} 篇草稿`);
  const id = params.get('id');
  const first = S.items.find(a => a.status === 'draft') || S.items[0];
  const target = id || (first && first.id);
  if (target) {
    S.detail = await api.get('/articles/' + target);
    S.edit = S.detail.status === 'draft';
    S.previewHtml = '';
  } else {
    S.detail = null; S.edit = false;
  }
  paint(root);
}
