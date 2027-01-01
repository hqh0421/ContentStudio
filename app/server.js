import express from 'express';
import { isLocalNativeRequest, isDesktopHttpRequest, nativeBindHost } from './lib/native-http-boundary.js';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createEnrollmentPreview} from './lib/cli-enrollment-preview.js';
import { backup } from 'node:sqlite';
import { log, traceMiddleware, withTrace, newTrace } from './lib/logger.js';
import { db, DATA_DIR, transaction, getSetting, setSetting } from './lib/db.js';
import { renderMarkdown, normTitle, textSimilarity } from './lib/content.js';
import { nowStamp, localStamp, epochStamp } from './lib/time.js';
import { renderWechat } from './lib/wechat-format.js';
import { publicNet } from './lib/net.js';
import { chat, publicConfig } from './lib/llm.js';
import { publicImage, generateCover, coverHistory, tryDownloadCover } from './lib/image.js';
import {
  publicWechat, checkConnection, pushDraft, draftHistory,
  listRemoteDrafts, syncAll, deleteDraft,
  pullPublicationRecords, fetchPublishedArticle, auditDrafts
} from './lib/wechat.js';
import {
  IMPORT_DIR, discoverSources, importMetrics
} from './lib/metrics-csv.js';
import { mpHealth, mpStatus, mpLogin, mpRefresh, mpProgress, benchmarkSearch, benchmarkList, ownArticles } from './lib/mp-bridge.js';
import { mediaStatus, startLocalMediaBridge } from './lib/media.js';
import {
  listSamples, getSample, sampleDetail, startSampleImport, startSampleUpload, pollSampleStatus, sweepExpiredMedia,
  cleanSampleTranscript, generateSampleCard, setCardStatus, deleteSample
} from './lib/samples.js';
import { listTasks, getTask, cancelTask, confirmTask, markInterruptedTasks } from './lib/tasks.js';
import {
  discoverSources as discoverSourceList, refreshDiscover, listDiscover, importRankItems,
  backfillTrack, discoverCounts, trackKeywords, noiseKeywords
} from './lib/discover.js';
import { brainTurn, wakeForTask, brainState, delegateDirect, ensureConversation, conversationExists, createConversation, deleteConversation, listConversations, appendMessage, listMessages, budgetInfo } from './lib/brain.js';
import { listSkills, rescanSkills } from './lib/skills.js';
import { runGate, assertGate, publicGateConfig } from './lib/gate.js';
import { dailyBrief } from './lib/brief.js';
import { parseWhisperJson, cleanTranscript, generateTeardownCard } from './lib/teardown.js';
import { fetchArticlePage, upsertBenchmarkArticle, isMpArticleUrl } from './lib/benchmark.js';
import { searchIntel, intelSourceList } from './lib/intel.js';
import { startRun, getRun, listRuns } from './lib/agent.js';
import { startPipeline, getPipeline, listPipelines, ALL_STEPS, STEP_LABELS } from './lib/pipeline.js';
import {
  publicRunnerConfig, startRunnerJob, getRunnerJob, listRunnerJobs, cancelRunnerJob,
  installLocalCli, loginLocalCli, testRunnerConnection, bindJobToChatMessage, studioRoot, resolveRunnerWorkspace
} from './lib/runner.js';
import { CLI_MODELS_KEY, normalizeCliProfiles, readCliProfiles } from './lib/cli-model-options.js';
import {
  listVideoAssets, getVideoProjectDetail, saveVideoProjectScript, createVideoProject, runVideoProjectGate, resolveStudioFile,
  syncStudioVaultToDb, setDefaultVoice, uploadVaultAsset, checkScriptPronunciation, prepareTtsJob,
  saveColabConfig, pullColabAudio, getCloudTtsConfig, saveCloudTtsConfig, runCloudTtsJob, getProjectPublishManifest,
  initStudioWorkspace, browseFolderNative, deleteVideoProject, listProjectRecordings, saveProjectRecording, resolveProjectRecording
} from './lib/video-assets.js';
import { publicDriveConnection, startDriveConnection } from './lib/drive-cli.js';
import { openPreferredBrowser } from './lib/preferred-browser.js';
import { getMultiOverview, getMultiConfig, saveMultiConfig, startMultiSync, getMultiSyncJob, multiStatus } from './lib/multi-platform.js';
import { multiLogin, multiLoginCheck, multiStagePublish } from './lib/mp-bridge.js';

const PORT = Number(process.env.PORT || 8787);
const APP_VERSION = process.env.APP_VERSION || '0.4.47';
const PUBLIC_DIR = path.join(process.cwd(), 'public');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const AUTH_USER = process.env.AUTH_USER || '';
const AUTH_PASS = process.env.AUTH_PASS || '';
const SOURCES = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'sources.json'), 'utf8'));
const SECTIONS = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'sections.json'), 'utf8'));
const GATE = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'gate.json'), 'utf8'));

const enrollmentPreview=createEnrollmentPreview({env:process.env,appDir:fileURLToPath(new URL('.',import.meta.url)),dataDir:DATA_DIR,workspace:studioRoot});
// Do not pass the native preview helper path or preview flag to vendor children.
delete process.env.CS_CLI_ENROLLMENT_PREVIEW;delete process.env.CS_CLI_ENROLLMENT_HELPER;
const app = express();
app.disable('x-powered-by');

/* 日志：trace 贯穿 + 访问日志（0.4.25）。
   trace 放最前，保证后续所有中间件/错误都带同一个 request id。 */
app.use(traceMiddleware);
app.use((req, res, next) => {
  const start = process.hrtime.bigint();
  const isApi = req.path.startsWith('/api/');
  const noisy = req.path === '/api/health' || /\.(js|css|png|jpg|svg|ico|woff2?)$/i.test(req.path);
  res.on('finish', () => {
    if (!isApi || noisy) return;
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const ctx = {
      method: req.method,
      path: req.originalUrl.split('?')[0],
      status: res.statusCode,
      ms: Math.round(ms * 10) / 10,
      ip: req.ip || req.socket.remoteAddress || ''
    };
    log[res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info']('http', ctx);
  });
  next();
});
app.use('/api', (req, res, next) => {
  if (process.env.CS_DESKTOP_LOCAL_ONLY === '1' && !isDesktopHttpRequest(req)) return res.status(403).json({ error: 'Desktop request rejected' });
  if(enrollmentPreview.requested){
    const allowed=(req.method==='GET'&&['/health','/runner/config','/runner/enrollment'].includes(req.path))||(req.method==='POST'&&['/runner/enrollment/preview','/runner/enrollment/confirm','/runner/enrollment/revoke'].includes(req.path));
    if(!allowed)return res.status(409).json({error:'身份登记预览：其他工作台操作已禁用'});
  }
  next();
});
app.use(express.json({ limit: '8mb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/api/health', (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM articles').get().n;
  res.json({ ok: true, version: APP_VERSION, articles: n, uptime: Math.round(process.uptime()) });
});


app.use((req, res, next) => {
  if (!AUTH_PASS || req.path === '/api/health') return next();
  const header = req.headers.authorization || '';
  const [scheme, encoded] = header.split(' ');
  if (scheme === 'Basic' && encoded) {
    const [user, pass] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
    if (user === (AUTH_USER || 'admin') && pass === AUTH_PASS) return next();
  }
  res.setHeader('WWW-Authenticate', 'Basic realm="ContentStudio"');
  res.status(401).send('Authentication required');
});

/* 运维自检用（0.4.41，scripts/doctor.mjs 读）：只如实报数，不改任何东西。
   库被服务进程独占（Windows 容器卷上外部进程打不开），所以库内状态只能由这里代读。 */
const STARTED_AT = nowStamp();
app.get('/api/system/status', (req, res) => {
  const dbBytes = ['contentstudio.db', 'contentstudio.db-wal', 'contentstudio.db-shm']
    .map(f => path.join(DATA_DIR, f)).filter(f => fs.existsSync(f))
    .reduce((s, f) => s + fs.statSync(f).size, 0);
  const backups = path.join(DATA_DIR, 'backups');
  const lastBackup = fs.existsSync(backups) ? fs.readdirSync(backups).sort().at(-1) : '';
  const count = sql => db.prepare(sql).get().n;
  const setting = k => getSetting(k, '') || '';
  res.json({
    version: APP_VERSION,
    started_at: STARTED_AT,
    uptime_s: Math.round(process.uptime()),
    node: process.version,
    in_docker: Boolean(process.env.CS_IN_DOCKER),
    tz: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
    data_dir: DATA_DIR,
    db_bytes: dbBytes,
    last_backup: lastBackup,
    running: {
      tasks: count("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','running')"),
      awaiting: count("SELECT COUNT(*) AS n FROM tasks WHERE status = 'awaiting_confirmation'"),
      agent_runs: count("SELECT COUNT(*) AS n FROM agent_runs WHERE status = 'running'"),
      pipeline_runs: count("SELECT COUNT(*) AS n FROM pipeline_runs WHERE status = 'running'"),
      oldest_at: db.prepare("SELECT MIN(created_at) AS at FROM agent_runs WHERE status = 'running'").get().at
        || db.prepare("SELECT MIN(created_at) AS at FROM pipeline_runs WHERE status = 'running'").get().at
        || ''
    },
    jobs: {
      sync: { time: setting('sync.auto_time') || '09:30', last_date: setting('sync.auto_last_date'), last_result: setting('sync.auto_last_result') },
      discover: { time: setting('discover.auto_time') || '08:50', last_date: setting('discover.auto_last_date'), last_result: setting('discover.auto_last_result') },
      media_sweep: { time: setting('media.sweep_time') || '04:30', last_date: setting('media.sweep_last_date') }
    },
    discover: discoverCounts(),
    budget: budgetInfo()
  });
});

/* 在线备份必须由持有连接的服务进程执行：
   Windows Docker 数据卷上，外部进程无法同时打开 SQLite 文件。 */
app.post('/api/admin/backup', async (req, res, next) => {
  try {
    const stamp = nowStamp().replace(/[:.]/g, '-');
    const backups = path.join(DATA_DIR, 'backups');
    const dir = path.join(backups, stamp);
    fs.mkdirSync(dir, { recursive: true });
    await backup(db, path.join(dir, 'contentstudio.db'));
    const media = path.join(DATA_DIR, 'media');
    if (fs.existsSync(media)) fs.cpSync(media, path.join(dir, 'media'), { recursive: true });
    const keep = Number(process.env.BACKUP_KEEP || 7);
    const all = fs.readdirSync(backups)
      .filter(name => fs.statSync(path.join(backups, name)).isDirectory())
      .sort();
    for (const name of all.slice(0, Math.max(0, all.length - keep))) {
      fs.rmSync(path.join(backups, name), { recursive: true, force: true });
    }
    res.json({ ok: true, path: dir, kept: Math.min(keep, all.length) });
  } catch (err) { next(err); }
});

app.use(express.static(PUBLIC_DIR, {
  index: 'index.html',
  setHeaders(res, filePath) {
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  }
}));

app.get('/media/:id/:file', (req, res) => {
  const id = Number(req.params.id);
  const file = path.basename(req.params.file);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).end();
  const abs = path.join(MEDIA_DIR, String(id), file);
  if (!abs.startsWith(MEDIA_DIR + path.sep)) return res.status(404).end();
  if (!fs.existsSync(abs)) return res.status(404).end();
  res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
  res.sendFile(abs);
});

function articleRow(row) {
  if (!row) return null;
  const { content_md, ...rest } = row;
  return rest;
}

function articleDetail(row) {
  if (!row) return null;
  return {
    ...row,
    html: renderMarkdown(row.content_md),
    covers: coverHistory(row.id),
    wechat_drafts: draftHistory(row.id)
  };
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* ---------------- articles ---------------- */
app.get('/api/articles', (req, res) => {
  const { status = '', q = '', platform = '', limit = '100', offset = '0' } = req.query;
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  if (platform && platform !== 'all') { where.push('platform = ?'); params.push(platform); }
  if (q) { where.push('(title LIKE ? OR topic LIKE ? OR type LIKE ?)'); const like = `%${q}%`; params.push(like, like, like); }
  const sql = `SELECT id,no,title,platform,status,published_at,type,topic,industry,summary,
                      cover_path,reads,shares,follows,favorites,updated_at
               FROM articles ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY (published_at IS NULL), published_at DESC, id DESC
               LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...params, Number(limit), Number(offset));
  const total = db.prepare(`SELECT COUNT(*) AS n FROM articles ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`)
    .get(...params).n;
  res.json({ total, items: rows.map(articleRow) });
});

app.get('/api/articles/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: '文章不存在' });
  res.json(articleDetail(row));
});

app.post('/api/articles', (req, res) => {
  const { title, platform = 'wechat', content_md = '', summary = '', type = '', topic = '', industry = '' } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: '标题不能为空' });
  if (!['wechat', 'xiaohongshu'].includes(platform)) return res.status(400).json({ error: '平台不合法' });
  const t = String(title).trim();
  const titleNorm = normTitle(t);
  if (db.prepare('SELECT id FROM articles WHERE title_norm = ?').get(titleNorm)) {
    return res.status(409).json({ error: '已存在同名文章' });
  }
  const info = db.prepare(`INSERT INTO articles(title,title_norm,platform,status,content_md,summary,type,topic,industry,source)
                           VALUES(?,?,?,'draft',?,?,?,?,?,'manual')`)
    .run(t, titleNorm, platform, content_md, summary, type, topic, industry);
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(articleDetail(row));
});

app.patch('/api/articles/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '文章不存在' });
  const b = req.body || {};
  const allowed = ['title', 'content_md', 'summary', 'type', 'topic', 'industry', 'platform', 'status', 'cover_path'];
  const sets = [], params = [];
  for (const k of allowed) {
    if (b[k] === undefined) continue;
    if (k === 'platform' && !['wechat', 'xiaohongshu'].includes(b[k])) return res.status(400).json({ error: '平台不合法' });
    if (k === 'title') {
      const t = String(b[k]).trim();
      if (!t) return res.status(400).json({ error: '标题不能为空' });
      const tn = normTitle(t);
      const dup = db.prepare('SELECT id FROM articles WHERE title_norm = ? AND id <> ?').get(tn, id);
      if (dup) return res.status(409).json({ error: '已存在同名文章' });
      sets.push('title = ?', 'title_norm = ?'); params.push(t, tn);
      continue;
    }
    sets.push(`${k} = ?`); params.push(b[k]);
  }
  if (!sets.length) return res.json(articleDetail(row));
  sets.push("updated_at = datetime('now','localtime')");
  db.prepare(`UPDATE articles SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  res.json(articleDetail(db.prepare('SELECT * FROM articles WHERE id = ?').get(id)));
});

app.post('/api/articles/:id/publish', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM articles WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '文章不存在' });
  const b = req.body || {};
  // 闸门由服务端重算（0.4.41）：不再信前端传来的 gate_verdict；要人工确认的项逐项核对
  const gate = assertGate(id, Array.isArray(b.manual_confirmed) ? b.manual_confirmed : []);
  const published_at = String(b.published_at || today()).slice(0, 10);
  const url = String(b.url || '').trim().slice(0, 500);
  transaction(() => {
    db.prepare("UPDATE articles SET status='published', published_at=?, updated_at=datetime('now','localtime') WHERE id=?")
      .run(published_at, id);
    db.prepare(`INSERT INTO publications(article_id,platform,url,published_at,gate_verdict,manual_publish,gate_json)
                VALUES(?,?,?,?,?,'confirmed_by_user',?)`)
      .run(id, row.platform, url, published_at, 'PASS', JSON.stringify(gate));
  });
  res.json(articleDetail(db.prepare('SELECT * FROM articles WHERE id = ?').get(id)));
});

