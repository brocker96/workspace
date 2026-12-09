// Браузерный тест уведомлений: колокольчик со счётчиком, всплывающая карточка, «(1)» в заголовке, лента с переходом
// по клику, счётчик «Задачи» в меню, настройки «Уведомления» (разделы, звук, тестовое), телефон (лента снизу).
// Запуск: node test/notify-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8831, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-nui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(600); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
let cookie = '';
const api = async (m, p, b, ck = true) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: ck ? cookie : '' }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc && ck) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
const today = (await api('GET', 'tasks')).today;
await api('POST', 'tasks', { title: 'Оплатить сервер', due: today });
/** чужой вход с верным паролем и неверным кодом — «Безопасность», важное */
const badLogin = async () => { const t = await api('POST', 'login', { username: 'owner', password: 'correct horse battery' }, false); await api('POST', 'login/code', { ticket: t.ticket, code: '000000' }, false); };

browser = await chromium.launch();
const shotOf = (pg) => async (n) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = shotOf(page);
  await page.goto(BASE + '/#/');
  const bell = page.locator('.topbar .nf-bell');
  await bell.waitFor();
  ok(!(await bell.getAttribute('class')).includes('has') && !/^\(/.test(await page.title()), 'свой вход — тихо: колокольчик без счётчика, заголовок без «(N)»');
  await page.locator('.nav-item[data-id="tasks"] .cnt').waitFor();
  ok(await page.locator('.nav-item[data-id="tasks"] .cnt').textContent() === '1', 'в меню у «Задач» — 1 на сегодня');

  // пришло — карточка, счётчик, заголовок
  await badLogin();
  const card = page.locator('.nf-card', { hasText: 'Неудачный вход' });
  await card.waitFor({ timeout: 5000 });
  ok(await card.evaluate((e) => e.classList.contains('warn')) && /Безопасность/.test(await card.textContent()), 'всплыла карточка «Неудачный вход» — раздел «Безопасность», жёлтая');
  ok(await page.locator('.topbar .nf-bell .nf-dot').textContent() === '1' && /^\(1\) /.test(await page.title()), 'колокольчик: 1, вкладка браузера: «(1) …»');
  await shot('n1-toast');
  await page.goto(BASE + '/#/m/tasks');
  await page.waitForTimeout(400);
  ok(/^\(1\) /.test(await page.title()), 'переход по разделам — «(1)» в заголовке остаётся');

  // лента
  await bell.click();
  const panel = page.locator('.nf-panel');
  await panel.waitFor();
  ok(await panel.locator('.nf-item.new').count() === 1 && await panel.locator('.nf-day').first().textContent() === 'Сегодня', 'лента: непрочитанное, сгруппировано «Сегодня»');
  const pb = await panel.boundingBox(), bb = await bell.boundingBox();
  ok(pb.y > bb.y + bb.height - 2 && pb.x + pb.width <= 1400 && pb.x + pb.width > bb.x, 'лента открывается под колокольчиком и не вылезает за экран');
  await shot('n2-panel');
  await panel.locator('.nf-seg button', { hasText: 'Непрочитанные' }).click();
  ok(await panel.locator('.nf-item').count() === 1, 'вкладка «Непрочитанные»');
  await panel.locator('.nf-item').first().click();
  await page.waitForURL(/#\/settings\/sessions/);
  await page.waitForTimeout(400);
  ok(await page.locator('.nf-panel').count() === 0 && !/^\(/.test(await page.title()) && !(await bell.getAttribute('class')).includes('has'), 'клик — переход на «Сессии», прочитано, «(1)» ушло');
  ok((await api('GET', 'notify')).unread === 0, 'прочитано и на сервере');

  // закрывается кликом мимо и Esc
  await bell.click(); await panel.waitFor();
  await page.keyboard.press('Escape');
  ok(await page.locator('.nf-panel').count() === 0, 'Esc закрывает ленту');
  await bell.click(); await panel.waitFor();
  const was = await panel.locator('.nf-item').count();
  await badLogin();
  await page.waitForFunction((n) => document.querySelectorAll('.nf-panel .nf-item').length > n, was, { timeout: 5000 });
  ok(await page.locator('.nf-card').count() === 0, 'лента открыта — новое сразу в ней, карточка поверх не всплывает');
  await page.mouse.click(700, 600);
  ok(await page.locator('.nf-panel').count() === 0, 'клик мимо закрывает ленту');

  // настройки
  await page.goto(BASE + '/#/settings/notify');
  await page.getByRole('heading', { name: 'Это устройство' }).waitFor();
  ok(await page.locator('.nf-kind').count() === 9, 'настройки: 9 разделов, у каждого «Здесь» и «Пуш»');
  await page.locator('.nf-sound input').uncheck({ force: true });
  await page.waitForTimeout(300);
  ok((await api('GET', 'notify')).prefs.sound === false, 'звук выключен — сохранилось');
  await page.getByRole('checkbox', { name: 'Задачи: пуш' }).uncheck({ force: true });
  await page.waitForTimeout(300);
  const pr = (await api('GET', 'notify')).prefs.mods.tasks;
  ok(pr.app === true && pr.push === false, '«Задачи»: в Workspace — да, пуш — нет');
  await shot('n3-settings');
  await page.getByRole('button', { name: 'Прислать тестовое' }).click();
  await page.locator('.nf-card', { hasText: 'Уведомления работают' }).waitFor({ timeout: 5000 });
  ok(true, '«Прислать тестовое» — карточка пришла');
  ok(!errs.length, 'без ошибок на странице: ' + errs.join('; '));

  // телефон
  const phone = await browser.newContext({ ...devices['iPhone 13'] });
  await phone.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await phone.newPage();
  const perrs = []; pp.on('pageerror', (e) => perrs.push(e.message));
  await pp.goto(BASE + '/#/');
  const pbell = pp.locator('.m-top .nf-bell');
  await pbell.waitFor();
  await pp.waitForTimeout(500);
  ok(await pp.locator('.tabbar .tab[data-id="more"]').evaluate((e) => e.classList.contains('has-dot')), 'телефон: на «Ещё» точка — в спрятанных разделах есть что-то (Задачи)');
  await badLogin();
  await pp.locator('.nf-card', { hasText: 'Неудачный вход' }).waitFor({ timeout: 5000 });
  await pp.waitForTimeout(500); // карточка въезжает сбоку — меряем после анимации
  const cb = await pp.locator('.nf-card').first().boundingBox();
  ok(cb.x >= 0 && cb.x + cb.width <= 390 + 1, 'телефон: карточка влезает в экран');
  if (SHOTS) await pp.screenshot({ path: path.join(SHOTS, 'n4-phone-toast.png') });
  await pbell.click();
  const ppanel = pp.locator('.nf-panel.m');
  await ppanel.waitFor();
  const mb = await ppanel.boundingBox();
  ok(mb.x <= 10 && mb.x + mb.width >= 380 && await ppanel.locator('.nf-item').count() >= 2, 'телефон: лента на всю ширину (с полями), уведомления на месте');
  if (SHOTS) { await pp.waitForTimeout(400); await pp.screenshot({ path: path.join(SHOTS, 'n5-phone-panel.png') }); }
  await pp.keyboard.press('Escape');
  await pp.goto(BASE + '/#/settings/notify');
  await pp.getByRole('heading', { name: 'Что присылать' }).waitFor();
  const over = await pp.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  ok(!over, 'телефон: настройки без горизонтальной прокрутки');
  if (SHOTS) { await pp.waitForTimeout(400); await pp.screenshot({ path: path.join(SHOTS, 'n6-phone-settings.png'), fullPage: true }); }
  ok(!perrs.length, 'телефон: без ошибок на странице: ' + perrs.join('; '));
  await phone.close();
  console.log('\nВсе проверки интерфейса уведомлений пройдены ✔');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
