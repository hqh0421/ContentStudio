/**
 * 渲染结果校验（唯一真源）——检查渲染后的 HTML 是否残留未转换的 Markdown 标记。
 *
 * 背景（2026-11-16 真实事故）：渲染器漏处理 ### 三级标题，导致 4 个 ### 原样发进
 * 公众号草稿箱；当天的自检只匹配行首 /^#/，而井号藏在 <p> 标签内，检查通过却线上带病。
 * 因此本模块统一在「去掉 HTML 标签后的可见文本」上做检测：
 *   - 避开 style 属性里的 #RRGGBB 色值误报；
 *   - 不受标记位于标签内部还是行首影响。
 *
 * 所有需要「排版后是否干净」的地方都调用这里，不许各写一套正则：
 *   - 推草稿箱前拦截（lib/wechat.js pushDraft）
 *   - 草稿箱在线复核（/api/wechat/audit-drafts）
 *   - 冒烟回归（scripts/smoke.mjs）
 */

/** 去掉 HTML 标签、脚本与实体，得到肉眼可见文本。 */
export function visibleText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

const KINDS = {
  hash: {
    label: '未转换的标题井号',
    re: /#{1,6}\s/g,
    hint: '标题应用 ## / ### 语法让渲染器转成小标题，不要把 # 写进正文'
  },
  strong: {
    label: '未转换的加粗星号',
    re: /\*\*/g,
    hint: '加粗应写成 **文字**，由渲染器转成 <strong>'
  },
  star: {
    label: '孤立的星号',
    re: /(?<!\*)\*(?!\*)/g,
    hint: '正文不应残留单个 *'
  }
};

/**
 * 检查渲染后的 HTML。
 * @returns {{ok:boolean, count:number, issues:Array<{kind,label,hint,excerpt,index}>}}
 */
export function checkRendered(html, { kinds = ['hash', 'strong', 'star'] } = {}) {
  const text = visibleText(html);
  const issues = [];
  for (const kind of kinds) {
    const def = KINDS[kind];
    if (!def) continue;
    const re = new RegExp(def.re.source, def.re.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      const index = m.index;
      const excerpt = text.slice(Math.max(0, index - 24), index + m[0].length + 24).replace(/\s+/g, ' ').trim();
      issues.push({ kind, label: def.label, hint: def.hint, excerpt, index });
      if (m[0].length === 0) re.lastIndex++; // 防御零宽匹配死循环
    }
  }
  issues.sort((a, b) => a.index - b.index);
  return { ok: issues.length === 0, count: issues.length, issues };
}

/** 抛错版本：供推草稿箱等「必须干净才能继续」的关口使用。 */
export function assertClean(html, label = '正文') {
  const result = checkRendered(html);
  if (result.ok) return result;
  const detail = result.issues.slice(0, 5)
    .map(i => `  · ${i.label}：…${i.excerpt}…`)
    .join('\n');
  const more = result.count > 5 ? `\n  · 另有 ${result.count - 5} 处` : '';
  throw new Error(`${label}渲染后仍残留 Markdown 标记（共 ${result.count} 处），已拒绝推送：\n${detail}${more}`);
}

export { KINDS };
