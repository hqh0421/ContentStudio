import { checkRendered } from '../lib/render-check.js';
import { textSimilarity } from '../lib/content.js';
import { runTool } from '../lib/tools.js';
import { parseFeed, intelSourceList } from '../lib/intel.js';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8787';

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed++;
}
async function get(path) {
  const res = await fetch(BASE + path);
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
async function patch(path, body) {
  const res = await fetch(BASE + path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}
async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

const health = await get('/api/health');
check('health', health.status === 200 && health.data.ok, `v${health.data?.version} articles=${health.data?.articles}`);

const overview = await get('/api/overview');
check('overview 有数据', overview.status === 200 && overview.data.totals.total > 0,
  `${overview.data?.totals?.published} published / ${overview.data?.totals?.reads} reads`);
check('overview 指标覆盖', typeof overview.data?.coverage === 'number', `${overview.data?.coverage}%`);

const articles = await get('/api/articles?limit=500');
check('articles 列表', articles.status === 200 && articles.data.total >= 70, `${articles.data?.total} 篇`);
// 微信同步（0.4.6）入库的新文章正文为空，冒烟断言选一篇导入期完整稿件
let first = articles.data.items.find(a => a.status === 'published');
let detail = await get('/api/articles/' + first.id);
for (const cand of articles.data.items.filter(a => a.status === 'published').slice(0, 40)) {
  const d = await get('/api/articles/' + cand.id);
  if ((d.data.content_md || '').length > 40) { first = cand; detail = d; break; }
}
check('articles 有已发布稿', !!first, first && `#${first.id}`);

check('文章详情含正文与 HTML', detail.status === 200 && (detail.data.content_md || '').length > 0 && (detail.data.html || '').length > 0,
  `${(detail.data?.content_md || '').length} 字符`);

const topics = await get('/api/topics');
check('topics', topics.status === 200 && Array.isArray(topics.data.items), `${topics.data?.items?.length ?? 0} 条`);

const sources = await get('/api/sources');
check('sources 20 个', sources.status === 200 && sources.data.sources.length === 20,
  `导入 ${sources.data?.imported?.articles} 篇 · 指标 ${sources.data?.imported?.withMetrics} 篇`);
check('闸门 10 + 3 已下发', sources.data?.gate?.checks?.length === 10 && sources.data?.gate?.manual?.length === 3);

const insights = await get('/api/insights');
check('insights', insights.status === 200 && insights.data.items.length >= 3, `${insights.data?.items?.length} 条`);

const metrics = await get('/api/metrics');
check('metrics 来源与关注', metrics.status === 200 && metrics.data.sources.length > 0 && metrics.data.followers.length > 0,
  `来源 ${metrics.data?.sources?.length} 行 · 关注 ${metrics.data?.followers?.length} 行`);
// 阅读来源必须是「最新完整窗口的场景聚合」，不能退回 210 行滚动快照平铺：
// 场景不重复、每条带 pct、占比合计约 100、窗口一致。
const srcRows = metrics.data?.sources || [];
const oneWindow = new Set(srcRows.map(s => s.period_end)).size === 1;
const oneSceneEach = new Set(srcRows.map(s => s.scene)).size === srcRows.length;
const pctSum = srcRows.reduce((s, x) => s + (x.pct || 0), 0);
check('阅读来源按最新窗口聚合（非滚动快照平铺）',
  srcRows.length > 0 && srcRows.length <= 12 && oneWindow && oneSceneEach
    && srcRows.every(s => typeof s.pct === 'number') && Math.abs(pctSum - 100) < 1,
  `${srcRows.length} 场景 · 单一窗口 ${oneWindow} · 占比合计 ${pctSum.toFixed(1)}%`);

const agentCfg = await get('/api/agent/config');
check('agent 配置接口', agentCfg.status === 200 && agentCfg.data.config.providers.length >= 4,
  `${agentCfg.data?.config?.label} · ready=${agentCfg.data?.config?.ready}`);
check('skill 已装载', agentCfg.status === 200 && (agentCfg.data.skills || []).length >= 5 && agentCfg.data.skills.some(s => s.id === 'ops'),
  (agentCfg.data?.skills || []).map(s => s.id).join(', '));

const runs = await get('/api/agent/runs');
check('agent 任务记录可读', runs.status === 200 && Array.isArray(runs.data.items), `${runs.data?.items?.length} 条`);

const renderRes = await fetch(BASE + '/api/render', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ markdown: '# 标题\n\n正文 **加粗**' })
});
const render = await renderRes.json();
check('render 去 H1 并保留加粗', renderRes.status === 200 && !render.html.includes('<h1') && render.html.includes('<strong>'), render.html.trim());

