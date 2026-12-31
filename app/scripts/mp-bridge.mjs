#!/usr/bin/env node
/**
 * ContentStudio · 宿主机 opencli 桥（0.4.0）
 *
 * 平台跑在 Docker 里，opencli 与公众号后台登录态在宿主机 Chrome 里，
 * 这个轻量 HTTP 服务是两者之间唯一的桥。它只做编排，不重写取数逻辑：
 *
 *   取数唯一真源 = app/scripts/wx-data-daily/ 下的三个 Python 脚本（2026-12-10 起
 *   随项目走，不再引用百度网盘地址；C:\Users\<user>\.agents\skills\wx-data-daily 为技能原件）
 *     fetch_web.py      每日总览 / 关注来源 / 阅读来源 / 文章累计 / 文章明细 / 投流记录
 *     fetch_publish.py  发表记录
 *     fetch_comments.py 文章评论
 *   本服务额外补一类「文章转化」（后台单篇详情页 articleData，现成脚本未覆盖），
 *   其余 8 类全部由现成脚本按既有口径增量 upsert，保证 CSV 列定义与平台解析器一致。
 *
 * 双写约定（2026-12-10 修订：网盘地址作废，全部项目内）：
 *   脚本输出 -> app/data/csv/（原件，WECHAT_CSV_DIR 可指向任意同步目录）
 *   复制     -> app/data/import/（平台数据卷一份）
 *   平台再调 POST /api/metrics/import 写 SQLite。
 *
 * 路由（均需 X-Bridge-Token）：
 *   GET  /health   存活
 *   GET  /status   登录态 / 会话 / 目录
 *   GET  /progress 当前取数进度（内存态：正在跑哪一步、哪些已完成）
 *   POST /login    未登录时打开扫码页并返回二维码 PNG（data URL）
 *   POST /refresh  { "scope": "all" | "pub" | "web" } 跑对应取数步骤并双写
 *                  all=全部（默认）· pub=发表记录 · web=每日/来源/文章累计/明细
 *                  web 通道的 fetch_web.py 固定约 30 天窗口，不覆盖更早的历史缺口
 *
 * 启动：node scripts/mp-bridge.mjs（或 scripts/start-mp-bridge.cmd）
 * 配置全部走环境变量，便于换电脑：见 docs/ops/deploy.md §13。
 */
