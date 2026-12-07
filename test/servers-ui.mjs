// Браузерный тест «Серверов»: мастер Paper (поддельный PaperMC), EULA, запуск, консоль (вывод и команда),
// игроки, файлы сервера и свой редактор, настройки игры, плагин из «Кода», порты, остановка. Нужны Playwright и JDK.
// Запуск: node test/servers-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { startFakePaper } from './fake-paper.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8807, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-srvui-'));
const SHOTS = process.env.SHOTS || '';
const paper = await startFakePaper();
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_PAPER_API: paper.url, WS_SRV_TICK_MS: '500', WS_SRV_STOP_MS: '8000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close(); srv.kill(); paper.close(); await new Promise((r) => setTimeout(r, 800)); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = async (c, m) => { if (!c) { console.error('FAIL:', m); await done(1); } console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await new Promise((r) => setTimeout(r, 100));
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
// «собранный» плагин в проекте «Кода»
fs.mkdirSync(path.join(DATA, 'files/myplugin/target'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'files/myplugin/pom.xml'), '<project><modelVersion>4.0.0</modelVersion><groupId>me</groupId><artifactId>myplugin</artifactId><version>1.0</version></project>');
fs.writeFileSync(path.join(DATA, 'files/myplugin/target/myplugin-1.0.jar'), 'PK');
await api('POST', 'code/projects', { src: 'local', path: '/myplugin', name: 'myplugin' });

browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const shot = async (n) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
try {
  await page.goto(BASE + '/#/m/servers');
  await page.getByText('Пока ни одного сервера').waitFor();
  await ok(await page.locator('.side-nav [data-id="servers"]').count() === 1, 'раздел «Серверы» в меню');
  // мастер
  await page.getByRole('button', { name: 'Новый сервер' }).click();
  await page.locator('.srv-kind.on', { hasText: 'Paper' }).waitFor();
  await page.locator('.sheet select.input option[value="26.1"]').waitFor({ state: 'attached' });
  await page.waitForFunction(() => +document.querySelector('.sheet input[type=number][min="1024"]').value >= 25565);
  await page.getByPlaceholder('Выживание').fill('Выживание');
  await page.locator('.sheet .check', { hasText: 'Minecraft EULA' }).locator('input').check();
  await shot('s1-wizard');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.waitForFunction(() => /#\/m\/servers\/\d+/.test(location.hash));
  await page.locator('.srv-head h2', { hasText: 'Выживание' }).waitFor();
  await ok(true, 'мастер создал сервер и открыл его карточку');
  await page.locator('.srv-sub', { hasText: '#7' }).waitFor({ timeout: 15000 });
  await ok(true, 'ядро Paper 26.1 #7 скачано');
  // запуск и консоль
  await page.locator('.srv-btns').getByRole('button', { name: 'Запустить' }).click();
  await page.locator('.srv-term', { hasText: 'Done (' }).waitFor({ timeout: 20000 });
  await ok(true, 'консоль показывает вывод сервера');
  await page.locator('.srv-cmd').fill('say всем привет');
  await page.keyboard.press('Enter');
  await page.locator('.srv-term', { hasText: 'cmd: say всем привет' }).waitFor();
  await ok(true, 'команда из строки ввода дошла до сервера');
  await page.locator('.srv-stat', { hasText: 'Игроки' }).locator('b', { hasText: '2 / 20' }).waitFor({ timeout: 20000 });
  await ok(await page.locator('.srv-stat', { hasText: 'Игроки' }).getByText('Steve, Alex').count() === 1, 'игроки онлайн: 2 / 20 (Steve, Alex)');
  await ok(await page.locator('.srv-state.ok', { hasText: 'Работает' }).count() === 1, 'статус «Работает»');
  await page.locator('.srv-cmd').press('ArrowUp');
  await ok(await page.locator('.srv-cmd').inputValue() === 'say всем привет', '↑ — история команд');
  await shot('s2-console');
  // файлы и редактор
  await page.locator('.seg button', { hasText: 'Файлы' }).click();
  await page.locator('.srv-frow', { hasText: 'server.properties' }).waitFor();
  await ok(await page.locator('.srv-frow', { hasText: 'server.jar' }).count() === 1 && await page.locator('.srv-frow', { hasText: 'eula.txt' }).count() === 1, 'файлы сервера: server.jar, eula.txt, server.properties');
  await page.locator('.srv-frow', { hasText: 'server.properties' }).click();
  await page.locator('.srv-edit-sheet .ce-input').waitFor();
  await page.locator('.srv-edit-sheet .ce-input').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nspawn-monsters=false');
  await page.keyboard.press('Control+s');
  await page.getByText('Сохранено').first().waitFor();
  await shot('s3-editor');
  await page.locator('.sheet').getByRole('button', { name: 'Закрыть' }).click();
  await ok(/spawn-monsters=false/.test(fs.readFileSync(path.join(DATA, 'files/servers/vyzhivanie/server.properties'), 'utf8')), 'правка в своём редакторе сохранена (Ctrl+S)');
  // настройки игры
  await page.locator('.seg button', { hasText: 'Игра' }).click();
  const motd = page.locator('label.field', { hasText: 'MOTD' }).locator('input');
  await motd.waitFor();
  await motd.fill('Мир друзей');
  await page.locator('.srv-body').getByRole('button', { name: 'Сохранить' }).click();
  await page.getByRole('button', { name: 'Отмена' }).click(); // «перезапустить?» — не сейчас
  await ok(/motd=Мир друзей/.test(fs.readFileSync(path.join(DATA, 'files/servers/vyzhivanie/server.properties'), 'utf8')), 'настройки игры: MOTD сохранён');
  await shot('s4-game');
  // плагин из «Кода»
  await page.locator('.seg button', { hasText: 'Плагины' }).click();
  await page.getByRole('button', { name: 'Из проекта в «Коде»' }).click();
  await page.locator('.srv-pick', { hasText: 'myplugin-1.0.jar' }).click();
  await page.getByRole('button', { name: 'Отмена' }).click();
  await page.locator('.srv-frow', { hasText: 'myplugin-1.0.jar' }).waitFor();
  await ok(fs.existsSync(path.join(DATA, 'files/servers/vyzhivanie/plugins/myplugin-1.0.jar')), 'плагин из «Кода» лёг в plugins/');
  await page.locator('.srv-frow', { hasText: 'myplugin' }).locator('.switch').click();
  await page.locator('.srv-frow.off', { hasText: 'myplugin' }).waitFor();
  await ok(true, 'плагин выключается переключателем');
  // настройки: порт занят
  await page.locator('.seg button', { hasText: 'Настройки' }).click();
  const portIn = page.locator('.srv-port input[type=number]').first();
  await portIn.waitFor();
  await portIn.fill('22');
  await page.locator('.srv-pnote.bad-text', { hasText: '1024' }).waitFor();
  await portIn.fill('8807');
  await page.locator('.srv-pnote.bad-text', { hasText: 'занят' }).waitFor();
  await ok(true, 'недопустимый и занятый порт подсвечены сразу');
  await shot('s5-settings');
  // список
  await page.goto(BASE + '/#/m/servers');
  await page.locator('.srv-card', { hasText: 'Выживание' }).locator('.srv-chip', { hasText: '2 / 20' }).waitFor();
  await ok(await page.locator('.srv-card .srv-chip.mono', { hasText: ':' }).count() === 1, 'карточка в списке: адрес, игроки, нагрузка');
  await shot('s6-list');
  await page.locator('.srv-card').getByRole('button', { name: 'Стоп' }).click();
  await page.locator('.srv-card .srv-state', { hasText: 'Остановлен' }).waitFor({ timeout: 15000 });
  await ok(true, 'остановка из списка');
  // Ctrl+K
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Сервер: Выж');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /#\/m\/servers\/\d+/.test(location.hash));
  await ok(true, 'Ctrl+K находит сервер');
  // телефон
  const m = await browser.newContext({ ...require('playwright').devices['iPhone 13'] });
  await m.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const p2 = await m.newPage();
  p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/#/m/servers/1');
  await p2.locator('.srv-term').waitFor();
  const ow = await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  if (SHOTS) await p2.screenshot({ path: path.join(SHOTS, 's7-phone.png') });
  await ok(ow, 'на телефоне без горизонтальной прокрутки');
  await ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e); await done(1); }
