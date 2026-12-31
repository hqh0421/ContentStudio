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
import { spawn } from 'node:child_process';
import { studioRoot } from './runner.js';

const ALLOWED_EXT = new Set(['.mp4', '.webm', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.srt', '.json', '.md', '.txt']);

function safeJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch { return null; }
}

function safeText(filePath, maxChars = 60000) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const txt = fs.readFileSync(filePath, 'utf8');
    return txt.length > maxChars ? txt.slice(0, maxChars) : txt;
  } catch { return ''; }
}

function relUrl(root, fullPath) {
  if (!fullPath || !fs.existsSync(fullPath)) return '';
  const rel = path.relative(root, fullPath).replace(/\\/g, '/');
  return `/api/video-assets/file?rel=${encodeURIComponent(rel)}`;
}

export function resolveStudioFile(relPath) {
  const root = path.resolve(studioRoot());
  const clean = String(relPath || '').replace(/^\/+/, '');
  const full = path.resolve(root, clean);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error('非法路径');
    err.status = 403;
    throw err;
  }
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

function scanProjectDir(root, dirPath) {
  const slug = path.basename(dirPath);
  const proj = safeJson(path.join(dirPath, 'project.json')) || {};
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

  return {
    slug,
    dir: dirPath,
    episodeId: proj.episodeId || slug,
    title: proj.title || slug,
    hookLine: proj.hookLine || '',
    productHook: proj.productHook || '',
    hookFormula: proj.hookFormula || '',
    skeleton: proj.skeleton || '',
    tags: proj.tags || [],
    gateStatus: gate?.status || 'UNCHECKED',
    gateFails: gate?.failCount ?? null,
    gateWarns: gate?.warnCount ?? null,
    assetCount: ledger?.assets?.length ?? 0,
    hasJianying: jyDraft,
    hasPublishPack: pubPack,
    video16x9Url: relUrl(root, v16),
    video16x9Bytes: v16 ? fs.statSync(v16).size : 0,
    video9x16Url: relUrl(root, v9),
    video9x16Bytes: v9 ? fs.statSync(v9).size : 0,
    srtUrl: relUrl(root, srt),
    cover16x9Url: relUrl(root, c16),
    cover4x3Url: relUrl(root, c43),
    cover3x4Url: relUrl(root, c34),
    cover9x16Url: relUrl(root, c34),
    updatedAt: stat.mtime.toISOString().slice(0, 16).replace('T', ' ')
  };
}

export function listVideoAssets() {
  const root = path.resolve(studioRoot());
  if (!fs.existsSync(root)) {
    return { exists: false, root, projects: [], outputs: [], demos: [], stats: { projects: 0, videos: 0, gatePassed: 0, jianyingDrafts: 0 } };
  }

  const projectsDir = path.join(root, 'projects');
  const projects = fs.existsSync(projectsDir)
    ? fs.readdirSync(projectsDir, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('_'))
        .map(d => scanProjectDir(root, path.join(projectsDir, d.name)))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : [];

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
    root,
    projects,
    outputs,
    demos,
    stats: {
      projects: projects.length,
      videos: outputs.length,
      gatePassed: projects.filter(p => p.gateStatus === 'PASS' || p.gateStatus === 'PASS_WITH_WARN').length,
      jianyingDrafts: projects.filter(p => p.hasJianying).length
    }
  };
}

export function getVideoProjectDetail(slug) {
  const root = path.resolve(studioRoot());
  const safeSlug = String(slug || '').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '');
  if (!safeSlug) throw Object.assign(new Error('非法项目名'), { status: 400 });
  const dir = path.join(root, 'projects', safeSlug);
  if (!fs.existsSync(dir)) throw Object.assign(new Error('视频工程不存在'), { status: 404 });

  const summary = scanProjectDir(root, dir);
  return {
    ...summary,
    project: safeJson(path.join(dir, 'project.json')) || {},
    gateReport: safeJson(path.join(dir, 'gate-report.json')),
    assetLedger: safeJson(path.join(dir, 'asset-ledger.json')),
    scriptMd: safeText(path.join(dir, 'script.md')),
    publishPackMd: safeText(path.join(dir, 'publish-pack.md'))
  };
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

export function runVideoProjectGate(slug) {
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
    p.stdout.on('data', d => (out += d.toString('utf8')));
    p.stderr.on('data', d => (err += d.toString('utf8')));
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
