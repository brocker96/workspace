// Почта: домены, ящики, пересылки, DNS-записи. Сама почта — Postfix + Dovecot + Rspamd (deploy/mail-setup.sh);
// Workspace пишет список в mail.json, root-служба workspace-mail (deploy/mail-sync.py) переносит его в их файлы
// и отвечает в mail.status (ключи DKIM, сертификат, службы, место ящиков).
// Пароли ящиков хранятся только хешами SCRAM-SHA-256: их понимает Dovecot, а открытый пароль Workspace не держит.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { domainToASCII, domainToUnicode } from 'node:url';
import { Resolver } from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { publicIp } from './vpn.js';

const JSON_FILE = path.join(config.dataDir, 'mail.json');
const STATUS_FILE = path.join(config.dataDir, 'mail.status');
export const SELECTOR = 'ws';
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const LOCAL_RE = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;

/* ---------- пароли ---------- */
export function hashPassword(pw, iter = 50000) {
  const salt = crypto.randomBytes(16);
  const salted = crypto.pbkdf2Sync(String(pw).normalize('NFC'), salt, iter, 32, 'sha256');
  const client = crypto.createHmac('sha256', salted).update('Client Key').digest();
  const stored = crypto.createHash('sha256').update(client).digest();
  const server = crypto.createHmac('sha256', salted).update('Server Key').digest();
  return `{SCRAM-SHA-256}${iter},${salt.toString('base64')},${stored.toString('base64')},${server.toString('base64')}`;
}
export function checkPassword(pw, hash) {
  const m = /^\{SCRAM-SHA-256\}(\d+),([^,]+),([^,]+),/.exec(hash || '');
  if (!m) return false;
  const salted = crypto.pbkdf2Sync(String(pw).normalize('NFC'), Buffer.from(m[2], 'base64'), +m[1], 32, 'sha256');
  const stored = crypto.createHash('sha256').update(crypto.createHmac('sha256', salted).update('Client Key').digest()).digest();
  return crypto.timingSafeEqual(stored, Buffer.from(m[3], 'base64'));
}
export const genPassword = () => {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(16);
  return Array.from(b, (x) => abc[x % abc.length]).join('').replace(/(.{4})(?!$)/g, '$1-');
};
function needPassword(pw) {
  pw = String(pw ?? '');
  if (pw.length < 8) fail(400, 'Пароль ящика — от 8 символов', 'password');
  if (pw.length > 200) fail(400, 'Слишком длинный пароль', 'password');
  return pw;
}
/** пароль веб-почты: Workspace входит в любой ящик как «адрес*workspace» и только с 127.0.0.1 */
export function master() {
  let m = getSetting('mail.master');
  if (!m || !m.pw) { const pw = crypto.randomBytes(24).toString('base64url'); m = { pw, hash: hashPassword(pw) }; setSetting('mail.master', m); }
  return m;
}

/* ---------- имена ---------- */
export function cleanDomain(v) {
  const a = domainToASCII(String(v || '').trim().toLowerCase().replace(/\.$/, ''));
  if (!a || !DOMAIN_RE.test(a)) fail(400, 'Домен — например, example.com', 'name');
  return a;
}
export function cleanLocal(v, { allowEmpty = false } = {}) {
  const s = String(v ?? '').trim().toLowerCase();
  if (allowEmpty && (s === '' || s === '*')) return '';
  if (!LOCAL_RE.test(s)) fail(400, 'Имя ящика — латиница, цифры, точка, дефис и _', 'local');
  return s;
}
export function cleanAddr(v) {
  const s = String(v || '').trim().toLowerCase();
  const i = s.lastIndexOf('@');
  if (i < 1) fail(400, 'Адрес вида имя@домен: ' + String(v).slice(0, 80), 'targets');
  const local = s.slice(0, i);
  if (!/^[a-z0-9._%+-]{1,64}$/.test(local) || /^\.|\.$|\.\./.test(local)) fail(400, 'Неверный адрес: ' + s.slice(0, 80), 'targets');
  return local + '@' + cleanDomain(s.slice(i + 1));
}
export const show = (d) => domainToUnicode(d) || d;

/* ---------- данные ---------- */
const dom = (id) => db.prepare('SELECT * FROM mail_domains WHERE id = ?').get(+id) || fail(404, 'Нет такого домена');
const boxRow = (id) => db.prepare('SELECT m.*, d.name domain FROM mailboxes m JOIN mail_domains d ON d.id = m.domain_id WHERE m.id = ?').get(+id) || fail(404, 'Нет такого ящика');
const aliasRow = (id) => db.prepare('SELECT a.*, d.name domain FROM mail_aliases a JOIN mail_domains d ON d.id = a.domain_id WHERE a.id = ?').get(+id) || fail(404, 'Нет такой пересылки');
const addrOf = (b) => b.local + '@' + b.domain;
const taken = (domainId, local) => db.prepare('SELECT 1 FROM mailboxes WHERE domain_id = ? AND local = ? UNION ALL SELECT 1 FROM mail_aliases WHERE domain_id = ? AND local = ?').get(domainId, local, domainId, local);

