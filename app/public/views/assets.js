import { api } from '../api.js';
import { esc, fmt, shortDate } from '../format.js';
import { card, badge, srcTile, empty, openModal, toast } from '../ui.js';
import { dispatchToBrain } from '../agentui.js';

const state = { tab: 'discover', limit: 24, bm: { accountId: 0, group: '' }, dv: { source: '', sort: 'score', track: true } };
const COVER_BATCH = 24;
let samplesPollTimer = null;

function stopSamplePoll() {
  if (samplesPollTimer) { clearTimeout(samplesPollTimer); samplesPollTimer = null; }
}

/* ---------- 爆款样本板块（C1-② 0.4.29）---------- */

function durText(sec) {
  if (!sec && sec !== 0) return '—';
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return m ? `${m}分${s ? s + '秒' : ''}` : `${s}秒`;
}

function cardStatusBadge(cs) {
  if (cs === 'confirmed') return badge('拆解卡已确认', 'b-green');
  if (cs === 'draft') return badge('拆解卡待确认', 'b-amber');
  if (cs === 'dismissed') return badge('已忽略', 'b-neutral');
  return badge('未写卡', 'b-neutral');
}

function sampleStatusBadge(s) {
  if (s.status === 'importing') return badge('代下/转写中', 'b-primary');
  if (s.status === 'error') return badge('失败', 'b-rose');
  if (s.status === 'ready') return badge('就绪', 'b-green');
  return badge(s.status, 'b-neutral');
}

