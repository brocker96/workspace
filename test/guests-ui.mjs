// Браузерный тест гостей: владелец приглашает (Настройки → Гости, права на сервер), гость открывает ссылку,
// задаёт пароль и 2FA, видит только свой сервер и только разрешённые вкладки; закрытые разделы недоступны.
// Запуск: node test/guests-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8811, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-gui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_SRV_TICK_MS: '500', WS_SRV_STOP_MS: '5000' },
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
await api('POST', 'servers', { kind: 'python', name: 'Бот Васи', sample: true });
await api('POST', 'servers', { kind: 'python', name: 'Секретный', sample: true });

browser = await chromium.launch();
const shotOf = (pg) => async (n) => { if (SHOTS) { await pg.waitForTimeout(500); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = shotOf(page);
  // владелец: пригласить
  await page.goto(BASE + '/#/settings/guests');
  await page.getByText('Гостей нет').waitFor();
  await page.getByRole('button', { name: 'Пригласить' }).click();
  await page.getByPlaceholder('например, vasya').fill('vasya');
  await page.getByPlaceholder('кто это').fill('друг из школы');
  await page.locator('.g-srv', { hasText: 'Бот Васи' }).locator('.g-srv-name input').check();
  await page.locator('.g-srv', { hasText: 'Бот Васи' }).locator('.g-perms .check', { hasText: 'Питание' }).locator('input').check();
  await shot('g1-invite');
  await page.getByRole('button', { name: 'Создать ссылку' }).click();
  const link = await page.locator('.g-link code').textContent();
  ok(/\/i\/[\w-]{20,}$/.test(link), 'ссылка-приглашение показана');
  await page.locator('.g-link').getByRole('button', { name: 'Скопировать' }).click();
  ok(await page.evaluate(() => navigator.clipboard.readText()) === link, 'ссылка копируется');
  await shot('g2-link');
  await page.getByRole('button', { name: 'Готово' }).click();
  await page.locator('.g-li', { hasText: 'vasya' }).getByText('ждём принятия').waitFor();
  ok(await page.locator('.g-li', { hasText: 'Бот Васи — консоль, питание' }).count() === 1, 'в списке: гость, права, статус «ждём принятия»');

  // гость: принять приглашение
  const gctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  const gp = await gctx.newPage();
  gp.on('pageerror', (e) => errs.push(e.message));
  const gshot = shotOf(gp);
  await gp.goto(link);
  await gp.getByRole('heading', { name: 'Тебя пригласили' }).waitFor();
  ok(await gp.locator('input[readonly]').inputValue() === 'vasya', 'логин подставлен из приглашения');
  await gshot('g3-accept');
  const pw = gp.locator('input[type=password]');
  await pw.nth(0).fill('vasya super password');
  await pw.nth(1).fill('vasya super password');
  await gp.getByRole('button', { name: 'Дальше' }).click();
  await gp.locator('.secret > span').first().waitFor();
  const secret = (await gp.locator('.secret > span').first().textContent()).replace(/\s/g, '');
  await gp.locator('input.code').fill(hotp(secret, Math.floor(Date.now() / 30000)));
  await gp.getByRole('button', { name: 'Подтвердить' }).click();
  await gp.getByRole('heading', { name: 'Коды восстановления' }).waitFor();
  await gp.getByRole('button', { name: 'Скопировать' }).click();
  await gp.getByRole('button', { name: 'Я сохранил коды — к серверам' }).click();
  await gp.locator('.srv-card', { hasText: 'Бот Васи' }).waitFor();
  ok(true, 'гость задал пароль и 2FA и попал к серверам');
  ok(await gp.locator('.srv-card').count() === 1 && await gp.getByText('Секретный').count() === 0, 'видит только свой сервер');
  ok(await gp.getByRole('button', { name: 'Новый сервер' }).count() === 0, 'кнопки «Новый сервер» нет');
  ok(await gp.locator('.side-nav .nav-item').count() === 1, 'в меню только «Серверы»');
  await gshot('g4-guest-list');
  // карточка
  await gp.locator('.srv-card', { hasText: 'Бот Васи' }).click();
  await gp.locator('.srv-banner', { hasText: 'Гостевой доступ: консоль, запуск и остановка' }).waitFor();
  const tabs = await gp.locator('.seg button').allTextContents();
  ok(tabs.join() === 'Консоль', 'вкладки: только «Консоль» (без файлов и настроек)');
  await gp.locator('.srv-btns').getByRole('button', { name: 'Запустить' }).click();
  await gp.locator('.srv-term', { hasText: 'Запущен на порту' }).waitFor({ timeout: 15000 });
  ok(true, 'гость запустил сервер и видит вывод в консоли');
  await gshot('g5-guest-console');
  // закрытые разделы
  for (const h of ['#/m/vault', '#/m/terminal', '#/m/files', '#/', '#/settings/telegram', '#/m/servers/2']) {
    await gp.goto(BASE + '/' + h);
    await gp.waitForTimeout(600);
    const url = new URL(gp.url()).hash;
    const blocked = h === '#/m/servers/2' ? await gp.getByText('Нет такого сервера').count() === 1
        : await gp.locator('.srv-card').count() === 1 && await gp.locator('.vault, .term, .files').count() === 0;
    ok(blocked, 'закрыто: ' + h + ' → ' + url);
  }
  await gp.goto(BASE + '/#/settings/security');
  await gp.getByRole('heading', { name: 'Аккаунт' }).waitFor();
  ok(await gp.locator('.s-nav a').count() === 3 && await gp.locator('.s-nav a', { hasText: 'Уведомления' }).count() === 1, 'настройки гостя: только «Безопасность», «Сессии» и свои «Уведомления»');
  await gshot('g8-guest-account');
  // Ctrl+K
  await gp.goto(BASE + '/#/m/servers');
  await gp.locator('.srv-card').waitFor();
  await gp.keyboard.press('Control+k');
  const pal = await gp.locator('.pal-item').allTextContents();
  ok(!pal.some((t) => /Мониторинг|Telegram|Пароли|Новый сервер/.test(t)) && pal.some((t) => /Бот Васи/.test(t)), 'Ctrl+K: только свои серверы и аккаунт');
  await gp.keyboard.press('Escape');
  // телефон
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  await m.addCookies((await gctx.cookies()).map((c) => ({ name: c.name, value: c.value, url: BASE })));
  const p2 = await m.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/#/m/servers/1');
  await p2.locator('.srv-term').waitFor();
  ok(await p2.locator('.tabbar .tab').count() === 3 && await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'телефон: нижнее меню гостя, без горизонтальной прокрутки');
  if (SHOTS) await p2.screenshot({ path: path.join(SHOTS, 'g6-guest-phone.png') });
  // владелец: гость активен, права можно поменять
  await page.reload();
  await page.locator('.g-li', { hasText: 'vasya' }).getByText('активен').waitFor();
  await page.locator('.g-li', { hasText: 'vasya' }).getByRole('button', { name: 'Права' }).click();
  await page.locator('.sheet .g-srv', { hasText: 'Бот Васи' }).locator('.g-perms .check', { hasText: 'Файлы' }).locator('input').check();
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.g-li', { hasText: 'Бот Васи — консоль, питание, файлы' }).waitFor();
  await shot('g7-owner-guests');
  await gp.goto(BASE + '/#/m/servers/1');
  await gp.locator('.seg button', { hasText: 'Файлы' }).click();
  await gp.locator('.srv-frow', { hasText: 'main.py' }).waitFor();
  ok(true, 'выданное право «Файлы» появилось у гостя сразу');
  // конструктор: включить гостю «Заметки» (только смотреть) — раздел появляется в меню, писать нельзя
  await page.locator('.g-li', { hasText: 'vasya' }).getByRole('button', { name: 'Права' }).click();
  const mod = (t) => page.locator('.sheet .g-mod', { has: page.locator('.g-mod-head b', { hasText: new RegExp('^' + t + '$') }) });
  await mod('Заметки').locator('.g-mod-head').click();
  const chips = mod('Заметки').locator('.g-chip');
  ok(await chips.count() === 2 && /\bon\b/.test(await chips.first().getAttribute('class')) && !/\bon\b/.test(await chips.nth(1).getAttribute('class')), 'конструктор: раздел включается с первым действием («Читать»)');
  await chips.nth(1).click(); await chips.nth(1).click();
  ok(!/\bon\b/.test(await chips.nth(1).getAttribute('class')) && await mod('Заметки').locator('.g-mod-t span').textContent() === '1 из 2', 'чипы действий включаются и выключаются кликом');
  await mod('Терминал').locator('.g-chip').first().click();
  await page.locator('.sheet .g-risk-box', { hasText: 'SSH к твоим сохранённым хостам' }).waitFor();
  ok(true, 'опасное право — предупреждение прямо в редакторе');
  await page.locator('.sheet .g-mods').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await shot('g9-constructor');
  await page.locator('.sheet .g-risk-box').scrollIntoViewIfNeeded();
  await shot('g9b-constructor');
  await mod('Терминал').locator('.g-mod-head').click();
  ok(await page.locator('.sheet .g-risk-box').count() === 0, 'выключил — предупреждение ушло');
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.g-li', { hasText: 'Заметки (читать)' }).waitFor();
  ok(true, 'в списке гостей видно выданные разделы');
  await gp.goto(BASE + '/#/m/notes');
  await gp.reload();
  await gp.locator('.side-nav .nav-item', { hasText: 'Заметки' }).waitFor();
  ok(await gp.locator('.side-nav .nav-item').count() === 2 && new URL(gp.url()).hash.startsWith('#/m/notes'), 'гость: «Заметки» в меню и открываются');
  const r403 = await gp.evaluate(() => fetch('/api/notes', { method: 'POST', headers: { 'x-ws': '1', 'content-type': 'application/json' }, body: '{"title":"x"}' }).then((r) => r.status));
  ok(r403 === 403, 'гость: создать заметку сервер не даёт (403)');
  await gp.goto(BASE + '/#/m/vault');
  await gp.waitForTimeout(600);
  ok(!new URL(gp.url()).hash.includes('vault') || await gp.locator('.vault').count() === 0, 'невключённые разделы — так и закрыты');
  // отключение
  await page.locator('.g-li', { hasText: 'vasya' }).getByRole('button', { name: 'Действия с vasya' }).click();
  await page.locator('.menu').getByText('Отключить').click();
  await page.locator('.g-li', { hasText: 'vasya' }).getByText('отключён').waitFor();
  await gp.reload();
  await gp.getByRole('button', { name: 'Войти' }).waitFor();
  ok(true, 'отключённого гостя выкинуло на вход');
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
