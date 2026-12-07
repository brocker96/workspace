// Гости: отдельные аккаунты (свой пароль и 2FA) с доступом только к выданным серверам — как субпользователи в Pterodactyl.
// Права на сервер: console — консоль и команды, power — запуск/стоп/перезапуск, files — файлы, плагины и настройки игры,
// db — вкладка «Базы» (базы, пользователи, копии). Смотреть статус может любой гость с доступом к серверу.
// Всё, чего нет в белом списке ниже, гостю запрещено — новые разделы закрыты по умолчанию.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { db } from './db.js';
import { fail } from './http.js';
import * as F from './files.js';

export const PERMS = ['console', 'power', 'files', 'db'];
export const isGuest = (u) => !!(u && u.role === 'guest');

/** права гостя: Map(serverId → Set(perms)) */
export function accessOf(userId) {
  const m = new Map();
  for (const r of db.prepare('SELECT server_id, perms FROM server_access WHERE user_id = ?').all(userId)) {
    let p = []; try { p = JSON.parse(r.perms); } catch { /* */ }
    m.set(r.server_id, new Set(p.filter((x) => PERMS.includes(x))));
  }
  return m;
}
/** может ли пользователь perm на сервере id (владелец — всё; perm=null — просто видеть) */
export function can(user, id, perm = null) {
  if (!user) return false;
  if (!isGuest(user)) return true;
  const set = accessOf(user.user_id).get(+id);
  return !!set && (!perm || set.has(perm));
}
export function need(user, id, perm = null) {
  if (can(user, id, perm)) return;
  if (!can(user, id)) fail(404, 'Нет такого сервера');
  fail(403, 'Нет прав: ' + ({ console: 'консоль', power: 'запуск и остановка', files: 'файлы', db: 'базы данных' }[perm] || perm), 'forbidden');
}

/* ---------- файлы: только внутри папок своих серверов (и без обхода через симлинки) ---------- */
function fileRoots(user) {
  const out = [];
  for (const [sid, set] of accessOf(user.user_id)) {
    if (!set.has('files')) continue;
    const s = db.prepare('SELECT dir FROM servers WHERE id = ?').get(sid);
    if (s) out.push(F.norm(s.dir));
  }
  return out;
}
/** реальный путь самого глубокого существующего предка */
async function realExisting(abs) {
  for (let p = abs; ; p = path.dirname(p)) {
    try { return { real: await fsp.realpath(p), rest: path.relative(p, abs) }; } catch { if (p === path.dirname(p)) throw new Error('нет пути'); }
  }
}
async function inside(user, p, { notRoot = false } = {}) {
  const n = F.norm(p);
  for (const d of fileRoots(user)) {
    if (n !== d && !n.startsWith(d + '/')) continue;
    if (notRoot && n === d) fail(403, 'Папку сервера целиком трогать нельзя', 'forbidden');
    let rootReal;
    try { rootReal = fs.realpathSync(path.join(F.ROOT, ...F.parts(d))); } catch { continue; }
    try {
      const { real } = await realExisting(path.join(F.ROOT, ...F.parts(n)));
      if (real === rootReal || real.startsWith(rootReal + path.sep)) return;
    } catch { /* */ }
    fail(403, 'Путь ведёт за пределы папки сервера', 'forbidden');
  }
  fail(403, 'Нет доступа к этой папке', 'forbidden');
}

/* ---------- белый список для гостей ---------- */
const own = ['GET /api/state', 'POST /api/logout', 'GET /api/me/sessions', 'DELETE /api/me/sessions/:id', 'POST /api/me/sessions/others', 'POST /api/me/password', 'POST /api/me/recovery'];
const SRV = {
  'GET /api/servers': null, 'GET /api/servers/:id': 'view',
  'POST /api/servers/:id/start': 'power', 'POST /api/servers/:id/stop': 'power', 'POST /api/servers/:id/restart': 'power', 'POST /api/servers/:id/kill': 'power',
  'POST /api/servers/:id/command': 'console',
  'GET /api/servers/:id/properties': 'files', 'PUT /api/servers/:id/properties': 'files', 'POST /api/servers/:id/eula': 'files',
  'GET /api/servers/:id/plugins': 'files', 'POST /api/servers/:id/plugins/toggle': 'files',
  'GET /api/servers/:id/db': 'db', 'POST /api/servers/:id/db/databases': 'db', 'DELETE /api/servers/:id/db/databases/:name': 'db',
  'POST /api/servers/:id/db/users': 'db', 'DELETE /api/servers/:id/db/users/:name': 'db', 'POST /api/servers/:id/db/password': 'db',
  'POST /api/servers/:id/db/backup': 'db', 'POST /api/servers/:id/db/restore': 'db',
};
const FILES = new Set(['GET /api/files/list', 'GET /api/files/raw', 'GET /api/files/zip', 'PUT /api/files/upload', 'POST /api/files/mkdir', 'POST /api/files/rename',
  'POST /api/files/move', 'POST /api/files/delete', 'GET /api/files/text', 'PUT /api/files/text']);

