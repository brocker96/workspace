// Веб-почта: чтение и отправка прямо в Workspace. Читаем через IMAP самого Dovecot как «адрес*workspace»
// (master-пароль, только с 127.0.0.1), отправляем через Postfix на 127.0.0.1:25 — Rspamd ставит подпись DKIM,
// копия ложится в «Отправленные». HTML писем отдаётся отдельной страницей со своей CSP: без скриптов,
// в песочнице, внешние картинки — только по кнопке. Уведомления о новых письмах — в Telegram.
import { getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import * as M from './mail.js';
import { notify, tg } from './telegram.js';
import { inQuiet } from './monitor.js';

let libs = null;
async function L() {
  if (!libs) {
    const [imf, mp, mc, ap, nm] = await Promise.all([import('imapflow'), import('mailparser'), import('nodemailer/lib/mail-composer'), import('nodemailer/lib/addressparser'), import('nodemailer')]);
    libs = { ImapFlow: imf.ImapFlow, simpleParser: mp.simpleParser, MailComposer: mc.default, addressparser: ap.default, nodemailer: nm.default };
  }
  return libs;
}

/* ---------- соединения IMAP: одно на ящик, закрывается через 3 минуты без дела ---------- */
const conns = new Map(); // boxId → { client, timer, ready }
async function client(box) {
  const c = conns.get(box.id);
  if (c && c.client.usable) { clearTimeout(c.timer); c.timer = setTimeout(() => drop(box.id), 180000); return c.client; }
  if (c) drop(box.id);
  const { ImapFlow } = await L();
  const cl = new ImapFlow({ host: config.imapHost, port: 993, secure: true, tls: { rejectUnauthorized: false, servername: M.host() || undefined },
    auth: { user: box.addr + '*workspace', pass: M.master().pw }, logger: false, disableAutoIdle: true, connectionTimeout: 10000 });
  cl.on('error', () => drop(box.id));
  cl.on('close', () => { if (conns.get(box.id)?.client === cl) conns.delete(box.id); });
  try { await cl.connect(); } catch (e) { fail(502, 'Почтовый сервер не пускает: ' + (e.responseText || e.message)); }
  conns.set(box.id, { client: cl, timer: setTimeout(() => drop(box.id), 180000) });
  return cl;
}
export function drop(id) { const c = conns.get(id); if (!c) return; conns.delete(id); clearTimeout(c.timer); c.client.logout().catch(() => c.client.close()); }
export const dropAll = () => [...conns.keys()].forEach(drop);

/** ящик, который можно открыть: владельцу — любой */
export function boxOf(id) { return M.mailboxOf(id); }
async function withFolder(box, folder, fn, { write = false } = {}) {
  const cl = await client(box);
  let lock;
  try { lock = await cl.getMailboxLock(String(folder || 'INBOX'), { readOnly: !write }); } catch (e) { fail(404, 'Нет такой папки: ' + folder); }
  try {
    // папка могла остаться открытой с прошлого раза — NOOP подтягивает новые письма (EXISTS) от Dovecot
    await cl.noop();
    return await fn(cl);
  } finally { lock.release(); }
}

/* ---------- папки ---------- */
const ORDER = { '\\Inbox': 0, '\\Drafts': 1, '\\Sent': 2, '\\Archive': 3, '\\Junk': 4, '\\Trash': 5 };
const NAMES = { '\\Inbox': 'Входящие', '\\Drafts': 'Черновики', '\\Sent': 'Отправленные', '\\Archive': 'Архив', '\\Junk': 'Спам', '\\Trash': 'Корзина' };
export async function folders(box) {
  const cl = await client(box);
  const list = await cl.list({ statusQuery: { messages: true, unseen: true } });
  return list.filter((f) => !f.flags.has('\\Noselect')).map((f) => ({
    path: f.path, name: NAMES[f.specialUse] || f.name, special: f.specialUse || null, total: f.status?.messages ?? 0, unseen: f.status?.unseen ?? 0,
  })).sort((a, b) => (ORDER[a.special] ?? 9) - (ORDER[b.special] ?? 9) || a.name.localeCompare(b.name));
}
async function specialPath(cl, use) { const f = (await cl.list()).find((x) => x.specialUse === use); return f ? f.path : null; }

/* ---------- список писем ---------- */
const addrList = (l) => (l || []).map((a) => ({ name: a.name || '', address: (a.address || '').toLowerCase() }));
function hasAttach(s) {
  if (!s) return false;
  if (s.disposition === 'attachment') return true;
  return (s.childNodes || []).some(hasAttach);
}
const row = (m) => ({
  uid: m.uid, subject: m.envelope?.subject || '', from: addrList(m.envelope?.from), to: addrList(m.envelope?.to), date: +(m.envelope?.date || m.internalDate || 0),
  seen: m.flags?.has('\\Seen') || false, flagged: m.flags?.has('\\Flagged') || false, answered: m.flags?.has('\\Answered') || false,
  attach: hasAttach(m.bodyStructure), size: m.size || 0,
});
export async function messages(box, { folder = 'INBOX', page = 1, q = '', unread = false, size = 50 } = {}) {
  page = Math.max(1, +page || 1); size = Math.min(100, Math.max(10, +size || 50));
  return withFolder(box, folder, async (cl) => {
    const total = cl.mailbox.exists;
    const fields = { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, internalDate: true };
    let uids = null, count = total;
    q = String(q || '').trim().slice(0, 200);
    if (q || unread) {
      const crit = {};
      if (q) crit.or = [{ subject: q }, { from: q }, { to: q }, { body: q }];
      if (unread) crit.seen = false;
      uids = ((await cl.search(crit, { uid: true })) || []).sort((a, b) => b - a);
      count = uids.length;
      uids = uids.slice((page - 1) * size, page * size);
    }
    const out = [];
    if (uids) { if (uids.length) for await (const m of cl.fetch(uids.join(','), fields, { uid: true })) out.push(row(m)); }
    else if (total) {
      const hi = total - (page - 1) * size, lo = Math.max(1, hi - size + 1);
      if (hi >= 1) for await (const m of cl.fetch(lo + ':' + hi, fields)) out.push(row(m));
    }
    out.sort((a, b) => b.uid - a.uid);
    return { folder, page, size, total: count, messages: out };
  });
}

/* ---------- одно письмо ---------- */
const cache = new Map(); // ключ → разобранное письмо (последние 30)
async function parsed(box, folder, uid) {
  const key = box.id + '|' + folder + '|' + uid;
  if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
  const { simpleParser } = await L();
  const msg = await withFolder(box, folder, (cl) => cl.fetchOne(String(+uid), { source: true, flags: true, uid: true }, { uid: true }));
  if (!msg || !msg.source) fail(404, 'Письмо не найдено — возможно, его уже переместили');
  const p = await simpleParser(msg.source, { skipTextToHtml: true });
  const v = { p, flags: msg.flags, size: msg.source.length };
  cache.set(key, v);
  if (cache.size > 30) cache.delete(cache.keys().next().value);
  return v;
}
const REMOTE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*(https?:)?\/\//i;
const addrs = (a) => (a ? (Array.isArray(a) ? a : [a]).flatMap((x) => x.value || []) : []).map((x) => ({ name: x.name || '', address: (x.address || '').toLowerCase() }));
export async function message(box, folder, uid) {
  const { p, flags, size } = await parsed(box, folder, uid);
  if (!flags.has('\\Seen')) {
    await withFolder(box, folder, (cl) => cl.messageFlagsAdd(String(+uid), ['\\Seen'], { uid: true }), { write: true }).catch(() => {});
    flags.add('\\Seen');
  }
  return {
    uid: +uid, folder, subject: p.subject || '', from: addrs(p.from), to: addrs(p.to), cc: addrs(p.cc), replyTo: addrs(p.replyTo), date: +(p.date || 0),
    messageId: p.messageId || '', references: [].concat(p.references || []), inReplyTo: p.inReplyTo || '',
    text: p.text || '', html: !!p.html, remoteImages: !!(p.html && REMOTE.test(p.html)), size,
    flagged: flags.has('\\Flagged'), answered: flags.has('\\Answered'),
    spam: (p.headers.get('x-spam') || '').toString().toLowerCase() === 'yes',
    attachments: p.attachments.map((a, i) => ({ i, name: a.filename || 'файл-' + (i + 1), type: a.contentType, size: a.size, inline: !!a.related })).filter((a) => !a.inline),
  };
}
/** HTML письма отдельной страницей: CSP без скриптов и форм, песочница; внешние картинки — только при images */
export async function html(box, folder, uid, images, res) {
  const { p } = await parsed(box, folder, uid);
  // cid:-картинки mailparser уже заменил на data:; скрипты, формы и обработчики CSP всё равно не пустит
  const body = (p.html || '').replace(/<script\b[\s\S]*?<\/script\s*>/gi, '').replace(/<meta\b[^>]*http-equiv[^>]*>/gi, '');
  const head = '<meta charset="utf-8"><meta name="referrer" content="no-referrer"><base target="_blank">'
    + '<style>html{background:#fff;color:#111}body{margin:12px;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>';
  const csp = ["default-src 'none'", "style-src 'unsafe-inline'", images ? 'img-src data: https: http:' : 'img-src data:', 'font-src data:', "base-uri 'none'", "form-action 'none'",
    "frame-ancestors 'self'", 'sandbox allow-popups allow-popups-to-escape-sandbox'].join('; ');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': csp, 'x-frame-options': 'SAMEORIGIN', 'referrer-policy': 'no-referrer' });
  res.end('<!doctype html><html><head>' + head + '</head><body>' + body + '</body></html>');
}
export async function attachment(box, folder, uid, i, res) {
  const { p } = await parsed(box, folder, uid);
  const a = p.attachments[+i];
  if (!a) fail(404, 'Нет такого вложения');
  const name = a.filename || 'attachment';
  // всё, что браузер мог бы выполнить, — только скачиванием
  const safe = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain)$/i.test(a.contentType || '');
  res.writeHead(200, { 'content-type': safe ? a.contentType : 'application/octet-stream', 'content-length': a.content.length, 'cache-control': 'no-store',
    'content-disposition': (safe ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(name), 'content-security-policy': "default-src 'none'; img-src data:; sandbox" });
  res.end(a.content);
}
export async function raw(box, folder, uid, res) {
  const src = await withFolder(box, folder, (cl) => cl.fetchOne(String(+uid), { source: true }, { uid: true }));
  if (!src || !src.source) fail(404, 'Письмо не найдено');
  res.writeHead(200, { 'content-type': 'message/rfc822', 'content-disposition': 'attachment; filename="message-' + uid + '.eml"', 'cache-control': 'no-store' });
  res.end(src.source);
}

/* ---------- действия ---------- */
const uidSet = (uids) => { const l = (Array.isArray(uids) ? uids : [uids]).map(Number).filter((x) => Number.isInteger(x) && x > 0); if (!l.length) fail(400, 'Не выбраны письма'); return l.slice(0, 1000).join(','); };
export async function flags(box, folder, b) {
  const set = uidSet(b.uids);
  await withFolder(box, folder, async (cl) => {
    for (const [k, f] of [['seen', '\\Seen'], ['flagged', '\\Flagged']]) {
      if (b[k] === true) await cl.messageFlagsAdd(set, [f], { uid: true });
      if (b[k] === false) await cl.messageFlagsRemove(set, [f], { uid: true });
    }
  }, { write: true });
  forget(box, folder);
}
export async function move(box, folder, b) {
  const set = uidSet(b.uids);
  const to = String(b.to || '');
  if (!to || to === folder) fail(400, 'Куда переместить?');
  await withFolder(box, folder, (cl) => cl.messageMove(set, to, { uid: true }), { write: true });
  forget(box, folder);
}
/** удалить: в «Корзину», а из «Корзины» и «Спама» — насовсем */
export async function remove(box, folder, b) {
  const set = uidSet(b.uids);
  const cl = await client(box);
  const trash = await specialPath(cl, '\\Trash');
  const junk = await specialPath(cl, '\\Junk');
  await withFolder(box, folder, async (c) => {
    if (!trash || folder === trash || folder === junk || b.forever) await c.messageDelete(set, { uid: true });
    else await c.messageMove(set, trash, { uid: true });
  }, { write: true });
  forget(box, folder);
}
/** «Это спам» / «Не спам»: учим байесовский фильтр Rspamd на исходнике письма и переносим в «Спам» или во «Входящие».
 *  Если Rspamd недоступен — письмо всё равно переносим, а в ответе говорим, что фильтр не научился. */
async function learn(kind, source) {
  try {
    const r = await fetch(config.mailRspamd.replace(/\/$/, '') + '/learn' + kind, { method: 'POST', body: source, signal: AbortSignal.timeout(15000) });
    // 204 без тела — Rspamd пропустил письмо (слишком короткое и т. п.), это не поломка
    if (r.status === 204) return 'short';
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.success) return 'ok';
    // уже учили этим же письмом — не ошибка (Rspamd сам переучивает, если раньше было наоборот)
    if (/already learned/i.test(j.error || '')) return 'ok';
    // в письме меньше ~11 слов — байесовскому фильтру не на чем учиться; это не поломка
    if (/less tokens than required/i.test(j.error || '')) return 'short';
    return 'fail';
  } catch { return 'fail'; }
}
export async function spam(box, folder, b) {
  const set = uidSet(b.uids);
  const isSpam = b.spam !== false;
  const cl = await client(box);
  const junk = await specialPath(cl, '\\Junk');
  const to = isSpam ? junk : 'INBOX';
  if (isSpam && !junk) fail(500, 'В ящике нет папки «Спам»');
  let learned = 0, failed = 0, short = 0;
  await withFolder(box, folder, async (c) => {
    const list = [];
    for await (const m of c.fetch(set, { uid: true, source: true }, { uid: true })) list.push(m);
    // по одному: Rspamd учится быстро, а держать в памяти сотню больших писем не хочется
    for (const m of list.slice(0, 100)) {
      if (!m.source) continue;
      const res = await learn(isSpam ? 'spam' : 'ham', m.source);
      if (res === 'ok') learned++; else if (res === 'short') short++; else failed++;
    }
    if (isSpam) await c.messageFlagsAdd(set, ['\\Seen'], { uid: true });
    if (folder !== to) await c.messageMove(set, to, { uid: true });
  }, { write: true });
  forget(box, folder);
  return { ok: true, learned, failed, short, moved: folder !== to ? to : null };
}
function forget(box, folder) { for (const k of cache.keys()) if (k.startsWith(box.id + '|' + folder + '|')) cache.delete(k); }

