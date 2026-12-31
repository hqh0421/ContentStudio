/**
 * 多平台运营数据中台（0.4.42）
 * 统一汇聚 7 大阵地：微信公众号 + 抖音 + 微信视频号 + 小红书 + B 站 + YouTube + X (Twitter)
 *
 * 口径铁律：
 * - 微信公众号以既有 articles + metrics_overview 为唯一真源，不重复拷贝；
 * - 其余 6 端经宿主机 mp-bridge.mjs 调 opencli 只读拉取，增量 upsert 到 platform_accounts / platform_posts；
 * - 拉取失败只记 last_error，绝不把历史已采集到的指标清零或覆盖成 0。
 */
import { db, getSetting, setSetting, transaction } from './db.js';
import { multiPull, multiStatus } from './mp-bridge.js';
import crypto from 'node:crypto';

export const PLATFORM_META = [
  { id: 'wechat',          name: '微信公众号', short: '公', color: '#07C160', coverSpec: '2.35:1 封面',   tagStyle: '深度长文 / 底部引导',     kind: 'article', viewLabel: '阅读', postLabel: '文章', metricNote: '公众号文章阅读人数（官方后台 9 类 CSV 唯一真源）' },
  { id: 'douyin',          name: '抖音',       short: '抖', color: '#111827', coverSpec: '3:4 竖 + 4:3 横', tagStyle: '零废话 5 蓝字高流池标签', kind: 'video',   viewLabel: '播放', postLabel: '视频', metricNote: '抖音创作者中心公开视频播放量 + 26 项深度留存指标（已过滤私密视频）' },
  { id: 'wechat_channels', name: '微信视频号', short: '视', color: '#FA9D3B', coverSpec: '3:4 竖封面',     tagStyle: '短标题≤16字 + 老板圈词',   kind: 'video',   viewLabel: '播放', postLabel: '视频', metricNote: '微信视频号助手播放量（互动含小红心推荐 + 大拇指赞 + 评论 + 转发）' },
  { id: 'xiaohongshu',     name: '小红书',     short: '红', color: '#FF2442', coverSpec: '3:4 竖封面',     tagStyle: '标题≤20字 + 轻干货词',    kind: 'video',   viewLabel: '观看', postLabel: '笔记', metricNote: '小红书创作者中心笔记观看数（点「体检」可看曝光数 / 封面 CTR / 均看时长）' },
  { id: 'bilibili',        name: 'B 站',       short: 'B',  color: '#00A1D6', coverSpec: '16:9 横封面',    tagStyle: '章节目录 + 8 科技词',     kind: 'video',   viewLabel: '播放', postLabel: '视频', metricNote: 'B 站公开投稿播放量与点赞 / 评论 / 收藏 / 分享数据' },
  { id: 'youtube',         name: 'YouTube',    short: 'YT', color: '#FF0000', coverSpec: '16:9 + .srt',   tagStyle: 'Chapters + 双语 + 邮箱',  kind: 'video',   viewLabel: '播放', postLabel: '视频', metricNote: 'YouTube 频道公开视频播放量' },
  { id: 'x',               name: 'X (Twitter)', short: 'X', color: '#0F1419', coverSpec: '短思考 / 贴图',  tagStyle: 'Build in Public 短贴',    kind: 'post',    viewLabel: '曝光', postLabel: '推文', metricNote: 'X 推文曝光浏览量（Impressions / Views，含文字与外链卡片贴，非视频播放）' }
];

const META_BY_ID = new Map(PLATFORM_META.map(p => [p.id, p]));
const nowStamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