import http from 'node:http';
import { exec, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { discoverSources, parseCsv } from '../lib/csv-sources.js';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 取数脚本与 CSV 双写目录都在项目内（2026-12-10 用户指示：不再引用百度网盘地址）；
// WECHAT_CSV_DIR 仍可指向任意同步目录，env 覆盖优先级不变。
const DATA_ROOT = process.env.WECHAT_CSV_DIR ||
  path.join(APP_DIR, 'data', 'csv');

const CFG = {
  port: Number(process.env.MP_BRIDGE_PORT || 19826),
  token: process.env.MP_BRIDGE_TOKEN || 'contentstudio-bridge-local',
  session: process.env.MP_SESSION || '',
  dataRoot: DATA_ROOT,
  csvDir: process.env.MP_CSV_DIR || DATA_ROOT,
  skillDir: process.env.MP_SKILL_DIR ||
    path.join(APP_DIR, 'scripts', 'wx-data-daily'),
  importDir: process.env.MP_IMPORT_DIR || path.join(APP_DIR, 'data', 'import'),
  python: process.env.MP_PYTHON || 'python',
  qrDir: process.env.MP_QR_DIR || path.join(os.tmpdir(), 'contentstudio-qr')
};

const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = a => `"${String(a).replace(/"/g, '\\"')}"`;
const line = args => args.map(quote).join(' ');

const BUNDLED_OPENCLI_ENTRY = path.resolve(APP_DIR, '..', 'runtime', 'opencli', 'dist', 'src', 'main.js');
const HAS_BUNDLED_OPENCLI = fs.existsSync(BUNDLED_OPENCLI_ENTRY);

/** 调用 opencli：安装版直调内置 runtime/opencli JS 入口（绕过 Windows cmd.exe 引号下 %~dp0 展开 bug）；开发版走全局 opencli。 */
async function oc(args, timeout = 120000) {
  if (HAS_BUNDLED_OPENCLI) {
    const { stdout } = await execFileAsync(process.execPath, [BUNDLED_OPENCLI_ENTRY, ...args], {
      timeout, maxBuffer: 24 * 1024 * 1024, windowsHide: true, env: PY_ENV
    });
    return stdout;
  }
  const cmdStr = `opencli ${line(args)}`;
  const { stdout } = await execAsync(cmdStr, {
    timeout, maxBuffer: 24 * 1024 * 1024, windowsHide: true, env: PY_ENV
  });
  return stdout;
}

let daemonWarming = null;
async function ensureOpenCliDaemon() {
  if (daemonWarming) return daemonWarming;
  daemonWarming = (async () => {
    try {
      const st = parseOut(await oc(['daemon', 'status'], 15000));
      if (st?.data?.running) return true;
    } catch { /* ignore */ }
    try {
      await oc(['daemon', 'restart'], 25000);
      await sleep(1800);
      return true;
    } catch {
      return false;
    } finally {
      daemonWarming = null;
    }
  })();
  return daemonWarming;
}

/** opencli 的 JSON 输出偶尔夹带升级提示，从第一个 { 或 [ 开始解析。 */
function parseOut(text) {
  const s = String(text).trim();
  const starts = [s.indexOf('{'), s.indexOf('[')].filter(i => i >= 0);
  if (!starts.length) return s;
  return JSON.parse(s.slice(Math.min(...starts)));
}

/** 从 doctor / profile list 输出里找出全部已连接的 Chrome profiles（兼容 opencli v2.x 多 Profile 场景，未启动时自动拉起 daemon）。 */
async function findProfiles() {
  if (CFG.session) return [CFG.session];
  const probe = async () => {
    let out = '';
    try {
      out = await oc(['doctor'], 35000);
    } catch (err) {
      // opencli v2.2.0 在连接了多个 Chrome Profile 时，doctor 会打印完整 JSON 但以 exitCode=1 退出
      out = String(err?.stdout || '');
    }
    try {
      const parsed = parseOut(out);
      const profs = parsed?.data?.profiles || parsed?.profiles || [];
      if (Array.isArray(profs) && profs.length) {
        const ids = profs.filter(p => p.extensionConnected !== false && p.contextId).map(p => p.contextId);
        if (ids.length) return ids;
      }
    } catch { /* fallback to v1.x regex */ }
    const matches = [...String(out).matchAll(/([\w-]+):\s*connected\s+v[\d.]+/g)].map(m => m[1]);
    return [...new Set(matches)];
  };

  let ids = await probe();
  if (!ids.length) {
    // 若 opencli daemon 未起或刚起扩展尚未重连，自动拉起并重试一次
    await ensureOpenCliDaemon();
    ids = await probe();
  }
  if (!ids.length) throw new Error('没有已连接的浏览器会话，请先启动 Chrome 并确认 OpenCLI 浏览器桥扩展在线');
  return ids;
}

async function findSession() {
  const list = await findProfiles();
  return list[0];
}

async function status() {
  const profiles = await findProfiles();
  for (const profile of profiles) {
    let tabs = [];
    try { tabs = parseOut(await oc(['--profile', profile, 'browser', 'tab', 'list'])) || []; }
    catch { /* 会话刚启动时可能还没有 tab */ }
    if (tabs && typeof tabs === 'object' && !Array.isArray(tabs) && Array.isArray(tabs.data)) tabs = tabs.data;
    if (!Array.isArray(tabs)) tabs = [];
    const hit = tabs.find(t => /mp\.weixin\.qq\.com/.test(t.url || '') && /token=\d+/.test(t.url || ''));
    if (hit) {
      const token = (hit.url.match(/token=(\d+)/) || [])[1] || '';
      return {
        bridge: true, session: profile, loggedIn: true, token,
        tabId: hit?.page || hit?.id || '', csvDir: CFG.csvDir, importDir: CFG.importDir,
        skillDir: CFG.skillDir
      };
    }
  }
  return {
    bridge: true, session: profiles[0], loggedIn: false, token: '',
    tabId: '', csvDir: CFG.csvDir, importDir: CFG.importDir,
    skillDir: CFG.skillDir
  };
}

/** 未登录时打开 mp.weixin.qq.com（会出现二维码）；已登录时不打扰用户。 */
async function login() {
  let st = await status();
  if (st.loggedIn) return { ...st, qr: null, message: '后台已登录，无需扫码' };
  const sess = 'cs_mp_login';
  await oc(['--profile', st.session, 'browser', '--session', sess, 'open', 'https://mp.weixin.qq.com/', '--window', 'foreground'], 90000);
  await sleep(2600);
  st = await status();
  if (st.loggedIn) return { ...st, qr: null, message: '登录态仍有效，已直接进入后台' };

  fs.mkdirSync(CFG.qrDir, { recursive: true });
  const png = path.join(CFG.qrDir, `mp-qr-${Date.now()}.png`);
  await oc(['--profile', st.session, 'browser', '--session', sess, 'screenshot', png], 90000);
  if (!fs.existsSync(png)) throw new Error('二维码截图失败，请检查浏览器桥连接');
  return {
    ...st, qr: `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`,
    message: '请用微信扫码并在手机上确认登录，扫码后本窗口会自动继续'
  };
}

async function runPython(script, session) {
  const file = path.join(CFG.skillDir, script);
  if (!fs.existsSync(file)) throw new Error(`找不到取数脚本：${file}（用 MP_SKILL_DIR 指定）`);
  const { stdout, stderr } = await execAsync(
    line([CFG.python, file, '--dir', CFG.csvDir, '--session', session]),
    { timeout: 600000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: PY_ENV }
  );
  return `${stdout}\n${stderr}`.trim();
}

const DETAIL_COLS = [
  'msgid', '标题', '发表日期', '抓取时间', 'read_uv', 'follow_after_read_uv',
  'share_uv', 'collection_uv', 'finished_read_pv_ratio', 'avg_article_read_time',
  'like_cnt', 'zaikan_cnt', 'comment_cnt', 'listen_uv', 'st_send_uv',
  'st_read_pv', 'st_fans_share_pv', 'st_all_share_pv', 'st_read_in_share_scene_pv'
];

function toCsv(cols, rows) {
  const q = v => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\uFEFF' + [cols.join(','), ...rows.map(r => cols.map(c => q(r[c])).join(','))].join('\r\n') + '\r\n';
}

/** 在已登录页面上下文里 eval JS（base64 包裹，避免 cmd.exe 切碎 & | < >；
    浏览器侧用 TextDecoder 解 UTF-8——atob 本身不解 UTF-8，中文会变乱码）。 */
async function evalJs(session, js, timeout = 180000, tabId = '', profile = '') {
  const b64 = Buffer.from(js, 'utf8').toString('base64');
  const wrapper = `(async()=>{const js=new TextDecoder().decode(Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0)));return eval(js);})()`;
  // 兼容 opencli v2.x (--session <name>) 语法
  const out = await oc([...(profile ? ['--profile', profile] : []), 'browser', '--session', session, 'eval', wrapper, ...(tabId ? ['--tab', tabId] : [])], timeout);
  const s = String(out).trim();
  try {
    const parsed = parseOut(s);
    if (parsed && typeof parsed === 'object' && 'ok' in parsed && 'data' in parsed) {
      return typeof parsed.data === 'string' ? (() => { try { return JSON.parse(parsed.data); } catch { return parsed.data; } })() : parsed.data;
    }
    return parsed;
  } catch { return s; }
}

/**
 * 第九类「文章转化」：现成脚本没有覆盖，从后台单篇详情页内嵌的 articleData
 * 提取完读率/阅读时长/点赞在看/分享回流。字段名与平台 article_details 表一一对应。
 * 与旧 CSV 按 msgid 合并，避免某个历史页面失效时丢数据。
 */
async function fetchDetails({ session, token, tabId }) {
  const pub = path.join(CFG.csvDir, '发表记录.csv');
  if (!fs.existsSync(pub)) throw new Error('缺少发表记录.csv，无法定位单篇详情');
  // 最新文章优先：后台只对近期文章提供单篇详情，老文章会返回错误页。
  const pubs = parseCsv(fs.readFileSync(pub, 'utf8'))
    .filter(r => r.msgid && r['发表日期'])
    .map(r => ({ msgid: String(r.msgid).trim(), date: String(r['发表日期']).replace(/\//g, '-') }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const target = path.join(CFG.csvDir, '文章转化.csv');
  const merged = new Map();
  if (fs.existsSync(target)) {
    for (const r of parseCsv(fs.readFileSync(target, 'utf8'))) {
      if (r.msgid) merged.set(String(r.msgid).trim(), r);
    }
  }
  // 当天已取到的不再请求：后台 detailpage 有频控，短时间重复打会整批返回错误页。
  const today = new Date().toISOString().slice(0, 10);
  const pending = pubs.filter(p => !String(merged.get(p.msgid)?.['抓取时间'] || '').startsWith(today));

  const all = [];
  let stopped = false;
  const BATCH = 8;
  for (let i = 0; i < pending.length && !stopped; i += BATCH) {
    const items = pending.slice(i, i + BATCH);
    const js = `(async()=>{const T=${JSON.stringify(token)},items=${JSON.stringify(items)},out=[];let bad=0;
      for(const it of items){
        try{
          const u='/misc/appmsganalysis?action=detailpage&msgid='+encodeURIComponent(it.msgid)+'&publish_date='+it.date+'&type=int&pageVersion=1&token='+T+'&lang=zh_CN';
          const h=await (await fetch(u,{credentials:'include'})).text();
          const m=h.match(/articleData:\\s*([\\s\\S]*?),\\s*articleSummaryData\\s*:/);
          if(!m){
            bad++;out.push({msgid:it.msgid,err:'blocked',why:/layout\\/error|访问过于频繁|系统错误/.test(h)?'rate-limited':'no-data'});
            if(bad>=2)break;
            continue;
          }
          bad=0;
          const o=JSON.parse(m[1]);
          out.push({msgid:it.msgid,title:o.title||'',date:o.publish_date||it.date,
            d:o.article_data_new||{},t:o.subs_transform||{}});
        }catch(e){out.push({msgid:it.msgid,err:String(e).slice(0,120)});}
      }
      return JSON.stringify(out);})()`;
    let batch = await evalJs(session, js, 180000, tabId);
    if (typeof batch === 'string') { try { batch = JSON.parse(batch); } catch { batch = []; } }
    if (!Array.isArray(batch)) { stopped = true; break; }
    for (const r of batch) {
      if (r.err === 'blocked' && /rate-limited|no-data/.test(r.why || '')) { stopped = true; continue; }
      if (!r.err) all.push(r);
    }
    if (!stopped) await sleep(500);   // 批次间留间隔，别把后台打限流
  }

  const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const fresh = all.filter(r => r.d).map(r => {
    const d = r.d, t = r.t;
    return {
      msgid: r.msgid, '标题': r.title, '发表日期': r.date, '抓取时间': now,
      read_uv: d.read_uv ?? '', follow_after_read_uv: d.follow_after_read_uv ?? '',
      share_uv: d.share_uv ?? '', collection_uv: d.collection_uv ?? '',
      finished_read_pv_ratio: d.finished_read_pv_ratio ?? '',
      avg_article_read_time: d.avg_article_read_time ?? '',
      like_cnt: d.like_cnt ?? '', zaikan_cnt: d.zaikan_cnt ?? '',
      comment_cnt: d.comment_cnt ?? '', listen_uv: d.listen_uv ?? '',
      st_send_uv: t.send_uv ?? '', st_read_pv: t.read_pv ?? '',
      st_fans_share_pv: t.fans_share_pv ?? '', st_all_share_pv: t.all_share_pv ?? '',
      st_read_in_share_scene_pv: t.read_in_share_scene_pv ?? ''
    };
  });

  for (const r of fresh) merged.set(r.msgid, { ...merged.get(r.msgid), ...r });
  fs.writeFileSync(target, toCsv(DETAIL_COLS, [...merged.values()]), 'utf8');
  return {
    label: '单篇转化详情', ok: true, stopped,
    detail: `后台 ${pubs.length} 篇 · 今日已有 ${pubs.length - pending.length} 篇 · 本次新增 ${fresh.length} 篇 · 合计 ${merged.size} 篇`
      + (stopped ? ' · 后台停止返回更早文章（频控或无详情），已保留全部历史值' : ''),
    failed: pending.length - fresh.length
  };
}

/**
 * 对标账号通道（0.4.2）：借用后台「写文章 → 超链接 → 查找文章」的内部接口，
 * 按名称搜索公众号拿 fakeid，再分页拉对方的已发文章列表（标题/链接/时间，公开信息）。
 * 不需要对方任何授权；内部接口非官方契约且频控严格——每批间隔 sleep，连续失败即停。
 */
async function benchmarkSearch({ session, token, tabId, query }) {
  const js = `(async()=>{const T=${JSON.stringify(token)},q=${JSON.stringify(query)};
    const u='/cgi-bin/appmsg?action=search_biz&begin=0&count=5&query='+encodeURIComponent(q)+'&token='+T+'&lang=zh_CN&f=json';
    try{
      const t=await (await fetch(u,{credentials:'include'})).text();
      let r;try{r=JSON.parse(t);}catch(e){return JSON.stringify({ret:-2,
        error:'后台返回了空响应或非 JSON（登录态可能已过期）：请刷新后台页面或重新扫码。原始长度 '+t.length});}
      const list=r.biz_list||r.list||[];
      return JSON.stringify({ret:(r.base_resp&&r.base_resp.ret)??0,
        list:list.map(x=>({fakeid:x.fakeid||'',nickname:x.nickname||x.nick_name||'',avatar:x.round_head_img||''}))});
    }catch(e){return JSON.stringify({ret:-1,error:String(e).slice(0,120)});}})()`;
  const out = await evalJs(session, js, 180000, tabId);
  if (typeof out === 'string') { try { return JSON.parse(out); } catch { return { ret: -1, error: '返回解析失败' }; } }
  return out;
}

async function benchmarkList({ session, token, tabId, fakeid, count = 20 }) {
  const want = Math.max(1, Math.min(Number(count) || 20, 50));
  const js = `(async()=>{const T=${JSON.stringify(token)},F=${JSON.stringify(fakeid)},WANT=${want};
    const out=[];let cnt=0,ret=0,errmsg='';
    for(let begin=0;begin<WANT&&out.length<WANT;begin+=5){
      const u='/cgi-bin/appmsg?action=list_ex&begin='+begin+'&count=5&fakeid='+encodeURIComponent(F)+'&type=9&token='+T+'&lang=zh_CN&f=json';
      let r;
      try{
        const t=await (await fetch(u,{credentials:'include'})).text();
        try{r=JSON.parse(t);}catch(e){ret=-2;errmsg='后台返回空响应或非 JSON（登录态可能已过期），请刷新后台页面或重新扫码。原始长度 '+t.length;break;}
      }catch(e){ ret=-1; errmsg=String(e).slice(0,120); break; }
      ret=(r.base_resp&&r.base_resp.ret)??0; errmsg=(r.base_resp&&r.base_resp.err_msg)||'';
      if(ret!==0) break;
      const list=r.app_msg_list||(r.app_msg_info&&r.app_msg_info.app_msg_list)||[];
      cnt=r.app_msg_cnt||cnt;
      if(!list.length) break;
      for(const a of list){
        const link=a.link||a.content_url||'';
        if(!link) continue;
        out.push({title:a.title||'',link,publish_time:a.publish_time||a.update_time||null,
        appmsgid:a.appmsgid||null,itemidx:a.itemidx||null,
          digest:a.digest||'',cover:a.cover||''});
        if(out.length>=WANT) break;
      }
      await new Promise(s=>setTimeout(s,700));
    }
    return JSON.stringify({ret,errmsg,app_msg_cnt:cnt,list:out});})()`;
  const out = await evalJs(session, js, 180000, tabId);
  if (typeof out === 'string') { try { return JSON.parse(out); } catch { return { ret: -1, error: '返回解析失败', list: [] }; } }
  if (!Array.isArray(out.list)) out.list = [];
  return out;
}

/**
 * 本账号文章清单（0.4.6）：数据权威级第一来源。复用对标通道的 search_biz + list_ex，
 * 按本账号昵称搜出 fakeid 后分页拉自己的已发列表（标题/链接/发布时间戳/摘要/封面）。
 * publish_time 是微信记录的实际刊出时间（unix 秒），定时文章也是实际见刊时刻，
 * 比索引人工登记更准；网盘索引/CSV 降级为编辑元数据与兜底。
 */
async function ownArticles({ session, token, tabId, nickname, count = 100 }) {
  // 本后台版本 search_biz 已下线（200009 not found）；实测 list_ex 对无效 fakeid
  // 也返回**本账号**的已发清单，因此直接拉取，昵称仅作备注。
  const listed = await benchmarkList({ session, token, tabId, fakeid: nickname || 'self', count });
  if (listed.ret !== 0) return listed;
  return { ret: 0, nickname, app_msg_cnt: listed.app_msg_cnt, list: listed.list };
}

/**
 * ChatGPT 封面生成（0.4.11）：数据权威级同构——能走 opencli 就不走官方 API。
 * 驱动 Chrome 里已登录的 chatgpt.com 会话：拿会话 token → 发起对话（临时会话不进历史）
 * → 等 DALL·E / gpt-image 出图 → 下载图片 → base64 回传，桥落文件到平台数据卷。
 * 非官方契约：chatgpt.com 改版时按实际 XHR 核对路径。
 */
async function ensureChatGptTab(session) {
  const tabs = parseOut(await oc(['browser', session, 'tab', 'list'])) || [];
  let hit = (Array.isArray(tabs) ? tabs : []).find(t => /chatgpt\.com|chat\.openai\.com/.test(t.url || ''));
  if (hit?.page) return hit;
  await oc(['browser', session, 'open', 'https://chatgpt.com/', '--window', 'foreground'], 90000);
  await sleep(4000);
  const tabs2 = parseOut(await oc(['browser', session, 'tab', 'list'])) || [];
  hit = (Array.isArray(tabs2) ? tabs2 : []).find(t => /chatgpt\.com|chat\.openai\.com/.test(t.url || ''));
  return hit?.page ? hit : null;
}

async function chatgptImage({ session, prompt }) {
  const tab = await ensureChatGptTab(session);
  if (!tab) return { ok: false, error: '未能打开 chatgpt.com 标签页，请确认 Chrome 与浏览器桥扩展在线' };
  const js = `(async()=>{const P=${JSON.stringify(prompt)};
    try{
      const s=await (await fetch('/api/auth/session',{credentials:'include'})).json();
      const token=s.accessToken;
      if(!token) return JSON.stringify({ret:-1,error:'ChatGPT 未登录：请在 Chrome 里打开 chatgpt.com 并登录后重试'});
      const uuid=()=>crypto.randomUUID();
      const body={action:'next',
        messages:[{id:uuid(),author:{role:'user'},content:{content_type:'text',parts:[P]},metadata:{}}],
        model:'auto',parent_message_id:uuid(),history_and_training_disabled:true,
        conversation_mode:{kind:'primary'},timezone_offset_min:-480};
      const res=await fetch('/backend-api/conversation',{method:'POST',credentials:'include',
        headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify(body)});
      const t=await res.text();
      if(!res.ok) return JSON.stringify({ret:-2,error:'ChatGPT 接口 '+res.status+'：'+t.slice(0,200)});
      const m=t.match(/https:\\/\\/files\\.oaiusercontent\\.com\\/[^\\s"\\\\]+/);
      if(!m){
        const txt=[...t.matchAll(/"text":"((?:[^"\\\\]|\\\\.)*)"/g)].map(x=>x[1]).join(' ')
          .replace(/\\\\n/g,' ').replace(/\\\\u[0-9a-f]{4}/gi,'').trim().slice(0,180);
        return JSON.stringify({ret:-3,error:'本次对话没有生成图片（可能被拒绝或未走画图）'+(txt?'：'+txt:'')});
      }
      const url=m[0].replace(/\\\\u002f/gi,'/').replace(/\\\\/g,'');
      const img=await (await fetch(url,{credentials:'include'})).arrayBuffer();
      const bytes=new Uint8Array(img);let bin='';const CH=0x8000;
      for(let i=0;i<bytes.length;i+=CH) bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+CH));
      return JSON.stringify({ret:0,b64:btoa(bin),bytes:bytes.length});
    }catch(e){return JSON.stringify({ret:-1,error:String(e).slice(0,200)});}})()`;
  const out = await evalJs(session, js, 300000, tab.page);
  let r = out;
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return { ok: false, error: 'ChatGPT 返回解析失败' }; } }
  if (r.ret !== 0) return { ok: false, error: r.error || `ChatGPT 返回错误 ret=${r.ret}` };
  fs.mkdirSync(CFG.importDir, { recursive: true });
  const name = `chatgpt-cover-${Date.now()}.png`;
  const abs = path.join(CFG.importDir, name);
  fs.writeFileSync(abs, Buffer.from(r.b64, 'base64'));
  return { ok: true, file: name, bytes: r.bytes || 0 };
}

/** 唯一真源复制：csv 目录最新九类 -> 平台数据卷 import/，两份内容完全一致。 */
function syncToImport() {
  fs.mkdirSync(CFG.importDir, { recursive: true });
  const sources = discoverSources(CFG.csvDir);
  const copied = [];
  for (const s of sources) {
    fs.copyFileSync(s.file, path.join(CFG.importDir, s.name));
    copied.push({ key: s.key, label: s.label, file: s.name, mtime: s.mtime, bytes: s.bytes });
  }
  return copied;
}

/** 取数范围：平台各按钮共用同一套 skill 脚本，只是选不同的步骤组合。 */
const SCOPES = {
  all: {
    label: '全部数据',
    scripts: [
      ['每日数据 / 趋势 / 来源', 'fetch_web.py'],
      ['发表记录', 'fetch_publish.py'],
      ['文章评论', 'fetch_comments.py']
    ],
    details: true
  },
  pub: { label: '发表记录', scripts: [['发表记录', 'fetch_publish.py']], details: false },
  web: { label: '每日数据 / 趋势 / 来源', scripts: [['每日数据 / 趋势 / 来源', 'fetch_web.py']], details: false }
};

let refreshing = null;
/** 取数进度（内存态）：平台「一键更新」轮询它显示正在跑哪一步、哪些已完成。 */
let PROGRESS = { running: false, scope: null, current: '', done: [], startedAt: null, finishedAt: null };
const progressStart = (scope, current) => {
  PROGRESS = { running: true, scope, current, done: [], startedAt: new Date().toISOString(), finishedAt: null };
};
const progressStep = (label, step) => { PROGRESS.current = label; PROGRESS.done = [...PROGRESS.done, step]; };
const progressEnd = () => { PROGRESS.running = false; PROGRESS.current = ''; PROGRESS.finishedAt = new Date().toISOString(); };

async function refresh(scope = 'all') {
  const plan = SCOPES[scope];
  if (!plan) throw new Error(`未知的取数范围：${scope}`);
  if (refreshing) return { ok: false, busy: true, scope, message: '正在取数，请稍候' };
  refreshing = (async () => {
    const st = await status();
    if (!st.loggedIn) return { ok: false, needLogin: true, scope, message: '公众号后台未登录，请先扫码' };
    const steps = [];
    let session = st.session;
    // 桥刚启动或 Chrome 刚重连时，opencli 会话可能尚未 attach，脚本会报「没有已连接的浏览器会话」。
    // 这类错误重探一次会话再跑，避免用户点一次就失败、必须手动重试。
    const runWithRetry = async script => {
      try { return await runPython(script, session); }
      catch (err) {
        const msg = String(err.message || err);
        if (!/浏览器会话|未连接|not connected|ECONNREFUSED/i.test(msg)) throw err;
        await new Promise(r => setTimeout(r, 1500));
        const again = await status();
        if (!again.loggedIn || !again.session) throw err;
        session = again.session;
        return await runPython(script, session);
      }
    };
    progressStart(scope, plan.scripts[0]?.[0] || '准备取数');
    for (const [label, script] of plan.scripts) {
      PROGRESS.current = label;
      try {
        const log = await runWithRetry(script);
        const step = { label, ok: true, detail: log.split('\n').filter(Boolean).slice(-1)[0] || '' };
        steps.push(step); progressStep(label, step);
      } catch (err) {
        const step = { label, ok: false, error: String(err.message || err).slice(0, 400) };
        steps.push(step); progressStep(label, step);
      }
    }
    if (plan.details) {
      PROGRESS.current = '单篇转化详情';
      let step;
      try { step = await fetchDetails({ ...st, session }); }
      catch (err) { step = { label: '单篇转化详情', ok: false, error: String(err.message || err).slice(0, 300) }; }
      steps.push(step); progressStep('单篇转化详情', step);
    }

    let copied = [];
    PROGRESS.current = '双写同步（csv 原件 + 平台 import 卷）';
    try {
      copied = syncToImport();
      const step = { label: PROGRESS.current, ok: true, detail: `${copied.length} 类导出已复制` };
      steps.push(step); progressStep(PROGRESS.current, step);
    } catch (err) {
      const step = { label: PROGRESS.current, ok: false, error: String(err.message || err).slice(0, 300) };
      steps.push(step); progressStep(PROGRESS.current, step);
    }
    progressEnd();
    return {
      ok: true, scope, label: plan.label, session,
      source: '公众号后台会话（opencli）+ CSV 双写',
      steps, copied, csvDir: CFG.csvDir, importDir: CFG.importDir
    };
  })();
  try { return await refreshing; }
  catch (err) { progressEnd(); throw err; }
  finally { refreshing = null; }
}

async function benchmarkRoute(fn, body) {
  const st = await status();
  if (!st.loggedIn) return { ok: false, needLogin: true, message: '公众号后台未登录，请先在运营页或桥的 /login 扫码' };
  const out = await fn({ session: st.session, token: st.token, tabId: st.tabId, ...body });
  return { ok: out.ret === 0, needLogin: false, ...out };
}

/* ================= 多平台只读运营数据采集（0.4.42）================= */
const num = v => {
  if (v == null || v === '') return 0;
  const s = String(v).replace(/,/g, '').trim();
  const mW = s.match(/^([\d.]+)\s*万$/);
  if (mW) return Math.round(parseFloat(mW[1]) * 10000);
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};

/** 统一把各平台五花八门的时间格式归一化为本地 YYYY-MM-DD HH:mm（便于全网按时间排序） */
function fmtLocalTs(d) {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function normDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  // YYYY年MM月DD日 HH:mm(:ss)?
  const mZh = s.match(/(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s+(\d{1,2}):(\d{2}))?/);
  if (mZh) {
    const [, y, mo, d, h = '00', mi = '00'] = mZh;
    return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}${mZh[4] ? ` ${h.padStart(2, '0')}:${mi}` : ''}`;
  }
  // YYYY/MM/DD HH:mm(:ss)? or YYYY-MM-DD HH:mm(:ss)?
  const mStd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?/);
  if (mStd) {
    const [, y, mo, d, h, mi] = mStd;
    return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}${h != null ? ` ${h.padStart(2, '0')}:${mi}` : ''}`;
  }
  // 相对时间（YouTube 等：2小时前 / 35分钟前 / 3天前 / 2 hours ago）
  const mRelZh = s.match(/^(\d+)\s*(分钟|小时|天|周|个?月)前$/);
  if (mRelZh) {
    const n = Number(mRelZh[1]);
    const unitMs = { '分钟': 60e3, '小时': 3600e3, '天': 86400e3, '周': 7 * 86400e3, '月': 30 * 86400e3, '个月': 30 * 86400e3 }[mRelZh[2]] || 0;
    return fmtLocalTs(new Date(Date.now() - n * unitMs));
  }
  const mRelEn = s.match(/^(\d+)\s*(minute|hour|day|week|month)s?\s+ago$/i);
  if (mRelEn) {
    const n = Number(mRelEn[1]);
    const unitMs = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3 }[mRelEn[2].toLowerCase()] || 0;
    return fmtLocalTs(new Date(Date.now() - n * unitMs));
  }
  // RFC-2822 / ISO UTC（X / Twitter 等：Thu Dec 31 04:02:07 +0000 2026）
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) return fmtLocalTs(dt);
  return s;
}

