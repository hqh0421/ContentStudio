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
import { fileURLToPath } from 'node:url';
import { discoverCliCandidates } from './cli-discovery.js';
import { resolveLocalRunnerWorkspace } from './native-http-boundary.js';
import { spawn, spawnSync } from 'node:child_process';
import { db, DATA_DIR, getSetting, setSetting } from './db.js';
import { resolveConfig as resolveLlmConfig } from './llm.js';
import { log } from './logger.js';
import { CLI_MODELS_KEY, CLI_EFFORTS, readCliProfiles, cliModelArgs, vendorDeclaredModels } from './cli-model-options.js';
import { CODEBUDDY_PACKAGE, codebuddyPrefix, codebuddyEntry, codebuddyInvocation, codebuddyCommand, codebuddyEnv, codebuddyEvent, codebuddyDecoder, codebuddyWindowsLoginCommand } from './codebuddy-cli.js';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS_WORKER_PY = path.join(APP_DIR, 'scripts', 'qianzhi_harness_runner.py');

function resolveDefaultStudioRoot() {
  if (process.env.VIDEO_STUDIO_ROOT) return process.env.VIDEO_STUDIO_ROOT;
  if (process.platform === 'win32' && fs.existsSync('D:\\AI\\creator-video-studio')) {
    return 'D:\\AI\\creator-video-studio';
  }
  const legacyVault = path.join(os.homedir(), 'ContentStudioVault');
  return fs.existsSync(legacyVault) ? legacyVault : path.join(DATA_DIR, 'workspace');
}
const DEFAULT_STUDIO_ROOT = resolveDefaultStudioRoot();
const MAX_LOG_CHARS = 120000;
const activeProcs = new Map(); // jobId -> ChildProcess | AbortController
const jobChatBindings = new Map(); // jobId -> { messageId, conversationId, mode, provider, skill, onSessionId }
const liveJobReplies = new Map(); // jobId -> { text, statusText, sessionId, structured }