function samplesBody(items, bridge = {}) {
  const missing=['ytDlp','whisper','model','ffmpeg','ffprobe'].filter(k=>bridge.tools?.[k]!==true);
  const bridgeOk = bridge.available === true && !missing.length;
  const importEnabled=bridgeOk&&!bridge.running;
  const rows = items.map(s => `
    <tr>
      <td class="title-cell"><span>${esc(s.title || s.bvid || ('#' + s.id))}</span>
        <div class="muted" style="font-size:11px">${esc(s.error || s.url)}</div></td>
      <td>${esc(s.uploader || '—')}</td>
      <td class="mono">${durText(s.duration_sec)}</td>
      <td>${s.has_transcript ? badge(s.cleaned ? '已纠错' : '原始稿', s.cleaned ? 'b-green' : 'b-neutral') : badge('无', 'b-neutral')}</td>
      <td>${cardStatusBadge(s.card_status)}</td>
      <td>${sampleStatusBadge(s)}</td>
      <td class="btn-row">
        <button class="btn btn-sm" data-s-view="${s.id}">详情</button>
        ${s.status === 'ready' && s.has_transcript && !s.cleaned ? `<button class="btn btn-sm" data-s-clean="${s.id}">纠错</button>` : ''}
        ${s.has_transcript ? `<button class="btn btn-sm" data-s-card="${s.id}">${s.card_status === 'draft' ? '重写卡' : '写拆解卡'}</button>` : ''}
        ${s.card_status === 'draft' ? `<button class="btn btn-primary btn-sm" data-s-confirm="${s.id}">确认</button>` : ''}
        <a class="btn btn-sm" href="${esc(s.url)}" target="_blank" rel="noopener" ${String(s.url).startsWith('http') ? '' : 'style="display:none"'}>原文</a>
        <button class="btn btn-sm" data-s-del="${s.id}">删除</button>
      </td>
    </tr>`).join('');
  return card('爆款样本 · 脚本拆解', `共 ${items.length} 条 · B 站链接平台代下 / 本机文件上传 · 本地 whisper 转写`, `
    <div class="toolbar" style="margin-bottom:10px">
      <div class="toolbar-left">
        <input type="url" id="s-url" placeholder="粘贴 B 站视频链接 https://www.bilibili.com/video/BV…" style="width:420px">
        <input type="file" id="s-file" accept=".mp4,.m4v,.mov,.webm,.flv,.ts,.m4a,.mp3,.aac,.wav,.flac,.ogg" style="display:none">
      </div>
      <div class="toolbar-right">
        <span class="muted" style="margin-right:10px">媒体桥：${bridgeOk ? (bridge.running?'转写中':'在线') : bridge.available ? '工具不齐' : '未启动'}</span>
        ${!bridge.available&&bridge.canStart ? '<button class="btn btn-sm" id="s-start-bridge">启动本地媒体桥</button>' : ''}
        <button class="btn btn-sm" id="s-check-bridge">检测媒体桥</button>
        <button class="btn btn-sm" id="s-upload" ${importEnabled ? '' : 'disabled'} title="上传本机音视频文件（抖音/小红书/视频号的录屏或已保存文件）">上传文件转写</button>
        <button class="btn btn-primary btn-sm" id="s-import" ${importEnabled ? '' : 'disabled'}>代下并转写</button>
      </div>
    </div>
    ${!bridge.available ? `<div class="notice">现有样本仍可查看。新导入暂不可用：${esc(bridge.error||'媒体桥未连接。')}</div>` : !bridgeOk ? `<div class="notice">缺少本地工具：${esc(missing.join('、'))}。现有样本仍可查看。</div>` : ''}
    <div class="view-note" style="margin-bottom:10px">
      B 站链接由平台代下（yt-dlp + whisper small-q5_1 本地转写，音频不出本机）；其他平台的视频请录屏或保存后点「上传文件转写」。
      一次只跑一个任务。转写稿先纠错（修同音字 + 繁转简）再写拆解卡更准；确认后的卡才能被选题与初稿引用。
    </div>
    <div class="scroll-x"><table class="ops-table">
      <thead><tr><th>标题</th><th>UP 主</th><th>时长</th><th>转写稿</th><th>拆解卡</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7">${empty('还没有样本。粘贴一条 B 站链接点「代下并转写」，几分钟拆出脚本卡。')}</td></tr>`}</tbody>
    </table></div>`);
}

function renderCardBody(card) {
  const structRows = (card.structure || []).map(r => `
    <tr><td>${esc(r.role || '')}</td><td class="mono">${esc(r.seconds || '')}</td><td>${esc(r.task || '')}</td></tr>`).join('');
  const list = (arr) => (arr || []).map(x => `<li>${esc(x)}</li>`).join('');
  return `
    <div class="field"><label>一句话概括</label><div>${esc(card.summary || '')}</div></div>
    <div class="field"><label>钩子</label><div>${esc(card.hook?.type || '')}（前 ${esc(String(card.hook?.seconds ?? '?'))} 秒）·「${esc(card.hook?.quote || '')}」</div></div>
    <div class="field"><label>结构骨架</label>
      <div class="scroll-x"><table class="ops-table"><thead><tr><th>段落</th><th>区间</th><th>任务</th></tr></thead>
      <tbody>${structRows || '<tr><td colspan="3">—</td></tr>'}</tbody></table></div></div>
    <div class="field"><label>金句与句式</label><ul style="margin-left:18px">${list(card.signature_phrases) || '<li>—</li>'}</ul></div>
    <div class="field"><label>标题公式</label><div>${esc(card.title_formula || '')}</div></div>
    <div class="field"><label>结尾引导</label><div>${esc(card.ending || '')}</div></div>
    <div class="field"><label>可借鉴（3 点）</label><ol style="margin-left:18px">${list(card.borrow)}</ol></div>
    <div class="field"><label>必须换壳（3 点）</label><ol style="margin-left:18px">${list(card.re_shell)}</ol></div>`;
}

export async function openSampleDetail(id, refresh) {
  const d = await api.get(`/samples/${id}`);
  const s = d.sample;
  const t = d.transcript;
  const meta = `${esc(s.uploader || '—')} · ${durText(s.duration_sec)} · ${esc(s.platform)} · ${s.source_mode === 'bridge' ? '平台代下' : '上传'}`;
  const c = d.card;
  const body = `
    <div class="bm-meta">${meta} · ${sampleStatusBadge(s)} ${c ? cardStatusBadge(c.status) : ''}</div>
    ${s.error ? `<div class="notice">${esc(s.error)}</div>` : ''}
    ${c ? `<div class="field"><label>拆解卡（${c.status === 'confirmed' ? '已确认 ' + esc(c.confirmed_at || '') : '待确认'}）</label>
      <div style="max-height:330px;overflow:auto;border:1px solid var(--line,#e5e5e5);border-radius:8px;padding:10px">${renderCardBody(c.card)}</div></div>`
      : '<div class="notice">还没有拆解卡。左侧点「写拆解卡」由模型按转写稿生成，确认后才能被选题与初稿引用。</div>'}
    ${t ? `<div class="field"><label>转写稿（${t.clean_text != null ? '已纠错' : '原始'} · ${esc(t.engine)} · ${(t.raw_text || '').length} 字）</label>
      <textarea readonly id="s-transcript" style="width:100%;height:220px;font-size:12px">${esc(t.clean_text ?? t.raw_text ?? '')}</textarea></div>`
      : '<div class="notice">还没有转写稿。</div>'}
    <div style="text-align:right">
      ${t && t.clean_text == null ? '<button class="btn btn-sm" id="s-clean">GLM 纠错 + 繁转简</button>' : ''}
      ${c && c.status === 'draft' ? '<button class="btn btn-primary btn-sm" id="s-confirm">确认这张卡</button>' : ''}
      <button class="btn btn-sm" data-close>关闭</button>
    </div>`;
  const modal = openModal({ title: esc(s.title || s.bvid || ('样本 #' + s.id)), sub: '爆款样本', body, okText: '关闭', cancelText: '关闭', width: 720 });
  modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
  modal.wrap.querySelector('#s-clean')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '纠错中…（约半分钟）';
    try {
      const r = await api.post(`/samples/${id}/clean`, {});
      toast(`纠错完成（${r.chars} 字）`); modal.close(); refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = 'GLM 纠错 + 繁转简'; }
  });
  modal.wrap.querySelector('#s-confirm')?.addEventListener('click', async (e) => {
    try {
      await api.post(`/samples/${id}/card`, { action: 'confirm' });
      toast('拆解卡已确认，可被选题与初稿引用'); modal.close(); refresh();
    } catch (err) { toast(err.message, 'err'); }
  });
}

function bindSamples(root, refresh) {
  root.querySelector('#s-check-bridge')?.addEventListener('click',refresh);
  root.querySelector('#s-start-bridge')?.addEventListener('click',async e=>{
    const btn=e.currentTarget;btn.disabled=true;btn.textContent='启动中…';
    try{const r=await api.post('/media/start',{});toast(r.available?'媒体桥已启动':r.error||'媒体桥启动失败',r.available?'ok':'err');refresh();}
    catch(err){toast(err.message,'err');btn.disabled=false;btn.textContent='启动本地媒体桥';}
  });

  root.querySelector('#s-upload')?.addEventListener('click', () => root.querySelector('#s-file')?.click());
  root.querySelector('#s-file')?.addEventListener('change', async (e) => {
    const input = e.target;
    const f = input.files?.[0];
    if (!f) return;
    if (f.size > 220 * 1024 * 1024) { toast('文件超过 220MB，先压一压再传', 'err'); input.value = ''; return; }
    const title = window.prompt('给这条样本起个名（留空用文件名）：', '');
    if (title === null) { input.value = ''; return; }
    const qs = new URLSearchParams({ filename: f.name });
    if (title.trim()) qs.set('title', title.trim());
    toast(`上传中（${(f.size / 1048576).toFixed(1)}MB），上传后转写还要几分钟…`);
    try {
      const res = await fetch(`/api/samples/upload?${qs}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      toast(`已提交（样本 #${data.sampleId}），转写中，完成后列表自动更新`);
      refresh();
    } catch (err) { toast('上传失败：' + err.message, 'err'); }
    input.value = '';
  });

  root.querySelector('#s-import')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const url = root.querySelector('#s-url')?.value.trim();
    if (!url) { toast('先粘贴 B 站链接', 'err'); return; }
    btn.disabled = true; btn.textContent = '提交中…';
    try {
      const r = await api.post('/samples/import', { url });
      toast(`已提交媒体桥（${r.reused ? '复用失败样本重跑' : '任务 ' + r.bridgeJobId}），代下+转写约 2~5 分钟`);
      refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '代下并转写'; }
  });

  root.querySelectorAll('[data-s-view]').forEach(el => el.addEventListener('click', () => openSampleDetail(el.dataset.sView, refresh).catch(err=>toast(err.message,'err'))));

  root.querySelectorAll('[data-s-clean]').forEach(el => el.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '纠错中…';
    try {
      const r = await api.post(`/samples/${el.dataset.sClean}/clean`, {});
      toast(`纠错完成（${r.chars} 字）`); refresh();
    } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '纠错'; }
  }));

  root.querySelectorAll('[data-s-card]').forEach(el => el.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '写卡中…（约半分钟）';
    try {
      await api.post(`/samples/${el.dataset.sCard}/teardown`, {});
      toast('拆解卡已生成（待确认）');
      openSampleDetail(el.dataset.sCard, refresh);
    } catch (err) { toast(err.message, 'err'); }
    btn.disabled = false; btn.textContent = '写拆解卡';
  }));

  root.querySelectorAll('[data-s-confirm]').forEach(el => el.addEventListener('click', async () => {
    try {
      await api.post(`/samples/${el.dataset.sConfirm}/card`, { action: 'confirm' });
      toast('已确认，可被选题与初稿引用'); refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));

  root.querySelectorAll('[data-s-del]').forEach(el => el.addEventListener('click', async () => {
    try {
      await api.del(`/samples/${el.dataset.sDel}`);
      toast('样本已删除（媒体文件保留在数据卷，按保留期清理）'); refresh();
    } catch (err) { toast(err.message, 'err'); }
  }));
}

/** 导入中的样本每 3 秒向桥轮询一次；全部收敛后停止。 */
function scheduleSamplePoll(root, params, ctx) {
  stopSamplePoll();
  samplesPollTimer = setTimeout(async () => {
    try {
      const { items } = await api.get('/samples');
      const importing = items.filter(s => s.status === 'importing');
      if (state.tab !== 'samples'||!location.hash.startsWith('#/assets')) return;
      for (const s of importing) await api.get(`/samples/${s.id}/status`);
      if(state.tab==='samples'&&location.hash.startsWith('#/assets'))render(root, params, ctx);
    } catch { if(state.tab==='samples'&&location.hash.startsWith('#/assets'))scheduleSamplePoll(root,params,ctx); }
  }, 3000);
}

function sourceTone(s) {
  if (s === '已导入') return 'b-green';
  if (s.startsWith('需')) return 'b-amber';
  return 'b-neutral';
}

/* ---------- 发现爆款板块（C3 0.4.32）---------- */

function fmtCount(n) {
  if (n == null) return '—';
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return String(n);
}

function discoverBoard(list, counts) {
  const rows = list.map(x => {
    const m = x.metrics || {};
    const cross = x.cross_source ? badge(`同现×${1 + x.cross_source.length}`, 'b-amber') : '';
    // 赛道列：命中的关键词（「全部」视图下不相关的标 —，说明它只是不属于这个赛道，不是不火）
    const trackCell = x.relevant
      ? (x.matched || []).map(k => badge(k, 'b-neutral')).join(' ')
      : '<span class="muted" title="标题没有命中赛道关键词：不属于这个赛道，不代表不火">—</span>';
    return `
    <tr>
      <td class="title-cell"><span>${esc(x.title)}</span>
        <div class="muted" style="font-size:11px">${esc(x.author || '—')} · ${esc(x.source)} · 见榜 ${x.times_seen} 次</div></td>
      <td>${trackCell}</td>
      <td>${cross}</td>
      <td class="mono">${fmtCount(m.plays)}</td>
      <td class="mono">${fmtCount(m.likes)} / ${fmtCount(m.comments)}</td>
      <td><span class="mono" style="font-weight:700">${x.score}</span></td>
      <td class="btn-row">
        ${x.platform === 'bilibili' ? `<button class="btn btn-primary btn-sm" data-dv-tear="${esc(x.url)}" data-dv-title="${esc(x.title.slice(0, 30))}">拆这条</button>` : ''}
        <button class="btn btn-sm" data-dv-topic="${esc(x.title.slice(0, 40))}" data-dv-url="${esc(x.url)}">转选题</button>
        <a class="btn btn-sm" href="${esc(x.url)}" target="_blank" rel="noopener">原文</a>
      </td>
    </tr>`;
  }).join('');
  return card('发现爆款 · 多源热点流', `看板 ${list.length} 条 · 信号分 = 互动率(60 封顶) + 新近度(40) · 纯规则统计可复算`, `
    <div class="toolbar" style="margin-bottom:10px">
      <div class="toolbar-left">
        <div class="chips">
          <button class="chip ${state.dv.track ? 'active' : ''}" data-dv-track="1">只看赛道 <span class="n">${counts.relevant}</span></button>
          <button class="chip ${!state.dv.track ? 'active' : ''}" data-dv-track="0">全部 <span class="n">${counts.total}</span></button>
          <span class="muted" style="font-size:11px;margin:0 2px">来源</span>
          <button class="chip ${state.dv.source === '' ? 'active' : ''}" data-dv-src="">全部</button>
          ${[['bilibili-popular', 'B 站热门'], ['bilibili-rank', 'B 站全站榜'], ['bilibili-rank-knowledge', 'B 站知识区'], ['rss-sspai', '少数派'], ['rss-openai', 'OpenAI'], ['rss-google-ai', 'Google AI']].map(([k, v]) =>
            `<button class="chip ${state.dv.source === k ? 'active' : ''}" data-dv-src="${k}">${v}</button>`).join('')}
        </div>
      </div>
      <div class="toolbar-right">
        <button class="btn btn-sm" id="dv-import">导入榜单文件（JSON 行）</button>
        <button class="btn btn-primary btn-sm" id="dv-refresh">刷新热点流（多源同现）</button>
      </div>
    </div>
    <div class="view-note" style="margin-bottom:10px">
      数据 = 公开榜单与订阅流的可见计数快照（B 站三榜 + AI 订阅流），不含第三方采购数据；「同现」= 相近标题跨源出现，越交叉越值得关注。
      「只看赛道」= 标题命中赛道关键词，或来自 AI 订阅流（关键词在设置里改）；B 站全站热门多为赛道外噪音，所以默认不显示。
      实测单 IP 可读性每天可能波动，失败源如实标红不伪造。
    </div>
    <div class="scroll-x"><table class="ops-table">
      <thead><tr><th>标题</th><th>赛道</th><th>同现</th><th>播放</th><th>赞/评</th><th>信号分</th><th>操作</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7">${empty(state.dv.track ? '赛道内还没有条目。点「刷新热点流」拉一次，或切到「全部」看赛道外的。' : '看板还是空的。点「刷新热点流」拉一次多源榜单，或导入第三方榜单文件。')}</td></tr>`}</tbody>
    </table></div>`);
}

function bindDiscover(root, refresh) {
  root.querySelectorAll('[data-dv-track]').forEach(el => el.addEventListener('click', () => {
    state.dv.track = el.dataset.dvTrack === '1'; refresh();
  }));
  root.querySelectorAll('[data-dv-src]').forEach(el => el.addEventListener('click', () => {
    state.dv.source = el.dataset.dvSrc; refresh();
  }));

  root.querySelector('#dv-refresh')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = '拉取中…';
    try {
      const r = await api.post('/discover/refresh', {});
      toast(`入库 ${r.imported} 条${r.errors.length ? ` · ${r.errors.length} 个源失败` : ''}`);
    } catch (err) { toast(err.message, 'err'); }
    btn.disabled = false; btn.textContent = '刷新热点流（多源同现）';
    refresh();
  });

  root.querySelector('#dv-import')?.addEventListener('click', () => {
    const modal = openModal({
      title: '导入第三方榜单',
      sub: '粘贴 JSON 数组（title/url 必填，可选 author/platform/metrics），按 URL 幂等入库。没订第三方也能用，先记下手工看到的爆款。',
      okText: '导入',
      width: 620,
      body: `<div class="field"><label>JSON 行数组</label>
        <textarea id="dv-json" rows="10" style="width:100%;font-size:12px" placeholder='[{"title":"…","url":"https://…","author":"…","metrics":{"plays":12345,"likes":234}}]'></textarea></div>`,
      onOk: async (wrap) => {
        let rows;
        try { rows = JSON.parse(wrap.querySelector('#dv-json').value); }
        catch { toast('不是合法 JSON', 'err'); return false; }
        try {
          const r = await api.post('/discover/import', { items: rows });
          toast(`新增 ${r.added} · 更新 ${r.updated} · 跳过 ${r.skipped}`);
          refresh();
        } catch (err) { toast(err.message, 'err'); return false; }
      }
    });
    setTimeout(() => modal.wrap.querySelector('#dv-json')?.focus(), 50);
  });

  // 两个按钮直接派任务（不绕模型）。模型没配时服务端会 400 并说明原因，这里如实 toast，不再静默无反应
  root.querySelectorAll('[data-dv-tear]').forEach(el => el.addEventListener('click', () => dispatchToBrain({
    agent: '拆', input: { url: el.dataset.dvTear }, title: `拆爆款：${el.dataset.dvTitle}`
  })));

  root.querySelectorAll('[data-dv-topic]').forEach(el => el.addEventListener('click', () => dispatchToBrain({
    agent: '定',
    input: { brief: `从这条爆款出 3 张选题卡（借鉴钩子与结构，换壳成我们账号的题材）：《${el.dataset.dvTopic}》 ${el.dataset.dvUrl}` },
    title: `从爆款出选题：${el.dataset.dvTopic.slice(0, 24)}`
  })));
}

/* ---------- 对标账号板块 ---------- */

function bmBody(accounts, articles) {
  const groups = [...new Set(accounts.items.map(a => a.group_name).filter(Boolean))];
  const acctChips = accounts.items.map(a => `
    <button class="chip ${state.bm.accountId === a.id ? 'active' : ''}" data-bm-acct="${a.id}">
      ${esc(a.name)}${a.group_name ? `<span class="muted" style="font-size:10px"> · ${esc(a.group_name)}</span>` : ''}<span class="n">${a.articles}</span>
    </button>`).join('');
  const rows = articles.items.length ? articles.items.map(a => `
    <tr>
      <td class="mono">${esc(shortDate(a.published_at) || '—')}</td>
      <td>${esc(a.account_name || '未登记')}</td>
      <td class="title-cell"><span>${esc(a.title)}</span></td>
      <td class="muted" style="max-width:220px"><span style="display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden">${esc(a.digest || '')}</span></td>
      <td>${a.is_new ? badge('新', 'b-amber') : ''}${badge(a.fetched_via === 'manual' ? '手动导入' : '后台拉取', a.fetched_via === 'manual' ? 'b-green' : 'b-neutral')}${a.has_content ? '' : ' <span class="muted" style="font-size:10px">无正文</span>'}</td>
      <td class="btn-row">
        <button class="btn btn-sm" data-bm-view="${a.id}">查看</button>
        <a class="btn btn-sm" href="${esc(a.url)}" target="_blank" rel="noopener">原文</a>
        <button class="btn btn-sm" data-bm-del="${a.id}">删除</button>
      </td>
    </tr>`).join('') : '';
  return card('对标账号内容', `共 ${articles.total} 篇 · 桥拉列表（标题/链接/时间）· 手动导入含正文`, `
    <div class="toolbar" style="margin-bottom:10px">
      <div class="toolbar-left">
        <div class="chips">
          <button class="chip ${state.bm.accountId === 0 ? 'active' : ''}" data-bm-acct="0">全部<span class="n">${articles.total}</span></button>
          ${acctChips}
        </div>
      </div>
      <div class="toolbar-right">
        <button class="btn btn-sm" id="bm-add">新增对标账号</button>
        <button class="btn btn-sm" id="bm-pull">拉取最新（走后台桥）</button>
        <button class="btn btn-primary btn-sm" id="bm-import">粘贴链接导入</button>
      </div>
    </div>
    <div class="view-note" style="margin-bottom:10px">
      拉取借用你后台的「查找文章」通道，只需自己后台已登录（运营页可扫码），不需要对方授权；
      频控严格，每次拉最新 20 篇。对方阅读量在微信客户端外拿不到，对比只做内容结构。
    </div>
    ${accounts.items.length ? '' : '<div class="notice" style="margin-bottom:10px">还没有对标账号，先点「新增对标账号」。</div>'}
    <div class="scroll-x"><table class="ops-table">
      <thead><tr><th>时间</th><th>账号</th><th>标题</th><th>摘要</th><th>来源</th><th>操作</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6">${empty('还没有对标文章。拉取或粘贴链接导入后出现在这里。')}</td></tr>`}</tbody>
    </table></div>`);
}

function bindBenchmark(root, refresh) {
  root.querySelectorAll('[data-bm-acct]').forEach(el => el.addEventListener('click', () => {
    state.bm.accountId = Number(el.dataset.bmAcct); refresh();
  }));

  root.querySelector('#bm-add')?.addEventListener('click', () => {
    const modal = openModal({
      title: '新增对标账号',
      sub: '登记对方公众号名称。桥在线时会顺带解析 fakeid；不在线也可以先登记，拉取时自动解析。',
      okText: '添加',
      body: `<div class="field"><label>公众号名称</label><input type="text" id="bm-name" placeholder="对方显示的账号名"></div>
        <div class="field"><label>分组（可选，如：AI 赛道 / 财税 / 供应链）</label><input type="text" id="bm-group" placeholder="分组标签"></div>`,
      onOk: async (wrap) => {
        const name = wrap.querySelector('#bm-name').value.trim();
        if (!name) { toast('名称不能为空', 'err'); return false; }
        const r = await api.post('/benchmark/accounts', { name });
        const group = wrap.querySelector('#bm-group')?.value.trim();
        if (group && r.id) await api.patch(`/benchmark/accounts/${r.id}`, { group_name: group });
        toast(r.fakeidResolved ? `已添加并解析到账号（${r.resolvedVia}）` : '已添加（桥不在线，未解析 fakeid，拉取时会自动补）');
        refresh();
      }
    });
    setTimeout(() => modal.wrap.querySelector('#bm-name')?.focus(), 50);
  });

  root.querySelector('#bm-pull')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const targets = state.bm.accountId
      ? accounts.items.filter(a => a.id === state.bm.accountId)
      : accounts.items;
    if (!targets.length) { toast('先新增对标账号', 'err'); return; }
    btn.disabled = true; btn.textContent = '拉取中…';
    try {
      const results = [];
      for (const a of targets) {
        results.push(await api.post(`/benchmark/accounts/${a.id}/pull`, { count: 20 }).then(
          r => `「${a.name}」取 ${r.fetched} 篇 · 新增 ${r.added}${r.note ? `（${r.note}）` : ''}`,
          err => `「${a.name}」失败：${err.message}`
        ));
      }
      const joined = results.join(' · ');
      toast(joined.length > 200 ? joined.slice(0, 200) + '…' : joined, /失败/.test(joined) ? 'err' : 'ok');
      refresh();
    } finally { btn.disabled = false; btn.textContent = '拉取最新（走后台桥）'; }
  });

  root.querySelector('#bm-import')?.addEventListener('click', () => {
    const opts = accounts.items.map(a => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
    const modal = openModal({
      title: '粘贴对标文章链接',
      sub: '公众号文章页是公开网页，粘贴 mp.weixin.qq.com 链接即可抓标题、账号名、发布时间与正文。',
      okText: '导入',
      width: 560,
      body: `<div class="field"><label>文章链接</label><input type="url" id="bm-url" placeholder="https://mp.weixin.qq.com/s/..."></div>
        <div class="field"><label>归入对标账号（可选，留空按文章页识别）</label>
          <select id="bm-acct-name"><option value="">自动识别</option>${opts}</select></div>`,
      onOk: async (wrap) => {
        const url = wrap.querySelector('#bm-url').value.trim();
        if (!url) { toast('请粘贴链接', 'err'); return false; }
        const r = await api.post('/benchmark/import-url', {
          url, account_name: wrap.querySelector('#bm-acct-name').value
        });
        toast(`${r.created ? '已导入' : '已更新'}：${r.title.slice(0, 24)}…（${r.chars} 字）`);
        refresh();
      }
    });
    setTimeout(() => modal.wrap.querySelector('#bm-url')?.focus(), 50);
  });

  root.querySelectorAll('[data-bm-view]').forEach(el => el.addEventListener('click', async () => {
    const a = await api.get(`/benchmark/articles/${el.dataset.bmView}`);
    const meta = `${esc(a.account_name || '未登记账号')} · ${esc(a.published_at || '时间未取到')} · 来源 ${a.fetched_via === 'manual' ? '手动导入' : '后台拉取'}`;
    const body = a.content_html
      ? `<div class="bm-meta">${meta}</div><div class="bm-content">${a.content_html}</div>`
      : `<div class="bm-meta">${meta}</div>
         <div class="notice" style="margin-bottom:10px">这篇只有列表信息（标题/链接/时间），还没抓正文。</div>
         <div style="text-align:center"><button class="btn btn-sm" id="bm-fetch-content">抓取正文</button>
         <a class="btn btn-sm" href="${esc(a.url)}" target="_blank" rel="noopener">浏览器打开原文</a></div>`;
    const modal = openModal({ title: a.title, sub: '对标文章', body, okText: '关闭', cancelText: '关闭', width: 720 });
    modal.wrap.querySelector('[data-ok]')?.style.setProperty('display', 'none');
    modal.wrap.querySelector('#bm-fetch-content')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '抓取中…';
      try {
        const r = await api.post('/benchmark/import-url', { url: a.url, account_name: a.account_name || '' });
        toast(`正文已抓取（${r.chars} 字）`);
        modal.close();
        el.click();
      } catch (err) { toast(err.message, 'err'); btn.disabled = false; btn.textContent = '抓取正文'; }
    });
  }));

  root.querySelectorAll('[data-bm-del]').forEach(el => el.addEventListener('click', async () => {
    await api.del(`/benchmark/articles/${el.dataset.bmDel}`);
    toast('已删除'); refresh();
  }));
}

/* ---------- 主渲染 ---------- */

export async function render(root, params, ctx) {
  const [assets, cfg] = await Promise.all([api.get('/assets'), api.get('/sources')]);
  ctx.setContext(`${cfg.imported.covers} 张封面 · ${cfg.imported.articles} 篇内容资产`);

  const tabs = `<div class="tabs">
    ${[['discover', '发现爆款'], ['samples', '爆款样本'], ['assets', '内容资产'], ['sources', '站外信源'], ['benchmark', '对标账号']].map(([k, v]) =>
      `<button class="tab ${state.tab === k ? 'active' : ''}" data-tab="${k}">${v}</button>`).join('')}
  </div>`;

  let body = '';
  if (state.tab === 'discover') {
    stopSamplePoll();
    const board = await api.get(`/discover/items?limit=40&track=${state.dv.track ? 1 : 0}`
      + (state.dv.source ? `&source=${encodeURIComponent(state.dv.source)}` : ''));
    body = discoverBoard(board.items, board.counts);
    root.innerHTML = `${tabs}${body}`;
    const refresh = () => render(root, params, ctx);
    root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => {
      state.tab = el.dataset.tab; render(root, params, ctx);
    }));
    bindDiscover(root, refresh);
    ctx.setContext(`${board.items.length} 条候选 · 赛道内 ${board.counts.relevant}/${board.counts.total} · ${board.items.filter(x => x.cross_source).length} 条跨源同现`);
    return;
  }
  if (state.tab === 'samples') {
    stopSamplePoll();
    const [samples, bridge] = await Promise.all([api.get('/samples'), api.get('/media/status').catch(()=>({available:false,error:'检测媒体桥失败，请重试。'}))]);
    if(state.tab!=='samples'||!location.hash.startsWith('#/assets'))return;
    body = samplesBody(samples.items, bridge);
    root.innerHTML = `${tabs}${body}`;
    const refresh = () => render(root, params, ctx);
    root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => {
      state.tab = el.dataset.tab; render(root, params, ctx);
    }));
    bindSamples(root, refresh);
    if (samples.items.some(s => s.status === 'importing')) scheduleSamplePoll(root, params, ctx);
    return;
  }
  if (state.tab === 'assets') {
    const shown = assets.items.slice(0, state.limit);
    const remaining = assets.items.length - shown.length;
    body = card('封面与内容资产', `${assets.items.length} 张封面 · 来自已导入文章`, assets.items.length
      ? `<div class="cover-grid">${shown.map(a => `
        <a class="cover-card" href="#/create?id=${a.id}" style="color:inherit">
          <img src="${esc(a.cover_path)}" alt="${esc(a.title)}" loading="lazy">
          <div class="body"><div class="t">${esc(a.title)}</div>
          <div class="m"><span>${esc(shortDate(a.published_at))}</span><span>阅读 ${fmt(a.reads)}</span></div></div>
        </a>`).join('')}</div>
        ${remaining > 0 ? `<div style="text-align:center;margin-top:14px"><button class="btn btn-sm" id="more-assets">加载更多（还有 ${remaining} 张）</button></div>` : ''}`
      : empty('还没有封面。导入文章时会一并复制封面图。'),
      `<span class="muted">点击打开稿件</span>`);
  } else if (state.tab === 'sources') {
    const external = cfg.sources.filter(s => s.category === '海外社区' || s.category === '第三方情报');
    body = card('站外信源', `${external.length} 个 · 均未接入真实内容`, `
      <div class="view-note" style="margin-bottom:14px">MVP 只导入本地公众号数据。站外平台需要密钥或审批，接上之前不展示任何虚构内容。</div>
      <div class="scroll-x"><table>
        <thead><tr><th>平台</th><th>类别</th><th>接入方式</th><th>状态</th><th>限制</th></tr></thead>
        <tbody>${external.map(s => `<tr>
          <td><div class="src-inline">${srcTile(s, 'lg')}<span><b>${esc(s.name)}</b></span></div></td>
          <td>${esc(s.category)}</td><td>${esc(s.access)}</td><td>${badge(s.status, sourceTone(s.status))}</td>
          <td class="muted">${esc(s.note)}</td></tr>`).join('')}</tbody>
      </table></div>`, `<span class="muted">${external.filter(s => s.status === '已导入').length} 个已接入</span>`);
  } else {
    const [accounts, articles] = await Promise.all([
      api.get('/benchmark/accounts'),
      api.get('/benchmark/articles' + (state.bm.accountId ? `?account_id=${state.bm.accountId}` : ''))
    ]);
    body = bmBody(accounts, articles);
  }

  root.innerHTML = `
    <div class="stat-row">
      <div class="stat t-peach"><div class="stat-top"><span class="stat-ico">文章</span></div><div class="stat-num">${cfg.imported.articles}</div><div class="stat-label">已导入文章</div><div class="stat-foot">含草稿与已下架</div></div>
      <div class="stat t-mint"><div class="stat-top"><span class="stat-ico">全文</span></div><div class="stat-num">${cfg.imported.withContent}</div><div class="stat-label">有完整正文</div><div class="stat-foot">Markdown 原文</div></div>
      <div class="stat t-lilac"><div class="stat-top"><span class="stat-ico">封面</span></div><div class="stat-num">${assets.items.length}</div><div class="stat-label">封面与插图</div><div class="stat-foot">媒体文件在数据卷</div></div>
      <div class="stat t-sky"><div class="stat-top"><span class="stat-ico">指标</span></div><div class="stat-num">${cfg.imported.withMetrics}</div><div class="stat-label">有阅读指标</div><div class="stat-foot">其余待后台补齐</div></div>
    </div>
    ${tabs}${body}`;

  const refresh = () => render(root, params, ctx);
  root.querySelectorAll('[data-tab]').forEach(el => el.addEventListener('click', () => {
    state.tab = el.dataset.tab; render(root, params, ctx);
  }));
  root.querySelector('#more-assets')?.addEventListener('click', () => {
    state.limit += COVER_BATCH; render(root, params, ctx);
  });
  if (state.tab === 'benchmark') bindBenchmark(root, refresh);
}
