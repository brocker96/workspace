// Тест терминала: WebSocket (свой сервер), SSH-оболочка, ввод/вывод, размер окна, переподключение
// с восстановлением вывода, отбор сессии другой вкладкой, Origin и вход. Запуск: node test/term.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startSftp, makeKeys } from './sftp-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8797, SSH_PORT = 8798;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-term-'));
const REMOTE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-term-remote-'));
let srv = null, sshSrv = null, log = '';
function cleanup(code = 0) {
  if (srv) srv.kill(); if (sshSrv) sshSrv.close();
  for (const d of [DATA, REMOTE]) fs.rmSync(d, { recursive: true, force: true });
  if (code) console.error(log.slice(-2000));
  process.exit(code);
}
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

sshSrv = await startSftp({ root: REMOTE, port: SSH_PORT, password: 'shell-pass', hostKey: makeKeys().host.private });
srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(WS_PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80 && !/слушает/.test(log); i++) await new Promise((r) => setTimeout(r, 100));

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; throw e; } return j;
}

/* ---------- маленький WebSocket-клиент (маскирует кадры, как браузер) ---------- */
function wsConnect(q = '', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + '/api/term/ws' + q, { headers: {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
      origin: BASE, cookie, ...headers } });
    req.on('response', (res) => resolve({ status: res.statusCode }));
    req.on('error', reject);
    req.on('upgrade', (res, sock, head) => {
      const c = { status: 101, out: '', msgs: [], closed: false, sock, waiters: [] };
      let buf = head;
      const check = () => { c.waiters = c.waiters.filter((w) => !w()); };
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) break; len = buf.readUInt32BE(6); off = 10; }
          if (buf.length < off + len) break;
          const op = buf[0] & 0x0f, data = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 2) c.out += data.toString('utf8');
          else if (op === 1) c.msgs.push(JSON.parse(data.toString('utf8')));
          else if (op === 8) { c.closed = true; c.closeCode = data.length >= 2 ? data.readUInt16BE(0) : null; }
          else if (op === 9) frame(0xa, data);
        }
        check();
      });
      sock.on('close', () => { c.closed = true; check(); });
      function frame(op, payload) {
        const mask = crypto.randomBytes(4);
        const n = payload.length;
        const head2 = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : Buffer.from([0x80 | op, 0x80 | 126, n >> 8, n & 255]);
        const body = Buffer.from(payload); for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
        sock.write(Buffer.concat([head2, mask, body]));
      }
      c.json = (o) => frame(1, Buffer.from(JSON.stringify(o)));
      c.type = (s) => frame(2, Buffer.from(s));
      c.close = () => { frame(8, Buffer.from([0x03, 0xe8])); sock.end(); };
      c.drop = () => sock.destroy(); // как пропавшая сеть
      c.until = (fn, ms = 5000) => new Promise((res2, rej2) => {
        const t = setTimeout(() => rej2(new Error('не дождался: ' + fn.toString() + '\nвывод: ' + JSON.stringify(c.out.slice(-300)) + '\nсообщения: ' + JSON.stringify(c.msgs))), ms);
        const w = () => { if (fn(c)) { clearTimeout(t); res2(c); return true; } return false; };
        if (!w()) c.waiters.push(w);
      });
      resolve(c);
    });
    req.end();
  });
}
const msg = (t) => (c) => c.msgs.some((m) => m.t === t);

const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
ok((await wsConnect()).status === 401, 'без входа WebSocket не открывается');
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
ok((await wsConnect('', { origin: 'https://evil.example' })).status === 403, 'чужой Origin — 403 (защита от CSRF)');
ok((await wsConnect('', { origin: '' })).status === 403, 'без Origin — 403');
const host = (await api('POST', 'files/hosts', { name: 'Шелл', host: '127.0.0.1', port: SSH_PORT, user: 'tester' })).host;

// первое подключение: отпечаток
let c = await wsConnect();
c.json({ t: 'open', host: host.id, password: 'shell-pass', cols: 100, rows: 30 });
await c.until(msg('error'));
const e1 = c.msgs.find((m) => m.t === 'error');
ok(e1.code === 'hostkey-new' && e1.data.fingerprint === sshSrv.fingerprint, 'новый сервер — сначала отпечаток ключа');
c = await wsConnect();
c.json({ t: 'open', host: host.id, password: 'неверный', trust: sshSrv.fingerprint, cols: 100, rows: 30 });
await c.until(msg('error'));
ok(c.msgs.find((m) => m.t === 'error').code === 'sftp-auth', 'неверный пароль — понятная ошибка');