/* 公众号排版回归：列表里的加粗、破折号后的加粗都必须转成 <strong>，
   一旦漏转就会把 ** 直接发到草稿箱（2026-11-15 真实事故）。 */
const wxRenderRes = await fetch(BASE + '/api/render', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    format: 'wechat',
    markdown: '## 小节\n\n### 三级子标题\n\n#### 四级子标题\n\n1. **加粗后接破折号**——这类也要转；\n2. **加粗后接冒号**：同样要转；\n\n正文 **强调** 结束。'
  })
});
const wxHtml = (await wxRenderRes.json()).html || '';
// 统一复用底层 render-check 模块（唯一真源），不再在脚本里散落正则。
const wxCheck = checkRendered(wxHtml);
const wxVisible = wxHtml.replace(/<[^>]+>/g, '');
check('公众号排版不含残留 Markdown 标记',
  wxRenderRes.status === 200
    && wxCheck.ok
    && wxVisible.includes('三级子标题') && wxVisible.includes('四级子标题')
    && (wxHtml.match(/font-weight:800/g) || []).length >= 3,
  `加粗 ${(wxHtml.match(/font-weight:800/g) || []).length} 处 · 残留 ${wxCheck.count} 项`);
check('公众号排版含底部签名块', wxHtml.includes('我是 Hassan') && wxHtml.includes('星标'));
// render-check 模块自身回归：故意注入三类残留，必须全部抓到（防模块被改弱）。
const badCheck = checkRendered('<p>### 标题</p><p>**粗**</p><p>a * b</p><p style="color:#0A78D1">正常</p>');
check('渲染校验模块能抓到井号/星号且不误报色值',
  badCheck.count >= 3
    && badCheck.issues.some(i => i.kind === 'hash')
    && badCheck.issues.some(i => i.kind === 'strong')
    && badCheck.issues.some(i => i.kind === 'star')
    && checkRendered('<p style="color:#0A78D1">正常正文</p>').ok,
  `抓到 ${badCheck.count} 项：${badCheck.issues.map(i => i.kind).join('/')}`);

const media = await fetch(BASE + (first.cover_path || '/media/0/none'));
check('封面可访问', media.status === 200, `${media.headers.get('content-type')} ${first.cover_path || ''}`);

check('文章详情含封面与草稿记录', Array.isArray(detail.data.covers) && Array.isArray(detail.data.wechat_drafts));

const connections = await get('/api/connections');
check('连接总览四段齐全', connections.status === 200
  && !!connections.data.model && !!connections.data.image
  && !!connections.data.wechat && !!connections.data.net,
  `模型 ${connections.data?.model?.ready ? '就绪' : '待配'} · 封面 ${connections.data?.image?.label} · 公众号 ${connections.data?.wechat?.ready ? '已配' : '待配'}`);
check('流水线四步已下发', connections.data?.pipeline?.steps?.length === 4,
  (connections.data?.pipeline?.steps || []).map(s => s.key).join(' → '));
check('ChatGPT 代理已启用', connections.data?.net?.openaiProxied === true,
  connections.data?.net?.url);

const covers = await get('/api/covers?article_id=' + first.id);
check('封面历史接口', covers.status === 200 && Array.isArray(covers.data.items));

const wxDrafts = await get('/api/wechat/drafts?article_id=' + first.id + '&count=1');
check('草稿箱接口可降级', wxDrafts.status === 200 && Array.isArray(wxDrafts.data.local),
  wxDrafts.data?.error ? '公众号接口当前不可达（已如实返回）' : `后台共 ${wxDrafts.data?.remote?.total_count} 条草稿`);

const syncHistory = await get('/api/wechat/sync/history');
check('同步记录接口', syncHistory.status === 200 && Array.isArray(syncHistory.data.items));

const pipes = await get('/api/pipeline/runs');
check('流水线任务记录可读', pipes.status === 200 && Array.isArray(pipes.data.items), `${pipes.data?.items?.length} 条`);

