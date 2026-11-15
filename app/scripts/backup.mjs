import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8787';
const AUTH_USER = process.env.AUTH_USER || 'admin';
const AUTH_PASS = process.env.AUTH_PASS || '';

async function onlineBackup() {
  const headers = {};
  if (AUTH_PASS) headers.Authorization = 'Basic ' + Buffer.from(`${AUTH_USER}:${AUTH_PASS}`).toString('base64');
  const res = await fetch(BASE + '/api/admin/backup', { method: 'POST', headers });
  if (!res.ok) throw new Error(`online backup failed: ${res.status} ${await res.text()}`);
  return res.json();
}

function offlineBackup() {
  const DB = path.join(DATA_DIR, 'contentstudio.db');
  const MEDIA = path.join(DATA_DIR, 'media');
  const BACKUPS = path.join(DATA_DIR, 'backups');
  const keep = Number(process.env.BACKUP_KEEP || 7);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.mkdirSync(BACKUPS, { recursive: true });
  const dir = path.join(BACKUPS, stamp);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB)) throw new Error('数据库不存在：' + DB);
  const db = new DatabaseSync(DB);
  db.exec(`VACUUM INTO '${path.join(dir, 'contentstudio.db').replace(/'/g, "''")}'`);
  db.close();
  if (fs.existsSync(MEDIA)) fs.cpSync(MEDIA, path.join(dir, 'media'), { recursive: true });
  const all = fs.readdirSync(BACKUPS).filter(name => fs.statSync(path.join(BACKUPS, name)).isDirectory()).sort();
  for (const name of all.slice(0, Math.max(0, all.length - keep))) {
    fs.rmSync(path.join(BACKUPS, name), { recursive: true, force: true });
  }
  return { ok: true, path: dir, offline: true };
}

try {
  const result = await onlineBackup();
  console.log(`backup ok（在线）: ${result.path}`);
  console.log(`kept ${result.kept} backups`);
} catch (err) {
  console.log(`online backup unavailable (${err.message}); falling back to offline`);
  const result = offlineBackup();
  console.log(`backup ok（离线）: ${result.path}`);
}
