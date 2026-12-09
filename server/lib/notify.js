// Уведомления Workspace: одно место для всего, что «случилось» — новое письмо, напоминание, инцидент, вход и т. д.
// Уведомление сохраняется (колокольчик, непрочитанные), сразу летит в открытые вкладки (поток /api/notify/events)
// и пушем на устройства, где разрешены уведомления (Web Push: RFC 8291 + VAPID RFC 8292 — на встроенном crypto).
// Telegram — как раньше (telegram.notify), и всё, что туда уходит, тоже попадает сюда (хук onNotify).
import crypto from 'node:crypto';
import { db, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { onNotify } from './telegram.js';

/** разделы-источники: подписи в настройках и иконки — на фронте */
export const KINDS = ['mail', 'tasks', 'monitor', 'servers', 'security', 'files', 'vpn', 'ai', 'system'];
const LEVELS = new Set(['info', 'ok', 'warn', 'crit']);
const KEEP = 500; // сколько хранить на пользователя
const key = (uid) => (uid == null ? 'owner' : 'u' + uid);

/* ---------- настройки по разделам ---------- */
const DEFAULT_PREFS = () => ({ mods: Object.fromEntries(KINDS.map((k) => [k, { app: true, push: true }])), sound: true });
export function prefs(uid = null) {
  const p = DEFAULT_PREFS(), s = getSetting('notify.prefs:' + key(uid), {}) || {};
  for (const k of KINDS) if (s.mods && s.mods[k]) p.mods[k] = { app: s.mods[k].app !== false, push: s.mods[k].push !== false };
  if (s.sound === false) p.sound = false;
  return p;
}
export function setPrefs(b = {}, uid = null) {
  const p = prefs(uid);
  if (b.mods && typeof b.mods === 'object') for (const k of KINDS) if (b.mods[k]) {
    if (b.mods[k].app !== undefined) p.mods[k].app = !!b.mods[k].app;
    if (b.mods[k].push !== undefined) p.mods[k].push = !!b.mods[k].push;
  }
  if (b.sound !== undefined) p.sound = !!b.sound;
  setSetting('notify.prefs:' + key(uid), p);
  return p;
}

/* ---------- живые вкладки: поток событий ---------- */
const live = new Map(); // key(uid) → Set<res>
function send(uid, ev, data) {
  const set = live.get(key(uid));
  if (!set) return 0;
  const chunk = 'event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of set) if (!res.writableEnded) res.write(chunk);
  return set.size;
}
export function stream(ctx, uid = null) {
  const { res, req } = ctx;
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
  res.write('retry: 3000\nevent: hello\ndata: ' + JSON.stringify(summary(uid)) + '\n\n');
  const k = key(uid);
  if (!live.has(k)) live.set(k, new Set());
  live.get(k).add(res);
  // сердцебиение: прокси (Caddy, мобильные сети) не рвут тихое соединение
  const beat = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 25000);
  const bye = () => { clearInterval(beat); const s = live.get(k); if (s) { s.delete(res); if (!s.size) live.delete(k); } };
  req.on('close', bye); res.on('close', bye);
  return new Promise((resolve) => res.on('close', resolve));
}
export const liveCount = (uid = null) => (live.get(key(uid)) || new Set()).size;

/* ---------- счётчики на разделах (непрочитанные письма, задачи на сегодня…) ---------- */
const badgeFns = new Map(); // раздел → (uid) => число
const badgeCache = new Map(); // key(uid) → { раздел: число }
export function badgeSource(mod, fn) { badgeFns.set(mod, fn); }
export function badges(uid = null) {
  const out = {};
  for (const [m, fn] of badgeFns) { try { const n = fn(uid); if (n) out[m] = n; } catch { /* источник не готов */ } }
  return out;
}
/** пересчитать и, если поменялось, разослать во вкладки */
export function refreshBadges(uid = null) {
  const b = badges(uid), k = key(uid), prev = JSON.stringify(badgeCache.get(k) || {});
  if (JSON.stringify(b) === prev) return b;
  badgeCache.set(k, b);
  send(uid, 'badges', b);
  return b;
}
/** всем, у кого открыты вкладки (владелец и гости) */
export function refreshAllBadges() { for (const k of [...live.keys()]) refreshBadges(k === 'owner' ? null : +k.slice(1)); }

