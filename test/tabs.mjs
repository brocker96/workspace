// Тест вкладок Workspace в браузере: живые экраны, переключение без пересоздания, Alt+цифры, предпросмотр,
// восстановление после перезагрузки, закрытие, клавиши скрытой вкладки не срабатывают.
// Запуск: node test/tabs.mjs (нужен Playwright)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8803, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-tabs-'));
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close(); srv.kill(); await new Promise((r) => setTimeout(r, 500)); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-1500)); process.exit(c); }
const ok = async (c, m) => { if (!c) { console.error('FAIL:', m); await done(1); } console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await new Promise((r) => setTimeout(r, 100));
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
fs.mkdirSync(path.join(DATA, 'files/proj'), { recursive: true });
fs.writeFileSync(path.join(DATA, 'files/proj/app.py'), 'print("hi")\n');
browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 } });
await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message));
const tabs = () => page.$$eval('.wtabs:not([hidden]) .wtab', (els) => els.map((e) => (e.classList.contains('on') ? '*' : '') + (e.classList.contains('preview') ? '~' : '') + e.textContent.trim()));
try {
  await page.goto(BASE + '/#/');
  await page.waitForSelector('.side-nav');
  await ok((await tabs()).length === 0, 'на главной полоски вкладок нет');
  // открыть проект в «Коде» и файл
  await page.goto(BASE + '/#/m/code?src=local&file=' + encodeURIComponent('/proj/app.py'));
  await page.locator('.c-tab.on', { hasText: 'app.py' }).waitFor();
  await page.evaluate(() => { window.__codePage = document.querySelector('.c-page'); });
  await page.locator('.c-ed:not([hidden]) .ce-input').click();
  await page.keyboard.type('# правка');
  let t = await tabs();
  await ok(t.length === 0 && (await page.title()).startsWith('Код'), 'одна вкладка «Код» — полоски нет: ' + JSON.stringify(t));
  // в «Коде» несохранённая правка — мониторинг открывается рядом, а не на месте кода; терминал — Ctrl+клик (новая вкладка)
  await page.click('.side-nav [data-id="monitor"]');
  await page.waitForFunction(() => document.title.startsWith('Мониторинг'));
  t = await tabs();
  await ok(t.length === 2 && /^Код · proj/.test(t[0]) && t[1].startsWith('*Мониторинг'), 'несохранённый «Код» не заменён — мониторинг рядом: ' + JSON.stringify(t));
  await page.click('.side-nav [data-id="terminal"]', { modifiers: ['Control'] });
  await page.waitForFunction(() => document.title.startsWith('Терминал'));
  t = await tabs();
  await ok(t.length === 3 && t[2].startsWith('*Терминал'), 'Ctrl+клик — новая вкладка: ' + JSON.stringify(t));
  await page.keyboard.press('Alt+1');
  await page.waitForFunction(() => document.title.startsWith('Код'));
  await ok(await page.evaluate(() => document.querySelector('.c-page') === window.__codePage && document.querySelector('.c-page').isConnected), 'Alt+1 вернул тот же экран «Кода» (не пересоздан)');
  await ok(/# правка/.test(await page.locator('.c-ed:not([hidden]) .ce-input').inputValue()), 'несохранённая правка на месте');
  await ok(await page.evaluate(() => [...document.querySelectorAll('.pane')].filter((p) => !p.hidden).length === 1), 'видна одна панель, остальные спрятаны');
  // обычные переходы не плодят вкладки: терминал → главная → настройки → заметки встают на одно место
  await page.keyboard.press('Alt+3');
  await page.waitForFunction(() => document.title.startsWith('Терминал'));
  await page.click('.side-top a');
  await page.waitForFunction(() => document.title.startsWith('Главная'));
  await page.click('.side-nav [data-id="notes"]');
  await page.waitForFunction(() => document.title.startsWith('Заметки'));
  await page.goto(BASE + '/#/settings');
  await page.waitForFunction(() => document.title.startsWith('Настройки'));
  t = await tabs();
  await ok(t.length === 3 && t[2] === '*Настройки', 'переходы открываются в текущей вкладке: ' + JSON.stringify(t));
  // уже открытый раздел — переключение на его вкладку, а не дубль
  await page.click('.side-nav [data-id="monitor"]');
  await page.waitForFunction(() => document.title.startsWith('Мониторинг'));
  t = await tabs();
  await ok(t.length === 3 && t[1].startsWith('*Мониторинг') && t[2] === 'Настройки', 'открытый раздел — переход на его вкладку: ' + JSON.stringify(t));
  await page.keyboard.press('Alt+3');
  await page.waitForFunction(() => document.title.startsWith('Настройки'));
  // клавиши в скрытом «Коде» не срабатывают: Ctrl+P не открывает его быстрый переход
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(200);
  await ok(!(await page.$('.overlay')), 'Ctrl+P скрытого «Кода» не перехватывается');
  // перезагрузка: тяжёлые вкладки восстановились
  await page.goto(BASE + '/#/m/monitor');
  await page.reload();
  await page.waitForFunction(() => document.title.startsWith('Мониторинг'));
  t = await tabs();
  await ok(t.length === 3 && t.some((x) => /^\*Мониторинг/.test(x)) && t.some((x) => /^Код/.test(x)) && t.some((x) => /Настройки/.test(x)), 'после перезагрузки вкладки на месте: ' + JSON.stringify(t));
  await page.keyboard.press('Alt+1');
  await page.locator('.c-tab', { hasText: 'app.py' }).waitFor();
  await ok(true, 'вкладка «Код» поднялась по требованию с открытым проектом');
  // закрытие
  await page.locator('.wtab.on .wtab-x').click();
  await page.waitForFunction(() => !document.title.startsWith('Код'));
  t = await tabs();
  await ok(t.length === 2 && !t.some((x) => /Код/.test(x)), 'вкладка закрыта, открыта соседняя: ' + JSON.stringify(t));
  // + открывает раздел в новой вкладке
  await page.goto(BASE + '/#/');
  await page.waitForFunction(() => document.title.startsWith('Главная'));
  const before = (await tabs()).length;
  await page.click('.wtab-add');
  await page.keyboard.type('Файлы');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.title.startsWith('Файлы'));
  t = await tabs();
  await ok(t.length === before + 1 && t.some((x) => /Главная/.test(x)), '«+» открывает раздел рядом, не заменяя главную: ' + JSON.stringify(t));
  await ok(!errs.length, 'без ошибок JS ' + errs.join('; '));
  console.log('\nвсе проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error('FAIL', e.message.split('\n')[0]); console.error(errs); await done(1); }
