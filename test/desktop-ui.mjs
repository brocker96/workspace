// Браузерный тест рабочего стола: окна-разделы без меню (embed), перетаскивание и прилипание к краям, Alt-клавиши
// (и внутри окон), сворачивание, рабочие столы, «Магазин» (поиск, установка с кодом 2FA, живой журнал),
// терминал в окне (SSH на тестовый сервер), раскладка и терминал после перезагрузки, блокировка паролем, выход
// в обычный Workspace без порчи его вкладок, телефон. apt и root-служба подменены.
// Запуск: node test/desktop-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { startSftp, makeKeys } from './sftp-server.mjs';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8837, SSH_PORT = 8838, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dui-'));
const REMOTE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-dui-r-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

const BIN = path.join(DATA, 'bin'); fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'apt-cache'), `#!/bin/sh
if [ "$1" = search ]; then printf 'htop - interactive processes viewer\\nhtop-extra - more\\n'; fi
`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'apt-sync'), `#!/bin/sh
python3 - "$1" "$2" "$3" <<'PY'
import json, sys, time
req = json.load(open(sys.argv[1]))
st = dict(id=req['id'], action=req['action'], pkgs=req['pkgs'], started=int(time.time()*1000))
json.dump(dict(st, state='running'), open(sys.argv[2], 'w'))
with open(sys.argv[3], 'w') as log:
    for i in range(3):
        log.write('Unpacking ' + ' '.join(req['pkgs']) + ' (' + str(i) + ') ...\\n'); log.flush(); time.sleep(0.5)
    log.write('Готово ✓\\n')
json.dump(dict(st, state='done', code=0, finished=int(time.time()*1000)), open(sys.argv[2], 'w'))
PY
`, { mode: 0o755 });