export function extractCleanCliReply(logText = '') {
  const lines = String(logText || '').replace(/\r\n/g, '\n').split('\n');
  const kept = [];
  for (const line of lines) {
    if (/^\[(runner|cli|qianzhi-harness|harness-remote|exit)\]\s/.test(line)) continue;
    // Skip raw NDJSON stream-json lines when falling back to DB log_text
    if (/^\{"event":"(init|step_update|result)"/.test(line.trim()) || /^\{"type":"(?:thread\.|turn\.|item\.|error|system|assistant|user|result|stream_event)/.test(line.trim())) continue;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

export function extractReplyFromStreamJsonLog(logText = '') {
  const lines = String(logText || '').replace(/\r\n/g, '\n').split('\n');
  let finalResp = '';
  let deltas = '';
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const ev = JSON.parse(t);
      if(ev.type==='result'&&typeof ev.result==='string'&&ev.is_error!==true){finalResp=ev.result;} else if(ev.type==='assistant'&&Array.isArray(ev.message?.content)){const u=codebuddyEvent(ev);if(u.text)finalResp=u.text;} else if (ev.event === 'result' && typeof ev.result?.response === 'string') {
        finalResp = ev.result.response;
      } else if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
        finalResp = ev.item.text;
      } else if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response' && typeof ev.step_update?.text_delta === 'string') {
        deltas += ev.step_update.text_delta;
      }
    } catch { /* ignore non-json line */ }
  }
  return (finalResp || deltas).trim();
}

export function bindJobToChatMessage(jobId, binding) {
  jobChatBindings.set(jobId, binding);
  const live = liveJobReplies.get(jobId);
  if (live?.sessionId && binding?.onSessionId) {
    try { binding.onSessionId(live.sessionId); } catch { /* ignore */ }
  }
  const job = getRunnerJob(jobId);
  if (job && job.status !== 'running') {
    syncBoundChatMessage(jobId, { status: job.status, exitCode: job.exit_code, error: job.error || '' });
  }
}

function syncBoundChatMessage(jobId, finalMeta = null) {
  const b = jobChatBindings.get(jobId);
  if (!b) return;
  const row = db.prepare('SELECT status, exit_code, error, log_text FROM runner_jobs WHERE id = ?').get(jobId);
  if (!row) return;
  const live = liveJobReplies.get(jobId);
  const clean = live?.structured
    ? (live.text || '').trim()
    : (extractReplyFromStreamJsonLog(row.log_text || '') || extractCleanCliReply(row.log_text || ''));
  const status = finalMeta?.status || row.status || 'running';
  const err = finalMeta?.error ?? row.error ?? '';
  const content = clean || (status === 'failed' ? `执行失败：${err || '未知错误'}` : (status === 'cancelled' ? '已手动中止。' : ''));
  const payload = {
    runner_job_id: jobId,
    mode: b.mode,
    provider: b.provider,
    skill: b.skill || '',
    status,
    status_text: status === 'running' ? (live?.statusText || '') : '',
    session_id: live?.sessionId || '',
    exit_code: finalMeta?.exitCode ?? row.exit_code ?? null,
    error: err
  };
  db.prepare('UPDATE messages SET content = ?, payload_json = ? WHERE id = ?')
    .run(content, JSON.stringify(payload), b.messageId);
  if (status !== 'running') {
    jobChatBindings.delete(jobId);
    liveJobReplies.delete(jobId);
  }
}

let cliCache = null;
let cliCacheAt = 0;
let harnessCache = null;
let harnessCacheAt = 0;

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

function probeCodebuddy(bin){try{const c=codebuddyInvocation(bin,['--version']);const r=spawnSync(c.cmd,c.args,{encoding:'utf8',timeout:5000,windowsHide:true,shell:false,env:codebuddyEnv()});return r.status===0?String(r.stdout||'').trim().split(/\r?\n/)[0].slice(0,64):'';}catch{return '';}}

export function detectLocalClis(force = false) {
  if (!force && cliCache && Date.now() - cliCacheAt < 60000) return cliCache;
  const defs = [
    { id: 'agy', label: 'Antigravity (AGY)', sub: 'Google Antigravity 本机 CLI', installPkg: '', loginArgs: ['login'] },
    { id: 'codex', label: 'OpenAI Codex (GPT)', sub: 'OpenAI 官方 GPT CLI', installPkg: '@openai/codex@0.153.4', loginArgs: ['login'] },
    { id: 'codebuddy', label: '腾讯 WorkBuddy Code', sub: '本地官方 CLI · 登录后使用 · 对话历史由 ContentStudio 管理', installPkg: CODEBUDDY_PACKAGE, loginArgs: [] }
  ];
  cliCache = {};
  const inventory = discoverCliCandidates({appRoot:path.dirname(APP_DIR),dataDir:DATA_DIR,workspace:studioRoot()});
  for (const d of defs) {
    const candidate = inventory[d.id]?.[0];
    cliCache[d.id] = {...d,path:candidate?.path||'',available:Boolean(candidate),version:candidate?.version||'',source:candidate?.source||'',verified:false};
  }
  cliCacheAt = Date.now();
  return cliCache;
}

export function studioRoot() {
  return String(getSetting('runner.studio_root', DEFAULT_STUDIO_ROOT) || DEFAULT_STUDIO_ROOT).trim();
}

export function resolveRunnerWorkspace(requested = '') {
  const configured = studioRoot();
  const managed = path.join(DATA_DIR, 'workspace');
  // Only the app's own default workspace may be created automatically. A
  // configured but missing root must be corrected by the user, not guessed.
  if (configured === managed && !getSetting('runner.studio_root', '') && !fs.existsSync(managed)) {
    if (requested !== '' && requested !== managed) {
      const err = Error('请使用设置中的本地工作目录'); err.status = 400; throw err;
    }
    resolveLocalRunnerWorkspace(DATA_DIR);
    fs.mkdirSync(managed);
  }
  return resolveLocalRunnerWorkspace(configured, requested);
}

/** 探测本机可导入 qianzhi_harness SDK 的 Python 解释器（支持内嵌模式，零远端服务） */
const SDK_VERSION = '0.4.0.dev8';
function embeddedCandidates(){
  return [...new Set([
    process.env.QIANZHI_PYTHON || '',
    path.join(APP_DIR,'..','runtime','python','python.exe'),
    path.join(APP_DIR,'.venv','Scripts','python.exe'),
    path.join(APP_DIR,'.venv','bin','python')
  ].filter(p=>p&&path.isAbsolute(p)&&fs.existsSync(p)))];
}
function embeddedInventory(){
  for(const py of embeddedCandidates()){
    const sites = [path.join(path.dirname(py),'Lib','site-packages'),
      path.join(path.dirname(py),'..','Lib','site-packages')];
    for(const site of sites){
      const metadata=path.join(site,'qianzhi_harness-'+SDK_VERSION+'.dist-info','METADATA');
      try{
        if(fs.statSync(metadata).size<=1024*1024 && /^Version: 0\.4\.0\.dev8\s*$/m.test(fs.readFileSync(metadata,'utf8'))){
          return {available:true,pythonBin:py,version:SDK_VERSION,sdkPath:path.join(site,'qianzhi_harness','__init__.py'),extraPythonPath:'',verified:false};
        }
      }catch{}
    }
  }
  return harnessCache || {available:false,pythonBin:'',version:'',sdkPath:'',extraPythonPath:'',verified:false};
}
export function detectEmbeddedHarness(force = false) {
  if (!force && harnessCache && Date.now()-harnessCacheAt<60000) return harnessCache;
  let found={available:false,pythonBin:'',version:'',sdkPath:'',extraPythonPath:'',verified:false};
  for(const py of embeddedCandidates()){
    try{
      const r=spawnSync(py,['-I','-X','utf8','-c','import qianzhi_harness; print(qianzhi_harness.__version__ + "|" + qianzhi_harness.__file__)'],{encoding:'utf8',timeout:4000,windowsHide:true,cwd:APP_DIR});
      const [version,file]=String(r.stdout||'').trim().split('|');
      if(r.status===0&&version===SDK_VERSION&&file){found={available:true,pythonBin:py,version,sdkPath:file,extraPythonPath:'',verified:true};break;}
    }catch{}
  }
  harnessCache=found;harnessCacheAt=Date.now();return found;
}
function nativeInvocation(bin,args){
  return /\.js$/i.test(bin)?{cmd:process.execPath,args:[bin,...args]}:{cmd:bin,args};
}
export function publicRunnerConfig(forceDetect = false) {
  const clis = detectLocalClis(forceDetect);
  const hasAnyCli = Object.values(clis).some(c => c.available);
  const savedMode = getSetting('runner.mode', '');
  // 新用户本机无 AGY / Codex CLI 时，自动默认走内嵌 Qianzhi-Harness SDK（只需填自己的大模型 API）
  const mode = String(savedMode || (hasAnyCli ? 'local_cli' : 'qianzhi_harness'));
  const cliProvider = String(getSetting('runner.cli_provider', 'agy') || 'agy');
  const profiles = readCliProfiles(getSetting(CLI_MODELS_KEY,''));
  const cliModel = profiles[cliProvider]?.model || '';
  const harnessUrl = String(getSetting('runner.harness_url', '') || '').trim();
  const harnessToken = String(getSetting('runner.harness_token', '') || '').trim();
  const harnessProfile = String(getSetting('runner.harness_profile', 'balanced') || 'balanced');
  const root = studioRoot();
  const embedded = embeddedInventory();
  const llm = resolveLlmConfig();

  const harnessReady = Boolean(harnessUrl) || (embedded.available && llm.ready);
  const ready = mode === 'qianzhi_harness'
    ? harnessReady
    : Boolean(clis[cliProvider]?.available)&&(cliProvider!=='codebuddy'||getSetting('runner.codebuddy_verified','')==='1');

  return {
    mode,
    cli_provider: cliProvider,
    cli_model: cliModel,
    cli_model_profiles: profiles,
    cli_efforts: CLI_EFFORTS,
    cli_declared_catalog: Object.fromEntries(Object.entries(clis).map(([provider,cli])=>[provider,vendorDeclaredModels(provider,cli.version)])),
    cli_legacy_model: String(getSetting('runner.cli_model','')||''),
    studio_root: root,
    studio_exists: fs.existsSync(root),
    harness_url: harnessUrl,
    harness_has_token: Boolean(harnessToken),
    harness_profile: harnessProfile,
    harness: {
      mode: harnessUrl ? 'remote' : 'embedded_sdk',
      available: embedded.available,
      version: embedded.version,
      pythonBin: embedded.pythonBin,
      profile: harnessProfile,
      llmReady: llm.ready,
      llmProvider: llm.label,
      llmModel: llm.model,
      llmBaseUrl: llm.baseUrl,
      ready: harnessReady
    },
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
  syncBoundChatMessage(id);
}

function finishJob(id, { status, exitCode = null, error = '' }) {
  activeProcs.delete(id);
  db.prepare(`
    UPDATE runner_jobs
    SET status = ?, exit_code = ?, error = ?, finished_at = datetime('now','localtime')
    WHERE id = ? AND status = 'running'
  `).run(status, exitCode, error, id);
  syncBoundChatMessage(id, { status, exitCode, error });
}

export function isNativeSessionId(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

// Never accept a name, selection filter, or an empty ID. The caller supplies only persisted bindings.
export function nativeSessionDeleteArgs(provider, id) {
  if (!isNativeSessionId(id)) throw new Error('原生会话 ID 无效，拒绝清理');
  if (provider === 'agy') return ['conversations', 'clean', '--yes', id];
  if (provider === 'codex') return ['delete', '--force', id];
  throw new Error('该执行引擎不支持原生会话清理');
}

export function deleteNativeCliSession(provider, id) {
  const args = nativeSessionDeleteArgs(provider, id);
  const cli = detectLocalClis()[provider];
  if (!cli?.available || !cli.path) throw new Error('未检测到对应 CLI，请安装或恢复后重试');
  const run = commandArgs => {const c=nativeInvocation(cli.path,commandArgs);return spawnSync(c.cmd,c.args, {
    encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024,
    shell: process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(cli.path),
    env: { ...process.env, FORCE_COLOR: '0' }
  });};
  const isAbsent = result => {
    // Only accept an explicit not-found diagnostic referring to this exact UUID.
    const diagnostic = String(result.stderr || '') + '\n' + String(result.stdout || '');
    return !result.error && result.status !== 0 && diagnostic.toLowerCase().includes(id.toLowerCase()) &&
      /(?:session|conversation|thread).{0,100}(?:not found|does not exist|no such)|(?:no|unknown) (?:session|conversation|thread)/i.test(diagnostic);
  };
  const result = run(args);
  if (isAbsent(result)) return;
  if (result.status !== 0 || result.error) throw new Error('原生 CLI 清理失败，请确认 CLI 版本支持按 ID 删除后重试');
  if (provider === 'agy') {
    // The installed AGY CLI reports the exact missing UUID and exits nonzero.
    // A successful command alone does not prove the session vanished.
    const proof = run(['conversations','clean','--dry-run',id]);
    if (!isAbsent(proof)) throw new Error('AGY 原生会话删除后无法确认，请稍后重试');
  }
}

export function buildCliCommand(provider, cliBin, { prompt, workspace, model, effort = '', resumeSessionId = '' }) {
  if(provider==='codebuddy')return codebuddyCommand(cliBin,prompt,{model,effort});
  if (provider === 'agy') {
    // Do not suppress the vendor permission system. A blocked headless task must fail rather than bypass it.
    const args = ['--print', prompt, '--output-format', 'stream-json'];
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    if (workspace) args.push('--add-dir', workspace);
    args.push(...cliModelArgs(provider,model,effort));
    return { cmd: cliBin, args, stdinText: null, streamJson: true };
  }
  if (provider === 'codex') {
    // Pass prompt via stdin ('-') so Windows .cmd wrappers never mangle Chinese/multiline/quotes
    const args = resumeSessionId
      ? ['exec', 'resume', resumeSessionId, '-', '--full-auto', '--skip-git-repo-check']
      : ['exec', '-', '--full-auto', '--skip-git-repo-check'];
    if (workspace && !resumeSessionId) args.push('--cd', workspace);
    args.push(...cliModelArgs(provider,model,effort));
    args.push('--json');
    return {...nativeInvocation(cliBin,args), stdinText: prompt, streamJson: true };
  }
  throw new Error(`不支持的本地 CLI: ${provider}`);
}

export function startRunnerJob({ mode, provider, skill = '', title = '', prompt, workspace = '', resumeSessionId = '', onSessionId = null }) {
  // Fail before config probes, DB writes, or native child dispatch.
  const workDir = resolveRunnerWorkspace(workspace);
  const cfg = publicRunnerConfig();
  const useMode = mode || cfg.mode || 'local_cli';
  const useProvider = useMode === 'qianzhi_harness' ? 'qianzhi-harness' : (provider || cfg.cli_provider || 'agy');
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new Error('请填写要派发的任务指令');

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
      prompt: fullPrompt, workspace: workDir, model: cfg.cli_model_profiles[useProvider]?.model || '', effort: cfg.cli_model_profiles[useProvider]?.effort || '', resumeSessionId, onSessionId
    });
  }

  log.info('runner job started', { id, mode: useMode, provider: useProvider, skill, resumed: Boolean(resumeSessionId) });
  return getRunnerJob(id);
}