/* D-1 闸门逐项判定：发布登记弹层打开时拉一次，让用户看到脚本项结果与内链建议 */
app.get('/api/gate/check/:id', (req, res) => {
  res.json(runGate(req.params.id));
});

app.post('/api/articles/:id/archive', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT id FROM articles WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '文章不存在' });
  db.prepare("UPDATE articles SET status='archived', updated_at=datetime('now','localtime') WHERE id=?").run(id);
  res.json({ ok: true });
});

app.post('/api/render', (req, res) => {
  const { markdown = '', format = '' } = req.body || {};
  // format=wechat：按账号定稿排版渲染（含底部签名块），预览与推草稿箱同一份样式
  res.json({ html: format === 'wechat' ? renderWechat(markdown) : renderMarkdown(markdown) });
});

/* ---------------- overview / metrics ---------------- */
app.get('/api/overview', (req, res) => {
  const t = db.prepare(`SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status='published' THEN 1 ELSE 0 END) AS published,
      SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) AS drafts,
      SUM(CASE WHEN status='archived' THEN 1 ELSE 0 END) AS archived,
      SUM(CASE WHEN status='published' AND reads IS NOT NULL THEN 1 ELSE 0 END) AS measured,
      COALESCE(SUM(reads),0) AS reads,
      COALESCE(SUM(shares),0) AS shares,
      COALESCE(SUM(follows),0) AS follows,
      COALESCE(SUM(favorites),0) AS favorites
    FROM articles`).get();
  const avg = t.measured ? Math.round(t.reads / t.measured) : 0;
  const latest = db.prepare(`SELECT id,no,title,platform,status,published_at,type,topic,reads,shares,follows,cover_path
      FROM articles WHERE status='published' ORDER BY published_at DESC, id DESC LIMIT 6`).all();
  const top = db.prepare(`SELECT id,title,published_at,reads,shares,follows,type,topic
      FROM articles WHERE status='published' AND reads IS NOT NULL ORDER BY reads DESC LIMIT 5`).all();
  const pendingTopics = db.prepare("SELECT COUNT(*) AS n FROM topics WHERE status='undecided'").get().n;
  const pendingDrafts = db.prepare("SELECT COUNT(*) AS n FROM articles WHERE status IN ('draft','scheduled')").get().n;
  // 最近一篇在写的稿：总览的「继续创作」指向它（此前指向的是最新已发布稿，进去是只读）
  const latestDraft = db.prepare(`SELECT id,title,updated_at FROM articles WHERE status IN ('draft','scheduled')
      ORDER BY updated_at DESC, id DESC LIMIT 1`).get() || null;
  res.json({
    totals: { ...t, avg, shareRate: t.reads ? +(t.shares / t.reads * 100).toFixed(2) : 0 },
    latest, top, pendingTopics, pendingDrafts, latestDraft,
    coverage: t.published ? +(t.measured / t.published * 100).toFixed(1) : 0,
    lastImport: getSetting('last_import_at'),
    sourceRange: getSetting('source_range')
  });
});

app.get('/api/metrics', (req, res) => {
  const articles = db.prepare(`SELECT id,no,title,published_at,type,topic,reads,shares,follows,favorites,
      CASE WHEN reads>0 THEN ROUND(shares*100.0/reads,2) ELSE NULL END AS share_rate
      FROM articles WHERE status='published'
      ORDER BY (published_at IS NULL), published_at DESC, id DESC`).all();
  const byType = db.prepare(`SELECT COALESCE(NULLIF(type,''),'未分类') AS type, COUNT(*) AS n,
      ROUND(AVG(reads),0) AS avg_reads, MAX(reads) AS max_reads
      FROM articles WHERE status='published' AND reads IS NOT NULL GROUP BY type ORDER BY avg_reads DESC`).all();
  // 发布节奏：按周聚合篇数。直接返回每周真实起止日期（min/max），前端不用猜 %Y-%W 周编号的含义。
  const byWeek = db.prepare(`SELECT strftime('%Y-%W', published_at) AS week, COUNT(*) AS n,
      SUM(COALESCE(reads,0)) AS reads,
      MIN(published_at) AS week_start, MAX(published_at) AS week_end
      FROM articles WHERE status='published' AND published_at IS NOT NULL GROUP BY week ORDER BY week`).all();
  // 阅读来源：read_sources 是「滚动 30 天窗口 × 场景」的快照，窗口互相重叠，
  // 不能全表平铺（旧版返回 210 行），也不能跨窗口求和。只取最新一个完整窗口
  // 的各场景构成并算占比，才是「阅读从哪来」的正确口径。
  const win = db.prepare(`SELECT period_end FROM read_sources
      GROUP BY period_end ORDER BY COUNT(DISTINCT scene) DESC, period_end DESC LIMIT 1`).get();
  const sourceRows = win ? db.prepare(`SELECT scene,reads,shares,period_start,period_end
      FROM read_sources WHERE period_end=? ORDER BY reads DESC`).all(win.period_end) : [];
  const sourceTotal = sourceRows.reduce((s, r) => s + (r.reads || 0), 0);
  const sources = sourceRows.map(r => ({ ...r,
    pct: sourceTotal ? +(r.reads * 100 / sourceTotal).toFixed(1) : 0 }));
  const followerRows = db.prepare(`SELECT source, SUM(follows) AS follows, SUM(unfollows) AS unfollows
      FROM follower_sources GROUP BY source ORDER BY follows DESC`).all();
  const followerTotal = followerRows.reduce((s, f) => s + (f.follows || 0), 0);
  const followers = followerRows.map(f => ({ ...f,
    pct: followerTotal ? +(f.follows * 100 / followerTotal).toFixed(1) : 0 }));
  const measured = articles.filter(a => a.reads != null).length;
  const trend = db.prepare(`SELECT date,reads_people,reads,shares_people,shares,follows,cumulative_follows
      FROM metrics_overview ORDER BY date DESC LIMIT 14`).all().reverse();
  const csv = {
    dir: IMPORT_DIR,
    files: discoverSources(IMPORT_DIR).map(s => ({ label: s.label, file: s.file, mtime: s.mtime, rows: null })),
    lastImport: getSetting('last_csv_import_at') || ''
  };
  const extra = {
    publishRecords: db.prepare('SELECT COUNT(*) n FROM wechat_publish_records').get().n,
    articleDetails: db.prepare('SELECT COUNT(*) n FROM article_details').get().n,
    comments: db.prepare('SELECT COUNT(*) n FROM article_comments').get().n
  };
  res.json({
    articles, byType, byWeek, sources, followers, trend, csv, extra,
    lastFullSync: getSetting('sync.full_last_at') || '',
    coverage: articles.length ? +(measured / articles.length * 100).toFixed(1) : 0
  });
});

app.get('/api/insights', (req, res) => {
  const rows = db.prepare(`SELECT id,title,type,topic,published_at,reads,shares,follows
      FROM articles WHERE status='published' AND reads IS NOT NULL ORDER BY reads DESC`).all();
  const items = [];
  if (rows.length) {
    const top = rows[0];
    items.push({
      id: 'INS-TOP', tone: 'green',
      finding: `《${top.title}》累计 ${top.reads} 阅读，是当前最高`,
      basis: `已登记指标的 ${rows.length} 篇中排名第一 · ${top.published_at || '日期未登记'}`,
      target: '选题', action: '优先复用该题材与开头结构', confidence: 'high'
    });
    const share = rows.filter(r => r.reads >= 300 && r.shares > 0)
      .map(r => ({ ...r, rate: r.shares / r.reads }))
      .sort((a, b) => b.rate - a.rate)[0];
    if (share) {
      items.push({
        id: 'INS-SHARE', tone: 'amber',
        finding: `分享率最高的是《${share.title}》，${(share.rate * 100).toFixed(1)}%`,
        basis: `阅读 ${share.reads} · 分享 ${share.shares} · 仅统计阅读 ≥300 的篇目`,
        target: '创作', action: '把这套开头与转发钩子做成模板', confidence: 'medium'
      });
    }
    const types = new Map();
    for (const r of rows) {
      const k = r.type || '未分类';
      const v = types.get(k) || { n: 0, sum: 0 };
      v.n++; v.sum += r.reads; types.set(k, v);
    }
    const bestType = [...types.entries()].sort((a, b) => (b[1].sum / b[1].n) - (a[1].sum / a[1].n))[0];
    if (bestType) {
      items.push({
        id: 'INS-TYPE', tone: '',
        finding: `「${bestType[0]}」的篇均阅读最高：${Math.round(bestType[1].sum / bestType[1].n)}`,
        basis: `${bestType[1].n} 篇 · 篇均口径`,
        target: '选题', action: '下一轮案例位优先排这个类型', confidence: 'medium'
      });
    }
    const measured = rows.length;
    const total = db.prepare("SELECT COUNT(*) AS n FROM articles WHERE status='published'").get().n;
    items.push({
      id: 'INS-COVERAGE', tone: 'rose',
      finding: `指标覆盖 ${measured}/${total} 篇（${Math.round(measured / total * 100)}%），缺口会影响结论`,
      basis: '文章累计 / 明细 / 周复盘三处口径合并后仍缺数的篇目',
      target: '运营', action: '从公众号后台补齐缺失篇目的阅读与分享', confidence: 'high'
    });
  }
  const statuses = new Map(db.prepare('SELECT insight_id,status FROM insight_status').all().map(r => [r.insight_id, r.status]));
  res.json({
    items: items.map(i => ({ ...i, status: statuses.get(i.id) || 'undecided' })),
    lastImport: getSetting('last_import_at')
  });
});

app.post('/api/insights/:id/adopt', (req, res) => {
  const id = String(req.params.id);
  const status = (req.body || {}).status;
  if (!['adopted', 'rejected', 'undecided'].includes(status)) return res.status(400).json({ error: '状态不合法' });
  db.prepare(`INSERT INTO insight_status(insight_id,status) VALUES(?,?)
      ON CONFLICT(insight_id) DO UPDATE SET status=excluded.status, updated_at=datetime('now','localtime')`)
    .run(id, status);
  res.json({ ok: true });
});

/* ---------------- topics ---------------- */
const titleSimilarity = textSimilarity;

/** 已发对账自动退役（免登录）：待拍板选题命中站内已发布文章 → 自动移入 E·退役/暂缓 留档。
    判定优先 source_article_id（权威链路，标题可能已被提炼改写），退而求其次才用标题相似度。
    数据来源 = 站内已发文章表（微信同步 + 导入共建），不依赖桥登录态。容器启动与每次同步完成后各扫一遍。 */
function retirePublishedDupTopics() {
  const pubs = db.prepare("SELECT id, title, title_norm, published_at, reads FROM articles WHERE status = 'published'").all();
  const undecided = db.prepare("SELECT id, title, risk, source_article_id FROM topics WHERE status='undecided' AND section != 'E'").all();
  let retired = 0;
  for (const t of undecided) {
    const tn = normTitle(t.title);
    // 1) 权威：来源文章已发表（source_article_id 直连）
    let hit = t.source_article_id
      ? pubs.find(p => p.id === t.source_article_id)
      : null;
    // 2) 兜底：标题归一化相同 / 前 12 字一致 / 相似度达标
    if (!hit) {
      const tn2 = normTitle(t.title);
      hit = pubs.find(p => {
        const pn = p.title_norm || normTitle(p.title);
        return pn && tn2 && (pn === tn2 || pn.slice(0, 12) === tn2.slice(0, 12) || titleSimilarity(pn, tn2) >= 0.75);
      });
    }
    if (!hit) continue;
    const date = hit.published_at ? String(hit.published_at).slice(0, 10) : '';
    const note = `该题原型已于${date}发表（阅读 ${hit.reads ?? '未登记'}）· 站内已发对账自动退役`;
    db.prepare(`UPDATE topics SET section = 'E',
        risk = CASE WHEN IFNULL(risk,'') = '' THEN ? ELSE risk || ' · ' || ? END
        WHERE id = ? AND risk NOT LIKE '%自动退役%'`).run(note, note, t.id);
    retired++;
  }
  return retired;
}

