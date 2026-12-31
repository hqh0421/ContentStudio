export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

export function fmt(n) {
  if (n == null || n === '') return '未登记';
  const v = Number(n);
  if (!Number.isFinite(v)) return esc(n);
  if (v >= 10000) return (v / 10000).toFixed(1).replace('.0', '') + ' 万';
  return v.toLocaleString('zh-CN');
}

export function pct(n, digits = 1) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toFixed(digits).replace(/\.0$/, '') + '%';
}

export function shortDate(d) {
  if (!d) return '日期未登记';
  return String(d).slice(0, 10).replace(/^2026-/, '');
}

export function fullDate(d) {
  return d ? String(d).slice(0, 10) : '日期未登记';
}

export function statusLabel(s) {
  return ({ published: '已发布', draft: '草稿', scheduled: '待发布', archived: '已下架' })[s] || s;
}

export function statusTone(s) {
  return ({ published: 'b-green', draft: 'b-neutral', scheduled: 'b-amber', archived: 'b-rose' })[s] || 'b-neutral';
}

export function platformLabel(p) {
  return p === 'xiaohongshu' ? '小红书' : '公众号';
}

function mdInline(s) {
  const codes = [];
  let out = esc(s).replace(/`([^`]+)`/g, (_, c) => {
    const i = codes.length;
    codes.push(`<code class="md-code">${c}</code>`);
    return `\u0000C${i}\u0000`;
  });
  out = out
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return out.replace(/\u0000C(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

/** 轻量安全的 Markdown 渲染器（先转义 HTML，零外部依赖，适合脚本/发布包预览） */
export function renderMd(src) {
  const text = String(src || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return '';
  const lines = text.split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    // 代码块
    if (/^```/.test(trimmed)) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { code.push(lines[i]); i++; }
      i++;
      html.push(`<pre class="md-pre"><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }

    // 分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr class="md-hr">');
      i++; continue;
    }

    // 标题
    const hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hm) {
      const lvl = Math.min(4, hm[1].length);
      html.push(`<h${lvl} class="md-h${lvl}">${mdInline(hm[2])}</h${lvl}>`);
      i++; continue;
    }

    // 引用块（合并连续 > 行）
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const qBody = qLines.map(q => q ? mdInline(q) : '<span class="md-q-gap"></span>').join('<br>');
      html.push(`<blockquote class="md-quote">${qBody}</blockquote>`);
      continue;
    }

    // 表格
    if (trimmed.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(lines[i + 1].trim())) {
      const splitRow = r => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const head = splitRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      html.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head.map(c => `<th>${mdInline(c)}</th>`).join('')}</tr></thead>` +
        `<tbody>${bodyRows.map(r => `<tr>${r.map(c => `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      );
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${mdInline(lines[i].trim().replace(/^[-*+]\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ul class="md-ul">${items.join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${mdInline(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ol class="md-ol">${items.join('')}</ol>`);
      continue;
    }

    // 普通段落
    const pLines = [];
    while (
      i < lines.length && lines[i].trim() &&
      !/^(```|#{1,4}\s+|>\s?|[-*+]\s+|\d+\.\s+|-{3,}|\*{3,}|_{3,})/.test(lines[i].trim())
    ) {
      pLines.push(mdInline(lines[i].trim()));
      i++;
    }
    html.push(`<p class="md-p">${pLines.join('<br>')}</p>`);
  }

  return html.join('');
}
