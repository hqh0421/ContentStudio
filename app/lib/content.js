/**
 * 正文处理的唯一真源：Markdown 渲染、HTML 清洗、标题归一化。
 * 服务端预览、微信草稿正文、历史指标匹配都引用这里，避免三份实现漂移。
 */
import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: true });

export function safeHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

/** 微信正文不带文章标题（草稿箱另有 title 字段），所以去掉首个 H1。 */
export function renderMarkdown(md) {
  const html = marked.parse(String(md || ''));
  return safeHtml(html.replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/i, ''));
}

export function normTitle(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/[*~`#|]/g, '')
    .replace(/[“”"'‘’「」：:，,。.、；;！!？?（）()《》〈〉【】\[\]\-—–_\s]/g, '')
    .toLowerCase();
}

export function plainText(md, limit = 140) {
  return String(md || '')
    .replace(/^#.*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*>`|_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}
