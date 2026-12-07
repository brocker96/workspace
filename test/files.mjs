// Тест файлов: загрузка, листинг, пути и симлинки, Range, ZIP, корзина, поиск, текст, публичные ссылки.
// Запуск: node test/files.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8793;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-files-'));
const OUTSIDE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-outside-'));
let srv = null, log = '';
function cleanup(code = 0) { if (srv) srv.kill(); for (const d of [DATA, OUTSIDE]) fs.rmSync(d, { recursive: true, force: true }); if (code) console.error(log.slice(-2000)); process.exit(code); }
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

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
const raw = (p, headers = {}) => fetch(BASE + p, { headers: { cookie, ...headers } });
const up = async (dir, name, body, extra = '') => {
  const r = await fetch(BASE + '/api/files/upload?path=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent(name) + extra, { method: 'PUT', headers: { 'x-ws': '1', cookie }, body });
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; throw e; } return j;
};
const fails = async (fn, status) => { try { await fn(); } catch (e) { return status ? e.status === status : true; } return false; };
const enc = encodeURIComponent;

const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
ok(await fails(() => api('GET', 'files/list?path=/'), 401), 'без входа — 401');
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

let l = await api('GET', 'files/list?path=/');
ok(l.path === '/' && l.items.length === 0, 'пустое хранилище');
await api('POST', 'files/mkdir', { path: '/', name: 'Документы' });
ok(await fails(() => api('POST', 'files/mkdir', { path: '/', name: 'Документы' }), 409), 'повторная папка — 409');
ok(await fails(() => api('POST', 'files/mkdir', { path: '/', name: '../evil' }), 400), 'имя с / отклонено');

const big = Buffer.alloc(3 * 1024 * 1024 + 7, 0);
for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
const u1 = await up('/Документы', 'видео.bin', big);
ok(u1.size === big.length && u1.path === '/Документы/видео.bin', 'загрузка 3 МБ потоком');
const u2 = await up('/Документы', 'видео.bin', 'другое');
ok(u2.name === 'видео (1).bin', 'занятое имя → «(1)»');
await up('/Документы', 'видео.bin', 'перезаписан', '&overwrite=1');
await up('/', 'Проект/src/app.js', 'console.log("hi")\n');
ok((await api('GET', 'files/list?path=/Проект/src')).items[0].kind === 'text', 'загрузка папки с подпапками, тип text');
ok(await fails(() => up('/', '../../etc/x', 'x'), 400), 'выход через .. в имени отклонён');
ok(await fails(() => api('GET', 'files/list?path=/../..'), 400), 'выход через .. в пути отклонён');
fs.writeFileSync(path.join(OUTSIDE, 'secret.txt'), 'top secret');
fs.symlinkSync(OUTSIDE, path.join(DATA, 'files', 'наружу'));
ok(await fails(() => api('GET', 'files/list?path=/наружу'), 403), 'симлинк за пределы — 403');
ok((await raw('/api/files/raw?path=' + enc('/наружу/secret.txt'))).status === 403, 'чтение через симлинк — 403');
fs.unlinkSync(path.join(DATA, 'files', 'наружу'));