// VPN: гость видит и заводит только свои устройства (проверяет routes/vpn.js), и только если владелец выдал VPN
const VPN = new Set(['GET /api/vpn', 'GET /api/vpn/stats', 'POST /api/vpn/devices', 'GET /api/vpn/devices/:id', 'PUT /api/vpn/devices/:id',
  'POST /api/vpn/devices/:id/rotate', 'DELETE /api/vpn/devices/:id']);
// Почта: только веб-почта и только ящики, которые владелец отдал гостю (проверяет routes/mail.js)
const MAIL = new Set(['GET /api/mail/web', 'GET /api/mail/web/:box/folders', 'GET /api/mail/web/:box/messages', 'GET /api/mail/web/:box/message/:uid',
  'GET /api/mail/web/:box/html/:uid', 'GET /api/mail/web/:box/att/:uid/:i', 'GET /api/mail/web/:box/raw/:uid', 'POST /api/mail/web/:box/flags',
  'POST /api/mail/web/:box/move', 'POST /api/mail/web/:box/spam', 'POST /api/mail/web/:box/password', 'POST /api/mail/web/:box/delete',
  'POST /api/mail/web/:box/send', 'POST /api/mail/web/:box/draft', 'GET /api/mail/web/:box/draft/:uid']);
export const guestMail = (userId) => db.prepare('SELECT COUNT(*) n FROM mailboxes WHERE user_id = ?').get(userId).n;
export const guestVpn = (userId) => (db.prepare('SELECT vpn_max FROM users WHERE id = ?').get(userId) || {}).vpn_max || 0;

/** проверка запроса гостя; route — шаблон маршрута ('GET /api/servers/:id') */
export async function guard(ctx, route) {
  if (!isGuest(ctx.user)) return;
  if (own.includes(route)) return;
  if (VPN.has(route)) { if (!guestVpn(ctx.user.user_id)) fail(403, 'Владелец не выдал тебе VPN', 'forbidden'); return; }
  if (MAIL.has(route)) { if (!guestMail(ctx.user.user_id)) fail(403, 'Владелец не выдал тебе почту', 'forbidden'); return; }
  if (route in SRV) {
    const perm = SRV[route];
    if (perm) need(ctx.user, ctx.params.id, perm === 'view' ? null : perm);
    return;
  }
  if (FILES.has(route)) {
    const q = ctx.query, b = ctx.body || {};
    if ((q.get('src') && q.get('src') !== 'local') || (b.src && b.src !== 'local') || (b.to != null && b.to !== 'local')) fail(403, 'Гостю доступно только хранилище этого сервера', 'forbidden');
    const write = route !== 'GET /api/files/list' && !route.startsWith('GET ');
    const checks = [];
    if (q.get('path') != null) checks.push([q.get('path'), false]);
    for (const p of q.getAll('p')) checks.push([p, false]);
    if (b.path != null) checks.push([b.path, route === 'POST /api/files/rename']);
    if (Array.isArray(b.paths)) for (const p of b.paths) checks.push([p, route !== 'POST /api/files/move' || !b.copy]);
    if (b.dest != null) checks.push([b.dest, false]);
    if (route === 'POST /api/files/mkdir' && b.path == null) checks.push(['/', false]);
    if (route === 'POST /api/files/move' && b.dest == null) checks.push(['/', false]);
    if (!checks.length) fail(403, 'Нет доступа', 'forbidden');
    for (const [p, notRoot] of checks) await inside(ctx.user, p, { notRoot: notRoot && write });
    return;
  }
  fail(403, 'Гостю это недоступно', 'forbidden');
}
/** WebSocket консоли сервера */
export const guestConsole = (user, id) => can(user, id, 'console');

/* ---------- управление гостями (только владелец) ---------- */
export function setAccess(userId, map) {
  const ins = db.prepare('INSERT INTO server_access (user_id, server_id, perms) VALUES (?, ?, ?)');
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM server_access WHERE user_id = ?').run(userId);
    for (const [sid, perms] of Object.entries(map || {})) {
      if (!db.prepare('SELECT 1 FROM servers WHERE id = ?').get(+sid)) continue;
      const list = [...new Set((Array.isArray(perms) ? perms : []).filter((x) => PERMS.includes(x)))];
      ins.run(userId, +sid, JSON.stringify(list));
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function accessJson(userId) { const o = {}; for (const [k, v] of accessOf(userId)) o[k] = [...v]; return o; }
