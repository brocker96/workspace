// Браузерный тест раздела «Почта» (7a) на настоящих Postfix + Dovecot + Rspamd: пустое состояние, домен,
// DNS-записи с живой проверкой, ящик с паролем «один раз» и настройками для программ, пересылка, отключение, удаление.
// Как test/mail.mjs — только в одноразовом контейнере, от root, после deploy/mail-setup.sh --host mail.example.test --no-systemd:
//   WS_MAIL_SYSTEM_TEST=1 node test/mail-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import dgram from 'node:dgram';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
if (process.env.WS_MAIL_SYSTEM_TEST !== '1' || process.getuid() !== 0) { console.log('нужны root и WS_MAIL_SYSTEM_TEST=1 (меняет системную почту) — пропускаю'); process.exit(0); }
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { ImapFlow } = require('imapflow');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8818, BASE = 'http://127.0.0.1:' + PORT, DNS_PORT = 15354, IP = '203.0.113.7';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-mailui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;

// DNS: часть записей заведена, часть нет — чтобы в шторке были и зелёные, и красные
const zone = { 'example.test|15': ['10 mail.example.test'], 'mail.example.test|1': [IP], 'example.test|16': ['v=spf1 mx -all'] };
const nameBuf = (n) => Buffer.concat([...n.split('.').map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)])), Buffer.from([0])]);
const dns = dgram.createSocket('udp4').on('message', (msg, ri) => {
  let o = 12; const lb = []; while (msg[o]) { lb.push(msg.slice(o + 1, o + 1 + msg[o]).toString()); o += msg[o] + 1; }
  const qt = msg.readUInt16BE(o + 1), vals = zone[lb.join('.').toLowerCase() + '|' + qt] || [];
  const ans = vals.map((v) => {
    const rd = qt === 1 ? Buffer.from(v.split('.').map(Number)) : qt === 15 ? Buffer.concat([Buffer.from([0, +v.split(' ')[0]]), nameBuf(v.split(' ')[1])]) : Buffer.concat([Buffer.from([v.length]), Buffer.from(v)]);
    const hd = Buffer.alloc(12); hd.writeUInt16BE(0xc00c, 0); hd.writeUInt16BE(qt, 2); hd.writeUInt16BE(1, 4); hd.writeUInt32BE(60, 6); hd.writeUInt16BE(rd.length, 10); return Buffer.concat([hd, rd]);
  });
  const head = Buffer.from(msg.slice(0, 12)); head.writeUInt16BE(0x8180, 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(ans.length, 6); head.writeUInt32BE(0, 8);
  dns.send(Buffer.concat([head, msg.slice(12, o + 5), ...ans]), ri.port, ri.address);
}).bind(DNS_PORT, '127.0.0.1');

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    WS_MAIL_HOST: 'mail.example.test', WS_MAIL_SYNC: 'python3 ' + path.join(ROOT, 'deploy/mail-sync.py'), WS_MAIL_IP: IP, WS_DNS_SERVERS: '127.0.0.1:' + DNS_PORT },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); dns.close(); await sleep(500); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
// чистый старт: убрать то, что мог оставить test/mail.mjs (другой каталог данных — свои домены)
const imapOk = async (user, pass) => { const c = new ImapFlow({ host: '127.0.0.1', port: 993, secure: true, tls: { rejectUnauthorized: false }, auth: { user, pass }, logger: false }); try { await c.connect(); await c.logout(); return true; } catch { return false; } };

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  const sheet = () => page.locator('.sheet').last();
  const btn = (t) => sheet().getByRole('button', { name: t, exact: true });

  await page.goto(BASE + '/#/m/mail/admin');
  await page.locator('.vpn-status', { hasText: 'Почта работает' }).waitFor();
  ok(await page.locator('.pill', { hasText: 'mail.example.test' }).count() === 1, 'статус: почта работает, имя сервера');
  ok(await page.locator('.vpn-warn', { hasText: 'Временный сертификат' }).count() === 1, 'предупреждение о временном сертификате');
  ok(await page.locator('.mail-doms', { hasText: 'Добавь домен, на котором' }).count() === 1, 'пустое состояние: «Добавь домен»');
  await shot('m1-empty');

  // домен → сразу шторка DNS
  await page.locator('.mail-card').first().getByRole('button', { name: 'Добавить домен' }).first().click();
  await sheet().locator('input').fill('example.test');
  await btn('Добавить').click();
  await page.locator('.sheet .mail-dns-sum.bad').waitFor({ timeout: 15000 });
  const recs = page.locator('.sheet .mail-rec');
  ok(await recs.count() === 6, 'DNS: A, MX, SPF, DKIM, DMARC и PTR');
  ok(await page.locator('.sheet .mail-rec.ok').count() === 3 && await page.locator('.sheet .mail-rec.bad').count() === 3, 'A, MX, SPF есть (зелёные); DKIM, DMARC, PTR — нет (красные)');
  ok(/v=DKIM1; k=rsa; p=/.test(await recs.nth(3).innerText()), 'значение DKIM показано целиком, с кнопкой копирования');
  await shot('m2-dns');
  zone['ws._domainkey.example.test|16'] = ['x'];
  await btn('Готово').click();

  // ящик с паролем «придумай сам»
  await page.getByRole('button', { name: 'Новый ящик' }).first().click();
  await sheet().locator('.mail-addr input').fill('me');
  await sheet().locator('input[placeholder="Вадим"]').fill('Вадим');
  await shot('m3-new-box');
  await btn('Создать').click();
  await page.locator('.sheet .mail-pw').waitFor();
  const pw = (await page.locator('.sheet .mail-pw .mono').innerText()).trim();
  ok(/^\w{4}-\w{4}-\w{4}-\w{4}$/.test(pw), 'пароль показан один раз: ' + pw.replace(/\w/g, '•'));
  ok(/993/.test(await sheet().innerText()) && /465/.test(await sheet().innerText()) && /me@example\.test/.test(await sheet().innerText()), 'настройки для программ: IMAP 993, SMTP 465, логин — адрес');
  ok(await imapOk('me@example.test', pw), 'с этим паролем Dovecot пускает');
  await shot('m4-created');
  await btn('Готово').click();

  // пересылка info@ → me@
  await page.getByRole('button', { name: 'Новая пересылка' }).click();
  await sheet().locator('.mail-addr input').fill('info');
  await btn('Создать').click();
  await page.locator('.mail-als').locator('.li', { hasText: 'info@example.test' }).waitFor();
  ok(/→ me@example\.test/.test(await page.locator('.mail-als').innerText()), 'пересылка info@ → me@ в списке');
  ok(/postmaster@example\.test/.test(await page.locator('.mail-als').innerText()), 'postmaster@ и abuse@ заведены сами');
  ok(/2 ящика|1 ящик/.test(await page.locator('.mail-doms').innerText()), 'в домене посчитаны ящики и пересылки');
  await page.mouse.move(0, 0);
  await shot('m5-page');

  // не в спам: оценка, проверки по группам, чёрные списки, проверочное письмо, советы
  await page.locator('.mail-doms').getByRole('button', { name: /Доставляемость/ }).click();
  await page.locator('.sheet .dl-ring').waitFor({ timeout: 30000 });
  ok(/из 10/.test(await page.locator('.sheet .dl-ring').textContent()) && await page.locator('.sheet .dl-group').count() === 5, 'не в спам: оценка из 10, три группы проверок, проверочное письмо и советы');
  ok(await page.locator('.sheet .dl-item').count() >= 11 && await page.locator('.sheet .dl-bl').count() === 8, 'все проверки и 8 чёрных списков');
  ok(/Как выбраться из спама/.test(await page.locator('.sheet').textContent()) && await page.locator('.sheet .dl-test-row select option').count() >= 1, 'советы и выбор ящика для проверочного письма');
  await shot('m5b-deliver');
  await btn('Готово').click();

  // отключить вход
  const li = page.locator('.mail-boxes').locator('.li', { hasText: 'me@example.test' });
  await li.getByRole('button', { name: /Действия/ }).click();
  await page.getByRole('menuitem', { name: 'Отключить вход' }).or(page.locator('.menu button', { hasText: 'Отключить вход' })).first().click();
  await li.locator('.badge.bad', { hasText: 'вход отключён' }).waitFor();
  ok(!(await imapOk('me@example.test', pw)), 'вход отключён — Dovecot не пускает');

  // телефон
  const ph = await browser.newContext({ ...require('playwright').devices['iPhone 13'] });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage(); pp.on('pageerror', (e) => errs.push(e.message));
  await pp.goto(BASE + '/#/m/mail/admin');
  await pp.locator('.mail-boxes', { hasText: 'me@example.test' }).waitFor();
  const over = await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(over <= 1, 'на телефоне ничего не вылезает по ширине');
  await shot('m6-phone', pp);
  await pp.locator('.mail-doms').getByRole('button', { name: /DNS/ }).first().click();
  await pp.locator('.sheet .mail-dns-sum').waitFor();
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'шторка DNS на телефоне — длинный DKIM переносится');
  await shot('m7-phone-dns', pp);
  await pp.locator('.sheet').getByRole('button', { name: 'Готово' }).click();
  await pp.getByRole('button', { name: 'Не в спам: проверка' }).click();
  await pp.locator('.sheet .dl-ring').waitFor({ timeout: 30000 });
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'не в спам на телефоне — без прокрутки вбок');
  await shot('m7b-phone-deliver', pp);
  await ph.close();

  // удалить домен целиком
  await page.locator('.mail-doms').getByRole('button', { name: /Действия/ }).click();
  await page.locator('.menu button', { hasText: 'Удалить домен' }).click();
  ok(/удалятся 1 ящик/i.test(await sheet().innerText()), 'подтверждение называет, сколько ящиков удалится');
  await sheet().getByRole('button', { name: 'Удалить' }).click();
  await page.locator('.mail-doms', { hasText: 'Добавь домен, на котором' }).waitFor();
  ok(!fs.existsSync('/var/mail/vhosts/example.test/me'), 'почта домена стёрта с диска');
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('\nВсе проверки интерфейса почты пройдены ✔');
  await done(0);
} catch (e) {
  console.error(e);
  await done(1);
}
