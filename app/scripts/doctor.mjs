/**
 * 环境自检（0.4.41）。
 *
 * 两台机器的环境不一样：一台有 Docker Desktop、公众号桥、媒体工具（yt-dlp / whisper / ffmpeg），
 * 另一台只有代码。出问题时分不清是代码、镜像、桥、工具还是凭据——这里把常见断点逐项查一遍，
 * 每条都带修复命令。
 *
 * 原则：
 * - 只读。不改配置、不启停任何进程、不打印任何密钥的值（.env 只看键名与是否为空）。
 * - 「这台机器做不了某事」是已知差异，不是故障：报 WARN 不报 FAIL（例如没装媒体工具的机器做不了「拆」）。
 * - 平台没在跑时库内状态查不了（库被服务进程独占），如实标 SKIP，启动后重跑即可。
 *
 * 用法（app/ 目录下，或双击仓库根目录 scripts\doctor.cmd）：
 *   node scripts/doctor.mjs            逐项打印
 *   node scripts/doctor.mjs --json     机器可读
 *   环境变量 DOCTOR_BASE                平台地址（默认 http://127.0.0.1:8787）
 * 退出码：有 FAIL 为 1，否则 0。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(APP_DIR, '..');
const JSON_OUT = process.argv.includes('--json');
const BASE = (process.env.DOCTOR_BASE || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const VERSION = fs.existsSync(path.join(ROOT_DIR, 'VERSION')) ? fs.readFileSync(path.join(ROOT_DIR, 'VERSION'), 'utf8').trim() : '(没有 VERSION 文件)';

const rows = [];
const add = (level, name, detail = '', fix = '') => rows.push({ level, name, detail, fix });
const ok = (n, d = '') => add('ok', n, d);
const info = (n, d = '', fix = '') => add('info', n, d, fix);
const warn = (n, d = '', fix = '') => add('warn', n, d, fix);
const fail = (n, d = '', fix = '') => add('fail', n, d, fix);
const skip = (n, d = '') => add('skip', n, d);

/* ---------- 小工具 ---------- */

function sh(cmd, args, timeout = 20000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, cwd: ROOT_DIR });
  if (r.error) return { code: -1, out: '', err: r.error.code === 'ENOENT' ? `${cmd} 不在 PATH 里` : String(r.error.message) };
  return { code: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}

