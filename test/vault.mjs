// Тест хранилища паролей: криптография браузера (в Node через WebCrypto) + API сервера.
// Запуск: node test/vault.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8792;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vault-'));
let srv = null, log = '';
function cleanup(code = 0) { if (srv) srv.kill(); fs.rmSync(DATA, { recursive: true, force: true }); if (code) console.error(log.slice(-2000)); process.exit(code); }
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

/* ---------- криптография ---------- */
globalThis.window = { W: {} };
await import(path.join(ROOT, 'web/js/vault-crypto.js'));
const vc = globalThis.window.W.vc;

// RFC 6238, приложение B (SHA-1, 8 цифр)
const rfc = vc.parseTotp('otpauth://totp/ACME:me@x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8&issuer=ACME');
ok(rfc && rfc.issuer === 'ACME' && rfc.account === 'me@x' && rfc.digits === 8, 'разбор otpauth://');
for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']])
  ok((await vc.totp(rfc, t * 1000)).code === code, 'TOTP RFC 6238 @' + t);
const s256 = vc.parseTotp('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA&digits=8&algorithm=SHA256');
ok((await vc.totp(s256, 59000)).code === '46119246', 'TOTP SHA-256');
ok(vc.parseTotp('JBSW Y3DP EHPK 3PXP') && !vc.parseTotp('не-секрет!') && !vc.parseTotp('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP'), 'секрет с пробелами — да, мусор и HOTP — нет');

const g = vc.genPassword({ length: 24 });
ok(g.value.length === 24 && /[a-z]/.test(g.value) && /[A-Z]/.test(g.value) && /\d/.test(g.value) && /[^\w]/.test(g.value) && g.bits > 140, 'генератор: длина и все наборы (' + g.value + ')');
ok(/^\d{6}$/.test(vc.genPassword({ length: 6, lower: false, upper: false, symbols: false }).value.replace(/[01]/g, '2')), 'генератор: только цифры');
const ph = vc.genPhrase({ words: 4 });
ok(ph.value.split('-').length === 4 && ph.bits >= 70, 'фраза: ' + ph.value + ' (' + ph.bits + ' бит)');
ok(vc.strength('qwerty').score === 0 && vc.strength('Password1').score === 0, 'популярные пароли — очень слабые');
ok(vc.strength('aaaaaaaaaaaa').score <= 1 && vc.strength('abcdef123456').score <= 1, 'повторы и последовательности — слабые');
ok(vc.strength(g.value).score === 4, 'сгенерированный — очень надёжный');
const csv = vc.parseCsv('name,url,username,password\r\n"Git, Hub",https://github.com,me,"p""w"\n\nx,,y,z');
ok(csv.length === 3 && csv[1][0] === 'Git, Hub' && csv[1][3] === 'p"w', 'CSV: кавычки, запятые, пустые строки');
ok(vc.parseCsv(vc.toCsv([['a,b', 'c"d', 'e\nf']]))[0][2] === 'e\nf', 'CSV: туда-обратно');

/* ---------- сервер ---------- */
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
const fails = async (fn, status) => { try { await fn(); } catch (e) { return e.status === status; } return false; };
const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

let v = await api('GET', 'vault');
ok(v.meta === null && v.items.length === 0, 'хранилища ещё нет');
ok(await fails(() => api('POST', 'vault/items', { id: vc.newId(), data: { iv: 'AAAAAAAAAAAAAAAA', ct: 'A'.repeat(32) } }), 409), 'без хранилища записи не принимаются');

const ITER = 100000; // в тесте быстрее; в браузере 600 000
const made = await vc.create('мастер пароль 1', ITER);
await api('POST', 'vault/setup', made.setup);
ok(await fails(() => api('POST', 'vault/setup', made.setup), 409), 'второй раз создать нельзя');
ok(await fails(() => api('PUT', 'vault/key', { ...made.setup, kdf: { ...made.setup.kdf, iter: 10 } }), 400), 'слабый KDF отклонён');
v = await api('GET', 'vault');
ok(v.meta && v.meta.kdf.iter === ITER && !('auth' in v.meta), 'мета отдаётся без хэша ключа доступа');
ok(!JSON.stringify(v).includes('мастер'), 'мастер-пароля нет в ответе');

