/**
 * 模块图加载检查（0.4.41）：不执行任何代码，把服务端与前端模块的 import / export 对一遍。
 *
 * 为什么需要：这个项目没有 TypeScript、没有打包器、没有测试框架。一个 import 写错名字
 * （或 import 了已经改名、删除的导出）要到打开页面那一刻才在浏览器控制台报「页面没能加载」，
 * 服务端则是整个进程起不来。node --check 只查单文件语法，查不到 import 是否真的存在。
 *
 * 做法：用 V8 的模块链接器（vm.SourceTextModule.link）——与 Node / 浏览器加载模块时做的是同一件事，
 * 但只链接不执行，所以不连数据库、不起服务、不跑定时任务。零依赖。
 *
 * 查七件事：
 *   1. 每个模块都能解析、都能链接：import 的名字在目标模块里真的导出了（含 export … from 转手）；
 *   2. 相对路径 import（含动态 import()）指向的文件存在；
 *   3. 前端模块（public/）只 import 相对路径，不碰 node: 内置模块与 npm 包；
 *   4. 版本号一致：VERSION = package.json = Dockerfile ENV APP_VERSION = compose 镜像标签与环境变量；
 *   5. 根目录 scripts/*.cmd 纯 ASCII 且 CRLF 行尾（cmd.exe 预读 .cmd 用 ANSI 代码页，
 *      LF 行尾在 512 字节以上的脚本里会让 goto / call 标签错位）；
 *   6. config/*.json 都是合法 JSON；
 *   7. agent 技能的工具白名单里的工具名真实存在，技能手册文件在。
 *
 * 用法（app/ 目录下）：node scripts/check-modules.mjs      任一项不过，退出码 1。
 */
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// vm.SourceTextModule 需要 --experimental-vm-modules；没带就自己带上重跑一次
if (typeof vm.SourceTextModule !== 'function') {
  const again = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(again.status ?? 1);
}

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(APP_DIR, '..');
const rel = f => path.relative(ROOT_DIR, f).replace(/\\/g, '/');
const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, exts, out);
    else if (exts.some(e => ent.name.endsWith(e))) out.push(p);
  }
  return out;
}

/* ---------- 1–3：模块图链接 ---------- */

const context = vm.createContext({});
const PUBLIC_DIR = path.join(APP_DIR, 'public') + path.sep;
const isPublic = f => f.startsWith(PUBLIC_DIR);

const cache = new Map();        // 已构造的模块（文件路径 → SourceTextModule）
const linked = new Set();       // 已链接成功的文件
const lastError = new Map();    // 最近一次链接失败的错误
const nodeOnly = [];            // 前端模块里出现的非相对 import
const externals = new Map();    // node: 内置模块 / npm 包 → SyntheticModule（导出名照真实的来）