function runLocalCliAsync(id, provider, cliBin, opts) {
  const { cmd, args, stdinText, streamJson } = buildCliCommand(provider, cliBin, opts);
  const safeHeader = `[cli] ${path.basename(cmd)} mode=${provider} streamJson=${Boolean(streamJson)}${opts.resumeSessionId ? ` resume=${opts.resumeSessionId}` : ''}\n`;
  appendJobLog(id, safeHeader);
  liveJobReplies.set(id, { text: '', statusText: '正在思考…', sessionId: opts.resumeSessionId || '', structured: Boolean(streamJson) });

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(cmd);
  const child = spawn(cmd, args, {
    cwd: opts.workspace,
    shell: useShell,
    windowsHide: true,
    env: provider==='codebuddy'?codebuddyEnv():{ ...process.env, FORCE_COLOR: '0' }
  });
  activeProcs.set(id, { kind: 'proc', proc: child });
  if (stdinText != null && child.stdin) {
    child.stdin.write(stdinText);
    child.stdin.end();
  }

  let ndjsonBuf = '', codebuddyTerminal=false, codebuddyFailed=false;
  const decoder=provider==='codebuddy'?codebuddyDecoder():null;
  const handleStreamJsonLine = (rawLine) => {
    const t = rawLine.trim();
    if (!t.startsWith('{')) return;
    let ev = null;
    try { ev = JSON.parse(t); } catch { return; }
    const live = liveJobReplies.get(id);
    if (!live) return;
    if(provider==='codebuddy'){const update=codebuddyEvent(ev);if(update.text)live.text=update.text;if(update.status!==undefined)live.statusText=update.status;if(update.final){codebuddyTerminal=true;codebuddyFailed=update.error||!update.text;}return;}
    const sid = provider === 'codex' ? (ev.type === 'thread.started' ? ev.thread_id : '') : (ev.conversation_id || ev.step_update?.conversation_id || ev.result?.conversation_id || '');
    if (isNativeSessionId(sid) && sid !== live.sessionId) {
      live.sessionId = sid;
      if (opts.onSessionId) { try { opts.onSessionId(sid); } catch { /* ignore */ } }
      const b = jobChatBindings.get(id);
      if (b?.onSessionId) { try { b.onSessionId(sid); } catch { /* ignore */ } }
    }
    if (provider === 'codex') {
      if ((ev.type === 'item.updated' || ev.type === 'item.completed') && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
        live.text = ev.item.text;
        live.statusText = ev.type === 'item.completed' ? '' : '正在回复…';
      } else if (ev.type === 'item.started' || ev.type === 'item.updated') {
        live.statusText = '正在执行…';
      }
      return;
    }
    if (ev.event === 'step_update' && ev.step_update) {
      const st = ev.step_update;
      if (st.step_type === 'agent_response') {
        if (typeof st.text_delta === 'string' && st.text_delta) {
          live.text += st.text_delta;
          live.statusText = '正在回复…';
        }
      } else if (st.step_type && !['user_input', 'system_message'].includes(st.step_type)) {
        live.statusText = `正在执行：${st.step_type}`;
      }
    } else if (ev.event === 'result' && ev.result) {
      if (typeof ev.result.response === 'string' && ev.result.response.trim()) {
        live.text = ev.result.response.trim();
      }
      live.statusText = '';
    }
  };

  child.stdout?.on('data', d => {
    const s = decoder?decoder.write(d):d.toString('utf8');
    if (streamJson) {
      ndjsonBuf += s;
      const parts = ndjsonBuf.split(/\r?\n/);
      ndjsonBuf = parts.pop() || '';
      for (const ln of parts) handleStreamJsonLine(ln);
    }
    appendJobLog(id, s);
  });
  child.stderr?.on('data', d => appendJobLog(id, d.toString('utf8')));
  child.on('error', err => {
    appendJobLog(id, `\n[error] ${err.message}\n`);
    finishJob(id, { status: 'failed', exitCode: -1, error: err.message });
  });
  child.on('close', code => {
    if(decoder)ndjsonBuf+=decoder.end();
    if (streamJson && ndjsonBuf.trim()) handleStreamJsonLine(ndjsonBuf);
    if(provider==='codebuddy'&&code===0&&(!codebuddyTerminal||codebuddyFailed)){finishJob(id,{status:'failed',exitCode:code,error:'WorkBuddy 未返回可确认的成功终态，请检查登录和权限'});return;}
    appendJobLog(id, `\n[exit] code=${code}\n`);
    finishJob(id, {
      status: code === 0 ? 'done' : 'failed',
      exitCode: code,
      error: code === 0 ? '' : `CLI 退出码 ${code}`
    });
  });
}