app.get('/api/topics', (req, res) => {
  const { section = '', status = '', } = req.query;
  const where = [], params = [];
  if (section) { where.push('section = ?'); params.push(section); }
  if (status) { where.push('status = ?'); params.push(status); }
  const rows = db.prepare(`SELECT t.*, a.title AS article_title, a.reads AS article_reads,
      a.published_at AS article_published_at, a.status AS article_status
      FROM topics t LEFT JOIN articles a ON a.id = t.source_article_id
      ${where.length ? 'WHERE ' + where.map(x => 't.' + x).join(' AND ') : ''}
      ORDER BY t.id DESC`).all(...params);
  // 已发查重：来源文章已发表，或标题与已发文章相似（同题改写也能命中）
  const pubs = db.prepare("SELECT id, title, title_norm, published_at, reads FROM articles WHERE status = 'published'").all();
  const DUP_SIM = 0.55;
  res.json({
    items: rows.map(r => {
      let dup = null;
      if (r.article_status === 'published') {
        dup = { article_id: r.source_article_id, title: r.article_title, published_at: r.article_published_at, reads: r.article_reads, via: '来源文章' };
      } else if (r.title) {
        const tnorm = normTitle(r.title);
        let best = null;
        for (const p of pubs) {
          const score = Math.max(titleSimilarity(tnorm, p.title_norm),
            titleSimilarity(tnorm.slice(0, 12), (p.title_norm || '').slice(0, 12)));
          if (score >= DUP_SIM && (!best || score > best.score)) {
            best = { article_id: p.id, title: p.title, published_at: p.published_at, reads: p.reads, score: +score.toFixed(2) };
          }
        }
        if (best) dup = { ...best, via: '标题相似' };
      }
      return { ...r, refs: JSON.parse(r.refs_json || '[]'), five_dim: JSON.parse(r.five_dim_json || '[]'), dup_published: dup };
    })
  });
});

app.post('/api/topics', (req, res) => {
  const { section = 'A', title, angle = '', risk = '', five_dim = [3, 3, 3, 3, 3], source_article_id = null } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: '选题标题不能为空' });
  if (!/^[A-F]$/.test(section)) return res.status(400).json({ error: '分区必须是 A–F' });
  // 已发查重预警：与已发文章同题/高度相似的选题，创建时即提示（不阻塞——复盘复用是合法动作）
  const tnorm = normTitle(title);
  let dup = null;
  for (const p of db.prepare("SELECT id, title, title_norm, published_at, reads FROM articles WHERE status = 'published'").all()) {
    const score = Math.max(titleSimilarity(tnorm, p.title_norm),
      titleSimilarity(tnorm.slice(0, 12), (p.title_norm || '').slice(0, 12)));
    if (score >= 0.55 && (!dup || score > dup.score)) {
      dup = { article_id: p.id, title: p.title, published_at: p.published_at, reads: p.reads, score: +score.toFixed(2) };
    }
  }
  const info = db.prepare(`INSERT INTO topics(section,title,angle,status,refs_json,five_dim_json,risk,source_article_id)
      VALUES(?,?,?,'undecided','[]',?,?,?)`)
    .run(section, String(title).trim(), angle, JSON.stringify(five_dim), risk, source_article_id);
  res.status(201).json({ id: info.lastInsertRowid, dup_published: dup });
});

/** 物理删除选题（与弃用不同：弃用保留记录可恢复，删除不可恢复）。级联不涉及稿件。 */
app.delete('/api/topics/:id', (req, res) => {
  const out = db.prepare('DELETE FROM topics WHERE id = ?').run(Number(req.params.id));
  if (!out.changes) return res.status(404).json({ error: '选题不存在或已删除' });
  res.json({ ok: true });
});

