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
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { discoverSources, parseCsv } from '../lib/csv-sources.js';

const execAsync = promisify(exec);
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

/** opencli 是 Windows .cmd shim：必须走 shell，并给每个参数加引号。 */
async function oc(args, timeout = 120000) {
  const { stdout } = await execAsync(line(['opencli', ...args]), {
    timeout, maxBuffer: 24 * 1024 * 1024, windowsHide: true, env: PY_ENV
  });
  return stdout;
}

/** opencli 的 JSON 输出偶尔夹带升级提示，从第一个 { 或 [ 开始解析。 */
function parseOut(text) {
  const s = String(text).trim();
  const starts = [s.indexOf('{'), s.indexOf('[')].filter(i => i >= 0);
  if (!starts.length) return s;
  return JSON.parse(s.slice(Math.min(...starts)));
}

/** 从 doctor 输出里找已连接的 Chrome profile；MP_SESSION 优先，方便换电脑。 */
async function findSession() {
  if (CFG.session) return CFG.session;
  const out = await oc(['doctor']);
  const m = String(out).match(/([\w-]+):\s*connected\s+v[\d.]+/);
  if (!m) throw new Error('没有已连接的浏览器会话，请先启动 Chrome 并确认浏览器桥扩展在线');
  return m[1];
}

async function status() {
  const session = await findSession();
  let tabs = [];
  try { tabs = parseOut(await oc(['browser', session, 'tab', 'list'])) || []; }
  catch { /* 会话刚启动时可能还没有 tab */ }
  if (!Array.isArray(tabs)) tabs = [];
  const hit = tabs.find(t => /mp\.weixin\.qq\.com/.test(t.url || '') && /token=\d+/.test(t.url || ''));
  const token = hit ? (hit.url.match(/token=(\d+)/) || [])[1] || '' : '';
  return {
    bridge: true, session, loggedIn: Boolean(token), token,
    tabId: hit?.page || '', csvDir: CFG.csvDir, importDir: CFG.importDir,
    skillDir: CFG.skillDir
  };
}

/** 未登录时打开 mp.weixin.qq.com（会出现二维码）；已登录时不打扰用户。 */
async function login() {
  let st = await status();
  if (st.loggedIn) return { ...st, qr: null, message: '后台已登录，无需扫码' };
  await oc(['browser', st.session, 'open', 'https://mp.weixin.qq.com/', '--window', 'foreground'], 90000);
  await sleep(2600);
  st = await status();
  if (st.loggedIn) return { ...st, qr: null, message: '登录态仍有效，已直接进入后台' };

  const tabs = parseOut(await oc(['browser', st.session, 'tab', 'list'])) || [];
  const tab = (Array.isArray(tabs) ? tabs : []).find(t => t.page) || {};
  fs.mkdirSync(CFG.qrDir, { recursive: true });
  const png = path.join(CFG.qrDir, `mp-qr-${Date.now()}.png`);
  await oc(['browser', st.session, 'screenshot', png, ...(tab.page ? ['--tab', tab.page] : [])], 90000);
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
async function evalJs(session, js, timeout = 180000, tabId = '') {
  const b64 = Buffer.from(js, 'utf8').toString('base64');
  const wrapper = `(async()=>{const js=new TextDecoder().decode(Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0)));return eval(js);})()`;
  // 必须钉到后台标签页：会话的活动标签页可能是任意网站，相对路径 fetch 会打错域名
  const out = await oc(['browser', session, 'eval', wrapper, ...(tabId ? ['--tab', tabId] : [])], timeout);
  const s = String(out).trim();
  try { return JSON.parse(s); } catch { return s; }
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

const ROUTES = {
  'GET /health': () => ({ ok: true, service: 'contentstudio-mp-bridge', version: '0.4.24' }),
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
  console.log(`  CSV 双写  ${CFG.csvDir}`);
  console.log(`  平台卷    ${CFG.importDir}`);
  console.log(`  取数脚本  ${CFG.skillDir}`);
  console.log('  路由      GET /status · GET /progress · POST /login · POST /refresh');
});