export function status() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { /* ещё не было */ }
  return s;
}
export const host = () => config.mailHost || status().host || '';
export const enabled = () => !!host();

export function boxView(b, st = status()) {
  const addr = addrOf(b);
  return { id: b.id, addr, display: b.local + '@' + show(b.domain), domain_id: b.domain_id, local: b.local, name: b.name, quota_mb: b.quota_mb,
    active: !!b.active, user_id: b.user_id, created: b.created, used: st.usage ? st.usage[addr] ?? null : null };
}
export function aliasView(a) {
  let t = []; try { t = JSON.parse(a.targets); } catch { /* */ }
  return { id: a.id, domain_id: a.domain_id, local: a.local, addr: (a.local || '*') + '@' + a.domain, display: (a.local || '*') + '@' + show(a.domain), targets: t, created: a.created };
}
export function overview() {
  const st = status();
  const domains = db.prepare('SELECT * FROM mail_domains ORDER BY name').all().map((d) => ({
    id: d.id, name: d.name, display: show(d.name), created: d.created, dkim: st.dkim ? st.dkim[d.name] || null : null,
    mailboxes: db.prepare('SELECT COUNT(*) n FROM mailboxes WHERE domain_id = ?').get(d.id).n,
    aliases: db.prepare('SELECT COUNT(*) n FROM mail_aliases WHERE domain_id = ?').get(d.id).n,
  }));
  const mailboxes = db.prepare('SELECT m.*, d.name domain FROM mailboxes m JOIN mail_domains d ON d.id = m.domain_id ORDER BY d.name, m.local').all().map((b) => boxView(b, st));
  const aliases = db.prepare('SELECT a.*, d.name domain FROM mail_aliases a JOIN mail_domains d ON d.id = a.domain_id ORDER BY d.name, a.local = \'\', a.local').all().map(aliasView);
  const guests = db.prepare("SELECT id, username FROM users WHERE role = 'guest' ORDER BY username").all();
  for (const b of mailboxes) b.guest = b.user_id ? guests.find((g) => g.id === b.user_id)?.username || null : null;
  return { enabled: enabled(), host: host(), ip: serverIp(), status: publicStatus(st), domains, mailboxes, aliases, guests, client: clientSettings() };
}
function publicStatus(st) {
  const fresh = st.ts && Date.now() - st.ts < 2 * 3600e3;
  return { ts: st.ts || null, fresh: !!fresh, services: st.services || null, queue: st.queue || null, tls: st.tls || null, port25: st.port25 || null, ipv6: st.ipv6 || null, deliver: deliverSettings(), errors: st.errors || [], pending: pending() };
}
export const clientSettings = () => ({ imap: { host: host(), port: 993, security: 'SSL/TLS' }, smtp: { host: host(), port: 465, security: 'SSL/TLS', alt: { port: 587, security: 'STARTTLS' } }, login: 'полный адрес ящика' });

