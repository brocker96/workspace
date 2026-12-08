// Гости: отдельные аккаунты (свой пароль и 2FA) с доступом только к выданным серверам — как субпользователи в Pterodactyl.
// Права на сервер: console — консоль и команды, power — запуск/стоп/перезапуск, files — файлы, плагины и настройки игры,
// db — вкладка «Базы» (базы, пользователи, копии). Смотреть статус может любой гость с доступом к серверу.
// Конструктор аккаунтов: владелец включает гостю разделы и действия в них (users.perms = { раздел: [действия] }).
// Всё, чего нет в белом списке ниже, гостю запрещено — новые разделы закрыты по умолчанию. Управление аккаунтами,
// безопасность владельца, Telegram, шлюз доступа и настройки ИИ — только владельцу, всегда.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { db } from './db.js';
import { fail } from './http.js';
import * as F from './files.js';

export const PERMS = ['console', 'power', 'files', 'db'];
export const isGuest = (u) => !!(u && u.role === 'guest');

/** разделы и действия, которые можно выдать гостю (порядок — как в меню) */
export const MODULES = {
  home: { label: 'Главная', acts: { view: 'Смотреть сводку сервера' } },
  monitor: { label: 'Мониторинг', acts: { view: 'Смотреть графики, проверки, инциденты', manage: 'Менять проверки, правила, тишину' } },
  ai: { label: 'SpryzenAI', acts: { chat: 'Свои чаты — без действий в разделах и без твоей памяти (ключи твои)' } },
  notes: { label: 'Заметки', acts: { view: 'Читать', edit: 'Создавать, менять, удалять' } },
  tasks: { label: 'Задачи', acts: { view: 'Смотреть', edit: 'Создавать, менять, удалять' } },
  finance: { label: 'Финансы', acts: { view: 'Смотреть конверты и цель', edit: 'Пополнять, брать, менять конверты' } },
  learn: { label: 'Учёба', acts: { view: 'Смотреть', edit: 'Заниматься, добавлять, менять' } },
  vault: { label: 'Пароли', acts: { view: 'Открывать (нужен мастер-пароль)', edit: 'Менять записи' } },
  files: { label: 'Файлы', acts: { view: 'Смотреть и скачивать всё хранилище', edit: 'Загружать, менять, удалять, публичные ссылки', hosts: 'SFTP-подключения к другим серверам' } },
  code: { label: 'Код', acts: { view: 'Смотреть проекты', edit: 'Менять файлы, создавать проекты', git: 'Git: коммит, pull, push', run: 'Сборка и запуск' } },
  terminal: { label: 'Терминал', acts: { use: 'SSH-терминал к сохранённым хостам' } },
  servers: { label: 'Серверы', acts: { view: 'Видеть все серверы', console: 'Консоль', power: 'Запуск и остановка', files: 'Файлы и плагины', db: 'Базы данных', manage: 'Создавать, удалять, настраивать, порты' } },
  vpn: { label: 'VPN', acts: { admin: 'Управлять всем VPN: все устройства, узлы, правила' } },
  mail: { label: 'Почта', acts: { admin: 'Управлять почтой: домены, все ящики и письма' } },
};
/** права гостя по разделам: { раздел: Set(действия) } (владельцу не нужно — ему можно всё) */
export function permsOf(userId) {
  let p = {}; try { p = JSON.parse((db.prepare('SELECT perms FROM users WHERE id = ?').get(userId) || {}).perms || '{}'); } catch { /* */ }
  const out = {};
  for (const [m, acts] of Object.entries(p && typeof p === 'object' ? p : {})) {
    if (!MODULES[m] || !Array.isArray(acts)) continue;
    const set = new Set(acts.filter((a) => MODULES[m].acts[a]));
    if (set.size) out[m] = set;
  }
  return out;
}
/** есть ли у пользователя действие act в разделе mod (владелец — всё) */
export function has(user, mod, act) {
  if (!user) return false;
  if (!isGuest(user)) return true;
  const p = permsOf(user.user_id ?? user.id);
  return !!(p[mod] && p[mod].has(act));
}
/** гость без права act в разделе — его надо ограничивать «своим» (свои устройства, ящики, серверы) */
export const scoped = (user, mod, act) => isGuest(user) && !has(user, mod, act);
export function permsJson(userId) { const o = {}; for (const [k, v] of Object.entries(permsOf(userId))) o[k] = [...v]; return o; }
export function setPerms(userId, obj) {
  const clean = {};
  for (const [m, acts] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
    if (!MODULES[m] || !Array.isArray(acts)) continue;
    const list = [...new Set(acts.filter((a) => typeof a === 'string' && MODULES[m].acts[a]))];
    if (list.length) clean[m] = list;
  }
  db.prepare('UPDATE users SET perms = ? WHERE id = ?').run(JSON.stringify(clean), userId);
  return clean;
}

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
  // право на раздел «Серверы» действует на все серверы сразу (любое право — значит и видеть)
  const mod = permsOf(user.user_id).servers;
  if (mod && (!perm || mod.has(perm)) && db.prepare('SELECT 1 FROM servers WHERE id = ?').get(+id)) return true;
  const set = accessOf(user.user_id).get(+id);
  return !!set && (!perm || set.has(perm));
}
/** все права гостя на сервер id: выданные на раздел целиком плюс на этот сервер */
export function serverPerms(user, id) {
  const out = new Set(accessOf(user.user_id).get(+id) || []);
  for (const a of permsOf(user.user_id).servers || []) if (PERMS.includes(a)) out.add(a);
  return out;
}
/** видит ли гость сервер в списке */
export const seesServer = (user, id) => !isGuest(user) || !!permsOf(user.user_id).servers || accessOf(user.user_id).has(+id);
export function need(user, id, perm = null) {
  if (can(user, id, perm)) return;
  if (!can(user, id)) fail(404, 'Нет такого сервера');
  fail(403, 'Нет прав: ' + ({ console: 'консоль', power: 'запуск и остановка', files: 'файлы', db: 'базы данных' }[perm] || perm), 'forbidden');
}