export function getMultiConfig() {
  const accByPlat = (plat) => db.prepare('SELECT account_id, handle FROM platform_accounts WHERE platform = ? LIMIT 1').get(plat);
  const biliAcc = accByPlat('bilibili');
  const ytAcc = accByPlat('youtube');
  const xAcc = accByPlat('x');
  return {
    bilibiliUid: getSetting('multi.bilibili_uid', '') || String(biliAcc?.account_id || '').trim(),
    youtubeChannelId: getSetting('multi.youtube_channel_id', '') || String(ytAcc?.account_id || '').trim(),
    xHandle: getSetting('multi.x_handle', '') || String(xAcc?.handle || '').replace(/^@/, '').trim()
  };
}

export function saveMultiConfig({ bilibiliUid, youtubeChannelId, xHandle } = {}) {
  if (bilibiliUid !== undefined) setSetting('multi.bilibili_uid', String(bilibiliUid).trim());
  if (youtubeChannelId !== undefined) setSetting('multi.youtube_channel_id', String(youtubeChannelId).trim());
  if (xHandle !== undefined) setSetting('multi.x_handle', String(xHandle).replace(/^@/, '').trim());
  return getMultiConfig();
}

export function saveMultiPullResult(result, { preserveConfig = false } = {}) {
  const stamp = nowStamp();
  const upAcc = db.prepare(`
    INSERT INTO platform_accounts(platform, handle, display_name, account_id, profile_url, followers, following, post_count, total_views, status, last_error, raw_json, synced_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
    ON CONFLICT(platform) DO UPDATE SET
      handle = excluded.handle,
      display_name = CASE WHEN excluded.display_name != '' THEN excluded.display_name ELSE platform_accounts.display_name END,
      account_id = CASE WHEN excluded.account_id != '' THEN excluded.account_id ELSE platform_accounts.account_id END,
      profile_url = CASE WHEN excluded.profile_url != '' THEN excluded.profile_url ELSE platform_accounts.profile_url END,
      followers = CASE WHEN excluded.followers > 0 THEN excluded.followers ELSE platform_accounts.followers END,
      following = CASE WHEN excluded.following > 0 THEN excluded.following ELSE platform_accounts.following END,
      post_count = excluded.post_count,
      total_views = excluded.total_views,
      status = 'connected',
      last_error = '',
      raw_json = excluded.raw_json,
      synced_at = excluded.synced_at
  `);

  const upErr = db.prepare(`
    INSERT INTO platform_accounts(platform, status, last_error, synced_at)
    VALUES(?, 'error', ?, ?)
    ON CONFLICT(platform) DO UPDATE SET
      status = 'error',
      last_error = excluded.last_error,
      synced_at = excluded.synced_at
  `);

  const upPost = db.prepare(`
    INSERT INTO platform_posts(
      platform, external_id, title, url, cover_url, published_at, status, duration_sec,
      views, likes, comments, favorites, shares, completion_5s, bounce_2s, ctr, avg_view_sec, raw_json, synced_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform, external_id) DO UPDATE SET
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE platform_posts.title END,
      url = CASE WHEN excluded.url != '' THEN excluded.url ELSE platform_posts.url END,
      cover_url = CASE WHEN excluded.cover_url != '' THEN excluded.cover_url ELSE platform_posts.cover_url END,
      published_at = CASE WHEN excluded.published_at != '' THEN excluded.published_at ELSE platform_posts.published_at END,
      status = excluded.status,
      duration_sec = COALESCE(excluded.duration_sec, platform_posts.duration_sec),
      views = excluded.views,
      likes = excluded.likes,
      comments = excluded.comments,
      favorites = excluded.favorites,
      shares = excluded.shares,
      completion_5s = COALESCE(excluded.completion_5s, platform_posts.completion_5s),
      bounce_2s = COALESCE(excluded.bounce_2s, platform_posts.bounce_2s),
      ctr = COALESCE(excluded.ctr, platform_posts.ctr),
      avg_view_sec = COALESCE(excluded.avg_view_sec, platform_posts.avg_view_sec),
      raw_json = excluded.raw_json,
      synced_at = excluded.synced_at
  `);

  let postsSaved = 0;
  transaction(() => {
    for (const a of (result.accounts || [])) {
      if (!META_BY_ID.has(a.platform)) continue;
      upAcc.run(
        a.platform, a.handle || '', a.display_name || '', a.account_id || '', a.profile_url || '',
        Number(a.followers || 0), Number(a.following || 0), Number(a.post_count || 0), Number(a.total_views || 0),
        a.status || 'connected', JSON.stringify(a.raw || {}), stamp
      );
      // 自动把登录态识别出的账号标识沉淀到 settings（用户无需手动填）
      if (!preserveConfig && a.platform === 'bilibili' && a.account_id && !getSetting('multi.bilibili_uid', '')) {
        setSetting('multi.bilibili_uid', String(a.account_id).trim());
      } else if (!preserveConfig && a.platform === 'youtube' && a.account_id && !getSetting('multi.youtube_channel_id', '')) {
        setSetting('multi.youtube_channel_id', String(a.account_id).trim());
      } else if (!preserveConfig && a.platform === 'x' && a.handle && !getSetting('multi.x_handle', '')) {
        setSetting('multi.x_handle', String(a.handle).replace(/^@/, '').trim());
      }
    }
    for (const p of (result.posts || [])) {
      if (!META_BY_ID.has(p.platform) || !p.external_id) continue;
      upPost.run(
        p.platform, String(p.external_id), String(p.title || '(无标题)'),
        p.url || '', p.cover_url || '', p.published_at || '', p.status || 'published',
        p.duration_sec ?? null, Number(p.views || 0), Number(p.likes || 0), Number(p.comments || 0),
        Number(p.favorites || 0), Number(p.shares || 0),
        p.completion_5s ?? null, p.bounce_2s ?? null, p.ctr ?? null, p.avg_view_sec ?? null,
        JSON.stringify(p.raw || {}), stamp
      );
      postsSaved++;
    }
    for (const [plat, errMsg] of Object.entries(result.errors || {})) {
      if (!META_BY_ID.has(plat)) continue;
      upErr.run(plat, String(errMsg || '采集失败').slice(0, 260), stamp);
    }
  });
  setSetting('multi.last_sync_at', stamp);
  return {
    accountsSynced: (result.accounts || []).length,
    postsSaved,
    errors: result.errors || {},
    syncedAt: stamp
  };
}