/* ---------- сами уведомления ---------- */
const view = (r) => ({ id: r.id, mod: r.mod, level: r.level, title: r.title, body: r.body, url: r.url, created: r.created, read: !!r.read });
const scope = (uid) => (uid == null ? 'user_id IS NULL' : 'user_id = ' + (+uid));
export function list(uid = null, { limit = 60, before = 0 } = {}) {
  const rows = db.prepare('SELECT * FROM notifications WHERE ' + scope(uid) + (before ? ' AND id < ?' : '') + ' ORDER BY id DESC LIMIT ?').all(...(before ? [+before] : []), Math.min(+limit || 60, 200));
  return rows.map(view);
}
export const unread = (uid = null) => db.prepare('SELECT COUNT(*) n FROM notifications WHERE ' + scope(uid) + ' AND read = 0').get().n;
export function summary(uid = null) { return { unread: unread(uid), badges: badges(uid), prefs: prefs(uid) }; }
export function markRead(uid = null, ids = null) {
  if (Array.isArray(ids) && ids.length) {
    const st = db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND ' + scope(uid));
    for (const id of ids.slice(0, 500)) st.run(+id);
  } else db.prepare('UPDATE notifications SET read = 1 WHERE ' + scope(uid)).run();
  const n = unread(uid);
  send(uid, 'read', { unread: n, ids: ids || 'all' });
  return n;
}
export function clear(uid = null) {
  db.prepare('DELETE FROM notifications WHERE ' + scope(uid)).run();
  send(uid, 'read', { unread: 0, ids: 'all', cleared: true });
}

/**
 * Уведомить. n — { mod, level, title, body, url, user (id гостя; нет — владельцу), silent, tag }
 * Возвращает сохранённое уведомление (или null, если раздел выключен в настройках).
 */
