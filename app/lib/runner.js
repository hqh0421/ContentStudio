/**
 * Dual-Mode Execution Runner (Local CLI Bridge + Commercial Qianzhi-Harness)
 *
 * Mode 1: local_cli  — delegates to strong local CLIs (agy / codex / claude) installed on the user's machine.
 * Mode 2: qianzhi_harness — delegates the exact same TaskSpec to a commercial qianzhi-harness orchestrator API.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { db, getSetting } from './db.js';
import { log } from './logger.js';

function resolveDefaultStudioRoot() {
  if (process.env.VIDEO_STUDIO_ROOT) return process.env.VIDEO_STUDIO_ROOT;
  if (process.platform === 'win32' && fs.existsSync('D:\\AI\\creator-video-studio')) {
    return 'D:\\AI\\creator-video-studio';
  }
  return path.join(os.homedir(), 'ContentStudioVault');
}
const DEFAULT_STUDIO_ROOT = resolveDefaultStudioRoot();
const MAX_LOG_CHARS = 120000;
const activeProcs = new Map(); // jobId -> ChildProcess | AbortController

let cliCache = null;
let cliCacheAt = 0;

function whichBin(name) {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const r = spawnSync(cmd, [name], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    if (r.status === 0 && r.stdout) {
      const first = r.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
      if (first) return first;
    }
  } catch { /* ignore */ }
  // Fallback scan common Windows global CLI dirs (npm / pnpm / D:\cli / .codex)
  if (process.platform === 'win32') {
    const userProfile = process.env.USERPROFILE || '';
    const appData = process.env.APPDATA || '';
    const localApp = process.env.LOCALAPPDATA || '';
    const candidates = [
      path.join('D:\\cli', `${name}.exe`),
      ...(name === 'codex' ? [
        path.join(userProfile, '.codex', '.sandbox-bin', 'codex.exe'),
        path.join(userProfile, '.codex', 'plugins', '.plugin-appserver', 'codex.exe')
      ] : []),
      path.join(appData, 'npm', `${name}.cmd`),
      path.join(localApp, 'pnpm', `${name}.cmd`)
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return '';
}

function probeVersion(binPath) {
  if (!binPath) return '';
  try {
    const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(binPath);
    const r = spawnSync(binPath, ['--version'], {
      encoding: 'utf8', timeout: 2500, windowsHide: true, shell: useShell
    });
    const txt = (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || '';
    return txt.slice(0, 64);
  } catch { return ''; }
}

export function detectLocalClis(force = false) {
  if (!force && cliCache && Date.now() - cliCacheAt < 60000) return cliCache;
  const defs = [
    { id: 'agy', label: 'Antigravity (AGY)', sub: 'Google Antigravity 本机 CLI', installPkg: '', loginArgs: ['login'] },
    { id: 'codex', label: 'OpenAI Codex (GPT)', sub: 'OpenAI 官方 GPT CLI', installPkg: '@openai/codex', loginArgs: ['login'] }
  ];
  cliCache = {};
  for (const d of defs) {
    const bin = whichBin(d.id);
    cliCache[d.id] = {
      ...d,
      path: bin,
      available: Boolean(bin),
      version: bin ? probeVersion(bin) : ''
    };
  }
  cliCacheAt = Date.now();
  return cliCache;
}

export function studioRoot() {
  return String(getSetting('runner.studio_root', DEFAULT_STUDIO_ROOT) || DEFAULT_STUDIO_ROOT).trim();
}

export function publicRunnerConfig(forceDetect = false) {
  const mode = String(getSetting('runner.mode', 'local_cli') || 'local_cli');
  const cliProvider = String(getSetting('runner.cli_provider', 'agy') || 'agy');
  const cliModel = String(getSetting('runner.cli_model', '') || '').trim();
  const harnessUrl = String(getSetting('runner.harness_url', '') || '').trim();
  const harnessToken = String(getSetting('runner.harness_token', '') || '').trim();
  const clis = detectLocalClis(forceDetect);
  const root = studioRoot();

  const ready = mode === 'qianzhi_harness'
    ? Boolean(harnessUrl)
    : Boolean(clis[cliProvider]?.available);

  return {
    mode,
    cli_provider: cliProvider,
    cli_model: cliModel,
    studio_root: root,
    studio_exists: fs.existsSync(root),
    harness_url: harnessUrl,
    harness_has_token: Boolean(harnessToken),
    clis,
    ready
  };
}

function appendJobLog(id, chunk) {
  const row = db.prepare('SELECT log_text FROM runner_jobs WHERE id = ?').get(id);
  if (!row) return;
  let next = (row.log_text || '') + chunk;
  if (next.length > MAX_LOG_CHARS) next = '…(前文已截断)…\n' + next.slice(-MAX_LOG_CHARS);
  db.prepare('UPDATE runner_jobs SET log_text = ? WHERE id = ?').run(next, id);
}

function finishJob(id, { status, exitCode = null, error = '' }) {
  activeProcs.delete(id);
  db.prepare(`
    UPDATE runner_jobs
    SET status = ?, exit_code = ?, error = ?, finished_at = datetime('now','localtime')
    WHERE id = ? AND status = 'running'
  `).run(status, exitCode, error, id);
}

function buildCliCommand(provider, cliBin, { prompt, workspace, model }) {
  if (provider === 'agy') {
    const args = ['--print', prompt, '--mode', 'auto', '--output-format', 'text'];
    if (workspace) args.push('--add-dir', workspace);
    if (model) args.push('--model', model);
    return { cmd: cliBin, args, stdinText: null };
  }
  if (provider === 'codex') {
    // Pass prompt via stdin ('-') so Windows .cmd wrappers never mangle Chinese/multiline/quotes
    const args = ['exec', '-', '--full-auto', '--skip-git-repo-check'];
    if (workspace) args.push('--cd', workspace);
    if (model) args.push('--model', model);
    return { cmd: cliBin, args, stdinText: prompt };
  }
  throw new Error(`不支持的本地 CLI: ${provider}`);
}

export function startRunnerJob({ mode, provider, skill = '', title = '', prompt, workspace = '' }) {
  const cfg = publicRunnerConfig();
  const useMode = mode || cfg.mode || 'local_cli';
  const useProvider = useMode === 'qianzhi_harness' ? 'qianzhi-harness' : (provider || cfg.cli_provider || 'agy');
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new Error('请填写要派发的任务指令');

  const workDir = workspace && fs.existsSync(workspace)
    ? workspace
    : (fs.existsSync(cfg.studio_root) ? cfg.studio_root : process.cwd());

  const fullPrompt = skill
    ? `请先读取并严格遵循技能 \`${skill}\` 的规范，在工作目录 \`${workDir}\` 完成以下任务：\n\n${cleanPrompt}`
    : cleanPrompt;

  const id = 'rj_' + crypto.randomBytes(6).toString('hex');
  db.prepare(`
    INSERT INTO runner_jobs (id, mode, provider, skill, title, workspace, prompt, status, log_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)
  `).run(
    id, useMode, useProvider, skill,
    title || (skill ? `${skill} 任务` : cleanPrompt.slice(0, 36)),
    workDir, fullPrompt,
    `[runner] mode=${useMode} provider=${useProvider} cwd=${workDir}\n`
  );

  // Write standardized task-brief.json into workspace for traceability & harness compatibility
  try {
    const briefDir = path.join(workDir, '.runner-briefs');
    fs.mkdirSync(briefDir, { recursive: true });
    fs.writeFileSync(path.join(briefDir, `${id}.json`), JSON.stringify({
      id, mode: useMode, provider: useProvider, skill, title, workspace: workDir,
      prompt: fullPrompt, created_at: new Date().toISOString()
    }, null, 2), 'utf8');
  } catch { /* non-fatal */ }

  if (useMode === 'qianzhi_harness') {
    runHarnessAsync(id, { url: cfg.harness_url, token: String(getSetting('runner.harness_token', '') || ''), skill, workspace: workDir, prompt: fullPrompt });
  } else {
    const cliInfo = cfg.clis[useProvider];
    if (!cliInfo || !cliInfo.available) {
      finishJob(id, {
        status: 'failed',
        error: `本机未检测到 ${useProvider} CLI（可在设置中切换已就绪的 CLI，或安装后刷新检测）`
      });
      return getRunnerJob(id);
    }
    runLocalCliAsync(id, useProvider, cliInfo.path, {
      prompt: fullPrompt, workspace: workDir, model: cfg.cli_model
    });
  }

  log.info('runner job started', { id, mode: useMode, provider: useProvider, skill });
  return getRunnerJob(id);
}

function runLocalCliAsync(id, provider, cliBin, opts) {
  const { cmd, args, stdinText } = buildCliCommand(provider, cliBin, opts);
  appendJobLog(id, `[cli] ${path.basename(cmd)} ${args.slice(0, 5).map(a => a.length > 60 ? a.slice(0, 60) + '…' : a).join(' ')}\n\n`);

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(cmd);
  const child = spawn(cmd, args, {
    cwd: opts.workspace,
    shell: useShell,
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: '0' }
  });
  activeProcs.set(id, { kind: 'proc', proc: child });
  if (stdinText != null && child.stdin) {
    child.stdin.write(stdinText);
    child.stdin.end();
  }

  child.stdout?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.stderr?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.on('error', err => {
    appendJobLog(id, `\n[error] ${err.message}\n`);
    finishJob(id, { status: 'failed', exitCode: -1, error: err.message });
  });
  child.on('close', code => {
    appendJobLog(id, `\n[exit] code=${code}\n`);
    finishJob(id, {
      status: code === 0 ? 'done' : 'failed',
      exitCode: code,
      error: code === 0 ? '' : `CLI 退出码 ${code}`
    });
  });
}

async function runHarnessAsync(id, { url, token, skill, workspace, prompt }) {
  if (!url) {
    finishJob(id, { status: 'failed', error: '尚未配置 qianzhi-harness 服务地址（请在右上角「设置 → 执行引擎」填写）' });
    return;
  }
  const ac = new AbortController();
  activeProcs.set(id, { kind: 'abort', ac });
  appendJobLog(id, `[harness] POST ${url}\n`);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ run_id: id, skill, workspace, prompt }),
      signal: ac.signal
    });
    const text = await res.text();
    appendJobLog(id, text + '\n');
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    finishJob(id, { status: 'done', exitCode: 0 });
  } catch (err) {
    if (ac.signal.aborted) {
      finishJob(id, { status: 'cancelled', error: '已手动中止' });
    } else {
      appendJobLog(id, `\n[harness error] ${err.message}\n`);
      finishJob(id, { status: 'failed', error: err.message });
    }
  }
}

