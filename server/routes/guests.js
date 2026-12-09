// Гости: владелец заводит гостя и выдаёт права на серверы; гость принимает приглашение по одноразовой ссылке —
// сам задаёт пароль и 2FA (как владелец при установке) и получает коды восстановления.
import crypto from 'node:crypto';
import { db, logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';
import { fail } from '../lib/http.js';
import * as A from '../lib/auth.js';
import { accessJson, setAccess, isGuest, permsJson, setPerms, MODULES } from '../lib/access.js';
import { startSession } from './api.js';
import * as V from '../lib/vpn.js';
import * as G from '../lib/gate.js';

const INVITE_DAYS = 3;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const guestById = (id) => db.prepare("SELECT * FROM users WHERE id = ? AND role = 'guest'").get(+id) || fail(404, 'Нет такого гостя');
const ownerOnly = (ctx) => { if (isGuest(ctx.user)) fail(403, 'Только для владельца', 'forbidden'); };
const base = (ctx) => (config.domain ? 'https://' + config.domain : (ctx.req.headers['x-forwarded-proto'] === 'https' ? 'https://' : 'http://') + String(ctx.req.headers.host || 'localhost').replace(/[^\w.:[\]-]/g, ''));

function view(u) {
  const sess = db.prepare('SELECT MAX(seen) AS seen, COUNT(*) AS n FROM sessions WHERE user_id = ?').get(u.id);
  return {
    id: u.id, username: u.username, note: u.note, created: u.created, disabled: !!u.disabled,
    state: u.disabled ? 'disabled' : u.pass ? 'active' : u.invite && u.invite_exp > Date.now() ? 'invited' : 'expired',
    inviteExp: u.pass ? null : u.invite_exp, seen: sess.seen || null, sessions: sess.n, access: accessJson(u.id), perms: permsJson(u.id),
    gate: !!u.gate_invite, passes: db.prepare('SELECT COUNT(*) n FROM gate_peers WHERE user_id = ?').get(u.id).n,
    vpn: { max: u.vpn_max || 0, limit: u.vpn_limit || 0, devices: db.prepare('SELECT COUNT(*) n FROM vpn_devices WHERE user_id = ?').get(u.id).n },
  };
}
/** VPN гостя: сколько устройств можно завести (0 — VPN не выдан) и лимит в месяц для новых устройств (байты) */
function setVpn(u, v) {
  if (!v || typeof v !== 'object') return;
  const max = Math.round(Number(v.max) || 0), limit = Math.round(Number(v.limit) || 0);
  if (max < 0 || max > 20) fail(400, 'Устройств VPN у гостя — от 0 до 20');
  if (limit < 0) fail(400, 'Лимит — от 0 (без лимита)');
  db.prepare('UPDATE users SET vpn_max = ?, vpn_limit = ? WHERE id = ?').run(max, limit, u.id);
}
function newInvite(ctx, id) {
  const token = crypto.randomBytes(24).toString('base64url');
  const exp = Date.now() + INVITE_DAYS * 86400e3;
  // новое приглашение = сброс входа: пароль, 2FA и все сессии гостя
  db.prepare("UPDATE users SET invite = ?, invite_exp = ?, pass = '', totp_secret = NULL, totp_last = 0, recovery = '[]' WHERE id = ?").run(sha(token), exp, id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  return { link: base(ctx) + '/i/' + token, expires: exp };
}
const byInvite = (token) => {
  const u = token && db.prepare("SELECT * FROM users WHERE role = 'guest' AND invite = ?").get(sha(token));
  if (!u || u.invite_exp < Date.now() || u.disabled) fail(404, 'Приглашение недействительно или истекло — попроси новое у владельца');
  return u;
};

export function registerGuests(r) {
  /* ---------- владелец ---------- */
  r.get('/api/guests', (ctx) => { ownerOnly(ctx); return { guests: db.prepare("SELECT * FROM users WHERE role = 'guest' ORDER BY id").all().map(view), modules: MODULES }; });
  r.post('/api/guests', (ctx) => {
    ownerOnly(ctx);
    const name = String(ctx.body.username || '').trim();
    if (!/^[\w.-]{3,32}$/.test(name)) fail(400, 'Логин: 3–32 символа, латиница, цифры, . _ -');
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) fail(409, 'Такой логин уже есть');
    const id = Number(db.prepare("INSERT INTO users (username, pass, role, note, created) VALUES (?, '', 'guest', ?, ?)")
      .run(name, String(ctx.body.note || '').trim().slice(0, 100), Date.now()).lastInsertRowid);
    if (ctx.body.access) setAccess(id, ctx.body.access);
    if (ctx.body.perms) setPerms(id, ctx.body.perms);
    if (ctx.body.vpn) setVpn({ id }, ctx.body.vpn);
    if (ctx.body.gate) db.prepare('UPDATE users SET gate_invite = 1 WHERE id = ?').run(id);
    const inv = newInvite(ctx, id);
    logEvent('guest-create', { ip: ctx.ip, ua: ctx.ua, detail: name });
    return { guest: view(guestById(id)), ...inv };
  });
  r.put('/api/guests/:id', async (ctx) => {
    ownerOnly(ctx);
    const u = guestById(ctx.params.id);
    if (ctx.body.note !== undefined) db.prepare('UPDATE users SET note = ? WHERE id = ?').run(String(ctx.body.note || '').trim().slice(0, 100), u.id);
    if (ctx.body.disabled !== undefined) {
      db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(ctx.body.disabled ? 1 : 0, u.id);
      if (ctx.body.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      logEvent(ctx.body.disabled ? 'guest-disable' : 'guest-enable', { ip: ctx.ip, ua: ctx.ua, detail: u.username });
    }
    if (ctx.body.access !== undefined) { setAccess(u.id, ctx.body.access); logEvent('guest-access', { ip: ctx.ip, ua: ctx.ua, detail: u.username + ': ' + JSON.stringify(ctx.body.access).slice(0, 200) }); }
    if (ctx.body.perms !== undefined) { const p = setPerms(u.id, ctx.body.perms); logEvent('guest-perms', { ip: ctx.ip, ua: ctx.ua, detail: u.username + ': ' + JSON.stringify(p).slice(0, 300) }); }
    if (ctx.body.gate !== undefined) db.prepare('UPDATE users SET gate_invite = ? WHERE id = ?').run(ctx.body.gate ? 1 : 0, u.id);
    if (ctx.body.vpn !== undefined) { setVpn(u, ctx.body.vpn); logEvent('guest-vpn', { ip: ctx.ip, ua: ctx.ua, detail: u.username + ': ' + JSON.stringify(ctx.body.vpn) }); }
    // выключили гостя или забрали VPN — его ключи уходят из Xray сразу, вернули — возвращаются
    if (ctx.body.disabled !== undefined || ctx.body.vpn !== undefined) await V.enforce();
    return { guest: view(guestById(u.id)) };
  });
  r.post('/api/guests/:id/invite', (ctx) => {
    ownerOnly(ctx);
    const u = guestById(ctx.params.id);
    const inv = newInvite(ctx, u.id);
    logEvent('guest-invite', { ip: ctx.ip, ua: ctx.ua, detail: u.username });
    return { guest: view(guestById(u.id)), ...inv };
  });
  r.post('/api/guests/:id/logout', (ctx) => {
    ownerOnly(ctx);
    const u = guestById(ctx.params.id);
    return { closed: db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id).changes };
  });
  r.del('/api/guests/:id', async (ctx) => {
    ownerOnly(ctx);
    const u = guestById(ctx.params.id);
    await V.dropUser(u.id); // устройства удалятся каскадом — ключи убрать из Xray заранее
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id); // сессии и права — каскадом
    logEvent('guest-delete', { ip: ctx.ip, ua: ctx.ua, detail: u.username });
    return { ok: true };
  });

  /* ---------- приглашение (без входа) ---------- */
  const limit = (ctx) => { const key = 'invite:' + ctx.ip; const w = A.throttled(key); if (w) fail(429, 'Слишком много попыток. Подожди ' + Math.ceil(w / 60) + ' мин.'); return key; };
  r.get('/api/invite', (ctx) => {
    const key = limit(ctx);
    try { const u = byInvite(ctx.query.get('token')); return { username: u.username, owner: (db.prepare("SELECT username FROM users WHERE role = 'owner' ORDER BY id LIMIT 1").get() || {}).username }; }
    catch (e) { A.noteFail(key); throw e; }
  }, { public: true });
  r.post('/api/invite/start', (ctx) => {
    const key = limit(ctx);
    let u; try { u = byInvite(ctx.body.token); } catch (e) { A.noteFail(key); throw e; }
    const prob = A.passwordProblem(ctx.body.password);
    if (prob) fail(400, prob);
    const secret = A.newTotpSecret();
    const ticket = A.newTicket('invite', { uid: u.id, invite: u.invite, pass: A.hashPassword(ctx.body.password), secret }, 20 * 60e3);
    return { ticket, secret, uri: A.totpUri(secret, u.username, 'Workspace') };
  }, { public: true });
  r.post('/api/invite/finish', (ctx) => {
    const t = A.getTicket(ctx.body.ticket, 'invite');
    if (!t || !t.data.invite) fail(400, 'Время вышло — открой приглашение заново');
    const u = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'guest' AND invite = ?").get(t.data.uid, t.data.invite);
    if (!u || u.invite_exp < Date.now() || u.disabled) { A.dropTicket(ctx.body.ticket); fail(404, 'Приглашение недействительно или истекло'); }
    const step = A.checkTotp(t.data.secret, ctx.body.code);
    if (!step) { if (++t.tries > 6) A.dropTicket(ctx.body.ticket); fail(400, 'Код не подошёл. Проверь время на телефоне и введи свежий код'); }
    const rec = A.newRecoveryCodes();
    db.prepare('UPDATE users SET pass = ?, totp_secret = ?, totp_last = ?, recovery = ?, invite = NULL, invite_exp = NULL WHERE id = ?').run(t.data.pass, t.data.secret, step, rec.stored, u.id);
    A.dropTicket(ctx.body.ticket);
    logEvent('guest-joined', { ip: ctx.ip, ua: ctx.ua, detail: u.username });
    startSession(ctx, db.prepare('SELECT * FROM users WHERE id = ?').get(u.id));
    // пропуск в панель: конфиг WireGuard показывается гостю один раз, здесь же
    const pass = G.inviteGrant(u.id);
    return { recovery: rec.codes, gate: G.active(), pass: pass && pass.config ? { config: pass.config, file: pass.file } : null, passError: pass && pass.error || null };
  }, { public: true });
}