export async function notify(n = {}) {
  const uid = n.user == null ? null : +n.user;
  const mod = KINDS.includes(n.mod) ? n.mod : 'system';
  const p = prefs(uid).mods[mod];
  if (!p.app && !p.push) return null;
  const level = LEVELS.has(n.level) ? n.level : 'info';
  const title = String(n.title || '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Workspace';
  const body = String(n.body || '').trim().slice(0, 1000);
  const url = typeof n.url === 'string' && n.url.startsWith('#/') ? n.url.slice(0, 300) : '';
  // quiet — только в историю, уже прочитанным: без всплывашки, счётчика и пуша (например, свой же вход)
  const quiet = !!n.quiet;
  let item = { id: 0, mod, level, title, body, url, created: Date.now(), read: quiet };
  if (p.app) {
    const id = db.prepare('INSERT INTO notifications (user_id, mod, level, title, body, url, created, read) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(uid, mod, level, title, body, url, item.created, quiet ? 1 : 0).lastInsertRowid;
    item.id = Number(id);
    db.prepare('DELETE FROM notifications WHERE ' + scope(uid) + ' AND id <= ?').run(item.id - KEEP);
    if (!quiet) send(uid, 'n', { ...item, unread: unread(uid), silent: !!n.silent });
  }
  if (p.push && !quiet) await pushAll(uid, { ...item, silent: !!n.silent, tag: n.tag || mod + ':' + (item.id || item.created) }).catch(() => {});
  return item;
}

/** всё, что уходит в Telegram, — и сюда: заголовок — первая строка, текст — остальное (HTML снимаем) */
const plain = (s) => String(s).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
export function fromTelegram(text, opts = {}) {
  if (opts.app === false) return;
  const lines = plain(text).split('\n').map((l) => l.trim());
  const title = lines.shift() || 'Workspace';
  notify({ mod: opts.mod, level: opts.level, url: opts.url, user: opts.user, silent: opts.silent, quiet: opts.quiet, title, body: lines.filter(Boolean).join('\n') }).catch(() => {});
}
onNotify(fromTelegram);

/* ================= Web Push ================= */
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s || ''), 'base64url');
/** ключи VAPID: один раз на сервер */
export function vapid() {
  let v = getSetting('notify.vapid');
  if (!v || !v.pub || !v.priv) {
    const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
    v = { pub: b64u(ec.getPublicKey()), priv: b64u(ec.getPrivateKey()) };
    setSetting('notify.vapid', v);
  }
  return v;
}
function vapidKey(v) {
  const pub = unb64u(v.pub);
  return crypto.createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: v.priv, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
}
function vapidAuth(endpoint) {
  const v = vapid(), aud = new URL(endpoint).origin;
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const sub = config.domain ? 'https://' + config.domain : 'mailto:workspace@localhost';
  const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: vapidKey(v), dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + v.pub;
}
/** шифрование содержимого пуша: aes128gcm (RFC 8188/8291) */
export function encrypt(payload, p256dh, auth) {
  const ua = unb64u(p256dh), secret = unb64u(auth);
  if (ua.length !== 65 || secret.length !== 16) fail(400, 'Неверные ключи подписки');
  const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
  const asPub = ec.getPublicKey(), shared = ec.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21); salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = 65;
  return Buffer.concat([head, asPub, body]);
}
// пуш-службы браузеров: только они (сервер не будет стучаться куда попало по адресу из браузера)
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com|push\.api\.chromium\.org)$/;
export function validEndpoint(u) {
  let url; try { url = new URL(String(u)); } catch { return false; }
  if (config.pushAnyHost) return /^https?:$/.test(url.protocol); // тесты: свой фейковый пуш-сервер
  return url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname);
}
export function subscribe(b = {}, uid = null, ua = '') {
  const s = b.subscription || b;
  const endpoint = String(s.endpoint || ''), k = s.keys || {};
  if (!validEndpoint(endpoint)) fail(400, 'Этот браузер прислал неизвестный адрес пуш-службы');
  if (unb64u(k.p256dh).length !== 65 || unb64u(k.auth).length !== 16) fail(400, 'Неверные ключи подписки');
  const name = String(b.name || '').slice(0, 80) || deviceName(ua);
  db.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, name, created, fails) VALUES (?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name, fails = 0`)
    .run(uid, endpoint, k.p256dh, k.auth, name, Date.now());
  return devices(uid);
}
function deviceName(ua) {
  ua = String(ua || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Устройство';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? os + ' · ' + br : os;
}
export const devices = (uid = null) => db.prepare('SELECT id, name, endpoint, created, last_ok FROM push_subs WHERE ' + scope(uid) + ' ORDER BY id').all()
  .map((d) => ({ id: d.id, name: d.name, created: d.created, lastOk: d.last_ok || null, host: new URL(d.endpoint).hostname, endpoint: d.endpoint }));
export function unsubscribe(b = {}, uid = null) {
  if (b.id) db.prepare('DELETE FROM push_subs WHERE id = ? AND ' + scope(uid)).run(+b.id);
  else if (b.endpoint) db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND ' + scope(uid)).run(String(b.endpoint));
  return devices(uid);
}
async function pushOne(sub, data) {
  const payload = JSON.stringify(data).slice(0, 3000);
  const body = encrypt(payload, sub.p256dh, sub.auth);
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10000);
  try {
    const r = await fetch(sub.endpoint, { method: 'POST', signal: ac.signal, body,
      headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: data.level === 'crit' ? 'high' : 'normal', authorization: vapidAuth(sub.endpoint), topic: String(data.mod || 'ws').replace(/[^a-z0-9]/gi, '').slice(0, 32) || 'ws' } });
    if (r.status === 404 || r.status === 410) { db.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id); return false; } // подписку отозвали
    if (!r.ok) { db.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').run(sub.id); return false; }
    db.prepare('UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?').run(Date.now(), sub.id);
    return true;
  } catch { db.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?').run(sub.id); return false; }
  finally { clearTimeout(t); }
}
async function pushAll(uid, item) {
  const subs = db.prepare('SELECT * FROM push_subs WHERE ' + scope(uid) + ' AND fails < 20').all();
  if (!subs.length) return 0;
  const data = { id: item.id, mod: item.mod, level: item.level, title: item.title, body: item.body.slice(0, 400), url: item.url || '#/', tag: item.tag, silent: !!item.silent, unread: item.id ? unread(uid) : undefined };
  const ok = await Promise.all(subs.map((s) => pushOne(s, data)));
  return ok.filter(Boolean).length;
}

/** проверка: прислать себе тестовое уведомление */
export const test = (uid = null) => notify({ user: uid, mod: 'system', level: 'ok', title: '🔔 Уведомления работают', body: 'Так будут выглядеть новые письма, напоминания и тревоги сервера.', url: '#/settings/notify' });