c = await wsConnect();
c.json({ t: 'open', host: host.id, password: 'shell-pass', trust: sshSrv.fingerprint, cols: 100, rows: 30 });
await c.until(msg('ready'));
const sid = c.msgs.find((m) => m.t === 'ready').id;
await c.until((x) => x.out.includes('Добро пожаловать') && x.out.endsWith('$ '));
ok(true, 'оболочка открылась, UTF-8 приветствие');
c.type('whoami\r');
await c.until((x) => x.out.includes('whoami\r\ntester\r\n$ '));
ok(true, 'ввод и вывод');
c.type('size\r');
await c.until((x) => x.out.includes('100x30'));
c.json({ t: 'resize', cols: 132, rows: 40 });
await new Promise((r) => setTimeout(r, 150));
c.type('size\r');
await c.until((x) => x.out.includes('132x40'));
ok(true, 'размер окна передаётся и меняется');
c.type('colors\r');
await c.until((x) => x.out.includes('\x1b[38;5;208mоранжевый'));
ok(true, 'цвета (ANSI) проходят как есть');
c.type('big\r');
await c.until((x) => x.out.includes('строка 20000\r\n$ '), 25000);
ok(true, 'большой вывод доходит целиком');
const s1 = (await api('GET', 'term/sessions')).sessions;
ok(s1.length === 1 && s1[0].attached && s1[0].title === 'tester@test: ~', 'сессия в списке, заголовок из OSC');

// пропала сеть → вернулись: сессия жива, последний вывод восстановлен
c.drop();
let att = true;
for (let i = 0; i < 30 && att; i++) { await new Promise((r) => setTimeout(r, 100)); att = (await api('GET', 'term/sessions')).sessions[0].attached; }
ok(!att, 'после обрыва сессия ждёт');
c = await wsConnect('?id=' + sid);
await c.until((x) => x.msgs.some((m) => m.t === 'ready') && x.out.includes('строка 20000'));
ok(c.out.length <= 260 * 1024 && !c.out.includes('строка 1\r\n'), 'вернулся: последние ~256 КБ вывода, без старого');
c.type('echo снова тут\r');
await c.until((x) => x.out.includes('снова тут\r\n$ '));
ok(true, 'ввод после переподключения');

// вторая вкладка забирает сессию
const c2 = await wsConnect('?id=' + sid);
await c2.until(msg('ready'));
await c.until((x) => x.msgs.some((m) => m.t === 'taken') && x.closed);
ok(true, 'другая вкладка забрала сессию, первая предупреждена');
c2.type('exit\r');
await c2.until(msg('exit'));
ok(true, 'exit в оболочке → сообщение о завершении');
ok((await wsConnect('?id=nope')).status === 101, 'несуществующая сессия: ws открывается…');
const g = await wsConnect('?id=nope');
await g.until(msg('error'));
ok(g.msgs[0].code === 'gone', '…и сразу говорит «сессия закрыта»');

// убить сессию из списка; выход из аккаунта закрывает все
c = await wsConnect();
c.json({ t: 'open', host: host.id, password: 'shell-pass', cols: 80, rows: 24 });
await c.until(msg('ready'));
const sid2 = c.msgs.find((m) => m.t === 'ready').id;
await api('DELETE', 'term/sessions/' + sid2);
await c.until((x) => x.closed);
ok(!(await api('GET', 'term/sessions')).sessions.some((x) => x.id === sid2), 'закрытие сессии из списка');
c = await wsConnect();
c.json({ t: 'open', host: host.id, password: 'shell-pass', cols: 80, rows: 24 });
await c.until(msg('ready'));
await api('PUT', 'term/snippets', { snippets: [{ name: 'Логи', cmd: 'journalctl -fu workspace', run: true }, { name: 'пусто', cmd: '  ' }] });
ok((await api('GET', 'term/snippets')).snippets.length === 1, 'сохранённые команды');
const ev = (await api('GET', 'me/events')).events.map((x) => x.kind);
ok(ev.includes('term-open'), 'открытие терминала в журнале');
await api('POST', 'logout');
await c.until((x) => x.closed);
ok(true, 'выход из аккаунта закрывает терминалы');

console.log('ВСЁ ПРОШЛО');
cleanup(0);