app.patch('/api/topics/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM topics WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '选题不存在' });
  const b = req.body || {};
  const sets = [], params = [];
  for (const k of ['section', 'title', 'angle', 'status', 'risk']) {
    if (b[k] === undefined) continue;
    sets.push(`${k} = ?`); params.push(b[k]);
  }
  if (b.status && !['undecided', 'adopted', 'rejected'].includes(b.status)) return res.status(400).json({ error: '状态不合法' });
  if (!sets.length) return res.json({ ok: true });
  sets.push("updated_at = datetime('now','localtime')");
  db.prepare(`UPDATE topics SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  res.json({ ok: true });
});

/* ---------------- assets / sources ---------------- */
app.get('/api/assets', (req, res) => {
  const rows = db.prepare(`SELECT id,title,published_at,reads,cover_path,media_dir
      FROM articles WHERE cover_path IS NOT NULL AND status IN ('published','draft','scheduled')
      ORDER BY published_at DESC, id DESC`).all();
  res.json({ items: rows });
});

app.get('/api/sources', (req, res) => {
  res.json({
    sources: SOURCES,
    sections: SECTIONS.sections,
    accountTypes: SECTIONS.accountTypes,
    gate: GATE,
    imported: {
      articles: db.prepare('SELECT COUNT(*) AS n FROM articles').get().n,
      withContent: db.prepare('SELECT COUNT(*) AS n FROM articles WHERE content_md IS NOT NULL AND length(content_md)>0').get().n,
      withMetrics: db.prepare('SELECT COUNT(*) AS n FROM articles WHERE reads IS NOT NULL').get().n,
      covers: db.prepare('SELECT COUNT(*) AS n FROM articles WHERE cover_path IS NOT NULL').get().n
    },
    lastImport: getSetting('last_import_at'),
    nickname: String(getSetting('wechat.nickname', '') || '').trim()
  });
});

/* ---------- Agent 执行器 ---------- */

app.get('/api/agent/config', (req, res) => {
  res.json({ config: publicConfig(), skills: listSkills() });
});

app.post('/api/agent/config', (req, res) => {
  const { provider, base_url, model, api_key } = req.body || {};
  if (provider) setSetting('agent.provider', String(provider));
  if (typeof base_url === 'string') setSetting('agent.base_url', base_url.trim());
  if (typeof model === 'string') setSetting('agent.model', model.trim());
  if (typeof api_key === 'string' && api_key) {
    if (api_key === '__clear__') db.prepare("DELETE FROM settings WHERE key='agent.api_key'").run();
    else setSetting('agent.api_key', api_key.trim());
  }
  res.json({ config: publicConfig() });
});

app.post('/api/agent/run', (req, res, next) => {
  try {
    const { skill, task, params } = req.body || {};
    res.status(202).json(startRun({ skill, task, params }));
  } catch (err) { next(err); }
});

app.get('/api/agent/runs', (req, res) => {
  res.json({ items: listRuns(Number(req.query.limit) || 20) });
});

app.get('/api/agent/runs/:id', (req, res) => {
  const run = getRun(req.params.id);
  if (!run) return res.status(404).json({ error: '任务不存在' });
  res.json(run);
});

/* ---------- 外部通道：代理 / 封面 / 公众号 / 一键流水线 ---------- */

const SETTING_KEYS = new Set([
  CLI_MODELS_KEY,
  'net.proxy_enabled', 'net.proxy_url', 'net.proxy_hosts',
  'image.provider', 'image.model', 'image.api_key',
  'wechat.appid', 'wechat.appsecret', 'wechat.author', 'wechat.confirm_push', 'wechat.nickname',
  'sync.auto_time', 'discover.auto_time', 'discover.track_keywords', 'discover.noise_keywords',
  'gate.banned_words', 'gate.digest_max', 'gate.overlap_fail', 'gate.overlap_warn',
  'runner.mode', 'runner.cli_provider', 'runner.cli_model', 'runner.studio_root',
  'runner.harness_url', 'runner.harness_token'
]);

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/* ---------- 免费情报源检索（选题对话数据源） ---------- */
app.get('/api/intel/sources', (req, res) => res.json({ sources: intelSourceList() }));
app.get('/api/intel/search', wrap(async (req, res) => {
  const keyword = String(req.query.keyword || '').slice(0, 120);
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 20);
  const rawSources = String(req.query.sources || '').split(',').map(s => s.trim()).filter(Boolean);
  const sources = ['hn', 'rss'].includes(rawSources[0]) ? rawSources : undefined;
  res.json(await searchIntel({ keyword, sources, limit }));
}));

function connections(req) {
  return {
    version: APP_VERSION,
    model: publicConfig(),
    image: publicImage(),
    wechat: publicWechat(),
    net: publicNet(),
    csv: {
      dir: IMPORT_DIR,
      files: discoverSources(IMPORT_DIR).length,
      lastImport: getSetting('last_csv_import_at') || ''
    },
    pipeline: { steps: ALL_STEPS.map(k => ({ key: k, label: STEP_LABELS[k] })) },
    gate: publicGateConfig(),
    discover: publicDiscover(),
    // Do not probe local executables or expose runner paths from remote/cross-origin requests.
    runner: isLocalNativeRequest(req) ? publicRunnerConfig() : { mode: "unavailable", ready: false, clis: {}, harness: {}, cli_model_profiles: {}, studio_root: "" }
  };
}

/** 赛道口径的公开部分（设置面板「⑥ 今天写什么」用）：两张词表是否用了默认、看板两个 chip 上的数、上次刷新结果。 */
function publicDiscover() {
  const custom = String(getSetting('discover.track_keywords', '') || '').trim();
  const noiseCustom = String(getSetting('discover.noise_keywords', '') || '').trim();
  return {
    custom,
    noiseCustom,
    keywords: trackKeywords().map(k => k.word),
    noise: noiseKeywords(),
    auto_time: getSetting('discover.auto_time', '08:50'),
    auto_last_date: getSetting('discover.auto_last_date', '') || '',
    auto_last_result: getSetting('discover.auto_last_result', '') || '',
    counts: discoverCounts()
  };
}

app.get('/api/connections', (req, res) => res.json(connections(req)));

app.post('/api/settings', (req,res,next) => Object.keys(req.body||{}).some(k => k.startsWith('runner.') || k === CLI_MODELS_KEY) ? localNativeRequest(req,res,next) : next(), (req, res) => {
  const body = req.body || {};
  if (Object.hasOwn(body,CLI_MODELS_KEY)) {
    try {body[CLI_MODELS_KEY]=JSON.stringify(normalizeCliProfiles(body[CLI_MODELS_KEY]));}
    catch (err) {return res.status(400).json({error:err.message});}
  }
  let changed = 0;
  for (const [k, v] of Object.entries(body)) {
    if (!SETTING_KEYS.has(k)) continue;
    if (v === '__clear__') db.prepare('DELETE FROM settings WHERE key = ?').run(k);
    else setSetting(k, String(v ?? ''));
    changed += 1;
  }
  // 赛道词表（关键词 / 噪音词）改了：已有条目的赛道相关度按新词表重算（同步，几百条，瞬间完成）
  if (Object.keys(body).some(k => k === 'discover.track_keywords' || k === 'discover.noise_keywords')) backfillTrack();
  res.json({ ok: true, changed, connections: connections(req) });
});

app.post('/api/connections/test', wrap(async (req, res) => {
  const target = (req.body || {}).target || 'all';
  const out = {};
  if (target === 'model' || target === 'all') {
    try {
      const r = await chat({
        messages: [{ role: 'user', content: '只回复两个字：连通' }],
        maxTokens: 24, temperature: 0, signal: AbortSignal.timeout(30000)
      });
      out.model = { ok: true, reply: String(r.message?.content || '').trim().slice(0, 60) || '接口已响应' };
    } catch (err) { out.model = { ok: false, message: err.message }; }
  }
  if (target === 'image' || target === 'all') {
    const c = publicImage();
    out.image = { ok: c.ready, message: c.ready ? `${c.label} / ${c.model} 已就绪` : '未配置封面通道的 API Key' };
  }
  if (target === 'wechat' || target === 'all') {
    out.wechat = await checkConnection();
  }
  res.json(out);
}));

app.get('/api/covers', (req, res) => {
  res.json({ items: coverHistory(Number(req.query.article_id) || 0) });
});

app.post('/api/covers/generate', wrap(async (req, res) => {
  const { article_id, prompt } = req.body || {};
  const out = await generateCover({ article_id, prompt: prompt || '' });
  res.json(out);
}));

/* ---------------- 发布记录 / 单篇详情（在线优先，48001 自动降级后台导出） ---------------- */

function publicationList(q = '', limit = 200) {
  const items = db.prepare(`SELECT p.*, a.title AS local_title, a.status AS article_status
      FROM wechat_publish_records p LEFT JOIN articles a ON a.id = p.article_id
      ORDER BY (p.published_at IS NULL), p.published_at DESC, p.id DESC LIMIT ?`)
    .all(Math.min(500, Math.max(1, limit)));
  const total = db.prepare('SELECT COUNT(*) n FROM wechat_publish_records').get().n;
  const matched = db.prepare('SELECT COUNT(*) n FROM wechat_publish_records WHERE article_id IS NOT NULL').get().n;
  return {
    items: q ? items.filter(r => String(r.title || '').includes(q) || String(r.msgid).includes(q)) : items,
    total, matched, unmatched: total - matched,
    lastPull: getSetting('last_publication_pull_at') || ''
  };
}

/** 单篇详情聚合：文章 + 累计 + 转化 + 发布记录 + 每日明细 + 评论 + 封面 + 草稿。 */
function articleDetailBundle(id) {
  const a = db.prepare('SELECT * FROM articles WHERE id = ?').get(id);
  if (!a) return null;
  const msgid = String(a.msgid || '');
  const key = msgid || '__none__';
  return {
    article: articleDetail(a),
    detail: db.prepare('SELECT * FROM article_details WHERE article_id=? OR msgid=? ORDER BY id DESC LIMIT 1').get(id, key),
    record: db.prepare('SELECT * FROM wechat_publish_records WHERE article_id=? OR msgid=? ORDER BY id DESC LIMIT 1').get(id, key),
    registered: db.prepare('SELECT * FROM publications WHERE article_id=? ORDER BY id DESC LIMIT 1').get(id),
    daily: db.prepare(`SELECT date,reads_people,reads,shares_people,shares,favorites,delivered FROM metrics_daily
        WHERE msgid=? OR title=? ORDER BY date DESC LIMIT 14`).all(key, a.title).reverse(),
    comments: db.prepare('SELECT * FROM article_comments WHERE article_id=? ORDER BY commented_at DESC LIMIT 30').all(id),
    covers: db.prepare('SELECT id,url,provider,model,created_at FROM cover_generations WHERE article_id=? ORDER BY id DESC LIMIT 6').all(id),
    drafts: db.prepare(`SELECT id,media_id,title,status,pushed_at FROM wechat_drafts
        WHERE article_id=? AND status<>'deleted' ORDER BY id DESC LIMIT 5`).all(id)
  };
}

app.get('/api/publications', (req, res) => {
  res.json(publicationList(String(req.query.q || ''), Number(req.query.limit) || 200));
});

app.post('/api/publications/pull', wrap(async (req, res) => {
  let source = 'wechat-api', fallback_reason = '', pulled = null, imported = null;
  try {
    pulled = await pullPublicationRecords();
  } catch (err) {
    if (!/48001|未授权/.test(err.message)) throw err;
    source = 'csv';
    fallback_reason = err.message;
    imported = importMetrics({});
  }
  setSetting('last_publication_pull_at', nowStamp());
  res.json({ source, fallback_reason, pulled, imported, ...publicationList() });
}));

app.get('/api/articles/:id/detail', (req, res) => {
  const bundle = articleDetailBundle(Number(req.params.id));
  if (!bundle) return res.status(404).json({ error: '文章不存在' });
  res.json(bundle);
});

app.post('/api/articles/:id/detail/pull', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const before = articleDetailBundle(id);
  if (!before) return res.status(404).json({ error: '文章不存在' });
  const key = String(before.record?.msgid || before.article.msgid || '');
  let source = 'wechat-api', fallback_reason = '', online = null;
  if (!key) {
    source = 'csv';
    fallback_reason = '这篇文章没有 msgid，无法调用在线单篇接口，已改用后台导出刷新';
  } else {
    try {
      online = await fetchPublishedArticle(key);
    } catch (err) {
      if (!/48001|未授权/.test(err.message)) throw err;
      source = 'csv';
      fallback_reason = err.message;
    }
  }
  // 在线接口只给正文 / 链接，指标仍以导出为准；两条通道都刷新一次数据
  const imported = importMetrics({});
  setSetting('last_detail_pull_at', nowStamp());
  res.json({ source, fallback_reason, online, imported, ...articleDetailBundle(id) });
}));

/* ---------------- 后台导出 CSV 导入（datacube 未授权时的数据主通道） ---------------- */
app.get('/api/metrics/sources', (req, res) => {
  res.json({ dir: IMPORT_DIR, items: discoverSources(IMPORT_DIR), lastImport: getSetting('last_csv_import_at') || '' });
});

app.post('/api/metrics/import', wrap(async (req, res) => {
  const { dry_run = false, overwrite = false } = req.body || {};
  const out = importMetrics({ dryRun: Boolean(dry_run), overwrite: Boolean(overwrite) });
  if (!out.files.length) {
    return res.status(400).json({ error: `没有找到后台导出的 CSV。把「发表记录 / 文章累计 / 文章明细 / 每日总览 / 阅读来源 / 关注来源 / 文章转化 / 文章评论 / 投流记录」放到 ${IMPORT_DIR}（或直接在下方上传文件）`, ...out });
  }
  res.json(out);
}));

app.post('/api/metrics/import/upload', wrap(async (req, res) => {
  const files = (req.body || {}).files;
  if (!Array.isArray(files) || !files.length) return res.status(400).json({ error: '没有收到 CSV 文件' });
  if (files.length > 12 || files.some(f => typeof f.text !== 'string' || f.text.length > 2 * 1024 * 1024)) {
    return res.status(400).json({ error: '最多 12 个 CSV，且单个文件不超过 2MB' });
  }
  const out = importMetrics({
    texts: files.map(f => ({ name: String(f.name || ''), text: f.text })),
    dryRun: Boolean((req.body || {}).dry_run),
    overwrite: Boolean((req.body || {}).overwrite)
  });
  if (!out.files.length) return res.status(400).json({ error: '文件名不在支持的九类导出之列', ...out });
  res.json(out);
}));

/* ---- 公众号后台会话通道：点拉取 → 扫码 → opencli 取数 → 网盘/平台双写 → 入库 ----
   宿主机桥不可用时 mp-status 返回 available:false，前端据此提示启动脚本，不误报为接口故障。 */
app.get('/api/metrics/mp-health', wrap(async (req, res) => res.json(await mpHealth())));
app.get('/api/metrics/mp-status', wrap(async (req, res) => {
  res.json(await mpStatus());
}));

app.post('/api/metrics/mp-login', wrap(async (req, res) => {
  res.json(await mpLogin());
}));

app.post('/api/metrics/mp-refresh', wrap(async (req, res) => {
  const scope = String((req.body || {}).scope || 'all');
  if (!['all', 'pub', 'web'].includes(scope)) return res.status(400).json({ error: 'scope 只能是 all / pub / web' });
  const out = await mpRefresh(scope);
  if (!out.ok) return res.json(out);
  try {
    out.imported = importMetrics({});
  } catch (err) {
    out.importError = err.message || String(err);
  }
  res.json(out);
}));

app.post('/api/wechat/delete-draft', wrap(async (req, res) => {
  res.json(await deleteDraft((req.body || {}).media_id));
}));

app.get('/api/wechat/drafts', wrap(async (req, res) => {
  const articleId = Number(req.query.article_id) || 0;
  let remote = null;
  let error = '';
  try {
    remote = await listRemoteDrafts(Number(req.query.offset) || 0, Number(req.query.count) || 10);
  } catch (err) { error = err.message; }
  res.json({ remote, error, local: articleId ? draftHistory(articleId) : [] });
}));

/** 复核线上草稿箱正文是否残留 Markdown（只读）。平台底层能力，运营页按钮与冒烟共用。 */
app.post('/api/wechat/audit-drafts', wrap(async (req, res) => {
  res.json(await auditDrafts({ count: (req.body || {}).count }));
}));

app.post('/api/wechat/push-draft', wrap(async (req, res) => {
  const { article_id, update_media_id = '', author = '' } = req.body || {};
  res.json(await pushDraft(article_id, { update_media_id, author }));
}));

app.post('/api/wechat/sync', wrap(async (req, res) => {
  const { mode = 'recent', days = 7, dry_run = false } = req.body || {};
  if (!['recent', 'missing'].includes(mode)) return res.status(400).json({ error: 'mode 只能是 recent 或 missing' });
  res.json(await syncAll({ mode, days: Number(days) || 7, dryRun: Boolean(dry_run) }));
}));

app.get('/api/wechat/sync/history', (req, res) => {
  res.json({
    items: db.prepare('SELECT * FROM wechat_sync_runs ORDER BY id DESC LIMIT 20').all()
  });
});

app.post('/api/pipeline/run', (req, res, next) => {
  try {
    const { article_id, steps, options } = req.body || {};
    res.status(202).json(startPipeline({ article_id, steps, options }));
  } catch (err) { next(err); }
});

app.get('/api/pipeline/runs', (req, res) => {
  res.json({ items: listPipelines(Number(req.query.limit) || 20) });
});

app.get('/api/pipeline/runs/:id', (req, res) => {
  const run = getPipeline(req.params.id);
  if (!run) return res.status(404).json({ error: '流水线任务不存在' });
  res.json(run);
});

/* ---------- 微信同步文章清单（0.4.6）——0.4.8 起改异步任务 ---------- */

/** 数据权威级第一来源：走桥的 opencli 会话通道拉本账号全量已发清单（实际刊出时间戳）。
    0.4.8 改为异步任务：全量同步约 1~2 分钟，长挂同步请求经 Docker 代理/浏览器易被掐断
    （线上实测空响应报 SyntaxError），改为 POST 立即返回 jobId + GET 轮询。 */
const wechatSyncJobs = new Map();      // jobId -> job
let wechatSyncRunningId = null;        // 同一时间只允许一个任务

function runWechatArticleSync(job, nickname, count) {
  return ownArticles(nickname, count).then(async out => {
    if (!out.ok) throw new Error(out.needLogin ? out.message
      : (out.error || `后台返回错误 ret=${out.ret}${out.errmsg ? ` ${out.errmsg}` : ''}`));
    const dateChanges = []; const createdItems = [];
    let matched = 0; let skipped = 0; let coverFilled = 0; let retired = 0; let statusFixes = 0;
    // 已有封面不重复下载：cover_path 指向 /media/<id>/<file>，落盘在 MEDIA_DIR 下；
    // 文件被手工清掉（换机/清缓存）才重新回填。远程 URL 视为可用，不覆盖。
    const coverReady = p => {
      const v = String(p || '');
      if (!v) return false;
      if (/^https?:/i.test(v)) return true;
      const rel = v.replace(/^\/media\//, '');
      const abs = path.join(MEDIA_DIR, rel);
      return abs.startsWith(MEDIA_DIR + path.sep) && fs.existsSync(abs);
    };
    const saveCover = (articleId, buf) => {
      const ext = buf[0] === 0x89 ? 'png' : (buf[0] === 0xff ? 'jpg' : null);
      if (!ext) return null;
      const dir = path.join(MEDIA_DIR, String(articleId));
      fs.mkdirSync(dir, { recursive: true });
      const file = `cover-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      fs.writeFileSync(path.join(dir, file), buf);
      return `/media/${articleId}/${file}`;
    };
    // 先按标题聚合（编辑/重复推送会产生多条清单记录），发表时刻取最早的——
    // 发表日期语义 = 首次见刊，后续更新不改发表时间
    const agg = new Map();
    for (const it of out.list || []) {
      const title = String(it.title || '').trim();
      if (!title) { skipped++; continue; }
      const tnorm = normTitle(title);
      const ms = it.publish_time ? Number(it.publish_time) * 1000 : null;
      const cur = agg.get(tnorm);
      if (!cur) agg.set(tnorm, { title, digest: it.digest || '', ms: ms ?? null, cover: it.cover || '', items: 1 });
      else {
        if (ms != null && (cur.ms == null || ms < cur.ms)) cur.ms = ms;
        if (!cur.cover && it.cover) cur.cover = it.cover;
        cur.items++;
      }
    }
    // 按见刊时刻升序处理：同稿的多条聚合记录（标题微差但前缀命中的）只认最早一条
    const entries = [...agg.entries()].map(([tnorm, g]) => ({ tnorm, ...g }))
      .sort((x, y) => (x.ms ?? Infinity) - (y.ms ?? Infinity));
    const claimed = new Set();   // 本轮已归属的稿件 id，防重复清单记录二次写入
    for (const g of entries) {
      const publishedAt = g.ms != null ? epochStamp(g.ms / 1000) : null;
      const a = db.prepare('SELECT id, published_at, status, cover_path FROM articles WHERE title_norm = ?').get(g.tnorm)
        || db.prepare(`SELECT id, published_at, status, cover_path FROM articles WHERE title_norm LIKE ? AND status != 'draft'`)
            .get(g.tnorm.slice(0, 12) + '%');
      if (a) {
        if (claimed.has(a.id)) { skipped++; continue; }   // 同稿重复记录，跳过
        claimed.add(a.id);
        matched++;
        if (publishedAt && String(a.published_at || '').slice(0, 10) !== publishedAt.slice(0, 10)) {
          dateChanges.push({ id: a.id, title: g.title.slice(0, 24), before: a.published_at, after: publishedAt });
        }
        // 状态校正（ADR-8 微信优先）：稿件出现在微信已发清单里 = 已实际发表，
        // 平台侧 draft/scheduled 一律纠正（本机索引「已推草稿箱」备注曾被误判为草稿）
        if (a.status && a.status !== 'published') {
          db.prepare("UPDATE articles SET status = 'published' WHERE id = ?").run(a.id);
          statusFixes++;
        }
        db.prepare(`UPDATE articles SET published_at = COALESCE(?, published_at),
            updated_at = datetime('now','localtime') WHERE id = ?`).run(publishedAt, a.id);
        // 封面回填：微信同步入库的稿件没有本地封面，清单里带了 CDN 地址就下载落盘
        if (!coverReady(a.cover_path) && g.cover) {
          try {
            const buf = await tryDownloadCover(g.cover);
            if (buf) {
              const saved = saveCover(a.id, buf);
              if (saved) {
                db.prepare('UPDATE articles SET cover_path = ? WHERE id = ?').run(saved, a.id);
                coverFilled++;
              }
            }
          } catch { /* 封面下载失败不阻塞同步 */ }
        }
      } else {
        // 新建前查重：12 字前缀已在本轮建过的视为同篇重复
        const dupCreate = createdItems.some(c => normTitle(c.title).slice(0, 12) === g.tnorm.slice(0, 12));
        if (dupCreate) { skipped++; continue; }
        try {
          // 新文章封面：清单带了 CDN 地址就下载落盘，失败不阻塞入库
          let coverPath = null;
          if (g.cover) {
            try { const buf = await tryDownloadCover(g.cover); if (buf) coverPath = saveCover(0, buf); } catch { /* 忽略 */ }
          }
          const info = db.prepare(`INSERT INTO articles(title, title_norm, platform, status, summary, content_md, published_at, source, cover_path)
            VALUES (?, ?, 'wechat', 'published', ?, '', ?, 'wechat-api', ?)`)
            .run(g.title.slice(0, 200), g.tnorm, String(g.digest).slice(0, 140), publishedAt, coverPath);
          const newId = Number(info.lastInsertRowid);
          if (coverPath) {
            // saveCover(0) 占位生成文件，落库后把文件挪到真实 id 目录并把路径改成 /media/<id>/...
            const from = path.join(MEDIA_DIR, '0', path.basename(coverPath));
            const toDir = path.join(MEDIA_DIR, String(newId));
            fs.mkdirSync(toDir, { recursive: true });
            fs.renameSync(from, path.join(toDir, path.basename(coverPath)));
            coverPath = `/media/${newId}/${path.basename(coverPath)}`;
            db.prepare('UPDATE articles SET cover_path = ? WHERE id = ?').run(coverPath, newId);
          }
          createdItems.push({ id: newId, title: g.title.slice(0, 26), published_at: publishedAt });
        } catch { skipped++; }   // title_norm 唯一键兜底（前缀匹配没接住的极端重名）
      }
    }
    // 发布记录日期校正：发表记录 CSV 的「发表日期」是发表动作日（定时文会早一天），
    // 以 list_ex 实际刊出时刻为准回写（msgid = appmsgid_itemidx），并计数入结果
    let recordDateFixes = 0;
    const updRecDate = db.prepare('UPDATE wechat_publish_records SET published_at = ? WHERE msgid = ?');
    for (const it of out.list || []) {
      if (!it.appmsgid || it.publish_time == null) continue;
      const stamp = epochStamp(it.publish_time);
      if (!stamp) continue;
      const msgid = `${it.appmsgid}_${it.itemidx || 1}`;
      const rec = db.prepare('SELECT published_at FROM wechat_publish_records WHERE msgid = ?').get(msgid);
      if (rec && rec.published_at && rec.published_at.slice(0, 10) !== stamp.slice(0, 10)) {
        updRecDate.run(stamp, msgid);
        recordDateFixes++;
      }
    }
    // 已发对账自动退役（0.4.22）：待拍板选题命中微信已发清单 = 该题已发表过，
    // 自动移入 E·退役/暂缓 留档（复盘价值保留），不再占待拍板队列冒充新题
    retired += retirePublishedDupTopics();
    setSetting('wechat.nickname', nickname);
    job.result = { nickname: out.nickname || nickname, fetched: (out.list || []).length,
      accountTotal: out.app_msg_cnt ?? null, matched, created: createdItems, dateChanges,
      recordDateFixes, statusFixes, coverFilled, retired, skipped };
    job.status = 'done';
  }).catch(err => {
    job.status = 'error';
    job.error = err.message || String(err);
  }).finally(() => {
    job.finishedAt = nowStamp();
    if (wechatSyncRunningId === job.id) wechatSyncRunningId = null;
    // 只保留最近 20 个任务
    const ids = [...wechatSyncJobs.keys()];
    while (ids.length > 20) { wechatSyncJobs.delete(ids.shift()); }
  });
}