const id1 = vc.newId();
const item = { type: 'login', name: 'GitHub', user: 'brocker', pass: 'секрет-123', urls: ['https://github.com'] };
await api('POST', 'vault/items', { id: id1, data: await vc.enc(made.key, id1, item) });
const db = Buffer.concat(fs.readdirSync(DATA).filter((f) => /\.(db|sqlite)/.test(f)).map((f) => fs.readFileSync(path.join(DATA, f))));
ok(db.length > 0, 'файлы базы найдены');
ok(!db.includes(Buffer.from('GitHub')) && !db.includes(Buffer.from('brocker')), 'в базе на диске нет открытого текста');

const un = await vc.unlock(v.meta, 'мастер пароль 1');
v = await api('GET', 'vault');
ok(un && (await vc.dec(un.key, id1, v.items[0].data)).pass === 'секрет-123', 'разблокировка и расшифровка');
ok((await vc.unlock(v.meta, 'неверный')) === null, 'неверный мастер-пароль не открывает');
let swapped = false; try { await vc.dec(un.key, 'другой-id-1234', v.items[0].data); } catch { swapped = true; }
ok(swapped, 'шифротекст привязан к id записи (AAD)');

const rev = v.items[0].rev;
await api('PUT', 'vault/items/' + id1, { rev, data: await vc.enc(un.key, id1, { ...item, pass: 'новый' }) });
ok(await fails(async () => api('PUT', 'vault/items/' + id1, { rev, data: await vc.enc(un.key, id1, item) }), 409), 'конфликт ревизий');
ok(await fails(() => api('POST', 'vault/items', { id: '../x', data: { iv: 'x', ct: 'y' } }), 400), 'мусорный id и данные отклонены');

const batch = [];
for (let i = 0; i < 30; i++) { const id = vc.newId(); batch.push({ id, data: await vc.enc(un.key, id, { type: 'login', name: 'site' + i }) }); }
ok((await api('POST', 'vault/import', { items: batch })).added === 30, 'пакетный импорт');

await api('DELETE', 'vault/items/' + id1);
v = await api('GET', 'vault');
ok(v.items.find((x) => x.id === id1).deleted, 'удаление — в корзину');
await api('POST', 'vault/items/' + id1 + '/restore');
await api('DELETE', 'vault/items/' + id1);
await api('DELETE', 'vault/items/' + id1);
v = await api('GET', 'vault');
ok(!v.items.find((x) => x.id === id1) && v.items.length === 30, 'восстановление и удаление навсегда');

// смена мастер-пароля: записи остаются, старый пароль больше не подходит
const rk = await vc.rekey(v.meta, 'мастер пароль 1', 'новый мастер 2', ITER);
ok(await fails(async () => api('PUT', 'vault/key', { ...rk.body, oldAuth: (await vc.create('x', ITER)).setup.auth }), 400), 'смена без верного старого пароля — отказ');
await api('PUT', 'vault/key', rk.body);
v = await api('GET', 'vault');
const un2 = await vc.unlock(v.meta, 'новый мастер 2');
ok(un2 && (await vc.dec(un2.key, v.items[0].id, v.items[0].data)).name.startsWith('site'), 'новый мастер-пароль открывает старые записи');
ok((await vc.unlock(v.meta, 'мастер пароль 1')) === null, 'старый мастер-пароль больше не подходит');
ok((await vc.rekey(v.meta, 'неверный', 'x', ITER)) === null, 'rekey с неверным паролем — null');

await api('POST', 'vault/event', { kind: 'unlock-fail' });
ok(await fails(() => api('POST', 'vault/event', { kind: 'hack' }), 400), 'неизвестные события отклонены');
ok(await fails(() => api('GET', 'vault/pwned/zzz'), 400), 'префикс утечек проверяется');

ok(await fails(() => api('POST', 'vault/reset', { password: 'неверный', code: '000000' }), 400), 'сброс с неверным паролем аккаунта — отказ');
await new Promise((r) => setTimeout(r, Math.max(0, 30000 - (Date.now() % 30000)) + 200));
await api('POST', 'vault/reset', { password: 'correct horse battery', code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
v = await api('GET', 'vault');
ok(v.meta === null && v.items.length === 0, 'сброс по паролю аккаунта и 2FA');
const ev = (await api('GET', 'me/events')).events.map((e) => e.kind);
ok(['vault-created', 'vault-rekey', 'vault-import', 'vault-unlock-fail', 'vault-reset'].every((k) => ev.includes(k)), 'события в журнале');

console.log('ВСЁ ПРОШЛО');
cleanup(0);