export function getMultiOverview() {
  // 1) WeChat MP summary from existing canonical tables
  const wxAgg = db.prepare(`
    SELECT COUNT(*) AS n, COALESCE(SUM(reads), 0) AS reads, COALESCE(SUM(shares), 0) AS shares,
           COALESCE(SUM(follows), 0) AS follows, COALESCE(SUM(favorites), 0) AS favorites
    FROM articles WHERE status = 'published'
  `).get();
  const wxFol = db.prepare('SELECT cumulative_follows FROM metrics_overview ORDER BY date DESC LIMIT 1').get();
  const wxLast = getSetting('sync.full_last_at', '') || '';

  const wxPosts = db.prepare(`
    SELECT id, title, url, published_at, reads, shares, follows, favorites
    FROM articles WHERE status = 'published'
    ORDER BY COALESCE(published_at, '') DESC, id DESC LIMIT 20
  `).all().map(a => ({
    platform: 'wechat',
    external_id: String(a.id),
    title: a.title,
    url: a.url || `#/create?id=${a.id}`,
    published_at: a.published_at || '',
    status: 'published',
    duration_sec: null,
    views: Number(a.reads || 0),
    likes: 0,
    comments: 0,
    favorites: Number(a.favorites || 0),
    shares: Number(a.shares || 0),
    completion_5s: null,
    bounce_2s: null,
    ctr: null,
    avg_view_sec: null,
    share_rate: a.reads ? Number((a.shares || 0) / a.reads) : null,
    article_id: a.id
  }));

  // 2) Other 6 platforms from platform_accounts + platform_posts
  const accRows = db.prepare('SELECT * FROM platform_accounts').all();
  const accMap = new Map(accRows.map(r => [r.platform, r]));
  const postRows = db.prepare(`
    SELECT * FROM platform_posts
    WHERE status != 'private'
    ORDER BY COALESCE(published_at, '') DESC, views DESC LIMIT 120
  `).all();

  const accounts = PLATFORM_META.map(meta => {
    if (meta.id === 'wechat') {
      return {
        ...meta,
        handle: getSetting('wechat.nickname', '做AI落地的Hassan') || '做AI落地的Hassan',
        display_name: getSetting('wechat.nickname', '做AI落地的Hassan') || '做AI落地的Hassan',
        followers: Number(wxFol?.cumulative_follows || wxAgg?.follows || 0),
        post_count: Number(wxAgg?.n || 0),
        total_views: Number(wxAgg?.reads || 0),
        status: (wxAgg?.n || 0) > 0 ? 'connected' : 'idle',
        last_error: '',
        synced_at: wxLast,
        profile_url: 'https://mp.weixin.qq.com/'
      };
    }
    const r = accMap.get(meta.id);
    const platPosts = postRows.filter(p => p.platform === meta.id);
    const viewsSum = platPosts.reduce((s, p) => s + Number(p.views || 0), 0);
    return {
      ...meta,
      handle: r?.handle || '',
      display_name: r?.display_name || meta.name,
      account_id: r?.account_id || '',
      followers: Number(r?.followers || 0),
      post_count: platPosts.length || Number(r?.post_count || 0),
      total_views: platPosts.length ? viewsSum : Number(r?.total_views || 0),
      status: r?.status || 'idle',
      last_error: r?.last_error || '',
      synced_at: r?.synced_at || '',
      profile_url: r?.profile_url || ''
    };
  });

  const posts = [
    ...postRows.map(p => {
      let raw = {};
      try { raw = p.raw_json ? JSON.parse(p.raw_json) : {}; } catch { raw = {}; }
      return {
        ...p,
        raw,
        views: Number(p.views || 0),
        likes: Number(p.likes || 0),
        comments: Number(p.comments || 0),
        favorites: Number(p.favorites || 0),
        shares: Number(p.shares || 0),
        share_rate: p.views ? Number((p.shares || 0) / p.views) : null
      };
    }),
    ...wxPosts
  ];

  const wxReads = Number(accounts.find(a => a.id === 'wechat')?.total_views || 0);
  const xImpressions = Number(accounts.find(a => a.id === 'x')?.total_views || 0);
  const videoViews = accounts.filter(a => a.kind === 'video').reduce((s, a) => s + Number(a.total_views || 0), 0);
  const totalViews = wxReads + videoViews + xImpressions;
  const totalPosts = accounts.reduce((s, a) => s + Number(a.post_count || 0), 0);
  const totalInteractions = posts.reduce((s, p) => s + p.likes + p.comments + p.favorites + p.shares, 0);
  const connectedCount = accounts.filter(a => a.status === 'connected').length;

  return {
    lastSyncAt: getSetting('multi.last_sync_at', '') || '',
    config: getMultiConfig(),
    totals: {
      totalViews,
      wxReads,
      videoViews,
      xImpressions,
      totalPosts,
      totalInteractions,
      connectedCount,
      platformCount: PLATFORM_META.length
    },
    accounts,
    posts
  };
}

