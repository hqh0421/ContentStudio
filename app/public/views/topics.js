import { api } from '../api.js';
import { esc, fmt } from '../format.js';
import { card, badge, empty, srcTile, openModal, toast, pager, bindPager } from '../ui.js';
import { runTask } from '../agentui.js';

const state = { tab: 'pool', section: 'all', sourceCat: 'all', page: 1 };
const TOPIC_PAGE = 12;

function topicTone(s) {
  return s === 'adopted' ? 'b-green' : s === 'rejected' ? 'b-rose' : 'b-amber';
}
function topicLabel(s) {
  return s === 'adopted' ? '已采纳' : s === 'rejected' ? '已弃用' : '待拍板';
}
function sourceTone(s) {
  if (s === '已导入' || s === '已接入') return 'b-green';
  if (s.startsWith('需') || s === '限流') return 'b-amber';
  return 'b-neutral';
}

/** 打开免费情报源检索弹层：输入关键词，实时拉 HN + RSS 的真实信号。 */
async function openIntelSearch() {
  const modal = openModal({
    title: '检索情报源',
    sub: 'Hacker News + 少数派 / OpenAI / Google AI / The Verge RSS · 免费公开源 · 只作选题信号',
    body: `
      <div style="display:flex;gap:8px;margin-bottom:14px">
        <input id="intel-kw" class="input" placeholder="关键词，如「AI agent 成本」；留空取最新" style="flex:1" autocomplete="off" />
        <button class="btn" id="intel-go">检索</button>
      </div>
      <div id="intel-out"><div class="muted">输入关键词后点检索，或留空看各源最新动态。</div></div>`,
    okText: '关闭', cancelText: '', width: 720
  });
  const out = modal.wrap.querySelector('#intel-out');
  const run = async () => {
    const kw = modal.wrap.querySelector('#intel-kw').value.trim();
    out.innerHTML = '<div class="muted">检索中…</div>';
    try {
      const q = new URLSearchParams();
      if (kw) q.set('keyword', kw);
      q.set('limit', '6');
      const r = await api.get('/intel/search?' + q.toString());
      const blocks = (r.sources || []).map(s => {
        if (!s.ok) return `<div class="notice" style="margin:8px 0">${esc(s.name)}：暂不可用（${esc(s.error || '无结果')}）</div>`;
        if (!s.items.length) return `<div class="muted" style="margin:8px 0">${esc(s.name)}：无匹配</div>`;
        return `<div style="margin:12px 0 4px"><b style="font-size:12px">${esc(s.name)}</b> <span class="muted">· ${s.count} 条</span></div>
          ${s.items.map(i => `<div style="padding:6px 0;border-bottom:1px solid var(--line)">
            <a href="${esc(i.url)}" target="_blank" rel="noopener" style="font-size:12.5px">${esc(i.title)}</a>
            ${i.publishedAt ? `<div class="muted" style="font-size:11px">${esc(i.publishedAt).slice(0, 22)}${i.score != null ? ' · ' + i.score + ' 分' : ''}</div>` : ''}
            ${i.summary ? `<div class="muted" style="font-size:11.5px;margin-top:2px">${esc(i.summary).slice(0, 120)}</div>` : ''}
          </div>`).join('')}`;
      }).join('');
      out.innerHTML = `<div class="muted" style="margin-bottom:6px">${r.ok_count}/${r.source_count} 个源可用 · 共 ${r.total} 条 · ${esc(r.fetched_at)} · <b style="color:var(--rose)">只作选题信号，写进正文须另核事实</b></div>${blocks || '<div class="muted">没有结果</div>'}`;
    } catch (e) {
      out.innerHTML = `<div class="notice">检索失败：${esc(e.message)}</div>`;
    }
  };
  modal.wrap.querySelector('#intel-go').addEventListener('click', run);
  modal.wrap.querySelector('#intel-kw').addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  setTimeout(() => modal.wrap.querySelector('#intel-kw')?.focus(), 50);
}

async function startDraft(topic) {
  try {
    const article = await api.post('/articles', {
      title: topic.title,
      platform: 'wechat',
      content_md: `# ${topic.title}\n\n`,
      summary: topic.angle || '',
      type: '选题转化',
      topic: topic.title
    });
    toast('已创建草稿');
    location.hash = `#/create?id=${article.id}`;
  } catch (err) {
    toast(err.message, 'err');
  }
}

