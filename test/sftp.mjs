// Тест SFTP: подключение по паролю и ключу, отпечаток ключа хоста, листинг, загрузка, Range, текст,
// перемещение, ZIP, поиск, копирование между этим сервером и SFTP. Запуск: node test/sftp.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startSftp, makeKeys } from './sftp-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8794, SFTP_PORT = 8795;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sftp-'));
const REMOTE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-remote-'));
let srv = null, sftpSrv = null, log = '';
function cleanup(code = 0) {
  if (srv) srv.kill(); if (sftpSrv) sftpSrv.close();
  for (const d of [DATA, REMOTE]) fs.rmSync(d, { recursive: true, force: true });
  if (code) console.error(log.slice(-2000));
  process.exit(code);
}
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

const keys = makeKeys();
sftpSrv = await startSftp({ root: REMOTE, port: SFTP_PORT, password: 'remote-pass', clientPublicKey: keys.client.public, hostKey: keys.host.private });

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
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; e.code = j.code; e.data = j.data; throw e; } return j;
}
const catchErr = async (fn) => { try { await fn(); } catch (e) { return e; } return null; };
const raw = (p, headers = {}) => fetch(BASE + p, { headers: { cookie, ...headers } });
const enc = encodeURIComponent;

const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

/* ---------- сервер в списке ---------- */
ok((await catchErr(() => api('POST', 'files/hosts', { host: 'bad host!', user: 'x' }))).status === 400, 'мусорный адрес отклонён');
ok((await catchErr(() => api('POST', 'files/hosts', { host: '1.2.3.4', user: 'x', port: 70000 }))).status === 400, 'порт вне диапазона отклонён');
const host = (await api('POST', 'files/hosts', { name: 'Тестовый', host: '127.0.0.1', port: SFTP_PORT, user: 'tester' })).host;
ok(host.id && !host.connected && !host.hostkey, 'сервер добавлен');
const db = Buffer.concat(fs.readdirSync(DATA).filter((f) => /\.(db|sqlite)/.test(f)).map((f) => fs.readFileSync(path.join(DATA, f))));
const S = '&src=' + host.id;

let e = await catchErr(() => api('GET', 'files/list?path=/' + S));
ok(e.status === 428 && e.code === 'sftp-connect' && e.data.id === host.id, 'без подключения — 428 «нужно подключиться»');

/* ---------- первое подключение: отпечаток ---------- */
e = await catchErr(() => api('POST', 'files/hosts/' + host.id + '/connect', { password: 'remote-pass' }));
ok(e.status === 409 && e.code === 'hostkey-new' && e.data.fingerprint === sftpSrv.fingerprint && e.data.type === 'ssh-ed25519', 'новый сервер — показываем отпечаток ' + e.data.fingerprint);
e = await catchErr(() => api('POST', 'files/hosts/' + host.id + '/connect', { password: 'неверный', trust: sftpSrv.fingerprint }));
ok(e.status === 400 && e.code === 'sftp-auth', 'неверный пароль — понятная ошибка');
ok(!(await api('GET', 'files/hosts')).hosts[0].hostkey, 'при неудачном входе ключ хоста не запоминается');
await api('POST', 'files/hosts/' + host.id + '/connect', { password: 'remote-pass', trust: sftpSrv.fingerprint });
let h = (await api('GET', 'files/hosts')).hosts[0];
ok(h.connected && h.hostkey === sftpSrv.fingerprint, 'подключено, ключ хоста запомнен');
const db2 = Buffer.concat(fs.readdirSync(DATA).filter((f) => /\.(db|sqlite)/.test(f)).map((f) => fs.readFileSync(path.join(DATA, f))));
ok(db.length && !db2.includes(Buffer.from('remote-pass')), 'пароль в базу не попал');

/* ---------- операции ---------- */
let l = await api('GET', 'files/list?path=/' + S);
ok(l.path === '/' && l.items.length === 0, 'пустая папка на сервере');
await api('POST', 'files/mkdir', { src: host.id, path: '/', name: 'Проект' });
ok(fs.statSync(path.join(REMOTE, 'Проект')).isDirectory(), 'папка создана на удалённом сервере');
ok((await catchErr(() => api('POST', 'files/mkdir', { src: host.id, path: '/', name: 'Проект' }))).status === 409, 'повторная папка — 409');
ok((await catchErr(() => api('GET', 'files/list?path=' + enc('/../..') + S))).status === 400, 'выход через .. отклонён');