/** 文章清单同步的一行摘要：一键更新、每日自动同步与运营页单项同步共用同一口径。 */
function articleSyncSummary(r) {
  if (!r) return '未返回结果';
  return `拉到 ${r.fetched} 篇 · 匹配站内 ${r.matched} 篇 · 新入库 ${r.created.length} 篇`
    + (r.dateChanges.length ? ` · 校正日期 ${r.dateChanges.length} 篇` : '')
    + (r.statusFixes ? ` · 状态纠正 ${r.statusFixes} 篇` : '')
    + (r.coverFilled ? ` · 补封面 ${r.coverFilled} 篇` : '');
}

/* ---------------- 一键更新：后台取数 → 入库 → 文章清单 ----------------
   运营页只留一个按钮，每天 09:30 的自动同步也跑这同一条编排（唯一真源）。
   桥按脚本顺序执行，1~3 分钟；期间轮询桥的 /progress 让用户看到跑到哪一步。 */
const fullSyncJobs = new Map();
let fullSyncRunningId = null;
const stepText = s => s.ok ? (s.detail || '完成') : (s.detail || s.error || '未完成');

/** 一键更新的固定步骤：顺序与桥 SCOPES.all 的脚本顺序一致，前 5 步由桥回报、后 2 步平台侧补。
 *  先摆出来是为了让进度条从一开始就有完整清单，而不是空等一行字。 */
const SYNC_STEP = '双写同步（网盘 + 平台各一份）';
const FULL_SYNC_PLAN = [
  '每日数据 / 趋势 / 来源', '发表记录', '文章评论', '单篇转化详情',
  SYNC_STEP, '写入平台数据库', '文章清单 / 日期校正'
];
/** 旧桥（0.4.23 前）把双写步骤叫「双写同步」，且成功时不回报；统一成一步，避免出现「排队中」假象。 */
const normLabel = l => String(l).startsWith('双写同步') ? SYNC_STEP : String(l);

async function runFullSync(job, { nickname = '', count = 100 } = {}) {
  const own = [];       // 平台侧步骤（入库 / 文章清单）
  let bridge = [];      // 桥侧步骤（取数 / 双写）
  const publish = () => {
    const byLabel = new Map([...bridge, ...own].map(s => [s.label, s]));
    job.steps = FULL_SYNC_PLAN.map(label => byLabel.get(label) || { label, ok: null, detail: '' });
    // 口径若在桥侧新增了步骤，追加在末尾，不吞掉
    for (const s of [...bridge, ...own]) if (!FULL_SYNC_PLAN.includes(s.label)) job.steps.push(s);
    job.failed = job.steps.filter(s => s.ok === false).length;
  };
  publish();
  try {
    job.phase = '正在从公众号后台取数';
    const ticker = setInterval(async () => {
      const p = await mpProgress();
      if (!p || (!p.running && !(p.done || []).length)) return;
      bridge = (p.done || []).map(d => ({ label: normLabel(d.label), ok: d.ok, detail: stepText(d) }));
      job.current = p.current || '';
      publish();
    }, 4000);
    let out;
    try { out = await mpRefresh('all'); }
    finally { clearInterval(ticker); }
    if (!out.ok) throw new Error(out.needLogin ? '公众号后台未登录，请扫码后重试'
      : (out.message || out.error || '后台取数失败'));
    bridge = (out.steps || []).map(s => ({ label: normLabel(s.label), ok: s.ok, detail: stepText(s) }));
    // refresh 整体成功 = 桥已复制完九类；旧桥不在 steps 里回报这一步，这里补上（失败项上面已自带）
    if (!bridge.some(s => s.label === SYNC_STEP)) {
      bridge.push({ label: SYNC_STEP, ok: true, detail: `${(out.copied || []).length} 类导出已复制` });
    }
    job.current = '';
    publish();

    job.phase = '正在写入平台数据库';
    try {
      const imported = importMetrics({});
      job.imported = imported;
      own.push({ label: '写入平台数据库', ok: true, detail: `${imported.files?.length ?? 0} 类导出已入库` });
    } catch (err) {
      own.push({ label: '写入平台数据库', ok: false, detail: String(err.message || err).slice(0, 200) });
    }
    publish();

    job.phase = '正在拉本账号文章清单';
    if (nickname) {
      const sub = { id: `${job.id}-articles`, status: 'running', startedAt: nowStamp(), finishedAt: null, result: null, error: null };
      await runWechatArticleSync(sub, nickname, count);
      job.articles = sub.result;
      own.push(sub.status === 'done'
        ? { label: '文章清单 / 日期校正', ok: true, detail: articleSyncSummary(sub.result) }
        : { label: '文章清单 / 日期校正', ok: false, detail: sub.error || '同步失败' });
    } else {
      own.push({ label: '文章清单 / 日期校正', ok: true, detail: '未设置账号昵称，已跳过（设置里补昵称后自动包含）' });
    }
    publish();

    job.phase = '';
    job.status = 'done';
    setSetting('sync.full_last_at', nowStamp());
  } catch (err) {
    job.status = 'error';
    job.error = String(err.message || err).slice(0, 240);
  } finally {
    job.finishedAt = nowStamp();
    job.current = '';
    publish();
    if (fullSyncRunningId === job.id) fullSyncRunningId = null;
    const ids = [...fullSyncJobs.keys()];
    while (ids.length > 20) fullSyncJobs.delete(ids.shift());
  }
}

/** 一键更新：一个按钮跑完整条链。长任务，POST 拿 jobId 后轮询进度。 */
app.post('/api/metrics/full-sync', (req, res) => {
  if (fullSyncRunningId) return res.status(409).json({ error: '正在更新，请稍候', jobId: fullSyncRunningId });
  const nickname = String((req.body || {}).nickname || getSetting('wechat.nickname', '') || '').trim();
  const job = {
    id: 'full-' + Date.now().toString(36), status: 'running', phase: '准备中', current: '',
    steps: [], failed: 0, startedAt: nowStamp(), finishedAt: null,
    imported: null, articles: null, error: null
  };
  fullSyncJobs.set(job.id, job);
  fullSyncRunningId = job.id;
  runFullSync(job, { nickname, count: 100 });
  res.status(202).json({ ok: true, jobId: job.id });
});

app.get('/api/metrics/full-sync/:jobId', (req, res) => {
  const job = fullSyncJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: '更新任务不存在或已过期' });
  res.json({ ok: true, ...job });
});

/** 每日自动同步（0.4.18）：每天 sync.auto_time（默认 09:30）自动跑整条链——
    取数(scope=all)→双写→入库→文章清单同步→发布记录日期校正。
    登录态失效当日静默跳过（次日重试；手动点任意拉取按钮会引导扫码）；
    当日去重靠 sync.auto_last_date，结果记录在 sync.auto_last_result。 */
let autoSyncBusy = false;
async function autoDailySync() {
  if (autoSyncBusy) return;
  autoSyncBusy = true;
  const today = nowStamp().slice(0, 10);
  try {
    setSetting('sync.auto_last_date', today);   // 先占位，防同日重入
    const job = {
      id: 'auto-' + Date.now().toString(36), status: 'running', phase: '', current: '',
      steps: [], failed: 0, startedAt: nowStamp(), finishedAt: null,
      imported: null, articles: null, error: null
    };
    await runFullSync(job, { nickname: getSetting('wechat.nickname', ''), count: 100 });
    if (job.status !== 'done') throw new Error(job.error || '取数失败');
    const failed = job.steps.filter(s => s.ok === false).map(s => s.label);
    setSetting('sync.auto_last_result', `${nowStamp()} 成功 · ${job.steps.length} 步`
      + (failed.length ? ` · 未完成：${failed.join('、')}` : ''));
  } catch (err) {
    setSetting('sync.auto_last_result', `${nowStamp()} 未完成：${String(err.message || err).slice(0, 120)}`);
  } finally {
    autoSyncBusy = false;
  }
}
if(!enrollmentPreview.requested) setInterval(() => {
  const hm = nowStamp().slice(11, 16);
  if (hm < getSetting('sync.auto_time', '09:30')) return;
  if (getSetting('sync.auto_last_date', '') === nowStamp().slice(0, 10)) return;
  autoDailySync();
}, 60_000);

/** 媒体保留期清理（C1-② 0.4.33 增补）：每天 media.sweep_time（默认 04:30）清过期音视频与孤儿上传目录。 */
if(!enrollmentPreview.requested) setInterval(() => {
  const today = nowStamp().slice(0, 10);
  if (nowStamp().slice(11, 16) < getSetting('media.sweep_time', '04:30')) return;
  if (getSetting('media.sweep_last_date', '') === today) return;
  setSetting('media.sweep_last_date', today);
  try {
    const r = sweepExpiredMedia();
    log.info('media sweep done', r);
  } catch (err) {
    log.warn('media sweep failed', { error: String(err.message || err).slice(0, 200) });
  }
}, 60_000);

/** 每日热点流刷新（0.4.41）：每天 discover.auto_time（默认 08:50）拉一次多源榜单，
    给「今天写什么」的每日候选备料。只读公开榜单与订阅流，不碰桥、不碰公众号后台。
    结果如实记在 discover.auto_last_result；失败不重试刷屏，面板上手动刷新即可。 */
let discoverBusy = false;
async function autoDailyDiscover() {
  if (discoverBusy) return;
  discoverBusy = true;
  try {
    setSetting('discover.auto_last_date', nowStamp().slice(0, 10));   // 先占位，防同日重入
    const out = await refreshDiscover();
    setSetting('discover.auto_last_result', `${nowStamp()} 入库 ${out.imported} 条`
      + (out.errors.length ? ` · 失败源：${out.errors.map(e => e.source).join('、')}` : ''));
  } catch (err) {
    setSetting('discover.auto_last_result', `${nowStamp()} 未完成：${String(err.message || err).slice(0, 120)}`);
  } finally {
    discoverBusy = false;
  }
}
if(!enrollmentPreview.requested) setInterval(() => {
  if (nowStamp().slice(11, 16) < getSetting('discover.auto_time', '08:50')) return;
  if (getSetting('discover.auto_last_date', '') === nowStamp().slice(0, 10)) return;
  autoDailyDiscover();
}, 60_000);