export function cancelRunnerJob(id) {
  const entry = activeProcs.get(id);
  if (entry) {
    if (entry.kind === 'proc') {
      try { entry.proc.kill('SIGTERM'); } catch { /* ignore */ }
    } else if (entry.kind === 'abort') {
      entry.ac.abort();
    }
  }
  finishJob(id, { status: 'cancelled', error: '用户已手动中止' });
  return getRunnerJob(id);
}

export function getRunnerJob(id) {
  return db.prepare('SELECT * FROM runner_jobs WHERE id = ?').get(id) || null;
}

export function listRunnerJobs(limit = 30) {
  return db.prepare(`
    SELECT id, mode, provider, skill, title, workspace, status, exit_code, error, created_at, finished_at,
           substr(log_text, max(1, length(log_text) - 400)) AS log_tail
    FROM runner_jobs ORDER BY created_at DESC LIMIT ?
  `).all(Math.min(Number(limit) || 30, 100));
}

/** 前端一键安装本机 CLI（如 @openai/codex / @anthropic-ai/claude-code），实时流式写进 runner_jobs。 */
export function installLocalCli(provider) {
  const clis = detectLocalClis(true);
  const info = clis[provider];
  if (!info) throw Object.assign(new Error(`未知 CLI: ${provider}`), { status: 400 });
  if (!info.installPkg) {
    throw Object.assign(new Error(`${info.label} 需通过官方安装包安装，无法走 npm 一键装`), { status: 400 });
  }
  const npmBin = whichBin('npm');
  if (!npmBin) throw Object.assign(new Error('本机未检测到 npm，请先安装 Node.js'), { status: 400 });

  const id = 'rj_inst_' + crypto.randomBytes(5).toString('hex');
  db.prepare(`
    INSERT INTO runner_jobs (id, mode, provider, skill, title, workspace, prompt, status, log_text)
    VALUES (?, 'local_cli', ?, 'cli-install', ?, ?, ?, 'running', ?)
  `).run(id, provider, `安装 ${info.label}`, process.cwd(), `npm install -g ${info.installPkg}`, `[install] npm install -g ${info.installPkg}\n`);

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(npmBin);
  const child = spawn(npmBin, ['install', '-g', info.installPkg, '--no-audit', '--no-fund'], {
    shell: useShell, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' }
  });
  activeProcs.set(id, { kind: 'proc', proc: child });
  child.stdout?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.stderr?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.on('error', err => {
    appendJobLog(id, `\n[error] ${err.message}\n`);
    finishJob(id, { status: 'failed', exitCode: -1, error: err.message });
  });
  child.on('close', code => {
    cliCache = null; // 安装完立即失效缓存，前端刷新即可变绿
    appendJobLog(id, `\n[exit] code=${code}\n`);
    finishJob(id, { status: code === 0 ? 'done' : 'failed', exitCode: code, error: code === 0 ? '' : `npm 退出码 ${code}` });
  });
  return getRunnerJob(id);
}

