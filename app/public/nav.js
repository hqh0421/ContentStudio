export function go(path) {
  const target = '#' + (path.startsWith('/') ? path : '/' + path);
  if (location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    return;
  }
  location.hash = target;
}

export function route() {
  // 默认进对话：大脑是统一入口（module-plan C1「打开就是一段对话」）；0.4.41 之前默认落在总览
  const raw = location.hash.replace(/^#\/?/, '') || 'chat';
  const [name, query = ''] = raw.split('?');
  return { name: name || 'chat', params: new URLSearchParams(query) };
}