/** 剥离标题末尾成串 #标签 用于表格简洁展示，完整配文仍保存在 raw.desc 中 */
function cleanTitle(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  const idx = s.indexOf(' #');
  if (idx >= 8) return s.slice(0, idx).trim();
  return s;
}

function kvToMap(arr) {
  const m = {};
  if (Array.isArray(arr)) {
    for (const row of arr) {
      if (row && row.field != null && row.field !== '---') m[String(row.field).trim()] = row.value;
    }
  }
  return m;
}

async function ocJson(profile, args, timeout = 90000) {
  let raw = '';
  try {
    raw = await oc(['--profile', profile, ...args, '-f', 'json'], timeout);
  } catch (err) {
    raw = String(err?.stdout || '');
    if (!raw.trim()) throw err;
  }
  const parsed = parseOut(raw);
  if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
    if (!parsed.ok) {
      const err = new Error(parsed.error?.message || parsed.error || 'opencli 返回失败');
      err.code = parsed.error?.code || 'CLI_ERROR';
      throw err;
    }
    return parsed.data;
  }
  return parsed;
}

/** 多 Chrome Profile 自动试探：前一个 Profile 失败时自动顺延尝试其余 Profile */
async function tryProfiles(profiles, fn) {
  let lastErr = null;
  for (const p of profiles) {
    try { return await fn(p); }
    catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('没有可用的已连接浏览器 Profile');
}

async function collectDouyin(profiles) {
  return tryProfiles(profiles, async p => {
    let prof = null;
    try { prof = await ocJson(p, ['douyin', 'profile'], 60000); } catch { /* 容错 */ }
    const vids = (await ocJson(p, ['douyin', 'videos', '--limit', '15'], 90000)) || [];
    const list = Array.isArray(vids) ? vids : [];
    const posts = [];
    // 对最新 3 条已发布视频补拉深层留存指标（5秒完播/2秒跳出/封面CTR/均播秒数）
    let deepCount = 0;
    for (const v of list) {
      let deep = {};
      if (v.status === 'published' && v.aweme_id && deepCount < 3) {
        deepCount++;
        try {
          const st = await ocJson(p, ['douyin', 'stats', String(v.aweme_id)], 60000);
          if (Array.isArray(st)) {
            for (const row of st) deep[row.metric] = Number(row.value);
          }
        } catch { /* 深层指标非阻塞 */ }
      }
      const rawTitle = String(v.title || '').trim();
      posts.push({
        platform: 'douyin',
        external_id: String(v.aweme_id || v.id || ''),
        title: cleanTitle(rawTitle) || rawTitle,
        url: v.aweme_id ? `https://www.douyin.com/video/${v.aweme_id}` : '',
        cover_url: '',
        published_at: normDate(v.create_time),
        status: v.status || 'published',
        duration_sec: v.duration ? Math.round(Number(v.duration) / 1000) : null,
        views: deep.view_count ?? num(v.play_count),
        likes: deep.like_count ?? num(v.digg_count),
        comments: deep.comment_count ?? num(v.comment_count),
        favorites: deep.favorite_count ?? num(v.collect_count),
        shares: deep.share_count ?? num(v.share_count),
        completion_5s: deep.completion_rate_5s ?? null,
        bounce_2s: deep.bounce_rate_2s ?? null,
        ctr: deep.cover_click_rate ?? null,
        avg_view_sec: deep.avg_view_second ?? null,
        raw: { ...v, desc: rawTitle, deep }
      });
    }
    const pubPosts = posts.filter(x => x.status !== 'private');
    const pObj = Array.isArray(prof) ? prof[0] : (prof || {});
    return {
      account: {
        platform: 'douyin',
        handle: pObj.unique_id || pObj.short_id || '',
        display_name: pObj.nickname || '锵豪边做边说',
        account_id: String(pObj.uid || pObj.sec_uid || ''),
        profile_url: 'https://creator.douyin.com/creator-micro/content/manage',
        followers: num(pObj.follower_count ?? pObj.fans),
        following: num(pObj.following_count),
        post_count: pubPosts.length,
        total_views: pubPosts.reduce((s, x) => s + (x.views || 0), 0),
        status: 'connected',
        raw: pObj
      },
      posts
    };
  });
}

async function collectBilibili(profiles, opts = {}) {
  return tryProfiles(profiles, async p => {
    const me = await ocJson(p, ['bilibili', 'me'], 60000);
    const uid = String(me?.uid || opts.bilibiliUid || '').trim();
    if (!uid) throw new Error('未能识别 B 站 UID，请先登录 B 站或在账号配置里填写 UID');
    const vids = (await ocJson(p, ['bilibili', 'user-videos', uid, '--limit', '15'], 90000)) || [];
    const list = Array.isArray(vids) ? vids : [];
    const posts = list.map(v => ({
      platform: 'bilibili',
      external_id: String(v.bvid || v.aid || ''),
      title: String(v.title || '').trim(),
      url: v.url || (v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : ''),
      cover_url: v.cover || '',
      published_at: normDate(v.date || (v.created_ts ? new Date(Number(v.created_ts) * 1000).toISOString() : '')),
      status: 'published',
      duration_sec: v.duration_sec != null ? Number(v.duration_sec) : null,
      views: num(v.plays),
      likes: num(v.likes),
      comments: num(v.comments),
      favorites: num(v.favorites),
      shares: num(v.shares),
      completion_5s: null, bounce_2s: null, ctr: null, avg_view_sec: null,
      raw: v
    }));
    return {
      account: {
        platform: 'bilibili',
        handle: '',
        display_name: me?.name || `B站用户 ${uid}`,
        account_id: uid,
        profile_url: `https://space.bilibili.com/${uid}`,
        followers: num(me?.followers),
        following: num(me?.following),
        post_count: posts.length,
        total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
        status: 'connected',
        raw: me || {}
      },
      posts
    };
  });
}

async function detectYoutubeChannelFromSession(profile) {
  const sess = 'cs_yt_detect';
  try {
    await oc(['--profile', profile, 'browser', '--session', sess, 'open', 'https://studio.youtube.com/'], 60000);
    await sleep(3000);
    const detected = await evalJs(sess, `(() => {
      const m1 = location.href.match(/\\/channel\\/(UC[a-zA-Z0-9_-]{18,})/);
      if (m1) return m1[1];
      const html = document.documentElement?.innerHTML || '';
      const m2 = html.match(/"(?:channelId|externalId|ucid)"\\s*:\\s*"(UC[a-zA-Z0-9_-]{18,})"/);
      return m2 ? m2[1] : '';
    })()`, 25000, '', profile);
    return String(detected || '').trim();
  } catch {
    return '';
  } finally {
    try { await oc(['--profile', profile, 'browser', '--session', sess, 'close'], 15000); } catch { /* ignore */ }
  }
}

async function detectXHandleFromSession(profile) {
  const sess = 'cs_x_detect';
  try {
    await oc(['--profile', profile, 'browser', '--session', sess, 'open', 'https://x.com/home'], 60000);
    await sleep(3000);
    const detected = await evalJs(sess, `(() => {
      const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
      const href = a?.getAttribute('href') || '';
      const m1 = href.match(/^\\/([A-Za-z0-9_]{1,20})$/);
      if (m1) return m1[1];
      const sw = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
      const m2 = (sw?.innerText || '').match(/@([A-Za-z0-9_]{1,20})/);
      return m2 ? m2[1] : '';
    })()`, 25000, '', profile);
    return String(detected || '').trim();
  } catch {
    return '';
  } finally {
    try { await oc(['--profile', profile, 'browser', '--session', sess, 'close'], 15000); } catch { /* ignore */ }
  }
}

async function collectYoutube(profiles, opts = {}) {
  return tryProfiles(profiles, async p => {
    let channelId = String(opts.youtubeChannelId || '').trim();
    if (!channelId) {
      channelId = await detectYoutubeChannelFromSession(p);
    }
    if (!channelId) throw new Error('未能自动识别 YouTube 频道 ID，请先点「扫码登录」登录 YouTube Studio');
    let chMap = {};
    try { chMap = kvToMap(await ocJson(p, ['youtube', 'channel', channelId], 45000)); } catch { /* 容错 */ }
    const vids = (await ocJson(p, ['youtube', 'channel-videos', channelId], 90000)) || [];
    const list = Array.isArray(vids) ? vids : [];
    const parseDur = d => {
      const ps = String(d || '').split(':').map(Number);
      if (ps.some(Number.isNaN)) return null;
      return ps.length === 3 ? ps[0] * 3600 + ps[1] * 60 + ps[2] : (ps.length === 2 ? ps[0] * 60 + ps[1] : null);
    };
    const posts = list.map(v => ({
      platform: 'youtube',
      external_id: String(v.video_id || ''),
      title: String(v.title || '').trim(),
      url: v.url || (v.video_id ? `https://www.youtube.com/watch?v=${v.video_id}` : ''),
      cover_url: v.video_id ? `https://i.ytimg.com/vi/${v.video_id}/hqdefault.jpg` : '',
      published_at: normDate(v.published),
      status: 'published',
      duration_sec: parseDur(v.duration),
      views: num(v.views_count ?? v.views),
      likes: num(v.likes),
      comments: num(v.comments),
      favorites: 0,
      shares: 0,
      completion_5s: null, bounce_2s: null, ctr: null, avg_view_sec: null,
      raw: v
    }));
    return {
      account: {
        platform: 'youtube',
        handle: String(chMap.handle || ''),
        display_name: String(chMap.name || chMap.handle || 'YouTube 频道'),
        account_id: channelId,
        profile_url: String(chMap.url || `https://www.youtube.com/channel/${channelId}`),
        followers: num(chMap.subscribers_count ?? chMap.subscribers),
        following: 0,
        post_count: posts.length,
        total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
        status: 'connected',
        raw: chMap
      },
      posts
    };
  });
}

async function collectX(profiles, opts = {}) {
  return tryProfiles(profiles, async p => {
    let handle = String(opts.xHandle || '').replace(/^@/, '').trim();
    if (!handle) {
      let who = null;
      try { who = await ocJson(p, ['twitter', 'whoami'], 45000); } catch { /* 忽略 */ }
      handle = String(who?.username || '').replace(/^@/, '').trim();
    }
    if (!handle) {
      handle = await detectXHandleFromSession(p);
    }
    if (!handle) throw new Error('未能自动识别 X 用户名，请先点「扫码登录」登录 x.com');
    const profArr = await ocJson(p, ['twitter', 'profile', handle], 60000);
    const prof = Array.isArray(profArr) ? (profArr[0] || {}) : (profArr || {});
    let tweets = [];
    try {
      const res = await ocJson(p, ['twitter', 'tweets', handle, '--limit', '15'], 60000);
      tweets = Array.isArray(res) ? res : [];
    } catch (err) {
      // 新号 0 推文会返回 EMPTY_RESULT，不当成报错
      if (!/EMPTY_RESULT|no recent tweets/i.test(String(err?.message || err))) throw err;
    }
    const posts = tweets.map(t => {
      const rawTxt = String(t.text || t.content || '').replace(/\s+/g, ' ').trim();
      const displayTxt = /^https?:\/\/t\.co\/\S+$/i.test(rawTxt)
        ? `[链接/卡片推文] ${rawTxt}`
        : rawTxt.slice(0, 140);
      return {
        platform: 'x',
        external_id: String(t.id || t.tweet_id || t.url || ''),
        title: displayTxt || '(无文字推文)',
        url: t.url || (t.id ? `https://x.com/${handle}/status/${t.id}` : ''),
        cover_url: Array.isArray(t.media_posters) && t.media_posters[0] ? t.media_posters[0] : (Array.isArray(t.media_urls) && t.media_urls[0] ? t.media_urls[0] : ''),
        published_at: normDate(t.created_at || t.date),
        status: 'published',
        duration_sec: null,
        views: num(t.views ?? t.view_count),
        likes: num(t.likes ?? t.favorite_count),
        comments: num(t.replies ?? t.reply_count),
        favorites: num(t.bookmarks ?? t.bookmark_count),
        shares: num(t.retweets ?? t.retweet_count),
        completion_5s: null, bounce_2s: null, ctr: null, avg_view_sec: null,
        raw: t
      };
    });
    return {
      account: {
        platform: 'x',
        handle: `@${prof.screen_name || handle}`,
        display_name: prof.name || `@${prof.screen_name || handle}`,
        account_id: String(prof.user_id || ''),
        profile_url: `https://x.com/${prof.screen_name || handle}`,
        followers: num(prof.followers),
        following: num(prof.following),
        post_count: num(prof.tweets) || posts.length,
        total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
        status: 'connected',
        raw: prof
      },
      posts
    };
  });
}

async function collectXiaohongshu(profiles) {
  return tryProfiles(profiles, async p => {
    try {
      let profMap = {};
      try { profMap = kvToMap(await ocJson(p, ['xiaohongshu', 'creator-profile'], 45000)); } catch { /* 容错 */ }
      const notes = (await ocJson(p, ['xiaohongshu', 'creator-notes', '--limit', '15'], 75000)) || [];
      const list = Array.isArray(notes) ? notes : [];
      const posts = list.map((n, idx) => ({
        platform: 'xiaohongshu',
        external_id: String(n.id || n.note_id || `xhs-${idx}`),
        title: String(n.title || n.display_title || '').trim(),
        url: n.url || (n.id ? `https://www.xiaohongshu.com/explore/${n.id}` : ''),
        cover_url: n.cover_url || n.cover || '',
        published_at: normDate(n.time || n.date || n.publish_time),
        status: 'published',
        duration_sec: null,
        views: num(n.views ?? n.view_count ?? n.read_count),
        likes: num(n.likes ?? n.liked_count),
        comments: num(n.comments ?? n.comment_count),
        favorites: num(n.collects ?? n.collected_count),
        shares: num(n.shares ?? n.share_count),
        completion_5s: null,
        bounce_2s: null,
        ctr: n.cover_ctr != null && Number.isFinite(Number(n.cover_ctr)) ? Number(n.cover_ctr) : null,
        avg_view_sec: n.avg_watch_sec != null && Number.isFinite(Number(n.avg_watch_sec)) ? Number(n.avg_watch_sec) : null,
        raw: n
      }));
      return {
        account: {
          platform: 'xiaohongshu',
          handle: '',
          display_name: String(profMap['Name'] || '锵豪边做边说'),
          account_id: String(profMap['Account ID'] || ''),
          profile_url: 'https://creator.xiaohongshu.com/new/note-manager',
          followers: num(profMap['Followers']),
          following: num(profMap['Following']),
          post_count: posts.length,
          total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
          status: 'connected',
          raw: profMap
        },
        posts
      };
    } catch {
      // 兜底：只读打开小红书创作者「笔记管理」页抽取可见列表（不碰发布）
      const sess = 'cs_multi_xhs';
      await oc(['--profile', p, 'browser', '--session', sess, 'open', 'https://creator.xiaohongshu.com/new/note-manager'], 60000);
      await sleep(3500);
      const data = await evalJs(sess, `(() => {
        if (/login/i.test(location.href)) return JSON.stringify({ needLogin: true });
        const name = document.querySelector('.name-box, .user-name, [class*=account-name]')?.innerText?.trim() || '锵豪边做边说';
        const cards = [...document.querySelectorAll('.note, .note-item, [class*=note-card], [class*=note_item]')];
        const items = cards.slice(0, 15).map((el, i) => {
          const t = el.querySelector('.title, [class*=title]')?.innerText?.trim() || el.innerText.split('\\n')[0]?.trim() || '';
          const nums = [...el.querySelectorAll('[class*=icon] + span, [class*=count], .num')].map(s => s.innerText.trim()).filter(s => /^\\d/.test(s));
          const dt = (el.innerText.match(/20\\d\\d[-/]\\d\\d[-/]\\d\\d(\\s+\\d\\d:\\d\\d)?/) || [''])[0];
          return { id: 'xhs-' + i + '-' + t.slice(0, 10), title: t, date: dt, nums };
        }).filter(x => x.title);
        return JSON.stringify({ needLogin: false, name, items });
      })()`, 45000, '', p);
      try { await oc(['--profile', p, 'browser', '--session', sess, 'close'], 15000); } catch { /* 忽略 */ }
      if (data?.needLogin) {
        const err = new Error('小红书创作者后台未登录，请先在 Chrome 登录 creator.xiaohongshu.com');
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
      const posts = (data?.items || []).map(x => ({
        platform: 'xiaohongshu',
        external_id: x.id,
        title: x.title,
        url: 'https://creator.xiaohongshu.com/new/note-manager',
        cover_url: '',
        published_at: x.date || '',
        status: 'published',
        duration_sec: null,
        views: num(x.nums?.[0]),
        likes: num(x.nums?.[1]),
        comments: num(x.nums?.[2]),
        favorites: num(x.nums?.[3]),
        shares: num(x.nums?.[4]),
        completion_5s: null, bounce_2s: null, ctr: null, avg_view_sec: null,
        raw: x
      }));
      return {
        account: {
          platform: 'xiaohongshu',
          handle: '边做边说',
          display_name: data?.name || '锵豪边做边说',
          account_id: '',
          profile_url: 'https://creator.xiaohongshu.com/new/note-manager',
          followers: 0, following: 0,
          post_count: posts.length,
          total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
          status: 'connected',
          raw: {}
        },
        posts
      };
    }
  });
}

async function collectWechatChannels(profiles) {
  return tryProfiles(profiles, async p => {
    const sess = `cs_multi_wc_${p}`;
    // 先读首页拿真实昵称、视频号ID、关注者人数
    await oc(['--profile', p, 'browser', '--session', sess, 'open', 'https://channels.weixin.qq.com/platform'], 60000);
    await sleep(2800);
    const homeInfo = await evalJs(sess, `(() => {
      if (/login/i.test(location.href)) return JSON.stringify({ needLogin: true });
      const txt = document.body?.innerText || '';
      if (/微信扫码登录|扫描二维码|登录视频号助手/.test(txt)) return JSON.stringify({ needLogin: true });
      const lines = txt.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
      const idIdx = lines.findIndex(l => /^视频号ID[:：]?$/.test(l));
      const finderId = idIdx >= 0 ? (lines[idIdx + 1] || '') : '';
      const folLine = lines.find(l => /^关注者\\s*\\d/.test(l)) || '';
      const folMatch = folLine.match(/(\\d+(?:\\.\\d+)?万?)/);
      const nick = idIdx >= 2
        ? (lines[idIdx - 1] === '申请认证' ? lines[idIdx - 2] : lines[idIdx - 1])
        : (document.querySelector('.finder-nickname,.nickname')?.textContent?.trim() || '');
      return JSON.stringify({ needLogin: false, nickname: nick || '锵豪边做边说', finderId, followers: folMatch ? folMatch[1] : '0' });
    })()`, 30000, '', p);
    if (homeInfo?.needLogin) {
      try { await oc(['--profile', p, 'browser', '--session', sess, 'close'], 15000); } catch { /* 忽略 */ }
      const err = new Error('微信视频号助手未登录，请先在 Chrome 扫码登录 channels.weixin.qq.com');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }

    await oc(['--profile', p, 'browser', '--session', sess, 'open', 'https://channels.weixin.qq.com/platform/post/list'], 60000);
    // 轮询等待 Wujie Shadow DOM 挂载完成（最多 7.5 秒）
    let data = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(attempt === 0 ? 3200 : 1200);
      data = await evalJs(sess, `(() => {
        if (/login/i.test(location.href)) return JSON.stringify({ ready: true, needLogin: true });
        const sr = document.querySelector('wujie-app')?.shadowRoot;
        const txt = (sr ? sr.body?.innerText : document.body?.innerText) || '';
        if (/微信扫码登录|扫描二维码|登录视频号助手/.test(txt)) return JSON.stringify({ ready: true, needLogin: true });
        if (!sr || txt.trim().length < 30) return JSON.stringify({ ready: false });
        // 优先按已验证的 DOM 图标语义解析：eyes-on=播放, outlined-like=小红心推荐, outlined-comment=评论, #icon-share=转发, #icon-thumb=大拇指赞
        const domCards = [...sr.querySelectorAll('.post-feed-item, .finder-post-item, [class*=post-item]')].filter(el => el.querySelector('.post-data'));
        const items = [];
        for (const el of domCards.slice(0, 15)) {
          const fullTitle = (el.querySelector('.post-title')?.textContent || '').replace(/\\s+/g, ' ').trim();
          const dateRaw = (el.querySelector('.time-label')?.textContent || '').trim();
          const cover = el.querySelector('img.thumb')?.getAttribute('src') || '';
          const m = { views: '0', heart_likes: '0', comments: '0', shares: '0', thumb_likes: '0' };
          for (const d of el.querySelectorAll('.post-data .data-item')) {
            const cnt = (d.querySelector('.count')?.textContent || '').trim();
            const h = d.innerHTML || '';
            if (h.includes('eyes-on')) m.views = cnt;
            else if (h.includes('outlined-like')) m.heart_likes = cnt;
            else if (h.includes('outlined-comment')) m.comments = cnt;
            else if (h.includes('icon-share')) m.shares = cnt;
            else if (h.includes('icon-thumb')) m.thumb_likes = cnt;
          }
          if (fullTitle) {
            items.push({
              id: 'wc-' + (dateRaw || String(items.length)).replace(/[^\\d]/g, ''),
              title: fullTitle,
              date: dateRaw,
              cover,
              metrics: m
            });
          }
        }
        return JSON.stringify({ ready: true, needLogin: false, items });
      })()`, 45000, '', p);
      if (data && data.ready) break;
    }
    try { await oc(['--profile', p, 'browser', '--session', sess, 'close'], 15000); } catch { /* 忽略 */ }
    if (!data || data.needLogin) {
      const err = new Error('微信视频号助手未登录，请先在 Chrome 扫码登录 channels.weixin.qq.com');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    const posts = (data.items || []).map(x => {
      const m = x.metrics || {};
      const heartLikes = num(m.heart_likes);
      const thumbLikes = num(m.thumb_likes);
      return {
        platform: 'wechat_channels',
        external_id: x.id,
        title: cleanTitle(x.title) || x.title.slice(0, 140),
        url: 'https://channels.weixin.qq.com/platform/post/list',
        cover_url: x.cover || '',
        published_at: normDate(x.date),
        status: 'published',
        duration_sec: null,
        views: num(m.views),
        likes: heartLikes + thumbLikes,
        comments: num(m.comments),
        favorites: 0,
        shares: num(m.shares),
        completion_5s: null, bounce_2s: null, ctr: null, avg_view_sec: null,
        raw: {
          desc: x.title,
          date: x.date,
          views: num(m.views),
          heart_likes: heartLikes,
          thumb_likes: thumbLikes,
          comments: num(m.comments),
          shares: num(m.shares)
        }
      };
    });
    return {
      account: {
        platform: 'wechat_channels',
        handle: '',
        display_name: homeInfo?.nickname || '锵豪边做边说',
        account_id: String(homeInfo?.finderId || ''),
        profile_url: 'https://channels.weixin.qq.com/platform/post/list',
        followers: num(homeInfo?.followers),
        following: 0,
        post_count: posts.length,
        total_views: posts.reduce((s, x) => s + (x.views || 0), 0),
        status: 'connected',
        raw: { finderId: homeInfo?.finderId || '', followers: num(homeInfo?.followers), count: posts.length }
      },
      posts
    };
  });
}

const MULTI_COLLECTORS = {
  douyin: collectDouyin,
  bilibili: collectBilibili,
  youtube: collectYoutube,
  x: collectX,
  xiaohongshu: collectXiaohongshu,
  wechat_channels: collectWechatChannels
};

const MULTI_LOGIN_SPECS = {
  douyin: {
    name: '抖音创作者中心',
    url: 'https://creator.douyin.com/creator-micro/content/manage',
    checkJs: `(() => !/login|passport/i.test(location.href) && !/扫码登录|验证码登录/.test((document.body?.innerText||'').slice(0,400)))()`
  },
  wechat_channels: {
    name: '微信视频号助手',
    url: 'https://channels.weixin.qq.com/platform/post/list',
    checkJs: `(() => !/login/i.test(location.href) && !/微信扫码登录|扫描二维码|登录视频号助手/.test((document.body?.innerText||'').slice(0,600)))()`
  },
  xiaohongshu: {
    name: '小红书创作者中心',
    url: 'https://creator.xiaohongshu.com/new/note-manager',
    checkJs: `(() => !/login/i.test(location.href) && !/短信登录|扫码登录/.test((document.body?.innerText||'').slice(0,400)))()`
  },
  bilibili: {
    name: 'B 站创作中心',
    url: 'https://member.bilibili.com/platform/home',
    checkJs: `(() => !/passport\\.bilibili\\.com|login/i.test(location.href))()`,
    extractJs: `(() => {
      const m = document.cookie.match(/(?:^|;\\s*)DedeUserID=(\\d+)/);
      if (m) return { bilibiliUid: m[1] };
      const a = document.querySelector('a[href*="space.bilibili.com/"]');
      const u = a?.href?.match(/space\\.bilibili\\.com\\/(\\d+)/);
      return u ? { bilibiliUid: u[1] } : {};
    })()`
  },
  youtube: {
    name: 'YouTube Studio',
    url: 'https://studio.youtube.com/',
    checkJs: `(() => /studio\\.youtube\\.com/i.test(location.href) && !/accounts\\.google\\.com/i.test(location.href))()`,
    extractJs: `(() => {
      const m1 = location.href.match(/\\/channel\\/(UC[a-zA-Z0-9_-]{18,})/);
      if (m1) return { youtubeChannelId: m1[1] };
      const html = document.documentElement?.innerHTML || '';
      const m2 = html.match(/"(?:channelId|externalId|ucid)"\\s*:\\s*"(UC[a-zA-Z0-9_-]{18,})"/);
      return m2 ? { youtubeChannelId: m2[1] } : {};
    })()`
  },
  x: {
    name: 'X (Twitter)',
    url: 'https://x.com/home',
    checkJs: `(() => /x\\.com\\/home/i.test(location.href) && !/\\/login|\\/i\\/flow/i.test(location.href))()`,
    extractJs: `(() => {
      const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
      const href = a?.getAttribute('href') || '';
      const m1 = href.match(/^\\/([A-Za-z0-9_]{1,20})$/);
      if (m1) return { xHandle: m1[1] };
      const sw = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
      const m2 = (sw?.innerText || '').match(/@([A-Za-z0-9_]{1,20})/);
      return m2 ? { xHandle: m2[1] } : {};
    })()`
  }
};

const activeLoginProfiles = new Map(); // platform -> profileId

async function extractSessionIdentity(spec, sess, profile) {
  if (!spec?.extractJs) return {};
  try {
    const res = await evalJs(sess, spec.extractJs, 15000, '', profile);
    return (res && typeof res === 'object') ? res : {};
  } catch {
    return {};
  }
}

async function multiLogin(platform) {
  const spec = MULTI_LOGIN_SPECS[platform];
  if (!spec) throw Object.assign(new Error(`不支持的登录平台：${platform}`), { status: 400 });
  const profiles = await findProfiles();
  const profile = activeLoginProfiles.get(platform) || profiles[0];
  activeLoginProfiles.set(platform, profile);
  const sess = `cs_login_${platform}`;

  await oc(['--profile', profile, 'browser', '--session', sess, 'open', spec.url, '--window', 'foreground'], 90000);
  await sleep(3000);
  let loggedIn = false;
  try { loggedIn = Boolean(await evalJs(sess, spec.checkJs, 25000, '', profile)); } catch { /* 容错 */ }
  if (loggedIn) {
    const detected = await extractSessionIdentity(spec, sess, profile);
    try { await oc(['--profile', profile, 'browser', '--session', sess, 'close'], 15000); } catch { /* 忽略 */ }
    return { ok: true, platform, name: spec.name, profile, loggedIn: true, detected, qr: null, url: spec.url, message: `${spec.name} 已处于登录状态，已自动识别账号，无需手工填写` };
  }

  fs.mkdirSync(CFG.qrDir, { recursive: true });
  const png = path.join(CFG.qrDir, `multi-qr-${platform}-${Date.now()}.png`);
  let qr = null;
  try {
    await oc(['--profile', profile, 'browser', '--session', sess, 'screenshot', png], 60000);
    if (fs.existsSync(png)) qr = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`;
  } catch { /* 截图失败仍可在前台 Chrome 窗口完成登录 */ }
  return {
    ok: true, platform, name: spec.name, profile, loggedIn: false, detected: {}, qr, url: spec.url,
    message: `已在 Chrome 前台打开 ${spec.name}，请扫码或完成登录；通过后会自动读取账号 ID 并开始拉数`
  };
}

async function multiLoginCheck(platform) {
  const spec = MULTI_LOGIN_SPECS[platform];
  if (!spec) throw Object.assign(new Error(`不支持的登录平台：${platform}`), { status: 400 });
  const profiles = await findProfiles();
  const profile = activeLoginProfiles.get(platform) || profiles[0];
  const sess = `cs_login_${platform}`;
  let loggedIn = false;
  let detected = {};
  try { loggedIn = Boolean(await evalJs(sess, spec.checkJs, 20000, '', profile)); } catch { /* 页面跳转中 */ }
  if (loggedIn) {
    detected = await extractSessionIdentity(spec, sess, profile);
    try { await oc(['--profile', profile, 'browser', '--session', sess, 'close'], 15000); } catch { /* 忽略 */ }
  }
  return { ok: true, platform, loggedIn, detected, profile };
}

async function multiStatus() {
  const profiles = await findProfiles();
  return { ok: true, profiles, supported: Object.keys(MULTI_COLLECTORS), version: '0.4.45' };
}

async function multiPull(body = {}) {
  const profiles = await findProfiles();
  const reqList = Array.isArray(body.platforms) && body.platforms.length
    ? body.platforms.filter(k => MULTI_COLLECTORS[k])
    : Object.keys(MULTI_COLLECTORS);
  const accounts = [];
  const posts = [];
  const errors = {};
  for (const key of reqList) {
    try {
      const res = await MULTI_COLLECTORS[key](profiles, body);
      if (res?.account) accounts.push(res.account);
      if (Array.isArray(res?.posts)) posts.push(...res.posts);
    } catch (err) {
      errors[key] = String(err?.message || err).slice(0, 260);
    }
  }
  return { ok: true, profiles, requested: reqList, accounts, posts, errors, pulledAt: new Date().toISOString() };
}

const MULTI_STAGE_SPECS = {
  douyin: {
    name: '抖音创作者中心',
    uploadUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    videoInputSel: 'input[type="file"][accept*="video"], input[type="file"]'
  },
  wechat_channels: {
    name: '微信视频号助手',
    uploadUrl: 'https://channels.weixin.qq.com/platform/post/create',
    videoInputSel: 'input[type="file"][accept*="video"], input[type="file"]'
  },
  xiaohongshu: {
    name: '小红书创作者中心',
    uploadUrl: 'https://creator.xiaohongshu.com/publish/publish?from=tab_switch&target=video',
    videoInputSel: 'input[type="file"][accept*="mp4"], input[type="file"][accept*="video"], input[type="file"]'
  },
  bilibili: {
    name: 'B 站创作中心',
    uploadUrl: 'https://member.bilibili.com/platform/upload/video/frame',
    videoInputSel: 'input[type="file"][accept*="mp4"], input[type="file"][accept*="video"], input[type="file"]'
  },
  youtube: {
    name: 'YouTube Studio',
    uploadUrl: 'https://studio.youtube.com/',
    videoInputSel: 'input[type="file"][name="Filedata"], input[type="file"]'
  }
};

/**
 * 辅助铺稿（绝不点击最终发布按钮）：
 * 打开已登录 Chrome 的对应创作者上传页 -> 自动上传视频 -> 填写标题/简介/标签 -> --handoff 保留页面交由人工核对点发布。
 */
async function multiStagePublish(body = {}) {
  const platform = String(body.platform || '').trim();
  const stageSpec = MULTI_STAGE_SPECS[platform];
  const loginSpec = MULTI_LOGIN_SPECS[platform];
  if (!stageSpec || !loginSpec) {
    throw Object.assign(new Error(`暂不支持自动铺稿的平台：${platform}`), { status: 400 });
  }
  const videoPath = String(body.videoPath || '').trim();
  const coverPath = String(body.coverPath || '').trim();
  const coverPathVert = String(body.coverPathVert || '').trim();
  const srtPath = String(body.srtPath || '').trim();
  const title = String(body.title || '').trim();
  const shortTitle = String(body.shortTitle || '').trim();
  const description = String(body.description || '').trim();
  const tags = Array.isArray(body.tags) ? body.tags.map(t => String(t).replace(/^#/, '').trim()).filter(Boolean) : [];
  if (!videoPath || !fs.existsSync(videoPath)) {
    throw Object.assign(new Error(`找不到待上传视频文件：${videoPath || '(空)'}`), { status: 400 });
  }

  const profiles = await findProfiles();
  const profile = activeLoginProfiles.get(platform) || profiles[0];
  const sess = `cs_pub_${platform}`;

  await oc(['--profile', profile, 'browser', '--session', sess, 'open', stageSpec.uploadUrl, '--window', 'foreground'], 90000);
  await sleep(3500);

  let loggedIn = false;
  try { loggedIn = Boolean(await evalJs(sess, loginSpec.checkJs, 20000, '', profile)); } catch { /* 容错 */ }
  if (!loggedIn) {
    try { await oc(['--profile', profile, 'browser', '--session', sess, 'finish', '--handoff'], 15000); } catch {}
    return {
      ok: true, platform, name: stageSpec.name, loggedIn: false, needsLogin: true,
      uploadedVideo: false, filledTitle: false, filledDesc: false,
      url: stageSpec.uploadUrl,
      message: `${stageSpec.name} 未登录，已在 Chrome 前台打开登录页；扫码登录后再点「铺稿到后台」即可`
    };
  }

  // YouTube Studio 需要先点「创建 / 上传视频」弹出文件上传框
  if (platform === 'youtube') {
    const clickUploadJs = `(() => {
      const btn = document.querySelector('#create-icon, ytcp-button#create-icon, [aria-label*="创建"], [aria-label*="Create"], #upload-icon, [aria-label*="上传视频"], [aria-label*="Upload videos"]');
      if (btn) { btn.click(); return 'clicked_create'; }
      return 'no_btn';
    })()`;
    try { await evalJs(sess, clickUploadJs, 15000, '', profile); } catch {}
    await sleep(1400);
    const clickItemJs = `(() => {
      const item = Array.from(document.querySelectorAll('tp-yt-paper-item, ytcp-text-menu-item, [role="menuitem"]'))
        .find(el => /上传视频|Upload videos/i.test(el.innerText || ''));
      if (item) { item.click(); return 'clicked_upload_item'; }
      return 'no_item';
    })()`;
    try { await evalJs(sess, clickItemJs, 15000, '', profile); } catch {}
    await sleep(1600);
  }

  // 1) 上传视频文件（B 站显式指定 --nth 0 避免匹配多个 file input；视频号 Wujie Shadow DOM 降级提示拖入）
  let uploadedVideo = false;
  let uploadNote = '';
  const uploadArgs = platform === 'bilibili'
    ? ['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', '0', 'input[type="file"][accept*=".mp4"]', videoPath]
    : ['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', '0', stageSpec.videoInputSel, videoPath];
  try {
    await oc(uploadArgs, 60000);
    uploadedVideo = true;
  } catch (err) {
    try {
      await oc(['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', '0', 'input[type="file"]', videoPath], 60000);
      uploadedVideo = true;
    } catch (err2) {
      uploadNote = platform === 'wechat_channels'
        ? '视频号编辑器位于 Wujie 隔离层，请手动拖入成片（文案与短标题已自动填好）'
        : String(err2?.message || err?.message || '').slice(0, 140);
    }
  }

  // 轮询等待编辑表单就绪（B 站 / YouTube 上传后切到表单页通常需 6~10 秒）
  const waitMs = (platform === 'bilibili' || platform === 'youtube') && uploadedVideo ? 9000 : (uploadedVideo ? 5500 : 1500);
  await sleep(waitMs);

  // 2) 安全填写标题、短标题、描述/正文与标签（严禁点击任何发布按钮）
  const fillPayload = JSON.stringify({ platform, title, shortTitle, description, tags });
  const fillJs = `(() => {
    const P = ${fillPayload};
    const res = { filledTitle: false, filledShort: false, filledDesc: false, filledTags: 0 };
    const setNative = (el, val) => {
      if (!el || !val) return false;
      el.focus();
      if (el.isContentEditable) {
        if (P.platform === 'youtube') {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        el.textContent = val;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: val }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    };
    const qAll = (sel, root = document) => Array.from(root.querySelectorAll(sel)).filter(e => {
      const r = e.getBoundingClientRect();
      return r.width > 40 && r.height > 14 && getComputedStyle(e).visibility !== 'hidden';
    });

    if (P.platform === 'douyin') {
      const titleIn = qAll('input[placeholder*="标题"], input[placeholder*="作品标题"], input[maxlength="30"]')[0];
      if (titleIn && P.title) res.filledTitle = setNative(titleIn, P.title);
      const descEd = qAll('.zone-container [contenteditable="true"], [data-placeholder*="作品简介"], [contenteditable="true"]')[0];
      if (descEd && P.description) res.filledDesc = setNative(descEd, P.description);
    } else if (P.platform === 'wechat_channels') {
      const w = document.querySelector('wujie-app');
      const root = (w && w.shadowRoot) ? w.shadowRoot : document;
      const descEd = root.querySelector('.input-editor[contenteditable="true"], [data-placeholder*="添加描述"], [contenteditable="true"]');
      if (descEd && P.description) res.filledDesc = setNative(descEd, P.description);
      const shortIn = root.querySelector('input[placeholder*="短标题"], input[placeholder*="概括视频"]');
      if (shortIn && P.shortTitle) res.filledShort = setNative(shortIn, P.shortTitle);
      res.filledTitle = res.filledShort || res.filledDesc;
    } else if (P.platform === 'xiaohongshu') {
      const titleIn = qAll('input[placeholder*="填写标题"], input[placeholder*="标题"], input.d-text')[0];
      if (titleIn && P.title) res.filledTitle = setNative(titleIn, P.title);
      const descEd = qAll('#post-textarea, .ql-editor[contenteditable="true"], [contenteditable="true"]')[0];
      if (descEd && P.description) res.filledDesc = setNative(descEd, P.description);
    } else if (P.platform === 'bilibili') {
      const titleIn = document.querySelector('input[placeholder*="标题"], .video-title input, input[maxlength="80"]');
      if (titleIn && P.title) res.filledTitle = setNative(titleIn, P.title);
      const descEd = document.querySelector('.ql-editor[contenteditable="true"], textarea[placeholder*="简介"], [data-placeholder*="简介"]');
      if (descEd && P.description) res.filledDesc = setNative(descEd, P.description);
      const tagIn = document.querySelector('input[placeholder*="按回车键Enter创建标签"], input[placeholder*="标签"]');
      if (tagIn && Array.isArray(P.tags)) {
        for (const t of P.tags) {
          setNative(tagIn, t);
          tagIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
          res.filledTags++;
        }
      }
    } else if (P.platform === 'youtube') {
      const boxes = Array.from(document.querySelectorAll('#textbox[contenteditable="true"]'));
      if (boxes[0] && P.title) res.filledTitle = setNative(boxes[0], P.title);
      if (boxes[1] && P.description) res.filledDesc = setNative(boxes[1], P.description);
    }
    return res;
  })()`;

  let fillRes = { filledTitle: false, filledShort: false, filledDesc: false, filledTags: 0 };
  try {
    const r = await evalJs(sess, fillJs, 20000, '', profile);
    if (r && typeof r === 'object') fillRes = r;
  } catch { /* 容错 */ }

  // 封面自动上传：YouTube 直接传 #file-loader；抖音在 .semi-modal-content 内连传 4:3 横封 + 3:4 竖封并点完成
  let uploadedCover = false;
  if (platform === 'youtube' && coverPath && fs.existsSync(coverPath)) {
    try {
      await oc(['--profile', profile, 'browser', '--session', sess, 'upload', '#file-loader', coverPath], 30000);
      uploadedCover = true;
    } catch {}
  } else if (platform === 'douyin' && uploadedVideo && coverPath && fs.existsSync(coverPath)) {
    try {
      await evalJs(sess, `(() => {
        const card = Array.from(document.querySelectorAll('[class*="coverControl"]')).find(c => (c.innerText||'').includes('横封面4:3'));
        if (card) (card.querySelector('[class*="cover-Jg3T4p"], [class*="filter-"], [class*="cover-"]') || card).click();
      })()`, 15000, '', profile);
      await sleep(1200);
      const uploadDouyinModalFile = async (filePath) => {
        await evalJs(sess, `(() => {
          const t = Array.from(document.querySelectorAll('div, span')).find(e => e.children.length === 0 && (e.innerText||'').trim() === '上传封面');
          if (t) t.click();
        })()`, 15000, '', profile);
        await sleep(700);
        const idx = await evalJs(sess, `(() => {
          const ins = Array.from(document.querySelectorAll('input[type="file"][accept*="image"]'));
          let i = ins.findIndex(el => /点击上传|拖拽文件/.test(el.parentElement?.innerText || '') && el.className.includes('semi-upload-hidden-input') && !el.className.includes('replace'));
          if (i < 0) i = ins.findIndex(el => /点击上传|拖拽文件/.test(el.parentElement?.innerText || ''));
          return i;
        })()`, 15000, '', profile);
        if (typeof idx === 'number' && idx >= 0) {
          await oc(['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', String(idx), 'input[type="file"][accept*="image"]', filePath], 30000);
          await sleep(2400);
          return true;
        }
        return false;
      };
      const okH = await uploadDouyinModalFile(coverPath);
      if (coverPathVert && fs.existsSync(coverPathVert)) {
        await evalJs(sess, `(() => {
          const m = document.querySelector('.semi-modal-content, [role="dialog"]') || document;
          const t = Array.from(m.querySelectorAll('span, div, button')).find(e => e.children.length === 0 && (e.innerText||'').trim() === '设置竖封面');
          if (t) t.click();
        })()`, 15000, '', profile);
        await sleep(900);
        await uploadDouyinModalFile(coverPathVert);
      }
      if (okH) {
        await evalJs(sess, `(() => {
          const m = document.querySelector('.semi-modal-content, [role="dialog"]') || document;
          const btn = Array.from(m.querySelectorAll('button')).find(b => /^(完成|确定)$/.test((b.innerText||'').trim()) && !b.disabled);
          if (btn) btn.click();
        })()`, 15000, '', profile);
        await sleep(1200);
        uploadedCover = true;
      }
    } catch {}
  } else if (platform === 'bilibili' && uploadedVideo && coverPath && fs.existsSync(coverPath)) {
    try {
      await evalJs(sess, `document.querySelector('.cover-img .edit-text, .edit-text')?.click()`, 15000, '', profile);
      await sleep(1500);
      await evalJs(sess, `(() => {
        const t = Array.from(document.querySelectorAll('div, span')).find(e => e.children.length === 0 && /^(上传封面|本地上传)$/.test((e.innerText||'').trim()));
        if (t) t.click();
      })()`, 15000, '', profile);
      await sleep(800);
      await oc(['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', '-1', 'input[type="file"][accept*="image"], input[type="file"][accept*="png"], input[type="file"][accept*="jpeg"]', coverPath], 30000);
      await sleep(2200);
      await evalJs(sess, `(() => {
        const btns = Array.from(document.querySelectorAll('.bcc-dialog__wrapper button, .bcc-dialog__wrapper .bcc-button, .cover-editor button, .cover-editor div, .cover-editor span')).filter(e => {
          const t = (e.innerText || '').trim();
          const r = e.getBoundingClientRect();
          return r.width > 40 && r.height > 20 && /^(完成|确定|确认)$/.test(t);
        });
        if (btns.length) btns[btns.length - 1].click();
      })()`, 15000, '', profile);
      await sleep(1200);
      uploadedCover = true;
    } catch {}
  } else if (platform === 'xiaohongshu' && uploadedVideo && coverPath && fs.existsSync(coverPath)) {
    try {
      await oc(['--profile', profile, 'browser', '--session', sess, 'click', '.cover-edit-entry'], 15000);
      await sleep(1500);
      await oc(['--profile', profile, 'browser', '--session', sess, 'upload', '--nth', '-1', 'input[type="file"][accept*="image"], input[type="file"][accept*="png"], input[type="file"][accept*="jpg"]', coverPath], 30000);
      await sleep(2200);
      await evalJs(sess, `(() => {
        const btns = Array.from(document.querySelectorAll('button, .d-button')).filter(b => {
          const t = (b.innerText || '').trim();
          const r = b.getBoundingClientRect();
          return r.width > 36 && r.height > 20 && /^(确定|完成|确认|保存)$/.test(t) && !b.disabled;
        });
        if (btns.length) btns[btns.length - 1].click();
      })()`, 15000, '', profile);
      await sleep(1200);
      uploadedCover = true;
    } catch {}
  }

  // 交还前台标签页给用户，绝不关闭也不点发布
  try { await oc(['--profile', profile, 'browser', '--session', sess, 'finish', '--handoff'], 15000); } catch {}

  const parts = [];
  if (uploadedVideo) parts.push('视频已提交上传');
  else parts.push(uploadNote || '请手动拖入成片');
  if (fillRes.filledTitle) parts.push('标题已填');
  if (fillRes.filledDesc) parts.push('文案已填');
  if (fillRes.filledTags > 0) parts.push(`已填 ${fillRes.filledTags} 个标签`);
  if (uploadedCover) parts.push(`封面 ${path.basename(coverPath)} 已上传`);
  else if (coverPath && fs.existsSync(coverPath)) parts.push(`请核对/上传专属封面 ${path.basename(coverPath)}`);
  if (srtPath && fs.existsSync(srtPath)) parts.push(`可在字幕页上传 ${path.basename(srtPath)}`);
  parts.push('已停在发布确认页等你点发布');

  return {
    ok: true,
    platform,
    name: stageSpec.name,
    loggedIn: true,
    needsLogin: false,
    uploadedVideo,
    uploadedCover,
    filledTitle: Boolean(fillRes.filledTitle),
    filledDesc: Boolean(fillRes.filledDesc),
    filledTags: Number(fillRes.filledTags || 0),
    coverFile: coverPath ? path.basename(coverPath) : '',
    srtFile: srtPath ? path.basename(srtPath) : '',
    url: stageSpec.uploadUrl,
    message: parts.join(' · ')
  };
}

const ROUTES = {
  'GET /health': () => ({ ok: true, service: 'contentstudio-mp-bridge', version: '0.4.42' }),
  'GET /status': () => status(),
  'GET /progress': () => PROGRESS,
  'POST /login': () => login(),
  'POST /refresh': body => {
    const scope = String(body?.scope || 'all');
    if (!SCOPES[scope]) {
      const err = new Error(`scope 只能是 ${Object.keys(SCOPES).join(' / ')}`);
      err.status = 400;
      throw err;
    }
    return refresh(scope);
  },
  'GET /multi/status': () => multiStatus(),
  'POST /multi/pull': body => multiPull(body),
  'POST /multi/login': body => multiLogin(String(body?.platform || '').trim()),
  'POST /multi/login-check': body => multiLoginCheck(String(body?.platform || '').trim()),
  'POST /multi/stage-publish': body => multiStagePublish(body),
  'POST /benchmark-search': body => benchmarkRoute(benchmarkSearch, body),
  'POST /benchmark-list': body => benchmarkRoute(benchmarkList, body),
  'POST /own-articles': body => benchmarkRoute(ownArticles, body),
  'POST /chatgpt-image': async body => {
    const st = await status();
    if (!st.session) return { ok: false, error: '没有已连接的浏览器会话，请先启动 Chrome 并确认浏览器桥扩展在线' };
    return await chatgptImage({ session: st.session, prompt: String(body?.prompt || '') });
  }
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const reply = (code, body) => { res.writeHead(code); res.end(JSON.stringify(body)); };
  if (req.headers['x-bridge-token'] !== CFG.token) return reply(401, { error: 'bridge token 不匹配' });
  const route = `${req.method} ${new URL(req.url, 'http://localhost').pathname}`;
  const fn = ROUTES[route];
  if (!fn) return reply(404, { error: `未知路由 ${route}` });
  let body = {};
  if (req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (raw) {
      try { body = JSON.parse(raw); }
      catch { return reply(400, { error: '请求体不是合法 JSON' }); }
    }
  }
  try { reply(200, await fn(body)); }
  catch (err) {
    console.error(`[${new Date().toISOString()}] ${route} 失败:`, err.message);
    reply(err.status || 500, { error: err.message || String(err) });
  }
});

/** 端口被占时安静退出，避免守护循环疯狂重启并刷满日志。 */
server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[${new Date().toISOString()}] 端口 ${CFG.port} 已被占用，已有桥实例在运行或端口被其他程序占用，退出。`);
    process.exit(0);
  }
  throw err;
});

server.listen(CFG.port, '0.0.0.0', () => {
  console.log('ContentStudio · 宿主机 opencli 桥已启动');
  console.log(`  监听      http://0.0.0.0:${CFG.port}  (容器用 host.docker.internal:${CFG.port})`);
  console.log(`  opencli   ${HAS_BUNDLED_OPENCLI ? BUNDLED_OPENCLI_ENTRY : 'PATH (global)'}`);
  console.log(`  CSV 双写  ${CFG.csvDir}`);
  console.log(`  平台卷    ${CFG.importDir}`);
  console.log(`  取数脚本  ${CFG.skillDir}`);
  console.log('  路由      GET /status · GET /progress · POST /login · POST /refresh');
  // 启动时自动拉起 opencli daemon，避免首次点击刷新时提示未连接
  ensureOpenCliDaemon().catch(() => {});
});