/** .env 只取键名与「是否为空」；值只留在内存里给本脚本自己发请求用，任何输出都不带值。 */
function readEnvFile() {
  const file = path.join(ROOT_DIR, '.env');
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m) map.set(m[1], m[2].trim().replace(/^["']|["']$/g, ''));
  }
  return map;
}
const ENV = readEnvFile();
const env = k => (process.env[k] ?? ENV.get(k) ?? '');
const basicAuth = () => {
  const pass = env('AUTH_PASS');
  return pass ? 'Basic ' + Buffer.from(`${env('AUTH_USER') || 'admin'}:${pass}`).toString('base64') : '';
};

async function http(url, { token = '', timeout = 4000 } = {}) {
  const headers = {};
  if (token) headers['X-Bridge-Token'] = token;
  const auth = basicAuth();
  if (auth) headers.Authorization = auth;
  try {
    const res = await fetch(url.startsWith('http') ? url : BASE + url, { headers, signal: AbortSignal.timeout(timeout) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: String(err.cause?.code || err.message || err) };
  }
}

const listening = port => new Promise(resolve => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.setTimeout(1200);
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.on('timeout', () => { s.destroy(); resolve(false); });
});

const fmtBytes = n => n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
const fmtDur = s => `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
const hoursSince = stamp => {
  const t = Date.parse(String(stamp || '').replace(' ', 'T'));
  return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 3600000) : 0;
};

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out); else out.push(p);
  }
  return out;
}

/* ================= 1. 代码 ================= */

info('机器', `${os.userInfo().username} · ${os.type()} ${os.release()} · Node ${process.version} · 代码版本 ${VERSION}`);

{
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', path.join(APP_DIR, 'scripts', 'check-modules.mjs')],
    { encoding: 'utf8', timeout: 60000, windowsHide: true });
  const lines = String(r.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
  const summary = lines.find(l => l.startsWith('模块图')) || '';
  if (r.status === 0) ok('模块图、版本号、启动脚本、技能白名单（静态检查）', summary);
  else {
    const bad = lines.filter(l => l.startsWith('FAIL')).map(l => l.replace(/^FAIL\s+/, ''));
    fail('静态检查没过', bad.join('；').slice(0, 700) || String(r.stderr || '').slice(0, 300), 'cd app && node scripts/check-modules.mjs 看全文');
  }
}

{
  const head = sh('git', ['log', '-1', '--format=%h|%ci'], 15000);
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], 15000).out;
  const tagged = sh('git', ['describe', '--tags', '--exact-match', 'HEAD'], 15000);
  const dirty = sh('git', ['status', '--porcelain'], 15000).out.split('\n').filter(Boolean).length;
  if (head.code === 0) {
    const [sha, when] = head.out.split('|');
    info('当前提交', `${sha} · ${String(when || '').slice(0, 16)} · 分支 ${branch}`);
    if (tagged.code === 0) ok('版本标签', `${tagged.out} 指向当前提交`);
    else info('版本标签', '当前提交还没打标签（发版时打）', 'git tag -a v<版本> -m "说明"');
    if (dirty) warn('有未提交的改动', `${dirty} 个文件未提交。这些改动若已 build 进镜像，另一台机器拉不到`, 'git status 看一眼；要发版先提交');
    else ok('工作区干净', '没有未提交的改动');
  } else skip('Git 信息', head.err || 'git 不可用');
}

/* ================= 2. 平台先探活：后面很多项的严重级别要看它在不在、以什么方式在跑 ================= */

const health = await http('/api/health', { timeout: 5000 });
const platformUp = Boolean(health.ok && health.data?.ok);
const dockerInstalled = sh('docker', ['--version'], 10000).code === 0;

// 平台在线就先把库内状态取回来：后面判断「这台机器是容器方式还是直跑」要用它
let sys = null;
let conn = null;
let media = null;
let skills = null;
const fromApi = async p => { const r = await http(p); return r.ok ? r.data : null; };
if (platformUp) {
  [sys, conn, media, skills] = await Promise.all([
    fromApi('/api/system/status'), fromApi('/api/connections'), fromApi('/api/media/status'), fromApi('/api/brain/skills')
  ]);
}
const inDocker = Boolean(sys?.in_docker);

/* ================= 3. Docker 与容器 ================= */
/* 级别看场景：平台在线时 Docker 这边只是提示（哪怕它是宿主机直跑的）；平台不在线时才按故障报。
   没装 Docker 的机器只能宿主机直跑，不算故障。 */

const daemon = dockerInstalled ? sh('docker', ['version', '--format', '{{.Server.Version}}'], 15000) : { code: -1, out: '', err: '没装' };
const dockerUp = daemon.code === 0;
let container = null;

if (!dockerInstalled) info('Docker', '这台机器没装。只能宿主机直跑：cd app && node server.js（注意：直跑不读 .env，凭据要自己注入）');
else if (dockerUp) ok('Docker daemon', `在线 · ${daemon.out}`);
else if (platformUp) info('Docker daemon 没在跑', '平台当前是宿主机直跑，不影响；要用容器方式再启动 Docker Desktop');
else fail('Docker daemon 没在跑', daemon.err || String(daemon.out || '').slice(0, 160), '启动 Docker Desktop；或直接运行 scripts\\start-contentstudio.cmd（它会代启动并等就绪）');

if (dockerUp) {
  const img = sh('docker', ['image', 'inspect', `contentstudio:${VERSION}`, '--format', '{{.Created}}'], 15000);
  if (img.code === 0) {
    // 镜像构建之后代码又改过吗？改过的文件在镜像里是旧内容
    const createdMs = Date.parse(img.out) || 0;
    const files = [
      ...['server.js', 'package.json', 'package-lock.json'].map(f => path.join(APP_DIR, f)),
      ...['lib', 'public', 'scripts', 'config'].flatMap(d => walkFiles(path.join(APP_DIR, d)))
    ].filter(f => fs.existsSync(f));
    const newer = files.filter(f => fs.statSync(f).mtimeMs > createdMs + 2000).map(f => path.relative(APP_DIR, f).replace(/\\/g, '/'));
    if (newer.length) warn('镜像比代码旧', `镜像构建于 ${img.out}，之后又改过 ${newer.length} 个文件：${newer.slice(0, 6).join('、')}${newer.length > 6 ? ' …' : ''}`, 'docker compose -f docker\\docker-compose.yml up -d --build');
    else ok('镜像与代码同步', `contentstudio:${VERSION} · 构建于 ${img.out}`);
  } else if (platformUp && !inDocker) warn(`镜像 contentstudio:${VERSION} 还没构建`, '平台当前是宿主机直跑，不影响', '要用容器方式：docker compose -f docker\\docker-compose.yml up -d --build');
  else fail(`镜像 contentstudio:${VERSION} 不存在`, '首次构建要几分钟', 'docker compose -f docker\\docker-compose.yml up -d --build');

  const ps = sh('docker', ['ps', '-a', '--filter', 'name=contentstudio', '--format', '{{.Names}}|{{.State}}|{{.Image}}|{{.Status}}'], 15000);
  const line = ps.code === 0 ? ps.out.split('\n').find(l => l.startsWith('contentstudio|')) : '';
  if (!line) {
    if (platformUp) info('容器不存在', '平台当前是宿主机直跑', '要用容器方式：docker compose -f docker\\docker-compose.yml up -d');
    else fail('容器不存在', '从没启动过，或被删过', 'docker compose -f docker\\docker-compose.yml up -d');
  } else {
    const [, state, image, status] = line.split('|');
    container = { state, image, status };
    if (image !== `contentstudio:${VERSION}` && !VERSION.startsWith('(')) {
      fail('容器用的不是当前版本的镜像', `容器 ${image} · 代码 ${VERSION}`, 'docker compose -f docker\\docker-compose.yml up -d --build');
    } else if (state === 'running') ok('容器', `running · ${image} · ${status}`);
    else fail('容器没在运行', `${state} · ${status}`, `docker compose -f docker\\docker-compose.yml up -d；看日志：docker compose -f docker\\docker-compose.yml logs --tail 50 contentstudio`);
  }
}

if (!platformUp) {
  const why = !dockerInstalled ? '这台机器只能宿主机直跑，而端口上没有服务' : !dockerUp ? 'Docker daemon 没在跑' : !container ? '容器不存在' : container.state !== 'running' ? `容器状态 ${container.state}` : `${BASE}/api/health 连不上（${health.error || `HTTP ${health.status}`}）`;
  fail('平台不在线', why, dockerInstalled && dockerUp ? 'scripts\\start-contentstudio.cmd；起来了还连不上就看容器日志' : 'cd app && node server.js（直跑不读 .env）');
  skip('库内状态（残留任务、备份、定时任务、凭据）', '平台没在跑，库被服务进程独占，查不了；启动后重跑 doctor');
} else {
  const v = health.data.version || '(没报版本)';
  if (v !== VERSION) fail('平台在跑的版本与代码不一致', `平台 ${v} · 代码 ${VERSION}`, 'docker compose -f docker\\docker-compose.yml up -d --build');
  else ok('平台在线', `版本 ${v} · 已运行 ${fmtDur(Number(health.data.uptime) || 0)} · ${health.data.articles} 篇文章`);

  if (!sys) warn('平台版本太旧，查不了库内状态', '/api/system/status 不存在（0.4.41 起才有）', '升级到当前代码；容器方式要重新构建镜像');
  else {
    const r = sys.running || {};
    info('运行方式', sys.in_docker ? `Docker 容器 · Node ${sys.node} · 时区 ${sys.tz}` : `宿主机直跑 · Node ${sys.node} · 时区 ${sys.tz}`);
    info('数据目录', `${sys.data_dir} · 数据库 ${fmtBytes(sys.db_bytes || 0)}`);

    if (!sys.last_backup) warn('从没备份过', '数据库与媒体只在一份目录里', '运营页「立即备份」，或 docker compose -f docker\\docker-compose.yml exec contentstudio node scripts/backup.mjs');
    else {
      const days = Math.floor(hoursSince(sys.last_backup.slice(0, 10)));
      if (days > 7) warn('备份太旧', `最近一次是 ${days} 天前（${sys.last_backup}）`, '运营页「立即备份」');
      else ok('备份', `最近一次 ${sys.last_backup}`);
    }

    const running = (r.agent_runs || 0) + (r.pipeline_runs || 0);
    if (running && hoursSince(r.oldest_at) > 2) {
      warn('有任务长时间停在 running', `agent_runs ${r.agent_runs} · pipeline_runs ${r.pipeline_runs} · 最早开始于 ${r.oldest_at}`, '多半是残留：重启容器（0.4.41 起启动时自动标为中断），需要的话重新发起');
    } else if (running || r.tasks) info('进行中的任务', `任务账 ${r.tasks || 0} · agent_runs ${r.agent_runs || 0} · pipeline_runs ${r.pipeline_runs || 0}`);
    if (r.awaiting) info('等你确认的任务', `${r.awaiting} 个`, '对话页右栏「待拍板」');

    const jobs = sys.jobs || {};
    const jobLine = (label, j, fix) => {
      if (!j) return;
      if (/未完成/.test(j.last_result || '')) warn(`${label}上次没跑完`, j.last_result, fix);
      else info(label, `每天 ${j.time} · 上次 ${j.last_result || j.last_date || '还没跑过'}`);
    };
    jobLine('每日自动取数', jobs.sync, '运营页手动点一次「全量取数」看报错；多半是登录态过期，要重新扫码');
    jobLine('每日热点流刷新', jobs.discover, '素材 → 发现爆款 → 刷新热点流；或等下一次自动刷新');

    const d = sys.discover || {};
    if (d.last_seen_at && hoursSince(d.last_seen_at) > 48) warn('热点流超过 2 天没刷新', `最近一次 ${d.last_seen_at}`, '素材 → 发现爆款 → 刷新热点流');
    if (sys.budget) info('今日 token 预算', `${sys.budget.used} / ${sys.budget.budget}`);
  }

  if (conn) {
    if (conn.model?.ready) ok('写作模型', `${conn.model.label || ''} · ${conn.model.model || ''}`);
    else warn('写作模型未配置', '对话大脑、写稿、出选题卡都要它', '设置 → ① 写作模型填 Base URL / 模型名 / API Key（容器里也可用 .env 的 GLM_API_KEY，改完重启容器）');
    if (conn.wechat?.ready) ok('公众号凭据', `${conn.wechat.appid || ''}`);
    else warn('公众号凭据未配置', '推草稿箱、拉运营数据都要它', '.env 里填 WECHAT_APPID / WECHAT_APPSECRET 后重启容器；或设置 → ④ 公众号');
    if (conn.image?.ready) ok('封面生成', `${conn.image.label || ''} · ${conn.image.model || ''}`);
    else info('封面生成未配置', '一键成稿里的「封面」步会失败，其余步骤不受影响', '设置 → ③ 封面生成');
    if (conn.gate?.banned_words) ok('闸门禁字表', `${String(conn.gate.banned_words).split(/[\n,，、;；]+/).filter(s => s.trim()).length} 个词`);
    else warn('闸门禁字表未配置', '「禁字扫描」每次都要人工确认', '设置 → ⑤ D-1 闸门口径');
    const dv = conn.discover;
    if (dv) {
      const kw = dv.keywords || [];
      const noise = dv.noise || [];
      info('赛道词表', `${dv.custom ? '自定义' : '默认'} ${kw.length} 个关键词 · ${dv.noiseCustom ? '自定义' : '默认'} ${noise.length} 个噪音词 · 赛道内 ${dv.counts?.relevant ?? 0}/${dv.counts?.total ?? 0} 条`, '设置 → ⑥ 今天写什么');
    }
  }

  if (media && !media.available) {
    if (sys && !sys.in_docker && /host\.docker\.internal/.test(String(media.url || ''))) {
      warn('平台直跑在宿主机，但媒体桥地址还是容器默认值', String(media.url || ''), '启动前 set MEDIA_BRIDGE_URL=http://127.0.0.1:19827（公众号桥同理 MP_BRIDGE_URL=http://127.0.0.1:19826）');
    } else warn('平台连不上媒体桥', String(media.error || ''), '看下面的「宿主机桥」一节');
  }
  if (media?.available) {
    const t = media.tools || {};
    const missing = Object.entries(t).filter(([, v]) => !v).map(([k]) => k);
    if (!Object.keys(t).length) info('平台 → 媒体桥', '在线');
    else if (missing.length) warn('媒体桥在线，但工具不全', `缺：${missing.join('、')}`);
    else ok('平台 → 媒体桥', '在线 · 代下 / 转写 / ffmpeg 工具齐全');
  }
  if (skills) {
    const user = (skills.items || []).filter(s => s.source === 'user');
    if (user.length) info('本机导入的技能', `${user.length} 个：${user.map(s => s.id).join('、')} —— 只在本机 app/data/skills，不随 git 同步，另一台机器没有`, '要同步就把 .md 文件也提交到 app/config/skills');
    else ok('技能手册', `${(skills.items || []).length} 个内置 · 没有本机私有技能`);
  }
}

/* ================= 3. 宿主机桥 ================= */

const MP_PORT = Number(env('MP_BRIDGE_PORT') || 19826);
const MEDIA_PORT = Number(env('MEDIA_BRIDGE_PORT') || 19827);

// 媒体工具在不在磁盘上（桥没跑也查）。一个都没有、又没在跑容器 = 这台机器本来就是「只写代码 / 看数据」的轻量机，
// 桥不在是已知差异，报 WARN 不报 FAIL；装了一部分才是真故障。
const TOOLS_DIR = env('MEDIA_TOOLS_DIR') || 'D:/AI/cs-tools';
const FFMPEG_DIR = env('MEDIA_FFMPEG_DIR') || 'D:/AI/ffmpeg/bin';
const toolFiles = {
  'yt-dlp（代下）': path.join(TOOLS_DIR, 'yt-dlp', 'yt-dlp.exe'),
  'whisper-cli（转写）': path.join(TOOLS_DIR, 'whisper', 'bin', 'Release', 'whisper-cli.exe'),
  'whisper 模型': path.join(TOOLS_DIR, 'whisper', 'models', 'ggml-small-q5_1.bin'),
  ffmpeg: path.join(FFMPEG_DIR, 'ffmpeg.exe'),
  ffprobe: path.join(FFMPEG_DIR, 'ffprobe.exe')
};
const missingTools = () => Object.entries(toolFiles).filter(([, f]) => !fs.existsSync(f)).map(([k]) => k);
const lightweight = !inDocker && !container && missingTools().length === Object.keys(toolFiles).length;

{
  const r = await http(`http://127.0.0.1:${MP_PORT}/health`, { token: env('MP_BRIDGE_TOKEN') || 'contentstudio-bridge-local' });
  if (r.ok && r.data?.ok) ok('公众号桥', `127.0.0.1:${MP_PORT} 在线 · 版本 ${r.data.version || '?'}`);
  else if (lightweight && r.status === 0) warn('这台机器没配公众号桥', `127.0.0.1:${MP_PORT} 没响应。取数、推草稿箱要在配了桥的那台机器上做`, '要本机也能做：scripts\\start-mp-bridge.cmd（依赖 opencli 与浏览器插件登录）');
  else fail('公众号桥没在跑', r.status === 401 ? '端口在监听，但 token 对不上（MP_BRIDGE_TOKEN 与平台那边不一致）' : `127.0.0.1:${MP_PORT} 没响应`, 'scripts\\start-mp-bridge.cmd；登录态过期就在运营页扫码');
}

