/**
 * 隔离冒烟（0.4.41）：在真实数据的临时副本上起一个隔离实例，跑完 smoke.mjs 后停掉并清理。
 *
 * 为什么需要它：冒烟会经接口写库（新建会话、刷新热点流、导入榜单条目），此前是
 * 「隔离实例挂真实数据卷」跑的，测试数据和定时任务都落进了生产库。这里把真实库拷一份
 * 到临时目录；公众号桥与媒体桥指向死端口，环境变量里的密钥不传进去，真实数据库、真实桥、
 * 公众号后台都碰不到。
 *
 * 如实说明一个边界：凭据如果是在设置面板里存的，它就在库里，副本里也就有。所以隔离实例
 * 并不是「凭据一定未配置」——桥一律指向死端口，冒烟用例也不触发推送、取数这类有副作用的动作。
 * 「模型未配置时拒绝派活」那条用例在模型已配置的库上会标 SKIP。
 *
 * 开跑前先过静态检查（scripts/check-modules.mjs）：模块图链接不上时服务根本起不来，
 * 版本号不一致时冒烟通过的也不是要发的那一版。
 *
 * 用法（app/ 目录下）：
 *   npm run smoke                              或 node scripts/smoke-isolated.mjs：起隔离实例 → 跑冒烟 → 清理
 *   node scripts/smoke-isolated.mjs --docker   同上，但服务跑在 contentstudio:<VERSION> 镜像的临时容器里——验的就是要发的镜像
 *   node scripts/smoke-isolated.mjs --serve    只起隔离实例供手工探查（打印地址），Ctrl+C 清理
 *   可选：--port 8799（默认）、--from <真实数据目录>、--keep（跑完保留临时目录）、--image <镜像>（仅 --docker）
 *
 * 隔离实例里验证不到的东西（如实）：真实模型下的大脑对话与写稿、代下与转写、推草稿箱。
 * 这些仍要在配好模型与桥的机器上人工验收。
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const PORT = Number(flag('--port', '8799'));
const SERVE = args.includes('--serve');
const KEEP = args.includes('--keep');
const DOCKER = args.includes('--docker');
const SRC_DATA = path.resolve(flag('--from', path.join(APP_DIR, 'data')));
let BASE = `http://127.0.0.1:${PORT}`;

const versionFile = path.join(APP_DIR, '..', 'VERSION');
const APP_VERSION = fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8').trim() : 'isolated';
const IMAGE = flag('--image', `contentstudio:${APP_VERSION}`);
const CONTAINER = `cs-smoke-${process.pid}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

async function portFree(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.setTimeout(800);
    s.on('connect', () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(true));
    s.on('timeout', () => { s.destroy(); resolve(true); });
  });
}

function sandboxEnv(box) {
  const env = { ...process.env };
  // 密钥与登录口令一律不传：隔离实例里模型未配置、公众号未配置
  for (const k of Object.keys(env)) {
    if (/^(GLM_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|MOONSHOT_API_KEY|LLM_API_KEY|WECHAT_APPID|WECHAT_APPSECRET|AUTH_USER|AUTH_PASS)$/.test(k)) delete env[k];
  }
  return Object.assign(env, {
    DATA_DIR: box,
    PORT: String(PORT),
    APP_VERSION,
    // 死端口：隔离实例调不到真实的公众号桥与媒体桥
    MP_BRIDGE_URL: 'http://127.0.0.1:1',
    MEDIA_BRIDGE_URL: 'http://127.0.0.1:1'
  });
}

/** 建临时数据目录：数据库副本 + 关定时任务 + 稿件引用到的封面 + 后台导出 CSV。 */
function prepareSandbox() {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'contentstudio-isolated-'));
  // 数据库副本要连 WAL / SHM 一起拷，副本才等于真实库此刻的内容
  for (const suffix of ['', '-wal', '-shm']) {
    const src = path.join(SRC_DATA, `contentstudio.db${suffix}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(box, `contentstudio.db${suffix}`));
  }
  // 定时任务在起服务之前关掉（此时只有本进程开着这份副本）：
  // server.js 每 60 秒检查一次，新实例过了 sync.auto_time 就会跑全量取数（会连真实公众号桥、写真实 CSV）；
  // 0.4.41 起每天 discover.auto_time 还会自动刷热点流，一并关掉。
  const db = new DatabaseSync(path.join(box, 'contentstudio.db'));
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const up = db.prepare('INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)');
  up.run('sync.auto_time', '23:59');
  up.run('sync.auto_last_date', today);
  up.run('media.sweep_last_date', today);
  up.run('discover.auto_time', '23:59');
  up.run('discover.auto_last_date', today);
  const covers = db.prepare("SELECT cover_path FROM articles WHERE cover_path LIKE '/media/%'").all().map(r => r.cover_path);
  db.close();

  // 封面：只拷稿件引用到的那几张（整份 media 有两百多兆）
  let coversCopied = 0;
  for (const rel of covers) {
    const m = /^\/media\/(\d+)\/([^/]+)$/.exec(rel);
    if (!m) continue;
    const src = path.join(SRC_DATA, 'media', m[1], m[2]);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(box, 'media', m[1], m[2]);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    coversCopied += 1;
  }
  // 后台导出 CSV：平台的默认发现目录是 DATA_DIR/import
  const importSrc = path.join(SRC_DATA, 'import');
  if (fs.existsSync(importSrc)) fs.cpSync(importSrc, path.join(box, 'import'), { recursive: true });
  return { box, coversCopied };
}

function startServer(env, logPath) {
  const out = logPath ? fs.openSync(logPath, 'w') : 'inherit';
  // 带 ipc 通道：父进程没了服务自己退出，不在后台留孤儿占着端口
  return spawn(process.execPath, ['server.js'], { cwd: APP_DIR, env, stdio: ['ignore', out, out, 'ipc'] });
}

async function waitHealthy(ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(500);
  }
  return false;
}

/** 停掉容器（--rm 起的，停了就自动删），等它真的消失再删临时目录，免得 Windows 上文件还被占着。 */
function stopContainer() {
  for (let i = 0; i < 10; i += 1) {
    spawnSync('docker', ['stop', '-t', '5', CONTAINER], { windowsHide: true, stdio: 'ignore', timeout: 30000 });
    const ps = spawnSync('docker', ['ps', '-aq', '--filter', `name=^${CONTAINER}$`], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (!String(ps.stdout || '').trim()) return;
    sleepSync(500);
  }
}

async function cleanup(child, box) {
  if (child && child.exitCode === null) {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  if (KEEP || !box) return;
  for (let i = 0; i < 5 && fs.existsSync(box); i++) {
    try { fs.rmSync(box, { recursive: true, force: true }); } catch { await sleep(500); }
  }
}

const docker = (args, opts = {}) => spawnSync('docker', args, { windowsHide: true, encoding: 'utf8', timeout: 60000, ...opts });

(async () => {
  if (DOCKER && SERVE) {
    console.error('[smoke-isolated] --docker 与 --serve 不能一起用（容器方式下浏览器回归取不到库文件）');
    process.exit(1);
  }
  if (!(await portFree(PORT))) {
    console.error(`[smoke-isolated] 端口 ${PORT} 已被占用，换一个：--port 8798`);
    process.exit(1);
  }
  const { box, coversCopied } = prepareSandbox();
  console.log(`[smoke-isolated] 临时数据目录 ${box}（数据库副本 · 封面 ${coversCopied} 张 · 桥与模型不通）`);
  // 先过静态检查：模块图链接不上时服务根本起不来；版本号不一致时冒烟通过的也不是要发的那一版
  const check = spawnSync(process.execPath, ['scripts/check-modules.mjs'], { cwd: APP_DIR, encoding: 'utf8', timeout: 60000, windowsHide: true });
  if (check.status !== 0) {
    const bad = String(check.stdout || '').split('\n').filter(l => /^(FAIL|发现)/.test(l.trim()));
    console.error(`[smoke-isolated] 静态检查没过，先修再冒烟（app 目录下 node scripts/check-modules.mjs 看全文）：\n${bad.join('\n') || String(check.stderr || '').slice(0, 300)}`);
    await cleanup(null, box);
    process.exit(1);
  }
  const env = sandboxEnv(box);
  const logPath = SERVE ? null : path.join(box, 'server.log');
  let child = null;
  let inDocker = false;
  let code = 1;
  try {
    if (DOCKER) {
      // 容器方式：验的就是要发的那个镜像（alpine + Node 22 + /data 卷）。用裸 docker run，不走 compose——
      // compose 会把 .env 里的真实凭据注进容器、桥地址指向真实桥，冒烟里的「从微信同步文章」就可能真去打公众号后台。
      const run = docker(['run', '--rm', '-d', '--name', CONTAINER, '-p', `127.0.0.1:${PORT}:8787`,
        '-v', `${box.replace(/\\/g, '/')}:/data`,
        '-e', 'MP_BRIDGE_URL=http://host.docker.internal:1', '-e', 'MEDIA_BRIDGE_URL=http://host.docker.internal:1', IMAGE]);
      if (run.status !== 0 || run.error) {
        throw new Error(`容器没起来：${String(run.stderr || run.error?.message || '').trim().slice(0, 300)}\n       镜像 ${IMAGE} 在吗？不在就先 docker compose -f docker/docker-compose.yml build`);
      }
      inDocker = true;
      if (!(await waitHealthy(60_000))) {
        console.error(String(docker(['logs', '--tail', '30', CONTAINER]).stdout || ''));
        throw new Error('容器 60 秒内没有就绪');
      }
      console.log(`[smoke-isolated] READY ${BASE}（容器 ${IMAGE}；真实数据未挂载）\n`);
      code = docker(['exec', '-e', 'SMOKE_BASE=http://127.0.0.1:8787', CONTAINER, 'node', 'scripts/smoke.mjs'], { stdio: 'inherit', timeout: 600000 }).status ?? 1;
    } else {
      child = startServer(env, logPath);
      if (!(await waitHealthy(40_000))) {
        if (logPath && fs.existsSync(logPath)) console.error(fs.readFileSync(logPath, 'utf8').split('\n').slice(-30).join('\n'));
        throw new Error('隔离实例 40 秒内没有就绪');
      }
      console.log(`[smoke-isolated] READY ${BASE}（版本 ${APP_VERSION}；真实数据未挂载）\n`);
      if (SERVE) {
        await new Promise((resolve) => {
          process.on('SIGINT', resolve);
          process.on('SIGTERM', resolve);
          child.once('exit', resolve);
        });
        code = 0;
      } else {
        code = await new Promise((resolve) => {
          const smoke = spawn(process.execPath, ['scripts/smoke.mjs'], {
            cwd: APP_DIR, env: { ...env, SMOKE_BASE: BASE }, stdio: 'inherit'
          });
          smoke.on('error', () => resolve(1));
          smoke.on('exit', (c) => resolve(c ?? 1));
        });
      }
    }
  } catch (err) {
    console.error(`[smoke-isolated] ${err.message}`);
  } finally {
    if (inDocker) stopContainer();
    await cleanup(child, box);
    console.log(KEEP && fs.existsSync(box) ? `[smoke-isolated] 临时目录已保留：${box}` : '[smoke-isolated] 已停掉隔离实例并清理临时目录');
  }
  process.exit(code);
})();