export async function render(root, params, ctx) {
  const [res, cfg] = await Promise.all([api.get('/topics'), api.get('/sources')]);
  const topics = res.items;
  ctx.setContext(`${topics.filter(t => t.status === 'undecided').length} 张待拍板 · ${cfg.imported.articles} 篇素材`);

  const sections = cfg.sections;
  const pending = topics.filter(t => t.status === 'undecided').length;

  const tabs = `<div class="tabs">
    ${[['pool', '选题库'], ['sources', '数据源'], ['accounts', '对标账号']].map(([k, v]) =>
      `<button class="tab ${state.tab === k ? 'active' : ''}" data-tab="${k}">${v}</button>`).join('')}
  </div>`;

  let body = '';
  if (state.tab === 'pool') {
    const filtered = topics.filter(t => state.section === 'all' || t.section === state.section);
    const cur = sections.find(s => s.code === state.section);
    const totalPages = Math.max(1, Math.ceil(filtered.length / TOPIC_PAGE));
    state.page = Math.min(Math.max(1, state.page), totalPages);
    const pageItems = filtered.slice((state.page - 1) * TOPIC_PAGE, state.page * TOPIC_PAGE);
    body = `
      <div class="toolbar">
        <div class="toolbar-left">
          <div class="tabs" style="margin:0;border:0">
            <button class="tab ${state.section === 'all' ? 'active' : ''}" data-section="all">全部</button>
            ${sections.map(s => `<button class="tab ${state.section === s.code ? 'active' : ''}" data-section="${s.code}">${s.code} · ${esc(s.name)}</button>`).join('')}
          </div>
        </div>
        <div class="toolbar-right"><button class="btn btn-sm" id="new-topic">新增选题</button></div>
      </div>
      <div class="view-note" style="margin-bottom:14px">${esc(cur ? cur.rule : `六分区按状态流转 · 待拍板 ${pending} 张`)} · 共 ${filtered.length} 张</div>
      <div class="topic-grid">
        ${pageItems.length ? pageItems.map(t => `
          <div class="topic-card ${t.status === 'adopted' ? 'done' : ''}">
            <div class="topic-head"><span class="topic-letter">${esc(t.section)}</span><div class="topic-title">${esc(t.title)}</div></div>
            <div class="topic-meta">${esc(t.angle || '手动录入')}</div>
            ${t.dup_published ? `<div class="topic-meta" style="color:var(--amber)">⚠ 该题已发表${t.dup_published.published_at ? ` · ${esc(String(t.dup_published.published_at).slice(0, 10))}` : ''}${t.dup_published.reads != null ? ` · 阅读 ${fmt(t.dup_published.reads)}` : ''} · <a href="#/create?id=${t.dup_published.article_id}" style="color:inherit">看原文</a></div>` : ''}
            <div class="topic-refs">
              ${t.article_title ? `<a class="src-inline" href="#/create?id=${t.source_article_id}" style="color:inherit">${esc(t.article_title.slice(0, 22))}${t.article_title.length > 22 ? '…' : ''}</a>` : '<span class="muted">无来源文章</span>'}
              ${(t.refs || []).filter(x => x && x.type === 'sample').map(x => `
                <div class="src-inline" style="font-size:11px"><span class="muted">参照样本</span> <a href="#/assets?tab=discover" style="color:inherit">${esc(String(x.title || ('#' + x.sample_id)).slice(0, 20))}</a></div>`).join('')}
            </div>
            <div class="topic-foot">
              <span class="dims">${(t.five_dim || []).map(v => `<i style="opacity:${(0.16 + v * 0.168).toFixed(2)}"></i>`).join('')}<span>${(t.five_dim || []).join('/')}</span></span>
              <span class="btn-row">${badge(topicLabel(t.status), topicTone(t.status))}
                ${t.status === 'undecided' ? `<button class="btn btn-sm" data-adopt="${t.id}">拍板</button><button class="btn btn-sm" data-reject="${t.id}">弃用</button>` : ''}
                ${t.status === 'adopted' ? `<button class="btn btn-sm" data-draft="${t.id}">开始创作</button>` : ''}
                ${t.status === 'rejected' ? `<button class="btn btn-sm" data-restore="${t.id}">恢复</button>` : ''}
                <button class="btn btn-sm" data-del-topic="${t.id}" title="物理删除，不可恢复">删除</button>
              </span>
            </div>
            <div class="hr-text">${esc(t.risk || '')}</div>
          </div>`).join('') : empty('该分区暂无选题')}
      </div>
      ${pager(state.page, totalPages, 'topics-pool')}`;
  }

  if (state.tab === 'sources') {
    const counts = {};
    cfg.sources.forEach(s => { counts[s.category] = (counts[s.category] || 0) + 1; });
    const list = cfg.sources.filter(s => state.sourceCat === 'all' || s.category === state.sourceCat);
    const imported = cfg.sources.filter(s => s.status === '已导入').length;
    body = `
      <div class="chips" style="margin-bottom:14px">
        <button class="chip ${state.sourceCat === 'all' ? 'active' : ''}" data-cat="all">全部<span class="n">${cfg.sources.length}</span></button>
        ${Object.keys(counts).map(c => `<button class="chip ${state.sourceCat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}<span class="n">${counts[c]}</span></button>`).join('')}
      </div>
      <div class="card" style="padding:16px 20px;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap">
        <div>
          <div style="font-weight:700;font-size:14px;margin-bottom:3px">检索情报源 · 选题找壳</div>
          <div class="muted" style="font-size:12px">Hacker News + 4 个行业 RSS，免鉴权实时检索；对话里让 AI 用同一批源边聊边找角度</div>
        </div>
        <button class="btn btn-sm" id="intel-search">检索情报源</button>
      </div>
      ${card('数据源', `${list.length} 个 · 已接入/导入 ${cfg.sources.filter(s => s.status === '已接入' || s.status === '已导入').length} 个`, `
        <div class="scroll-x"><table>
          <thead><tr><th>来源</th><th>类别</th><th>接入方式</th><th>更新</th><th>状态</th><th>说明</th></tr></thead>
          <tbody>${list.map(s => `<tr>
            <td><div class="src-inline">${srcTile(s, 'lg')}<span><b>${esc(s.name)}</b></span></div></td>
            <td>${esc(s.category)}</td><td>${esc(s.access)}</td><td>${esc(s.cadence)}</td>
            <td>${badge(s.status, sourceTone(s.status))}</td><td class="muted">${esc(s.note)}</td>
          </tr>`).join('')}</tbody>
        </table></div>`, `<span class="muted">${cfg.imported.withContent} 篇有全文 · ${cfg.imported.withMetrics} 篇有指标</span>`)}`;
  }

  if (state.tab === 'accounts') {
    body = `<div class="grid g3">${cfg.accountTypes.map(t => card(esc(t.label), '', `
      <div class="view-note">${esc(t.why)}</div>
      <div class="empty-state" style="padding:18px 0 4px">尚未配置账号</div>`)).join('')}</div>
      <div class="view-note" style="margin-top:12px">对标账号需要你提供账号名与监测范围；MVP 先保留类型位，不虚构账号数据。</div>`;
  }

  root.innerHTML = `
    <div class="card" style="padding:18px 22px;margin-bottom:16px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
        <div>
          <div class="section-title" style="margin:0 0 4px">选题库 · A–F</div>
          <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <b style="font-size:20px;letter-spacing:-.03em">${topics.length} 张选题</b>
            <span class="muted">${pending} 张待拍板 · ${topics.filter(t => t.status === 'adopted').length} 张已采纳</span>
            <button class="btn btn-primary btn-sm" id="gen-topic">生成选题</button>
          </div>
        </div>
        <div class="view-note">按方法论生成，或手动新增</div>
      </div>
    </div>
    ${tabs}
    ${body}`;

  root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => { state.tab = el.dataset.tab; render(root, params, ctx); }));
  root.querySelectorAll('[data-section]').forEach(el => el.addEventListener('click', () => { state.section = el.dataset.section; state.page = 1; render(root, params, ctx); }));
  bindPager(root, 'topics-pool', p => { state.page = p; render(root, params, ctx); });
  root.querySelectorAll('[data-cat]').forEach(el => el.addEventListener('click', () => { state.sourceCat = el.dataset.cat; render(root, params, ctx); }));
  root.querySelector('#intel-search')?.addEventListener('click', openIntelSearch);
  root.querySelectorAll('[data-adopt]').forEach(el => el.addEventListener('click', async () => {
    const t = topics.find(x => String(x.id) === el.dataset.adopt);
    const doAdopt = async () => {
      await api.patch('/topics/' + el.dataset.adopt, { status: 'adopted' });
      toast('已拍板'); render(root, params, ctx);
    };
    if (t?.dup_published) {
      const d = t.dup_published;
      const modal = openModal({
        title: '该题已发表过，确认按复盘拍板？',
        sub: `与已发文章《${d.title}》同题（${String(d.published_at || '').slice(0, 10)} 发表${d.reads != null ? ` · 阅读 ${fmt(d.reads)}` : ''}）。拍板 = 按复盘创作，写稿前须换壳避免同质化。`,
        okText: '按复盘拍板', cancelText: '取消',
        onOk: doAdopt
      });
    } else {
      await doAdopt();
    }
  }));
  root.querySelectorAll('[data-reject]').forEach(el => el.addEventListener('click', async () => {
    await api.patch('/topics/' + el.dataset.reject, { status: 'rejected' });
    toast('已弃用'); render(root, params, ctx);
  }));
  root.querySelectorAll('[data-restore]').forEach(el => el.addEventListener('click', async () => {
    await api.patch('/topics/' + el.dataset.restore, { status: 'undecided' });
    toast('已恢复'); render(root, params, ctx);
  }));
  root.querySelectorAll('[data-del-topic]').forEach(el => el.addEventListener('click', () => {
    const t = topics.find(x => String(x.id) === el.dataset.delTopic);
    const modal = openModal({
      title: '删除这张选题？',
      sub: '删除 = 物理移除、不可恢复（与「弃用」不同：弃用保留记录、可随时恢复）。删除后不再出现在任何分区。',
      okText: '确认删除',
      onOk: async () => {
        await api.del('/topics/' + el.dataset.delTopic);
        toast('已删除'); render(root, params, ctx);
      }
    });
  }));
  root.querySelectorAll('[data-draft]').forEach(el => el.addEventListener('click', () => {
    const t = topics.find(x => String(x.id) === el.dataset.draft);
    if (t) startDraft(t);
  }));
  const genBtn = root.querySelector('#gen-topic');
  if (genBtn) genBtn.addEventListener('click', () => {
    runTask({
      skill: 'topic',
      task: '按 wx-topic-scout 方法论，先读本账号已发文章与表现数据，再结合当前热点，产出 3 张可直接开写的选题卡，写入选题库等待拍板。',
      onDone: () => render(root, params, ctx)
    });
  });

  const newBtn = root.querySelector('#new-topic');
  if (newBtn) newBtn.addEventListener('click', () => {
    const opts = sections.map(s => `<option value="${s.code}">${s.code} · ${esc(s.name)}</option>`).join('');
    const modal = openModal({
      title: '新增选题',
      sub: '先记下来，状态为待拍板；拍板后再进创作。',
      okText: '创建',
      body: `<div class="field"><label>标题</label><input type="text" id="t-title" placeholder="一句话说清这篇要回答什么"></div>
        <div class="field"><label>分区</label><select id="t-section">${opts}</select></div>
        <div class="field"><label>角度</label><input type="text" id="t-angle" placeholder="钩子 / 借壳 / 目标受众"></div>
        <div class="field"><label>风险</label><input type="text" id="t-risk" placeholder="同质化、口径、受众面"></div>`,
      onOk: async (wrap) => {
        const title = wrap.querySelector('#t-title').value.trim();
        if (!title) { toast('标题不能为空', 'err'); return false; }
        await api.post('/topics', {
          title, section: wrap.querySelector('#t-section').value,
          angle: wrap.querySelector('#t-angle').value.trim(),
          risk: wrap.querySelector('#t-risk').value.trim()
        });
        toast('选题已创建');
        render(root, params, ctx);
      }
    });
    setTimeout(() => modal.wrap.querySelector('#t-title')?.focus(), 50);
  });
}
