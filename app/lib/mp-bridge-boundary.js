import { timingSafeEqual } from 'node:crypto';

export function validBridgeToken(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/i.test(token);
}

export function bridgeConfig(env = process.env) {
  const token = env.MP_BRIDGE_TOKEN;
  if (!validBridgeToken(token)) throw new Error('MP_BRIDGE_TOKEN must be a randomly generated 32-byte hex value');
  const desktop = env.CS_DESKTOP_LOCAL_ONLY === '1';
  const port = Number(env.MP_BRIDGE_PORT || 19826);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid MP_BRIDGE_PORT');
  const bindHost = desktop ? '127.0.0.1' : (env.MP_BRIDGE_BIND_HOST || '127.0.0.1');
  if (!/^(?:127\.0\.0\.1|0\.0\.0\.0|(?:\d{1,3}\.){3}\d{1,3})$/.test(bindHost))
    throw new Error('MP_BRIDGE_BIND_HOST must be an explicit IPv4 address');
  const localOnly = bindHost === '127.0.0.1';
  const hosts = new Set(['127.0.0.1', 'localhost']);
  if (!localOnly) {
    const extra = String(env.MP_BRIDGE_ALLOWED_HOST || '').toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(extra)) throw new Error('Non-loopback bridge requires MP_BRIDGE_ALLOWED_HOST');
    hosts.add(extra);
  }
  return { token, port, bindHost, localOnly, hosts };
}

export function bridgeRequestStatus(req, cfg) {
  const raw = req.rawHeaders || [];
  const count = k => raw.filter((v, i) => i % 2 === 0 && v.toLowerCase() === k).length;
  if (count('host') !== 1 || count('x-bridge-token') > 1) return 400;
  if (cfg.localOnly && !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) return 403;
  const host = String(req.headers.host || '').toLowerCase();
  if (![...cfg.hosts].some(h => host === h + ':' + cfg.port || (cfg.port === 80 && host === h))) return 403;
  if (Object.keys(req.headers).some(h => h === 'origin' || (h.startsWith('sec-fetch-') && h !== 'sec-fetch-mode') || h === 'forwarded' || h.startsWith('x-forwarded-'))) return 403;
  if (!String(req.url || '').startsWith('/') || String(req.url || '').startsWith('//')) return 400;
  const token = req.headers['x-bridge-token'];
  if (!validBridgeToken(token) || !timingSafeEqual(Buffer.from(token), Buffer.from(cfg.token))) return 401;
  if (req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) return 415;
  return 200;
}