app.post('/api/articles/sync-from-wechat', (req, res) => {
  const nickname = String((req.body || {}).nickname
    || getSetting('wechat.nickname', '') || process.env.WECHAT_NICKNAME || '').trim();
  if (!nickname) return res.status(400).json({ error: '第一次使用请填写本账号昵称（会保存，之后不再询问）' });
  if (wechatSyncRunningId) return res.status(409).json({ error: '已有同步任务在进行中', jobId: wechatSyncRunningId });
  const count = Math.min(Math.max(Number((req.body || {}).count) || 100, 1), 200);
  const job = { id: 'wsync-' + Date.now().toString(36), status: 'running',
    startedAt: nowStamp(), finishedAt: null, result: null, error: null };
  wechatSyncJobs.set(job.id, job);
  wechatSyncRunningId = job.id;
  runWechatArticleSync(job, nickname, count);
  res.status(202).json({ ok: true, jobId: job.id });
});

app.get('/api/articles/sync-from-wechat/:jobId', (req, res) => {
  const job = wechatSyncJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: '同步任务不存在或已过期' });
  res.json({ ok: true, status: job.status, error: job.error, result: job.result,
    startedAt: job.startedAt, finishedAt: job.finishedAt });
});

/* ---------- 对标账号内容（0.4.2）---------- */

/* ---------- 对标账号内容（0.4.2）---------- */

/* ---------- 爆款样本与脚本拆解卡（C1-② 0.4.29，逻辑在 lib/samples.js，C1-③ 起任务链共用）---------- */

app.get('/api/media/status', wrap(async (req, res) => {
  res.json(await mediaStatus());
}));

app.post('/api/media/start',localNativeRequest,wrap(async(req,res)=>{
  res.json(await startLocalMediaBridge(DATA_DIR));
}));

app.get('/api/samples', (req, res) => {
  const items = listSamples();
  res.json({ items, total: items.length });
});

app.post('/api/samples/import', wrap(async (req, res) => {
  const out = await startSampleImport(req.body || {});
  res.status(out.reused ? 202 : 202).json({ ok: true, ...out });
}));

/* 用户上传文件（抖音 / 小红书 / 视频号等其余平台唯一合规取媒体方式，C1-② ⑤）。
   raw body 直接是文件字节；元数据走 query。桥在宿主机处理共享卷里的这个文件。 */
app.post('/api/samples/upload', express.raw({ type: () => true, limit: '220mb' }), wrap(async (req, res) => {
  const q = req.query || {};
  const out = await startSampleUpload({
    buffer: Buffer.isBuffer(req.body) ? req.body : null,
    filename: String(q.filename || ''),
    title: q.title ? String(q.title).slice(0, 200) : undefined,
    platform: q.platform ? String(q.platform).slice(0, 24) : undefined,
    transcribe: q.transcribe !== 'false'
  });
  res.status(202).json({ ok: true, ...out });
}));

app.get('/api/samples/:id/status', wrap(async (req, res) => {
  const sample = getSample(req.params.id);
  if (!sample) return res.status(404).json({ error: '样本不存在' });
  res.json(await pollSampleStatus(sample));
}));

app.get('/api/samples/:id', (req, res) => {
  const detail = sampleDetail(req.params.id);
  if (!detail) return res.status(404).json({ error: '样本不存在' });
  res.json(detail);
});

app.post('/api/samples/:id/clean', wrap(async (req, res) => {
  const sample = getSample(req.params.id);
  if (!sample) return res.status(404).json({ error: '样本不存在' });
  const out = await cleanSampleTranscript(sample, (req.body || {}).force === true);
  res.json(out);
}));

app.post('/api/samples/:id/teardown', wrap(async (req, res) => {
  const sample = getSample(req.params.id);
  if (!sample) return res.status(404).json({ error: '样本不存在' });
  const out = await generateSampleCard(sample);
  res.json({ ok: true, card: out.card });
}));

app.post('/api/samples/:id/card', (req, res) => {
  const sample = getSample(req.params.id);
  if (!sample) return res.status(404).json({ error: '样本不存在' });
  res.json(setCardStatus(sample.id, String((req.body || {}).action || '')));
});

app.delete('/api/samples/:id', (req, res) => {
  const sample = getSample(req.params.id);
  if (!sample) return res.status(404).json({ error: '样本不存在' });
  deleteSample(sample.id);
  res.json({ ok: true, deleted: sample.title || sample.bvid || sample.id });
});

/* ---------- 发现爆款（C3 0.4.32）---------- */

app.get('/api/discover/sources', (req, res) => {
  res.json({ sources: discoverSourceList() });
});

app.get('/api/discover/items', (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const source = String(req.query.source || '');
  const sort = req.query.sort === 'recent' ? 'recent' : 'score';
  // 默认只看赛道内（0.4.41）；?track=0 看全部。counts 给「只看赛道 / 全部」两个 chip 标数
  const track = req.query.track !== '0';
  res.json({ items: listDiscover({ limit, source, sort, track }), track, counts: discoverCounts() });
});

app.post('/api/discover/refresh', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await refreshDiscover(Array.isArray(b.sources) ? b.sources : null));
}));

app.post('/api/discover/import', (req, res) => {
  const rows = Array.isArray((req.body || {}).items) ? (req.body || {}).items : [];
  if (!rows.length) return res.status(400).json({ error: 'items 不能为空（数组，title/url 必填）' });
  if (rows.length > 500) return res.status(400).json({ error: '单次最多 500 行' });
  res.json(importRankItems(rows));
});

/* 对标账号分组：改组名 */
app.patch('/api/benchmark/accounts/:id', wrap(async (req, res) => {
  const row = db.prepare('SELECT id FROM benchmark_accounts WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: '对标账号不存在' });
  const group = String((req.body || {}).group_name || '').trim().slice(0, 40);
  db.prepare('UPDATE benchmark_accounts SET group_name = ? WHERE id = ?').run(group, row.id);
  res.json({ ok: true, group_name: group });
}));

/* ---------- 对话大脑与任务账（C1-③ 0.4.30）---------- */

app.get('/api/brain/messages', (req, res) => {
  const q = Number(req.query.conversation_id) || 0;
  const conversationId = (q && conversationExists(q)) ? q : ensureConversation();
  res.json({ items: listMessages(conversationId, 20), budget: budgetInfo(), conversationId });
});

/* 会话历史：列表（标题取首条用户消息）+ 新建；切换 = 前端带 conversation_id 调 messages / chat */
app.get('/api/brain/conversations', (req, res) => {
  res.json({ items: listConversations(), current: ensureConversation() });
});
app.post('/api/brain/conversations', (req, res) => {
  const title = String((req.body || {}).title || '').trim();
  res.json({ ok: true, id: createConversation(title || null) });
});
app.delete('/api/brain/conversations/:id', wrap(async (req, res) => {
  const allowNativeCleanup = isLocalNativeRequest(req);
  const result = deleteConversation(req.params.id, { allowNativeCleanup });
  res.json({ ok: true, ...result });
}));

/* 技能生态（0.4.36）：内置技能 + 用户导入（app/data/skills/*.md，丢文件即识别）；
   wired = 已在 agents.json 挂白名单、可被大脑派活的技能 id。重扫接口刷新缓存。 */
app.get('/api/brain/skills', (req, res) => {
  let wired = [];
  try {
    wired = Object.keys(JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config', 'agents.json'), 'utf8')).skills || {});
  } catch (err) { log.warn('agents.json 读取失败', { error: String(err.message || err) }); }
  const items = listSkills().map(s => ({ ...s, wired: wired.includes(s.id) }));
  res.json({ items, wired });
});
app.post('/api/brain/skills/reload', (req, res) => {
  res.json({ ok: true, items: rescanSkills() });
});

app.post('/api/brain/chat', wrap(async (req, res) => {
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ error: '说点什么吧' });
  const conversationId = Number((req.body || {}).conversation_id) || null;
  const attachmentIds = Array.isArray((req.body || {}).attachment_ids)
    ? (req.body || {}).attachment_ids.map(Number).filter(Boolean).slice(0, 8) : [];
  res.json(await brainTurn(text.slice(0, 2000), conversationId, attachmentIds));
}));

/* ---------- 对话附件（0.4.40）：对话框粘贴 / 上传，落库可下载；ASR 口子预留 ---------- */