/* ---------- Async Multi-Platform Sync Jobs ---------- */
const syncJobs = new Map();
let activeSyncId = null;

/** Scoped adapter for authorized MCP operations. No changes to existing UI defaults. */
export class ScopedMultiSyncBusy extends Error {}
const externalPlatformIds = Object.freeze(PLATFORM_META.filter(p => p.id !== 'wechat').map(p => p.id));
export function validateScopedPlatforms(platforms) {
  if (!Array.isArray(platforms) || !platforms.length || platforms.length > externalPlatformIds.length ||
      new Set(platforms).size !== platforms.length || platforms.some(p => !externalPlatformIds.includes(p))) {
    throw new Error('Explicit external platform scope required');
  }
  return [...platforms];
}
function scopedBridgeResult(res, requested) {
  const allowed = new Set(requested);
  if (!res || res.ok !== true || !Array.isArray(res.requested) ||
      res.requested.length !== requested.length || new Set(res.requested).size !== requested.length ||
      res.requested.some(p => !allowed.has(p)) || !Array.isArray(res.accounts) ||
      !Array.isArray(res.posts) || res.accounts.length > requested.length || res.posts.length > 2400 ||
      !res.errors || typeof res.errors !== 'object' || Array.isArray(res.errors) ||
      [...res.accounts, ...res.posts].some(a => !a || !allowed.has(a.platform)) ||
      Object.keys(res.errors).some(p => !allowed.has(p)) ||
      new Set(res.accounts.map(a => a.platform)).size !== res.accounts.length) {
    throw new Error('Bridge response does not match authorized platform scope');
  }
  const accounts = [], posts = [], errors = {}, outcomes = {};
  for (const platform of requested) {
    const account = res.accounts.find(a => a.platform === platform);
    if (Object.hasOwn(res.errors, platform)) { errors[platform] = 'Scoped collection failed'; outcomes[platform] = 'failed'; continue; }
    if (!account || (account.status && account.status !== 'connected')) { errors[platform] = 'Scoped collection missing result'; outcomes[platform] = 'unknown'; continue; }
    accounts.push(account);
    posts.push(...res.posts.filter(p => p.platform === platform));
    outcomes[platform] = 'completed';
  }
  return { accounts, posts, errors, outcomes };
}
export function startScopedMultiSync(platforms) {
  return startMultiSync(validateScopedPlatforms(platforms), {strictScoped:true});
}
export function startMultiSync(platforms = null, {strictScoped=false} = {}) {
  if (activeSyncId) {
    const running = syncJobs.get(activeSyncId);
    if (running && running.status === 'running') { if(strictScoped)throw new ScopedMultiSyncBusy('Another collection is running'); return running; }
  }
  const cfg = getMultiConfig();
  const requested = Array.isArray(platforms) && platforms.length ? platforms : PLATFORM_META.filter(p => p.id !== 'wechat').map(p => p.id);
  const id = 'msync-' + (strictScoped ? crypto.randomUUID() : Date.now().toString(36));
  const job = {
    id,
    status: 'running',
    requested,
    startedAt: nowStamp(),
    finishedAt: null,
    summary: null,
    error: ''
  };
  syncJobs.set(id, job);
  activeSyncId = id;

  const bridgeConfig = strictScoped ? Object.fromEntries(Object.entries(cfg).filter(([k]) => ({bilibiliUid:'bilibili',youtubeChannelId:'youtube',xHandle:'x'}[k] && requested.includes({bilibiliUid:'bilibili',youtubeChannelId:'youtube',xHandle:'x'}[k])))) : cfg;
  multiPull({ platforms: requested, ...bridgeConfig }, {strictScoped}).then(res => {
    if(strictScoped){const checked=scopedBridgeResult(res,requested);job.summary={...saveMultiPullResult(checked,{preserveConfig:true}),outcomes:checked.outcomes};}
    else job.summary = saveMultiPullResult(res);
    job.status = 'done';
  }).catch(err => {
    job.status = 'error';
    job.error = String(err?.message || err).slice(0, 260);
  }).finally(() => {
    job.finishedAt = nowStamp();
    if (activeSyncId === id) activeSyncId = null;
    const keys = [...syncJobs.keys()];
    while (keys.length > 20) syncJobs.delete(keys.shift());
  });
  return job;
}

export function getMultiSyncJob(id) {
  return syncJobs.get(id) || null;
}

export { multiStatus };