/* ---------- файлы: только внутри папок своих серверов (и без обхода через симлинки) ---------- */
function fileRoots(user) {
  const out = [];
  if (isGuest(user) && has(user, 'servers', 'files')) return db.prepare('SELECT dir FROM servers').all().map((s) => F.norm(s.dir));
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

/** какое право нужно на маршрут раздела: [[раздел, действие], …] — хватит любого; null — только владельцу; undefined — не раздел */
function needFor(route) {
  const sp = route.indexOf(' '), m = route.slice(0, sp), p = route.slice(sp + 1), get = m === 'GET';
  const under = (pre) => p === pre || p.startsWith(pre + '/');
  if (p === '/api/system') return [['home', 'view'], ['monitor', 'view']];
  if (under('/api/monitor')) return [['monitor', get ? 'view' : 'manage']];
  if (under('/api/notes')) return [['notes', get ? 'view' : 'edit']];
  if (under('/api/tasks')) return [['tasks', get ? 'view' : 'edit']];
  if (under('/api/finance')) return [['finance', get || p === '/api/finance/rates' ? 'view' : 'edit']];
  if (under('/api/learn')) return [['learn', get ? 'view' : 'edit']];
  if (under('/api/vault')) return [['vault', get || p === '/api/vault/event' ? 'view' : 'edit']];
  if (under('/api/term')) return [['terminal', 'use']];
  if (under('/api/code')) {
    if (under('/api/code/git')) return [['code', get ? 'view' : 'git']];
    if (p === '/api/code/run' || under('/api/code/jobs')) return [['code', get ? 'view' : 'run']];
    return [['code', get ? 'view' : 'edit']];
  }
  if (under('/api/ai')) return route === 'GET /api/ai/settings' || under('/api/ai/chats') || p === '/api/ai/quick' ? [['ai', 'chat']] : null;
  return undefined;
}
/** права гостя на файлы: свои (раздел «Файлы») плюс то, что нужно «Коду» — он работает через хранилище */
function filePerms(user) {
  const p = permsOf(user.user_id), f = new Set(p.files || []);
  if (p.code && p.code.has('view')) f.add('view');
  if (p.code && p.code.has('edit')) { f.add('view'); f.add('edit'); }
  if (f.has('edit')) f.add('view');
  return f;
}
const remoteSrc = (ctx) => {
  const q = ctx.query, b = ctx.body || {};
  return (q.get('src') && q.get('src') !== 'local') || (b.src && b.src !== 'local') || (b.to != null && b.to !== 'local');
};

/** проверка запроса гостя; route — шаблон маршрута ('GET /api/servers/:id') */
export async function guard(ctx, route) {
  if (!isGuest(ctx.user)) return;
  if (own.includes(route)) return;
  const u = ctx.user;
  if (route === 'GET /api/prefs') return;
  // уведомления у каждого свои (notify.js разделяет по пользователю)
  if (route.split(' ')[1].startsWith('/api/notify')) return;
  if (VPN.has(route)) { if (!has(u, 'vpn', 'admin') && !guestVpn(u.user_id)) fail(403, 'Владелец не выдал тебе VPN', 'forbidden'); return; }
  if (route.startsWith('GET /api/vpn') || route.split(' ')[1].startsWith('/api/vpn')) { if (has(u, 'vpn', 'admin')) return; fail(403, 'Нет прав: управление VPN', 'forbidden'); }
  if (MAIL.has(route)) { if (!has(u, 'mail', 'admin') && !guestMail(u.user_id)) fail(403, 'Владелец не выдал тебе почту', 'forbidden'); return; }
  if (route.split(' ')[1].startsWith('/api/mail')) { if (has(u, 'mail', 'admin')) return; fail(403, 'Нет прав: управление почтой', 'forbidden'); }
  if (route in SRV) {
    const perm = SRV[route];
    if (route === 'GET /api/servers' && !permsOf(u.user_id).servers && !accessOf(u.user_id).size) fail(403, 'Нет прав: серверы', 'forbidden');
    if (perm) need(u, ctx.params.id, perm === 'view' ? null : perm);
    return;
  }
  if (route.split(' ')[1].startsWith('/api/servers')) { if (has(u, 'servers', 'manage')) return; fail(403, 'Нет прав: создание и настройка серверов', 'forbidden'); }
  if (route.split(' ')[1].startsWith('/api/files')) {
    const fp = filePerms(u), path0 = route.split(' ')[1];
    if (path0.startsWith('/api/files/hosts')) { if (fp.size && has(u, 'files', 'hosts')) return; fail(403, 'Нет прав: SFTP-подключения', 'forbidden'); }
    if (fp.size) {
      if (remoteSrc(ctx) && !has(u, 'files', 'hosts')) fail(403, 'Нет прав: SFTP-подключения', 'forbidden');
      if (route.startsWith('GET ') && fp.has('view')) return;
      if (!route.startsWith('GET ') && fp.has('edit')) return;
      if (!FILES.has(route)) fail(403, route.startsWith('GET ') ? 'Нет прав: файлы' : 'Нет прав: менять файлы', 'forbidden');
    }
    if (!FILES.has(route)) fail(403, 'Гостю это недоступно', 'forbidden');
    return serverFiles(ctx, route);
  }
  const nf = needFor(route);
  if (nf === null) fail(403, 'Только для владельца', 'forbidden');
  if (nf) {
    if (route.split(' ')[1].startsWith('/api/code') && remoteSrc(ctx) && !has(u, 'files', 'hosts')) fail(403, 'Нет прав: SFTP-подключения', 'forbidden');
    if (nf.some(([m, a]) => has(u, m, a))) return;
    const [m, a] = nf[0];
    fail(403, 'Нет прав: ' + MODULES[m].label + ' — ' + MODULES[m].acts[a].toLowerCase(), 'forbidden');
  }
  fail(403, 'Гостю это недоступно', 'forbidden');
}
/** файлы гостя без раздела «Файлы»: только внутри папок выданных серверов */
async function serverFiles(ctx, route) {
  const q = ctx.query, b = ctx.body || {};
  if (remoteSrc(ctx)) fail(403, 'Гостю доступно только хранилище этого сервера', 'forbidden');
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
