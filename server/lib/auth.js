// Вход: пароль (scrypt), обязательная 2FA (TOTP), коды восстановления, сессии, защита от подбора.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, logEvent } from './db.js';
import { config } from './config.js';

/* ---------- пароль ---------- */
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}
export function checkPassword(pw, stored) {
  try {
    const [algo, N, r, p, salt, hash] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const want = Buffer.from(hash, 'base64');
    const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
    return crypto.timingSafeEqual(want, got);
  } catch { return false; }
}
export function passwordProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 12) return 'Пароль — минимум 12 символов';
  if (pw.length > 256) return 'Слишком длинный пароль';
  if (new Set(pw).size < 5) return 'Слишком простой пароль';
  return null;
}

/* ---------- TOTP (RFC 6238) ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function unbase32(s) {
  s = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of s) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1e6;
  return String(code).padStart(6, '0');
}
export const newTotpSecret = () => base32(crypto.randomBytes(20));
/** Код подходит? Возвращает номер шага или 0. Окно ±1 шаг (30 с) */
export function checkTotp(secret, code, last = 0) {
  code = String(code || '').replace(/\D/g, '');
  if (code.length !== 6) return 0;
  const step = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) {
    const c = step + d;
    if (c <= last) continue; // один и тот же код дважды не принимаем
    if (crypto.timingSafeEqual(Buffer.from(hotp(secret, c)), Buffer.from(code))) return c;
  }
  return 0;
}
export function totpUri(secret, username, issuer) {
  return 'otpauth://totp/' + encodeURIComponent(issuer + ':' + username) + '?secret=' + secret + '&issuer=' + encodeURIComponent(issuer) + '&algorithm=SHA1&digits=6&period=30';
}

/* ---------- коды восстановления ---------- */
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export function newRecoveryCodes() {
  const codes = Array.from({ length: 10 }, () => { const s = base32(crypto.randomBytes(8)).slice(0, 10).toLowerCase(); return s.slice(0, 5) + '-' + s.slice(5); });
  return { codes, stored: JSON.stringify(codes.map((c) => sha(c))) };
}
export function useRecoveryCode(user, code) {
  const norm = String(code || '').toLowerCase().replace(/[^a-z2-7]/g, '');
  if (norm.length !== 10) return false;
  const want = sha(norm.slice(0, 5) + '-' + norm.slice(5));
  const list = JSON.parse(user.recovery || '[]');
  const i = list.indexOf(want);
  if (i < 0) return false;
  list.splice(i, 1);
  db.prepare('UPDATE users SET recovery = ? WHERE id = ?').run(JSON.stringify(list), user.id);
  return true;
}

/* ---------- сессии ---------- */
const DAY = 864e5;
export function createSession(userId, ip, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, created, seen, expires, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sha(token), userId, now, now, now + config.sessionMaxDays * DAY, ip, String(ua || '').slice(0, 300));
  return token;
}
export function sessionFromToken(token) {
  if (!token || token.length > 100) return null;
  const s = db.prepare('SELECT s.*, u.username, u.role, u.disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(sha(token));
  if (!s) return null;
  if (s.disabled) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
  const now = Date.now();
  if (s.expires < now || s.seen < now - config.sessionIdleDays * DAY) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
  if (now - s.seen > 60e3) db.prepare('UPDATE sessions SET seen = ? WHERE id = ?').run(now, s.id);
  return s;
}
export const dropSession = (id) => db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
export const cookieName = () => (config.secureCookies ? '__Host-ws' : 'ws');
export function sessionCookie(token, maxAgeSec) {
  return [cookieName() + '=' + token, 'Path=/', 'HttpOnly', 'SameSite=Strict', config.secureCookies && 'Secure', 'Max-Age=' + maxAgeSec].filter(Boolean).join('; ');
}

/* ---------- защита от подбора ---------- */
const fails = new Map(); // ключ → [время неудач]
const WINDOW = 15 * 60e3, LIMIT = 8;
export function throttled(key) {
  const now = Date.now();
  const list = (fails.get(key) || []).filter((t) => t > now - WINDOW);
  fails.set(key, list);
  if (list.length >= LIMIT) return Math.ceil((list[0] + WINDOW - now) / 1000);
  return 0;
}
export function noteFail(key) { const l = fails.get(key) || []; l.push(Date.now()); fails.set(key, l); }
export function clearFails(key) { fails.delete(key); }
setInterval(() => { const now = Date.now(); for (const [k, l] of fails) if (!l.some((t) => t > now - WINDOW)) fails.delete(k); }, 5 * 60e3).unref();

/* ---------- одноразовые билеты (второй шаг входа, установка) ---------- */
const tickets = new Map();
// у билета есть вид (login, setup, invite): билет одного шага нельзя подсунуть в другой
export function newTicket(kind, data, ttlMs = 5 * 60e3) {
  const id = crypto.randomBytes(24).toString('base64url');
  tickets.set(id, { kind, data, until: Date.now() + ttlMs, tries: 0 });
  return id;
}
export function getTicket(id, kind) {
  if (typeof id !== 'string') return null;
  const t = tickets.get(id);
  if (!t || t.until < Date.now()) { tickets.delete(id); return null; }
  return t.kind === kind ? t : null;
}
export const dropTicket = (id) => tickets.delete(id);
setInterval(() => { const now = Date.now(); for (const [k, t] of tickets) if (t.until < now) tickets.delete(k); }, 60e3).unref();

/* ---------- первый запуск: токен установки ---------- */
export const hasOwner = () => !!db.prepare("SELECT 1 FROM users WHERE role = 'owner' LIMIT 1").get();
const tokenFile = path.join(config.dataDir, 'setup-token');
export function setupToken() {
  if (hasOwner()) { try { fs.unlinkSync(tokenFile); } catch { /* нет файла */ } return null; }
  try { return fs.readFileSync(tokenFile, 'utf8').trim(); } catch { /* создадим */ }
  const t = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(tokenFile, t + '\n', { mode: 0o600 });
  return t;
}
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export { logEvent };
