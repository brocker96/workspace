// API этапа 1: установка, вход с 2FA, сессии, журнал, система, Telegram.
import { db, getSetting, setSetting, logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';
import { fail } from '../lib/http.js';
import * as A from '../lib/auth.js';
import { guestMail, permsJson, accessOf } from '../lib/access.js';
import { snapshot } from '../lib/system.js';
import { disconnectAll } from '../lib/sftp.js';
import { killAll as killTerminals } from '../lib/term.js';
import { killAll as killGui } from '../lib/gui.js';
import { notify, botInfo, telegramReady, telegramChats, tg } from '../lib/telegram.js';

const ISSUER = 'Workspace';
const userById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const userByName = (n) => db.prepare('SELECT * FROM users WHERE username = ?').get(String(n || '').trim());
const publicUser = (u) => ({ id: u.id, username: u.username, created: u.created, recoveryLeft: JSON.parse(u.recovery || '[]').length, role: u.role || 'owner', vpn: u.role === 'guest' ? u.vpn_max || 0 : null, mail: u.role === 'guest' ? guestMail(u.id) : null, perms: u.role === 'guest' ? permsJson(u.id) : null, servers: u.role === 'guest' ? accessOf(u.id).size : null });

function device(ua) {
  ua = String(ua || '');
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'устройство';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'браузер';
  return br + ', ' + os;
}
function loginAlert(kind, ctx, extra = '', quiet = false) {
  const when = new Date().toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  const text = (kind === 'ok' ? '🔐 <b>Вход в Workspace</b>' : '⚠️ <b>Неудачный вход в Workspace</b>') +
    '\n' + tg.esc(device(ctx.ua)) + ' · <code>' + tg.esc(ctx.ip) + '</code>\n' + when + (extra ? '\n' + tg.esc(extra) : '');
  notify(text, { mod: 'security', level: kind === 'ok' ? 'info' : 'warn', url: '#/settings/sessions', quiet }).catch(() => {});
}
export function startSession(ctx, user) {
  const token = A.createSession(user.id, ctx.ip, ctx.ua);
  ctx.setCookie(A.sessionCookie(token, config.sessionMaxDays * 86400));
  logEvent('login', { ip: ctx.ip, ua: ctx.ua, detail: user.role === 'guest' ? 'гость ' + user.username : null });
  // свой вход — в историю тихо (ты и так здесь), вход гостя — владельцу обычным уведомлением
  loginAlert('ok', ctx, user.role === 'guest' ? 'Гость: ' + user.username : '', user.role !== 'guest');
}

export { device };
export function registerApi(r) {
  /* ---------- состояние ---------- */
  r.get('/api/state', (ctx) => {
    const owner = A.hasOwner();
    if (!owner) A.setupToken();
    return { setup: !owner, user: ctx.user ? publicUser(userById(ctx.user.user_id)) : null, version: config.version, domain: config.domain || null };
  }, { public: true });

  /* ---------- установка: токен → аккаунт → 2FA → коды восстановления ---------- */
  r.post('/api/setup/start', (ctx) => {
    if (A.hasOwner()) fail(409, 'Workspace уже настроен');
    const key = 'setup:' + ctx.ip;
    const wait = A.throttled(key);
    if (wait) fail(429, 'Слишком много попыток. Подожди ' + Math.ceil(wait / 60) + ' мин.');
    const { token, username, password } = ctx.body;
    if (!A.safeEqual(String(token || '').trim(), A.setupToken())) { A.noteFail(key); fail(403, 'Неверный ключ установки — он в выводе install.sh и в файле data/setup-token'); }
    const name = String(username || '').trim();
    if (!/^[\w.-]{3,32}$/.test(name)) fail(400, 'Логин: 3–32 символа, латиница, цифры, . _ -');
    const prob = A.passwordProblem(password);
    if (prob) fail(400, prob);
    const secret = A.newTotpSecret();
    const ticket = A.newTicket('setup', { name, pass: A.hashPassword(password), secret }, 20 * 60e3);
    return { ticket, secret, uri: A.totpUri(secret, name, ISSUER) };
  }, { public: true });

  r.post('/api/setup/finish', (ctx) => {
    if (A.hasOwner()) fail(409, 'Workspace уже настроен');
    const t = A.getTicket(ctx.body.ticket, 'setup');
    if (!t) fail(400, 'Время вышло — начни установку заново');
    const step = A.checkTotp(t.data.secret, ctx.body.code);
    if (!step) { if (++t.tries > 6) A.dropTicket(ctx.body.ticket); fail(400, 'Код не подошёл. Проверь время на телефоне и введи свежий код'); }
    const rec = A.newRecoveryCodes();
    const info = db.prepare('INSERT INTO users (username, pass, totp_secret, totp_last, recovery, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(t.data.name, t.data.pass, t.data.secret, step, rec.stored, Date.now());
    A.dropTicket(ctx.body.ticket);
    A.setupToken(); // удалит файл с ключом
    logEvent('setup', { ip: ctx.ip, ua: ctx.ua });
    startSession(ctx, userById(Number(info.lastInsertRowid)));
    return { recovery: rec.codes };
  }, { public: true });

  /* ---------- вход ---------- */
  r.post('/api/login', (ctx) => {
    const key = 'login:' + ctx.ip;
    const wait = A.throttled(key);
    if (wait) fail(429, 'Слишком много попыток. Попробуй через ' + Math.ceil(wait / 60) + ' мин.');
    const u = userByName(ctx.body.username);
    // пароль проверяем всегда — чтобы время ответа не выдавало, есть ли такой логин
    const ok = A.checkPassword(ctx.body.password, u && u.pass ? u.pass : 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==') && !!u && !!u.pass && !u.disabled;
    if (!ok) {
      A.noteFail(key);
      logEvent('login', { ok: false, ip: ctx.ip, ua: ctx.ua, detail: 'пароль' });
      if (A.throttled(key)) loginAlert('fail', ctx, 'Вход с этого адреса временно заблокирован после серии ошибок');
      fail(401, 'Неверный логин или пароль');
    }
    return { ticket: A.newTicket('login', { uid: u.id }) };
  }, { public: true });

  r.post('/api/login/code', (ctx) => {
    const key = 'login:' + ctx.ip;
    const wait = A.throttled(key);
    if (wait) fail(429, 'Слишком много попыток. Попробуй через ' + Math.ceil(wait / 60) + ' мин.');
    const t = A.getTicket(ctx.body.ticket, 'login');
    if (!t) fail(400, 'Время вышло — войди заново');
    const u = userById(t.data.uid);
    const code = String(ctx.body.code || '').trim();
    let okStep = 0, viaRecovery = false;
    if (/^\d{6}$/.test(code.replace(/\s/g, ''))) okStep = A.checkTotp(u.totp_secret, code, u.totp_last);
    else viaRecovery = A.useRecoveryCode(u, code);
    if (!okStep && !viaRecovery) {
      A.noteFail(key);
      if (++t.tries >= 5) A.dropTicket(ctx.body.ticket);
      logEvent('login', { ok: false, ip: ctx.ip, ua: ctx.ua, detail: 'код 2FA' });
      loginAlert('fail', ctx, 'Пароль верный, но код 2FA — нет');
      fail(401, 'Код не подошёл');
    }
    if (okStep) db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(okStep, u.id);
    A.dropTicket(ctx.body.ticket);
    A.clearFails(key);
    startSession(ctx, u);
    if (viaRecovery) logEvent('recovery-used', { ip: ctx.ip, ua: ctx.ua });
    return { ok: true, recoveryUsed: viaRecovery, recoveryLeft: JSON.parse(userById(u.id).recovery).length };
  }, { public: true });

  r.post('/api/logout', (ctx) => {
    A.dropSession(ctx.user.id);
    if (ctx.user.role !== 'guest') { disconnectAll(); killTerminals(); killGui(); } // SFTP и терминалы владельца живут, только пока он внутри
    ctx.setCookie(A.sessionCookie('', 0));
    return { ok: true };
  });

  /* ---------- безопасность аккаунта ---------- */
  r.get('/api/me/sessions', (ctx) => ({
    sessions: db.prepare('SELECT id, created, seen, ip, ua FROM sessions WHERE user_id = ? ORDER BY seen DESC').all(ctx.user.user_id)
      .map((s) => ({ id: s.id.slice(0, 16), created: s.created, seen: s.seen, ip: s.ip, device: device(s.ua), current: s.id === ctx.user.id })),
  }));
  r.del('/api/me/sessions/:id', (ctx) => {
    const s = db.prepare('SELECT id FROM sessions WHERE user_id = ? AND substr(id, 1, 16) = ?').get(ctx.user.user_id, ctx.params.id);
    if (!s) fail(404, 'Сессия не найдена');
    A.dropSession(s.id);
    logEvent('session-revoked', { ip: ctx.ip, ua: ctx.ua });
    return { ok: true };
  });
  r.post('/api/me/sessions/others', (ctx) => {
    const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(ctx.user.user_id, ctx.user.id).changes;
    logEvent('session-revoked', { ip: ctx.ip, ua: ctx.ua, detail: 'все остальные: ' + n });
    return { ok: true, closed: n };
  });
  r.get('/api/me/events', () => ({
    events: db.prepare('SELECT ts, kind, ok, ip, ua, detail FROM events ORDER BY ts DESC LIMIT 100').all().map((e) => ({ ...e, ok: !!e.ok, device: e.ua ? device(e.ua) : null, ua: undefined })),
  }));
  function requireCode(u, code) {
    const step = A.checkTotp(u.totp_secret, code, u.totp_last);
    if (!step) fail(400, 'Нужен свежий код из приложения-аутентификатора');
    db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(step, u.id);
  }
  r.post('/api/me/password', (ctx) => {
    const u = userById(ctx.user.user_id);
    if (!A.checkPassword(ctx.body.current, u.pass)) fail(400, 'Текущий пароль неверный');
    const prob = A.passwordProblem(ctx.body.next);
    if (prob) fail(400, prob);
    requireCode(u, ctx.body.code);
    db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(A.hashPassword(ctx.body.next), u.id);
    const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(u.id, ctx.user.id).changes;
    logEvent('password-changed', { ip: ctx.ip, ua: ctx.ua });
    notify('🔑 <b>Пароль Workspace изменён</b>' + (n ? '\nЗакрыто других сессий: ' + n : ''), { mod: 'security', level: 'warn', url: '#/settings/security' }).catch(() => {});
    return { ok: true, closed: n };
  });
  r.post('/api/me/recovery', (ctx) => {
    const u = userById(ctx.user.user_id);
    requireCode(u, ctx.body.code);
    const rec = A.newRecoveryCodes();
    db.prepare('UPDATE users SET recovery = ? WHERE id = ?').run(rec.stored, u.id);
    logEvent('recovery-regenerated', { ip: ctx.ip, ua: ctx.ua });
    return { recovery: rec.codes };
  });

  /* ---------- сервер ---------- */
  r.get('/api/system', () => snapshot());

  /* ---------- Telegram ---------- */
  r.get('/api/settings/telegram', async () => ({ ready: telegramReady(), chats: telegramChats(), bot: await botInfo() }));
  r.put('/api/settings/telegram', (ctx) => {
    const list = Array.isArray(ctx.body.chats) ? ctx.body.chats : [];
    const chats = [];
    const seen = new Set();
    for (const c of list.slice(0, 20)) {
      const id = String(c && c.id != null ? c.id : '').trim();
      if (!/^-?\d{3,20}$/.test(id)) fail(400, 'Chat ID — это число, например 123456789 (для групп начинается с -100)');
      if (seen.has(id)) continue;
      seen.add(id);
      chats.push({ id, name: String((c && c.name) || '').trim().slice(0, 60) });
    }
    setSetting('telegram.chats', chats);
    logEvent('telegram-chats', { ip: ctx.ip, ua: ctx.ua, detail: chats.map((c) => c.id).join(', ') });
    return { ok: true, chats };
  });
  r.post('/api/settings/telegram/test', async () => {
    if (!telegramReady()) fail(400, 'Сначала впиши TELEGRAM_BOT_TOKEN в конфиг сервера и перезапусти Workspace');
    if (!telegramChats().length) fail(400, 'Добавь хотя бы один chat ID');
    const r2 = await notify('✅ <b>Workspace на связи</b>\nОповещения будут приходить сюда.', { app: false });
    if (!r2.sent) fail(502, 'Не отправилось: ' + (r2.errors || []).join('; ') + '. Напиши боту /start и проверь chat ID');
    return r2;
  });

  /* ---------- прочие настройки интерфейса ---------- */
  r.get('/api/prefs', () => ({ prefs: getSetting('prefs', {}) }));
  r.put('/api/prefs', (ctx) => {
    const prefs = Object.assign({}, getSetting('prefs', {}), ctx.body.prefs || {});
    if (JSON.stringify(prefs).length > 20000) fail(400, 'Слишком много настроек');
    setSetting('prefs', prefs);
    return { prefs };
  });
}