{
  const r = await http(`http://127.0.0.1:${MEDIA_PORT}/health`, { token: env('MEDIA_BRIDGE_TOKEN') || 'local-media-bridge-token' });
  const miss = missingTools();
  if (r.ok && r.data?.ok) {
    const missing = Object.entries(r.data.tools || {}).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) warn('媒体桥在线，但工具不全', `缺：${missing.join('、')}`, `装到 ${TOOLS_DIR} 与 ${FFMPEG_DIR}，或用环境变量 MEDIA_TOOLS_DIR / MEDIA_FFMPEG_DIR 指到已装的位置`);
    else ok('媒体桥', `127.0.0.1:${MEDIA_PORT} 在线 · 工具齐全${r.data.running ? ` · 正在跑 ${r.data.running}` : ''}`);
  } else if (lightweight && r.status === 0) {
    warn('这台机器做不了「拆」', `媒体桥没在跑，媒体工具也一个都没装（找过 ${TOOLS_DIR} 与 ${FFMPEG_DIR}）`, '需要就在装了工具的那台机器上做；要本机也能做：scripts\\start-media-bridge.cmd + 装工具');
  } else {
    fail('媒体桥没在跑', `127.0.0.1:${MEDIA_PORT} 没响应${miss.length ? `（磁盘上缺：${miss.join('、')}）` : ''}`, 'scripts\\start-media-bridge.cmd；或用 scripts\\start-contentstudio.cmd 一键启动（会带起媒体桥）');
  }
}

