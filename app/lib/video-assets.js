/**
 * Local Video & AI Asset Hub Scanner (CreatorVideoStudio bridge)
 *
 * ContentStudio acts as the Asset & Operations Hub:
 * - Scans local CreatorVideoStudio projects/, demos/, and output/ cleanly (read-only index).
 * - Scaffolds new episode projects cleanly.
 * - Executes local video_publish_gate.py directly for live QA + 5-platform publish pack refresh.
 * - Safely resolves media files under studioRoot (strict path-traversal guard).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { db, getSetting, setSetting, transaction } from './db.js';
import { studioRoot } from './runner.js';
import { speechSpans, reviewSuggestion, applyEdits, spokenLines } from '../public/tts-script.js';
import { resolveDriveCli, checkDriveCli, runCmdCapture, runDriveWithRetry, driveFailureReason } from './drive-cli.js';
import { getCloudTtsConfig, saveCloudTtsConfig, synthesizeCloudTrack } from './cloud-tts.js';

const ALLOWED_EXT = new Set([
  '.mp4', '.webm', '.mov', '.wav', '.mp3', '.m4a',
  '.png', '.jpg', '.jpeg', '.webp', '.svg',
  '.srt', '.json', '.md', '.txt', '.html'
]);

function safeJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}

function safeText(filePath, maxChars = 60000) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const txt = fs.readFileSync(filePath, 'utf8');
    return txt.length > maxChars ? txt.slice(0, maxChars) : txt;
  } catch { return ''; }
}

function relPathStr(root, fullPath) {
  if (!fullPath || !fs.existsSync(fullPath)) return '';
  return path.relative(root, fullPath).replace(/\\/g, '/');
}

function relUrl(root, fullPath) {
  const rel = relPathStr(root, fullPath);
  if (!rel) return '';
  return `/api/video-assets/file?rel=${encodeURIComponent(rel)}`;
}

function relToUrl(rel) {
  if (!rel) return '';
  return `/api/video-assets/file?rel=${encodeURIComponent(String(rel).replace(/\\/g, '/'))}`;
}

export function resolveStudioFile(relPath) {
  const root = path.resolve(studioRoot());
  const clean = String(relPath || '').replace(/^\/+/, '');
  const full = path.resolve(root, clean);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /^\.trash(?:[\\/]|$)/i.test(rel)) {
    const err = new Error('非法路径');
    err.status = 403;
    throw err;
  }
  if (/^projects[\\/][^\\/]+[\\/]recordings(?:[\\/]|$)/i.test(rel)) throw PROJECT_DELETE_ERROR('录制素材仅限本机录制入口读取',403);
  const ext = path.extname(full).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    const err = new Error('不支持预览该文件类型');
    err.status = 403;
    throw err;
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    const err = new Error('文件不存在');
    err.status = 404;
    throw err;
  }
  return full;
}

const DRAFT_STATUSES = new Set(['draft','unpublished','ready','producing','production','making','in_progress','review','pending','failed','rendered']);
const PROJECT_DELETE_ERROR = (message,status=409) => Object.assign(new Error(message),{status});
let activeVideoOperations = 0;
async function withVideoOperation(fn) {
  activeVideoOperations++;
  try { return await fn(); } finally { activeVideoOperations--; }
}
function publicationPolicy(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) return { canDelete:false, publicationProtected:false, deleteReason:'工程状态无法确认' };
  const status = typeof project.status === 'string' ? project.status.trim().toLowerCase() : (project.status == null ? 'draft' : '');
  const platforms = project.publishedPlatforms;
  if (['published','posted','released','live','partially_published','published_partial'].includes(status) ||
      Boolean(project.publishedAt || project.published_at) || (Array.isArray(platforms) && platforms.length>0)) {
    return { canDelete:false, publicationProtected:true, deleteReason:'已发表工程不允许删除' };
  }
  if ((project.status != null && typeof project.status !== 'string') || (platforms != null && !Array.isArray(platforms)) || !DRAFT_STATUSES.has(status || 'draft')) {
    return { canDelete:false, publicationProtected:false, deleteReason:'工程发布状态待确认' };
  }
  return { canDelete:true, publicationProtected:false, deleteReason:'' };
}

function scanProjectDir(root, dirPath) {
  const slug = path.basename(dirPath);
  const metadata = safeJson(path.join(dirPath, 'project.json'));
  const proj = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const publication = publicationPolicy(metadata);
  const gate = safeJson(path.join(dirPath, 'gate-report.json'));
  const ledger = safeJson(path.join(dirPath, 'asset-ledger.json'));
  const files = fs.readdirSync(dirPath);

  const pick = (explicit, regex) => {
    if (explicit && fs.existsSync(path.join(dirPath, explicit))) return path.join(dirPath, explicit);
    const found = files.find(f => regex.test(f));
    return found ? path.join(dirPath, found) : '';
  };

  const v16 = pick(proj.video16x9, /(16x9|16比9).*\.mp4$/i) || pick('', /^(?!.*(9x16|9比16)).*\.mp4$/i);
  const v9 = pick(proj.video9x16, /(9x16|9比16).*\.mp4$/i);
  const srt = pick(proj.srtFile, /\.srt$/i);
  const c16 = pick(proj.cover16x9, /(cover.*16x9|横版封面.*16比9).*\.(png|jpg|webp)$/i) || pick('', /cover.*\.(png|jpg|webp)$/i);
  const c43 = pick(proj.cover4x3, /(cover.*4x3|4比3|抖音4比3).*\.(png|jpg|webp)$/i);
  const c34 = pick(proj.cover3x4, /(cover.*(3x4|9x16)|竖版封面).*\.(png|jpg|webp)$/i);
  const jyDraft = fs.existsSync(path.join(dirPath, 'jianying_draft', 'draft_content.json'));
  const pubPack = fs.existsSync(path.join(dirPath, 'publish-pack.md'));
  const stat = fs.statSync(dirPath);
  const pubPlatforms = Array.isArray(proj.publishedPlatforms) ? proj.publishedPlatforms : [];

  return {
    slug,
    dir: dirPath,
    episodeId: proj.episodeId || slug,
    title: proj.title || slug,
    status: publication.publicationProtected ? 'published' : (proj.status || 'draft'),
    ...publication,
    publishedAt: proj.publishedAt || '',
    durationSec: proj.durationSec ?? null,
    voiceRef: proj.voiceRef || '',
    hookLine: proj.hookLine || '',
    productHook: proj.productHook || '',
    hookFormula: proj.hookFormula || '',
    skeleton: proj.skeleton || '',
    tags: proj.tags || [],
    publishedPlatforms: pubPlatforms,
    gateStatus: gate?.status || (proj.status === 'published' ? 'PASS' : 'UNCHECKED'),
    gateFails: gate?.failCount ?? null,
    gateWarns: gate?.warnCount ?? null,
    assetCount: ledger?.assets?.length ?? 0,
    hasJianying: jyDraft,
    hasPublishPack: pubPack,
    video16x9Rel: relPathStr(root, v16),
    video16x9Url: relUrl(root, v16),
    video16x9Bytes: v16 ? fs.statSync(v16).size : 0,
    video9x16Rel: relPathStr(root, v9),
    video9x16Url: relUrl(root, v9),
    video9x16Bytes: v9 ? fs.statSync(v9).size : 0,
    srtRel: relPathStr(root, srt),
    srtUrl: relUrl(root, srt),
    cover16x9Rel: relPathStr(root, c16),
    cover16x9Url: relUrl(root, c16),
    cover4x3Rel: relPathStr(root, c43),
    cover4x3Url: relUrl(root, c43),
    cover3x4Rel: relPathStr(root, c34),
    cover3x4Url: relUrl(root, c34),
    cover9x16Url: relUrl(root, c34),
    updatedAt: stat.mtime.toISOString().slice(0, 16).replace('T', ' '),
    rawProject: proj
  };
}

/** 扫描 studioRoot/projects + vault/{voices,avatars,library} 并持久化入 SQLite 索引表 */
export function syncStudioVaultToDb({ pruneMissing = true } = {}) {
  const root = path.resolve(studioRoot());
  if (!fs.existsSync(root)) return { exists: false, initialized: false, root, counts: { projects: 0, voices: 0, avatars: 0, media: 0 } };

  const projectsDir = path.join(root, 'projects');
  const projects = fs.existsSync(projectsDir)
    ? fs.readdirSync(projectsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('_'))
        .map(d => scanProjectDir(root, path.join(projectsDir, d.name)))
    : [];

  // 1) Voices from vault/voices/voices.json (+ fallback scan of *.wav/*.mp3/*.m4a)
  const voicesDir = path.join(root, 'vault', 'voices');
  const vManifest = safeJson(path.join(voicesDir, 'voices.json')) || {};
  const voices = [];
  const seenVoiceFiles = new Set();
  for (const v of (vManifest.voices || [])) {
    const full = path.join(voicesDir, v.file || '');
    if (!fs.existsSync(full)) continue;
    seenVoiceFiles.add(path.basename(full));
    const st = fs.statSync(full);
    voices.push({
      id: String(v.id || path.parse(v.file).name),
      name: String(v.name || v.file),
      file_rel: relPathStr(root, full),
      duration_sec: v.duration_sec ?? null,
      sample_rate: v.sample_rate ?? null,
      snr_db: v.snr_db ?? null,
      style: String(v.style || ''),
      ref_text: String(v.ref_text || ''),
      is_default: v.is_default ? 1 : 0,
      drive_file_id: String(v.drive_file_id || ''),
      bytes: st.size,
      updated_at: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
    });
  }
  if (fs.existsSync(voicesDir)) {
    for (const f of fs.readdirSync(voicesDir)) {
      if (!/\.(wav|mp3|m4a)$/i.test(f) || seenVoiceFiles.has(f)) continue;
      const full = path.join(voicesDir, f);
      if (!fs.statSync(full).isFile()) continue;
      const st = fs.statSync(full);
      voices.push({
        id: path.parse(f).name.replace(/[^a-zA-Z0-9_-]/g, '_'),
        name: f,
        file_rel: relPathStr(root, full),
        duration_sec: null, sample_rate: null, snr_db: null,
        style: '本地声纹文件', ref_text: '', is_default: 0, drive_file_id: '',
        bytes: st.size, updated_at: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
      });
    }
  }

  // 2) Avatars from vault/avatars/avatars.json (+ fallback scan of images)
  const avatarsDir = path.join(root, 'vault', 'avatars');
  const aManifest = safeJson(path.join(avatarsDir, 'avatars.json')) || {};
  const avatars = [];
  const seenAvatarFiles = new Set();
  for (const a of (aManifest.avatars || [])) {
    const full = path.join(avatarsDir, a.file || '');
    if (!fs.existsSync(full)) continue;
    seenAvatarFiles.add(path.basename(full));
    const st = fs.statSync(full);
    avatars.push({
      id: String(a.id || path.parse(a.file).name),
      name: String(a.name || a.file),
      file_rel: relPathStr(root, full),
      role: String(a.role || 'avatar'),
      tags_json: JSON.stringify(a.tags || []),
      note: String(a.note || ''),
      bytes: st.size,
      updated_at: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
    });
  }
  if (fs.existsSync(avatarsDir)) {
    for (const f of fs.readdirSync(avatarsDir)) {
      if (!/\.(png|jpg|jpeg|webp)$/i.test(f) || seenAvatarFiles.has(f)) continue;
      const full = path.join(avatarsDir, f);
      if (!fs.statSync(full).isFile()) continue;
      const st = fs.statSync(full);
      avatars.push({
        id: path.parse(f).name.replace(/[^a-zA-Z0-9_-]/g, '_'),
        name: f,
        file_rel: relPathStr(root, full),
        role: 'avatar', tags_json: '[]', note: '本地形象素材',
        bytes: st.size, updated_at: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
      });
    }
  }

  // 3) Studio Library: vault/library/{demos, motion, sfx}
  const mediaItems = [];
  const libCats = [
    ['demos', /\.(mp4|webm|mov)$/i],
    ['motion', /\.(mp4|html|svg|png)$/i],
    ['sfx', /\.(mp3|wav|m4a)$/i]
  ];
  for (const [cat, rx] of libCats) {
    const dir = path.join(root, 'vault', 'library', cat);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!rx.test(f)) continue;
      const full = path.join(dir, f);
      if (!fs.statSync(full).isFile()) continue;
      const st = fs.statSync(full);
      const rel = relPathStr(root, full);
      mediaItems.push({
        id: `${cat}:${f}`,
        category: cat,
        name: f,
        file_rel: rel,
        ext: path.extname(f).toLowerCase(),
        bytes: st.size,
        meta_json: JSON.stringify({}),
        updated_at: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
      });
    }
  }

  const upProj = db.prepare(`
    INSERT INTO video_projects(
      slug, episode_id, title, status, published_at, duration_sec, product_hook, hook_line, voice_ref,
      video_16x9_rel, video_9x16_rel, srt_rel, cover_16x9_rel, cover_4x3_rel, cover_3x4_rel,
      gate_status, has_jianying, has_publish_pack, published_platforms_json, raw_json, updated_at, synced_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(slug) DO UPDATE SET
      episode_id=excluded.episode_id, title=excluded.title, status=excluded.status,
      published_at=excluded.published_at, duration_sec=excluded.duration_sec,
      product_hook=excluded.product_hook, hook_line=excluded.hook_line, voice_ref=excluded.voice_ref,
      video_16x9_rel=excluded.video_16x9_rel, video_9x16_rel=excluded.video_9x16_rel, srt_rel=excluded.srt_rel,
      cover_16x9_rel=excluded.cover_16x9_rel, cover_4x3_rel=excluded.cover_4x3_rel, cover_3x4_rel=excluded.cover_3x4_rel,
      gate_status=excluded.gate_status, has_jianying=excluded.has_jianying, has_publish_pack=excluded.has_publish_pack,
      published_platforms_json=excluded.published_platforms_json, raw_json=excluded.raw_json,
      updated_at=excluded.updated_at, synced_at=datetime('now','localtime')
  `);
  const upVoice = db.prepare(`
    INSERT INTO voice_profiles(id, name, file_rel, duration_sec, sample_rate, snr_db, style, ref_text, is_default, drive_file_id, bytes, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, file_rel=excluded.file_rel, duration_sec=excluded.duration_sec,
      sample_rate=excluded.sample_rate, snr_db=excluded.snr_db, style=excluded.style,
      ref_text=excluded.ref_text, drive_file_id=CASE WHEN excluded.drive_file_id!='' THEN excluded.drive_file_id ELSE voice_profiles.drive_file_id END,
      bytes=excluded.bytes, updated_at=excluded.updated_at
  `);
  const upAvatar = db.prepare(`
    INSERT INTO avatar_assets(id, name, file_rel, role, tags_json, note, bytes, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, file_rel=excluded.file_rel, role=excluded.role,
      tags_json=excluded.tags_json, note=excluded.note, bytes=excluded.bytes, updated_at=excluded.updated_at
  `);
  const upMedia = db.prepare(`
    INSERT INTO studio_media(id, category, name, file_rel, ext, bytes, meta_json, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      category=excluded.category, name=excluded.name, file_rel=excluded.file_rel,
      ext=excluded.ext, bytes=excluded.bytes, meta_json=excluded.meta_json, updated_at=excluded.updated_at
  `);

  transaction(() => {
    if (pruneMissing) {
      const keepProj = new Set(projects.map(p => p.slug));
      for (const r of db.prepare('SELECT slug FROM video_projects').all()) {
        if (!keepProj.has(r.slug)) db.prepare('DELETE FROM video_projects WHERE slug = ?').run(r.slug);
      }
      const keepVoice = new Set(voices.map(v => v.id));
      for (const r of db.prepare('SELECT id FROM voice_profiles').all()) {
        if (!keepVoice.has(r.id)) db.prepare('DELETE FROM voice_profiles WHERE id = ?').run(r.id);
      }
      const keepAv = new Set(avatars.map(a => a.id));
      for (const r of db.prepare('SELECT id FROM avatar_assets').all()) {
        if (!keepAv.has(r.id)) db.prepare('DELETE FROM avatar_assets WHERE id = ?').run(r.id);
      }
      const keepMed = new Set(mediaItems.map(m => m.id));
      for (const r of db.prepare('SELECT id FROM studio_media').all()) {
        if (!keepMed.has(r.id)) db.prepare('DELETE FROM studio_media WHERE id = ?').run(r.id);
      }
    }
    for (const p of projects) {
      upProj.run(
        p.slug, p.episodeId, p.title, p.status, p.publishedAt, p.durationSec,
        p.productHook, p.hookLine, p.voiceRef,
        p.video16x9Rel, p.video9x16Rel, p.srtRel, p.cover16x9Rel, p.cover4x3Rel, p.cover3x4Rel,
        p.gateStatus, p.hasJianying ? 1 : 0, p.hasPublishPack ? 1 : 0,
        JSON.stringify(p.publishedPlatforms || []), JSON.stringify(p.rawProject || {}), p.updatedAt
      );
    }
    const existingDefault = db.prepare('SELECT id FROM voice_profiles WHERE is_default = 1 LIMIT 1').get();
    for (const v of voices) {
      upVoice.run(
        v.id, v.name, v.file_rel, v.duration_sec, v.sample_rate, v.snr_db,
        v.style, v.ref_text, existingDefault ? (existingDefault.id === v.id ? 1 : 0) : v.is_default,
        v.drive_file_id, v.bytes, v.updated_at
      );
    }
    for (const a of avatars) {
      upAvatar.run(a.id, a.name, a.file_rel, a.role, a.tags_json, a.note, a.bytes, a.updated_at);
    }
    for (const m of mediaItems) {
      upMedia.run(m.id, m.category, m.name, m.file_rel, m.ext, m.bytes, m.meta_json, m.updated_at);
    }
  });

  const initialized = fs.existsSync(path.join(root, 'projects')) || fs.existsSync(path.join(root, 'vault'));
  return { exists: true, initialized, root, counts: { projects: projects.length, voices: voices.length, avatars: avatars.length, media: mediaItems.length } };
}