fs.writeFileSync(path.join(BIN, 'flatpak'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
const FH_PORT = 9364;
const fh = (await import('node:http')).createServer((q, res) => { q.resume(); q.on('end', () => {
  res.writeHead(q.url === '/search' ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(q.url === '/search' ? { hits: [{ app_id: 'com.valvesoftware.Steam', name: 'Steam', summary: 'Launcher for the Steam software distribution service', type: 'desktop-application', developer_name: 'Valve' }] } : {}));
}); }).listen(FH_PORT, '127.0.0.1');
let log = '', browser = null;
const sshSrv = await startSftp({ root: REMOTE, port: SSH_PORT, password: 'shell-pass', hostKey: makeKeys().host.private });
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_APT_CACHE: path.join(BIN, 'apt-cache'), WS_APT_SYNC: path.join(BIN, 'apt-sync'), WS_APP_DIRS: '/nonexistent', WS_FLATHUB_API: 'http://127.0.0.1:' + FH_PORT, WS_FLATPAK: path.join(BIN, 'flatpak') },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { fh.close(); if (browser) await browser.close().catch(() => {}); srv.kill(); sshSrv.close(); await sleep(600); for (const d of [DATA, REMOTE]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const step = () => Math.floor(Date.now() / 30000);
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, step()) });
await api('POST', 'files/hosts', { name: 'Мой VPS', host: '127.0.0.1', port: SSH_PORT, user: 'tester' });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n) => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  const box = (sel) => page.locator(sel).first().boundingBox();
  const area = async () => box('.desk-area');

  // обычный Workspace: вкладки, которые рабочий стол не должен испортить
  await page.goto(BASE + '/#/m/tasks');
  await page.locator('.side .desk-entry').waitFor();
  const tabsBefore = await page.evaluate(() => localStorage.getItem('ws:tabs2'));
  await page.locator('.side .desk-entry').click();
  await page.locator('.desk').waitFor();
  ok(await page.evaluate(() => document.body.classList.contains('desk-on') && getComputedStyle(document.getElementById('app')).visibility === 'hidden') && /Рабочий стол/.test(await page.title()), 'вход: рабочий стол на весь экран, Workspace под ним спрятан');
  ok(await page.locator('.desk-sc').count() >= 5 && await page.locator('.db-ws button').count() === 4 && /\d\d:\d\d/.test(await page.locator('.db-clock b').textContent()), 'ярлыки, 4 рабочих стола, часы');
  await sleep(300);
  ok((await api('GET', 'me/events')).events.some((e) => e.kind === 'desktop'), 'вход в рабочий стол — в журнале безопасности');

  /* ---------- меню и окно-раздел ---------- */
  await page.keyboard.press('Alt+KeyD');
  await page.locator('.dl').waitFor();
  await page.locator('.dl-in').fill('замет');
  ok(await page.locator('.dl-item').count() === 1, 'меню: поиск по разделам');
  await page.keyboard.press('Enter');
  const notes = page.locator('.dw[data-app="m:notes"]');
  await notes.waitFor();
  await page.locator('.db-win', { hasText: 'Заметки' }).waitFor();
  const nf = page.frameLocator('.dw[data-app="m:notes"] iframe');
  await nf.locator('.page').first().waitFor();
  ok(await nf.locator('.side').isHidden() && await nf.locator('.topbar').isHidden(), 'в окне — сам раздел, без меню и верхней панели');
  ok(await page.locator('.dl').count() === 0, 'меню закрылось');

  // перетаскивание к левому краю — левая половина
  const w0 = (await notes.boundingBox()).width;
  let b = await notes.locator('.dw-bar').boundingBox(); let A = await area();
  await page.mouse.move(b.x + 200, b.y + 15); await page.mouse.down();
  await page.mouse.move(b.x + 100, b.y + 40, { steps: 5 }); await page.mouse.move(A.x + 2, b.y + 60, { steps: 8 });
  ok(await page.locator('.desk-snap').isVisible(), 'у края — подсказка, куда прилипнет');
  await page.mouse.up();
  b = await notes.boundingBox();
  ok(Math.abs(b.x - A.x) < 2 && Math.abs(b.width - A.width / 2) < 3 && Math.abs(b.height - A.height) < 3, 'прилипло к левой половине');
  // оторвать — вернётся прежний размер
  await page.mouse.move(b.x + 150, b.y + 15); await page.mouse.down(); await page.mouse.move(b.x + 400, b.y + 60, { steps: 8 }); await page.mouse.up();
  const freeB = await notes.boundingBox();
  ok(Math.abs(freeB.width - w0) < 2 && freeB.y > A.y + 30 && freeB.x < b.x + 400 && freeB.x + freeB.width > b.x + 400, 'оторвал от края — окно прежнего размера под курсором');
  // размер за угол
  await page.mouse.move(freeB.x + freeB.width - 2, freeB.y + freeB.height - 2); await page.mouse.down(); await page.mouse.move(freeB.x + freeB.width + 120, freeB.y + freeB.height + 40, { steps: 6 }); await page.mouse.up();
  b = await notes.boundingBox();
  ok(Math.abs(b.width - freeB.width - 120) < 4 && Math.abs(b.height - freeB.height - 40) < 4, 'размер тянется за угол');

  // второе окно, Alt-клавиши
  await page.locator('.desk-sc', { hasText: 'Мониторинг' }).dblclick();
  const mon = page.locator('.dw[data-app="m:monitor"]');
  await mon.waitFor();
  await page.frameLocator('.dw[data-app="m:monitor"] iframe').locator('.page').first().waitFor();
  ok(await mon.evaluate((e) => e.classList.contains('on')) && !(await notes.evaluate((e) => e.classList.contains('on'))), 'новое окно — в фокусе');
  await page.keyboard.press('Alt+ArrowRight');
  A = await area(); b = await mon.boundingBox();
  ok(Math.abs(b.x - (A.x + A.width - A.width / 2)) < 3 && Math.abs(b.width - A.width / 2) < 3, 'Alt+→ — правая половина');
  await page.keyboard.press('Alt+ArrowUp');
  b = await mon.boundingBox();
  ok(Math.abs(b.width - A.width) < 2 && Math.abs(b.height - A.height) < 2, 'Alt+↑ — во весь экран');
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+Backquote');
  ok(await notes.evaluate((e) => e.classList.contains('on')), 'Alt+` — следующее окно');
  // клавиши работают и когда фокус внутри окна
  await nf.locator('.page').first().click();
  await page.waitForTimeout(150);
  ok(await page.evaluate(() => document.activeElement && document.activeElement.tagName === 'IFRAME'), 'фокус — внутри окна');
  await page.keyboard.press('Alt+KeyM');
  await page.waitForTimeout(150);
  ok(await notes.isHidden() && await page.locator('.db-win.min', { hasText: 'Заметки' }).count() === 1 && await mon.evaluate((e) => e.classList.contains('on')), 'Alt+M внутри окна — свернулось, фокус у следующего');
  await page.locator('.db-win', { hasText: 'Заметки' }).click();
  ok(await notes.isVisible() && await notes.evaluate((e) => e.classList.contains('on')), 'клик в панели задач — развернулось');
  await shot('d1-windows');

  /* ---------- рабочий стол 2: магазин ---------- */
  await page.keyboard.press('Alt+Digit2');
  ok(await notes.isHidden() && await mon.isHidden() && await page.locator('.db-win').count() === 0 && await page.locator('.db-ws button.on').textContent() === '2', 'Alt+2 — пустой второй рабочий стол');
  await page.locator('.desk-sc', { hasText: 'Магазин' }).dblclick();
  const store = page.locator('.dw[data-app="store"]');
  await store.locator('.ds-cat').first().waitFor();
  ok(await store.locator('.ds-item').count() > 20, 'магазин: витрина по категориям');
  await store.locator('.ds-in').fill('htop');
  await store.locator('.ds-search button').click();
  await store.locator('.ds-item', { hasText: 'htop-extra' }).waitFor();
  ok(await store.locator('.ds-cat', { hasText: 'Flathub' }).isVisible() && await store.locator('.ds-item', { hasText: 'Steam' }).locator('.ds-src', { hasText: 'Flathub' }).isVisible() && await store.locator('.ds-cat', { hasText: 'apt' }).isVisible(),
    'поиск: Flathub (Steam) и apt — двумя группами');
  await store.locator('.ds-item:has(b:text-is("htop"))').locator('button', { hasText: 'Установить' }).click();
  const sheet = page.locator('.sheet', { hasText: 'Код 2FA' });
  await sheet.waitFor();
  ok(/Установить: htop/.test(await sheet.textContent()), 'установка спрашивает код 2FA');
  await sheet.locator('input').fill(hotp(st.secret, step() + 1));
  await sheet.locator('button', { hasText: 'Подтвердить' }).click();
  await store.locator('.ds-log').waitFor();
  await store.locator('.ds-log', { hasText: 'Unpacking htop (1)' }).waitFor({ timeout: 5000 });
  ok(await page.locator('.db-job').isVisible() && await page.locator('.db-sudo').isVisible(), 'журнал идёт вживую; в трее — установка и «sudo» на 10 минут');
  await shot('d2-store');
  await store.locator('.ds-job.ok').waitFor({ timeout: 8000 });
  ok(/Готово ✓/.test(await store.locator('.ds-log').textContent()) && await page.locator('.db-job').isHidden(), 'установка закончилась');
  // второй раз — без кода
  await store.locator('button', { hasText: 'Обновить всё' }).click();
  await store.locator('.ds-job.run, .ds-job.ok').first().waitFor();
  ok(await page.locator('.sheet', { hasText: 'Код 2FA' }).count() === 0, 'в течение 10 минут — без нового кода');
  await store.locator('.ds-job.ok').waitFor({ timeout: 8000 });

  /* ---------- терминал ---------- */
  await page.keyboard.press('Alt+Enter');
  const term = page.locator('.dw[data-app="term"]');
  await term.waitFor();
  const tf = page.frameLocator('.dw[data-app="term"] iframe');
  await tf.locator('.sheet input[type="password"]').first().waitFor();
  await tf.locator('.sheet input[type="password"]').first().fill('shell-pass');
  await tf.locator('.sheet button.primary').click();
  await tf.locator('.sheet', { hasText: 'Первое подключение' }).locator('button.primary').click();
  await tf.locator('.t-box', { hasText: 'Добро пожаловать' }).waitFor({ timeout: 8000 });
  ok(await tf.locator('.t-tabs').isHidden(), 'терминал в окне: SSH на «Мой VPS» (127.0.0.1), без своих вкладок');
  await page.waitForFunction(() => (JSON.parse(localStorage.getItem('ws:desk')).wins.find((w) => w.app === 'term') || {}).params?.sid);
  await tf.locator('.t-box').click();
  await page.keyboard.type('echo привет из окна\r');
  await tf.locator('.t-box', { hasText: 'привет из окна' }).nth(0).waitFor();
  await page.waitForFunction(() => /tester@test/.test(document.querySelector('.db-win.on')?.textContent || ''));
  ok(true, 'заголовок окна — из терминала');
  await shot('d3-term');

  /* ---------- перезагрузка: всё на месте ---------- */
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('ws:desk')));
  await page.reload();
  await page.locator('.desk .dw').first().waitFor({ state: 'attached' });
  ok(await page.locator('.db-ws button.on').textContent() === '2' && await page.locator('.dw').count() === before.wins.length, 'после перезагрузки: тот же рабочий стол и все окна');
  await tf.locator('.t-box', { hasText: 'привет из окна' }).first().waitFor({ timeout: 8000 });
  ok(await tf.locator('.sheet').count() === 0, 'терминал вернулся к той же SSH-сессии без пароля');
  await page.keyboard.press('Alt+Digit1');
  await page.waitForTimeout(300); // анимация появления
  b = await notes.boundingBox();
  const wn = before.wins.find((w) => w.app === 'm:notes'); A = await area();
  ok(Math.abs(b.x - A.x - wn.x) < 2 && Math.abs(b.width - wn.w) < 2, 'окна на своих местах и своих размерах');

  /* ---------- блокировка ---------- */
  await page.keyboard.press('Alt+KeyL');
  await page.locator('.desk-lock').waitFor();
  ok(await page.locator('.desk-lock .lock-clock b').textContent() !== '', 'Alt+L — экран блокировки с часами');
  await page.reload();
  await page.locator('.desk-lock').waitFor();
  ok(true, 'перезагрузка не снимает блокировку');
  await page.locator('.desk-lock input').fill('wrong');
  await page.keyboard.press('Enter');
  await page.locator('.lock-err', { hasText: 'не подошёл' }).waitFor();
  await shot('d4-lock');
  await page.locator('.desk-lock input').fill('correct horse battery');
  await page.keyboard.press('Enter');
  await page.locator('.desk-lock').waitFor({ state: 'detached' });
  ok(true, 'неверный пароль — нет, верный — разблокировано');

  /* ---------- закрыть терминал: сессия завершается ---------- */
  await page.keyboard.press('Alt+Digit2');
  await term.locator('.dw-close').click();
  await term.waitFor({ state: 'detached' });
  await sleep(300);
  ok((await api('GET', 'term/sessions')).sessions.length === 0, 'закрыл окно терминала — SSH-сессия завершена');

  /* ---------- оформление ---------- */
  await page.keyboard.press('Alt+KeyD');
  await page.locator('.dl-in').fill('обои');
  await page.keyboard.press('Enter');
  await page.locator('.lk-wall', { hasText: 'Сияние' }).click();
  ok(await page.locator('.desk').getAttribute('data-wall') === 'aurora', 'обои меняются');
  await shot('d5-look');

  /* ---------- выход ---------- */
  await page.locator('.db-tray button[aria-label="Выйти из рабочего стола"]').click();
  await page.waitForFunction(() => !document.body.classList.contains('desk-on'));
  ok(await page.locator('.side').isVisible() && await page.locator('.desk').isHidden(), 'выход — обычный Workspace');
  ok(await page.evaluate(() => localStorage.getItem('ws:tabs2')) === tabsBefore, 'вкладки Workspace окна рабочего стола не трогали');
  ok(!errs.length, 'без ошибок JS: ' + errs.join('; '));

  /* ---------- телефон ---------- */
  const pctx = await browser.newContext({ ...devices['iPhone 13'] });
  await pctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const ph = await pctx.newPage();
  await ph.goto(BASE + '/#/desktop');
  await ph.locator('.desk-sc', { hasText: 'Файлы' }).dblclick();
  const fw = ph.locator('.dw[data-app="m:files"]'); await fw.waitFor(); await ph.waitForTimeout(300);
  const pb = await fw.boundingBox(), pa = await ph.locator('.desk-area').boundingBox();
  ok(Math.abs(pb.width - pa.width) < 2 && Math.abs(pb.height - pa.height) < 2, 'телефон: окна во весь экран');
  if (SHOTS) { await ph.waitForTimeout(500); await ph.screenshot({ path: path.join(SHOTS, 'd6-phone.png') }); }
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
