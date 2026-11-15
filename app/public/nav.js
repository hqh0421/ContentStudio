export function go(path) {
  const target = '#' + (path.startsWith('/') ? path : '/' + path);
  if (location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  location.hash = target;
}

export function route() {
  const raw = location.hash.replace(/^#\/?/, '') || 'overview';
  const [name, query = ''] = raw.split('?');
  return { name: name || 'overview', params: new URLSearchParams(query) };
}