/* ---------- отправка и черновики ---------- */
const MAX_ATTACH = 25 * 1024 * 1024;
async function recipients(v, what) {
  const { addressparser } = await L();
  const list = (Array.isArray(v) ? v : addressparser(String(v || ''))).map((a) => (typeof a === 'string' ? { address: a, name: '' } : a)).filter((a) => a.address);
  if (list.length > 50) fail(400, 'Слишком много адресов в поле «' + what + '»', what);
  return list.map((a) => ({ name: String(a.name || '').slice(0, 100), address: M.cleanAddr(a.address) }));
}
async function compose(box, b, { draft = false } = {}) {
  const to = await recipients(b.to, 'to'), cc = await recipients(b.cc, 'cc'), bcc = await recipients(b.bcc, 'bcc');
  if (!draft && !to.length && !cc.length && !bcc.length) fail(400, 'Кому отправить?', 'to');
  const atts = [];
  let total = 0;
  for (const a of (b.attachments || []).slice(0, 30)) {
    const content = Buffer.from(String(a.data || ''), 'base64');
    total += content.length;
    atts.push({ filename: String(a.name || 'файл').slice(0, 200), contentType: a.type || undefined, content });
  }
  // переслать: вложения исходного письма — с сервера, без скачивания в браузер
  if (b.forward && b.forward.uid) {
    const { p } = await parsed(box, String(b.forward.folder || 'INBOX'), b.forward.uid);
    for (const a of p.attachments) if (!a.related) { total += a.size; atts.push({ filename: a.filename, contentType: a.contentType, content: a.content }); }
  }
  if (total > MAX_ATTACH) fail(413, 'Вложения больше 25 МБ — почтовые сервисы такое не примут');
  const from = { name: box.name || '', address: box.addr };
  const opts = {
    from, to, cc, bcc: draft ? bcc : undefined, subject: String(b.subject || '').slice(0, 500), text: String(b.text || ''),
    attachments: atts, inReplyTo: b.inReplyTo || undefined, references: b.references && b.references.length ? [].concat(b.references).slice(-20) : undefined,
  };
  if (b.html) opts.html = String(b.html);
  const { MailComposer } = await L();
  const msg = new MailComposer(opts).compile();
  msg.keepBcc = false;
  return { buf: await msg.build(), envelope: { from: box.addr, to: [...to, ...cc, ...bcc].map((a) => a.address) } };
}
export async function send(box, b) {
  if (!box.active) fail(403, 'Вход в ящик отключён');
  const { buf, envelope } = await compose(box, b);
  const { nodemailer } = await L();
  const [h, port] = (config.mailSmtp || '127.0.0.1:25').split(':');
  const tr = nodemailer.createTransport({ host: h, port: +port || 25, secure: false, tls: { rejectUnauthorized: false }, name: M.host() || 'localhost' });
  try { await tr.sendMail({ envelope, raw: buf }); }
  catch (e) { fail(502, 'Почтовый сервер не принял письмо: ' + (e.response || e.message)); }
  const cl = await client(box);
  const sent = await specialPath(cl, '\\Sent');
  if (sent) await cl.append(sent, buf, ['\\Seen']).catch(() => {});
  if (b.reply && b.reply.uid) await withFolder(box, String(b.reply.folder || 'INBOX'), (c) => c.messageFlagsAdd(String(+b.reply.uid), ['\\Answered'], { uid: true }), { write: true }).catch(() => {});
  if (b.draftUid) await dropDraft(box, b.draftUid);
  return { ok: true, to: envelope.to };
}
async function dropDraft(box, uid) {
  const cl = await client(box);
  const drafts = await specialPath(cl, '\\Drafts');
  if (drafts) await withFolder(box, drafts, (c) => c.messageDelete(String(+uid), { uid: true }), { write: true }).catch(() => {});
}
export async function saveDraft(box, b) {
  const { buf } = await compose(box, b, { draft: true });
  const cl = await client(box);
  const drafts = await specialPath(cl, '\\Drafts');
  if (!drafts) fail(500, 'Нет папки «Черновики»');
  const r = await cl.append(drafts, buf, ['\\Draft', '\\Seen']);
  if (b.draftUid) await dropDraft(box, b.draftUid);
  return { uid: r && r.uid ? r.uid : null };
}
/** черновик для правки: поля как у формы */
export async function draft(box, uid) {
  const cl = await client(box);
  const drafts = await specialPath(cl, '\\Drafts');
  const { p } = await parsed(box, drafts, uid);
  const join = (a) => addrs(a).map((x) => (x.name ? `${x.name} <${x.address}>` : x.address)).join(', ');
  return { uid: +uid, to: join(p.to), cc: join(p.cc), bcc: join(p.bcc), subject: p.subject || '', text: p.text || '', inReplyTo: p.inReplyTo || '', references: [].concat(p.references || []) };
}