const STATIC_IMPORT = /(?:^|[^\w$])(?:import|export)\s*(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g;
const localSpecs = (file) => {
  const src = read(file);
  const specs = [];
  for (const re of [STATIC_IMPORT, DYNAMIC_IMPORT]) { re.lastIndex = 0; for (const m of src.matchAll(re)) if (m[1].startsWith('.')) specs.push(m[1]); }
  return [...new Set(specs)];
};
const resolveLocal = (spec, ref) => {
  const base = typeof ref === 'string' ? ref : ref.identifier;
  const file = path.resolve(path.dirname(base), spec.split('?')[0]);
  if (!fs.existsSync(file)) throw new Error(`import 的文件不存在：${spec}（在 ${rel(ref)} 里）`);
  return file;
};

async function external(spec) {
  if (externals.has(spec)) return externals.get(spec);
  let ns;
  try { ns = await import(spec); }   // 内置模块与 npm 包：真加载一次只为拿导出名，不执行项目代码
  catch (err) { throw new Error(`依赖加载不了：${spec}（${err.message}）`); }
  const names = Object.keys(ns);
  const mod = new vm.SyntheticModule(names.length ? names : ['default'], function () {
    for (const n of names) this.setExport(n, ns[n]);
  }, { context, identifier: spec });
  externals.set(spec, mod);
  return mod;
}

async function linker(spec, ref) {
  if (!spec.startsWith('.')) {
    if (isPublic(ref.identifier)) nodeOnly.push(`${rel(ref.identifier)} → ${spec}`);
    return external(spec);
  }
  const file = resolveLocal(spec, ref);
  if (spec.endsWith('.json')) {
    let data;
    try { data = JSON.parse(read(file)); } catch (err) { throw new Error(`${rel(file)} 不是合法 JSON：${err.message}`); }
    return new vm.SyntheticModule(['default'], function () { this.setExport('default', data); }, { context, identifier: file });
  }
  if (!cache.has(file)) {
    cache.set(file, new vm.SourceTextModule(read(file), { context, identifier: file })); // 语法错在这里抛
  }
  return cache.get(file);
}

/** 把 file 当入口链接一次。已经作为别人的依赖链接过的直接算过。失败时把这一趟新构造的模块从缓存里撤掉，下一趟重新来。 */
async function linkOnce(file) {
  if (linked.has(file) && cache.has(file)) return null;
  const touched = [];
  try {
    if (!cache.has(file)) { cache.set(file, new vm.SourceTextModule(read(file), { context, identifier: file })); touched.push(file); }
    const before = new Set(cache.keys());
    const mod = cache.get(file);
    await mod.link(async (spec, ref) => {
      const out = await linker(spec, ref);
      for (const k of cache.keys()) if (!before.has(k)) touched.push(k);
      return out;
    });
    for (const k of cache.keys()) linked.add(k);
    return null;
  } catch (err) {
    for (const k of touched) cache.delete(k);
    return err;
  }
}

const files = [
  path.join(APP_DIR, 'server.js'),
  ...walk(path.join(APP_DIR, 'lib'), ['.js']),
  ...walk(path.join(APP_DIR, 'public'), ['.js']),
  ...walk(path.join(APP_DIR, 'scripts'), ['.mjs'])
];
const all = [...new Set(files)];
let pending = new Set(all);
for (let pass = 0; pending.size && pass < 12; pass += 1) {
  let progress = false;
  for (const file of [...pending]) {
    const err = await linkOnce(file);
    if (err) lastError.set(file, err);
    else { pending.delete(file); progress = true; }
  }
  if (!progress) break;
}
// 没链上的分两种：自己的依赖要么已链接、要么压根不存在 = 问题本身；否则是被上游拖累
const isCause = f => localSpecs(f).every(s => { try { return linked.has(resolveLocal(s, f)); } catch { return true; } });
const causes = [...pending].filter(isCause);
const collateral = [...pending].filter(f => !isCause(f));

const problems = [];
const seen = new Set();
const add = msg => { if (!seen.has(msg)) { seen.add(msg); problems.push(msg); } };
for (const f of causes) add(`${rel(f)}：${String(lastError.get(f)?.message || lastError.get(f)).split('\n')[0].slice(0, 200)}`);
for (const f of collateral) add(`${rel(f)}：被上面的问题模块拖累（它 import 了没链接成功的模块）`);
// 动态 import() 链接器看不到，逐个核对文件在不在
for (const f of all) for (const s of localSpecs(f)) { try { resolveLocal(s, f); } catch (err) { add(`${rel(f)}：${err.message}`); } }
for (const n of new Set(nodeOnly)) add(`${n}：前端模块只能 import 相对路径，不能碰 node: 内置模块或 npm 包`);

/* ---------- 4：版本一致 ---------- */

const version = read(path.join(ROOT_DIR, 'VERSION')).trim();
const pkgVersion = (() => { try { return JSON.parse(read(path.join(APP_DIR, 'package.json'))).version || ''; } catch { return '(package.json 解析失败)'; } })();
const lockVersion = (() => { try { return JSON.parse(read(path.join(APP_DIR, 'package-lock.json'))).version || ''; } catch { return '(package-lock.json 解析失败)'; } })();
const dockerfile = read(path.join(ROOT_DIR, 'docker', 'Dockerfile'));
const dockerVersion = (dockerfile.match(/APP_VERSION[=\s]+["']?([0-9][\w.\-]*)/i) || [])[1] || '(没找到 APP_VERSION)';
const compose = read(path.join(ROOT_DIR, 'docker', 'docker-compose.yml'));
const composeImage = (compose.match(/image:\s*contentstudio:([0-9][\w.\-]*)/i) || [])[1] || '(没找到 image 标签)';
const composeEnv = (compose.match(/APP_VERSION:\s*["']?([0-9][\w.\-]*)/i) || [])[1] || '(没找到 APP_VERSION)';
const versions = { 'VERSION': version, 'app/package.json': pkgVersion, 'app/package-lock.json': lockVersion, 'docker/Dockerfile': dockerVersion, 'docker-compose.yml image': composeImage, 'docker-compose.yml APP_VERSION': composeEnv };
for (const [where, v] of Object.entries(versions)) if (v !== version) problems.push(`版本不一致：${where} 是 ${v}，VERSION 是 ${version}`);

/* ---------- 5：启动脚本的编码与行尾 ---------- */

const scriptsDir = path.join(ROOT_DIR, 'scripts');
const cmdFiles = walk(scriptsDir, ['.cmd', '.bat']);
for (const f of cmdFiles) {
  const buf = fs.readFileSync(f);
  const text = buf.toString('latin1');
  const nonAscii = [...buf].filter(b => b > 127).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  if (nonAscii) problems.push(`${rel(f)}：含 ${nonAscii} 个非 ASCII 字节（cmd.exe 按 ANSI 代码页预读，会乱码或误执行注释）`);
  if (lf) problems.push(`${rel(f)}：有 ${lf} 处 LF 行尾（应为 CRLF；LF 会让 goto / call 的标签错位）。修复：git add --renormalize ${rel(f)}`);
  // rem 行里的 < > | & 照样会被 cmd.exe 当成重定向和管道：一行注释就能把文件清空
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*rem\b/i.test(line) && /[<>|&^]/.test(line)) problems.push(`${rel(f)}:${i + 1}：rem 注释里有 < > | & 之类的字符，cmd.exe 会当成重定向执行`);
  });
}

/* ---------- 6：配置文件 ---------- */

const configDir = path.join(APP_DIR, 'config');
const configs = walk(configDir, ['.json']);
for (const f of configs) {
  try { JSON.parse(read(f)); } catch (err) { problems.push(`${rel(f)}：不是合法 JSON（${err.message}）`); }
}

/* ---------- 7：agent 技能的白名单（config/agents.json ↔ lib/tools.js ↔ config/skills） ----------
   工具名写错不会报错，只会在 agent 真要用那个工具时被白名单挡掉——静态对一遍最省事。 */
const toolsSrc = read(path.join(APP_DIR, 'lib', 'tools.js'));
const specNames = new Set([...toolsSrc.matchAll(/\bname:\s*'([a-z_]+)'/g)].map(m => m[1]));
const handlerBlock = (toolsSrc.match(/const HANDLERS = \{([\s\S]*?)\n\};/) || [])[1] || '';
const handlerNames = new Set([...handlerBlock.matchAll(/^\s{2}([a-z_]+)\s*:/gm)].map(m => m[1]));
try {
  const agents = JSON.parse(read(path.join(configDir, 'agents.json')));
  for (const t of specNames) if (!handlerNames.has(t)) problems.push(`lib/tools.js：工具 ${t} 有定义但没有实现`);
  for (const t of handlerNames) if (!specNames.has(t)) problems.push(`lib/tools.js：工具 ${t} 有实现但没有定义`);
  for (const [skill, cfg] of Object.entries(agents.skills || {})) {
    const tools = Array.isArray(cfg) ? cfg : (cfg.tools || []);
    for (const t of tools) {
      if (!specNames.has(t) || !handlerNames.has(t)) problems.push(`config/agents.json：技能「${skill}」的白名单里有不存在的工具 ${t}`);
    }
    // 内置技能手册；用户导入的技能在各自机器的 app/data/skills 里，不随 git 同步，由 doctor 报
    if (cfg.skill_id && !fs.existsSync(path.join(configDir, 'skills', `${cfg.skill_id}.md`))) {
      problems.push(`config/agents.json：技能「${skill}」的手册 config/skills/${cfg.skill_id}.md 不存在`);
    }
  }
} catch (err) {
  problems.push(`config/agents.json：读不了（${err.message}）`);
}

/* ---------- 输出 ---------- */

console.log(`模块图：${all.length} 个模块，链接通过 ${all.length - pending.size}，未通过 ${pending.size}`);
console.log(`  服务端 ${walk(path.join(APP_DIR, 'lib'), ['.js']).length + 1} · 前端 ${walk(path.join(APP_DIR, 'public'), ['.js']).length} · 脚本 ${walk(path.join(APP_DIR, 'scripts'), ['.mjs']).length}`);
console.log(`版本：${Object.entries(versions).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
console.log(`启动脚本：${cmdFiles.length} 个 .cmd（ASCII + CRLF）· 配置：${configs.length} 个 JSON · 工具 ${specNames.size} 个`);
if (problems.length) {
  console.log(`\n发现 ${problems.length} 个问题：`);
  for (const p of problems) console.log('  FAIL ' + p);
  process.exit(1);
}
console.log('\nALL PASS');