const big = Buffer.alloc(2 * 1024 * 1024 + 3);
for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
const upl = async (dir, name, body, extra = '') => {
  const r = await fetch(BASE + '/api/files/upload?path=' + enc(dir) + '&name=' + enc(name) + S + extra, { method: 'PUT', headers: { 'x-ws': '1', cookie }, body });
  const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j;
};
let u = await upl('/Проект', 'data.bin', big);
ok(u.size === big.length && fs.readFileSync(path.join(REMOTE, 'Проект/data.bin')).equals(big), 'загрузка 2 МБ на SFTP');
u = await upl('/Проект', 'data.bin', 'x');
ok(u.name === 'data (1).bin', 'занятое имя → «(1)»');
await upl('/Проект', 'data (1).bin', 'перезаписан', '&overwrite=1');
ok(fs.readFileSync(path.join(REMOTE, 'Проект/data (1).bin'), 'utf8') === 'перезаписан', 'перезапись');
await upl('/', 'src/app/main.js', 'console.log(1)\n');
ok(fs.existsSync(path.join(REMOTE, 'src/app/main.js')), 'загрузка с подпапками');
ok(!fs.readdirSync(path.join(REMOTE, 'Проект')).some((n) => n.startsWith('.ws-upload-')), 'временных файлов не осталось');

let r = await raw('/api/files/raw?path=' + enc('/Проект/data.bin') + S, { range: 'bytes=100-199' });
const part = Buffer.from(await r.arrayBuffer());
ok(r.status === 206 && part.equals(big.subarray(100, 200)) && r.headers.get('content-range') === 'bytes 100-199/' + big.length, 'Range с удалённого сервера');
await upl('/', 'x.svg', '<svg onload="alert(1)"/>');
r = await raw('/api/files/raw?path=/x.svg' + S);
ok(r.headers.get('content-type').startsWith('text/plain') && /sandbox/.test(r.headers.get('content-security-policy')), 'svg с SFTP тоже как text/plain');

let t = await api('GET', 'files/text?path=' + enc('/src/app/main.js') + S);
ok(t.text === 'console.log(1)\n', 'чтение текста');
const t2 = await api('PUT', 'files/text', { src: host.id, path: '/src/app/main.js', text: 'console.log(2)\n', mtime: t.mtime });
ok(fs.readFileSync(path.join(REMOTE, 'src/app/main.js'), 'utf8') === 'console.log(2)\n', 'сохранение текста');
const later = new Date(Date.now() + 5000);
fs.utimesSync(path.join(REMOTE, 'src/app/main.js'), later, later);
e = await catchErr(() => api('PUT', 'files/text', { src: host.id, path: '/src/app/main.js', text: 'затираю', mtime: t2.mtime }));
ok(e.status === 409 && e.code === 'conflict', 'чужие правки не затираются');

await api('POST', 'files/rename', { src: host.id, path: '/src', name: 'код' });
ok(fs.existsSync(path.join(REMOTE, 'код/app/main.js')), 'переименование');
await api('POST', 'files/move', { src: host.id, paths: ['/x.svg'], dest: '/Проект' });
await api('POST', 'files/move', { src: host.id, paths: ['/код'], dest: '/Проект', copy: true });
ok(fs.existsSync(path.join(REMOTE, 'Проект/x.svg')) && fs.existsSync(path.join(REMOTE, 'Проект/код/app/main.js')) && fs.existsSync(path.join(REMOTE, 'код')), 'перемещение и копирование папки');
ok((await catchErr(() => api('POST', 'files/move', { src: host.id, paths: ['/Проект'], dest: '/Проект/код' }))).status === 400, 'папку в саму себя — нельзя');

const s = await api('GET', 'files/search?path=/&q=main' + S);
ok(s.results.length === 2 && s.results.every((x) => x.name === 'main.js'), 'поиск на сервере');

r = await raw('/api/files/zip?p=' + enc('/Проект') + S);
const zf = path.join(DATA, 't.zip');
fs.writeFileSync(zf, Buffer.from(await r.arrayBuffer()));
const zl = execFileSync('unzip', ['-l', zf]).toString();
ok(/Проект\/data.bin/.test(zl) && /Проект\/код\/app\/main.js/.test(zl) && execFileSync('unzip', ['-tq', zf]).toString().includes('No errors'), 'ZIP папки с SFTP, unzip -t без ошибок');