/** 新用户 / 切换工作区：一键在指定文件夹初始化标准 ContentStudio 视频资产结构并绑定到 SQLite settings */
export function initStudioWorkspace(targetDir) {
  const raw = String(targetDir || '').trim();
  if (!raw) throw Object.assign(new Error('请填写要管理的本地文件夹路径'), { status: 400 });
  const abs = path.resolve(raw);
  // 禁止直接选盘符根目录（如 C:\ 或 /）防止扫盘污染
  if (path.dirname(abs) === abs) {
    throw Object.assign(new Error('不能直接选择磁盘根目录，请指定一个专用子文件夹（如 D:\\ContentStudioVault）'), { status: 400 });
  }

  const subDirs = [
    'projects',
    path.join('vault', 'voices'),
    path.join('vault', 'avatars'),
    path.join('vault', 'library', 'demos'),
    path.join('vault', 'library', 'motion'),
    path.join('vault', 'library', 'sfx'),
    'output'
  ];
  for (const s of subDirs) fs.mkdirSync(path.join(abs, s), { recursive: true });

  const voicesJson = path.join(abs, 'vault', 'voices', 'voices.json');
  if (!fs.existsSync(voicesJson)) {
    fs.writeFileSync(voicesJson, JSON.stringify({ owner: '', default_id: '', voices: [] }, null, 2), 'utf8');
  }
  const avatarsJson = path.join(abs, 'vault', 'avatars', 'avatars.json');
  if (!fs.existsSync(avatarsJson)) {
    fs.writeFileSync(avatarsJson, JSON.stringify({ owner: '', avatars: [] }, null, 2), 'utf8');
  }
  const readmePath = path.join(abs, 'README.md');
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(readmePath, [
      '# ContentStudio 视频与数字资产工作区',
      '',
      '本目录由 ContentStudio 自动初始化与索引管理（大文件留本地，元数据进 SQLite）：',
      '- `projects/`：每期视频工程（成片 MP4 / 三规格封面 / 口播脚本 / SRT / 5 端发布包）',
      '- `vault/voices/`：个人声纹母带与录音素材',
      '- `vault/avatars/`：个人头像、封面人物透明抠图与人脸底片',
      '- `vault/library/demos/`：实机产品录屏 Demo',
      '- `vault/library/motion/`：SVG / MP4 动效组件',
      '- `vault/library/sfx/`：无版权音效库',
      '- `output/`：导出的独立成片',
      ''
    ].join('\n'), 'utf8');
  }

  setSetting('runner.studio_root', abs);
  const synced = syncStudioVaultToDb({ pruneMissing: true });
  return { ok: true, root: abs, synced };
}

