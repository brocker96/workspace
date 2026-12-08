// Тест веб-почты 7b на настоящих Postfix + Dovecot + Rspamd: папки и счётчики, список и поиск, чтение,
// HTML письма в песочнице (CSP, без скриптов, внешние картинки по кнопке), вложения, ответ (\Answered),
// пересылка с вложениями исходного письма, черновики, перемещение и корзина, копия в «Отправленных» и DKIM,
// уведомления в Telegram о новых письмах (фейковый Bot API); 7c — «Это спам / Не спам» с обучением Rspamd (Redis),
// ящик гостя: гость видит только свои ящики, «Управление» ему закрыто, может выдать себе новый пароль для телефона.
// Как test/mail.mjs — только в одноразовом контейнере, от root, после deploy/mail-setup.sh --host mail.example.test --no-systemd:
//   WS_MAIL_SYSTEM_TEST=1 node test/webmail.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
if (process.env.WS_MAIL_SYSTEM_TEST !== '1' || process.getuid() !== 0) { console.log('нужны root и WS_MAIL_SYSTEM_TEST=1 (меняет системную почту) — пропускаю'); process.exit(0); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const nodemailer = require('nodemailer');
const PORT = 8819, BASE = 'http://127.0.0.1:' + PORT, TG = 9331;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-wm-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '';
const sent = [];
const tg = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = req.url.split('/').pop(), j = b ? JSON.parse(b) : {};
  if (m === 'sendMessage') sent.push(j);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result: m === 'getUpdates' ? [] : m === 'getMe' ? { username: 'b' } : { message_id: 1 } }));
}).listen(TG, '127.0.0.1');

// прошлые прогоны могли оставить почту в этих ящиках
for (const l of ['me', 'you']) fs.rmSync(path.join('/var/mail/vhosts/example.test', l), { recursive: true, force: true });
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG, TZ: 'UTC',
    WS_MAIL_HOST: 'mail.example.test', WS_MAIL_SYNC: 'python3 ' + path.join(ROOT, 'deploy/mail-sync.py'), WS_MAIL_IP: '203.0.113.7', WS_MAIL_POLL_MS: '700' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); tg.close(); await sleep(400); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2500)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const get = (p) => fetch(BASE + '/api/' + p, { headers: { cookie } });
