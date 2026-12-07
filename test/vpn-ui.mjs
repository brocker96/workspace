// Браузерный тест VPN: включить, добавить устройство (шторка с QR и шагами), скопировать ссылку, отключить,
// настройки; страница устройства по ссылке на iPhone и на Windows. Нужен xray: WS_XRAY_BIN=/путь/к/xray.
// Запуск: WS_XRAY_BIN=… node test/vpn-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8813, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpnui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: '18186', WS_VPN_TICK_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
await api('PUT', 'vpn', { port: 18546, host: 'vpn.example.com' });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(500); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  await page.goto(BASE + '/#/m/vpn');
  await page.getByText('Устройств пока нет').waitFor();
  ok(await page.getByText('VPN выключен').count() === 1, 'пусто, VPN выключен');
  await page.locator('.vpn-status .switch').click();
  await page.getByText('VPN работает').waitFor({ timeout: 15000 });
  ok(await page.locator('.vpn-orb.on').count() === 1 && await page.locator('.pill', { hasText: 'vpn.example.com:18546' }).count() === 1, 'включили: «VPN работает», адрес и порт');
  // новое устройство
  await page.getByRole('button', { name: 'Новое устройство' }).click();
  await page.locator('.vpn-plats button', { hasText: 'iPhone' }).click();
  await page.locator('.sheet label.field', { hasText: 'Название' }).locator('input').fill('iPhone Вадима');
  await shot('v1-new');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.vpn-qr svg').waitFor();
  ok(await page.locator('.sheet .vpn-step').count() === 3 && await page.locator('.sheet a', { hasText: 'App Store' }).count() === 1, 'шторка подключения: QR и три шага, App Store для iPhone');
  await shot('v2-connect');
  await page.locator('.sheet').getByRole('button', { name: 'Скопировать ссылку' }).click();
  const sub = await page.evaluate(() => navigator.clipboard.readText());
  ok(/\/sub\/[\w-]{20,}$/.test(sub), 'ссылка-подписка копируется');
  await page.locator('.sheet .vpn-ptabs button', { hasText: 'Windows' }).click();
  ok(await page.locator('.sheet a', { hasText: 'Открыть в Hiddify' }).getAttribute('href') === 'hiddify://import/' + sub + '#' + encodeURIComponent('Workspace · iPhone Вадима'), 'вкладка Windows: кнопка «Открыть в Hiddify» с этой ссылкой');
  await page.locator('.sheet .vpn-more summary').click();
  ok((await page.locator('.sheet .vpn-more .secret > span.mono').textContent()).startsWith('vless://'), 'для других клиентов — vless:// ключ');
  await shot('v3-connect-win');
  await page.locator('.sheet').getByRole('button', { name: 'Готово' }).click();
  // второе устройство
  await page.getByRole('button', { name: 'Новое устройство' }).click();
  await page.locator('.vpn-plats button', { hasText: 'Windows' }).click();
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.vpn-qr svg').waitFor();
  await page.locator('.sheet').getByRole('button', { name: 'Готово' }).click();
  await page.locator('.vpn-li', { hasText: 'Ноутбук' }).waitFor();
  ok(await page.locator('.vpn-li').count() === 2, 'в списке два устройства (имя по умолчанию — «Ноутбук»)');
  // отключить
  await page.locator('.vpn-li', { hasText: 'Ноутбук' }).getByRole('button', { name: 'Действия с Ноутбук' }).click();
  await page.locator('.menu').getByText('Отключить').click();
  await page.locator('.vpn-li.off', { hasText: 'Ноутбук' }).getByText('отключено').waitFor();
  ok(true, 'устройство отключено из меню');
  await shot('v4-list');
  // настройки
  await page.getByRole('button', { name: 'Настройки' }).click();
  await page.locator('.sheet').getByRole('button', { name: 'www.apple.com' }).click();
  await shot('v5-settings');
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.pill', { hasText: 'www.apple.com' }).waitFor();
  ok(await page.getByText('VPN работает').count() === 1, 'маскировку поменяли — VPN снова работает');
  // страница устройства: iPhone
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  const p2 = await m.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(sub);
  await p2.getByRole('heading', { name: 'iPhone Вадима' }).waitFor();
  ok(await p2.locator('.p-ios').isVisible() && await p2.locator('.p-ios a', { hasText: 'App Store' }).isVisible() && await p2.locator('.qr').count() === 0, 'iPhone по ссылке: шаги для iPhone, App Store, без QR');
  ok(await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'страница устройства без горизонтальной прокрутки');
  if (SHOTS) await p2.screenshot({ path: path.join(SHOTS, 'v6-device-iphone.png'), fullPage: true });
  await p2.locator('label[for=os-android]').click();
  ok(await p2.locator('.p-android a', { hasText: 'Google Play' }).isVisible() && !(await p2.locator('.p-ios').isVisible()), 'вкладки ОС переключаются без JS');
  // страница устройства: Windows (QR для телефона)
  const wctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' });
  const p3 = await wctx.newPage();
  await p3.goto(sub);
  await p3.locator('.qr svg').waitFor();
  ok(await p3.locator('.p-windows').isVisible(), 'Windows по ссылке: шаги для Windows и QR');
  await shot('v7-device-windows', p3);
  // телефон: экран VPN
  const m2 = await browser.newContext({ ...devices['iPhone 13'] });
  await m2.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const p4 = await m2.newPage();
  p4.on('pageerror', (e) => errs.push(e.message));
  await p4.goto(BASE + '/#/m/vpn');
  await p4.locator('.vpn-li').first().waitFor();
  ok(await p4.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'экран VPN на телефоне без горизонтальной прокрутки');
  if (SHOTS) await p4.screenshot({ path: path.join(SHOTS, 'v8-phone.png') });
  await p4.locator('.vpn-li').first().getByRole('button', { name: 'Подключить' }).click();
  await p4.locator('.vpn-qr svg').waitFor();
  if (SHOTS) await p4.screenshot({ path: path.join(SHOTS, 'v9-phone-connect.png') });
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