const csvSources = await get('/api/metrics/sources');
check('CSV 数据源接口', csvSources.status === 200 && Array.isArray(csvSources.data.items),
  `已发现 ${csvSources.data?.items?.length || 0} 类导出`);
check('metrics 含日趋势与 CSV 状态', Array.isArray(metrics.data?.trend) && !!metrics.data?.csv,
  `趋势 ${metrics.data?.trend?.length || 0} 天 · ${metrics.data?.csv?.dir || ''}`);
check('连接总览含 CSV 段', !!connections.data?.csv,
  `投放目录 ${connections.data?.csv?.dir || ''} · ${connections.data?.csv?.files ?? 0} 类`);
const dry = await post('/api/metrics/import', { dry_run: true });
check('CSV 导入干跑不写库', [200, 400].includes(dry.status) && dry.data?.dryRun === true,
  `${dry.data?.files?.length || 0} 类 · ${dry.status === 400 ? '目录为空（已给出指引）' : '可导入'}`);
const upload = await post('/api/metrics/import/upload', {
  dry_run: true,
  files: [{
    name: '每日总览.csv',
    text: '日期,新增关注,取消关注,净增关注,累计关注,阅读人数,阅读次数,分享人数,分享次数\n2026-11-12,1,0,1,330,219,,13,\n'
  }]
});
check('CSV 上传通道（干跑）', upload.status === 200 && upload.data?.files?.length === 1 && upload.data?.dryRun === true,
  `识别 ${upload.data?.files?.[0]?.label || '未识别'} ${upload.data?.overview?.rows ?? 0} 行`);

check('九类后台导出可见', (csvSources.data?.items?.length ?? 0) >= 9,
  `${csvSources.data?.items?.length ?? 0} 类`);
check('运营页含发布 / 详情 / 评论计数', metrics.data?.extra != null,
  `发布 ${metrics.data?.extra?.publishRecords ?? 0} · 详情 ${metrics.data?.extra?.articleDetails ?? 0} · 评论 ${metrics.data?.extra?.comments ?? 0}`);
const publications = await get('/api/publications');
check('发布记录接口', publications.status === 200 && Array.isArray(publications.data?.items),
  `${publications.data?.total ?? 0} 条 · 已匹配 ${publications.data?.matched ?? 0} 篇`);
const firstArticle = await get('/api/articles?limit=1');
const firstId = firstArticle.data?.items?.[0]?.id || 1;
const detailBundle = await get(`/api/articles/${firstId}/detail`);
check('单篇详情聚合接口', detailBundle.status === 200 && detailBundle.data?.article?.id === firstId
  && Array.isArray(detailBundle.data?.daily) && Array.isArray(detailBundle.data?.comments),
  `#${firstId} 每日明细 ${detailBundle.data?.daily?.length ?? 0} 天 · 评论 ${detailBundle.data?.comments?.length ?? 0} 条`);

/* 对标账号（0.4.2） */
const bmAccounts = await get('/api/benchmark/accounts');
check('对标账号接口', bmAccounts.status === 200 && Array.isArray(bmAccounts.data.items),
  `${bmAccounts.data?.items?.length ?? 0} 个对标账号`);
const bmArticles = await get('/api/benchmark/articles');
check('对标文章列表接口', bmArticles.status === 200 && Array.isArray(bmArticles.data.items)
  && typeof bmArticles.data.total === 'number',
  `${bmArticles.data?.total ?? 0} 篇`);
const badImport = await post('/api/benchmark/import-url', { url: 'https://example.com/not-mp' });
check('非微信链接被拒（SSRF 防护）', badImport.status === 400,
  badImport.data?.error || '');
/* 微信同步文章（0.4.6 / 0.4.8 异步任务 / 0.4.13 扫码引导）：接口在线即通过——
   昵称已配置时 202+jobId，未配置 400；带昵称的完整同步依赖桥登录态，属人工验收范围 */
const syncArticles = await post('/api/articles/sync-from-wechat', {});
check('微信同步文章接口（异步任务在线）', (syncArticles.status === 202 && !!syncArticles.data?.jobId)
  || (syncArticles.status === 400 && !!syncArticles.data?.error),
  `HTTP ${syncArticles.status} · ${String(syncArticles.data?.jobId || syncArticles.data?.error || '').slice(0, 40)}`);
