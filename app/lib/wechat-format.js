/**
 * 公众号排版渲染：把正文 Markdown 转成账号定稿的内联样式 HTML。
 *
 * 唯一真源来自历史定稿（文章/79、80、81 的 `排版终版.html`）：
 * 亮底蓝调、浅蓝注块、17px 蓝色小标题、16px/2 行高正文、加粗 #18181B、图卡 + 图注、
 * 结尾固定签名块与互动钩子。平台推草稿箱与本地 `排版终版.html` 必须共用这一份，
 * 不许在别处再写一套配色。
 */
import { getSetting } from './db.js';

const FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif";

const C = {
  bg: '#F7FAFD',
  text: '#45516B',
  strong: '#18181B',
  accent: '#0A78D1',
  noteBg: '#EAF3FB',
  noteText: '#4A6280',
  leadBg: '#F2F6FA',
  border: '#D3E3F5',
  caption: '#7A93B2'
};

const P = `margin-bottom:20px;font-size:16px;line-height:2;text-align:justify;color:${C.text};`;
const P_LAST = `margin-bottom:24px;font-size:16px;line-height:2;text-align:justify;color:${C.text};`;
const H = `margin:34px 0 18px;font-size:17px;font-weight:800;color:${C.accent};line-height:1.7;`;

const RING = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 行内：**加粗** → 粗体；*斜体* → 斜体（账号签名块固定用）；`代码` → 粗体；其余原样转义。 */
function inline(text) {
  // 顺序要紧：** 先于 *，否则加粗会被拆成两个斜体片段。
  const parts = String(text).split(/(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g);
  return parts.map(seg => {
    if (!seg) return '';
    if (seg.startsWith('**') && seg.endsWith('**')) {
      return `<span style="font-weight:800;color:${C.strong};"><span leaf="">${esc(seg.slice(2, -2))}</span></span>`;
    }
    if (seg.startsWith('*') && seg.endsWith('*') && seg.length > 2) {
      return `<span style="font-style:italic;"><span leaf="">${esc(seg.slice(1, -1))}</span></span>`;
    }
    if (seg.startsWith('`') && seg.endsWith('`')) {
      return `<span style="font-weight:800;color:${C.strong};"><span leaf="">${esc(seg.slice(1, -1))}</span></span>`;
    }
    return `<span leaf="">${esc(seg)}</span>`;
  }).join('');
}

function para(text, { last = false, extra = '' } = {}) {
  return `  <p style="${last ? P_LAST : P}${extra}">\n    ${inline(text)}\n  </p>`;
}

function heading(text) {
  return `  <p style="${H}">\n    <span leaf="">${esc(text)}</span>\n  </p>`;
}

function noteBlock(label, text) {
  return `  <section style="background:${C.noteBg};border-left:4px solid ${C.accent};border-radius:0 6px 6px 0;padding:13px 18px;margin:0 0 26px;">\n`
    + `    <p style="font-size:14px;color:${C.noteText};margin:0;line-height:1.8;text-align:justify;">\n`
    + `      <span leaf="">${label}${text}</span>\n    </p>\n  </section>`;
}

function leadBlock(text) {
  return `  <section style="background:${C.leadBg};border-radius:6px;padding:13px 18px;margin:0 0 26px;">\n`
    + `    <p style="font-size:14px;color:${C.noteText};margin:0;line-height:1.9;text-align:justify;">\n`
    + `      <span leaf="">${text}</span>\n    </p>\n  </section>`;
}

function figureBlock(src, alt) {
  return `  <section style="background:#FFFFFF;border-radius:6px;padding:6px;border:1px solid ${C.border};margin-bottom:6px;">\n`
    + `    <span leaf=""><img src="${src}" style="max-width:100%;height:auto;display:block;margin:0 auto;border-radius:4px;"></span>\n  </section>\n`
    + `  <p style="font-size:12px;color:${C.caption};text-align:center;margin-bottom:24px;"><span leaf="">${esc(alt || '')}</span></p>`;
}

/** 去掉「列表」语义，按账号习惯写成加粗领起的段落；有序项用 ①②③ 领起。
 *  正文统一走 inline()，所以加粗后面跟冒号、破折号、句号都能正确转换。 */
function listItem(text, index) {
  const lead = index === null ? '' : `${RING[index] || (index + 1) + '.'} `;
  return `  <p style="${P}">\n    ${lead ? `<span leaf="">${lead}</span>` : ''}${inline(text)}\n  </p>`;
}

function footer({ author, brand, brandShort, claim, hook }) {
  return `  <section style="border-top:1px solid ${C.border};padding:18px 0 0;margin-bottom:10px;">\n`
    + `    <p style="${P}">\n      <span leaf="">我是 ${esc(author)}，专拆企业 AI 落地的坑。</span>\n`
    + `      <strong style="color:${C.strong};"><span leaf="">${esc(claim)}</span></strong>\n    </p>\n\n`
    + `    <p style="margin-bottom:20px;font-size:13px;color:${C.caption};line-height:1.8;">\n`
    + `      <span leaf="">公众号：${esc(brand)}</span>\n    </p>\n\n`
    + `    <p style="margin-bottom:6px;font-size:16px;line-height:2;text-align:justify;color:${C.text};">\n`
    + `      <span leaf="">如果觉得今天这篇有收获，帮我点个</span>\n`
    + `      <strong style="color:${C.strong};"><span leaf="">赞</span></strong>\n`
    + `      <span leaf="">和</span>\n`
    + `      <strong style="color:${C.strong};"><span leaf="">在看</span></strong>\n`
    + `      <span leaf="">，</span>\n`
    + `      <strong style="color:${C.strong};"><span leaf="">关注 ${esc(brandShort)}</span></strong>\n`
    + `      <span leaf="">不迷路，再顺手</span>\n`
    + `      <strong style="color:${C.strong};"><span leaf="">星标 ⭐</span></strong>\n`
    + `      <span leaf="">${esc(hook)}</span>\n    </p>\n  </section>`;
}

const BRAND_DEFAULT = {
  author: 'Hassan',
  brand: '做AI落地的Hassan（FDE・Agent Architecture・Enterprise AI）',
  brandShort: '做AI落地的Hassan',
  claim: '落地才有用，Demo 不算数。',
  hook: '锁定推送，我们下篇见。'
};

function brand() {
  return {
    author: getSetting('wechat.sign_author', '') || BRAND_DEFAULT.author,
    brand: getSetting('wechat.sign_brand', '') || BRAND_DEFAULT.brand,
    brandShort: getSetting('wechat.sign_brand_short', '') || BRAND_DEFAULT.brandShort,
    claim: getSetting('wechat.sign_claim', '') || BRAND_DEFAULT.claim,
    hook: getSetting('wechat.sign_hook', '') || BRAND_DEFAULT.hook
  };
}

/**
 * 主入口：Markdown → 公众号正文 HTML（含签名块）。
 * 支持的语法只有账号实际在用的那几种：## 小标题、> 注／导读、段落、加粗、
 * - / 1. 列表、![alt](src) 插图、--- 分隔（忽略）。
 */
export function renderWechat(md, { withFooter = true, brandOverride } = {}) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let listIdx = 0;
  let inList = null;

  const flushList = () => { inList = null; listIdx = 0; };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (/^#\s+/.test(line)) continue;                 // 标题由公众号标题字段承载
    if (/^-{3,}$/.test(line)) { flushList(); continue; }

    // 二级及以上标题（## / ### / ####…）统一按小标题渲染，去掉井号前缀。
    // 三级及更深的子标题同样是「标题语义」，不能把 ### 当正文原样输出。
    if (/^#{2,}\s+/.test(line)) {
      flushList();
      out.push(heading(line.replace(/^#{2,}\s+/, '')));
      continue;
    }

    if (/^>\s*/.test(line)) {
      flushList();
      const body = line.replace(/^>\s*/, '');
      if (/^注[：:]/.test(body)) { out.push(noteBlock('注：', body.replace(/^注[：:]\s*/, ''))); continue; }
      if (/^导读[：:]/.test(body)) { out.push(leadBlock(body.replace(/^导读[：:]\s*/, ''))); continue; }
      out.push(noteBlock('', body));
      continue;
    }

    const img = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (img) { flushList(); out.push(figureBlock(img[2], img[1])); continue; }

    const ol = line.match(/^\d+[.、)]\s+(.+)$/);
    if (ol) {
      if (inList !== 'ol') { inList = 'ol'; listIdx = 0; }
      out.push(listItem(ol[1], listIdx));
      listIdx++;
      continue;
    }

    const ul = line.match(/^[-*]\s+(.+)$/);
    if (ul) {
      if (inList !== 'ul') { inList = 'ul'; listIdx = 0; }
      out.push(listItem(ul[1], null));
      continue;
    }

    flushList();
    out.push(para(line));
  }

  // 最后一段用更大间距，衔接签名块
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].includes(P)) { out[i] = out[i].replace(P, P_LAST); break; }
  }

  const b = brandOverride || brand();
  // 正文若已带 `------` 签名块（作者手写的定稿习惯），就不再自动追加 footer，
  // 避免出现两份签名；没有分隔线时才由渲染器补标准签名块。
  const hasOwnFooter = /^-{3,}$/m.test(String(md || ''));
  // 兜底：任何没被转换的 ** 都不许进公众号——宁可补成加粗，也不能把星号发出去
  const body = out.join('\n\n')
    .replace(/\*\*([^*\n]+)\*\*/g, `<span style="font-weight:800;color:${C.strong};"><span leaf="">$1</span></span>`)
    .replace(/\*\*/g, '');
  return `<section style="max-width:677px;margin:0 auto;background:${C.bg};font-family:${FONT};color:${C.text};line-height:1.75;letter-spacing:0.5px;overflow-x:hidden;">\n`
    + `<section style="padding:0 10px;">\n\n\n`
    + body
    + (withFooter && !hasOwnFooter ? `\n\n${footer(b)}\n\n` : '\n\n')
    + `</section>\n</section>`;
}
