// Тест уведомлений: лента и непрочитанные, живой поток во вкладку, Web Push (шифрование aes128gcm расшифровывает
// «браузер» в тесте, подпись VAPID проверяется), отозванная подписка, настройки по разделам, гость видит только своё,
// всё из Telegram-оповещений попадает в колокольчик (неудачный вход), счётчик задач на сегодня.
// Запуск: node test/notify.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8828, PUSH = 8829, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-notify-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const b64u = (b) => Buffer.from(b).toString('base64url');

/* ---------- фейковая пуш-служба: принимает, запоминает; /gone — подписка отозвана (410) ---------- */
const pushes = [];
const push = http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c));
  req.on('end', () => { pushes.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) }); res.writeHead(req.url.startsWith('/gone') ? 410 : 201); res.end(); });
}).listen(PUSH);

/* ---------- «браузер»: свои ключи подписки и расшифровка (RFC 8291) ---------- */
function browserKeys() { const ec = crypto.createECDH('prime256v1'); ec.generateKeys(); return { ec, p256dh: b64u(ec.getPublicKey()), auth: b64u(crypto.randomBytes(16)) }; }
function decrypt(body, k) {
  const salt = body.subarray(0, 16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = k.ec.computeSecret(asPub), ua = k.ec.getPublicKey();
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(k.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), ua, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}
function checkVapid(auth, pubB64) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(auth || ''); if (!m || m[2] !== pubB64) return null;
  const [h, p, s] = m[1].split('.'), pub = Buffer.from(pubB64, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  const good = crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  return good ? JSON.parse(Buffer.from(p, 'base64url').toString()) : null;
}

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_PUSH_ANY_HOST: '1' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); push.close(); await sleep(500); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (secret) => hotp(secret, Math.floor(Date.now() / 30000));
function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1' }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; const t = await r.text(); try { j = JSON.parse(t); } catch { j = { _text: t }; } j._status = r.status; return j;
  };
  /** поток событий: копит события, ждёт нужное */
  c.events = async () => {
    const ac = new AbortController(), evs = [];
    const r = await fetch(BASE + '/api/notify/events', { headers: { cookie: c.cookie }, signal: ac.signal });
    (async () => { let buf = ''; const dec = new TextDecoder(); try { for await (const ch of r.body) { buf += dec.decode(ch, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.+)$/m.exec(blk), da = /^data: (.+)$/m.exec(blk); if (ev && da) evs.push({ ev: ev[1], data: JSON.parse(da[1]) }); } } } catch { /* закрыли */ } })();
    return { status: r.status, type: r.headers.get('content-type'), evs, close: () => ac.abort(),
      wait: async (pred, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { const e = evs.find(pred); if (e) return e; await sleep(40); } return null; } };
  };
  return c;
}
const own = client();
try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });

  /* ---------- лента и живой поток ---------- */
  let r = await own.api('GET', 'notify');
  ok(r.items.length === 1 && r.items[0].mod === 'security' && /Вход/.test(r.items[0].title) && r.items[0].read && r.unread === 0, 'свой вход — в историю «Безопасности», тихо (уже прочитан, счётчик 0)');
  await own.api('DELETE', 'notify');
  r = await own.api('GET', 'notify');
  ok(r._status === 200 && r.unread === 0 && Array.isArray(r.items) && r.push.key.length > 80 && r.prefs.mods.mail.app && r.prefs.sound, 'лента пустая, ключ VAPID выдан, всё включено по умолчанию');
  const es = await own.events();
  ok(es.status === 200 && /event-stream/.test(es.type) && await es.wait((e) => e.ev === 'hello' && e.data.unread === 0), 'поток событий: text/event-stream, приветствие с непрочитанными');
  await own.api('POST', 'notify/test');
  const n1 = await es.wait((e) => e.ev === 'n');
  ok(n1 && /Уведомления работают/.test(n1.data.title) && n1.data.unread === 1 && n1.data.url === '#/settings/notify', 'тестовое уведомление прилетело во вкладку сразу');
  r = await own.api('GET', 'notify');
  ok(r.unread === 1 && r.items[0].title === n1.data.title && !r.items[0].read, 'и сохранилось в ленте непрочитанным');

  /* ---------- всё, что шло в Telegram, — и в колокольчик ---------- */
  const bad = client();
  const lt = await bad.api('POST', 'login', { username: 'owner', password: 'correct horse battery' });
  await bad.api('POST', 'login/code', { ticket: lt.ticket, code: '000000' });
  const n2 = await es.wait((e) => e.ev === 'n' && /Неудачный вход/.test(e.data.title));
  ok(n2 && n2.data.mod === 'security' && n2.data.level === 'warn' && /127\.0\.0\.1|::1|::ffff/.test(n2.data.body) && n2.data.url === '#/settings/sessions', 'пароль верный, код 2FA нет: раздел «Безопасность», важность, IP, ссылка на сессии (без Telegram)');

  /* ---------- пуш ---------- */
  const kb = browserKeys(), kgone = browserKeys();
  r = await own.api('POST', 'notify/push', { subscription: { endpoint: 'http://127.0.0.1:' + PUSH + '/sub/abc', keys: { p256dh: kb.p256dh, auth: kb.auth } } });
  ok(r.devices.length === 1 && r.devices[0].name === 'iPhone · Safari', 'подписка сохранена, устройство названо по браузеру');
  ok((await own.api('POST', 'notify/push', { subscription: { endpoint: 'file:///etc/passwd', keys: { p256dh: kb.p256dh, auth: kb.auth } } }))._status === 400, 'кривой адрес пуш-службы — нельзя');
  ok((await own.api('POST', 'notify/push', { subscription: { endpoint: 'http://127.0.0.1:' + PUSH + '/x', keys: { p256dh: 'AAAA', auth: kb.auth } } }))._status === 400, 'кривые ключи — нельзя');
  await own.api('POST', 'notify/push', { subscription: { endpoint: 'http://127.0.0.1:' + PUSH + '/gone/1', keys: { p256dh: kgone.p256dh, auth: kgone.auth } } });
  pushes.length = 0;
  await own.api('POST', 'notify/test');
  for (let i = 0; i < 50 && pushes.length < 2; i++) await sleep(50);
  const p1 = pushes.find((x) => x.url === '/sub/abc');
  ok(p1 && p1.headers['content-encoding'] === 'aes128gcm' && +p1.headers.ttl > 0 && p1.headers.topic, 'пуш ушёл: aes128gcm, TTL, topic');
  const jwt = checkVapid(p1.headers.authorization, r.devices ? (await own.api('GET', 'notify')).push.key : '');
  ok(jwt && jwt.aud === 'http://127.0.0.1:' + PUSH && jwt.exp > Date.now() / 1000 && jwt.sub, 'подпись VAPID верная (ES256), aud — адрес пуш-службы');
  const data = decrypt(p1.body, kb);
  ok(/Уведомления работают/.test(data.title) && data.url === '#/settings/notify' && data.mod === 'system' && data.unread >= 1, '«браузер» расшифровал пуш: заголовок, ссылка, непрочитанные');
  await sleep(200);
  r = await own.api('GET', 'notify');
  ok(r.push.devices.length === 1 && r.push.devices[0].lastOk, 'отозванная подписка (410) удалена сама, у живой отмечен последний пуш');

  /* ---------- настройки по разделам ---------- */
  await own.api('PUT', 'notify/prefs', { mods: { system: { push: false } }, sound: false });
  pushes.length = 0;
  await own.api('POST', 'notify/test');
  await sleep(400);
  r = await own.api('GET', 'notify');
  ok(!pushes.length && r.unread === 4 && r.prefs.sound === false, 'пуш для раздела выключен — на устройства не идёт, в ленте есть; звук выключен');
  await own.api('PUT', 'notify/prefs', { mods: { system: { app: false } } });
  await own.api('POST', 'notify/test');
  await sleep(200);
  ok((await own.api('GET', 'notify')).unread === 4, 'раздел выключен совсем — уведомления нет');
  await own.api('PUT', 'notify/prefs', { mods: { system: { app: true, push: true } } });

  /* ---------- прочитано ---------- */
  const items = (await own.api('GET', 'notify')).items;
  r = await own.api('POST', 'notify/read', { ids: [items[0].id] });
  ok(r.unread === 3 && await es.wait((e) => e.ev === 'read' && e.data.unread === 3), 'прочитал одно — счётчик уменьшился во всех вкладках');
  r = await own.api('POST', 'notify/read', {});
  ok(r.unread === 0 && (await own.api('GET', 'notify')).items.every((x) => x.read), '«Прочитать всё»');

  /* ---------- гость видит только своё ---------- */
  const gr = await own.api('POST', 'guests', { username: 'support', perms: {} });
  const g = client(), s = await g.api('POST', 'invite/start', { token: gr.link.split('/i/')[1], password: 'support strong password' });
  await g.api('POST', 'invite/finish', { ticket: s.ticket, code: code(s.secret) });
  r = await g.api('GET', 'notify');
  ok(r._status === 200 && r.items.length === 0 && r.push.devices.length === 0, 'гость: своя пустая лента, чужих устройств не видно');
  const ges = await g.events();
  await own.api('POST', 'notify/test');
  await sleep(400);
  ok(!ges.evs.some((e) => e.ev === 'n'), 'уведомления владельца в поток гостя не попадают');
  const ownBefore = (await own.api('GET', 'notify')).items.length;
  await g.api('POST', 'notify/test');
  ok(await ges.wait((e) => e.ev === 'n') && (await g.api('GET', 'notify')).items.length === 1 && (await own.api('GET', 'notify')).items.length === ownBefore, 'своё тестовое гость получает, владельцу оно не приходит');
  ok((await g.api('POST', 'notify/push/remove', { id: (await own.api('GET', 'notify')).push.devices[0].id }))._status === 200 && (await own.api('GET', 'notify')).push.devices.length === 1, 'гость не может отключить устройство владельца');
  const ownUnread = (await own.api('GET', 'notify')).unread;
  await g.api('POST', 'notify/read', {});
  ok(ownUnread >= 2 && (await own.api('GET', 'notify')).unread === ownUnread && (await own.api('GET', 'notify')).items.some((x) => /Гость: support/.test(x.body)), '«прочитать всё» у гостя не трогает ленту владельца; о входе гостя владелец узнаёт');
  ges.close();

  /* ---------- счётчики на разделах ---------- */
  const today = (await own.api('GET', 'tasks')).today;
  await own.api('POST', 'tasks', { title: 'Позвонить в банк', due: today });
  r = await own.api('GET', 'notify');
  ok(r.badges.tasks === 1, 'счётчик «Задачи»: 1 на сегодня');
  ok(!(await g.api('GET', 'notify')).badges.tasks, 'гостю без права «Задачи» счётчик не показывается');

  await own.api('DELETE', 'notify');
  ok((await own.api('GET', 'notify')).items.length === 0, 'ленту можно очистить');
  es.close();
  console.log('\nВсе проверки уведомлений пройдены ✔');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