/* ---------- синхронизация ---------- */
let syncing = Promise.resolve();
let lastWrite = 0;
/** записать mail.json; в разработке и тестах — сразу запустить mail-sync (WS_MAIL_SYNC) */
export function sync() {
  const run = syncing.then(() => new Promise((resolve) => {
    const purge = getSetting('mail.purge', { addrs: [], domains: [] });
    const data = {
      ts: Date.now(),
      domains: db.prepare('SELECT name FROM mail_domains ORDER BY name').all(),
      mailboxes: db.prepare('SELECT m.*, d.name domain FROM mailboxes m JOIN mail_domains d ON d.id = m.domain_id ORDER BY d.name, m.local').all()
        .map((b) => ({ addr: addrOf(b), hash: b.hash, quota_mb: b.quota_mb || 0, active: !!b.active })),
      aliases: db.prepare('SELECT a.*, d.name domain FROM mail_aliases a JOIN mail_domains d ON d.id = a.domain_id').all()
        .map((a) => ({ from: a.local ? a.local + '@' + a.domain : '@' + a.domain, to: aliasView(a).targets })),
      master: { hash: master().hash },
      deliver: { ipv6: !!deliverSettings().ipv6 },
      purge: purge.addrs, purge_domains: purge.domains,
    };
    try {
      fs.writeFileSync(JSON_FILE + '.tmp', JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(JSON_FILE + '.tmp', JSON_FILE);
      lastWrite = Date.now();
    } catch (e) { console.error('mail.json:', e.message); return resolve(); }
    if (!config.mailSync) return resolve();
    execFile('/bin/sh', ['-c', config.mailSync + ' "$0" "$1"', JSON_FILE, STATUS_FILE], { timeout: 120000 }, (err, _o, se) => {
      if (err) console.error('mail-sync:', (se || err.message).trim().slice(0, 500));
      afterStatus();
      resolve();
    });
  }));
  syncing = run;
  return run;
}
/** что ещё не применено: служба не ответила после последней записи */
function pending() { const st = status(); return lastWrite > 0 && !(st.ts >= lastWrite); }
/** удалённое уже стёрто — убрать из списка на удаление */
export function afterStatus() {
  const st = status();
  if (!st.purged || !st.purged.length) return;
  const p = getSetting('mail.purge', { addrs: [], domains: [] });
  const done = new Set(st.purged);
  const next = { addrs: p.addrs.filter((a) => !done.has(a)), domains: p.domains.filter((d) => !done.has('@' + d)) };
  if (next.addrs.length !== p.addrs.length || next.domains.length !== p.domains.length) setSetting('mail.purge', next);
}
function purgeLater({ addrs = [], domains = [] }) {
  const p = getSetting('mail.purge', { addrs: [], domains: [] });
  setSetting('mail.purge', { addrs: [...new Set([...p.addrs, ...addrs])], domains: [...new Set([...p.domains, ...domains])] });
}
function unpurge(addr, domain) {
  const p = getSetting('mail.purge', { addrs: [], domains: [] });
  setSetting('mail.purge', { addrs: p.addrs.filter((a) => a !== addr), domains: p.domains.filter((d) => d !== domain) });
}

/* ---------- домены ---------- */
export async function addDomain(b, meta = {}) {
  const name = cleanDomain(b.name);
  if (db.prepare('SELECT 1 FROM mail_domains WHERE name = ?').get(name)) fail(409, 'Этот домен уже добавлен', 'name');
  if (db.prepare('SELECT COUNT(*) n FROM mail_domains').get().n >= 50) fail(400, 'Не больше 50 доменов');
  const id = db.prepare('INSERT INTO mail_domains (name, created) VALUES (?, ?)').run(name, Date.now()).lastInsertRowid;
  unpurge(null, name);
  logEvent('mail-domain-add', { ...meta, detail: name });
  await sync();
  return domainView(id);
}
export async function removeDomain(id, meta = {}) {
  const d = dom(id);
  const addrs = db.prepare('SELECT local FROM mailboxes WHERE domain_id = ?').all(d.id).map((b) => b.local + '@' + d.name);
  db.prepare('DELETE FROM mail_domains WHERE id = ?').run(d.id);
  purgeLater({ addrs, domains: [d.name] });
  logEvent('mail-domain-remove', { ...meta, detail: d.name + (addrs.length ? ' (ящиков: ' + addrs.length + ')' : '') });
  await sync();
}
export function domainView(id) { return overview().domains.find((d) => d.id === +id); }

/* ---------- ящики ---------- */
export async function addMailbox(b, meta = {}) {
  const d = dom(b.domain_id);
  const local = cleanLocal(b.local);
  if (taken(d.id, local)) fail(409, 'Адрес ' + local + '@' + show(d.name) + ' уже занят', 'local');
  if (db.prepare('SELECT COUNT(*) n FROM mailboxes').get().n >= 1000) fail(400, 'Слишком много ящиков');
  const generated = b.password ? null : genPassword();
  const pw = generated || needPassword(b.password);
  const quota = quotaOf(b.quota_mb);
  const id = db.prepare('INSERT INTO mailboxes (domain_id, local, name, hash, quota_mb, active, user_id, created) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
    .run(d.id, local, String(b.name || '').trim().slice(0, 80), hashPassword(pw), quota, guestOf(b.user_id), Date.now()).lastInsertRowid;
  // postmaster@ и abuse@ должны доходить до живого человека (этого требуют почтовые сервисы) — на первый ящик домена
  const auto = [];
  if (db.prepare('SELECT COUNT(*) n FROM mailboxes WHERE domain_id = ?').get(d.id).n === 1) {
    for (const l of ['postmaster', 'abuse']) if (!taken(d.id, l)) {
      db.prepare('INSERT INTO mail_aliases (domain_id, local, targets, created) VALUES (?, ?, ?, ?)').run(d.id, l, JSON.stringify([local + '@' + d.name]), Date.now());
      auto.push(l + '@' + show(d.name));
    }
  }
  unpurge(local + '@' + d.name);
  logEvent('mail-box-add', { ...meta, detail: local + '@' + d.name });
  await sync();
  return { mailbox: boxView(boxRow(id)), password: generated, auto };
}
/** ящик можно отдать гостю: тогда в веб-почте он видит только свои ящики; null — ящик владельца */
function guestOf(v) {
  if (v === null || v === '' || v === 0 || v === undefined) return null;
  const u = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'guest'").get(+v);
  if (!u) fail(400, 'Нет такого гостя', 'user_id');
  return u.id;
}
const guestName = (v) => (v ? db.prepare('SELECT username FROM users WHERE id = ?').get(+v)?.username : null);
/** ящики гостя (для веб-почты и бокового меню) */
export const guestBoxes = (userId) => db.prepare('SELECT id FROM mailboxes WHERE user_id = ? ORDER BY id').all(userId).map((r) => mailboxOf(r.id));
const quotaOf = (v) => { const n = Math.round(Number(v) || 0); if (n < 0 || n > 1e7) fail(400, 'Размер ящика — от 0 (без ограничения) до 10 ТБ', 'quota_mb'); return n; };
export async function updateMailbox(id, b, meta = {}) {
  const m = boxRow(id);
  const sets = [], vals = [];
  if (b.name !== undefined) { sets.push('name = ?'); vals.push(String(b.name || '').trim().slice(0, 80)); }
  if (b.quota_mb !== undefined) { sets.push('quota_mb = ?'); vals.push(quotaOf(b.quota_mb)); }
  if (b.active !== undefined) { sets.push('active = ?'); vals.push(b.active ? 1 : 0); }
  if (b.user_id !== undefined) { sets.push('user_id = ?'); vals.push(guestOf(b.user_id)); }
  let generated = null;
  if (b.password !== undefined || b.reset) {
    generated = b.reset ? genPassword() : null;
    sets.push('hash = ?'); vals.push(hashPassword(generated || needPassword(b.password)));
  }
  if (!sets.length) return { mailbox: boxView(m) };
  db.prepare(`UPDATE mailboxes SET ${sets.join(', ')} WHERE id = ?`).run(...vals, m.id);
  if (b.active !== undefined && !!b.active !== !!m.active) logEvent(b.active ? 'mail-box-on' : 'mail-box-off', { ...meta, detail: addrOf(m) });
  if (sets.some((s) => s.startsWith('hash'))) logEvent('mail-box-password', { ...meta, detail: addrOf(m) });
  if (b.user_id !== undefined && (guestOf(b.user_id) || null) !== (m.user_id || null)) logEvent('mail-box-owner', { ...meta, detail: addrOf(m) + ' → ' + (guestName(b.user_id) || 'владелец') });
  await sync();
  return { mailbox: boxView(boxRow(m.id)), password: generated };
}
export async function removeMailbox(id, meta = {}) {
  const m = boxRow(id);
  const addr = addrOf(m);
  db.prepare('DELETE FROM mailboxes WHERE id = ?').run(m.id);
  // пересылки, которые вели только сюда, теряют смысл: убираем адрес из них, пустые — удаляем
  for (const a of db.prepare('SELECT * FROM mail_aliases').all()) {
    const t = aliasView({ ...a, domain: '' }).targets;
    if (!t.includes(addr)) continue;
    const rest = t.filter((x) => x !== addr);
    if (rest.length) db.prepare('UPDATE mail_aliases SET targets = ? WHERE id = ?').run(JSON.stringify(rest), a.id);
    else db.prepare('DELETE FROM mail_aliases WHERE id = ?').run(a.id);
  }
  purgeLater({ addrs: [addr] });
  logEvent('mail-box-remove', { ...meta, detail: addr });
  await sync();
}
export const mailboxOf = (id) => boxView(boxRow(id));
export const mailboxRow = boxRow;

/* ---------- пересылки ---------- */
function targetsOf(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/)).map((x) => String(x).trim()).filter(Boolean);
  if (!list.length) fail(400, 'Куда пересылать — хотя бы один адрес', 'targets');
  if (list.length > 20) fail(400, 'Не больше 20 адресов', 'targets');
  return [...new Set(list.map(cleanAddr))];
}
export async function addAlias(b, meta = {}) {
  const d = dom(b.domain_id);
  const local = cleanLocal(b.local, { allowEmpty: true });
  if (taken(d.id, local)) fail(409, (local || 'Пересылка «всё остальное»') + (local ? '@' + show(d.name) + ' уже занят' : ' уже есть'), 'local');
  const targets = targetsOf(b.targets);
  if (targets.includes(local + '@' + d.name)) fail(400, 'Адрес не может пересылать сам себе', 'targets');
  const id = db.prepare('INSERT INTO mail_aliases (domain_id, local, targets, created) VALUES (?, ?, ?, ?)').run(d.id, local, JSON.stringify(targets), Date.now()).lastInsertRowid;
  logEvent('mail-alias-add', { ...meta, detail: (local || '*') + '@' + d.name + ' → ' + targets.join(', ') });
  await sync();
  return aliasView(aliasRow(id));
}
export async function updateAlias(id, b, meta = {}) {
  const a = aliasRow(id);
  const targets = targetsOf(b.targets);
  db.prepare('UPDATE mail_aliases SET targets = ? WHERE id = ?').run(JSON.stringify(targets), a.id);
  logEvent('mail-alias-edit', { ...meta, detail: (a.local || '*') + '@' + a.domain + ' → ' + targets.join(', ') });
  await sync();
  return aliasView(aliasRow(a.id));
}
export async function removeAlias(id, meta = {}) {
  const a = aliasRow(id);
  db.prepare('DELETE FROM mail_aliases WHERE id = ?').run(a.id);
  logEvent('mail-alias-remove', { ...meta, detail: (a.local || '*') + '@' + a.domain });
  await sync();
}