/* ================= 4. 凭据、代理、自启 ================= */

{
  const MODEL_KEYS = ['GLM_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_API_KEY', 'LLM_API_KEY'];
  const KNOWN = new Set([...MODEL_KEYS, 'WECHAT_APPID', 'WECHAT_APPSECRET', 'WECHAT_NICKNAME', 'AUTH_USER', 'AUTH_PASS',
    'MP_BRIDGE_TOKEN', 'MEDIA_BRIDGE_TOKEN', 'MP_BRIDGE_PORT', 'MEDIA_BRIDGE_PORT', 'MP_BRIDGE_URL', 'MEDIA_BRIDGE_URL',
    'MEDIA_TOOLS_DIR', 'MEDIA_FFMPEG_DIR', 'MEDIA_DATA_DIR', 'MEDIA_PROXY', 'MEDIA_MAX_DURATION',
    'DATA_DIR', 'PORT', 'APP_VERSION', 'TZ', 'BACKUP_KEEP', 'CONTENTSTUDIO_PROXY', 'CS_IN_DOCKER', 'NODE_NO_WARNINGS',
    'WECHAT_CSV_DIR', 'CS_LOG_LEVEL', 'CS_PROXY_ENABLED', 'CS_PROXY_HOSTS']);
  const file = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(file)) {
    warn('没有 .env 文件', '容器靠它拿模型与公众号凭据；宿主机直跑则靠环境变量', '照 README 在仓库根目录建 .env（只填键名对应的值，不要提交）');
  } else {
    const keys = [...ENV.keys()];
    const empty = keys.filter(k => !ENV.get(k));
    const unknown = keys.filter(k => !KNOWN.has(k));
    const hasModel = MODEL_KEYS.some(k => env(k)) || Boolean(conn?.model?.ready);
    const hasWx = Boolean(env('WECHAT_APPID') && env('WECHAT_APPSECRET')) || Boolean(conn?.wechat?.ready);
    ok('.env', `${keys.length} 个键：${keys.join('、')}${empty.length ? `（其中 ${empty.join('、')} 是空的）` : ''}`);
    if (unknown.length) warn('.env 里有不认识的键名', unknown.join('、'), '多半是拼错了；程序不会读它');
    if (!hasModel) warn('没找到模型密钥', `已找过：${MODEL_KEYS.join(' / ')}（.env 与环境变量），平台的设置面板里也没有`, '.env 里填一个，或在设置 → ① 写作模型里填');
    if (!hasWx) warn('没找到公众号凭据', 'WECHAT_APPID / WECHAT_APPSECRET 都要有值，平台的设置面板里也没有', '.env 里填，或在设置 → ④ 公众号里填');
    if (env('AUTH_PASS')) info('访问口令', '已开启（HTTP Basic）');
  }
}