async function runHarnessAsync(id, { url, token, skill, workspace, prompt }) {
  const llm = resolveLlmConfig();
  const profile = String(getSetting('runner.harness_profile', 'balanced') || 'balanced');

  // 默认：直接内嵌运行 Qianzhi-Harness Python SDK（零外部服务器，直接复用用户自己的大模型 API）
  if (!url) {
    const emb = detectEmbeddedHarness(false);
    if (!emb.available) {
      finishJob(id, { status: 'failed', error: '未检测到内嵌 qianzhi_harness SDK（请安装 qianzhi-harness Python 包）' });
      return;
    }
    if (!llm.ready) {
      finishJob(id, { status: 'failed', error: '尚未配置用户大模型 API：请先在右上角「设置 → ① 写作模型」填写 Base URL、模型名与 API Key' });
      return;
    }
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    if (emb.extraPythonPath) {
      env.PYTHONPATH = env.PYTHONPATH ? `${emb.extraPythonPath}${path.delimiter}${env.PYTHONPATH}` : emb.extraPythonPath;
    }
    appendJobLog(id, `[qianzhi-harness] 内嵌 SDK v${emb.version} · model=${llm.model} · profile=${profile}\n`);
    const child = spawn(emb.pythonBin, ['-I', '-X', 'utf8', '-u', HARNESS_WORKER_PY], {
      cwd: workspace,
      windowsHide: true,
      env
    });
    activeProcs.set(id, { kind: 'proc', proc: child });
    const payload = {
      mode: 'run',
      run_id: id,
      workspace,
      data_dir: DATA_DIR,
      skill,
      prompt,
      profile,
      max_steps: 12,
      model: { base_url: llm.baseUrl, model: llm.model, api_key: llm.apiKey }
    };
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
    child.stdout?.on('data', d => appendJobLog(id, d.toString('utf8')));
    child.stderr?.on('data', d => appendJobLog(id, d.toString('utf8')));
    child.on('error', err => {
      appendJobLog(id, `\n[error] ${err.message}\n`);
      finishJob(id, { status: 'failed', exitCode: -1, error: err.message });
    });
    child.on('close', code => {
      appendJobLog(id, `\n[exit] code=${code}\n`);
      finishJob(id, { status: code === 0 ? 'done' : 'failed', exitCode: code, error: code === 0 ? '' : `qianzhi-harness 退出码 ${code}` });
    });
    return;
  }

  // 可选：企业远端 qianzhi-harness 服务模式（透传用户模型配置）
  const ac = new AbortController();
  activeProcs.set(id, { kind: 'abort', ac });
  appendJobLog(id, `[harness-remote] POST ${url}\n`);
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        run_id: id, skill, workspace, prompt, profile,
        ...(llm.ready ? { model: { provider: llm.provider, base_url: llm.baseUrl, model: llm.model, api_key: llm.apiKey } } : {})
      }),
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
  const row = db.prepare('SELECT * FROM runner_jobs WHERE id = ?').get(id) || null;
  if (!row) return null;
  const live = liveJobReplies.get(id);
  const clean = live?.structured
    ? (live.text || '').trim()
    : (extractReplyFromStreamJsonLog(row.log_text || '') || extractCleanCliReply(row.log_text || ''));
  return {
    ...row,
    clean_reply: clean,
    live_status: live?.statusText || '',
    session_id: live?.sessionId || ''
  };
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
  const installLabel=provider==='codebuddy'?'npm install --prefix ContentStudio私有CLI目录 '+info.installPkg:'npm install -g '+info.installPkg;
  db.prepare(`
    INSERT INTO runner_jobs (id, mode, provider, skill, title, workspace, prompt, status, log_text)
    VALUES (?, 'local_cli', ?, 'cli-install', ?, ?, ?, 'running', ?)
  `).run(id, provider, `安装 ${info.label}`, process.cwd(),installLabel,`[install] ${installLabel}\n`);

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(npmBin);
  const prefix=path.join(path.dirname(DATA_DIR),'cli',provider); fs.mkdirSync(prefix,{recursive:true}); const installArgs=['install','--prefix',prefix,'--ignore-scripts','--registry=https://registry.npmjs.org',info.installPkg,'--no-audit','--no-fund'];
  if(provider==='codebuddy'){fs.mkdirSync(codebuddyPrefix(DATA_DIR),{recursive:true});setSetting('runner.codebuddy_verified','');}
  const npmEntry=process.platform==='win32'?path.join(path.dirname(npmBin),'node_modules','npm','bin','npm-cli.js'):'';
  if(npmEntry&&!fs.existsSync(npmEntry)){finishJob(id,{status:'failed',error:'未找到可信的 npm CLI 入口'});return getRunnerJob(id);}
  const child = spawn(npmEntry?process.execPath:npmBin, npmEntry?[npmEntry,...installArgs]:installArgs, {
    shell:npmEntry?false:useShell, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' }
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
  if(provider==='codebuddy'){
    setSetting('runner.codebuddy_verified','');
    if(process.platform!=='win32')throw Object.assign(Error('请在本机终端运行 codebuddy 完成官方交互登录'),{status:400});
    const command=codebuddyWindowsLoginCommand(info.path);
    const id='rj_auth_'+crypto.randomBytes(5).toString('hex');
    db.prepare("INSERT INTO runner_jobs (id,mode,provider,skill,title,workspace,prompt,status,log_text) VALUES (?,'local_cli',?,'cli-login',?,?,?,'running',?)").run(id,provider,'打开 WorkBuddy 登录终端',process.cwd(),'官方交互登录','请在弹出的终端完成登录；完成后手动测试连通。');
    const child=spawn(command.cmd,command.args,{windowsHide:true,shell:false,stdio:'ignore',env:codebuddyEnv()});
    child.once('close',code=>finishJob(id,{status:code===0?'done':'failed',exitCode:code,error:code===0?'':'无法打开官方登录终端'}));
    child.once('error',()=>finishJob(id,{status:'failed',error:'无法打开官方登录终端'}));
    return getRunnerJob(id);
  }
  const id = 'rj_auth_' + crypto.randomBytes(5).toString('hex');
  db.prepare(`
    INSERT INTO runner_jobs (id, mode, provider, skill, title, workspace, prompt, status, log_text)
    VALUES (?, 'local_cli', ?, 'cli-login', ?, ?, ?, 'running', ?)
  `).run(id, provider, `登录 ${info.label}`, process.cwd(), `${provider} ${info.loginArgs.join(' ')}`, `[login] 正在唤起 ${info.label} 登录流程（请在弹出的浏览器中完成授权）…\n`);

  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(info.path);
  const invocation=nativeInvocation(info.path,info.loginArgs); const child = spawn(invocation.cmd,invocation.args, {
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
    if (cfg.harness_url) {
      try {
        const healthUrl = cfg.harness_url.replace(/\/api\/runs\/?$/, '/health');
        const r = await fetch(healthUrl, { method: 'GET', signal: AbortSignal.timeout(8000) });
        return { ok: r.ok, ms: Date.now() - t0, reply: `远端 HTTP ${r.status}`, error: r.ok ? '' : `HTTP ${r.status}` };
      } catch (err) {
        return { ok: false, ms: Date.now() - t0, error: err.message };
      }
    }
    const emb = detectEmbeddedHarness(true);
    if (!emb.available) return { ok: false, ms: Date.now() - t0, error: '未检测到内嵌 qianzhi_harness Python SDK' };
    const llm = resolveLlmConfig();
    if (!llm.ready) return { ok: false, ms: Date.now() - t0, error: '请先在右上角「设置 → ① 写作模型」填写 Base URL、模型名与 API Key' };
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    if (emb.extraPythonPath) {
      env.PYTHONPATH = env.PYTHONPATH ? `${emb.extraPythonPath}${path.delimiter}${env.PYTHONPATH}` : emb.extraPythonPath;
    }
    return new Promise((resolve) => {
      const child = spawn(emb.pythonBin, ['-I', '-X', 'utf8', '-u', HARNESS_WORKER_PY], { cwd: process.cwd(), windowsHide: true, env });
      let out = '', err = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        resolve({ ok: false, ms: Date.now() - t0, error: '内嵌 SDK 探测超时（35s）' });
      }, 35000);
      child.stdout?.on('data', d => (out += d.toString('utf8')));
      child.stderr?.on('data', d => (err += d.toString('utf8')));
      child.on('error', e => { clearTimeout(timer); resolve({ ok: false, ms: Date.now() - t0, error: e.message }); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code === 0) {
          try {
            const parsed = JSON.parse(out.trim().split(/\r?\n/).pop() || '{}');
            return resolve({ ok: true, ms: Date.now() - t0, reply: `SDK v${parsed.sdk_version || emb.version} · ${parsed.model || llm.model} · ${parsed.reply || '连通'}` });
          } catch {
            return resolve({ ok: true, ms: Date.now() - t0, reply: `SDK v${emb.version} 已连通` });
          }
        }
        resolve({ ok: false, ms: Date.now() - t0, error: (err.trim() || out.trim() || `退出码 ${code}`).slice(0, 220) });
      });
      child.stdin.write(JSON.stringify({
        mode: 'probe',
        model: { base_url: llm.baseUrl, model: llm.model, api_key: llm.apiKey }
      }));
      child.stdin.end();
    });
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

  const selection=cfg.cli_model_profiles[useProvider]||{};
  args.push(...cliModelArgs(useProvider,selection.model,selection.effort));
  const c=useProvider==='codebuddy'?codebuddyCommand(info.path,probePrompt,{probe:true,model:selection.model,effort:selection.effort}):{...nativeInvocation(info.path,args),stdinText};
  stdinText=c.stdinText;
  const useShell = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(c.cmd);
  return new Promise((resolve) => {
    const child = spawn(c.cmd, c.args, {
      cwd: fs.existsSync(cfg.studio_root) ? cfg.studio_root : process.cwd(),
      shell: useShell, windowsHide: true, env: useProvider==='codebuddy'?codebuddyEnv():{ ...process.env, FORCE_COLOR: '0' }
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
      const probeOk=code===0&&(useProvider!=='codebuddy'||reply.includes('连通'));
      if(useProvider==='codebuddy')setSetting('runner.codebuddy_verified',probeOk?'1':'');
      resolve({
        ok: probeOk,
        ms: Date.now() - t0,
        reply: reply || (code === 0 ? 'CLI 已响应' : ''),
        error: code === 0 ? '' : (err.trim() || out.trim() || `退出码 ${code}`).slice(0, 220)
      });
    });
  });
}
