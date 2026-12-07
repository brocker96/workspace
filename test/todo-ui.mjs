// Браузерный тест задач (8b): «Сегодня» с просроченными, быстрый ввод с подсказками распознанного, отметка выполненной,
// повторяющаяся задача, карточка (срок, чек-лист, описание со [[ссылкой]] на заметку), проекты, доска с перетаскиванием,
// задачи в заметке, Ctrl+K, телефон. Нужен Playwright.
// Запуск: node test/todo-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8834, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-tdui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '', TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

// задачи, как в живом списке
const TODAY = (await api('GET', 'tasks')).today;
const plus = (n) => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const work = await api('POST', 'tasks/projects', { name: 'Workspace', color: '#3b82f6' });
const home = await api('POST', 'tasks/projects', { name: 'Дом', color: '#22c55e' });
await api('POST', 'notes', { title: 'Идеи для Workspace', body: '- бэкапы\n- глобальный поиск' });
await api('POST', 'tasks', { title: 'Продлить домен', due: plus(-2), priority: 3, project: work.id });
await api('POST', 'tasks', { title: 'Сделать бэкапы на S3', due: TODAY, at: '21:00', priority: 2, project: work.id, body: 'Список идей: [[Идеи для Workspace]]', checklist: [{ t: 'Выбрать хранилище', done: true }, { t: 'Шифрование' }, { t: 'Восстановление' }] });
await api('POST', 'tasks', { title: 'Зарядка', due: TODAY, at: '07:30', repeat: 'weekdays', project: home.id });
await api('POST', 'tasks', { title: 'Оплатить интернет', due: plus(3), project: home.id, tags: ['счета'] });
await api('POST', 'tasks', { title: 'Карточки для учёбы', project: work.id, status: 'doing' });
await api('POST', 'tasks', { title: 'Глобальный поиск', project: work.id, priority: 1 });
await api('POST', 'tasks', { title: 'Купить лампочки', tags: ['дом'] });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  const rowOf = (t, pg = page) => pg.locator('.td-row').filter({ has: pg.locator('.td-row-title span', { hasText: new RegExp('^' + t + '$') }) });
  const tasks = async () => (await api('GET', 'tasks')).tasks;

  /* ---------- «Сегодня» ---------- */
  await page.goto(BASE + '/#/m/tasks');
  await page.locator('.td-row').first().waitFor();
  ok(await page.locator('.td-title h2').innerText() === 'Сегодня', 'открылось «Сегодня»');
  ok(await page.locator('.td-group.over .td-row').count() === 1 && await rowOf('Продлить домен').locator('.td-when.over').count() === 1, 'просроченная — отдельной группой, красным');
  ok(await page.locator('.td-group').nth(1).locator('.td-row').count() === 2, 'на сегодня — две');
  const bk = rowOf('Сделать бэкапы на S3');
  ok(/21:00/.test(await bk.locator('.td-when').innerText()) && await bk.locator('.td-cl').innerText() === '1/3' && await bk.locator('.td-ln').count() === 1 && await bk.locator('.td-pr', { hasText: 'Workspace' }).count() === 1,
    'в строке: время, чек-лист 1/3, ссылка на заметку, проект');
  ok(await page.locator('.td-f.on b').innerText() === '3', 'счётчик «Сегодня» красный — есть просроченные');
  await shot('t1-today');

  /* ---------- быстрый ввод ---------- */
  const q = page.locator('.td-quick-in');
  await q.fill('Позвонить маме завтра в 18:00 !1 #семья @Дом');
  await page.locator('.td-chip.date').waitFor();
  ok(await page.locator('.td-chip.date').innerText() === 'Завтра 18:00' && await page.locator('.td-chip.p3').count() === 1 && await page.locator('.td-chip.tag', { hasText: '#семья' }).count() === 1 && await page.locator('.td-chip', { hasText: 'Дом' }).count() === 1,
    'под полем видно распознанное: срок, приоритет, тег, проект');
  await shot('t2-quick');
  await q.press('Enter');
  await page.locator('.toast', { hasText: 'на завтра' }).waitFor();
  ok(await q.inputValue() === '' && await rowOf('Позвонить маме').count() === 0, 'добавлено на завтра — в «Сегодня» не видно, тост сказал куда');
  await q.fill('Вынести мусор');
  await q.press('Enter');
  await rowOf('Вынести мусор').waitFor();
  ok((await tasks()).find((t) => t.title === 'Вынести мусор').due === TODAY, 'в «Сегодня» без даты — на сегодня');

  /* ---------- выполнить ---------- */
  await rowOf('Вынести мусор').locator('.td-check').click();
  await rowOf('Вынести мусор').waitFor({ state: 'detached' });
  ok((await tasks()).find((t) => t.title === 'Вынести мусор').status === 'done', 'галочка — выполнено, строка ушла');
  await rowOf('Зарядка').locator('.td-check').click();
  await page.locator('.toast', { hasText: 'Следующий раз' }).waitFor();
  const z = (await tasks()).find((t) => t.title === 'Зарядка');
  ok(z.status === 'todo' && z.due > TODAY, 'повторяющаяся (по будням) переехала на следующий будний день');

  /* ---------- карточка ---------- */
  await bk.click();
  const sh = page.locator('.sheet.td-sheet');
  await sh.waitFor();
  ok(await sh.locator('.td-t-title').inputValue() === 'Сделать бэкапы на S3' && await sh.locator('.td-cl-item').count() === 3, 'карточка: название, чек-лист');
  ok(await sh.locator('.td-prev a.wl', { hasText: 'Идеи для Workspace' }).count() === 1, 'описание — markdown со [[ссылкой]] на заметку');
  await sh.locator('.td-cl-item').nth(1).locator('.td-check').click();
  await sh.locator('.td-cl-list + input').fill('Проверить на тестовом VPS');
  await sh.locator('.td-cl-list + input').press('Enter');
  ok(await sh.locator('.td-cl-item').count() === 4 && await sh.locator('.td-cl-item.on').count() === 2, 'чек-лист: отметить и добавить пункт');
  await sh.locator('.td-qdates .chip', { hasText: 'Завтра' }).click();
  await sh.locator('select').nth(2).selectOption('3');
  await shot('t3-card');
  await sh.getByRole('button', { name: 'Сохранить' }).click();
  await sh.waitFor({ state: 'detached' });
  const b2 = (await tasks()).find((t) => t.title === 'Сделать бэкапы на S3');
  ok(b2.due === plus(1) && b2.at === '21:00' && b2.priority === 3 && b2.checklist.length === 4 && b2.checklist.filter((x) => x.done).length === 2, 'сохранено: завтра, высокий приоритет, чек-лист');
  ok(await rowOf('Сделать бэкапы на S3').count() === 0, 'ушла из «Сегодня»');

  // ссылка из карточки открывает заметку
  await page.locator('.wm-f', { hasText: 'Предстоящие' }).click();
  await rowOf('Сделать бэкапы на S3').click();
  await page.locator('.td-sheet .td-prev a.wl').click();
  await page.waitForFunction(() => /#\/m\/notes\/\d+/.test(location.hash));
  await page.locator('.nt-title').waitFor();
  ok(await page.locator('.nt-title').inputValue() === 'Идеи для Workspace', '[[ссылка]] в задаче открыла заметку');
  ok(await page.locator('.nt-task', { hasText: 'Сделать бэкапы на S3' }).count() === 1, 'в заметке видно задачу, которая на неё ссылается');
  // задача из заметки
  await page.getByRole('button', { name: 'Ещё действия' }).click();
  await page.locator('.menu button', { hasText: 'Задача по заметке' }).click();
  await page.locator('.sheet input').fill('Обсудить идеи в пятницу');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.nt-task', { hasText: 'Обсудить идеи' }).waitFor();
  const fromNote = (await tasks()).find((t) => t.title === 'Обсудить идеи');
  ok(fromNote && fromNote.body === '[[Идеи для Workspace]]' && fromNote.due > TODAY, 'задача по заметке: ссылка в описании, «в пятницу» понято');
  await page.locator('.nt-task', { hasText: 'Обсудить идеи' }).locator('.td-check').click();
  await page.locator('.nt-task.done', { hasText: 'Обсудить идеи' }).waitFor();
  ok(true, 'галочка у задачи прямо в заметке');

  /* ---------- проект и доска ---------- */
  await page.goto(BASE + '/#/m/tasks/p' + work.id);
  await page.locator('.td-title h2', { hasText: 'Workspace' }).waitFor();
  await page.getByRole('button', { name: 'Доска' }).click();
  await page.locator('.td-col').first().waitFor();
  const col = (s) => page.locator('.td-col[data-status="' + s + '"]');
  ok(await col('todo').locator('.td-card').count() === 3 && await col('doing').locator('.td-card').count() === 1, 'доска: «Сделать» 3, «В работе» 1');
  await col('todo').locator('.td-card', { hasText: 'Глобальный поиск' }).dragTo(col('doing').locator('.td-cards'));
  await col('doing').locator('.td-card', { hasText: 'Глобальный поиск' }).waitFor();
  ok((await tasks()).find((t) => t.title === 'Глобальный поиск').status === 'doing', 'перетащил в «В работе» — статус сменился');
  await col('doing').locator('.td-card', { hasText: 'Карточки для учёбы' }).dragTo(col('done').locator('.td-cards'));
  await col('done').locator('.td-card.done', { hasText: 'Карточки для учёбы' }).waitFor();
  ok((await tasks()).find((t) => t.title === 'Карточки для учёбы').status === 'done', 'в «Готово» — выполнена');
  await shot('t4-board');
  // новый проект
  await page.getByRole('button', { name: 'Новый проект' }).click();
  await page.locator('.sheet input').fill('Учёба');
  await page.locator('.sheet .td-color').nth(4).click();
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.td-title h2', { hasText: 'Учёба' }).waitFor();
  ok((await api('GET', 'tasks')).projects.find((p) => p.name === 'Учёба').color === '#a855f7', 'новый проект с цветом, сразу открыт');

  /* ---------- Ctrl+K ---------- */
  await page.keyboard.press('Control+k');
  await page.locator('.pal-wrap input').fill('Оплатить интернет');
  await page.locator('.pal-wrap .pal-item, .pal-wrap [role=option]').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.sheet.td-sheet').waitFor();
  ok(await page.locator('.td-t-title').inputValue() === 'Оплатить интернет', 'Ctrl+K находит задачу и открывает карточку');
  await page.keyboard.press('Escape');

  /* ---------- телефон ---------- */
  const ph = await browser.newContext({ ...devices['iPhone 13'] });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage();
  pp.on('pageerror', (e) => errs.push('phone: ' + e.message));
  await pp.goto(BASE + '/#/m/tasks');
  await pp.locator('.td-row').first().waitFor();
  ok(await pp.locator('.td-shell > .td-side').isHidden() && await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: список на весь экран, без горизонтальной прокрутки');
  await shot('t5-phone', pp);
  await pp.getByRole('button', { name: 'Виды и проекты' }).click();
  await pp.locator('.sheet .td-side').waitFor();
  await pp.locator('.sheet .wm-f', { hasText: 'Workspace' }).click();
  await pp.getByRole('button', { name: 'Доска' }).click();
  await pp.locator('.td-col').first().waitFor();
  ok(await pp.evaluate(() => { const b = document.querySelector('.td-body.board'); return b.scrollWidth > b.clientWidth; }) && await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: колонки доски листаются вбок внутри экрана');
  await pp.locator('.td-col[data-status="todo"] .td-card').first().locator('.td-card-more').click();
  await pp.locator('.menu button', { hasText: 'В «В работе»' }).click();
  await pp.waitForTimeout(400);
  ok(await pp.locator('.td-col[data-status="doing"] .td-card').count() === 2, 'телефон: перенос в колонку через меню');
  await shot('t6-phone-board', pp);
  await pp.locator('.td-card').first().click();
  await pp.locator('.sheet.td-sheet').waitFor();
  ok(await pp.evaluate(() => document.querySelector('.sheet').getBoundingClientRect().width <= innerWidth), 'телефон: карточка задачи — шторка по ширине');
  await shot('t7-phone-card', pp);
  await ph.close();

  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('\nВсе проверки интерфейса задач пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
