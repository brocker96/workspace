// Браузерный тест графических программ рабочего стола (настоящие OpenSSH + TigerVNC + noVNC): окно с xclock — вход по
// SSH-ключу и сверка отпечатка в шторке, картинка в окне, размер экрана следует за окном, после перезагрузки страницы —
// та же программа, буфер обмена (скопировал в программе → у тебя), закрытие окна гасит Xvnc, программа, которая сразу
// вышла, «Графика» в магазине и меню.
// Нужны: root, openssh-server, tigervnc-standalone-server, x11-apps, xclip, novnc. Без них тест пропускается.
// Запуск: node test/desktop-gui-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, execSync } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { startSshd } from './sshd.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8847, SSH_PORT = 8848, BASE = 'http://127.0.0.1:' + PORT;
const SHOTS = process.env.SHOTS || '';
const has = (b) => { try { execSync('command -v ' + b, { stdio: 'ignore', shell: '/bin/sh' }); return true; } catch { return false; } };
if (!has('Xvnc') || !has('xclock') || !fs.existsSync('/usr/share/novnc/core/rfb.js')) { console.log('пропуск: нет Xvnc, xclock или novnc'); process.exit(0); }
const sshd = await startSshd({ port: SSH_PORT });
if (!sshd) { console.log('пропуск: нужен root и openssh-server'); process.exit(0); }
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-gui-ui-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const xvnc = () => { try { return execSync("pgrep -fc 'Xvnc :4[0-9]'", { shell: '/bin/sh' }).toString().trim() | 0; } catch { return 0; } };
const xvncGeom = () => { try { return execSync("pgrep -fa 'Xvnc :4[0-9]'", { shell: '/bin/sh' }).toString(); } catch { return ''; } };