{
  const port = Number((env('CONTENTSTUDIO_PROXY') || env('MEDIA_PROXY') || 'http://127.0.0.1:7892').replace(/^.*:(\d+)\/?$/, '$1')) || 7892;
  if (await listening(port)) ok('本机代理', `127.0.0.1:${port} 在监听`);
  else warn('本机代理没在跑', `127.0.0.1:${port} 没监听。境外源会失败（OpenAI 订阅流、ChatGPT 封面、走代理的下载）；国内源不受影响`, '启动代理软件；用不到境外源可以不管');
}

{
  const dir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const items = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /contentstudio|bridge|cs[-_]/i.test(n)) : [];
  if (items.length) ok('开机自启', `启动文件夹里有：${items.join('、')}`);
  else info('开机自启', '启动文件夹里没有 ContentStudio 相关项（桥不会随开机启动）', 'Win+R → shell:startup → 放入 scripts\\start-mp-bridge.cmd 的快捷方式（媒体桥同理）');
}

/* ================= 输出 ================= */

const count = level => rows.filter(r => r.level === level).length;
if (JSON_OUT) {
  console.log(JSON.stringify({ version: VERSION, base: BASE, at: new Date().toISOString(), host: os.userInfo().username, rows }, null, 2));
} else {
  const pad = { ok: '[ OK ]', info: '[INFO]', warn: '[WARN]', fail: '[FAIL]', skip: '[SKIP]' };
  console.log(`ContentStudio doctor · 代码版本 ${VERSION} · ${os.userInfo().username} · ${new Date().toLocaleString('zh-CN', { hour12: false })}`);
  console.log('─'.repeat(72));
  for (const r of rows) {
    console.log(`${pad[r.level]} ${r.name}${r.detail ? `\n       ${r.detail}` : ''}${r.fix ? `\n       → 怎么修：${r.fix}` : ''}`);
  }
  console.log('─'.repeat(72));
  console.log(`结论：FAIL ${count('fail')} · WARN ${count('warn')} · OK ${count('ok')} · INFO ${count('info')} · SKIP ${count('skip')}`);
  if (!count('fail')) console.log(count('warn') ? '没有故障；标 WARN 的按提示处理即可。' : '一切正常。');
}
process.exit(count('fail') ? 1 : 0);