const bogusJob = await get('/api/articles/sync-from-wechat/wsync-nonexistent');
check('同步任务轮询接口（未知任务 404）', bogusJob.status === 404,
  bogusJob.data?.error || '');

/* 免费情报源（选题对话数据源，0.4.x）：接口与解析本地断言，联网抓取单独人工验收 */
const intelSources = await get('/api/intel/sources');
check('情报源清单接口', intelSources.status === 200
  && Array.isArray(intelSources.data.sources) && intelSources.data.sources.length >= 5
  && intelSources.data.sources.some(s => s.id === 'hn'),
  `${intelSources.data?.sources?.length ?? 0} 个源`);
const parsedFeed = parseFeed('<rss><channel><item><title><![CDATA[智能体落地]]></title><link>https://x.com/a</link><description><![CDATA[<p>摘要 &amp; 更多</p>]]></description></item></channel></rss>');
check('RSS/Atom 解析器', parsedFeed.length === 1
  && parsedFeed[0].title === '智能体落地'
  && parsedFeed[0].summary.includes('摘要'),
  `解析 ${parsedFeed.length} 条 · 清单 ${intelSourceList().length} 源`);

/* 爆款样本与拆解卡（C1-② 0.4.29）：接口结构断言；真实代下/转写依赖宿主机媒体桥与
   B 站网络，属人工验收（素材页贴链接实测），冒烟不触发真实下载 */
const sampleList = await get('/api/samples');
check('样本列表接口', sampleList.status === 200 && Array.isArray(sampleList.data.items)
  && typeof sampleList.data.total === 'number',
  `${sampleList.data?.total ?? 0} 条`);
const mediaStatus = await get('/api/media/status');
check('媒体桥状态接口（不在线不算失败）', mediaStatus.status === 200 && 'available' in mediaStatus.data,
  `available=${mediaStatus.data?.available}${mediaStatus.data?.available ? ' · 工具 ' + JSON.stringify(mediaStatus.data.tools || {}) : ''}`);
const badSampleUrl = await post('/api/samples/import', { url: 'https://example.com/watch?v=x' });
check('样本导入校验 BV 号', badSampleUrl.status === 400,
  String(badSampleUrl.data?.error || '').slice(0, 40));
const ghostSample = await get('/api/samples/999999/status');
check('样本状态未知 404', ghostSample.status === 404, ghostSample.data?.error || '');
const ghostTeardown = await post('/api/samples/999999/teardown', {});
check('样本拆解未知 404', ghostTeardown.status === 404, ghostTeardown.data?.error || '');

/* 用户上传通道（C1-② ⑤）：空内容 400；桥在线且空闲时用生成的 2 秒正弦 wav 走一遍真实上传。
   纯音无语音，转写产物可能为空——ready 或如实 error 都算链路通，验的是管线不是 ASR 质量。 */
const emptyUpload = await post('/api/samples/upload', {});
check('样本上传空内容 400', emptyUpload.status === 400,
  String(emptyUpload.data?.error || '').slice(0, 40));
const mediaNow = await get('/api/media/status');
if (mediaNow.status === 200 && mediaNow.data?.available && !mediaNow.data?.running) {
  const SR = 16000, N = SR * 2;
  const wav = Buffer.alloc(44 + N * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 2, 4); wav.write('WAVE', 8);
  wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(N * 2, 40);
  for (let i = 0; i < N; i++) wav.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / SR)), 44 + i * 2);
  const upRes = await fetch(BASE + '/api/samples/upload?filename=smoke-tone.wav&platform=upload', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: wav
  });
  const upData = await upRes.json().catch(() => null);
  let upOk = upRes.status === 202 && upData?.sampleId;
  let upNote = `202 sample #${upData?.sampleId || '-'}`;
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  if (upOk) {
    for (let i = 0; i < 12; i++) {
      await sleepMs(5000);
      const st = await get(`/api/samples/${upData.sampleId}/status`);
      const s = st.data?.status;
      if (s === 'ready' || s === 'error') {
        upNote = `终态 ${s}${s === 'error' ? '：' + String(st.data?.error || '').slice(0, 50) : ''}`;
        break;
      }
    }
    await fetch(`${BASE}/api/samples/${upData.sampleId}`, { method: 'DELETE' });
  }
  check('样本上传全链（桥在线时）', upOk, upNote);
} else {
  console.log('SKIP 样本上传全链 — 媒体桥不在线或忙（如实跳过，不算失败）');
}