let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_APP_DIRS: '/nonexistent' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); sshd.close(); await sleep(600); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000), sshd.log().slice(-800)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const step = () => Math.floor(Date.now() / 30000);
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, step()) });
await api('POST', 'files/hosts', { name: 'Этот сервер', host: '127.0.0.1', port: SSH_PORT, user: sshd.user });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); if (process.env.DBG) page.on('console', (m) => console.log('[console]', m.text()));
  const shot = async (n) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, n + '.png') }); };
  await page.goto(BASE + '/#/desktop');
  await page.locator('.desk').waitFor();
  const before = xvnc();

  /* ---------- запуск: ключ, отпечаток, картинка ---------- */
  await page.evaluate(() => W.desktop.openWin('gui', { run: 'xclock -update 1', title: 'Часы' }));
  const win = page.locator('.dw[data-app="gui"]');
  await win.waitFor();
  const sheet = page.locator('.sheet', { hasText: 'Вход на' });
  await sheet.waitFor();
  await sheet.locator('.seg button', { hasText: 'SSH-ключ' }).click();
  await sheet.locator('.f-key').fill(sshd.privateKey);
  await sheet.locator('button.primary').click();
  await page.locator('.sheet', { hasText: 'Первое подключение' }).locator('button.primary').click();
  const canvas = win.locator('.gv-screen canvas');
  await canvas.waitFor({ timeout: 25000 }).catch(async (e) => { console.log('status:', await win.locator('.gv-st').textContent()); throw e; });
  await win.locator('.gv-st').waitFor({ state: 'hidden', timeout: 15000 });
  ok(xvnc() === before + 1, 'окно «Часы»: вход по ключу, сверка отпечатка — и на сервере поднят Xvnc');
  ok(await win.locator('.dw-title, .dw-bar').first().textContent().then((t) => /Часы/.test(t)), 'заголовок окна — имя программы');
  // картинка: на холсте не один цвет (циферблат нарисован)
  await sleep(800);
  const colors = async () => page.evaluate(() => {
    const c = document.querySelector('.dw[data-app="gui"] .gv-screen canvas'); const x = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const s = new Set(); for (let i = 0; i < x.length; i += 4 * 97) s.add(x[i] + ',' + x[i + 1] + ',' + x[i + 2]); return { n: s.size, w: c.width, h: c.height };
  });
  let cv = await colors();
  ok(cv.n >= 2, 'в окне видна программа (холст noVNC не пустой): ' + cv.w + '×' + cv.h);
  const body = await win.locator('.dw-body').boundingBox();
  ok(Math.abs(cv.w - body.width) <= 4 && Math.abs(cv.h - body.height) <= 4, 'экран программы — ровно по размеру окна');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ws:desk')).wins.find((w) => w.app === 'gui').params);
  ok(saved.gid && saved.run === 'xclock -update 1' && saved.host, 'окно помнит свою программу (gid) — для перезагрузки');
  await shot('g1-xclock');

  /* ---------- развернуть: экран программы растёт ---------- */
  await win.locator('.dw-btn[aria-label^="Развернуть"]').click();
  let grown = null;
  for (let i = 0; i < 40 && !grown; i++) { await sleep(150); const c = await colors(); if (c.w > cv.w + 100 && c.h > cv.h + 100) grown = c; }
  ok(grown, 'развернул окно — экран программы стал больше (' + (grown && grown.w + '×' + grown.h) + ')');

  /* ---------- буфер обмена: скопировал в программе — есть у тебя ---------- */
  if (has('xclip')) {
    const gid = saved.gid;
    const disp = (xvncGeom().match(/Xvnc (:4\d)/) || [])[1];
    execSync(`printf 'привет из окна' | DISPLAY=${disp} xclip -selection clipboard -loops 1 >/dev/null 2>&1 &`, { shell: '/bin/sh' });
    let clip = '';
    for (let i = 0; i < 40 && clip !== 'привет из окна'; i++) { await sleep(150); clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => '')); }
    ok(clip === 'привет из окна', 'буфер: скопировал в программе — лежит в буфере компьютера');
    // и обратно: в буфере компьютера → программа (при фокусе окна)
    await page.evaluate(() => navigator.clipboard.writeText('из браузера'));
    await win.locator('.gv-screen').click({ position: { x: 20, y: 20 } });
    let back = '';
    for (let i = 0; i < 30 && back !== 'из браузера'; i++) { await sleep(150); try { back = execSync(`DISPLAY=${disp} timeout 2 xclip -selection clipboard -o`, { shell: '/bin/sh' }).toString(); } catch { /* */ } }
    ok(back === 'из браузера', 'буфер: скопировал у себя → вставляется в программе');
    void gid;
  } else console.log('# пропуск буфера: нет xclip');

  /* ---------- перезагрузка: та же программа ---------- */
  await page.reload();
  await page.locator('.desk').waitFor();
  await page.locator('.dw[data-app="gui"] .gv-screen canvas').waitFor({ timeout: 15000 });
  await page.locator('.dw[data-app="gui"] .gv-st').waitFor({ state: 'hidden', timeout: 15000 });
  ok(xvnc() === before + 1 && (await page.evaluate(() => JSON.parse(localStorage.getItem('ws:desk')).wins.find((w) => w.app === 'gui').params.gid)) === saved.gid,
    'после перезагрузки — та же программа, без нового входа и второго Xvnc');
  ok(await page.locator('.sheet').count() === 0, 'ключ второй раз не спрашивали');
  await page.locator('.dw[data-app="gui"] .gv-screen canvas').click({ position: { x: 30, y: 30 } });
  await page.keyboard.press('Alt+KeyD');
  await page.locator('.dl').waitFor({ timeout: 3000 });
  ok(true, 'фокус в программе — Alt-клавиши рабочего стола всё равно работают');
  await page.keyboard.press('Escape');
  await page.locator('.dl').waitFor({ state: 'detached' }).catch(() => {});

  /* ---------- закрыть окно: Xvnc гаснет ---------- */
  await page.locator('.dw[data-app="gui"] .dw-close').click();
  await page.locator('.sheet', { hasText: 'Закрыть «Часы»' }).locator('button.danger, button.primary').last().click();
  await page.locator('.dw[data-app="gui"]').waitFor({ state: 'detached' });
  let gone = false; for (let i = 0; i < 60 && !gone; i++) { await sleep(100); gone = xvnc() === before; }
  ok(gone, 'закрыл окно (с подтверждением) — X-сервер на сервере погашен');
  ok((await api('GET', 'desktop/gui')).items.length === 0, 'и в списке программ пусто');

  /* ---------- звук: программа пищит 440 Гц — играет в браузере, кнопка в заголовке выключает ---------- */
  if (has('pulseaudio') && has('parec') && has('pacat')) {
    const tone = `python3 -c 'import math,struct,sys;b=b"".join(struct.pack("<hh",v,v) for v in (int(8000*math.sin(i*2*math.pi*440/48000)) for i in range(4800)));[sys.stdout.buffer.write(b) for _ in iter(int,1)]' | pacat --raw --format=s16le --rate=48000 --channels=2`;
    await page.evaluate((run) => W.desktop.openWin('gui', { run, title: 'Пищалка' }), tone);
    const snd = page.locator('.dw[data-app="gui"]');
    const sh2 = page.locator('.sheet', { hasText: 'Вход на' });
    await sh2.waitFor();
    await sh2.locator('.seg button', { hasText: 'SSH-ключ' }).click();
    await sh2.locator('.f-key').fill(sshd.privateKey);
    await sh2.locator('button.primary').click();
    await snd.locator('.gv-st').waitFor({ state: 'hidden', timeout: 25000 });
    await snd.locator('.gv-screen').click({ position: { x: 40, y: 40 } }); // действие человека — браузер разрешает звук
    const peak = async () => { const a = (await page.evaluate(() => W.desktop.audio()))[0]; return a && a.stats ? a.stats.peak : 0; };
    let p = 0; for (let i = 0; i < 60 && p < 0.2; i++) { await sleep(200); p = await peak(); }
    const st = (await page.evaluate(() => W.desktop.audio()))[0];
    ok(p > 0.2 && p < 0.3 && st.ctx === 'running', 'звук программы играет в браузере (громкость ' + p.toFixed(2) + ', запас ' + Math.round(st.stats.buffered) + ' мс)');
    ok(st.stats.buffered < 400, 'задержка звука небольшая — меньше 400 мс');
    const parec = () => { try { return execSync("pgrep -fc '[p]arec --server'", { shell: '/bin/sh' }).toString().trim() | 0; } catch { return 0; } };
    ok(parec() === 1 && !(await snd.locator('.dw-snd').evaluate((e) => e.classList.contains('off'))), 'значок звука включён, на сервере один parec');
    await snd.locator('.dw-snd').click();
    let off = false; for (let i = 0; i < 40 && !off; i++) { await sleep(100); off = parec() === 0; }
    const saved1 = await page.waitForFunction(() => JSON.parse(localStorage.getItem('ws:desk')).wins.find((w) => w.app === 'gui').params.mute === '1', null, { timeout: 3000 }).then(() => true, () => false);
    ok(off && await snd.locator('.dw-snd').evaluate((e) => e.classList.contains('off')) && saved1,
      'кнопка «Звук» — выключил: поток остановлен, выбор запомнен');
    await snd.locator('.dw-snd').click();
    p = 0; for (let i = 0; i < 60 && p < 0.2; i++) { await sleep(200); p = await peak(); }
    ok(p > 0.2, 'включил обратно — снова играет');
    await snd.locator('.dw-close').click();
    await page.locator('.sheet', { hasText: 'Закрыть «Пищалка»' }).locator('button.danger, button.primary').last().click();
    await snd.waitFor({ state: 'detached' });
  } else console.log('# пропуск звука: нет pulseaudio/parec');

  /* ---------- программа, которая сразу вышла ---------- */
  await page.evaluate(() => W.desktop.openWin('gui', { run: 'echo нет дисплея >&2; exit 3', title: 'Сломанная' }));
  const bad = page.locator('.dw[data-app="gui"]');
  await page.locator('.sheet', { hasText: 'Вход на' }).locator('.seg button', { hasText: 'SSH-ключ' }).click();
  await page.locator('.sheet .f-key').fill(sshd.privateKey);
  await page.locator('.sheet', { hasText: 'Вход на' }).locator('button.primary').click();
  await bad.locator('.gv-st', { hasText: 'Программа закрылась (код 3)' }).waitFor({ timeout: 20000 });
  ok(/нет дисплея/.test(await bad.locator('.gv-out').textContent()) && await bad.locator('button', { hasText: 'Запустить снова' }).isVisible(), 'сразу вышла: код, её последние слова и «Запустить снова»');
  await shot('g2-exit');
  await bad.locator('button', { hasText: 'Закрыть окно' }).click();
  await bad.waitFor({ state: 'detached' });

  /* ---------- магазин и меню ---------- */
  await page.evaluate(() => W.desktop.openWin('store'));
  const store = page.locator('.dw[data-app="store"]');
  await store.locator('.ds-cat', { hasText: 'Графика' }).waitFor();
  ok(await store.locator('.ds-item', { hasText: 'Графика: основа' }).count() === 1 && await store.locator('.ds-item', { hasText: 'Mousepad' }).count() === 1, 'магазин: раздел «Графика» — основа и программы с окнами');
  await store.locator('.dw-close').click();
  if (fs.existsSync('/usr/bin/xclock')) {
    await page.keyboard.press('Alt+KeyD');
    await page.locator('.dl-in').fill('xclock');
    const it = page.locator('.dl-item', { hasText: 'xclock' }).first();
    await it.waitFor();
    ok(!(await it.getAttribute('disabled')) && !(await it.evaluate((e) => e.classList.contains('dis'))), 'меню: графическая программа больше не «скоро» — запускается');
    await page.keyboard.press('Escape');
  }
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await done(0);
} catch (e) { console.error(e); await done(1); }