/* ---------- DNS ---------- */
/** настройки доставки: отправка по IPv6 (по умолчанию выкл — у VPS IPv6 обычно без PTR, и Gmail кладёт такие письма в спам) */
export const deliverSettings = () => ({ ipv6: false, ...(getSetting('mail.deliver', {}) || {}) });
export async function setDeliver(b = {}) {
  const s = deliverSettings();
  if (b.ipv6 !== undefined) s.ipv6 = !!b.ipv6;
  setSetting('mail.deliver', s);
  await sync();
  return s;
}
const spfValue = (ip, st) => {
  const v6 = st.ipv6 && st.ipv6.out && st.ipv6.addr ? ' ip6:' + st.ipv6.addr : '';
  return 'v=spf1 ' + (ip ? 'ip4:' + ip + ' ' : '') + v6.trim() + (v6 ? ' ' : '') + 'mx -all';
};
export const serverIp = () => config.mailIp || publicIp();
/** записи, которые нужно завести у регистратора для домена */
export function dnsRecords(id) {
  const d = dom(id), h = host(), ip = serverIp(), st = status();
  const dk = st.dkim && st.dkim[d.name];
  const rel = (n) => (n === d.name ? '@' : n.endsWith('.' + d.name) ? n.slice(0, -d.name.length - 1) : n + '.');
  const list = [
    { key: 'mx', type: 'MX', name: '@', value: h, prio: 10, why: 'Куда доставлять почту для домена' },
    { key: 'spf', type: 'TXT', name: '@', value: spfValue(ip, st), why: 'Кому можно отправлять письма от имени домена (SPF). IP сервера прописан явно — так SPF проходит, даже если MX смотрит на другое имя' },
    { key: 'dkim', type: 'TXT', name: SELECTOR + '._domainkey', value: dk ? dk.value : '', why: 'Подпись писем (DKIM) — без неё Gmail и Яндекс кладут в спам', wait: !dk },
    { key: 'dmarc', type: 'TXT', name: '_dmarc', value: `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:postmaster@${d.name}`, why: 'Что делать с письмами, не прошедшими SPF и DKIM (DMARC)' },
  ];
  // A-запись самого сервера почты: имя должно вести прямо на сервер (за Cloudflare — серое облако)
  if (h && (h === d.name || h.endsWith('.' + d.name))) list.unshift({ key: 'a', type: 'A', name: rel(h), value: ip, why: 'Адрес сервера почты. В Cloudflare — только «DNS only» (серое облако)', cf: true });
  return { domain: d.name, display: show(d.name), host: h, ip, records: list, ptr: { ip, value: h, why: 'Обратная запись (PTR) — задаётся у хостера, в панели сервера' } };
}
function resolver() {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  if (config.dnsServers) r.setServers(config.dnsServers.split(/[\s,]+/).filter(Boolean));
  return r;
}
const txtJoin = (rows) => rows.map((r) => r.join(''));
const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/;$/, '').toLowerCase();
const fqdn = (name, domain) => (name === '@' ? domain : name.endsWith('.') ? name.slice(0, -1) : name + '.' + domain);
/** проверить записи вживую: ok / warn / bad / wait (ещё нет ключа) */
export async function dnsCheck(id) {
  const info = dnsRecords(id);
  const r = resolver();
  const q = async (fn) => { try { return await fn(); } catch (e) { return e.code === 'ENODATA' || e.code === 'ENOTFOUND' ? [] : { error: e.code || e.message }; } };
  const out = [];
  for (const rec of info.records) {
    const name = fqdn(rec.name, info.domain);
    let found = [], state = 'bad', note = '';
    if (rec.type === 'A') {
      found = await q(() => r.resolve4(name));
      if (Array.isArray(found)) {
        state = found.includes(rec.value) ? 'ok' : found.length ? 'bad' : 'bad';
        if (found.length && !found.includes(rec.value)) note = 'Имя ведёт не на этот сервер' + (config.cloudflare ? ' — в Cloudflare включите «DNS only» (серое облако)' : '');
      }
    } else if (rec.type === 'MX') {
      found = await q(() => r.resolveMx(name));
      if (Array.isArray(found)) {
        found = found.sort((a, b) => a.priority - b.priority).map((x) => x.priority + ' ' + x.exchange.replace(/\.$/, ''));
        const ex = found.map((x) => x.split(' ')[1].toLowerCase());
        state = ex.includes(rec.value) ? (ex[0] === rec.value ? 'ok' : 'warn') : 'bad';
        if (state === 'warn') note = 'Есть MX с более высоким приоритетом — почта может уходить туда';
        if (state === 'bad' && found.length) note = 'MX ведёт на другой сервер';
      }
    } else {
      found = await q(() => r.resolveTxt(name));
      if (Array.isArray(found)) {
        found = txtJoin(found);
        if (rec.key === 'spf') {
          const spf = found.filter((t) => /^v=spf1\b/i.test(t));
          if (spf.length > 1) { state = 'bad'; note = 'Записей SPF несколько — должна быть одна'; }
          else if (spf.length) {
            const s = spf[0].toLowerCase();
            state = /\bmx\b|\ba:/.test(s) || s.includes('ip4:' + info.ip) ? 'ok' : 'warn';
            if (state === 'warn') note = 'SPF есть, но в нём нет этого сервера (mx или ip4:' + info.ip + ')';
          }
          found = spf.length ? spf : found;
        } else if (rec.key === 'dkim') {
          if (rec.wait) { state = 'wait'; note = 'Ключ DKIM появится после первой синхронизации почты'; }
          else state = found.some((t) => norm(t) === norm(rec.value)) ? 'ok' : found.length ? 'bad' : 'bad';
          if (state === 'bad' && found.length) note = 'Ключ в DNS не совпадает с ключом сервера';
        } else if (rec.key === 'dmarc') {
          const dm = found.filter((t) => /^v=DMARC1/i.test(t));
          state = dm.length === 1 ? 'ok' : dm.length > 1 ? 'bad' : 'bad';
          if (dm.length > 1) note = 'Записей DMARC несколько — должна быть одна';
          found = dm.length ? dm : found;
        }
      }
    }
    if (!Array.isArray(found)) { note = 'DNS не ответил: ' + found.error; state = 'bad'; found = []; }
    if (state === 'bad' && !found.length && !note) note = 'Записи нет';
    out.push({ ...rec, fqdn: name, found, state, note });
  }
  let ptr = { ...info.ptr, found: [], state: 'bad', note: '' };
  if (info.ip) {
    const f = await q(() => r.reverse(info.ip));
    if (Array.isArray(f)) { ptr.found = f.map((x) => x.replace(/\.$/, '')); ptr.state = ptr.found.includes(info.host) ? 'ok' : 'bad'; if (!f.length) ptr.note = 'Записи нет — попросите хостера или задайте в панели сервера'; else if (ptr.state === 'bad') ptr.note = 'PTR ведёт на ' + ptr.found[0] + ', а нужно ' + info.host; }
    else ptr.note = 'DNS не ответил: ' + f.error;
  } else ptr.note = 'Не удалось узнать внешний IP сервера';
  const all = [...out, ptr];
  return { ...info, records: out, ptr, checked: Date.now(), ok: all.every((x) => x.state === 'ok') };
}

