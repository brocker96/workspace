// Браузерный тест заметок (8a): список и папки, новая заметка с автосохранением, подсказка [[…]], предпросмотр markdown,
// переход по ссылке, задачи-галочки, обратные ссылки, поиск, заметка дня, перенос в папку, граф, шифрование ключом
// хранилища (сервер видит только шифр), вставка картинки, телефон. Нужен Playwright.
// Запуск: node test/notes-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8832, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-ntui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

// немного заметок, как в живом хранилище
await api('POST', 'notes', { title: 'Ежедневная', folder: 'Шаблоны', body: '# {{date}}\n\n## Главное сегодня\n- [ ] \n\n## Заметки\n' });
await api('POST', 'notes', { title: 'Workspace', folder: 'Проекты', body: '# Workspace\n\nЛичное облако на своём VPS. #проект\n\n## Что уже есть\n- [x] Мониторинг и Telegram-бот\n- [x] Пароли с шифрованием в браузере\n- [x] Почта и веб-почта\n- [ ] Заметки — **сейчас**\n- [ ] Задачи и учёба\n\nСвязано: [[Идеи для Workspace]], [[Сервер]]\n\n```js\nconst stage = 8; // заметки\n```\n\n| Этап | Статус |\n|---|---|\n| 7 | ✅ |\n| 8 | 🚧 |' });
await api('POST', 'notes', { title: 'Сервер', folder: 'Проекты', body: 'VPS: 2 ядра, 4 ГБ. Ubuntu 24. #сервер\n\n> [!tip] Бэкапы\n> Каждую ночь — в хранилище.\n\nСм. [[Workspace]].' });
await api('POST', 'notes', { title: 'Книги 2026', folder: 'Личное', body: '- «Мастер и Маргарита» ==перечитать==\n- «Пикник на обочине»\n\n#книги' });
await api('POST', 'notes', { title: 'Рецепт сырников', folder: 'Личное', body: 'Творог 400 г, яйцо, 2 ложки муки, щепотка соли. Жарить на среднем огне. #еда' });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  const sheet = () => page.locator('.sheet').last();
  const rowOf = (t, pg = page) => pg.locator('.nt-row').filter({ has: pg.locator('.nt-row-top b', { hasText: new RegExp('^' + t + '$') }) });
  const saved = () => page.waitForFunction(() => (document.querySelector('.nt-status') || {}).textContent === 'Сохранено', null, { timeout: 8000 });

  await page.goto(BASE + '/#/m/notes');
  await page.locator('.nt-row').first().waitFor();
  ok(await page.locator('.nt-row').count() === 5, 'список: 5 заметок');
  ok(await page.locator('.nt-folders .wm-f', { hasText: 'Проекты' }).count() === 1 && await page.locator('.nt-tags .nt-tag', { hasText: '#проект' }).count() === 1, 'папки и теги слева');

  // открыть заметку, просмотр markdown
  await rowOf('Workspace').click();
  await page.locator('.nt-title').waitFor();
  ok(await page.locator('.nt-title').inputValue() === 'Workspace', 'заметка открылась');
  await page.locator('.nt-mode button', { hasText: 'Просмотр' }).click();
  const prev = page.locator('.nt-prev');
  ok(await prev.locator('h1').innerText() === 'Workspace' && await prev.locator('li.task').count() === 5 && await prev.locator('table').count() === 1, 'markdown: заголовок, задачи, таблица');
  ok(await prev.locator('a.wl.missing', { hasText: 'Идеи для Workspace' }).count() === 1 && await prev.locator('a.wl:not(.missing)', { hasText: 'Сервер' }).count() === 1, '[[ссылки]]: несуществующая — серым');
  ok(await prev.locator('pre .tk-kw').count() >= 1, 'код подсвечен');
  ok(await page.locator('.nt-bl', { hasText: 'Сервер' }).count() === 1, 'обратная ссылка: «Сервер» ссылается сюда');
  await shot('n1-preview');

  // галочка в просмотре правит текст
  await prev.locator('li.task:not(.done) input').first().click();
  await saved();
  ok(/- \[x\] Заметки — \*\*сейчас\*\*/.test((await api('GET', 'notes?q=' + encodeURIComponent('Workspace'))).notes.length ? (await api('GET', 'notes/' + (await api('GET', 'notes/meta')).titles.find((t) => t.title === 'Workspace').id)).body : ''), 'галочка в просмотре сохранилась в тексте');

  // переход по [[ссылке]] и создание недостающей
  await prev.locator('a.wl', { hasText: 'Сервер' }).click();
  await page.waitForFunction(() => document.querySelector('.nt-title') && document.querySelector('.nt-title').value === 'Сервер');
  ok(await page.locator('.nt-prev .callout').count() === 1, 'переход по ссылке; плашка [!tip]');
  ok(/#\/m\/notes\/\d+$/.test(page.url()), 'адрес заметки в строке браузера');
  await page.goBack().catch(() => {});

  // новая заметка: название, текст, подсказка [[
  await page.goto(BASE + '/#/m/notes');
  await page.locator('.nt-row').first().waitFor();
  await page.locator('.nt-newbtn').click();
  await page.locator('.nt-title').waitFor();
  await page.locator('.nt-title').fill('Идеи для Workspace');
  await page.locator('.nt-mode button', { hasText: 'Правка' }).click();
  const ta = page.locator('.nt-ta');
  await ta.click();
  await ta.pressSequentially('Список идей #идеи\n- граф заметок\nсвязать с [[Серв');
  await page.locator('.nt-sug').waitFor();
  ok(await page.locator('.nt-sug-i > span:not(.ic)').first().innerText() === 'Сервер', 'подсказка [[…]] нашла «Сервер»');
  await shot('n2-suggest');
  await page.keyboard.press('Enter');
  await ta.pressSequentially('\nи ');
  ok((await ta.inputValue()).includes('- связать с [[Сервер]]\n- и '), 'подсказка вставила [[Сервер]], Enter продолжил список');
  await saved();
  const meta = await api('GET', 'notes/meta');
  const ideaId = meta.titles.find((t) => t.title === 'Идеи для Workspace').id;
  const idea = await api('GET', 'notes/' + ideaId);
  ok(idea.tags.includes('идеи') && idea.links.some((l) => l.title === 'Сервер' && l.id), 'автосохранение: тег и ссылка на сервере');
  ok(await page.locator('.nt-tagrow .nt-tag', { hasText: '#идеи' }).count() === 1, 'тег под названием');

  // ссылка «Идеи для Workspace» в «Workspace» ожила
  await rowOf('Workspace').click();
  await page.waitForFunction(() => document.querySelector('.nt-title').value === 'Workspace');
  await page.locator('.nt-mode button', { hasText: 'Рядом' }).click();
  ok(await page.locator('.nt-prev a.wl:not(.missing)', { hasText: 'Идеи для Workspace' }).count() === 1, 'ссылка ожила после создания заметки');
  await shot('n3-split');

  // поиск
  await page.getByLabel('Поиск заметок').fill('твор');
  await page.waitForFunction(() => document.querySelectorAll('.nt-row').length === 1);
  ok((await page.locator('.nt-row').innerText()).includes('Рецепт сырников') && await page.locator('.nt-row mark').count() >= 1, 'поиск по началу слова, найденное подсвечено');
  await page.getByLabel('Поиск заметок').fill('');
  await page.waitForFunction(() => document.querySelectorAll('.nt-row').length >= 6);

  // заметка дня по шаблону
  await page.locator('.nt-today').click();
  await page.waitForFunction(() => /^\d{4}-\d{2}-\d{2}$/.test((document.querySelector('.nt-title') || {}).value || ''));
  ok(/Главное сегодня/.test(await page.locator('.nt-ta').inputValue()), 'заметка дня — по шаблону «Ежедневная»');
  ok(await page.locator('.nt-crumb').innerText() === 'Ежедневник', 'в папке «Ежедневник»');

  // перенос в папку через меню
  await rowOf('Рецепт сырников').click();
  await page.waitForFunction(() => document.querySelector('.nt-title').value === 'Рецепт сырников');
  await page.locator('.nt-crumb').click();
  await sheet().getByPlaceholder('Новая папка').fill('Личное/Кухня');
  await sheet().getByRole('button', { name: 'Переместить' }).click();
  await page.locator('.nt-crumb', { hasText: 'Личное/Кухня' }).waitFor();
  ok(await page.locator('.nt-folders .wm-f', { hasText: 'Кухня' }).count() === 1, 'новая вложенная папка появилась слева');

  // граф
  await page.locator('.wm-f', { hasText: 'Граф связей' }).click();
  await page.locator('canvas.nt-graph').waitFor();
  await sleep(900);
  ok(/7 заметок · 4 связи/.test(await sheet().innerText()), 'граф: заметки и связи посчитаны');
  await shot('n4-graph');
  await page.keyboard.press('Escape');

  // шифрование: создаём хранилище паролей и шифруем «Книги»
  await page.evaluate(async () => { const m = await W.vc.create('мастер пароль для теста'); await W.api.post('vault/setup', m.setup); });
  await rowOf('Книги 2026').click();
  await page.waitForFunction(() => document.querySelector('.nt-title').value === 'Книги 2026');
  await page.getByRole('button', { name: 'Ещё действия' }).click();
  await page.locator('.menu button', { hasText: 'Зашифровать' }).click();
  await sheet().locator('input[type=password]').fill('мастер пароль для теста');
  await sheet().getByRole('button', { name: 'Открыть' }).click();
  await sheet().getByRole('button', { name: 'Зашифровать' }).click();
  await page.locator('.nt-encb').waitFor();
  const booksId = (await api('GET', 'notes/meta')).titles.find((t) => t.title === 'Книги 2026').id;
  const books = await api('GET', 'notes/' + booksId);
  ok(books.enc && !/Маргарита/.test(books.body) && /"iv"/.test(books.body), 'на сервере — только шифр');
  ok(/Маргарита/.test(await page.locator('.nt-ta').inputValue()), 'в браузере текст виден');
  await page.locator('.nt-ta').press('End');
  await page.locator('.nt-ta').pressSequentially('\n- «Солярис»');
  await saved();
  const books2 = await api('GET', 'notes/' + booksId);
  ok(books2.enc && !/Солярис/.test(books2.body) && books2.rev > books.rev, 'правка зашифрованной — тоже шифром');
  await page.evaluate(() => W.vaultLock(true));
  await page.locator('.nt-locked').waitFor({ timeout: 5000 });
  ok(await page.locator('.nt-ta').count() === 0, 'хранилище закрылось — текст убран с экрана');
  await shot('n5-locked');

  // картинка из буфера (через выбор файла)
  await rowOf('Сервер').click();
  await page.waitForFunction(() => document.querySelector('.nt-title').value === 'Сервер');
  await page.locator('.nt-mode button', { hasText: 'Правка' }).click();
  await page.locator('.nt-ta').click(); await page.locator('.nt-ta').press('Control+End');
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.locator('.nt-tools input[type=file]').setInputFiles({ name: 'схема.png', mimeType: 'image/png', buffer: PNG });
  await page.waitForFunction(() => /!\[схема\]\(\/api\/notes\/files\/[a-f0-9]{32}\.png\)/.test(document.querySelector('.nt-ta').value));
  ok(true, 'картинка загружена и вставлена в текст');
  await saved();

  // телефон
  const ph = await browser.newContext({ ...devices['iPhone 13'] });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage();
  pp.on('pageerror', (e) => errs.push('phone: ' + e.message));
  await pp.goto(BASE + '/#/m/notes');
  await pp.locator('.nt-row').first().waitFor();
  ok(await pp.locator('.nt-side').first().isHidden() && await pp.locator('.nt-ed').isHidden(), 'телефон: только список');
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: ничего не вылезает по ширине');
  await shot('n6-phone-list', pp);
  await rowOf('Workspace', pp).click();
  await pp.locator('.nt-title').waitFor();
  ok(await pp.locator('.nt-list').isHidden(), 'телефон: заметка на весь экран');
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: редактор по ширине');
  await shot('n7-phone-note', pp);
  await pp.getByRole('button', { name: 'Папки и теги' }).count();
  await pp.getByRole('button', { name: 'Назад к списку' }).click();
  await pp.getByRole('button', { name: 'Папки и теги' }).click();
  await pp.locator('.sheet .nt-side').waitFor();
  ok(await pp.locator('.sheet .wm-f', { hasText: 'Проекты' }).count() === 1, 'телефон: папки и теги — в шторке');
  await ph.close();

  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('\nВсе проверки интерфейса заметок пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
