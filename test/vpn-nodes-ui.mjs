// Браузерный тест VPN-узлов: «Добавить сервер» (вход по паролю на поддельный SSH-узел с настоящим Xray), карточка
// «Серверы» с состоянием узла, у устройства — выбор серверов, в шторке подключения — ключи обоих серверов, удаление узла.
// Нужен xray: WS_XRAY_BIN=/путь/к/xray (и openssl).   Запуск: WS_XRAY_BIN=… node test/vpn-nodes-ui.mjs   (SHOTS=папка)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { startNode } from './vpn-node-server.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8815, BASE = 'http://127.0.0.1:' + PORT;
const P = { api: 18188, vpn: 18560, node: 18561, ssh: 18223, dest: 18559 };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpnnui-'));
const HOME = path.join(DATA, 'node-root'), NODE_DIR = path.join(HOME, 'etc-workspace-node');
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;

execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=dest.test',
  '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
const dest = https.createServer({ key: fs.readFileSync(path.join(DATA, 'k.pem')), cert: fs.readFileSync(path.join(DATA, 'c.pem')), minVersion: 'TLSv1.3' }, (q, r) => r.end('x')).listen(P.dest, '127.0.0.1');
const node = await startNode({ port: P.ssh, password: 'root-secret-pass', home: HOME, env: { NODE_DIR, XRAY_BIN: XRAY, NODE_MODE: 'child', XRAY_API_PORT: '10085' } });
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: String(P.api), WS_VPN_TICK_MS: '1000', WS_VPN_NODE_AGENT: path.join(HOME, 'agent', 'workspace-vpn-node') },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const nodePid = () => { try { return +fs.readFileSync(path.join(NODE_DIR, 'xray.pid'), 'utf8'); } catch { return 0; } };
async function done(c) {
  if (browser) await browser.close().catch(() => {});
  const pid = nodePid(); if (pid) try { process.kill(pid); } catch { /* */ }
  srv.kill(); node.close(); dest.close(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2500));
  process.exit(c);
}
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
await api('PUT', 'vpn', { enabled: true, port: P.vpn, sni: 'dest.test', target: '127.0.0.1:' + P.dest, host: 'vpn.example.com', name: '🇩🇪 Франкфурт' });
await api('POST', 'vpn/devices', { name: 'iPhone', platform: 'ios' });
await api('POST', 'vpn/devices', { name: 'Ноутбук', platform: 'windows' });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(500); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  await page.goto(BASE + '/#/m/vpn');
  await page.locator('.vpn-nodes').getByText('🇩🇪 Франкфурт').waitFor();
  ok(await page.locator('.vpn-nodes-hint').count() === 1, 'карточка «Серверы»: этот сервер и подсказка про свои серверы');

  // добавить: неверный пароль → ошибка, шторка остаётся
  await page.getByRole('button', { name: 'Добавить сервер' }).click();
  const sh = page.locator('.sheet');
  await sh.locator('label.field', { hasText: 'Название' }).locator('input').fill('🇳🇱 Амстердам');
  await sh.locator('label.field', { hasText: 'IP сервера' }).locator('input').fill('127.0.0.1');
  await sh.locator('label.field', { hasText: 'Пароль root' }).locator('input').fill('wrong');
  await sh.locator('details.vpn-more summary', { hasText: 'Дополнительно' }).click();
  await sh.locator('label.field', { hasText: 'Порт SSH' }).locator('input').fill(String(P.ssh));
  await sh.locator('label.field', { hasText: 'Порт VPN' }).locator('input').fill(String(P.node));
  await sh.locator('label.field', { hasText: 'Маскировка' }).locator('input').fill('dest.test');
  await sh.locator('details.vpn-more summary', { hasText: 'Без пароля' }).click();
  ok(/^ssh-ed25519 \S+ /.test(await sh.locator('.secret .mono').innerText()), 'в шторке — ключ Workspace для входа без пароля');
  await shot('n1-add');
  await sh.getByRole('button', { name: 'Добавить' }).click();
  await page.locator('.toast', { hasText: /не принял вход/ }).waitFor();
  ok(await page.locator('.sheet').count() === 1, 'неверный пароль: понятная ошибка, шторка не закрылась');
  await sh.locator('label.field', { hasText: 'Пароль root' }).locator('input').fill('root-secret-pass');
  await sh.getByRole('button', { name: 'Добавить' }).click();
  await page.locator('.toast', { hasText: /ставлю Xray/ }).waitFor();
  const row = page.locator('.vpn-node', { hasText: 'Амстердам' });
  await row.locator('.badge', { hasText: 'работает' }).waitFor({ timeout: 30000 });
  ok(await row.getByText('127.0.0.1:' + P.node).count() === 1, 'узел поставился сам: «работает», адрес и порт');
  await row.getByText(/нагрузка \d+% · память \d+%/).waitFor({ timeout: 15000 });
  ok(true, 'у узла видна нагрузка и память');
  await shot('n2-servers');

  // устройство: только на узле
  await page.locator('.vpn-list .li', { hasText: 'Ноутбук' }).locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Серверы' }).click();
  await page.locator('.sheet label.check', { hasText: 'Все серверы' }).locator('input').uncheck();
  await page.locator('.sheet .vpn-node-checks label.check', { hasText: 'Франкфурт' }).locator('input').uncheck();
  await shot('n3-device-nodes');
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.vpn-list .li', { hasText: 'Ноутбук' }).getByText('только: 🇳🇱 Амстердам').waitFor();
  ok(true, 'у устройства подпись «только: 🇳🇱 Амстердам»');

  // шторка подключения iPhone: два ключа с названиями серверов
  await page.locator('.vpn-list .li', { hasText: 'iPhone' }).locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Подключить' }).click();
  await page.locator('.sheet .vpn-more summary', { hasText: /клиент/i }).first().click().catch(() => {});
  await page.locator('.sheet .vpn-lname').first().waitFor({ state: 'attached' });
  const names = await page.locator('.sheet .vpn-lname').allInnerTexts();
  ok(names.length === 2 && names.join('|').includes('Франкфурт') && names.join('|').includes('Амстердам'), 'в шторке — ключи обоих серверов: ' + names.join(', '));
  await shot('n4-connect');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // настройки узла: переименовать
  await row.locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Настройки' }).click();
  await page.locator('.sheet label.field', { hasText: 'Название' }).locator('input').fill('🇳🇱 NL');
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.vpn-node', { hasText: '🇳🇱 NL' }).waitFor();
  ok(true, 'узел переименован');

  // удалить с очисткой
  await page.locator('.vpn-node', { hasText: 'NL' }).locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Удалить' }).click();
  ok(await page.locator('.sheet label.check input').isChecked(), 'по умолчанию — убрать Xray и с самого сервера');
  await shot('n5-remove');
  await page.locator('.sheet').getByRole('button', { name: 'Удалить' }).click();
  await page.locator('.vpn-nodes-hint').waitFor();
  for (let i = 0; i < 30 && fs.existsSync(NODE_DIR); i++) await sleep(200);
  ok(!fs.existsSync(NODE_DIR), 'узел удалён, на сервере его папка убрана');

  // телефон
  const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage(); pp.on('pageerror', (e) => errs.push(e.message));
  await pp.goto(BASE + '/#/m/vpn');
  await pp.locator('.vpn-nodes').getByText('Франкфурт').waitFor();
  const over = await pp.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  ok(!over, 'на телефоне без горизонтальной прокрутки');
  await shot('n6-phone', pp);
  ok(!errs.length, 'нет ошибок на странице ' + errs.join('; '));
  console.log('\nВсе проверки узлов в браузере пройдены ✔');
  await done(0);
} catch (e) { console.error(e); try { console.error(JSON.stringify((await api('GET', 'vpn')).nodes)); } catch { /* */ } await done(1); }