/* ---------- доставляемость: всё, из-за чего письма уходят в спам ---------- */
// чёрные списки IP: самые влиятельные. Spamhaus не отвечает на запросы через публичные DNS (Google, Cloudflare) —
// тогда он возвращает 127.255.255.x: это «не знаю», а не «в списке».
const IP_LISTS = [
  ['zen.spamhaus.org', 'Spamhaus ZEN', 'https://check.spamhaus.org/'],
  ['b.barracudacentral.org', 'Barracuda', 'https://www.barracudacentral.org/lookups'],
  ['bl.spamcop.net', 'SpamCop', 'https://www.spamcop.net/bl.shtml'],
  ['psbl.surriel.com', 'PSBL', 'https://psbl.org/'],
  ['bl.mailspike.net', 'Mailspike', 'https://mailspike.org/'],
  ['dnsbl-1.uceprotect.net', 'UCEPROTECT 1', 'https://www.uceprotect.net/en/rblcheck.php'],
];
const DOMAIN_LISTS = [['dbl.spamhaus.org', 'Spamhaus DBL', 'https://check.spamhaus.org/'], ['multi.surbl.org', 'SURBL', 'https://www.surbl.org/surbl-analysis']];
// зоны, где много одноразовых доменов: фильтры относятся к ним строже, репутацию приходится «прогревать»
const YOUNG_TLD = /\.(bio|xyz|top|online|site|store|shop|club|icu|live|click|link|fun|space|website|buzz|info|pro|life|world|tech|cfd|sbs|rest|bar)$/;
const NOT_LISTED = new Set(['ENOTFOUND', 'ENODATA']);
async function inList(r, name) {
  try {
    const a = await r.resolve4(name);
    if (a.some((x) => /^127\.255\.255\./.test(x) || x === '127.0.0.255')) return { state: 'unknown', codes: a };
    return a.length ? { state: 'listed', codes: a } : { state: 'clean' };
  } catch (e) { return NOT_LISTED.has(e.code) ? { state: 'clean' } : { state: 'unknown', error: e.code || e.message }; }
}
export async function deliverability(id) {
  const dns = await dnsCheck(id);
  const st = status(), r = resolver();
  const { ip, host: h, domain: d } = dns;
  const checks = [];
  const add = (group, key, state, title, note = '', fix = '', extra = {}) => checks.push({ group, key, state, title, note, fix, ...extra });
  const rec = (k) => dns.records.find((x) => x.key === k);

  // ----- подлинность: SPF, DKIM, DMARC -----
  const spf = rec('spf'), dkim = rec('dkim'), dmarc = rec('dmarc');
  add('auth', 'spf', spf.state, 'SPF — сервер имеет право слать от домена', spf.state === 'ok' ? 'Есть, этот сервер в нём' : spf.note, spf.state === 'ok' ? '' : 'Заведи TXT-запись «@» со значением: ' + spf.value);
  add('auth', 'dkim', dkim.state === 'wait' ? 'warn' : dkim.state, 'DKIM — письма подписаны', dkim.state === 'ok' ? 'Ключ в DNS совпадает с ключом сервера, письма подписываются' : dkim.note,
    dkim.state === 'ok' ? '' : 'Заведи TXT-запись «' + SELECTOR + '._domainkey» из раздела DNS-записи');
  if (dmarc.state === 'ok') {
    const v = (dmarc.found[0] || '').toLowerCase(), pol = (/\bp=(\w+)/.exec(v) || [])[1] || '';
    add('auth', 'dmarc', pol === 'none' ? 'warn' : 'ok', 'DMARC — политика домена', pol === 'none' ? 'Стоит p=none: проверки есть, но Gmail считает домен «необязательным» и доверяет меньше' : 'Политика p=' + pol,
      pol === 'none' ? 'Поменяй на: ' + dmarc.value : '');
  } else add('auth', 'dmarc', 'bad', 'DMARC — политика домена', dmarc.note || 'Записи нет', 'Заведи TXT «_dmarc»: ' + dmarc.value);
  const mx = rec('mx');
  add('auth', 'mx', mx.state, 'MX — почта для домена приходит сюда', mx.state === 'ok' ? 'MX → ' + h : mx.note, mx.state === 'ok' ? '' : 'MX «@» → ' + h + ' (приоритет 10)');

  // ----- сервер: PTR, прямая запись, HELO, IPv6, порт 25, сертификат -----
  const ptr = dns.ptr;
  add('server', 'ptr', ptr.state, 'PTR — обратная запись IP', ptr.state === 'ok' ? ip + ' → ' + h : ptr.note, ptr.state === 'ok' ? '' : 'В панели хостера (раздел сети / rDNS) поставь для ' + ip + ' имя ' + h);
  let fcr = 'bad', fcrNote = 'Нет PTR — нечего сверять';
  if (ptr.found.length) {
    try { const a = await r.resolve4(ptr.found[0]); fcr = a.includes(ip) ? 'ok' : 'bad'; fcrNote = fcr === 'ok' ? ptr.found[0] + ' → ' + ip + ' и обратно' : ptr.found[0] + ' ведёт на ' + (a.join(', ') || 'ничего') + ', а не на ' + ip; }
    catch (e) { fcrNote = ptr.found[0] + ' не резолвится (' + (e.code || e.message) + ')'; }
  }
  add('server', 'fcrdns', fcr, 'Прямая и обратная запись сходятся (FCrDNS)', fcrNote, fcr === 'ok' ? '' : 'A-запись ' + h + ' должна вести на ' + ip + ', а PTR ' + ip + ' — на ' + h);
  const v6 = st.ipv6 || null;
  if (!v6) add('server', 'ipv6', 'warn', 'IPv6', 'Служба почты ещё не сообщила про IPv6 — обнови почту', '');
  else if (!v6.has) add('server', 'ipv6', 'ok', 'IPv6', 'IPv6 у сервера нет — письма уходят по IPv4');
  else if (!v6.out) add('server', 'ipv6', 'ok', 'IPv6', 'IPv6 есть (' + v6.addr + '), но письма уходят только по IPv4 — так надёжнее', '', { ipv6: v6 });
  else {
    let p6 = [];
    try { p6 = (await r.reverse(v6.addr)).map((x) => x.replace(/\.$/, '')); } catch { /* нет PTR */ }
    const spfHas = (spf.found || []).some((t) => t.toLowerCase().includes('ip6:'));
    const good = p6.includes(h) && spfHas;
    add('server', 'ipv6', good ? 'ok' : 'bad', 'IPv6', good ? 'Письма идут и по IPv6: PTR и SPF на месте' : 'Письма идут по IPv6 (' + v6.addr + '), но ' + [!p6.includes(h) ? 'у него нет PTR на ' + h : '', !spfHas ? 'его нет в SPF' : ''].filter(Boolean).join(' и ') + ' — Gmail за это кладёт в спам',
      good ? '' : 'Проще всего выключить отправку по IPv6 (переключатель ниже)', { ipv6: v6 });
  }
  const p25 = st.port25 && st.port25.state;
  add('server', 'port25', p25 === 'open' ? 'ok' : p25 === 'blocked' ? 'bad' : 'warn', 'Исходящий порт 25', p25 === 'open' ? 'Открыт — письма уходят напрямую' : p25 === 'blocked' ? 'Хостер закрыл порт 25 — письма не уходят вовсе' : 'Ещё не проверен', p25 === 'blocked' ? 'Попроси хостера открыть исходящий 25-й порт' : '');
  const tls = st.tls || {};
  const until = tls.until ? Date.parse(tls.until) : 0;
  add('server', 'tls', tls.source === 'caddy' && until > Date.now() + 7 * 864e5 ? 'ok' : 'warn', 'Шифрование (TLS)', tls.source === 'caddy' ? 'Сертификат Let’s Encrypt' + (until ? ' до ' + new Date(until).toLocaleDateString('ru-RU') : '') : 'Временный сертификат — Gmail всё равно шифрует, но показывает предупреждение получателю', tls.source === 'caddy' ? '' : 'A-запись ' + h + ' → ' + ip + ' и открытый порт 80, чтобы Caddy получил сертификат');
  const q = st.queue || {};
  if (q.deferred) add('server', 'queue', 'bad', 'Застрявшие письма', 'Отложено: ' + q.deferred + '. Ответ получателя — ниже, там обычно прямо написано, чего не хватает', '', { reasons: q.reasons || [] });
  else add('server', 'queue', 'ok', 'Очередь', 'Застрявших писем нет');

  // ----- репутация: чёрные списки -----
  const rev = ip ? ip.split('.').reverse().join('.') : '';
  const ipRes = ip ? await Promise.all(IP_LISTS.map(async ([zone, name, url]) => ({ zone, name, url, ...(await inList(r, rev + '.' + zone)) }))) : [];
  const domRes = await Promise.all(DOMAIN_LISTS.map(async ([zone, name, url]) => ({ zone, name, url, ...(await inList(r, d + '.' + zone)) })));
  const lists = [...ipRes.map((x) => ({ ...x, what: ip })), ...domRes.map((x) => ({ ...x, what: d }))];
  const listed = lists.filter((x) => x.state === 'listed');
  add('rep', 'lists', listed.length ? 'bad' : lists.some((x) => x.state === 'unknown') ? 'warn' : 'ok', 'Чёрные списки',
    listed.length ? 'В списках: ' + listed.map((x) => x.name + ' (' + x.what + ')').join(', ') : lists.some((x) => x.state === 'unknown') ? 'Чисто там, где удалось проверить; часть списков не ответила' : 'Ни IP, ни домена нет в ' + lists.length + ' главных списках',
    listed.length ? 'Открой страницу списка и запроси удаление (delist) — обычно это форма на пару минут' : '', { lists });
  if (YOUNG_TLD.test(d)) add('rep', 'tld', 'info', 'Зона домена', 'Домен в зоне .' + d.split('.').pop() + ' — в таких зонах много одноразовых доменов, поэтому Gmail поначалу осторожен. Это лечится репутацией: письма живым людям, ответы, «Не спам»', '');
  add('rep', 'warm', 'info', 'Репутация домена', 'Новый домен и новый IP Gmail «прогревает» 2–4 недели: чем больше на твои письма отвечают и вынимают из спама, тем быстрее уходит в «Входящие»', '');

  const scored = checks.filter((c) => c.state !== 'info');
  const score = scored.length ? Math.round(10 * scored.reduce((n, c) => n + (c.state === 'ok' ? 1 : c.state === 'warn' ? 0.5 : 0), 0) / scored.length) : 0;
  return { domain: d, display: dns.display, host: h, ip, score, checks, ipv6: v6, deliver: deliverSettings(), checked: Date.now() };
}

/** письмо для проверки: на mail-tester.com или себе в Gmail — там видно SPF/DKIM/DMARC и оценку */
export async function testSend(b = {}) {
  const box = boxView(boxRow(b.box));
  const to = cleanAddr(b.to);
  const WM = await import('./webmail.js');
  await WM.send(box, { to, subject: 'Проверка почты ' + show(box.addr.split('@')[1]),
    text: 'Привет!\n\nЭто проверочное письмо с ' + box.display + ' — проверяю, что почта доходит и подпись в порядке.\n\nЕсли оно попало в спам, нажми «Не спам» — это помогает.\n\n— ' + (box.name || box.display) + '\n' });
  return { ok: true, to };
}

/** при запуске: записать mail.json (служба применит его и ответит статусом — ключи DKIM, сертификат) */
export function startMail() {
  if (!enabled()) return;
  master();
  sync().catch((e) => console.error('mail:', e.message));
}
