// API хранилища паролей. Всё шифруется в браузере: сюда приходят только шифротекст,
// параметры KDF, обёрнутый ключ хранилища и хэш «ключа доступа» (для смены мастер-пароля и сброса).
import { db, getSetting, setSetting, logEvent } from '../lib/db.js';
import { fail } from '../lib/http.js';
import * as A from '../lib/auth.js';
import { notify, tg } from '../lib/telegram.js';

const DAY = 864e5;
const TRASH_DAYS = 30;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const ID = /^[\w-]{8,40}$/;

const b64 = (v, min, max, what) => {
  if (typeof v !== 'string' || !B64.test(v) || v.length < min || v.length > max) fail(400, 'Неверные данные: ' + what);
  return v;
};
/** шифротекст записи: {iv, ct} */
function blob(d) {
  if (!d || typeof d !== 'object') fail(400, 'Неверные данные записи');
  return JSON.stringify({ iv: b64(d.iv, 16, 16, 'iv'), ct: b64(d.ct, 24, 400000, 'ct') });
}
/** мета хранилища от клиента: kdf, обёрнутый ключ, ключ доступа */
function metaFrom(b) {
  const k = b && b.kdf;
  if (!k || k.name !== 'PBKDF2-SHA256' || !Number.isInteger(k.iter) || k.iter < 100000 || k.iter > 10000000) fail(400, 'Неверные параметры KDF');
  b64(k.salt, 22, 64, 'salt');
  if (!b.wrapped) fail(400, 'Нет ключа');
  b64(b.wrapped.iv, 16, 16, 'iv'); b64(b.wrapped.ct, 40, 80, 'ключ');
  b64(b.auth, 43, 44, 'ключ доступа');
  return { v: 1, kdf: { name: k.name, iter: k.iter, salt: k.salt }, wrapped: { iv: b.wrapped.iv, ct: b.wrapped.ct }, auth: A.hashPassword(b.auth) };
}
const meta = () => getSetting('vault', null);
const publicMeta = (m) => (m ? { kdf: m.kdf, wrapped: m.wrapped, created: m.created, changed: m.changed } : null);
const row = (r) => ({ id: r.id, data: JSON.parse(r.data), rev: r.rev, created: r.created, updated: r.updated, deleted: r.deleted });
const getItem = (id) => db.prepare('SELECT * FROM vault_items WHERE id = ?').get(id);
const itemId = (ctx) => { const id = String(ctx.params.id || ''); if (!ID.test(id)) fail(400, 'Неверный id'); return id; };
function need() { const m = meta(); if (!m) fail(409, 'Хранилище ещё не создано', 'no-vault'); return m; }
function checkAuth(m, auth, ctx) {
  const key = 'vault:' + ctx.ip;
  const wait = A.throttled(key);
  if (wait) fail(429, 'Слишком много попыток. Подожди ' + Math.ceil(wait / 60) + ' мин');
  if (typeof auth !== 'string' || !A.checkPassword(auth, m.auth)) { A.noteFail(key); fail(400, 'Мастер-пароль неверный'); }
  A.clearFails(key);
}
function purge() { db.prepare('DELETE FROM vault_items WHERE deleted IS NOT NULL AND deleted < ?').run(Date.now() - TRASH_DAYS * DAY); }

// неудачные разблокировки: шифр проверяется в браузере, он и сообщает о промахах
const unlockFails = [];