/** 唤起操作系统原生文件夹选择器（Windows 桌面可用；Linux/Docker 自动降级为手工输入） */
export function browseFolderNative(initialDir = '') {
  if (process.platform !== 'win32') {
    return Promise.resolve({ supported: false, cancelled: true, path: '', reason: '当前运行环境不支持系统弹窗，请直接输入文件夹路径' });
  }
  const init = initialDir && fs.existsSync(initialDir) ? initialDir : os.homedir();
  const ps = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$f.Description = "选择或新建 ContentStudio 专属视频资产文件夹"',
    `$f.SelectedPath = ${JSON.stringify(init)}`,
    '$f.ShowNewFolderButton = $true',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    'if ($f.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($f.SelectedPath) }'
  ].join('; ');
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => (out += d.toString('utf8')));
    p.on('error', () => resolve({ supported: false, cancelled: true, path: '' }));
    p.on('close', () => {
      const picked = out.trim();
      resolve({ supported: true, cancelled: !picked, path: picked });
    });
  });
}

function attachLivePlatformMetrics(proj) {
  const pubs = Array.isArray(proj.publishedPlatforms) ? proj.publishedPlatforms : [];
  if (!pubs.length) return { ...proj, livePlatforms: [], totalLiveViews: 0, totalLiveInteractions: 0 };
  const stmt = db.prepare('SELECT views, likes, comments, favorites, shares, published_at, url FROM platform_posts WHERE platform = ? AND external_id = ? LIMIT 1');
  let totalLiveViews = 0;
  let totalLiveInteractions = 0;
  const livePlatforms = pubs.map(p => {
    const row = p.external_id ? stmt.get(p.platform, String(p.external_id)) : null;
    const views = Number(row?.views || 0);
    const interactions = Number(row?.likes || 0) + Number(row?.comments || 0) + Number(row?.favorites || 0) + Number(row?.shares || 0);
    totalLiveViews += views;
    totalLiveInteractions += interactions;
    return {
      ...p,
      views,
      likes: Number(row?.likes || 0),
      comments: Number(row?.comments || 0),
      favorites: Number(row?.favorites || 0),
      shares: Number(row?.shares || 0),
      interactions,
      url: row?.url || p.url || ''
    };
  });
  return { ...proj, livePlatforms, totalLiveViews, totalLiveInteractions };
}

