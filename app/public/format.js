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