export function registerVault(r) {
  r.get('/api/vault', () => {
    purge();
    const m = meta();
    return { meta: publicMeta(m), items: m ? db.prepare('SELECT * FROM vault_items ORDER BY updated DESC').all().map(row) : [], trashDays: TRASH_DAYS };
  });

  r.post('/api/vault/setup', (ctx) => {
    if (meta()) fail(409, 'Хранилище уже создано');
    const m = metaFrom(ctx.body);
    m.created = m.changed = Date.now();
    setSetting('vault', m);
    logEvent('vault-created', { ip: ctx.ip, ua: ctx.ua });
    return { meta: publicMeta(m) };
  });

  // смена мастер-пароля: тот же ключ хранилища, новая обёртка. Записи не трогаем.
  r.put('/api/vault/key', (ctx) => {
    const old = need();
    checkAuth(old, ctx.body.oldAuth, ctx);
    const m = metaFrom(ctx.body);
    m.created = old.created; m.changed = Date.now();
    setSetting('vault', m);
    logEvent('vault-rekey', { ip: ctx.ip, ua: ctx.ua });
    notify('🔑 <b>Мастер-пароль хранилища изменён</b>', { mod: 'security', level: 'warn', url: '#/m/vault' }).catch(() => {});
    return { meta: publicMeta(m) };
  });

  // полный сброс: мастер-пароль или (если забыт) пароль от аккаунта + код 2FA
  r.post('/api/vault/reset', (ctx) => {
    const m = need();
    if (ctx.body.auth) checkAuth(m, ctx.body.auth, ctx);
    else {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.user_id);
      const key = 'vault:' + ctx.ip;
      if (A.throttled(key)) fail(429, 'Слишком много попыток');
      if (!A.checkPassword(ctx.body.password, u.pass)) { A.noteFail(key); fail(400, 'Пароль от аккаунта неверный'); }
      const step = A.checkTotp(u.totp_secret, ctx.body.code, u.totp_last);
      if (!step) { A.noteFail(key); fail(400, 'Нужен свежий код из приложения-аутентификатора'); }
      db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(step, u.id);
    }
    const n = db.prepare('SELECT COUNT(*) n FROM vault_items').get().n;
    db.exec('BEGIN');
    db.prepare('DELETE FROM vault_items').run();
    db.prepare("DELETE FROM settings WHERE k = 'vault'").run();
    db.exec('COMMIT');
    logEvent('vault-reset', { ip: ctx.ip, ua: ctx.ua, detail: n + ' записей' });
    notify('🗑 <b>Хранилище паролей сброшено</b>\nУдалено записей: ' + n + '\n<code>' + tg.esc(ctx.ip) + '</code>', { mod: 'security', level: 'crit', url: '#/m/vault' }).catch(() => {});
    return { ok: true };
  });

  r.post('/api/vault/items', (ctx) => {
    need();
    const id = String(ctx.body.id || '');
    if (!ID.test(id)) fail(400, 'Неверный id');
    if (getItem(id)) fail(409, 'Запись уже есть');
    const now = Date.now();
    db.prepare('INSERT INTO vault_items (id, data, rev, created, updated) VALUES (?, ?, 1, ?, ?)').run(id, blob(ctx.body.data), now, now);
    return { item: row(getItem(id)) };
  });

  // пакетный импорт (до 500 записей за раз)
  r.post('/api/vault/import', (ctx) => {
    need();
    const list = ctx.body.items;
    if (!Array.isArray(list) || !list.length || list.length > 500) fail(400, 'Нужен список из 1–500 записей');
    const now = Date.now();
    const rows = list.map((it) => { const id = String(it.id || ''); if (!ID.test(id)) fail(400, 'Неверный id'); return [id, blob(it.data)]; });
    const ins = db.prepare('INSERT OR IGNORE INTO vault_items (id, data, rev, created, updated) VALUES (?, ?, 1, ?, ?)');
    let n = 0;
    db.exec('BEGIN');
    try { for (const [id, d] of rows) n += ins.run(id, d, now, now).changes; db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    logEvent('vault-import', { ip: ctx.ip, ua: ctx.ua, detail: n + ' записей' });
    return { added: n };
  });

  r.put('/api/vault/items/:id', (ctx) => {
    const id = itemId(ctx);
    const cur = getItem(id);
    if (!cur) fail(404, 'Запись не найдена');
    if (ctx.body.rev != null && +ctx.body.rev !== cur.rev) fail(409, 'Запись изменили в другой вкладке — обнови страницу', 'conflict');
    db.prepare('UPDATE vault_items SET data = ?, rev = rev + 1, updated = ? WHERE id = ?').run(blob(ctx.body.data), Date.now(), id);
    return { item: row(getItem(id)) };
  });

  // удалить: сначала в корзину, из корзины — насовсем
  r.del('/api/vault/items/:id', (ctx) => {
    const id = itemId(ctx);
    const cur = getItem(id);
    if (!cur) fail(404, 'Запись не найдена');
    if (cur.deleted || ctx.query.get('forever') === '1') db.prepare('DELETE FROM vault_items WHERE id = ?').run(id);
    else db.prepare('UPDATE vault_items SET deleted = ?, rev = rev + 1 WHERE id = ?').run(Date.now(), id);
    return { ok: true, forever: !!cur.deleted || ctx.query.get('forever') === '1' };
  });
  r.post('/api/vault/items/:id/restore', (ctx) => {
    const id = itemId(ctx);
    if (!getItem(id)) fail(404, 'Запись не найдена');
    db.prepare('UPDATE vault_items SET deleted = NULL, rev = rev + 1 WHERE id = ?').run(id);
    return { item: row(getItem(id)) };
  });
  r.del('/api/vault/trash', () => ({ removed: db.prepare('DELETE FROM vault_items WHERE deleted IS NOT NULL').run().changes }));

  // события из браузера: неудачная разблокировка, экспорт
  r.post('/api/vault/event', (ctx) => {
    const kind = String(ctx.body.kind || '');
    if (!['unlock-fail', 'export', 'export-plain'].includes(kind)) fail(400, 'Неизвестное событие');
    logEvent('vault-' + kind, { ok: kind !== 'unlock-fail', ip: ctx.ip, ua: ctx.ua });
    if (kind === 'unlock-fail') {
      const now = Date.now();
      unlockFails.push(now);
      while (unlockFails.length && unlockFails[0] < now - 15 * 60e3) unlockFails.shift();
      if (unlockFails.length === 5) notify('⚠️ <b>5 неудачных попыток открыть хранилище паролей</b> за 15 минут\n<code>' + tg.esc(ctx.ip) + '</code>', { mod: 'security', level: 'crit', url: '#/m/vault' }).catch(() => {});
    }
    if (kind === 'export-plain') notify('📤 <b>Пароли выгружены в открытом виде (CSV)</b>\n<code>' + tg.esc(ctx.ip) + '</code>', { mod: 'security', level: 'warn', url: '#/m/vault' }).catch(() => {});
    return { ok: true };
  });

  // проверка утечек (Have I Been Pwned, k-анонимность): наружу уходят только 5 символов SHA-1
  const pwnedCache = new Map();
  r.get('/api/vault/pwned/:prefix', async (ctx) => {
    const p = String(ctx.params.prefix || '').toUpperCase();
    if (!/^[0-9A-F]{5}$/.test(p)) fail(400, 'Нужны 5 символов SHA-1');
    const hit = pwnedCache.get(p);
    if (hit && hit.ts > Date.now() - DAY) return { list: hit.list };
    let text;
    try {
      const res = await fetch('https://api.pwnedpasswords.com/range/' + p, { headers: { 'add-padding': 'true', 'user-agent': 'Workspace-selfhosted' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      text = await res.text();
    } catch (e) { fail(502, 'Сервис проверки утечек недоступен: ' + e.message); }
    const list = text.split('\n').map((l) => l.trim().split(':')).filter((x) => x.length === 2 && +x[1] > 0).map((x) => x[0] + ':' + x[1]).join('\n');
    if (pwnedCache.size > 2000) pwnedCache.clear();
    pwnedCache.set(p, { ts: Date.now(), list });
    return { list };
  });
}