/* ---------- уведомления в Telegram о новых письмах ---------- */
export const notifyBoxes = () => getSetting('mail.notify', []) || [];
export function setNotify(boxId, on) {
  const l = new Set(notifyBoxes());
  if (on) l.add(+boxId); else l.delete(+boxId);
  setSetting('mail.notify', [...l]);
}
const lastUid = new Map(); // boxId → uidNext при прошлой проверке
const unseen = new Map(); // boxId → непрочитанных во «Входящих»
/** непрочитанные во «Входящих» у ящиков пользователя (владелец — свои ящики, гость — выданные ему) */
export function unseenFor(uid = null) {
  let n = 0;
  for (const [id, c] of unseen) { let b; try { b = M.mailboxOf(id); } catch { continue; } if (b.active && (b.user_id ?? null) === uid) n += c; }
  return n;
}
let polling = false;
/** проверить один ящик: новые письма → уведомление (и в Telegram, если включено), счётчик непрочитанных */
async function pollBox(box, tgOn) {
  const cl = await client(box);
  // если папка открыта в этом соединении, Dovecot отвечает на STATUS по её снимку — NOOP подтягивает новые письма
  if (cl.mailbox) await cl.noop();
  const st = await cl.status('INBOX', { uidNext: true, unseen: true });
  const changed = unseen.get(box.id) !== (st.unseen || 0);
  unseen.set(box.id, st.unseen || 0);
  const prev = lastUid.get(box.id);
  lastUid.set(box.id, st.uidNext);
  if (prev == null || st.uidNext <= prev) return changed;
  const items = [];
  await withFolder(box, 'INBOX', async (c) => {
    for await (const m of c.fetch(prev + ':*', { uid: true, envelope: true, flags: true }, { uid: true })) if (m.uid >= prev && !m.flags.has('\\Seen')) items.push(m);
  });
  if (!items.length) return changed;
  const who = (m) => { const f = (m.envelope.from || [])[0] || {}; return { name: f.name || f.address || '?', addr: f.address || '' }; };
  const subj = (m) => (m.envelope.subject || '(без темы)').slice(0, 150);
  const N = await import('./notify.js');
  const one = items.length === 1 ? items[0] : null;
  await N.notify({ user: box.user_id ?? null, mod: 'mail', level: 'info', tag: 'mail:' + box.id,
    title: one ? '✉️ ' + who(one).name : '✉️ Новых писем: ' + items.length,
    body: one ? subj(one) + '\n' + box.display : items.slice(0, 4).map((m) => who(m).name + ' — ' + subj(m)).join('\n') + (items.length > 4 ? '\n…и ещё ' + (items.length - 4) : '') + '\n' + box.display,
    url: '#/m/mail?box=' + box.id + (one ? '&uid=' + one.uid : '') });
  if (tgOn) {
    const url = config.domain ? 'https://' + config.domain + '/#/m/mail' : null;
    const lines = items.slice(0, 5).map((m) => { const f = who(m); return '• <b>' + tg.esc(f.name) + '</b>' + (f.addr && f.addr !== f.name ? ' <i>' + tg.esc(f.addr) + '</i>' : '') + '\n  ' + tg.esc(subj(m)); });
    const more = items.length > 5 ? '\n…и ещё ' + (items.length - 5) : '';
    await notify('📬 <b>' + (items.length === 1 ? 'Новое письмо' : 'Новых писем: ' + items.length) + '</b> → ' + tg.esc(box.display) + '\n\n' + lines.join('\n') + more,
      { app: false, silent: inQuiet(), buttons: url ? [[{ text: 'Открыть почту', url }]] : undefined });
  }
  return true;
}
export async function poll() {
  if (polling || !M.enabled()) return;
  polling = true;
  let changed = false;
  try {
    const tgOn = new Set(notifyBoxes());
    for (const box of M.overview().mailboxes) {
      if (!box.active) { if (unseen.delete(box.id)) changed = true; continue; }
      try { if (await pollBox(box, tgOn.has(box.id))) changed = true; } catch { /* ящик недоступен — попробуем в следующий раз */ }
    }
  } finally { polling = false; }
  if (changed) { const N = await import('./notify.js'); N.refreshAllBadges(); }
}
/** прочитал/переложил/удалил — пересчитать непрочитанные этого ящика сразу, без ожидания опроса */
export async function poke(boxId) {
  try {
    const box = M.mailboxOf(boxId), cl = await client(box);
    if (cl.mailbox) await cl.noop();
    const st = await cl.status('INBOX', { unseen: true });
    if (unseen.get(box.id) === (st.unseen || 0)) return;
    unseen.set(box.id, st.unseen || 0);
    const N = await import('./notify.js'); N.refreshBadges(box.user_id ?? null);
  } catch { /* не страшно — поправит опрос */ }
}
let pollTimer = null;
export function startWebmail() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => poll().catch(() => {}), config.mailPollMs);
  setTimeout(() => poll().catch(() => {}), 3000);
}