const ATTACH_OK_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.pdf', '.txt', '.md', '.csv', '.docx', '.xlsx', '.pptx', '.mp4', '.m4a', '.mp3', '.wav', '.zip'];
app.post('/api/brain/attachments', express.raw({ type: () => true, limit: '60mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '附件内容为空' });
  const base = path.basename(String(req.query.filename || 'file.bin')).replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(-80) || 'file.bin';
  const ext = path.extname(base).toLowerCase();
  if (!ATTACH_OK_EXT.includes(ext)) return res.status(400).json({ error: `不支持的附件类型 ${ext || '(无后缀)'}` });
  const conversationId = Number(req.query.conversation_id) || null;
  const dir = path.join(DATA_DIR, 'attachments', `${conversationId || 'u'}-${Date.now().toString(36)}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, base), req.body);
  const info = db.prepare('INSERT INTO attachments (conversation_id, name, rel_path, bytes, mime) VALUES (?, ?, ?, ?, ?)')
    .run(conversationId, base, path.relative(DATA_DIR, path.join(dir, base)).replace(/\\/g, '/'), req.body.length, String(req.query.mime || '').slice(0, 80));
  res.status(201).json({ ok: true, id: Number(info.lastInsertRowid), name: base, bytes: req.body.length });
}));
app.get('/api/brain/attachments', (req, res) => {
  const rows = db.prepare('SELECT id, conversation_id, name, bytes, mime, created_at FROM attachments ORDER BY id DESC LIMIT 50').all();
  res.json({ items: rows });
});
app.get('/api/brain/attachments/:id/download', (req, res) => {
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: '附件不存在' });
  const abs = path.join(DATA_DIR, row.rel_path);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: '附件文件缺失' });
  res.download(abs, row.name);
});
app.post('/api/brain/asr', (req, res) => {
  res.status(501).json({ error: '语音识别（ASR）通道尚未接入：按钮与接口已预留，接 ZCode 语音或本地 whisper 后开放' });
});

app.get('/api/brain/state', (req, res) => {
  res.json(brainState(Number(req.query.conversation_id) || null));
});

/* 今天写什么（0.4.41）：赛道内热点聚成的候选方向 + 账号类型表现，纯规则统计、不调模型。 */
app.get('/api/brain/brief', (req, res) => {
  res.json(dailyBrief(Math.min(Math.max(Number(req.query.limit) || 3, 1), 8)));
});

/* 面板按钮直接派活（0.4.41）：不绕模型，入参校验、任务账、确认卡与 delegate 工具同一套。
   模型未配置而这件事需要模型 → 400，如实告诉用户，不留注定失败的任务。 */
app.post('/api/brain/delegate', (req, res) => {
  const b = req.body || {};
  res.json(delegateDirect({
    agent: String(b.agent || ''),
    input: b.input && typeof b.input === 'object' ? b.input : {},
    title: b.title ? String(b.title).slice(0, 80) : '',
    conversation_id: Number(b.conversation_id) || null
  }));
});

app.get('/api/tasks', (req, res) => {
  res.json({ items: listTasks(20) });
});

app.get('/api/tasks/:id', (req, res) => {
  const t = getTask(req.params.id);
  if (!t) return res.status(404).json({ error: '任务不存在' });
  res.json(t);
});

app.post('/api/tasks/:id/cancel', (req, res) => {
  res.json(cancelTask(req.params.id));
});

app.post('/api/tasks/:id/confirm', (req, res) => {
  res.json(confirmTask(req.params.id, String((req.body || {}).action || '')));
});

/* 启动钩子：重启后把 queued/running 的任务标为 interrupted（§3.4） */
markInterruptedTasks();

/* 启动钩子（0.4.41 补）：面板按钮走的旧执行器（agent_runs / pipeline_runs）重启后同样会留下
   running，此前没人清理——真实库里有两条从 2026-11-17 一直挂到评审当天。 */
function markStaleRuns() {
  const note = '平台重启时任务还在运行，已中断；需要的话重新发起';
  const stamp = nowStamp();
  const a = db.prepare("UPDATE agent_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'").run(note, stamp).changes;
  const p = db.prepare("UPDATE pipeline_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'").run(note, stamp).changes;
  if (a || p) log.warn('stale runs interrupted on boot', { agent_runs: a, pipeline_runs: p });
  return { agent_runs: a, pipeline_runs: p };
}
markStaleRuns();
// 启动钩子（0.4.41）：赛道关键词可能改过（设置面板在别的进程里改、或上次改完还没重算），启动时统一重算一遍
try { backfillTrack(); } catch (err) { log.warn('backfill track failed', { error: String(err.message || err) }); }

/** 删除稿件（物理移除）：已发布稿件不可删（保数据完整），仅限草稿/未命名测试稿。 */
app.delete('/api/articles/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT id, status, title FROM articles WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '稿件不存在' });
  if (row.status === 'published') return res.status(400).json({ error: '已发布稿件不可删除（保数据完整），如需下架请改状态为 archived' });
  db.prepare('DELETE FROM articles WHERE id = ?').run(id);
  db.prepare('DELETE FROM cover_generations WHERE article_id = ?').run(id);
  db.prepare('DELETE FROM wechat_drafts WHERE article_id = ?').run(id);
  res.json({ ok: true, deleted: row.title });
});

app.get('/api/benchmark/accounts', (req, res) => {
  const items = db.prepare(`
    SELECT a.id, a.name, a.fakeid IS NOT NULL AND a.fakeid != '' AS fakeidReady,
           a.note, a.enabled, a.last_pull_at, a.created_at,
           (SELECT COUNT(*) FROM benchmark_articles b WHERE b.account_id = a.id) AS articles
    FROM benchmark_accounts a ORDER BY a.created_at DESC`).all();
  res.json({ items });
});

app.post('/api/benchmark/accounts', wrap(async (req, res) => {
  const name = String((req.body || {}).name || '').trim();
  if (!name) return res.status(400).json({ error: '账号名称不能为空' });
  const dup = db.prepare('SELECT id FROM benchmark_accounts WHERE name = ?').get(name);
  if (dup) return res.status(400).json({ error: `「${name}」已在对标列表里` });
  let fakeid = null;
  let resolvedVia = '';
  try {
    const found = await benchmarkSearch(name);
    const list = found.list || [];
    const exact = list.find(x => x.nickname === name);
    const pick = exact || list[0];
    if (pick && pick.fakeid) { fakeid = pick.fakeid; resolvedVia = exact ? '精确匹配' : `近似匹配（${pick.nickname}）`; }
  } catch { /* 桥不可用：允许只登记名称，首次拉取时再回填 fakeid */ }
  const out = db.prepare('INSERT INTO benchmark_accounts(name, fakeid, note) VALUES (?, ?, ?)')
    .run(name, fakeid, String((req.body || {}).note || ''));
  res.json({ id: Number(out.lastInsertRowid), fakeid, resolvedVia, fakeidResolved: Boolean(fakeid) });
}));

app.delete('/api/benchmark/accounts/:id', (req, res) => {
  const id = Number(req.params.id);
  const acct = db.prepare('SELECT id, name FROM benchmark_accounts WHERE id = ?').get(id);
  if (!acct) return res.status(404).json({ error: '对标账号不存在' });
  db.prepare('DELETE FROM benchmark_accounts WHERE id = ?').run(id);
  db.prepare('DELETE FROM benchmark_articles WHERE account_id = ?').run(id);
  res.json({ ok: true, deleted: acct.name });
});

app.post('/api/benchmark/accounts/:id/pull', wrap(async (req, res) => {
  const acct = db.prepare('SELECT * FROM benchmark_accounts WHERE id = ?').get(Number(req.params.id));
  if (!acct) return res.status(404).json({ error: '对标账号不存在' });
  const count = Math.min(Number((req.body || {}).count) || 20, 50);
  let fakeid = acct.fakeid;
  if (!fakeid) {
    const found = await benchmarkSearch(acct.name);
    const list = found.list || [];
    const pick = list.find(x => x.nickname === acct.name) || list[0];
    if (!pick || !pick.fakeid) throw new Error(`后台搜索没有找到「${acct.name}」，请核对账号名`);
    fakeid = pick.fakeid;
  }
  const out = await benchmarkList(fakeid, count);
  if (!out.ok) {
    const why = out.needLogin ? out.message
      : Number(out.ret) === 200013 ? '后台频控（ret=200013），请稍后再拉或减少篇数'
      : `后台返回错误 ret=${out.ret}${out.errmsg ? ` ${out.errmsg}` : ''}${out.error ? ` ${out.error}` : ''}`;
    throw new Error(why);
  }
  let added = 0;
  // 新内容追踪（C3）：先把该账号旧标记清零，本次新入库的行标 is_new=1
  db.prepare('UPDATE benchmark_articles SET is_new = 0 WHERE account_id = ?').run(acct.id);
  for (const a of out.list || []) {
    const r = upsertBenchmarkArticle({
      account_id: acct.id, account_name: acct.name,
      title: a.title || '(未取到标题)', url: a.link,
      published_at: epochStamp(a.publish_time),
      digest: a.digest || '', cover: a.cover || '', fetched_via: 'bridge'
    });
    if (r.created) {
      added += 1;
      db.prepare('UPDATE benchmark_articles SET is_new = 1, first_seen_at = datetime(\'now\',\'localtime\') WHERE id = ?').run(r.id);
    }
  }
  db.prepare('UPDATE benchmark_accounts SET last_pull_at = datetime(\'now\',\'localtime\'), fakeid = ? WHERE id = ?').run(fakeid, acct.id);
  res.json({
    ok: true, account: acct.name, fetched: (out.list || []).length, added,
    accountTotal: out.app_msg_cnt ?? null, stoppedEarly: (out.list || []).length < count,
    note: (out.list || []).length < count ? '列表提前返回（频控或没有更多），历史文章可再次拉取' : ''
  });
}));

app.post('/api/benchmark/import-url', wrap(async (req, res) => {
  const url = String((req.body || {}).url || '').trim();
  if (!url) return res.status(400).json({ error: '请粘贴文章链接' });
  if (!isMpArticleUrl(url)) return res.status(400).json({ error: '只支持 mp.weixin.qq.com 文章链接（避免抓取任意网页）' });
  const parsed = await fetchArticlePage(url);
  let accountId = null;
  const acctName = String((req.body || {}).account_name || '').trim() || parsed.accountName;
  if (acctName) {
    const acct = db.prepare('SELECT id FROM benchmark_accounts WHERE name = ?').get(acctName);
    if (acct) accountId = acct.id;
  }
  const r = upsertBenchmarkArticle({
    account_id: accountId, account_name: acctName,
    title: parsed.title, url,
    published_at: parsed.publishedAt || null, digest: parsed.digest || '',
    cover: parsed.cover || '', content_html: parsed.contentHtml,
    content_text: parsed.contentText, fetched_via: 'manual',
    content_fetched_at: nowStamp().slice(0, 16)
  });
  res.json({
    ok: true, id: r.id, created: r.created, title: parsed.title,
    account: acctName || '(未识别)', publishedAt: parsed.publishedAt || null,
    chars: parsed.contentText.length
  });
}));

app.get('/api/benchmark/articles', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const offset = Number(req.query.offset) || 0;
  const accountId = Number(req.query.account_id) || 0;
  const where = accountId ? 'WHERE account_id = ?' : '';
  const items = db.prepare(`
    SELECT id, account_name, title, url, published_at, digest, cover, fetched_via,
           (content_html != '') AS has_content
    FROM benchmark_articles ${where} ORDER BY published_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...(accountId ? [accountId] : []), limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM benchmark_articles ${where}`)
    .get(...(accountId ? [accountId] : [])).n;
  res.json({ items, total });
});

app.get('/api/benchmark/articles/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM benchmark_articles WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: '文章不存在' });
  res.json(row);
});

app.delete('/api/benchmark/articles/:id', (req, res) => {
  const out = db.prepare('DELETE FROM benchmark_articles WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: out.changes > 0 });
});

/* ---------- 双模执行引擎（本地 CLI: agy/codex/claude ↔ 商业化 qianzhi-harness）---------- */

app.get('/api/runner/config', localNativeRequest, (req, res) => {
  res.json({...publicRunnerConfig(req.query.refresh === '1'),enrollmentPreview:enrollmentPreview.requested});
});
app.get('/api/runner/enrollment',localNativeRequest,(req,res)=>res.json(enrollmentPreview.state()));
app.post('/api/runner/enrollment/preview',localNativeRequest,wrap(async(req,res)=>{
  try{res.json(enrollmentPreview.preview(req.body));}catch(e){res.status(e.status||400).json({error:'无法登记此文件身份'});}
}));
app.post('/api/runner/enrollment/confirm',localNativeRequest,wrap(async(req,res)=>{
  try{res.json(await enrollmentPreview.confirm(req.body));}catch(e){res.status(e.status||400).json({error:'无法确认文件身份'});}
}));
app.post('/api/runner/enrollment/revoke',localNativeRequest,wrap(async(req,res)=>{
  try{res.json(enrollmentPreview.revoke(req.body));}catch(e){res.status(e.status||400).json({error:'无法撤销登记'});}
}));
function enrollmentPreviewOnly(req,res,next){
  if(enrollmentPreview.requested)return res.status(409).json({error:'此预览仅登记文件身份，未授权模型、登录、安装或执行'});
  next();
}

app.post('/api/runner/model-selection', localNativeRequest, (req,res) => {
  const {provider,model,effort}=req.body||{};
  const profiles=readCliProfiles(getSetting(CLI_MODELS_KEY,''));
  if (!Object.hasOwn(profiles,provider)) return res.status(400).json({error:'Invalid CLI provider'});
  try {
    profiles[provider]={...profiles[provider],model,effort};
    const normalized=normalizeCliProfiles(profiles);
    setSetting(CLI_MODELS_KEY,JSON.stringify(normalized));
    res.json({ok:true,selection:normalized[provider]});
  } catch(err){res.status(400).json({error:err.message});}
});

app.get('/api/runner/jobs', localNativeRequest, (req, res) => {
  res.json({ items: listRunnerJobs(req.query.limit) });
});

app.get('/api/runner/jobs/:id', localNativeRequest, (req, res) => {
  const job = getRunnerJob(req.params.id);
  if (!job) return res.status(404).json({ error: '执行任务不存在' });
  res.json(job);
});

app.post('/api/brain/cli-chat', localNativeRequest, enrollmentPreviewOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const text = String(b.text || '').trim();
  const attIds = Array.isArray(b.attachment_ids) ? b.attachment_ids.map(Number).filter(Boolean) : [];
  if (!text && !attIds.length) return res.status(400).json({ error: '消息不能为空' });
  const approvedWorkspace = resolveRunnerWorkspace(b.workspace ?? '');

  let cid = Number(b.conversation_id) || null;
  if (!cid || !conversationExists(cid)) cid = ensureConversation();

  const convRow = db.prepare('SELECT title FROM conversations WHERE id = ?').get(cid);
  if (convRow && (!convRow.title || convRow.title === '新对话')) {
    db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run((text || '附件对话').slice(0, 28), cid);
  }

  const atts = attIds.length
    ? db.prepare(`SELECT id, name, rel_path, bytes, mime FROM attachments WHERE id IN (${attIds.map(() => '?').join(',')})`).all(...attIds)
    : [];

  const useMode = b.mode === 'qianzhi_harness' ? 'qianzhi_harness' : 'local_cli';
  const useProvider = String(b.provider || (useMode === 'qianzhi_harness' ? 'qianzhi_harness' : 'agy'));
  const useSkill = String(b.skill || '');

  // 原生会话续接（与 Orca / AGY CLI 相同原理）：每个 ContentStudio 会话绑定自己的原生 CLI session_id，
  // 后续轮次直接 --resume 续接，零手工拼提示词、完整保留工具记忆与服务端 prompt cache。
  const sessKey = `conv.cli_session.${cid}.${useProvider}`;
  const savedSessionId = useMode === 'local_cli' && useProvider!=='codebuddy' ? String(getSetting(sessKey, '') || '').trim() : '';
  if (useMode === 'local_cli' && db.prepare("SELECT 1 FROM settings WHERE key LIKE ? AND value='1' LIMIT 1").get(`conv.cli_deleted.${cid}.%`)) {
    return res.status(409).json({ error: '这条对话已开始清理原生会话，请先完成删除或新建对话' });
  }

  const attBlock = atts.length
    ? `\n\n附带文件：\n${atts.map(a => `- ${a.name} (${path.join(DATA_DIR, a.rel_path)})`).join('\n')}`
    : '';

  let cliPrompt = `${text || '请查看附带文件'}${attBlock}`;
  // 仅当还没有原生 session_id 且该会话已有内置大脑历史消息时，首轮附带极简上下文交接
  if(useProvider==='codebuddy'){
    const prevMsgs=listMessages(cid,16).filter(m=>m.content&&(m.role==='user'||m.role==='brain')).slice(-12);
    if(prevMsgs.length){const ctx=prevMsgs.map(m=>({role:m.role==='brain'?'assistant':'user',content:String(m.content).slice(0,1200)}));cliPrompt='当前对话的本地历史（仅用于理解上下文）：\n'+JSON.stringify(ctx)+'\n\n当前用户消息：'+cliPrompt;}
  }else if (!savedSessionId) {
    const prevMsgs = listMessages(cid, 8).filter(m => m.content && (m.role === 'user' || m.role === 'brain')).slice(-4);
    if (prevMsgs.length) {
      const ctxLines = prevMsgs.map(m => `${m.role === 'user' ? '用户' : '助手'}：${String(m.content).slice(0, 260)}`).join('\n');
      cliPrompt = `（交接前情）\n${ctxLines}\n\n（当前消息）${cliPrompt}`;
    }
  }

  const userMsgId = appendMessage(
    cid, 'user', 'text', text || '（看附件）',
    atts.length ? { attachments: atts.map(a => ({ id: a.id, name: a.name, bytes: a.bytes })) } : null
  );

  const saveSession = (sid) => {
    if (sid && useMode === 'local_cli' && useProvider!=='codebuddy') setSetting(sessKey, String(sid).trim());
  };

  const job = startRunnerJob({
    mode: useMode,
    provider: useProvider,
    skill: useSkill,
    title: (text || '对话任务').slice(0, 36),
    prompt: cliPrompt,
    workspace: approvedWorkspace,
    resumeSessionId: savedSessionId,
    onSessionId: saveSession
  });

  const assistantMsgId = appendMessage(cid, 'brain', 'cli_run', job.clean_reply || '', {
    runner_job_id: job.id,
    mode: job.mode,
    provider: job.provider,
    skill: job.skill || '',
    status: job.status,
    session_id: savedSessionId,
    exit_code: job.exit_code ?? null,
    error: job.error || ''
  });
  bindJobToChatMessage(job.id, {
    messageId: assistantMsgId,
    conversationId: cid,
    mode: job.mode,
    provider: job.provider,
    skill: job.skill || '',
    onSessionId: saveSession
  });

  res.status(201).json({
    ok: true,
    conversationId: cid,
    userMessageId: userMsgId,
    assistantMessageId: assistantMsgId,
    resumedSession: Boolean(savedSessionId),
    job
  });
}));

app.post('/api/runner/dispatch', localNativeRequest, enrollmentPreviewOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const job = startRunnerJob({
    mode: b.mode,
    provider: b.provider,
    skill: String(b.skill || '').trim(),
    title: String(b.title || '').trim(),
    prompt: String(b.prompt || '').trim(),
    workspace: b.workspace ?? ''
  });
  res.status(202).json(job);
}));

app.post('/api/runner/jobs/:id/cancel', localNativeRequest, (req, res) => {
  const job = cancelRunnerJob(req.params.id);
  if (!job) return res.status(404).json({ error: '执行任务不存在' });
  res.json(job);
});

app.post('/api/runner/install', localNativeRequest, enrollmentPreviewOnly, wrap(async (req, res) => {
  const provider = String((req.body || {}).provider || '').trim();
  const job = installLocalCli(provider);
  res.status(202).json(job);
}));

app.post('/api/runner/login', localNativeRequest, enrollmentPreviewOnly, wrap(async (req, res) => {
  const provider = String((req.body || {}).provider || '').trim();
  const job = loginLocalCli(provider);
  res.status(202).json(job);
}));

app.post('/api/runner/test', localNativeRequest, enrollmentPreviewOnly, wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await testRunnerConnection({ mode: b.mode, provider: b.provider }));
}));

/* ---------- 本地视频与 AI 资产中台（对接 CreatorVideoStudio）---------- */

app.get('/api/video-assets', (req, res) => {
  res.json(listVideoAssets());
});

app.get('/api/video-assets/project/:slug', (req, res) => {
  res.json(getVideoProjectDetail(req.params.slug));
});

app.delete('/api/video-assets/project/:slug', wrap(async (req, res) => {
  // Local filesystem mutation is explicitly a same-origin loopback action.
  const peer=req.socket.remoteAddress || '';
  let allowed=false;
  try {
    const host=new URL('http://'+req.headers.host);
    allowed=['127.0.0.1','localhost','[::1]'].includes(host.hostname)
      && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)
      && (!req.headers.origin || new URL(req.headers.origin).host===host.host);
  } catch {}
  if (!allowed) return res.status(403).json({error:'请在本机 ContentStudio 操作视频工程删除'});
  res.json(deleteVideoProject(req.params.slug));
}));

app.put('/api/video-assets/project/:slug/script', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(saveVideoProjectScript(req.params.slug, {
    scriptMd: b.scriptMd,
    title: b.title,
    hookLine: b.hookLine,
    expectedScriptMd: b.expectedScriptMd
  }));
}));

app.post('/api/video-assets/projects', wrap(async (req, res) => {
  const b = req.body || {};
  const created = createVideoProject({
    slug: b.slug,
    title: b.title,
    productHook: b.productHook,
    hookLine: b.hookLine,
    tags: b.tags
  });
  res.status(201).json(created);
}));

app.post('/api/video-assets/project/:slug/gate', wrap(async (req, res) => {
  const result = await runVideoProjectGate(req.params.slug);
  res.json(result);
}));

app.get('/api/video-assets/project/:slug/publish-manifest', wrap(async (req, res) => {
  res.json(getProjectPublishManifest(req.params.slug));
}));

app.post('/api/video-assets/project/:slug/stage-publish', wrap(async (req, res) => {
  const b = req.body || {};
  const manifest = getProjectPublishManifest(req.params.slug);
  if (!manifest.videoPath) {
    return res.status(400).json({ error: '当前工程尚未生成可发布的成片 MP4，请先完成混剪渲染' });
  }
  const reqIds = Array.isArray(b.platforms) && b.platforms.length
    ? b.platforms.map(String)
    : (b.platform ? [String(b.platform)] : manifest.platforms.map(p => p.id));
  const selected = manifest.platforms.filter(p => reqIds.includes(p.id));
  if (!selected.length) return res.status(400).json({ error: '未选择有效的目标发布平台' });

  const results = [];
  for (const item of selected) {
    try {
      const r = await multiStagePublish({
        platform: item.id,
        videoPath: item.videoPath,
        coverPath: item.coverPath,
        coverPathVert: item.coverPathVert || '',
        srtPath: item.srtPath,
        title: item.title,
        shortTitle: item.shortTitle,
        description: item.description,
        tags: item.tags
      });
      results.push(r);
    } catch (err) {
      results.push({ ok: false, platform: item.id, name: item.name, error: err.message || String(err) });
    }
  }
  res.json({ ok: results.every(r => r.ok), slug: manifest.slug, results });
}));

app.post('/api/video-assets/sync', (req, res) => {
  res.json(syncStudioVaultToDb());
});

app.post('/api/video-assets/workspace/init', wrap(async (req, res) => {
  const dir = String((req.body || {}).dir || '').trim();
  res.json(initStudioWorkspace(dir));
}));

app.post('/api/video-assets/workspace/browse', wrap(async (req, res) => {
  const initialDir = String((req.body || {}).initialDir || '').trim();
  res.json(await browseFolderNative(initialDir));
}));

app.post('/api/video-assets/voices/:id/default', (req, res) => {
  res.json({ ok: true, voices: setDefaultVoice(req.params.id) });
});

app.post('/api/video-assets/upload', express.raw({ type: '*/*', limit: '60mb' }), wrap(async (req, res) => {
  const kind = String(req.query.kind || '').trim();
  const filename = String(req.query.filename || 'upload.bin').trim();
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!buf.length) return res.status(400).json({ error: '上传文件为空' });
  res.status(201).json(uploadVaultAsset({
    kind,
    filename,
    buffer: buf,
    name: String(req.query.name || ''),
    role: String(req.query.role || 'avatar'),
    style: String(req.query.style || ''),
    refText: String(req.query.ref_text || ''),
    note: String(req.query.note || '')
  }));
}));

app.post('/api/video-assets/tts/check', wrap(async (req, res) => {
  const text = String((req.body || {}).text || '');
  res.json(await checkScriptPronunciation(text));
}));

app.post('/api/video-assets/tts/prepare-job', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await prepareTtsJob({
    episodeId: b.episodeId,
    title: b.title,
    scriptText: b.scriptText,
    voiceId: b.voiceId,
    projectSlug: b.projectSlug,
    syncDrive: b.syncDrive !== false
  }));
}));

app.get('/api/video-assets/tts/cloud-config', (req, res) => {
  res.json({ ok: true, cloudTts: getCloudTtsConfig() });
});

app.post('/api/video-assets/tts/cloud-config', wrap(async (req, res) => {
  res.json({ ok: true, cloudTts: saveCloudTtsConfig(req.body || {}) });
}));

app.post('/api/video-assets/tts/cloud-synthesize', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await runCloudTtsJob({
    episodeId: b.episodeId,
    scriptText: b.scriptText,
    voiceId: b.voiceId,
    projectSlug: b.projectSlug
  }));
}));

// Native OAuth can only be invoked from the actual local ContentStudio origin.
function localNativeRequest(req, res, next) {
  if(!isLocalNativeRequest(req))return res.status(403).json({error:'请在本机 ContentStudio 操作'});
  res.setHeader('Cache-Control','no-store');next();
}
app.post('/api/browser/open',localNativeRequest,wrap(async(req,res)=>{
  const result=await openPreferredBrowser(req.body?.url);
  res.status(result.ok?200:result.code==='invalid_url'?400:503).json(result.ok?result:{error:result.message});
}));

app.get('/api/video-assets/drive/status',localNativeRequest,wrap(async(req,res)=>{
  res.json(await publicDriveConnection({cwd:studioRoot()}));
}));
app.post('/api/video-assets/drive/connect',localNativeRequest,wrap(async(req,res)=>{
  res.json(await startDriveConnection({cwd:studioRoot()}));
}));

app.post('/api/video-assets/colab/config', wrap(async (req, res) => {
  const b = req.body || {};
  res.json({ ok: true, colab: saveColabConfig({ notebookUrl: b.notebookUrl }) });
}));

app.post('/api/video-assets/colab/pull', wrap(async (req, res) => {
  const b = req.body || {};
  res.json(await pullColabAudio({
    jobId: b.jobId,
    projectSlug: b.projectSlug,
    remix: Boolean(b.remix)
  }));
}));


// Microphone/camera captures are local-only; no generic upload or external service.
function localRecordingRequest(req,res,next){
  let allowed=false;
  try{
    const host=new URL('http://'+req.headers.host);
    allowed=['127.0.0.1','localhost','[::1]'].includes(host.hostname)
      && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
      && (!req.headers.origin||req.headers.origin===host.origin)
      && (!req.headers['sec-fetch-site']||['same-origin','none'].includes(req.headers['sec-fetch-site']))
      && (req.method!=='POST'||(req.headers.origin===host.origin&&['audio/webm','video/webm'].includes(req.headers['content-type'])));
  }catch{}
  if(!allowed)return res.status(403).json({error:'仅限本机 ContentStudio 录制素材'});
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');next();
}
app.get('/api/video-assets/project/:slug/recordings',localRecordingRequest,wrap(async(req,res)=>res.json(listProjectRecordings(req.params.slug))));
app.post('/api/video-assets/project/:slug/recordings',localRecordingRequest,express.raw({type:['audio/webm','video/webm'],limit:'120mb'}),wrap(async(req,res)=>{
  res.status(201).json(saveProjectRecording(req.params.slug,{kind:req.query.kind,id:req.query.id,buffer:req.body,contentType:req.headers['content-type']}));
}));
app.get('/api/video-assets/project/:slug/recordings/:filename',localRecordingRequest,wrap(async(req,res)=>{
  const {full,mime}=resolveProjectRecording(req.params.slug,req.params.filename);
  res.type(mime).sendFile(full,{cacheControl:false});
}));

app.get('/api/video-assets/file', (req, res) => {
  const full = resolveStudioFile(req.query.rel);
  const ext = path.extname(full).toLowerCase();
  const mimeMap = {
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
    '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.html': 'text/html; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  const stat = fs.statSync(full);

  if (req.headers.range && ['.mp4', '.webm', '.mov', '.wav', '.mp3', '.m4a'].includes(ext)) {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range);
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': mime
    });
    fs.createReadStream(full, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Content-Type': mime
  });
  fs.createReadStream(full).pipe(res);
});

/* ---------- 多平台 7 端运营数据中台（0.4.42）---------- */

app.get('/api/multi/overview', (req, res) => {
  res.json(getMultiOverview());
});

app.get('/api/multi/status', wrap(async (req, res) => {
  res.json(await multiStatus());
}));

app.post('/api/multi/config', (req, res) => {
  res.json({ ok: true, config: saveMultiConfig(req.body || {}) });
});

app.post('/api/multi/sync', (req, res) => {
  const b = req.body || {};
  const platforms = Array.isArray(b.platforms) && b.platforms.length ? b.platforms : null;
  const job = startMultiSync(platforms);
  res.status(202).json({ ok: true, job });
});

app.get('/api/multi/sync/:id', (req, res) => {
  const job = getMultiSyncJob(req.params.id);
  if (!job) return res.status(404).json({ error: '采集任务不存在或已过期' });
  res.json({ ok: true, job });
});

app.post('/api/multi/login', wrap(async (req, res) => {
  const platform = String((req.body || {}).platform || '').trim();
  const r = await multiLogin(platform);
  if (r?.loggedIn && r?.detected && Object.keys(r.detected).length) {
    saveMultiConfig(r.detected);
  }
  res.json(r);
}));

app.post('/api/multi/login-check', wrap(async (req, res) => {
  const platform = String((req.body || {}).platform || '').trim();
  const r = await multiLoginCheck(platform);
  if (r?.loggedIn && r?.detected && Object.keys(r.detected).length) {
    saveMultiConfig(r.detected);
  }
  res.json(r);
}));

/* SPA fallback */
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  const status = err.status || 500;
  log[status >= 500 ? 'error' : 'warn']('request failed', {
    method: req.method,
    path: req.originalUrl.split('?')[0],
    status,
    error: err.message || String(err),
    stack: status >= 500 && err.stack ? String(err.stack).split('\n').slice(0, 6).join(' | ') : undefined
  });
  // 带上闸门逐项结果（发布登记被拦时，前端能直接指出是哪几项）
  res.status(status).json({ error: err.message || '服务器错误', ...(err.gate ? { gate: err.gate } : {}) });
});

const BIND_HOST = nativeBindHost();
const server = app.listen(PORT, BIND_HOST, () => {
  log.info('server started', { version: APP_VERSION, port: PORT, host: BIND_HOST, data_dir: DATA_DIR, auth: AUTH_PASS ? 'on' : 'off' });
  // 启动即扫一遍：待拍板选题命中站内已发文章的，自动退役到 E 区（免登录）
  try {
    const n = enrollmentPreview.requested ? 0 : retirePublishedDupTopics();
    if (n) log.info('已发对账', { retired: n });
  } catch (err) { log.error('已发对账退役扫描失败', { error: err.message }); }
});

process.on('SIGTERM', () => server.close(() => db.close()));
process.on('SIGINT', () => server.close(() => db.close()));
// 由隔离冒烟脚本带着 ipc 通道拉起时：脚本进程没了，服务跟着退出，不留孤儿占端口
process.on('disconnect', () => process.exit(0));