/** 前端一键唤起本机 CLI 登录（拉起系统浏览器 OAuth 流程并把提示链接输出到日志）。 */
export function loginLocalCli(provider) {
  const clis = detectLocalClis(true);
  const info = clis[provider];
  if (!info || !info.available) {
    throw Object.assign(new Error(`本机未检测到 ${provider} CLI，请先安装`), { status: 400 });
  }
  const id = 'rj_auth_' + crypto.randomBytes(5).toString('hex');
  db.prepare(`
    INSERT INTO runner_jobs (id, mode, provider, skill, title, workspace, prompt, status, log_text)
    VALUES (?, 'local_cli', ?, 'cli-login', ?, ?, ?, 'running', ?)
  `).run(id, provider, `登录 ${info.label}`, process.cwd(), `${provider} ${info.loginArgs.join(' ')}`, `[login] 正在唤起 ${info.label} 登录流程（请在弹出的浏览器中完成授权）…\n`);

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(info.path);
  const child = spawn(info.path, info.loginArgs, {
    shell: useShell, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' }
  });
  activeProcs.set(id, { kind: 'proc', proc: child });
  child.stdout?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.stderr?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.on('error', err => {
    appendJobLog(id, `\n[error] ${err.message}\n`);
    finishJob(id, { status: 'failed', exitCode: -1, error: err.message });
  });
  child.on('close', code => {
    appendJobLog(id, `\n[exit] code=${code}\n`);
    finishJob(id, { status: code === 0 ? 'done' : 'failed', exitCode: code, error: code === 0 ? '' : `登录进程退出码 ${code}` });
  });
  return getRunnerJob(id);
}

