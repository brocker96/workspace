// SQLite из коробки Node (node:sqlite) — без нативных зависимостей.
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

const file = path.join(config.dataDir, 'workspace.sqlite');
export const db = new DatabaseSync(file);
try { fs.chmodSync(file, 0o600); } catch { /* не страшно */ }
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     username TEXT NOT NULL UNIQUE COLLATE NOCASE,
     pass TEXT NOT NULL,
     totp_secret TEXT,
     totp_last INTEGER DEFAULT 0,
     recovery TEXT DEFAULT '[]',
     created INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created INTEGER NOT NULL,
     seen INTEGER NOT NULL,
     expires INTEGER NOT NULL,
     ip TEXT, ua TEXT
   );
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     ts INTEGER NOT NULL,
     kind TEXT NOT NULL,
     ok INTEGER NOT NULL DEFAULT 1,
     ip TEXT, ua TEXT, detail TEXT
   );
   CREATE INDEX events_ts ON events(ts);
   CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);`,
];

db.exec('CREATE TABLE IF NOT EXISTS _migrations (n INTEGER PRIMARY KEY, ts INTEGER)');
const done = new Set(db.prepare('SELECT n FROM _migrations').all().map((r) => r.n));
MIGRATIONS.forEach((sql, i) => {
  if (done.has(i)) return;
  db.exec('BEGIN');
  try { db.exec(sql); db.prepare('INSERT INTO _migrations (n, ts) VALUES (?, ?)').run(i, Date.now()); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
});

export function getSetting(k, d = null) {
  const r = db.prepare('SELECT v FROM settings WHERE k = ?').get(k);
  if (!r) return d;
  try { return JSON.parse(r.v); } catch { return d; }
}
export function setSetting(k, v) {
  db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
}
export function logEvent(kind, { ok = true, ip = null, ua = null, detail = null } = {}) {
  db.prepare('INSERT INTO events (ts, kind, ok, ip, ua, detail) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), kind, ok ? 1 : 0, ip, ua, detail == null ? null : String(detail).slice(0, 500));
  // журнал не растёт бесконечно
  db.prepare('DELETE FROM events WHERE ts < ?').run(Date.now() - 180 * 864e5);
}
