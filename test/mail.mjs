// Тест почты 7a на настоящих Postfix + Dovecot + Rspamd: домены, ящики (пароли SCRAM — их проверяет сам Dovecot),
// пересылки и «всё остальное», postmaster@/abuse@, размер ящика, выключение, вход веб-почты, подпись DKIM,
// удаление почты удалённого ящика, проверка DNS-записей (через маленький свой DNS-сервер).
// Меняет системную почту, поэтому только в одноразовом контейнере: сначала
//   sudo bash deploy/mail-setup.sh --host mail.example.test --no-systemd
// затем  WS_MAIL_SYSTEM_TEST=1 node test/mail.mjs   (от root)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import dgram from 'node:dgram';
import { spawn, execSync } from 'node:child_process'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
if (process.env.WS_MAIL_SYSTEM_TEST !== '1' || process.getuid() !== 0) { console.log('нужны root и WS_MAIL_SYSTEM_TEST=1 (меняет системную почту) — пропускаю'); process.exit(0); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const nodemailer = require('nodemailer'); const { ImapFlow } = require('imapflow');
const PORT = 8817, BASE = 'http://127.0.0.1:' + PORT, DNS_PORT = 15353, HOST = 'mail.example.test', IP = '203.0.113.7';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-mail-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '';

/* ---------- маленький DNS-сервер: A, MX, TXT, PTR из таблицы zone ---------- */
const zone = new Map(); // 'name|TYPE' → [значения]
const T = { 1: 'A', 15: 'MX', 16: 'TXT', 12: 'PTR' };
const nameBuf = (n) => Buffer.concat([...n.replace(/\.$/, '').split('.').map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)])), Buffer.from([0])]);
const dns = dgram.createSocket('udp4').on('message', (msg, rinfo) => {
  let o = 12; const labels = [];
  while (msg[o]) { labels.push(msg.slice(o + 1, o + 1 + msg[o]).toString()); o += msg[o] + 1; }
  const qtype = msg.readUInt16BE(o + 1), qend = o + 5;
  const name = labels.join('.').toLowerCase();
  const vals = zone.get(name + '|' + T[qtype]) || [];
  const answers = vals.map((v) => {
    let rd;
    if (qtype === 1) rd = Buffer.from(v.split('.').map(Number));
    else if (qtype === 15) { const [p, ex] = v.split(' '); rd = Buffer.concat([Buffer.from([p >> 8, p & 255]), nameBuf(ex)]); }
    else if (qtype === 16) { const parts = v.match(/.{1,200}/g); rd = Buffer.concat(parts.map((s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]))); }
    else rd = nameBuf(v);
    const h = Buffer.alloc(12); h.writeUInt16BE(0xc00c, 0); h.writeUInt16BE(qtype, 2); h.writeUInt16BE(1, 4); h.writeUInt32BE(60, 6); h.writeUInt16BE(rd.length, 10);
    return Buffer.concat([h, rd]);
  });
  const known = [...zone.keys()].some((k) => k.startsWith(name + '|'));
  const head = Buffer.from(msg.slice(0, 12));
  head.writeUInt16BE(0x8180 | (known || vals.length ? 0 : 3), 2); // NXDOMAIN, если имени нет совсем
  head.writeUInt16BE(1, 4); head.writeUInt16BE(answers.length, 6); head.writeUInt16BE(0, 8); head.writeUInt16BE(0, 10);
  dns.send(Buffer.concat([head, msg.slice(12, qend), ...answers]), rinfo.port, rinfo.address);
}).bind(DNS_PORT, '127.0.0.1');

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    WS_MAIL_HOST: HOST, WS_MAIL_SYNC: 'python3 ' + path.join(ROOT, 'deploy/mail-sync.py'), WS_MAIL_IP: IP, WS_DNS_SERVERS: '127.0.0.1:' + DNS_PORT },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) {
  srv.kill(); dns.close(); await sleep(500);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2500));
  process.exit(c);
}
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
let cookie = '';
const api = async (m, p, b) => {
  const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let j; try { j = await r.json(); } catch { j = {}; } j._status = r.status; return j;
};
const tls = { rejectUnauthorized: false };
async function imap(user, pass, fn) {
  const c = new ImapFlow({ host: '127.0.0.1', port: 993, secure: true, tls, auth: { user, pass }, logger: false });
  try { await c.connect(); } catch { return null; }
  try { return fn ? await fn(c) : true; } finally { await c.logout().catch(() => {}); }
}
const subjects = (user, pass, box = 'INBOX') => imap(user, pass, async (c) => {
  const l = await c.getMailboxLock(box); const out = [];
  try { for await (const m of c.fetch('1:*', { envelope: true, headers: ['dkim-signature'] })) out.push({ s: m.envelope.subject, dkim: m.headers.toString() }); } catch { /* пусто */ }
  l.release(); return out;
});
const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: 25, secure: false, tls });
const send = (to, subject) => smtp.sendMail({ from: 'tester@example.test', to, subject, text: 'привет' });
const waitFor = async (fn, what, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = await fn(); if (x) return x; await sleep(250); } throw new Error('не дождался: ' + what); };
const maildir = (addr) => path.join('/var/mail/vhosts', addr.split('@')[1], addr.split('@')[0]);

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });

  let o = await api('GET', 'mail');
  ok(o.enabled && o.host === HOST && o.client.imap.port === 993, 'почта включена, настройки для программ');

  /* ---------- домены ---------- */
  let r = await api('POST', 'mail/domains', { name: 'Example.TEST.' });
  ok(r.domain && r.domain.name === 'example.test', 'домен добавлен (регистр и точка в конце убраны)');
  const D = r.domain.id;
  ok((await api('POST', 'mail/domains', { name: 'example.test' }))._status === 409, 'тот же домен второй раз — нельзя');
  ok((await api('POST', 'mail/domains', { name: 'not a domain' }))._status === 400, 'кривой домен — нельзя');
  r = await api('POST', 'mail/domains', { name: 'пример.рф' });
  ok(r.domain.name === 'xn--e1afmkfd.xn--p1ai' && r.domain.display === 'пример.рф', 'кириллический домен хранится в punycode, показывается по-русски');
  const RF = r.domain.id;
  o = await api('GET', 'mail');
  ok(/^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/.test(o.domains.find((d) => d.id === D).dkim.value), 'ключ DKIM создан (2048 бит)');
  ok(o.status.services.postfix && o.status.services.dovecot && o.status.services.rspamd && !o.status.pending, 'службы работают, синхронизация применена');

  /* ---------- ящики ---------- */
  ok((await api('POST', 'mail/mailboxes', { domain_id: D, local: 'me', password: 'short' }))._status === 400, 'короткий пароль — нельзя');
  ok((await api('POST', 'mail/mailboxes', { domain_id: D, local: 'me+x', password: 'long enough 1' }))._status === 400, 'плюс в имени — нельзя (это метка адреса)');
  r = await api('POST', 'mail/mailboxes', { domain_id: D, local: 'Me', name: 'Вадим', password: 'Пароль ящика 1' });
  ok(r.mailbox && r.mailbox.addr === 'me@example.test' && r.password === null, 'ящик me@ с своим паролем');
  ok(r.auto.length === 2, 'на первый ящик домена заведены postmaster@ и abuse@');
  const ME = r.mailbox.id;
  ok((await api('POST', 'mail/mailboxes', { domain_id: D, local: 'postmaster', password: 'long enough 1' }))._status === 409, 'адрес, занятый пересылкой, ящиком не сделать');
  r = await api('POST', 'mail/mailboxes', { domain_id: D, local: 'robot', quota_mb: 1 });
  ok(/^[\w]{4}-[\w]{4}-[\w]{4}-[\w]{4}$/.test(r.password), 'пароль без ввода — сгенерирован и показан один раз');
  const ROBOT = r.mailbox.id, robotPw = r.password;
  ok(await imap('me@example.test', 'Пароль ящика 1'), 'Dovecot пускает me@ с паролем (кириллица в пароле)');
  ok(await imap('ME@Example.test', 'Пароль ящика 1'), 'и с адресом в другом регистре');
  ok(!(await imap('me@example.test', 'wrong password')), 'неверный пароль — не пускает');
  ok(await imap('robot@example.test', robotPw), 'сгенерированный пароль работает');
  const sdb = new DatabaseSync(path.join(DATA, 'workspace.sqlite'));
  const mpw = JSON.parse(sdb.prepare("SELECT v FROM settings WHERE k = 'mail.master'").get().v).pw;
  ok(await imap('me@example.test*workspace', mpw), 'веб-почта входит в ящик своим паролем');
  ok(!(await imap('me@example.test*workspace', 'nope')), 'чужой пароль веб-почты — нет');
  ok(!JSON.stringify(sdb.prepare('SELECT * FROM mailboxes').all()).includes('Пароль ящика'), 'открытых паролей в базе нет');

  /* ---------- доставка, пересылки, DKIM ---------- */
  await send('me@example.test', 'прямо');
  await send('postmaster@example.test', 'постмастеру');
  await waitFor(async () => (await subjects('me@example.test', 'Пароль ящика 1')).length === 2, 'письма в me@');
  let ss = await subjects('me@example.test', 'Пароль ящика 1');
  ok(ss.map((x) => x.s).sort().join() === 'постмастеру,прямо', 'письма дошли, postmaster@ → me@');
  ok(ss.every((x) => /d=example\.test/.test(x.dkim) && /s=ws/.test(x.dkim)), 'письма с нашего домена подписаны DKIM (d=example.test, s=ws)');
  ok(await send('nobody@example.test', 'x').then(() => false, (e) => /User unknown/.test(e.response)), 'неизвестный адрес — отказ при приёме');
  r = await api('POST', 'mail/aliases', { domain_id: D, local: 'info', targets: 'me@example.test, robot@example.test' });
  ok(r.alias && r.alias.targets.length === 2, 'пересылка info@ → два ящика');
  const INFO = r.alias.id;
  ok((await api('POST', 'mail/aliases', { domain_id: D, local: 'loop', targets: 'loop@example.test' }))._status === 400, 'пересылка самой себе — нельзя');
  ok((await api('POST', 'mail/aliases', { domain_id: D, local: 'x', targets: 'not-an-address' }))._status === 400, 'кривой адрес в пересылке — нельзя');
  await send('info@example.test', 'для info');
  await waitFor(async () => (await subjects('robot@example.test', robotPw)).some((x) => x.s === 'для info'), 'info@ у robot@');
  ok((await subjects('me@example.test', 'Пароль ящика 1')).some((x) => x.s === 'для info'), 'info@ дошло в оба ящика');
  r = await api('POST', 'mail/aliases', { domain_id: D, local: '*', targets: ['me@example.test'] });
  ok(r.alias && r.alias.addr === '*@example.test', 'пересылка «всё остальное» на домене');
  await send('random-name@example.test', 'на любой адрес');
  await send('robot@example.test', 'роботу лично');
  await waitFor(async () => (await subjects('me@example.test', 'Пароль ящика 1')).some((x) => x.s === 'на любой адрес'), 'catch-all');
  await waitFor(async () => (await subjects('robot@example.test', robotPw)).some((x) => x.s === 'роботу лично'), 'robot@');
  ok(!(await subjects('me@example.test', 'Пароль ящика 1')).some((x) => x.s === 'роботу лично'), '«всё остальное» не перехватывает настоящие ящики');
  r = await api('PUT', 'mail/aliases/' + INFO, { targets: ['robot@example.test'] });
  ok(r.alias.targets.join() === 'robot@example.test', 'пересылку можно поменять');

  /* ---------- отправка со своим паролем: только от своих адресов ---------- */
  const sub = nodemailer.createTransport({ host: '127.0.0.1', port: 587, secure: false, requireTLS: true, tls, auth: { user: 'robot@example.test', pass: robotPw } });
  ok((await sub.sendMail({ from: 'info@example.test', to: 'me@example.test', subject: 'от info', text: '.' })).accepted.length === 1, 'robot@ может отправлять от info@ (пересылка ведёт к нему)');
  ok(await sub.sendMail({ from: 'me@example.test', to: 'me@example.test', subject: 'x', text: '.' }).then(() => false, (e) => /not owned/.test(e.response)), 'а от чужого ящика — нет');
  // доставляемость: письмо из почтовой программы уходит без домашнего IP и «подписи» программы, а подпись DKIM цела
  await sub.sendMail({ from: 'robot@example.test', to: 'me@example.test', subject: 'с телефона', text: 'привет', headers: { 'X-Mailer': 'iPhone Mail (21A)', 'User-Agent': 'Thunderbird' } });
  const hdr = await waitFor(() => imap('me@example.test', 'Пароль ящика 1', async (c) => {
    const l = await c.getMailboxLock('INBOX'); let out = null;
    try { for await (const m of c.fetch('1:*', { envelope: true, source: true })) if (m.envelope.subject === 'с телефона') out = m.source.toString().split(/\r?\n\r?\n/)[0]; } finally { l.release(); }
    return out;
  }), 'письмо с телефона');
  ok(!/ESMTPSA|Authenticated sender/.test(hdr) && !/^X-Mailer:/mi.test(hdr) && !/^User-Agent:/mi.test(hdr) && /^DKIM-Signature:.*d=example\.test/mi.test(hdr.replace(/\r?\n[ \t]+/g, ' ')),
    'с телефона: без домашнего IP (Received ESMTPSA), без X-Mailer/User-Agent, подпись DKIM на месте');
  ok(/subcleanup/.test(execSync('postconf -P submission/inet/cleanup_service_name').toString()) && /ipv4/.test(execSync('postconf -P smtp/unix/inet_protocols').toString()), 'Postfix: чистка заголовков на 587, наружу только IPv4');

  /* ---------- размер, пароль, выключение ---------- */
  ok(await imap('robot@example.test', robotPw, async (c) => (await c.getQuota('INBOX')).storage.limit === 1024 * 1024), 'размер ящика 1 МБ виден в IMAP');
  r = await api('PUT', 'mail/mailboxes/' + ME, { password: 'Новый пароль 2', quota_mb: 50 });
  ok(!(await imap('me@example.test', 'Пароль ящика 1')) && await imap('me@example.test', 'Новый пароль 2'), 'смена пароля: старый не пускает, новый пускает');
  r = await api('PUT', 'mail/mailboxes/' + ME, { reset: true });
  ok(r.password && await imap('me@example.test', r.password), 'сброс пароля — новый сгенерирован');
  const mePw = r.password;
  await api('PUT', 'mail/mailboxes/' + ME, { active: false });
  ok(!(await imap('me@example.test', mePw)), 'выключенный ящик — вход закрыт');
  await send('me@example.test', 'пока выключен');
  await api('PUT', 'mail/mailboxes/' + ME, { active: true });
  await waitFor(async () => (await subjects('me@example.test', mePw) || []).some((x) => x.s === 'пока выключен'), 'почта выключенного ящика');
  ok(true, 'почта в выключенный ящик всё равно приходит, после включения видна');
  o = await api('GET', 'mail');
  ok(o.mailboxes.find((b) => b.id === ME).used > 0, 'место ящика посчитано');

  /* ---------- DNS ---------- */
  let d = await api('POST', `mail/domains/${D}/dns-check`);
  ok(!d.ok && d.records.every((x) => x.state === 'bad') && d.ptr.state === 'bad', 'записей нет — всё красное');
  ok(d.records.map((x) => x.key).join() === 'a,mx,spf,dkim,dmarc', 'нужные записи: A, MX, SPF, DKIM, DMARC');
  const recs = (await api('GET', `mail/domains/${D}/dns`)).records;
  const val = (k) => recs.find((x) => x.key === k).value;
  zone.set('mail.example.test|A', [IP]);
  zone.set('example.test|MX', ['10 mail.example.test']);
  zone.set('example.test|TXT', ['v=spf1 mx -all', 'google-site-verification=abc']);
  zone.set('ws._domainkey.example.test|TXT', [val('dkim')]);
  zone.set('_dmarc.example.test|TXT', [val('dmarc')]);
  zone.set('7.113.0.203.in-addr.arpa|PTR', [HOST]);
  d = await api('POST', `mail/domains/${D}/dns-check`);
  ok(d.ok && d.records.every((x) => x.state === 'ok') && d.ptr.state === 'ok', 'всё заведено — всё зелёное (DKIM длиннее 255 — склеен из частей)');
  ok(val('spf') === 'v=spf1 ip4:' + IP + ' mx -all' && /adkim=r/.test(val('dmarc')), 'SPF с явным IP сервера, DMARC с выравниванием');
  /* ---------- доставляемость ---------- */
  let dl = await api('POST', `mail/domains/${D}/deliverability`);
  const ck = (k) => dl.checks.find((x) => x.key === k);
  ok(['spf', 'dkim', 'dmarc', 'mx', 'ptr', 'fcrdns', 'ipv6', 'port25', 'tls', 'queue', 'lists', 'warm'].every((k) => ck(k)), 'доставляемость: все проверки на месте');
  ok(ck('spf').state === 'ok' && ck('dkim').state === 'ok' && ck('dmarc').state === 'ok' && ck('ptr').state === 'ok' && ck('fcrdns').state === 'ok', 'подлинность и обратная запись — зелёные');
  ok(ck('lists').state === 'ok' && ck('lists').lists.length === 8 && ck('lists').lists.every((x) => x.state === 'clean'), 'чёрные списки: 6 для IP и 2 для домена, всё чисто');
  ok(ck('ipv6').state === 'ok' && dl.score >= 7 && dl.score <= 10, 'IPv6 не мешает, оценка ' + dl.score + '/10');
  zone.set('7.113.0.203.bl.spamcop.net|A', ['127.0.0.2']);
  zone.set('7.113.0.203.zen.spamhaus.org|A', ['127.255.255.254']);
  zone.set('_dmarc.example.test|TXT', ['v=DMARC1; p=none']);
  zone.set('mail.example.test|A', ['198.51.100.9']);
  dl = await api('POST', `mail/domains/${D}/deliverability`);
  const bl = ck('lists').lists;
  ok(ck('lists').state === 'bad' && bl.find((x) => x.name === 'SpamCop').state === 'listed' && bl.find((x) => x.name === 'Spamhaus ZEN').state === 'unknown', 'SpamCop — «в списке», Spamhaus через публичный DNS — «не ответил», а не «в списке»');
  ok(ck('dmarc').state === 'warn' && /p=none/.test(ck('dmarc').note) && ck('fcrdns').state === 'bad' && /198\.51\.100\.9/.test(ck('fcrdns').note), 'p=none — замечание; PTR-имя ведёт на чужой IP — FCrDNS красный');
  const low = dl.score;
  zone.delete('7.113.0.203.bl.spamcop.net|A'); zone.delete('7.113.0.203.zen.spamhaus.org|A');
  zone.set('_dmarc.example.test|TXT', [val('dmarc')]); zone.set('mail.example.test|A', [IP]);
  ok(low < (await api('POST', `mail/domains/${D}/deliverability`)).score, 'после исправлений оценка растёт');
  r = await api('PUT', 'mail/deliver', { ipv6: true });
  ok(r.deliver.ipv6 === true && JSON.parse(fs.readFileSync(path.join(DATA, 'mail.json'), 'utf8')).deliver.ipv6 === true, 'переключатель IPv6 доходит до службы почты');
  await api('PUT', 'mail/deliver', { ipv6: false });
  zone.set('example.test|TXT', ['v=spf1 mx -all', 'v=spf1 include:_spf.google.com ~all']);
  zone.set('mail.example.test|A', ['104.21.1.1']);
  zone.set('ws._domainkey.example.test|TXT', ['v=DKIM1; k=rsa; p=AAAA']);
  zone.set('example.test|MX', ['5 mx.other.test', '10 mail.example.test']);
  d = await api('POST', `mail/domains/${D}/dns-check`);
  const by = (k) => d.records.find((x) => x.key === k);
  ok(by('spf').state === 'bad' && /несколько/.test(by('spf').note), 'две записи SPF — ошибка');
  ok(by('a').state === 'bad' && /не на этот сервер/.test(by('a').note), 'A ведёт не туда (например, оранжевое облако)');
  ok(by('dkim').state === 'bad' && /не совпадает/.test(by('dkim').note), 'чужой ключ DKIM — ошибка');
  ok(by('mx').state === 'warn', 'MX с более высоким приоритетом на чужой сервер — предупреждение');

  /* ---------- удаление ---------- */
  ok(fs.existsSync(maildir('robot@example.test')), 'у robot@ есть папка с почтой');
  r = await fetch(BASE + '/api/mail/mailboxes/' + ROBOT, { method: 'DELETE', headers: { 'x-ws': '1', cookie } });
  ok(r.status === 200, 'ящик robot@ удалён');
  ok(!fs.existsSync(maildir('robot@example.test')), 'почта удалённого ящика стёрта с диска');
  ok(!(await imap('robot@example.test', robotPw)), 'и войти в него нельзя');
  o = await api('GET', 'mail');
  ok(!o.aliases.some((a) => a.local === 'info'), 'пересылка, которая вела только в удалённый ящик, убрана');
  ok(JSON.parse(sdb.prepare("SELECT v FROM settings WHERE k = 'mail.purge'").get().v).addrs.length === 0, 'список на удаление очищен после ответа службы');
  r = await fetch(BASE + '/api/mail/domains/' + RF, { method: 'DELETE', headers: { 'x-ws': '1', cookie } });
  o = await api('GET', 'mail');
  ok(r.status === 200 && o.domains.length === 1 && !o.status.errors.length, 'кириллический домен удалён, ошибок синхронизации нет');
  const events = sdb.prepare("SELECT kind FROM events WHERE kind LIKE 'mail-%'").all().map((e) => e.kind);
  ok(events.includes('mail-box-add') && events.includes('mail-box-remove') && events.includes('mail-box-password'), 'действия с почтой в журнале');

  console.log('\nВсе проверки почты 7a пройдены ✔');
  await done(0);
} catch (e) {
  console.error(e);
  await done(1);
}