/* 对话大脑与任务账（C1-③ 0.4.30）：结构断言；真实大脑对话依赖模型配置，
   未配置时断言 400 门控，已配置时打一声招呼（1 次小调用，不派活） */
const brainMsgs = await get('/api/brain/messages');
check('对话消息接口', brainMsgs.status === 200 && Array.isArray(brainMsgs.data.items),
  `${brainMsgs.data?.items?.length ?? 0} 条 · 预算 ${brainMsgs.data?.budget?.used ?? '?'}/${brainMsgs.data?.budget?.budget ?? '?'}`);
const brainState2 = await get('/api/brain/state');
check('大脑状态接口', brainState2.status === 200 && Array.isArray(brainState2.data.tasks) && Array.isArray(brainState2.data.decisions),
  `任务 ${brainState2.data?.tasks?.length ?? 0} · 待拍板 ${brainState2.data?.decisions?.length ?? 0}`);
const cfgReady = (await get('/api/agent/config')).data?.config?.ready;
/* 会话历史（0.4.35）：列表 / 新建 / 按会话取消息 */
const convList = await get('/api/brain/conversations');
check('会话历史接口', convList.status === 200 && Array.isArray(convList.data.items) && convList.data.items.length >= 1,
  `${convList.data?.items?.length ?? 0} 个会话 · 当前 #${convList.data?.current ?? '?'}`);
const newConv = await post('/api/brain/conversations', {});
check('新建会话', newConv.status === 200 && !!newConv.data?.id, `#${newConv.data?.id}`);
const convMsgs = await get(`/api/brain/messages?conversation_id=${newConv.data?.id}`);
check('新会话消息为空', convMsgs.status === 200 && Array.isArray(convMsgs.data.items) && convMsgs.data.items.length === 0,
  `${convMsgs.data?.items?.length ?? '?'} 条 · conversationId=${convMsgs.data?.conversationId}`);
/* 技能生态（0.4.36）：清单接口 + 平台工具两个抽样 */
const skillApi = await get('/api/brain/skills');
check('技能清单接口（含 ops 接线）', skillApi.status === 200 && Array.isArray(skillApi.data.items)
    && skillApi.data.items.some(s => s.id === 'ops' && s.wired),
  `${skillApi.data?.items?.length ?? 0} 个技能 · wired ${JSON.stringify(skillApi.data?.wired || [])}`);
const toolBench = await runTool('benchmark_accounts', {});
check('benchmark_accounts 工具', toolBench.ok && Array.isArray(toolBench.raw?.items),
  `${toolBench.raw?.count ?? '?'} 个对标账号`);
const toolSkillList = await runTool('skill_list', {});
check('skill_list 工具', toolSkillList.ok && toolSkillList.raw?.count >= 4,
  `${toolSkillList.raw?.count} 个技能（含用户目录）`);
if (cfgReady) {
  // 大脑问候在冒烟自建的会话里发，跑完即删——不污染真实对话历史
  const brainHello = await post('/api/brain/chat', { text: '你好。只报一下样本库现状，不要派活。', conversation_id: newConv.data?.id });
  check('大脑对话接口（已配模型）', brainHello.status === 200 && typeof brainHello.data.reply === 'string'
    && Array.isArray(brainHello.data.taskIds),
    `reply ${String(brainHello.data?.reply || '').length} 字 · 派活 ${brainHello.data?.taskIds?.length ?? 0} 件`);
  const delConv = await fetch(`${BASE}/api/brain/conversations/${newConv.data?.id}`, { method: 'DELETE' });
  check('测试会话已清理', delConv.status === 200, `HTTP ${delConv.status}`);
} else {
  const brainGated = await post('/api/brain/chat', { text: '你好' });
  check('大脑未配模型 400 门控', brainGated.status === 400,
    String(brainGated.data?.error || '').slice(0, 40));
  const delConv2 = await fetch(`${BASE}/api/brain/conversations/${newConv.data?.id}`, { method: 'DELETE' });
  check('测试会话已清理（未配模型）', delConv2.status === 200, `HTTP ${delConv2.status}`);
}
const taskList = await get('/api/tasks');
check('任务账接口', taskList.status === 200 && Array.isArray(taskList.data.items),
  `${taskList.data?.items?.length ?? 0} 条`);