// отдача и Range
let r = await raw('/api/files/raw?path=' + enc('/Документы/видео (1).bin'));
ok(r.status === 200 && (await r.text()) === 'другое' && /attachment/.test(r.headers.get('content-disposition')), 'скачивание, неизвестный тип — attachment');
// загрузка частями (как за Cloudflare): три части, проверка порядка и целостности
{
  const big = Buffer.alloc(250000); for (let i = 0; i < big.length; i++) big[i] = i % 251;
  const id = 'chunktest0123456789ab', T = big.length, q = (o) => '&up=' + id + '&off=' + o + '&total=' + T;
  ok((await up('/', 'chunks.bin', big.subarray(0, 100000), q(0))).have === 100000, 'часть 1 из 3 принята');
  ok(await fails(() => up('/', 'chunks.bin', big.subarray(200000), q(200000)), 409), 'часть не по порядку — 409');
  await up('/', 'chunks.bin', big.subarray(100000, 200000), q(100000));
  const fin = await up('/', 'chunks.bin', big.subarray(200000), q(200000));
  ok(fin.size === T && Buffer.compare(Buffer.from(await (await raw('/api/files/raw?path=' + enc(fin.path))).arrayBuffer()), big) === 0, 'файл из частей собран байт в байт');
  ok(!fs.readdirSync(path.join(DATA, 'uploads')).length, 'временные части убраны');
  ok(await fails(() => up('/', 'x.bin', 'abc', '&up=' + id + '&off=0&total=2'), 400), 'часть больше заявленного размера — 400');
  fs.rmSync(path.join(DATA, 'files', 'chunks.bin'));
}
await up('/', 'pic.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
r = await raw('/api/files/raw?path=/pic.png');
ok(/inline/.test(r.headers.get('content-disposition')) && r.headers.get('content-type') === 'image/png' && /sandbox/.test(r.headers.get('content-security-policy')), 'картинка inline, CSP sandbox');
await up('/', 'x.html', '<script>alert(1)</script>');
r = await raw('/api/files/raw?path=/x.html');
ok(r.headers.get('content-type').startsWith('text/plain') && r.headers.get('x-content-type-options') === 'nosniff', 'html отдаётся как text/plain — без XSS');
await up('/', 'Проект/src/app.js', 'x', '&overwrite=1');
r = await raw('/api/files/raw?path=' + enc('/Документы/видео (1).bin'));
const sub = await raw('/api/files/raw?path=' + enc('/Документы/видео.bin'));
ok((await sub.text()) === 'перезаписан', 'перезапись с overwrite=1');
const u3 = await up('/', 'big.bin', big);
r = await raw('/api/files/raw?path=/big.bin', { range: 'bytes=100-199' });
const part = Buffer.from(await r.arrayBuffer());
ok(r.status === 206 && part.length === 100 && part.equals(big.subarray(100, 200)) && r.headers.get('content-range') === 'bytes 100-199/' + big.length, 'Range 206');
r = await raw('/api/files/raw?path=/big.bin', { range: 'bytes=-10' });
ok(Buffer.from(await r.arrayBuffer()).equals(big.subarray(-10)), 'Range суффикс');
ok((await raw('/api/files/raw?path=/big.bin', { range: 'bytes=99999999-' })).status === 416, 'Range за концом — 416');
ok(u3.size === big.length, 'большой файл целиком');

// текст
let t = await api('GET', 'files/text?path=' + enc('/Проект/src/app.js'));
const w = await api('PUT', 'files/text', { path: '/Проект/src/app.js', text: 'const a = 1;\n', mtime: t.mtime });
ok((await api('GET', 'files/text?path=' + enc('/Проект/src/app.js'))).text === 'const a = 1;\n', 'правка текста');
ok(await fails(() => api('PUT', 'files/text', { path: '/Проект/src/app.js', text: 'x', mtime: t.mtime - 5000 }), 409), 'конфликт правки текста');
ok(await fails(() => api('GET', 'files/text?path=/pic.png'), 415), 'двоичный файл не открывается как текст');
ok(w.mtime > 0, 'mtime после записи');

// переименование, перемещение, копирование
await api('POST', 'files/rename', { path: '/x.html', name: 'page.html' });
await api('POST', 'files/move', { paths: ['/page.html', '/pic.png'], dest: '/Документы' });
await api('POST', 'files/move', { paths: ['/Документы/pic.png'], dest: '/', copy: true });
l = await api('GET', 'files/list?path=/Документы');
ok(['page.html', 'pic.png', 'видео.bin', 'видео (1).bin'].every((n) => l.items.some((x) => x.name === n)), 'переименование и перемещение');
ok((await api('GET', 'files/list?path=/')).items.some((x) => x.name === 'pic.png'), 'копирование');
ok(await fails(() => api('POST', 'files/move', { paths: ['/Проект'], dest: '/Проект/src' }), 400), 'папку внутрь себя — нельзя');
await api('POST', 'files/move', { paths: ['/Проект'], dest: '/Документы', copy: true });
ok((await api('GET', 'files/list?path=' + enc('/Документы/Проект/src'))).items.length === 1, 'копирование папки целиком');

// поиск
const s = await api('GET', 'files/search?path=/&q=' + enc('APP.'));
ok(s.results.length === 2 && s.results.every((x) => x.name === 'app.js'), 'поиск без учёта регистра по всем папкам');

// ZIP
r = await raw('/api/files/zip?p=' + enc('/Документы'));
const zf = path.join(OUTSIDE, 'out.zip');
fs.writeFileSync(zf, Buffer.from(await r.arrayBuffer()));
const zt = execFileSync('unzip', ['-t', zf]).toString();
ok(/No errors detected/.test(zt), 'ZIP проходит проверку unzip -t');
const zl = execFileSync('unzip', ['-Z1', zf]).toString();
ok(zl.includes('Документы/Проект/src/app.js') && zl.includes('Документы/видео.bin'), 'ZIP: UTF-8 имена и вложенные папки');
execFileSync('unzip', ['-q', '-o', zf, '-d', path.join(OUTSIDE, 'x')]);
ok(fs.readFileSync(path.join(OUTSIDE, 'x', 'Документы', 'видео.bin'), 'utf8') === 'перезаписан', 'ZIP: содержимое совпадает');

// корзина
await api('POST', 'files/delete', { paths: ['/big.bin', '/Документы/Проект'] });
let tr = await api('GET', 'files/trash');
ok(tr.items.length === 2 && tr.items.find((x) => x.name === 'Проект').dir && tr.items.find((x) => x.name === 'big.bin').size === big.length, 'удаление в корзину с размером');
await up('/', 'big.bin', 'новый на том же месте');
await api('POST', 'files/trash/' + tr.items.find((x) => x.name === 'big.bin').id + '/restore');
ok((await api('GET', 'files/list?path=/')).items.some((x) => x.name === 'big (1).bin'), 'восстановление — без затирания нового файла');
await api('DELETE', 'files/trash');
ok((await api('GET', 'files/trash')).items.length === 0, 'очистка корзины');
ok(await fails(() => api('POST', 'files/delete', { paths: ['/'] }), 400), 'корень удалить нельзя');

// ссылки
const sh = (await api('POST', 'files/shares', { path: '/pic.png', days: 7, max: 2 })).share;
ok(sh.url.endsWith('/s/' + sh.token), 'ссылка создана');
const anon = (p, h = {}) => fetch(BASE + p, { headers: h });
r = await anon('/s/' + sh.token);
ok(r.status === 200 && /attachment/.test(r.headers.get('content-disposition')), 'скачивание по ссылке без входа');
await anon('/s/' + sh.token, { range: 'bytes=4-' });
r = await anon('/s/' + sh.token);
ok(r.status === 200, 'докачка куском не считается скачиванием');
ok((await anon('/s/' + sh.token)).status === 404, 'лимит скачиваний');
const shd = (await api('POST', 'files/shares', { path: '/Документы' })).share;
r = await anon('/s/' + shd.token);
ok(r.headers.get('content-type') === 'application/zip', 'ссылка на папку — ZIP');
await r.arrayBuffer();
await api('DELETE', 'files/shares/' + shd.token);
ok((await anon('/s/' + shd.token)).status === 404 && (await anon('/s/плохой')).status === 404, 'отозванная и мусорная ссылки — 404');

const us = await api('GET', 'files/usage');
ok(us.total > 0 && us.free > 0 && us.used > 0, 'место на диске');
ok(!fs.readdirSync(path.join(DATA, 'files')).some((n) => n.startsWith('.ws-upload-')), 'временных файлов не осталось');

console.log('ВСЁ ПРОШЛО');
cleanup(0);