const waitFor = async (fn, what, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = await fn(); if (x) return x; await sleep(250); } throw new Error('не дождался: ' + what); };
const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: 25, secure: false, tls: { rejectUnauthorized: false } });

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });
  const D = (await api('POST', 'mail/domains', { name: 'example.test' })).domain.id;
  const ME = (await api('POST', 'mail/mailboxes', { domain_id: D, local: 'me', name: 'Вадим', password: 'long password 1' })).mailbox.id;
  const YOU = (await api('POST', 'mail/mailboxes', { domain_id: D, local: 'you', name: 'Друг', password: 'long password 2' })).mailbox.id;
  let w = await api('GET', 'mail/web');
  ok(w.boxes.length === 2 && w.boxes[0].addr === 'me@example.test', 'список ящиков для веб-почты');

  /* ---------- папки ---------- */
  let f = (await api('GET', `mail/web/${ME}/folders`)).folders;
  ok(f.map((x) => x.name).join() === 'Входящие,Черновики,Отправленные,Архив,Спам,Корзина', 'папки по-русски и по порядку');

  /* ---------- отправка me → you ---------- */
  const att = Buffer.from('привет из вложения').toString('base64');
  let r = await api('POST', `mail/web/${ME}/send`, { to: 'Друг <you@example.test>', subject: 'Первое письмо', text: 'Как дела?\nВторая строка', attachments: [{ name: 'заметка.txt', type: 'text/plain', data: att }] });
  ok(r.ok && r.to[0] === 'you@example.test', 'письмо отправлено');
  ok((await api('POST', `mail/web/${ME}/send`, { to: '', subject: 'x', text: 'x' }))._status === 400, 'без получателя — нельзя');
  ok((await api('POST', `mail/web/${ME}/send`, { to: 'не адрес', text: 'x' }))._status === 400, 'кривой адрес — нельзя');
  let list = await waitFor(async () => { const l = await api('GET', `mail/web/${YOU}/messages?folder=INBOX`); return l.messages?.length ? l : null; }, 'письмо у you');
  let m0 = list.messages[0];
  ok(m0.subject === 'Первое письмо' && m0.from[0].address === 'me@example.test' && m0.from[0].name === 'Вадим' && !m0.seen && m0.attach, 'у получателя: тема, отправитель с именем, не прочитано, скрепка');
  f = (await api('GET', `mail/web/${YOU}/folders`)).folders;
  ok(f[0].unseen === 1 && f[0].total === 1, 'счётчик непрочитанных у «Входящих»');
  const sentList = await api('GET', `mail/web/${ME}/messages?folder=Sent`);
  ok(sentList.messages.length === 1 && sentList.messages[0].seen, 'копия в «Отправленных» (прочитана)');

  /* ---------- чтение ---------- */
  let msg = await api('GET', `mail/web/${YOU}/message/${m0.uid}?folder=INBOX`);
  ok(/Как дела\?\nВторая строка/.test(msg.text) && msg.attachments.length === 1 && msg.attachments[0].name === 'заметка.txt', 'текст и вложение');
  ok((await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages[0].seen, 'открытое письмо отмечено прочитанным');
  let a = await get(`mail/web/${YOU}/att/${m0.uid}/0?folder=INBOX`);
  ok((await a.text()) === 'привет из вложения' && /filename\*=UTF-8''%D0%B7/.test(a.headers.get('content-disposition')), 'вложение скачивается с русским именем');
  const rawR = await get(`mail/web/${YOU}/raw/${m0.uid}?folder=INBOX`);
  const raw = await rawR.text();
  ok(/DKIM-Signature:[\s\S]*d=example\.test/.test(raw), 'исходник .eml — с подписью DKIM от Rspamd');
  ok((await api('GET', `mail/web/${YOU}/message/99999?folder=INBOX`))._status === 404, 'несуществующее письмо — 404');

  /* ---------- HTML в песочнице ---------- */
  await smtp.sendMail({ from: 'Магазин <shop@example.test>', to: 'you@example.test', subject: 'Скидки', text: 'текстовая версия',
    html: '<h1>Скидки!</h1><script>alert(1)</script><img src="https://tracker.example/pixel.gif"><img src="cid:logo"><a href="https://shop.example">Купить</a>',
    attachments: [{ filename: 'logo.png', cid: 'logo', content: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }] });
  list = await waitFor(async () => { const l = await api('GET', `mail/web/${YOU}/messages?folder=INBOX`); return l.messages.length === 2 ? l : null; }, 'html-письмо');
  const H = list.messages[0].uid;
  msg = await api('GET', `mail/web/${YOU}/message/${H}?folder=INBOX`);
  ok(msg.html && msg.remoteImages && msg.attachments.length === 0, 'HTML-письмо: есть внешние картинки, встроенная картинка не считается вложением');
  let hr = await get(`mail/web/${YOU}/html/${H}?folder=INBOX`);
  let csp = hr.headers.get('content-security-policy'), body = await hr.text();
  ok(/sandbox/.test(csp) && /img-src data:(;|$)/.test(csp) && /default-src 'none'/.test(csp), 'CSP: песочница, без скриптов, картинки только встроенные');
  ok(!/<script/i.test(body) && /data:image\/png;base64/.test(body) && /<base target="_blank">/.test(body), 'скрипт вырезан, cid-картинка встроена, ссылки — в новой вкладке');
  hr = await get(`mail/web/${YOU}/html/${H}?folder=INBOX&images=1`);
  ok(/img-src data: https: http:/.test(hr.headers.get('content-security-policy')), 'по кнопке — внешние картинки разрешены');
  ok(hr.headers.get('x-frame-options') === 'SAMEORIGIN', 'страницу письма можно встроить только в сам Workspace');

  /* ---------- поиск, флаги ---------- */
  let s = await api('GET', `mail/web/${YOU}/messages?folder=INBOX&q=${encodeURIComponent('скидки')}`);
  ok(s.total === 1 && s.messages[0].subject === 'Скидки', 'поиск по теме (кириллица, другой регистр)');
  s = await api('GET', `mail/web/${YOU}/messages?folder=INBOX&q=${encodeURIComponent('Вторая строка')}`);
  ok(s.total === 1 && s.messages[0].subject === 'Первое письмо', 'поиск по тексту письма');
  await api('POST', `mail/web/${YOU}/flags?folder=INBOX`, { uids: [H], seen: false });
  s = await api('GET', `mail/web/${YOU}/messages?folder=INBOX&unread=1`);
  ok(s.total === 1 && s.messages[0].uid === H, 'отметить непрочитанным; фильтр «непрочитанные»');
  await api('POST', `mail/web/${YOU}/flags?folder=INBOX`, { uids: [H], seen: true, flagged: true });
  list = await api('GET', `mail/web/${YOU}/messages?folder=INBOX`);
  ok(list.messages[0].seen && list.messages[0].flagged, 'отметить прочитанным и звёздочкой');

  /* ---------- ответ и пересылка ---------- */
  msg = await api('GET', `mail/web/${YOU}/message/${m0.uid}?folder=INBOX`);
  r = await api('POST', `mail/web/${YOU}/send`, { to: 'me@example.test', subject: 'Re: Первое письмо', text: 'Отлично!\n\n> Как дела?', inReplyTo: msg.messageId, references: [msg.messageId], reply: { folder: 'INBOX', uid: m0.uid } });
  ok(r.ok, 'ответ отправлен');
  ok((await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.find((x) => x.uid === m0.uid).answered, 'исходное письмо отмечено «отвечено»');
  const meIn = await waitFor(async () => { const l = await api('GET', `mail/web/${ME}/messages?folder=INBOX`); return l.messages.length ? l : null; }, 'ответ у me');
  const reply = await api('GET', `mail/web/${ME}/message/${meIn.messages[0].uid}?folder=INBOX`);
  ok(reply.inReplyTo === msg.messageId, 'ответ связан с исходным письмом (In-Reply-To)');
  r = await api('POST', `mail/web/${YOU}/send`, { to: 'me@example.test', subject: 'Fwd: Первое письмо', text: 'Смотри', forward: { folder: 'INBOX', uid: m0.uid } });
  const fw = await waitFor(async () => { const l = await api('GET', `mail/web/${ME}/messages?folder=INBOX`); return l.messages.find((x) => /^Fwd/.test(x.subject)); }, 'пересылка у me');
  ok((await api('GET', `mail/web/${ME}/message/${fw.uid}?folder=INBOX`)).attachments[0]?.name === 'заметка.txt', 'пересылка уносит вложения исходного письма');

  /* ---------- черновики ---------- */
  let d = await api('POST', `mail/web/${ME}/draft`, { to: 'you@example.test', subject: 'Черновик', text: 'первая версия' });
  ok(d.uid > 0, 'черновик сохранён');
  d = await api('POST', `mail/web/${ME}/draft`, { to: 'you@example.test', subject: 'Черновик', text: 'вторая версия', draftUid: d.uid });
  let drafts = await api('GET', `mail/web/${ME}/messages?folder=Drafts`);
  ok(drafts.messages.length === 1 && drafts.messages[0].uid === d.uid, 'пересохранение заменяет черновик, а не плодит копии');
  const dd = await api('GET', `mail/web/${ME}/draft/${d.uid}`);
  ok(dd.text.trim() === 'вторая версия' && dd.to === 'you@example.test', 'черновик открывается для правки');
  await api('POST', `mail/web/${ME}/send`, { ...dd, draftUid: d.uid });
  ok((await api('GET', `mail/web/${ME}/messages?folder=Drafts`)).messages.length === 0, 'после отправки черновик исчез');

  /* ---------- перемещение, корзина ---------- */
  await api('POST', `mail/web/${YOU}/move?folder=INBOX`, { uids: [H], to: 'Archive' });
  ok((await api('GET', `mail/web/${YOU}/messages?folder=Archive`)).messages.length === 1, 'перемещение в «Архив»');
  await api('POST', `mail/web/${YOU}/delete?folder=Archive`, { uids: [(await api('GET', `mail/web/${YOU}/messages?folder=Archive`)).messages[0].uid] });
  const tr = await api('GET', `mail/web/${YOU}/messages?folder=Trash`);
  ok(tr.messages.length === 1, 'удаление — в «Корзину»');
  await api('POST', `mail/web/${YOU}/delete?folder=Trash`, { uids: [tr.messages[0].uid] });
  ok((await api('GET', `mail/web/${YOU}/messages?folder=Trash`)).messages.length === 0, 'из «Корзины» — насовсем');
  ok((await api('POST', `mail/web/${YOU}/move?folder=INBOX`, { uids: [], to: 'Archive' }))._status === 400, 'без писем — 400');

  /* ---------- уведомления в Telegram ---------- */
  await api('PUT', `mail/web/${YOU}/notify`, { on: true });
  ok((await api('GET', 'mail/web')).boxes.find((b) => b.id === YOU).notify, 'уведомления для you@ включены');
  await sleep(1500); // первая проверка запоминает, с какого письма считать
  await smtp.sendMail({ from: 'Банк <bank@example.test>', to: 'you@example.test', subject: 'Код <123456>', text: 'x' });
  const n = await waitFor(() => sent.find((x) => /Новое письмо/.test(x.text) && /Банк/.test(x.text)), 'уведомление').catch((e) => { console.log('SENT', JSON.stringify(sent.map((x) => x.text))); throw e; }); // ящики опрашиваются все — в Telegram может уйти и письмо, пришедшее до включения
  ok(/you@example\.test/.test(n.text) && /Банк/.test(n.text) && /Код &lt;123456&gt;/.test(n.text), 'Telegram: кому, от кого, тема (HTML экранирован)');
  const feed = await api('GET', 'notify');
  const mailN = feed.items.find((x) => x.mod === 'mail' && /Банк/.test(x.title));
  ok(mailN && /Код <123456>/.test(mailN.body) && mailN.url === '#/m/mail?box=' + YOU + '&uid=' + mailN.url.split('uid=')[1] && !mailN.read, 'колокольчик: «✉️ Банк», тема, ссылка прямо на письмо');
  ok(feed.badges.mail >= 1, 'счётчик непрочитанных на «Почте»: ' + feed.badges.mail);
  const before = sent.length;
  await sleep(1600);
  ok(sent.length === before, 'одно письмо — одно уведомление');
  await smtp.sendMail({ from: 'me@example.test', to: 'me@example.test', subject: 'не уведомлять', text: 'x' });
  await sleep(1600);
  ok(!sent.some((x) => /не уведомлять/.test(x.text)), 'ящик без уведомлений — молчит');

  /* ---------- «Это спам» / «Не спам»: Rspamd учится, письмо переезжает ---------- */
  const learned = async () => (await (await fetch('http://127.0.0.1:11334/stat')).json()).learned;
  const l0 = await learned();
  await smtp.sendMail({ from: 'Казино <win@example.test>', to: 'you@example.test', subject: 'Выигрыш ' + Date.now(),
    text: 'Поздравляем! Вы выиграли главный приз нашего казино. Чтобы забрать деньги, перейдите по ссылке и введите данные карты до конца дня. Бонус удвоится, если пригласите друзей.' });
  const sp = await waitFor(async () => (await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.find((x) => /Выигрыш/.test(x.subject)), 'письмо-спам');
  r = await api('POST', `mail/web/${YOU}/spam?folder=INBOX`, { uids: [sp.uid], spam: true });
  ok(r.ok && r.learned === 1 && r.failed === 0 && r.moved === 'Junk', '«Это спам»: фильтр научился, письмо в «Спаме»');
  ok((await learned()) === l0 + 1, 'Rspamd: счётчик обученных писем вырос (статистика в Redis)');
  const junk = await api('GET', `mail/web/${YOU}/messages?folder=Junk`);
  const js = junk.messages.find((x) => /Выигрыш/.test(x.subject));
  ok(js && js.seen && !(await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.some((x) => /Выигрыш/.test(x.subject)), 'во «Входящих» его больше нет, в «Спаме» — прочитанным');
  r = await api('POST', `mail/web/${YOU}/spam?folder=Junk`, { uids: [js.uid], spam: false });
  ok(r.learned === 1 && r.moved === 'INBOX', '«Не спам»: переучился и вернулся во «Входящие»');
  await smtp.sendMail({ from: 'x@example.test', to: 'you@example.test', subject: 'Коротко', text: 'ок' });
  const sh = await waitFor(async () => (await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.find((x) => x.subject === 'Коротко'), 'короткое письмо');
  r = await api('POST', `mail/web/${YOU}/spam?folder=INBOX`, { uids: [sh.uid] });
  ok(r.short === 1 && r.learned === 0 && r.failed === 0 && r.moved === 'Junk', 'слишком короткое: не ошибка, просто не на чем учиться — но в «Спам» уехало');
  ok((await api('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.some((x) => /Выигрыш/.test(x.subject)), 'письмо снова во «Входящих»');

  /* ---------- ящик гостя ---------- */
  const inv = await api('POST', 'guests', { username: 'friend' });
  const token = inv.link.split('/i/')[1];
  let gc = '';
  const gapi = async (m, p, b) => { const x = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: gc }, body: b ? JSON.stringify(b) : undefined }); const sc = x.headers.get('set-cookie'); if (sc) gc = sc.split(';')[0]; const j = await x.json().catch(() => ({})); j._status = x.status; return j; };
  const gs = await gapi('POST', 'invite/start', { token, password: 'friend strong password' });
  await gapi('POST', 'invite/finish', { ticket: gs.ticket, code: hotp(gs.secret, Math.floor(Date.now() / 30000)) });
  ok((await gapi('GET', 'state')).user.mail === 0, 'гость без ящика: mail = 0');
  ok((await gapi('GET', 'mail/web'))._status === 403, 'без выданного ящика веб-почта закрыта');
  await api('PUT', `mail/mailboxes/${YOU}`, { user_id: inv.guest.id });
  ok((await api('GET', 'mail')).mailboxes.find((b) => b.id === YOU).guest === 'friend', 'владелец видит, что ящик у гостя');
  ok((await gapi('GET', 'state')).user.mail === 1, 'state гостя: есть почта');
  w = await gapi('GET', 'mail/web');
  ok(w.guest && w.boxes.length === 1 && w.boxes[0].id === YOU && w.boxes[0].notify === null, 'гость видит только свой ящик, без Telegram');
  ok((await gapi('GET', `mail/web/${YOU}/messages?folder=INBOX`)).messages.length > 0, 'гость читает свои письма');
  ok((await gapi('GET', `mail/web/${ME}/messages?folder=INBOX`))._status === 404, 'чужой ящик гостю не открыть');
  ok((await gapi('POST', `mail/web/${ME}/send`, { to: 'x@example.test', text: 'x' }))._status === 404, 'и не отправить из него');
  for (const [m, p, b] of [['GET', 'mail'], ['POST', 'mail/mailboxes', { domain_id: D, local: 'evil' }], ['PUT', `mail/mailboxes/${YOU}`, { quota_mb: 0 }], ['PUT', `mail/web/${YOU}/notify`, { on: true }], ['GET', `mail/domains/${D}/dns`]])
    ok((await gapi(m, p, b))._status === 403, 'гостю закрыто: ' + m + ' ' + p);
  const np = await gapi('POST', `mail/web/${YOU}/password`, {});
  ok(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/.test(np.password) && np.client.imap.port === 993, 'гость выдал себе новый пароль для телефона');
  const { ImapFlow } = require('imapflow');
  const im = new ImapFlow({ host: '127.0.0.1', port: 993, secure: true, tls: { rejectUnauthorized: false }, auth: { user: 'you@example.test', pass: np.password }, logger: false });
  await waitFor(async () => { try { await im.connect(); return true; } catch { return false; } }, 'вход по новому паролю', 5000);
  ok(im.usable, 'новый пароль работает в IMAP');
  await im.logout();
  await api('PUT', `mail/mailboxes/${YOU}`, { user_id: null });
  ok((await gapi('GET', `mail/web/${YOU}/folders`))._status === 403, 'ящик забрали — гостю снова закрыто');
  ok((await api('PUT', `mail/mailboxes/${YOU}`, { user_id: 99999 }))._status === 400, 'отдать несуществующему гостю нельзя');

  /* ---------- выключенный ящик ---------- */
  await api('PUT', `mail/mailboxes/${ME}`, { active: false });
  ok((await api('POST', `mail/web/${ME}/send`, { to: 'you@example.test', text: 'x' }))._status === 403, 'из выключенного ящика не отправить');

  console.log('\nВсе проверки веб-почты пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