const ghostTask = await get('/api/tasks/999999');
check('任务详情未知 404', ghostTask.status === 404, ghostTask.data?.error || '');
const ghostCancel = await post('/api/tasks/999999/cancel', {});
check('任务取消未知 404', ghostCancel.status === 404, ghostCancel.data?.error || '');

/* 任务确认流（C2 0.4.31）：发布任务需确认卡；未知任务 404 */
const ghostConfirm = await post('/api/tasks/999999/confirm', { action: 'confirm' });
check('任务确认未知 404', ghostConfirm.status === 404, ghostConfirm.data?.error || '');
const brainState3 = await get('/api/brain/state');
check('大脑状态含决策与预算', brainState3.status === 200
  && typeof brainState3.data.budget?.budget === 'number',
  `预算 ${brainState3.data?.budget?.used ?? 0}/${brainState3.data?.budget?.budget} · 待拍板 ${brainState3.data?.decisions?.length ?? 0}`);

/* 发现爆款（C3 0.4.32）：接口结构断言；B 站榜单与 RSS 属实时外部数据，
   刷新接口对网络失败容错（200 + errors 明细），不断言具体条数 */
const dvSources = await get('/api/discover/sources');
check('发现源清单接口', dvSources.status === 200 && dvSources.data.sources.length >= 5,
  `${dvSources.data?.sources?.length ?? 0} 个源`);
const dvItems = await get('/api/discover/items?limit=10');
check('发现看板接口', dvItems.status === 200 && Array.isArray(dvItems.data.items),
  `${dvItems.data?.items?.length ?? 0} 条`);
const dvRefresh = await post('/api/discover/refresh', {});
check('多源刷新接口（容错返回）', dvRefresh.status === 200
  && Array.isArray(dvRefresh.data.items) && Array.isArray(dvRefresh.data.errors)
  && typeof dvRefresh.data.imported === 'number',
  `入库 ${dvRefresh.data?.imported ?? '?'} 条 · 失败源 ${dvRefresh.data?.errors?.length ?? '?'} 个`);
const dvImport = await post('/api/discover/import', { items: [{ title: '冒烟测试榜单条目', url: 'https://example.com/rank/smoke', metrics: { plays: 5000, likes: 250 } }] });
check('榜单导入接口', dvImport.status === 200 && (dvImport.data.added + dvImport.data.updated) >= 1,
  `新增 ${dvImport.data?.added} · 更新 ${dvImport.data?.updated} · 跳过 ${dvImport.data?.skipped}`);
const dvImportBad = await post('/api/discover/import', { items: [] });
check('榜单导入空参 400', dvImportBad.status === 400, dvImportBad.data?.error || '');
const bmGroup = await patch('/api/benchmark/accounts/999999', { group_name: 'x' });
check('对标分组未知 404', bmGroup.status === 404, bmGroup.data?.error || '');

/* M-B2 模仿产出（0.4.33）：相似度实现与新工具的本地断言（不依赖模型与桥） */
check('textSimilarity 实现', textSimilarity('同一句测试文本', '同一句测试文本') === 1
  && textSimilarity('完全不同的一段话呀', '另一段风马牛不相及的内容哈') < 0.3,
  `同文 ${textSimilarity('同一句测试文本', '同一句测试文本')} · 异文 ${textSimilarity('完全不同的一段话呀', '另一段风马牛不相及的内容哈').toFixed(2)}`);
{
  const ls = await runTool('list_samples', {});
  check('list_samples 工具', ls.ok && typeof ls.text === 'string', ls.ok ? `样本 ${JSON.parse(ls.text).count} 条` : ls.error);
  const gs = await runTool('get_sample', { sample_id: 999999 });
  check('get_sample 未知 404 语义', !gs.ok && /不存在/.test(gs.error || ''), gs.error || '');
}