export function listVideoAssets() {
  const root = path.resolve(studioRoot());
  const exists = fs.existsSync(root);
  const initialized = exists && (fs.existsSync(path.join(root, 'projects')) || fs.existsSync(path.join(root, 'vault')));
  if (!exists || !initialized) {
    return {
      exists, initialized, root,
      suggestedRoot: path.join(os.homedir(), 'ContentStudioVault'),
      projects: [], outputs: [], demos: [],
      voices: [], avatars: [], media: { demos: [], motion: [], sfx: [] },
      stats: { projects: 0, publishedProjects: 0, videos: 0, voices: 0, avatars: 0, mediaCount: 0, gatePassed: 0, jianyingDrafts: 0 }
    };
  }

  // 自动把磁盘资产增量入库 SQLite（唯一真源 -> SQLite 索引）
  syncStudioVaultToDb();

  const projectsDir = path.join(root, 'projects');
  const projects = fs.existsSync(projectsDir)
    ? fs.readdirSync(projectsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('_'))
        .map(d => attachLivePlatformMetrics(scanProjectDir(root, path.join(projectsDir, d.name))))
        .sort((a, b) => (b.status === 'published' ? 1 : 0) - (a.status === 'published' ? 1 : 0) || b.updatedAt.localeCompare(a.updatedAt))
    : [];

  const voices = db.prepare('SELECT * FROM voice_profiles ORDER BY is_default DESC, updated_at DESC').all().map(v => ({
    ...v,
    is_default: Boolean(v.is_default),
    url: relToUrl(v.file_rel)
  }));

  const avatars = db.prepare('SELECT * FROM avatar_assets ORDER BY role ASC, updated_at DESC').all().map(a => ({
    ...a,
    tags: (() => { try { return JSON.parse(a.tags_json || '[]'); } catch { return []; } })(),
    url: relToUrl(a.file_rel)
  }));

  const mediaRows = db.prepare('SELECT * FROM studio_media ORDER BY category ASC, name ASC').all().map(m => ({
    ...m,
    url: relToUrl(m.file_rel)
  }));
  const media = {
    demos: mediaRows.filter(m => m.category === 'demos'),
    motion: mediaRows.filter(m => m.category === 'motion'),
    sfx: mediaRows.filter(m => m.category === 'sfx')
  };

  const outputDir = path.join(root, 'output');
  const outputs = fs.existsSync(outputDir)
    ? fs.readdirSync(outputDir)
        .filter(f => /\.(mp4|webm|mov)$/i.test(f))
        .map(f => {
          const full = path.join(outputDir, f);
          const st = fs.statSync(full);
          const aspect = /9x16/i.test(f) ? '9:16' : '16:9';
          return {
            name: f,
            aspect,
            bytes: st.size,
            url: relUrl(root, full),
            updatedAt: st.mtime.toISOString().slice(0, 16).replace('T', ' ')
          };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : [];

  const demosDir = path.join(root, 'demos');
  const demos = fs.existsSync(demosDir)
    ? fs.readdirSync(demosDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => {
          const dp = path.join(demosDir, d.name);
          const files = fs.readdirSync(dp);
          const sheet = files.find(f => /^qc_contact_sheet.*\.(jpg|png)$/i.test(f)) || '';
          const sharp = files.find(f => /^qc_sharp_frame.*\.(png|jpg)$/i.test(f)) || '';
          const mp4s = files.filter(f => /\.mp4$/i.test(f) && f !== 'raw.mp4').map(f => ({
            name: f,
            aspect: /9x16/i.test(f) ? '9:16' : '16:9',
            bytes: fs.statSync(path.join(dp, f)).size,
            url: relUrl(root, path.join(dp, f))
          }));
          const pack = safeJson(path.join(dp, 'pack-config.json')) || {};
          return {
            slug: d.name,
            dir: dp,
            title: pack.brandChip || d.name,
            theme: pack.theme || 'paper',
            includeIntro: Boolean(pack.includeIntro),
            sheetUrl: sheet ? relUrl(root, path.join(dp, sheet)) : '',
            sharpUrl: sharp ? relUrl(root, path.join(dp, sharp)) : '',
            videos: mp4s
          };
        })
    : [];

  return {
    exists: true,
    initialized: true,
    root,
    suggestedRoot: path.join(os.homedir(), 'ContentStudioVault'),
    defaultAspect: '16:9',
    colab: getColabState(root),
    cloudTts: getCloudTtsConfig(),
    projects,
    outputs,
    demos,
    voices,
    avatars,
    media,
    stats: {
      projects: projects.length,
      publishedProjects: projects.filter(p => p.status === 'published').length,
      videos: outputs.length + projects.filter(p => p.video16x9Url).length,
      voices: voices.length,
      avatars: avatars.length,
      mediaCount: mediaRows.length,
      gatePassed: projects.filter(p => p.gateStatus === 'PASS' || p.gateStatus === 'PASS_WITH_WARN').length,
      jianyingDrafts: projects.filter(p => p.hasJianying).length
    }
  };
}

export function setDefaultVoice(voiceId) {
  const row = db.prepare('SELECT * FROM voice_profiles WHERE id = ?').get(voiceId);
  if (!row) throw Object.assign(new Error('未找到该声纹配置'), { status: 404 });
  transaction(() => {
    db.prepare('UPDATE voice_profiles SET is_default = 0').run();
    db.prepare('UPDATE voice_profiles SET is_default = 1 WHERE id = ?').run(voiceId);
  });
  // 同步写回 vault/voices/voices.json 供外部 CLI / Colab 脚本读取
  const root = path.resolve(studioRoot());
  const manifestPath = path.join(root, 'vault', 'voices', 'voices.json');
  const manifest = safeJson(manifestPath);
  if (manifest && Array.isArray(manifest.voices)) {
    manifest.default_id = voiceId;
    for (const v of manifest.voices) v.is_default = (v.id === voiceId);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  }
  return db.prepare('SELECT * FROM voice_profiles ORDER BY is_default DESC, updated_at DESC').all();
}

export function uploadVaultAsset({ kind, filename, buffer, name = '', role = 'avatar', style = '', refText = '', note = '' }) {
  const root = path.resolve(studioRoot());
  const cleanName = path.basename(String(filename || 'upload.bin')).replace(/[\\/:*?"<>|]/g, '_');
  const ext = path.extname(cleanName).toLowerCase();
  if (kind === 'voice') {
    if (!['.wav', '.mp3', '.m4a'].includes(ext)) throw Object.assign(new Error('声纹仅支持 .wav / .mp3 / .m4a'), { status: 400 });
    const dir = path.join(root, 'vault', 'voices');
    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, cleanName);
    fs.writeFileSync(outPath, buffer);
    const id = path.parse(cleanName).name.replace(/[^a-zA-Z0-9_-]/g, '_') || ('v_' + crypto.randomBytes(3).toString('hex'));
    const manifestPath = path.join(dir, 'voices.json');
    const manifest = safeJson(manifestPath) || { owner: '锵豪', default_id: 'master_v2', voices: [] };
    manifest.voices = (manifest.voices || []).filter(v => v.id !== id && v.file !== cleanName);
    manifest.voices.push({
      id, name: name || cleanName, file: cleanName,
      duration_sec: null, sample_rate: null, snr_db: null,
      is_default: false, drive_file_id: '',
      style: style || '网页上传声纹素材', ref_text: refText || ''
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    syncStudioVaultToDb();
    return { ok: true, kind, id, file: cleanName, bytes: buffer.length };
  }
  if (kind === 'avatar') {
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) throw Object.assign(new Error('形象底片仅支持 .png / .jpg / .webp'), { status: 400 });
    const dir = path.join(root, 'vault', 'avatars');
    fs.mkdirSync(dir, { recursive: true });
    const outPath = path.join(dir, cleanName);
    fs.writeFileSync(outPath, buffer);
    const id = path.parse(cleanName).name.replace(/[^a-zA-Z0-9_-]/g, '_') || ('a_' + crypto.randomBytes(3).toString('hex'));
    const manifestPath = path.join(dir, 'avatars.json');
    const manifest = safeJson(manifestPath) || { owner: '锵豪', avatars: [] };
    manifest.avatars = (manifest.avatars || []).filter(a => a.id !== id && a.file !== cleanName);
    manifest.avatars.push({
      id, name: name || cleanName, file: cleanName,
      role: role || 'avatar', tags: ['网页上传'], note: note || '创始人形象库新增素材'
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    syncStudioVaultToDb();
    return { ok: true, kind, id, file: cleanName, bytes: buffer.length };
  }
  throw Object.assign(new Error('kind 仅支持 voice 或 avatar'), { status: 400 });
}

/** 复用 gate/tts_pronunciation_guard.py 对口播稿做多音字/年份/数字预检 */
export function checkScriptPronunciation(text) {
  const root = path.resolve(studioRoot());
  const pyBin = path.join(root, '.venv', 'Scripts', 'python.exe');
  const guardFile = path.join(root, 'gate', 'tts_pronunciation_guard.py');
  if (!fs.existsSync(pyBin) || !fs.existsSync(guardFile)) {
    throw Object.assign(new Error('未找到 gate/tts_pronunciation_guard.py 或 .venv'), { status: 400 });
  }
  const source = String(text || '');
  const spans = speechSpans(source);
  if (!spans.length) return Promise.resolve({ tts_text: source, warnings: [], suggestions: [], speechLines: 0 });
  const pyCode = [
    'import json, sys, re',
    'sys.path.insert(0, "gate")',
    'from tts_pronunciation_guard import normalize_for_tts, AUTO_TTS_RULES, POLYPHONE_TRAPS',
    'def pos(t, i): return len(t[:i].encode("utf-16-le")) // 2',
    'rows = json.load(sys.stdin)',
    'out = []',
    'for row in rows:',
    '    text = row["text"]',
    '    base = row["start"]',
    '    normalized, _ = normalize_for_tts(text)',
    '    findings = []',
    '    for pat, repl, reason in AUTO_TTS_RULES:',
    '        for m in re.finditer(pat, text):',
    '            after = repl(m) if callable(repl) else m.expand(repl)',
    '            if after != m.group(0): findings.append({"start":base+pos(text,m.start()),"end":base+pos(text,m.end()),"before":m.group(0),"replacement":after,"safe":True,"rule":reason,"context":text[max(0,m.start()-8):m.end()+8]})',
    '    for pat, risk, suggestion in POLYPHONE_TRAPS:',
    '        for m in re.finditer(pat, text):',
    '            findings.append({"start":base+pos(text,m.start()),"end":base+pos(text,m.end()),"before":m.group(0),"risk":risk,"suggestion":suggestion,"context":text[max(0,m.start()-8):m.end()+8]})',
    '    out.append({"normalized":normalized,"findings":findings})',
    'print(json.dumps(out, ensure_ascii=False))'
  ].join('\n');
  return new Promise((resolve, reject) => {
    const p = spawn(pyBin, ['-X', 'utf8', '-c', pyCode], { cwd: root, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let out = '', err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('error', reject);
    p.on('close', code => {
      if (code !== 0) return reject(new Error(`多音字预检失败 (${code}): ${(err || out).slice(0, 300)}`));
      try {
        const rows = JSON.parse(out.trim());
        if (!Array.isArray(rows) || rows.length !== spans.length) throw Error('invalid review');
        const findings = rows.flatMap(row => row.findings);
        const suggestions = findings.map(f => reviewSuggestion(f, source));
        const warnings = suggestions.map(f => ({ ...f, match: f.before }));
        const normalization = spans.flatMap((span, i) => rows[i].normalized === span.text ? [] :
          [{ start:span.start, end:span.end, before:span.text, replacement:rows[i].normalized }]);
        const tts_text = applyEdits(source, normalization);
        resolve({ tts_text, warnings, suggestions, speechLines:spans.length });
      } catch { reject(new Error('多音字预检返回解析失败')); }
    });
    p.stdin.write(JSON.stringify(spans.map(({start,text})=>({start,text}))));
    p.stdin.end();
  });
}

function getDriveManifest(root) {
  return safeJson(path.join(root, 'cloud-studio', 'local-assets', 'drive_manifest.json')) || null;
}

function ttsJobId(id) {
  return typeof id==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(id);
}
function ttsBinding(root,id) {
  if(!ttsJobId(id))return null;
  const file=path.join(root,'cloud-studio','jobs',id+'_binding.json');
  try{
    if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())return null;
    const b=safeJson(file);
    return b?.version===1&&b.jobId===id&&typeof b.projectSlug==='string'&&typeof b.scriptSha256==='string'?b:null;
  }catch{return null;}
}
function sha256Text(text){return crypto.createHash('sha256').update(text,'utf8').digest('hex');}
function boundProject(root,slug) {
  if(typeof slug!=='string'||!(/^[a-zA-Z0-9\-\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]{0,127}$/).test(slug))
    throw PROJECT_DELETE_ERROR('非法视频工程',400);
  const realRoot=fs.realpathSync(root);
  const dir=safeDirectDirectory(safeDirectDirectory(realRoot,'projects'),slug);
  const file=path.join(dir,'script.md');
  const metadataFile=path.join(dir,'project.json');
  for(const f of [file,metadataFile]){
    if(!fs.existsSync(f)||!fs.lstatSync(f).isFile()||fs.lstatSync(f).isSymbolicLink())throw PROJECT_DELETE_ERROR('工程脚本或配置不是安全的普通文件',409);
  }
  const metadata=safeJson(metadataFile);
  if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw PROJECT_DELETE_ERROR('工程配置无效',409);
  const script=fs.readFileSync(file,'utf8');
  return {dir,metadata,script,scriptSha256:sha256Text(script)};
}
function requirePreviewTarget(root,jobId,slug) {
  const binding=ttsBinding(root,jobId);
  if(!binding||!binding.projectSlug||binding.projectSlug!==slug)
    throw PROJECT_DELETE_ERROR('任务未绑定当前工程，旧任务仅支持试听。请重新生成任务单。',409);
  const p=boundProject(root,slug);
  if(p.scriptSha256!==binding.scriptSha256)throw PROJECT_DELETE_ERROR('工程脚本已修改，请重新生成任务单。',409);
  if(!publicationPolicy(p.metadata).canDelete)throw PROJECT_DELETE_ERROR('已发表或状态不明确的工程不允许生成换音预览。',409);
  const row=db.prepare('SELECT status,published_at,published_platforms_json FROM video_projects WHERE slug=?').get(slug);
  if(row){
    let platforms;try{platforms=JSON.parse(row.published_platforms_json||'[]');}catch{throw PROJECT_DELETE_ERROR('工程发布状态无法确认',409);}
    if(!publicationPolicy({status:row.status,publishedAt:row.published_at,publishedPlatforms:platforms}).canDelete)
      throw PROJECT_DELETE_ERROR('本地索引标记已发表或发布状态不明确。',409);
  }
  const detail=getVideoProjectDetail(slug);
  if(!detail.video16x9Rel)throw PROJECT_DELETE_ERROR('工程没有横屏母版',400);
  const full=path.resolve(root,detail.video16x9Rel);
  if(path.dirname(full)!==p.dir||!fs.lstatSync(full).isFile()||fs.lstatSync(full).isSymbolicLink())
    throw PROJECT_DELETE_ERROR('母版路径不是当前工程内的普通文件',409);
  return {binding,full};
}
async function probeStream(file,kind,root){
  const r=await runCmdCapture('ffprobe',['-v','error','-select_streams',kind+':0','-show_entries','stream=duration,nb_frames,codec_type','-of','json',file],{cwd:root});
  if(r.code!==0)throw PROJECT_DELETE_ERROR('无法检测音视频时长，请确认 FFprobe 可用',422);
  let st;try{st=JSON.parse(r.out)?.streams?.[0];}catch{}
  const duration=Number(st?.duration);
  if(!Number.isFinite(duration)||duration<=0)throw PROJECT_DELETE_ERROR('音视频时长无法确认，停止换音',422);
  return {duration,frames:st?.nb_frames||null};
}

export function getColabState(root = path.resolve(studioRoot())) {
  const manifest = getDriveManifest(root);
  const nbId = manifest?.files?.['notebooks/AI_Studio_Runner.ipynb'] || '';
  const customUrl = String(getSetting('colab.notebook_url') || '').trim();
  const notebookUrl = customUrl || (nbId ? `https://colab.research.google.com/drive/${nbId}` : '');
  const curJob = safeJson(path.join(root, 'cloud-studio', 'jobs', 'current_job.json')) || null;
  const curJobId = curJob?.job_id || '';
  const localAudioPath = curJobId ? path.join(root, 'cloud-studio', 'local-assets', 'outputs', 'audio', `${curJobId}.wav`) : '';
  const hasLocalAudio = Boolean(localAudioPath && fs.existsSync(localAudioPath));
  return {
    configured: Boolean(notebookUrl),
    notebookUrl,
    customUrl,
    driveReady: Boolean(manifest?.dirs?.jobs),
    driveCliAvailable: Boolean(resolveDriveCli()),
    jobsFolderId: manifest?.dirs?.jobs || '',
    outAudioFolderId: manifest?.dirs?.out_audio || '',
    currentJobId: curJobId,
    currentBinding: ttsBinding(root,curJobId),
    currentJob: curJob,
    localAudioUrl: hasLocalAudio ? relUrl(root, localAudioPath) : '',
    localAudioRel: hasLocalAudio ? relPathStr(root, localAudioPath) : ''
  };
}

export function saveColabConfig({ notebookUrl = '' }) {
  const clean = String(notebookUrl || '').trim();
  if (clean && !/^https?:\/\/(colab\.research\.google\.com|drive\.google\.com)\//i.test(clean)) {
    throw Object.assign(new Error('请填写合法的 Google Colab 或 Google Drive Notebook 链接'), { status: 400 });
  }
  setSetting('colab.notebook_url', clean);
  return getColabState();
}

function stripMdForSpeech(line) {
  return String(line || '')
    .replace(/^\s*>\s*/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

function parseScriptToSegments(cleanText, normalizedText) {
  const rawLines = String(normalizedText || cleanText || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#') && !l.startsWith('- `') && !/^\|.*\|$/.test(l) && !/^(-{3,}|\*{3,})$/.test(l));
  const segs = [];
  let cursor = 0.2;
  let idx = 1;
  for (const raw of rawLines) {
    const line = stripMdForSpeech(raw);
    if (!line) continue;
    const m = line.match(/^(?:\d+[.、]\s*)?\[(\d{1,2}:)?(\d+(?:\.\d+)?)\s*[-–]\s*(\d{1,2}:)?(\d+(?:\.\d+)?)\]\s*(.+)$/);
    if (m) {
      const toSec = (minPart, secPart) => (minPart ? parseInt(minPart, 10) * 60 : 0) + parseFloat(secPart);
      const s = Number(toSec(m[1], m[2]).toFixed(2));
      const e = Number(toSec(m[3], m[4]).toFixed(2));
      const txt = m[5].trim();
      if (txt) {
        segs.push({ id: `s${String(idx++).padStart(2, '0')}`, start: s, end: Math.max(s + 1.0, e), pause_before: idx === 2 ? 0.0 : 0.28, text: txt });
        cursor = Math.max(cursor, e + 0.28);
      }
      continue;
    }
    const stripped = line.replace(/^\d+[.、]\s*/, '').trim();
    if (!stripped) continue;
    const estDur = Math.max(2.2, Number((stripped.length / 4.8).toFixed(2)));
    const s = Number(cursor.toFixed(2));
    const e = Number((s + estDur).toFixed(2));
    segs.push({ id: `s${String(idx++).padStart(2, '0')}`, start: s, end: e, pause_before: segs.length === 0 ? 0.0 : 0.28, text: stripped });
    cursor = e + 0.28;
  }
  return { segments: segs, totalDuration: Number(Math.max(cursor + 0.45, 2.0).toFixed(2)) };
}

/** 生成标准 Colab T4 口播克隆任务单（cloud-studio/jobs/current_job.json + timeline）并可选一键同步 Google Drive */
export function prepareTtsJob(args) { return withVideoOperation(() => prepareTtsJobImpl(args)); }
async function prepareTtsJobImpl({ episodeId = 'ep_next', title = '', scriptText = '', voiceId = '', projectSlug = '', syncDrive = true }) {
  const root = path.resolve(studioRoot());
  const cleanText = String(scriptText || '').trim();
  if (!cleanText) throw Object.assign(new Error('请先输入口播脚本文本'), { status: 400 });
  const bound=projectSlug?boundProject(root,projectSlug):null;
  if(bound && spokenLines(bound.script).trim()!==spokenLines(cleanText).trim())
    throw PROJECT_DELETE_ERROR('脚本与已保存工程不一致，请先保存回工程脚本，再生成任务单。',409);
  syncStudioVaultToDb();
  const voice = voiceId
    ? db.prepare('SELECT * FROM voice_profiles WHERE id = ?').get(voiceId)
    : db.prepare('SELECT * FROM voice_profiles ORDER BY is_default DESC LIMIT 1').get();
  if (!voice) throw Object.assign(new Error('声纹库为空，请先同步声纹母带'), { status: 400 });

  const check = await checkScriptPronunciation(cleanText);
  const voiceBase = path.basename(voice.file_rel);
  const epSlug = String(episodeId || 'ep').replace(/[^a-zA-Z0-9_-]/g, '_');
  const jobId = `${epSlug.slice(0,100)}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const { segments, totalDuration } = parseScriptToSegments(spokenLines(cleanText), spokenLines(check.tts_text));
  if (!segments.length) throw Object.assign(new Error('未解析出有效口播台词段落'), { status: 400 });

  const jobsDir = path.join(root, 'cloud-studio', 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const timelineName = `${jobId}_timeline.json`;
  const timelineFile = path.join(jobsDir, timelineName);
  fs.writeFileSync(timelineFile, JSON.stringify({
    episode: String(episodeId || 'ep_next'),
    title: String(title || episodeId || '口播克隆任务'),
    script_version: jobId,
    natural_pace: true,
    breath_gap: 0.28,
    total_duration: totalDuration,
    segments
  }, null, 2), 'utf8');

  const jobPayload = {
    job_id: jobId,
    cache_dir: 'cache',
    audio: {
      enabled: true,
      mode: 'timed_voice_clone',
      timeline_json: `jobs/${timelineName}`,
      ref_audio: `assets/voice_refs/${voiceBase}`,
      ref_text: voice.ref_text || '',
      base_tempo: 1.0,
      output: `outputs/audio/${jobId}.wav`
    },
    video: { enabled: false },
    image: { enabled: false }
  };
  const binding={version:1,jobId,projectSlug:bound?projectSlug:'',scriptSha256:bound?bound.scriptSha256:sha256Text(cleanText)};
  fs.writeFileSync(path.join(jobsDir,jobId+'_binding.json'),JSON.stringify(binding,null,2),'utf8');
  const jobFile = path.join(jobsDir, 'current_job.json');
  fs.writeFileSync(jobFile, JSON.stringify(jobPayload, null, 2), 'utf8');

  let driveSynced = false;
  let driveNote = '';
  let driveSyncState = 'not_requested';
  const manifest = getDriveManifest(root);
  if (syncDrive && manifest?.dirs?.jobs && manifest?.files?.['jobs/current_job.json']) {
    const auth = await checkDriveCli({cwd:root});
    if (!auth.ok) {
      driveSyncState = auth.code;
      driveNote = `本机任务单已生成，未同步 Drive：${auth.message}`;
    } else {
      const upTl = await runDriveWithRetry(auth.bin, ['mutate', 'upload', timelineFile, '--parent', manifest.dirs.jobs], { cwd: root });
      if (upTl.code === 0) {
        const upJob = await runDriveWithRetry(auth.bin, ['mutate', 'update', manifest.files['jobs/current_job.json'], jobFile], { cwd: root });
        if (upJob.code === 0) {
          driveSynced = true;
          driveSyncState = 'synced';
          driveNote = '已自动同步 1.0× 原速零压缩 timeline 与 current_job.json 至 Google Drive（直接点跳转 Colab 运行即可）';
        } else {
          driveSyncState = 'update_failed';
          driveNote = `timeline 已上传，但远端 current_job.json 未更新：${driveFailureReason(upJob)}`;
        }
      } else {
        driveSyncState = 'upload_failed';
        driveNote = `本机任务单已生成，未同步 Drive：${driveFailureReason(upTl)}`;
      }
    }
  } else if (syncDrive) {
    driveSyncState = 'manifest_missing';
    driveNote = '本机任务单已生成（未检测到 cloud-studio/local-assets/drive_manifest.json，可手工上传到 Google Drive AI_Studio/jobs/）';
  }

  const colab = getColabState(root);
  return {
    ok: true,
    jobId,
    binding,
    jobFile,
    timelineFile,
    segmentsCount: segments.length,
    voiceName: voice.name,
    warnings: check.warnings || [],
    ttsText: check.tts_text,
    driveSynced,
    driveSyncState,
    driveNote,
    colabUrl: colab.notebookUrl
  };
}

/** 从 Google Drive AI_Studio/outputs/audio 拉回 Colab 克隆成品 WAV，并可选无损替换到指定工程的 16:9 横屏母版 */
export function pullColabAudio(args) { return withVideoOperation(() => pullColabAudioImpl(args)); }
async function pullColabAudioImpl({ jobId = '', projectSlug = '', remix = false } = {}) {
  const root = path.resolve(studioRoot());
  const colab = getColabState(root);
  const manifest = getDriveManifest(root);
  const targetJob=String(jobId||(!projectSlug&&!remix?colab.currentJobId:'')||'').trim();
  if(remix && (!ttsJobId(targetJob)||!projectSlug))throw PROJECT_DELETE_ERROR('请选择当前工程已绑定的任务单',409);
  if(projectSlug&&targetJob){
    const b=ttsBinding(root,targetJob);
    if(b&&b.projectSlug!==projectSlug)throw PROJECT_DELETE_ERROR('任务与所选工程不匹配',409);
  }
  // Reject unsafe requests before contacting Drive, then revalidate before rendering.
  if(remix)requirePreviewTarget(root,targetJob,projectSlug);
  if (targetJob && !/^[A-Za-z0-9_\-]+$/.test(targetJob)) throw Object.assign(new Error('无效口播任务编号'), {status:400});
  if (!manifest?.dirs?.out_audio) {
    throw Object.assign(new Error('未找到 drive_manifest.json 的 out_audio 目录配置'), { status: 400 });
  }
  if (!targetJob) throw Object.assign(new Error('请先生成当前口播任务单，再拉回对应音频'), {status:400});
  const auth = await checkDriveCli({cwd:root});
  if (!auth.ok) throw Object.assign(new Error(auth.message), {status:409});
  const gdBin = auth.bin;
  const lsRes = await runDriveWithRetry(gdBin, ['readonly', 'ls', manifest.dirs.out_audio, '--json'], { cwd: root });
  if (lsRes.code !== 0) {
    throw Object.assign(new Error(`读取 Drive 音频目录失败：${driveFailureReason(lsRes)}`), { status: 500 });
  }
  let items = [];
  try {
    const parsed = JSON.parse(lsRes.out);
    items = Array.isArray(parsed) ? parsed : (parsed.files || parsed.items || []);
  } catch {
    throw Object.assign(new Error('Drive 文件列表解析失败'), { status: 500 });
  }
  const wavs = items.filter(f => /\.wav$/i.test(f.name || ''));
  const wantedName = targetJob ? `${targetJob}.wav` : '';
  const hit = wavs.find(f => f.name === wantedName);
  if (!hit) {
    throw Object.assign(new Error(`Drive outputs/audio 中暂未找到 ${wantedName || '*.wav'}，请先在 Google Colab 运行完成再点拉回`), { status: 404 });
  }

  const outDir = path.join(root, 'cloud-studio', 'local-assets', 'outputs', 'audio');
  fs.mkdirSync(outDir, { recursive: true });
  const localWav = path.join(outDir, hit.name);
  if(fs.existsSync(localWav)&&(!fs.lstatSync(localWav).isFile()||fs.lstatSync(localWav).isSymbolicLink()))
    throw PROJECT_DELETE_ERROR('原声本地路径不是普通文件',409);
  const dlRes = await runDriveWithRetry(gdBin, ['readonly', 'download', hit.id, '--out', localWav], { cwd: root });
  if (dlRes.code !== 0 || !fs.existsSync(localWav)) {
    throw Object.assign(new Error(`下载克隆原声失败：${driveFailureReason(dlRes)}`), { status: 500 });
  }

  // 顺手拉回对应 _report.json 方便检查 tempo=1.0 与实际每句起止秒数
  let report = null;
  const repHit = items.find(f => f.name === `${targetJob}_report.json`);
  if (repHit) {
    const localRep = path.join(outDir, repHit.name);
    const rDl = await runDriveWithRetry(gdBin, ['readonly', 'download', repHit.id, '--out', localRep], { cwd: root }, 2);
    if (rDl.code === 0) report = safeJson(localRep);
  }

  let remixedMp4 = '';
  let previewUrl='';
  let notice = '';
  if(remix){
    const {full:mp4Full}=requirePreviewTarget(root,targetJob,projectSlug);
    const masterStat=fs.statSync(mp4Full);
    const unchanged=()=>{const t=requirePreviewTarget(root,targetJob,projectSlug);const now=fs.statSync(t.full);if(t.full!==mp4Full||now.size!==masterStat.size||now.mtimeMs!==masterStat.mtimeMs)throw PROJECT_DELETE_ERROR('母版在换音期间已变更，请重新生成预览。',409);};
    const source=await probeStream(mp4Full,'v',root);
    const audio=await probeStream(localWav,'a',root);
    const extraPad = Math.max(0, audio.duration - source.duration);
    if (extraPad > 15.0) {
      // 声音绝不压缩；若扩写脚本远长于旧画面，直接返回已拉回的原声与清晰提示，引导先重渲画面
      notice = `原声已拉回（${audio.duration.toFixed(1)}s，1.0× 原速未压缩），比当前旧画面（${source.duration.toFixed(1)}s）长 ${extraPad.toFixed(1)}s；请先按新原声时长重新渲染 16:9 画面，再合成预览（未改动母版）。`;
    } else {
      // Render OUTSIDE the project: scanner/publisher still sees the original unchanged.
      const base=fs.realpathSync(root);
      const cloud=safeDirectDirectory(base,'cloud-studio');
      const local=safeDirectDirectory(cloud,'local-assets');
      const outputs=safeDirectDirectory(local,'outputs',{create:true});
      const previews=safeDirectDirectory(outputs,'previews',{create:true});
      const nonce=crypto.randomBytes(6).toString('hex');
      const norm=path.join(previews,nonce+'_norm.wav');
      const tmp=path.join(previews,nonce+'_render.mp4');
      const final=path.join(previews,projectSlug+'_'+targetJob+'_'+nonce+'.mp4');
      try{
        const n=await runCmdCapture('ffmpeg',['-y','-i',localWav,'-af','loudnorm=I=-16:TP=-1.5:LRA=11','-ar','48000','-ac','2',norm],{cwd:root});
        if(n.code!==0)throw PROJECT_DELETE_ERROR('响度标准化失败，未修改母版',422);
        unchanged();
        const ffmpegArgs = extraPad > 0.25
          ? ['-y','-i',mp4Full,'-i',norm,'-map','0:v:0','-map','1:a:0','-vf',`tpad=stop_mode=clone:stop_duration=${(extraPad+0.25).toFixed(2)}`,'-c:v','libx264','-preset','fast','-crf','16','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart','-shortest',tmp]
          : ['-y','-i',mp4Full,'-i',norm,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','192k','-af','apad','-movflags','+faststart','-shortest',tmp];
        const m=await runCmdCapture('ffmpeg',ffmpegArgs,{cwd:root});
        if(m.code!==0)throw PROJECT_DELETE_ERROR('换音预览生成失败，未修改母版',422);
        const result=await probeStream(tmp,'v',root);
        if (extraPad <= 0.25 && (Math.abs(source.duration-result.duration)>0.05||(source.frames&&result.frames&&source.frames!==result.frames)))
          throw PROJECT_DELETE_ERROR('预览画面时长或帧数发生变化，已拒绝输出',422);
        if (extraPad > 0.25) notice = `原声比旧画面略长 ${extraPad.toFixed(1)}s，已自动顺延尾帧适配 1.0× 原速原声（绝不压缩声音，原母版未改动）。`;
        unchanged();
        fs.renameSync(tmp,final);
        remixedMp4=relPathStr(root,final);
        previewUrl=relUrl(root,final);
      }finally{
        for(const f of [norm,tmp])try{if(fs.existsSync(f))fs.unlinkSync(f);}catch{}
      }
    }
  }

  return {
    ok: true,
    fileName: hit.name,
    fileId: hit.id,
    localPath: localWav,
    audioUrl: relUrl(root, localWav),
    remixedMp4,
    previewUrl,
    report,
    notice
  };
}

export { getCloudTtsConfig, saveCloudTtsConfig };

/** 云端 API 一键原声克隆（BYOK，1.0x 原速零压缩，不跳 Colab、无需本机独显） */
export function runCloudTtsJob(args) { return withVideoOperation(() => runCloudTtsJobImpl(args)); }
async function runCloudTtsJobImpl({ episodeId = 'ep_next', scriptText = '', voiceId = '', projectSlug = '' } = {}) {
  const root = path.resolve(studioRoot());
  const cleanText = String(scriptText || '').trim();
  if (!cleanText) throw Object.assign(new Error('请先输入口播脚本文本'), { status: 400 });
  const bound = projectSlug ? boundProject(root, projectSlug) : null;
  if (bound && spokenLines(bound.script).trim() !== spokenLines(cleanText).trim()) {
    throw PROJECT_DELETE_ERROR('脚本与已保存工程不一致，请先保存回工程脚本，再合成原声。', 409);
  }
  syncStudioVaultToDb();
  const voice = voiceId
    ? db.prepare('SELECT * FROM voice_profiles WHERE id = ?').get(voiceId)
    : db.prepare('SELECT * FROM voice_profiles ORDER BY is_default DESC LIMIT 1').get();
  if (!voice) throw Object.assign(new Error('声纹库为空，请先同步声纹母带'), { status: 400 });

  const check = await checkScriptPronunciation(cleanText);
  const { segments } = parseScriptToSegments(spokenLines(cleanText), spokenLines(check.tts_text));
  if (!segments.length) throw Object.assign(new Error('未解析出有效口播台词段落'), { status: 400 });

  const epSlug = String(episodeId || 'ep').replace(/[^a-zA-Z0-9_-]/g, '_');
  const jobId = `${epSlug.slice(0, 90)}_cloud_${Date.now().toString(36)}`;
  const outDir = path.join(root, 'cloud-studio', 'local-assets', 'outputs', 'audio');
  fs.mkdirSync(outDir, { recursive: true });
  const outWav = path.join(outDir, `${jobId}.wav`);
  const refAudioFull = path.resolve(root, voice.file_rel);

  const { report } = await synthesizeCloudTrack({
    segments,
    refAudioPath: refAudioFull,
    refText: voice.ref_text || '',
    outWavPath: outWav,
    cwd: root
  });

  const jobsDir = path.join(root, 'cloud-studio', 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  const binding = { version: 1, jobId, projectSlug: bound ? projectSlug : '', scriptSha256: bound ? bound.scriptSha256 : sha256Text(cleanText) };
  fs.writeFileSync(path.join(jobsDir, `${jobId}_binding.json`), JSON.stringify(binding, null, 2), 'utf8');

  return {
    ok: true,
    jobId,
    binding,
    fileName: `${jobId}.wav`,
    audioUrl: relUrl(root, outWav),
    voiceName: voice.name,
    warnings: check.warnings || [],
    report
  };
}

export function getVideoProjectDetail(slug) {
  const root = path.resolve(studioRoot());
  const safeSlug = String(slug || '').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
  if (!safeSlug) throw Object.assign(new Error('非法项目名'), { status: 400 });
  const dir = path.join(root, 'projects', safeSlug);
  if (!fs.existsSync(dir)) throw Object.assign(new Error('视频工程不存在'), { status: 404 });

  const summary = attachLivePlatformMetrics(scanProjectDir(root, dir));
  return {
    ...summary,
    project: safeJson(path.join(dir, 'project.json')) || {},
    gateReport: safeJson(path.join(dir, 'gate-report.json')),
    assetLedger: safeJson(path.join(dir, 'asset-ledger.json')),
    scriptMd: safeText(path.join(dir, 'script.md')),
    publishPackMd: safeText(path.join(dir, 'publish-pack.md'))
  };
}

export function saveVideoProjectScript(slug, { scriptMd, title, hookLine, expectedScriptMd } = {}) {
  const root = path.resolve(studioRoot());
  const safeSlug = String(slug || '').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
  if (!safeSlug) throw Object.assign(new Error('非法项目名'), { status: 400 });
  const dir = path.join(root, 'projects', safeSlug);
  if (!fs.existsSync(dir)) throw Object.assign(new Error('视频工程不存在'), { status: 404 });

  if (typeof scriptMd === 'string') {
    const file = path.join(dir, 'script.md');
    if (typeof expectedScriptMd === 'string') {
      const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      if (existing !== expectedScriptMd) {
        throw Object.assign(new Error('工程脚本已被其他程序修改，请重新打开后再应用建议'), { status: 409 });
      }
    }
    fs.writeFileSync(file, scriptMd, 'utf8');
  }
  const projFile = path.join(dir, 'project.json');
  const proj = safeJson(projFile) || {};
  let projChanged = false;
  if (typeof title === 'string' && title.trim() && title.trim() !== proj.title) {
    proj.title = title.trim();
    projChanged = true;
  }
  if (typeof hookLine === 'string' && hookLine.trim() !== (proj.hookLine || '')) {
    proj.hookLine = hookLine.trim();
    projChanged = true;
  }
  if (projChanged) {
    fs.writeFileSync(projFile, JSON.stringify(proj, null, 2), 'utf8');
  }
  syncStudioVaultToDb();
  return getVideoProjectDetail(safeSlug);
}

function safeDirectDirectory(parent, name, { create=false } = {}) {
  const target=path.join(parent,name);
  if (!fs.existsSync(target)) {
    if (!create) throw PROJECT_DELETE_ERROR('视频工程不存在',404);
    fs.mkdirSync(target);
  }
  const stat=fs.lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw PROJECT_DELETE_ERROR('拒绝移动链接或非目录工程',403);
  const resolved=fs.realpathSync(target);
  if (path.relative(parent,resolved)!==name) throw PROJECT_DELETE_ERROR('工程目录越出允许范围',403);
  return resolved;
}


const RECORDING_NAME=/^(audio|video)-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.webm$/;
const RECORDING_LIMIT=120*1024*1024;
function recordingLocation(slug,{write=false}={}) {
  if(typeof slug!=='string'||!/^[a-zA-Z0-9\-\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]{0,127}$/.test(slug))throw PROJECT_DELETE_ERROR('非法工程目录',400);
  const root=fs.realpathSync(path.resolve(studioRoot())),projects=safeDirectDirectory(root,'projects'),project=safeDirectDirectory(projects,slug);
  const metadataFile=path.join(project,'project.json');
  if(!fs.existsSync(metadataFile)||!fs.lstatSync(metadataFile).isFile()||fs.lstatSync(metadataFile).isSymbolicLink())throw PROJECT_DELETE_ERROR('工程状态无法确认');
  if(write){
    if(!publicationPolicy(safeJson(metadataFile)).canDelete)throw PROJECT_DELETE_ERROR('仅未发表工程可新增录制素材');
    const row=db.prepare('SELECT status,published_at,published_platforms_json FROM video_projects WHERE slug=?').get(slug);
    if(row){
      let platforms;try{platforms=JSON.parse(row.published_platforms_json||'[]');}catch{throw PROJECT_DELETE_ERROR('发布记录无法确认');}
      if(!publicationPolicy({status:row.status,publishedAt:row.published_at,publishedPlatforms:platforms}).canDelete)throw PROJECT_DELETE_ERROR('工程已发表，禁止新增录制素材');
    }
  }
  const dir=path.join(project,'recordings');
  return !fs.existsSync(dir)&&!write?null:safeDirectDirectory(project,'recordings',{create:write});
}
function recordingItem(slug,dir,filename){
  const m=RECORDING_NAME.exec(filename);
  if(!m)throw PROJECT_DELETE_ERROR('无效录制素材',400);
  const full=path.join(dir,filename);
  if(!fs.existsSync(full))throw PROJECT_DELETE_ERROR('录制素材不存在',404);
  const st=fs.lstatSync(full);
  if(!st.isFile()||st.isSymbolicLink()||path.relative(dir,fs.realpathSync(full))!==filename)throw PROJECT_DELETE_ERROR('非法录制素材路径',403);
  return {kind:m[1],filename,bytes:st.size,createdAt:st.mtime.toISOString(),url:'/api/video-assets/project/'+encodeURIComponent(slug)+'/recordings/'+encodeURIComponent(filename)};
}
export function listProjectRecordings(slug) {
  const dir=recordingLocation(slug);
  if(!dir)return {items:[]};
  const items=[];
  for(const f of fs.readdirSync(dir)){if(RECORDING_NAME.test(f)){try{items.push(recordingItem(slug,dir,f));}catch{}}}
  return {items:items.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))};
}
export function saveProjectRecording(slug,{kind,id,buffer,contentType}) {
  const filename=kind+'-'+id+'.webm';
  if(typeof id!=='string'||!RECORDING_NAME.test(filename)||!['audio','video'].includes(kind)||contentType!==kind+'/webm')throw PROJECT_DELETE_ERROR('录制格式或编号无效',400);
  if(!Buffer.isBuffer(buffer)||buffer.length<16||buffer.length>RECORDING_LIMIT||!buffer.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))||!buffer.subarray(0,4096).includes(Buffer.from('webm')))throw PROJECT_DELETE_ERROR('无效或过大的 WebM 录制',400);
  const dir=recordingLocation(slug,{write:true}),full=path.join(dir,filename);
  if(fs.existsSync(full)){
    const item=recordingItem(slug,dir,filename);
    if(item.bytes!==buffer.length||!crypto.timingSafeEqual(crypto.createHash('sha256').update(fs.readFileSync(full)).digest(),crypto.createHash('sha256').update(buffer).digest()))throw PROJECT_DELETE_ERROR('录制编号冲突',409);
    return item;
  }
  const tmp=path.join(dir,'.recording-'+crypto.randomUUID()+'.tmp');
  let written=false;
  try{
    fs.writeFileSync(tmp,buffer,{flag:'wx'});written=true;
    if(fs.existsSync(full))throw PROJECT_DELETE_ERROR('录制编号冲突',409);
    fs.renameSync(tmp,full);written=false;
    return recordingItem(slug,dir,filename);
  }finally{if(written&&fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export function resolveProjectRecording(slug,filename) {
  const dir=recordingLocation(slug);
  if(!dir)throw PROJECT_DELETE_ERROR('录制素材不存在',404);
  const item=recordingItem(slug,dir,filename);
  return {full:path.join(dir,item.filename),mime:item.kind+'/webm'};
}

/** Move an unpublished local project out of the active vault, then remove its exact index row.
 * No recursive deletion, remote publish deletion, or shared asset cleanup.
 */
export function deleteVideoProject(slug) {
  if (typeof slug !== 'string' || !/^[a-zA-Z0-9\-\u4e00-\u9fa5][a-zA-Z0-9_\-\u4e00-\u9fa5]{0,127}$/.test(slug)) {
    throw PROJECT_DELETE_ERROR('非法工程目录名',400);
  }
  if (activeVideoOperations || db.prepare("SELECT 1 FROM runner_jobs WHERE status='running' LIMIT 1").get()) {
    throw PROJECT_DELETE_ERROR('视频或本机 CLI 正在处理任务，请先等待完成后再删除');
  }
  const root=fs.realpathSync(path.resolve(studioRoot()));
  const projects=safeDirectDirectory(root,'projects');
  const dir=safeDirectDirectory(projects,slug);
  const metadataFile=path.join(dir,'project.json');
  if (!fs.existsSync(metadataFile) || !fs.lstatSync(metadataFile).isFile() || fs.lstatSync(metadataFile).isSymbolicLink()) {
    throw PROJECT_DELETE_ERROR('工程元数据缺失或不是普通文件，不能确认未发表状态');
  }
  const metadata=safeJson(metadataFile);
  const policy=publicationPolicy(metadata);
  if (!policy.canDelete) throw PROJECT_DELETE_ERROR(policy.deleteReason);
  const row=db.prepare('SELECT status,published_at,published_platforms_json FROM video_projects WHERE slug=?').get(slug);
  if (row) {
    let platforms; try { platforms=JSON.parse(row.published_platforms_json || '[]'); } catch { throw PROJECT_DELETE_ERROR('本地发布台账无法确认'); }
    if (!publicationPolicy({status:row.status,publishedAt:row.published_at,publishedPlatforms:platforms}).canDelete) {
      throw PROJECT_DELETE_ERROR('本地发布台账已记录发表或状态待核，禁止删除');
    }
  }
  // Separate hidden directory, same filesystem; no traversal or reparse points.
  const trash=safeDirectDirectory(root,'.trash',{create:true});
  const bucket=safeDirectDirectory(trash,'video-projects',{create:true});
  const destination=path.join(bucket,`${slug}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
  if (fs.existsSync(destination) || path.dirname(destination)!==bucket) throw PROJECT_DELETE_ERROR('回收目录冲突',409);
  // Fresh proof immediately before the atomic move. No await in this operation.
  if (!publicationPolicy(safeJson(metadataFile)).canDelete) throw PROJECT_DELETE_ERROR('工程已发生发表状态变化，禁止删除');
  fs.renameSync(dir,destination);
  try {
    transaction(() => db.prepare('DELETE FROM video_projects WHERE slug=?').run(slug));
  } catch (err) {
    try {
      if (!fs.existsSync(dir)) fs.renameSync(destination,dir);
      else throw Error('源位置已被占用');
    } catch {
      throw PROJECT_DELETE_ERROR('本地索引更新失败，工程完整保留在工作区 .trash/video-projects 中；请手动恢复',500);
    }
    throw err;
  }
  return {ok:true,slug,recyclePath:path.relative(root,destination).replace(/\\/g,'/'),localRemoved:!fs.existsSync(dir)};
}

export function createVideoProject({ slug, title, productHook = '', hookLine = '', tags = [] }) {
  const root = path.resolve(studioRoot());
  const cleanSlug = String(slug || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!cleanSlug) throw Object.assign(new Error('项目目录名（slug）仅支持英文、数字和短横线'), { status: 400 });
  const dir = path.join(root, 'projects', cleanSlug);
  if (fs.existsSync(dir)) throw Object.assign(new Error(`项目 ${cleanSlug} 已存在`), { status: 409 });

  fs.mkdirSync(dir, { recursive: true });
  const epTitle = String(title || cleanSlug).trim();
  const project = {
    episodeId: cleanSlug.toUpperCase(),
    title: epTitle,
    hookLine: String(hookLine || '').trim(),
    brandContext: 'personal_video',
    allowCompanyMention: false,
    productHook: String(productHook || '').trim(),
    hookFormula: 'H1 反常识打脸 + 真系统快闪',
    skeleton: 'SP-08 实机演示',
    video16x9: '',
    video9x16: '',
    srtFile: '',
    scriptFile: 'script.md',
    tags: Array.isArray(tags) && tags.length ? tags : ['AI落地', '效率工具', 'AI实战'],
    commentQuestion: '你平时遇到这类场景最头疼哪一步？评论区聊聊。'
  };
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'asset-ledger.json'), JSON.stringify({ episodeId: project.episodeId, assets: [] }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'script.md'), `# 口播脚本 · ${epTitle}\n\n${project.hookLine || '（0.0s 直击痛点/反常识，严禁“大家好”）'}\n`, 'utf8');
  return getVideoProjectDetail(cleanSlug);
}

export function getProjectPublishManifest(slug) {
  const d = getVideoProjectDetail(slug);
  const root = path.resolve(studioRoot());
  const raw = d.rawProject || {};
  const plats = raw.platforms || {};
  const title = d.title || slug;
  const hook = d.hookLine || '';
  const product = d.productHook || '';
  const baseTags = Array.isArray(raw.tags) && raw.tags.length ? raw.tags : ['AI工具', '效率工具', '开源神器', '办公技巧', 'AI实战'];
  const fmtHash = (ts) => (ts || []).map(t => `#${String(t).replace(/^#/, '')}`).join(' ');
  const resolveProjFile = (relName) => {
    if (!relName) return '';
    const abs = path.resolve(d.dir, relName);
    return fs.existsSync(abs) ? abs : '';
  };
  const fileUrlFor = (absPath) => {
    if (!absPath) return '';
    const rel = path.relative(root, absPath).replace(/\\/g, '/');
    return `/api/video-assets/file?rel=${encodeURIComponent(rel)}`;
  };
  const videoPath = resolveProjFile(raw.video16x9 || d.video16x9 || '') || resolveProjFile(raw.video9x16 || '');
  const srtPath = resolveProjFile(raw.srtFile || d.srtFile || '');

  const specs = [
    {
      id: 'douyin', name: '抖音', account: '锵豪边做边说', coverSpec: '4:3 横 + 3:4 竖',
      coverFile: plats.douyin?.cover || raw.cover4x3 || 'cover-4x3.png',
      coverFileVert: plats.douyin?.coverVert || raw.cover3x4 || 'cover-3x4.png',
      title: plats.douyin?.title || title.slice(0, 30),
      shortTitle: '',
      tags: plats.douyin?.tags || baseTags,
      description: plats.douyin?.description || `${(plats.douyin?.title || title).slice(0, 30)} ${fmtHash(plats.douyin?.tags || baseTags)}`,
      pinnedComment: plats.douyin?.pinnedComment || raw.commentQuestion || ''
    },
    {
      id: 'wechat_channels', name: '微信视频号', account: '锵豪边做边说', coverSpec: '3:4 竖封面',
      coverFile: plats.wechat_channels?.cover || raw.cover3x4 || 'cover-3x4.png',
      title: plats.wechat_channels?.title || title.slice(0, 16),
      shortTitle: plats.wechat_channels?.shortTitle || title.slice(0, 16),
      tags: plats.wechat_channels?.tags || ['老板思维', '企业数字化', '实用小工具', 'AI实战'],
      description: plats.wechat_channels?.description || `${hook || title} ${fmtHash(plats.wechat_channels?.tags || ['老板思维', '企业数字化', '实用小工具', 'AI实战'])}`,
      pinnedComment: ''
    },
    {
      id: 'xiaohongshu', name: '小红书', account: '边做边说', coverSpec: '3:4 竖封面',
      coverFile: plats.xiaohongshu?.cover || raw.cover3x4 || 'cover-3x4.png',
      title: (plats.xiaohongshu?.title || title).slice(0, 20),
      shortTitle: '',
      tags: plats.xiaohongshu?.tags || ['宝藏软件分享', '免费软件', '职场避坑', '开源工具'],
      description: plats.xiaohongshu?.description || `${hook || title}\n\n${product}\n\n${fmtHash(plats.xiaohongshu?.tags || ['宝藏软件分享', '免费软件', '职场避坑', '开源工具'])}`,
      pinnedComment: ''
    },
    {
      id: 'bilibili', name: 'B 站', account: '锵豪边做边说', coverSpec: '16:9 横封面',
      coverFile: plats.bilibili?.cover || raw.cover16x9 || 'cover-16x9.png',
      title: plats.bilibili?.title || title,
      shortTitle: '',
      tags: plats.bilibili?.tags || ['开源软件', 'AI编程', '桌面工具', '效率神器', '独立开发'],
      description: plats.bilibili?.description || `${hook || title}\n\n相关产品与工具：${product}`,
      partition: plats.bilibili?.partition || '科技 -> 软件应用',
      pinnedComment: ''
    },
    {
      id: 'youtube', name: 'YouTube', account: '锵豪边做边说', coverSpec: '16:9 + .srt',
      coverFile: plats.youtube?.cover || raw.cover16x9 || 'cover-16x9.png',
      title: plats.youtube?.title || title,
      shortTitle: '',
      tags: plats.youtube?.tags || ['OpenSource', 'OfflineTool', 'Productivity', 'AITools'],
      description: plats.youtube?.description || `${hook || title}\n\nProduct: ${product}`,
      pinnedComment: ''
    }
  ];

  return {
    ok: true,
    slug: d.slug,
    episodeId: d.episodeId,
    title,
    videoPath,
    srtPath,
    platforms: specs.map(s => {
      const coverPath = resolveProjFile(s.coverFile);
      const coverPathVert = s.coverFileVert ? resolveProjFile(s.coverFileVert) : '';
      return {
        ...s,
        videoPath,
        coverPath,
        coverPathVert,
        coverUrl: fileUrlFor(coverPath),
        srtPath: s.id === 'youtube' ? srtPath : ''
      };
    })
  };
}

export function runVideoProjectGate(slug) { return withVideoOperation(() => runVideoProjectGateImpl(slug)); }
function runVideoProjectGateImpl(slug) {
  const root = path.resolve(studioRoot());
  const detail = getVideoProjectDetail(slug);
  const pyBin = path.join(root, '.venv', 'Scripts', 'python.exe');
  const gateScript = path.join(root, 'gate', 'video_publish_gate.py');
  if (!fs.existsSync(pyBin) || !fs.existsSync(gateScript)) {
    throw Object.assign(new Error('未在视频工坊目录找到 .venv 或 gate/video_publish_gate.py'), { status: 400 });
  }
  return new Promise((resolve, reject) => {
    const p = spawn(pyBin, [gateScript, detail.dir], { cwd: root, windowsHide: true });
    let out = '', err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => (out += d));
    p.stderr.on('data', d => (err += d));
    p.on('error', reject);
    p.on('close', code => {
      // Exit code 2 means gate ran cleanly and returned FAIL verdict (not a crash)
      if (code === 0 || code === 2) {
        resolve({ ok: code === 0, exitCode: code, output: out + err, detail: getVideoProjectDetail(slug) });
      } else {
        reject(new Error(`闸门执行异常 (${code}): ${(err || out).slice(-600)}`));
      }
    });
  });
}