/* ---------- между этим сервером и SFTP ---------- */
await fetch(BASE + '/api/files/upload?path=/&name=' + enc('Локальная/фото.jpg'), { method: 'PUT', headers: { 'x-ws': '1', cookie }, body: 'JPEGDATA' });
let m = await api('POST', 'files/move', { src: 'local', paths: ['/Локальная'], to: host.id, dest: '/', copy: true });
ok(m.paths[0] === '/Локальная' && fs.readFileSync(path.join(REMOTE, 'Локальная/фото.jpg'), 'utf8') === 'JPEGDATA', 'копирование папки сюда → SFTP');
m = await api('POST', 'files/move', { src: host.id, paths: ['/Проект/data.bin'], to: 'local', dest: '/Локальная' });
ok(fs.readFileSync(path.join(DATA, 'files/Локальная/data.bin')).equals(big) && !fs.existsSync(path.join(REMOTE, 'Проект/data.bin')), 'перенос SFTP → сюда (исходник удалён)');
m = await api('POST', 'files/move', { src: 'local', paths: ['/Локальная'], to: host.id, dest: '/', copy: true });
ok(m.paths[0] === '/Локальная (1)', 'при совпадении имени папка получает «(1)»');

/* ---------- удаление ---------- */
const d = await api('POST', 'files/delete', { src: host.id, paths: ['/код', '/Локальная (1)'] });
ok(d.removed === 2 && !fs.existsSync(path.join(REMOTE, 'код')) && !fs.existsSync(path.join(REMOTE, 'Локальная (1)')), 'удаление на SFTP (насовсем, рекурсивно)');
ok((await api('GET', 'files/trash')).items.length === 0, 'удалённое с SFTP не попадает в локальную корзину');
ok((await catchErr(() => api('POST', 'files/shares', { src: host.id, path: '/Проект' }))).status === 400, 'ссылки — только для локальных файлов');

/* ---------- отключение, ключ, смена ключа хоста ---------- */
await api('POST', 'files/hosts/' + host.id + '/disconnect');
ok((await catchErr(() => api('GET', 'files/list?path=/' + S))).status === 428, 'после отключения снова 428');
await api('POST', 'files/hosts/' + host.id + '/connect', { privateKey: keys.client.private });
ok((await api('GET', 'files/list?path=/' + S)).items.length > 0, 'вход по SSH-ключу (ключ хоста уже известен)');
ok((await catchErr(() => api('POST', 'files/hosts/' + host.id + '/connect', { privateKey: 'мусор' }))).code === 'sftp-key', 'мусорный ключ — понятная ошибка');

sftpSrv.close();
await new Promise((res) => setTimeout(res, 300));
const other = makeKeys();
sftpSrv = await startSftp({ root: REMOTE, port: SFTP_PORT, password: 'remote-pass', hostKey: other.host.private });
e = await catchErr(() => api('POST', 'files/hosts/' + host.id + '/connect', { password: 'remote-pass', trust: sftpSrv.fingerprint }));
ok(e.status === 409 && e.code === 'hostkey-changed' && e.data.known === h.hostkey, 'подменённый ключ хоста — отказ, даже с trust');
const ev = (await api('GET', 'me/events')).events.map((x) => x.kind);
ok(ev.includes('sftp-hostkey-changed') && ev.includes('sftp-connect') && ev.includes('files-transfer'), 'события в журнале');
await api('POST', 'files/hosts/' + host.id + '/forget-key');
await api('POST', 'files/hosts/' + host.id + '/connect', { password: 'remote-pass', trust: sftpSrv.fingerprint });
ok((await api('GET', 'files/hosts')).hosts[0].hostkey === sftpSrv.fingerprint, 'после сброса — новый ключ принят');

await api('PUT', 'files/hosts/' + host.id, { port: 2222 });
h = (await api('GET', 'files/hosts')).hosts[0];
ok(h.port === 2222 && !h.hostkey && !h.connected, 'смена адреса сбрасывает ключ и отключает');
await api('DELETE', 'files/hosts/' + host.id);
ok((await api('GET', 'files/hosts')).hosts.length === 0, 'сервер удалён');

console.log('ВСЁ ПРОШЛО');
cleanup(0);