/* D-1 闸门服务端真跑（0.4.41）：脚本项由服务端判定；只传 gate_verdict 不再放行；
   人工确认项缺一项也拦；与旧文大段重复不放行。
   只测拦截路径，用临时稿验证后删除——不在库里留「已发布」的测试稿（成功登记那条走隔离实例的浏览器回归）。 */
{
  const stamp = Date.now().toString(36);
  const mkGate = (title, content_md) => post('/api/articles', { title, platform: 'wechat', content_md });
  const g1 = await mkGate('闸门冒烟稿-' + stamp, `## 小节\n\n${'这是一段用来验证闸门的原创正文，不与任何旧文重复。'.repeat(12)}\n\n临时标记 ${stamp}。`);
  const gid = g1.data?.id;
  const gc = await get(`/api/gate/check/${gid}`);
  const items = gc.data?.items || [];
  const autoCount = items.filter(c => c.mode === 'auto').length;
  check('闸门逐项判定接口', gc.status === 200 && items.length === 13 && autoCount >= 6 && Array.isArray(gc.data?.needConfirm),
    `脚本项 ${autoCount} 个 · 不放行 ${(gc.data?.failing || []).length} 项 · 需确认 ${(gc.data?.needConfirm || []).length} 项`);
  const blind = await post(`/api/articles/${gid}/publish`, { gate_verdict: 'PASS', manual_confirm: true });
  check('闸门：只传 PASS 不再放行', blind.status === 400, `HTTP ${blind.status} · ${String(blind.data?.error || '').slice(0, 40)}`);
  const half = await post(`/api/articles/${gid}/publish`, { manual_confirmed: (gc.data?.needConfirm || []).slice(0, 1) });
  check('闸门：人工确认项缺一项也拦', half.status === 400, `HTTP ${half.status}`);
  if ((gc.data?.failing || []).length) {
    const blocked = await post(`/api/articles/${gid}/publish`, { manual_confirmed: gc.data.needConfirm });
    check('闸门：脚本项不过不放行', blocked.status === 409 && Array.isArray(blocked.data?.gate?.items),
      String(blocked.data?.error || '').slice(0, 60));
  } else {
    console.log('SKIP 闸门：脚本项不过不放行 — 这篇临时稿脚本项全过（未触发拦截，不算失败）');
  }
  // 与旧文大段重复：直接拿一篇已发稿的正文当新稿
  const g2 = await mkGate('闸门重复稿-' + stamp, detail.data?.content_md || '');
  const gc2 = await get(`/api/gate/check/${g2.data?.id}`);
  const dup = (gc2.data?.items || []).find(c => c.name === '历史 3-gram 重合率');
  check('闸门：与旧文大段重复判为不放行', dup?.status === 'fail' && (gc2.data?.failing || []).includes('历史 3-gram 重合率'),
    String(dup?.detail || '').slice(0, 70));
  for (const id of [gid, g2.data?.id]) await fetch(`${BASE}/api/articles/${id}`, { method: 'DELETE' });
  check('闸门：临时稿已清理', (await get('/api/articles/' + gid)).status === 404, `稿 #${gid}`);
}