/** 前端一键实测连通（只读极简探针，35s 超时）。 */
export async function testRunnerConnection({ mode, provider }) {
  const cfg = publicRunnerConfig(true);
  const useMode = mode || cfg.mode || 'local_cli';
  const t0 = Date.now();

  if (useMode === 'qianzhi_harness') {
    if (!cfg.harness_url) return { ok: false, ms: 0, error: '未配置 qianzhi-harness 服务地址' };
    try {
      const healthUrl = cfg.harness_url.replace(/\/api\/runs\/?$/, '/health');
      const r = await fetch(healthUrl, { method: 'GET', signal: AbortSignal.timeout(8000) });
      return { ok: r.ok, ms: Date.now() - t0, reply: `HTTP ${r.status}`, error: r.ok ? '' : `HTTP ${r.status}` };
    } catch (err) {
      return { ok: false, ms: Date.now() - t0, error: err.message };
    }
  }

  const useProvider = provider || cfg.cli_provider || 'agy';
  const info = cfg.clis[useProvider];
  if (!info || !info.available) {
    return { ok: false, ms: 0, error: `本机未检测到 ${useProvider} CLI` };
  }

  const probePrompt = '只回复两个字：连通';
  let args = [];
  let stdinText = null;
  if (useProvider === 'agy') {
    args = ['--print', probePrompt, '--mode', 'plan', '--output-format', 'text'];
  } else if (useProvider === 'codex') {
    args = ['exec', '-', '--skip-git-repo-check'];
    stdinText = probePrompt;
  }

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(info.path);
  return new Promise((resolve) => {
    const child = spawn(info.path, args, {
      cwd: fs.existsSync(cfg.studio_root) ? cfg.studio_root : process.cwd(),
      shell: useShell, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' }
    });
    if (stdinText != null && child.stdin) {
      child.stdin.write(stdinText);
      child.stdin.end();
    }
    let out = '', err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      resolve({ ok: false, ms: Date.now() - t0, error: '探测超时（35s），请确认该 CLI 已完成登录授权' });
    }, 35000);
    child.stdout?.on('data', d => (out += d.toString('utf8')));
    child.stderr?.on('data', d => (err += d.toString('utf8')));
    child.on('error', e => { clearTimeout(timer); resolve({ ok: false, ms: Date.now() - t0, error: e.message }); });
    child.on('close', code => {
      clearTimeout(timer);
      const reply = out.trim().slice(0, 120);
      resolve({
        ok: code === 0,
        ms: Date.now() - t0,
        reply: reply || (code === 0 ? 'CLI 已响应' : ''),
        error: code === 0 ? '' : (err.trim() || out.trim() || `退出码 ${code}`).slice(0, 220)
      });
    });
  });
}
