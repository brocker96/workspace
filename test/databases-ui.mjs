// Браузерный тест баз данных: мастер PostgreSQL, вкладка «Базы» — запуск, новая база с паролем (показ один раз),
// подключение с этим паролем, копия, пользователь, удаление; Redis — пароль и URL. Нужны Playwright и сами базы.
// Под root сервер Workspace запускается от WS_TEST_USER (wstest): базы не работают от root.
// Запуск: node test/databases-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TUSER = process.env.WS_TEST_USER || 'wstest';
const PORT = 8809, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dbui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asUser = process.getuid() === 0;
if (asUser) execFileSync('chown', ['-R', TUSER + ':' + TUSER, DATA]);
const [cmd, ...pre] = asUser ? ['runuser', '-u', TUSER, '--', process.execPath] : [process.execPath];
let log = '', browser = null;
const srv = spawn(cmd, [...pre, '--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, HOME: DATA, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_SRV_TICK_MS: '500', WS_SRV_STOP_MS: '15000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
async function done(c) {
  if (browser) await browser.close().catch(() => {});
  try { for (const s of (await api('GET', 'servers')).servers || []) if (s.state === 'running') await api('POST', 'servers/' + s.id + '/kill'); } catch { /* */ }
  await sleep(1000); srv.kill(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2000));
  process.exit(c);
}
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 100 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const shot = async (n) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
try {
  await page.goto(BASE + '/#/m/servers');
  await page.getByText('Пока ни одного сервера').waitFor();
  // мастер: PostgreSQL
  await page.getByRole('button', { name: 'Новый сервер' }).click();
  await page.locator('.srv-kind', { hasText: 'PostgreSQL' }).click();
  await page.locator('.srv-kind.on', { hasText: 'PostgreSQL' }).waitFor();
  await page.waitForFunction(() => { const v = +document.querySelector('.sheet input[type=number][min="1024"]').value; return v >= 5432 && v < 6000; });
  const pgPort = +(await page.locator('.sheet input[type=number][min="1024"]').inputValue()); // свободный порт подобрал сам мастер
  await page.getByPlaceholder('База сайта').fill('База сайта');
  ok(await page.locator('.sheet .check', { hasText: 'Доступ снаружи' }).count() === 1 && await page.locator('.sheet .check', { hasText: 'EULA' }).count() === 0, 'мастер базы: «доступ снаружи» вместо EULA');
  await shot('d1-wizard');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.waitForFunction(() => /#\/m\/servers\/\d+\?tab=db/.test(location.hash));
  await page.locator('.srv-db-off', { hasText: 'База остановлена' }).waitFor();
  ok(await page.locator('.seg button', { hasText: 'Плагины' }).count() === 0 && await page.locator('.seg button.on', { hasText: 'Базы' }).count() === 1, 'карточка базы: вкладка «Базы», без «Плагинов» и «Игры»');
  ok(await page.locator('.srv-secret', { hasText: 'Хост' }).getByText('только с этого сервера').count() === 1, 'по умолчанию слушает только 127.0.0.1');
  await page.locator('.srv-db-off').getByRole('button', { name: 'Запустить' }).click();
  await page.getByRole('button', { name: 'Новая база' }).waitFor({ timeout: 60000 });
  ok(true, 'запуск из вкладки: initdb и PostgreSQL поднялись');
  // новая база
  await page.getByRole('button', { name: 'Новая база' }).click();
  await page.locator('.sheet label.field', { hasText: 'Имя базы' }).locator('input').fill('shop');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.sheet .srv-once').waitFor();
  const pass = await page.locator('.sheet .srv-secret', { hasText: 'Пароль' }).locator('code').textContent();
  const url = await page.locator('.sheet .srv-secret', { hasText: 'Строка' }).locator('code').textContent();
  ok(pass.length >= 20 && url.startsWith('postgresql://shop:'), 'пароль и строка подключения показаны один раз');
  await shot('d2-password');
  await page.locator('.sheet .srv-secret', { hasText: 'Пароль' }).getByRole('button').click();
  ok(await page.evaluate(() => navigator.clipboard.readText()) === pass, 'кнопка копирует пароль');
  await page.getByRole('button', { name: 'Готово' }).click();
  const psql = execFileSync('bash', ['-c', 'ls -d /usr/lib/postgresql/*/bin/psql | tail -1'], { encoding: 'utf8' }).trim();
  const out = execFileSync(psql, ['-h', '127.0.0.1', '-p', String(pgPort), '-U', 'shop', '-d', 'shop', '-Atc', 'SELECT 40 + 2'], { env: { ...process.env, PGPASSWORD: pass }, encoding: 'utf8' });
  ok(out.trim() === '42', 'с этим паролем подключается psql');
  await page.locator('.srv-frow', { hasText: 'shop' }).first().waitFor();
  // копия и пользователь
  await page.locator('.srv-frow', { hasText: 'shop' }).getByRole('button', { name: 'Копия' }).click();
  await page.locator('.srv-frow', { hasText: /shop-.*\.dump/ }).waitFor();
  ok(true, 'резервная копия появилась в списке');
  await page.getByRole('button', { name: 'Пользователь' }).click();
  await page.locator('.sheet label.field', { hasText: 'Имя' }).locator('input').fill('reader');
  await page.locator('.sheet .check', { hasText: 'shop' }).locator('input').check();
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.sheet .srv-once').waitFor();
  await page.getByRole('button', { name: 'Готово' }).click();
  await page.locator('.srv-frow', { hasText: 'reader' }).waitFor();
  ok(true, 'новый пользователь с доступом к shop');
  await shot('d3-dbtab');
  // удалить базу
  await page.locator('.srv-frow', { hasText: 'shop' }).filter({ has: page.getByRole('button', { name: 'Копия' }) }).getByRole('button', { name: 'Удалить базу shop' }).click();
  await page.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page.getByText('Пока нет баз').waitFor();
  ok(true, 'база удалена с подтверждением');
  // Redis
  await page.goto(BASE + '/#/m/servers');
  await page.getByRole('button', { name: 'Новый сервер' }).click();
  await page.locator('.srv-kind', { hasText: 'Redis' }).click();
  await page.waitForFunction(() => { const v = +document.querySelector('.sheet input[type=number][min="1024"]').value; return v >= 6379 && v < 7000; });
  await page.getByPlaceholder('База сайта').fill('Кэш');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.seg button.on', { hasText: 'Данные' }).waitFor();
  await page.locator('.srv-db-off').getByRole('button', { name: 'Запустить' }).click();
  await page.locator('.srv-stat', { hasText: 'Ключей' }).waitFor({ timeout: 30000 });
  ok(await page.locator('.srv-secret', { hasText: 'Пароль' }).locator('code.srv-blur').count() === 1 && await page.locator('.srv-secret', { hasText: 'URL' }).getByText('redis://').count() === 1, 'Redis: пароль (размыт до наведения) и URL');
  await shot('d4-redis');
  // список
  await page.goto(BASE + '/#/m/servers');
  await page.locator('.srv-card', { hasText: 'База сайта' }).waitFor();
  ok(await page.locator('.srv-card').count() === 2, 'обе базы в общем списке серверов');
  await shot('d5-list');
  // телефон
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  await m.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const p2 = await m.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/#/m/servers/1?tab=db');
  await p2.locator('.srv-frow', { hasText: 'reader' }).waitFor();
  const fits = await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  if (SHOTS) await p2.screenshot({ path: path.join(SHOTS, 'd6-phone.png') });
  ok(fits, 'на телефоне без горизонтальной прокрутки');
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