/* 0.4.41 新接口：运行状态、赛道筛、每日候选、面板按钮直接派活。
   只走不需要模型的路径；「模型未配置时拒绝」那条在模型已配置的库上不成立，届时标 SKIP，不白花 token。 */
{
  const sys = await get('/api/system/status');
  check('运行状态接口', sys.status === 200 && sys.data.version === health.data?.version && 'db_bytes' in sys.data && 'running' in sys.data,
    `库 ${(sys.data?.db_bytes / 1048576).toFixed(1)} MB · 残留检查 agent_runs=${sys.data?.running?.agent_runs} pipeline_runs=${sys.data?.running?.pipeline_runs}`);

  const inTrack = await get('/api/discover/items?limit=100');
  const allDv = await get('/api/discover/items?limit=300&track=0');
  check('发现爆款默认只看赛道', inTrack.status === 200 && inTrack.data.track === true && (inTrack.data.items || []).every(x => x.relevant === 1 && Array.isArray(x.matched)),
    `赛道内 ${inTrack.data?.counts?.relevant}/${inTrack.data?.counts?.total} · 列出 ${inTrack.data?.items?.length} 条`);
  const aiFeed = new Set(['rss-openai', 'rss-google-ai']);
  const leaks = (allDv.data?.items || []).filter(x => x.relevant === 1 && !aiFeed.has(x.source) && !(x.matched || []).length);
  check('赛道内条目都命中有据（关键词或行业订阅流）', leaks.length === 0, leaks.length ? `无据 ${leaks.length} 条` : `全部视图 ${allDv.data?.items?.length} 条`);

  const brief = await get('/api/brain/brief');
  const cands = brief.data?.candidates || [];
  check('今天写什么：候选与口径', brief.status === 200 && cands.length <= 3
    && cands.every(c => typeof c.topic_brief === 'string' && c.topic_brief.length > 20 && c.url && c.score >= 0)
    && Array.isArray(brief.data?.types) && typeof brief.data?.angle?.text === 'string' && typeof brief.data?.fresh?.stale === 'boolean',
    `${cands.length} 个方向 · 剔除同题 ${brief.data?.excluded} · ${brief.data?.angle?.text?.slice(0, 30)}`);
  const smallOk = (brief.data?.types || []).every((t, i, a) => t.small === (t.n < 2) && (t.small || i === 0 || a[i - 1].small || a[i - 1].median_reads >= t.median_reads));
  check('今天写什么：账号类型表现', smallOk && (brief.data?.types || []).length > 0, (brief.data?.types || []).slice(0, 4).map(t => `${t.type} 中位${t.median_reads}/${t.n}篇${t.small ? '(小)' : ''}`).join(' · '));

  const dBad = await post('/api/brain/delegate', { agent: '没有这个', input: {} });
  check('直接派活：不认识的 agent 400', dBad.status === 400, String(dBad.data?.error || '').slice(0, 40));
  const dTear = await post('/api/brain/delegate', { agent: '拆', input: { title: '没有链接' } });
  check('直接派活：「拆」缺 BV 链接不放行', dTear.status === 400, String(dTear.data?.error || '').slice(0, 40));
  const dPub = await post('/api/brain/delegate', { agent: '发', input: {} });
  const dPub404 = await post('/api/brain/delegate', { agent: '发', input: { article_id: 99999999 } });
  check('直接派活：「发」缺稿件 400、稿件不存在 404', dPub.status === 400 && dPub404.status === 404, `HTTP ${dPub.status} / ${dPub404.status}`);
  if (!agentCfg.data?.config?.ready) {
    const dModel = await post('/api/brain/delegate', { agent: '定', input: { brief: '冒烟' } });
    check('直接派活：需要模型的活，模型没配就拒绝并说明原因', dModel.status === 400 && /模型未配置/.test(dModel.data?.error || ''), String(dModel.data?.error || '').slice(0, 40));
  } else {
    console.log('SKIP 直接派活：需要模型的活，模型没配就拒绝 — 这个库里模型已配置，不成立也不去白花 token');
  }

  const dFind = await post('/api/brain/delegate', { agent: '找', input: {}, title: '冒烟：找一次' });
  const tid = dFind.data?.taskId;
  const msgs = await get(`/api/brain/messages?conversation_id=${dFind.data?.conversationId}`);
  const mine = (msgs.data?.items || []).find(m => m.id === dFind.data?.messageId);
  check('直接派活：「找」不需模型，落任务账并在对话里出任务卡', dFind.status === 200 && tid > 0 && dFind.data.awaiting === false && mine?.payload?.tasks?.[0] === tid,
    `任务 #${tid} · 会话 #${dFind.data?.conversationId}`);
  const cancel = await post(`/api/tasks/${tid}/cancel`, {});
  const cancelAgain = await post(`/api/tasks/${tid}/cancel`, {});
  check('任务取消：成功且不可重复', cancel.status === 200 && cancel.data?.status === 'cancelled' && cancelAgain.status === 400, `HTTP ${cancel.status} / ${cancelAgain.status}`);
  // 取消要被尊重：刷新跑完之后任务账不能又被改回 done（最多等 30 秒，网络慢就标 SKIP）
  let task = null;
  for (let i = 0; i < 15; i += 1) {
    await new Promise(r => setTimeout(r, 2000));
    task = (await get(`/api/tasks/${tid}`)).data;
    if (task.status !== 'cancelled' || (task.steps || []).some(s => s.step === 'refresh')) break;
  }
  if (task?.status === 'cancelled' && (task.steps || []).some(s => s.step === 'refresh')) {
    check('任务取消：刷新跑完也没被改回 done', true, '状态仍是 cancelled');
  } else if (task?.status === 'cancelled') {
    console.log('SKIP 任务取消：刷新跑完也没被改回 done — 30 秒内刷新还没结束');
  } else {
    check('任务取消：刷新跑完也没被改回 done', false, `状态变成了 ${task?.status}`);
  }
}

console.log(failed ? `\nFAILURES = ${failed}` : '\nALL PASS ✅');
process.exit(failed ? 1 : 0);
