import fs from 'node:fs';
import path from 'node:path';
/** Native actions are desktop-only, never a human-consent or CLI sandbox proof. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
export function nativeBindHost(env = process.env) {
  // Container publishing remains controlled by the explicit Docker port mapping.
  // A desktop launcher never inherits that mode from an ambient environment.
  return env.CS_IN_DOCKER === '1' && env.CS_DESKTOP_LOCAL_ONLY !== '1' ? '0.0.0.0' : '127.0.0.1';
}
export function isDesktopHttpRequest(req, strictJson = false) {
  try {
    if (!LOOPBACK.has(req.socket?.remoteAddress)) return false;
    const raw = req.headers?.host;
    if (typeof raw !== 'string' || !raw || /[\s/@?#\\]/.test(raw)) return false;
    const host = new URL('http://' + raw);
    if (!HOSTS.has(host.hostname) || host.username || host.password || host.pathname !== '/') return false;
    if (req.socket?.localPort && Number(host.port || 80) !== req.socket.localPort) return false;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== host.origin) return false;
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && !['same-origin','none'].includes(site)) return false;
    // Browser mutations must have exact origin. Non-browser callers on the same
    // OS account may forge headers, so this is NOT a trusted native approval.
    if (!['GET','HEAD'].includes(req.method)) {
      if (origin !== host.origin) return false;
      if (strictJson && req.method !== 'DELETE' && !req.is('application/json')) return false;
    }
    return true;
  } catch { return false; }
}

/** The submitted workspace is never an authority grant. Only the configured
 * existing local workspace is accepted; no implicit fallback to process.cwd.
 * This checks the selected directory, not the CLI's OS filesystem rights. */
export function isLocalNativeRequest(req) { return isDesktopHttpRequest(req, true); }
export function resolveLocalRunnerWorkspace(configured, requested = '') {
  const absolute = value => typeof value === 'string' && path.isAbsolute(value) &&
    !value.includes('\0') && (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(value));
  const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  const reject = () => { const err = Error('请在 ContentStudio 设置中选择已存在的本地工作目录'); err.status = 400; return err; };
  try {
    if (!absolute(configured) || (requested !== '' && (!absolute(requested) || normalize(requested) !== normalize(configured)))) throw reject();
    const real = fs.realpathSync.native(configured);
    if (normalize(real) !== normalize(configured) || !fs.statSync(real).isDirectory()) throw reject();
    return real;
  } catch { throw reject(); }
}
