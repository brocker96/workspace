// Браузерный тест учёбы (8c): главная (уровень, цель, серия, тепловая карта), импорт ответа ИИ с починкой,
// тренировка (проверка каждого ответа, клавиши, все типы вопросов), результат с разбором, работа над ошибками,
// экзамен с таймером, повторение карточек (пробел, 1–4), колода (добавить, обе стороны), карточки из заметок,
// Ctrl+K, телефон. Нужен Playwright.
// Запуск: node test/learn-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8836, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-lnui-'));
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

// материалы, как в жизни: колода английского, лекция, заметка со словами
await api('POST', 'learn/import', { text: JSON.stringify([
  { type: 'cards', title: 'English — глаголы', subject: 'Английский', cards: [['to run', 'бежать', 'I run every morning'], ['to read', 'читать'], ['to write', 'писать'], ['to swim', 'плавать'], ['to fly', 'летать']] },
  { type: 'lecture', title: 'Клетка', subject: 'Биология', blocks: [{ kind: 'heading', text: 'Органоиды' }, { kind: 'term', term: 'Митохондрия', definition: 'энергостанция клетки' }, { kind: 'term', term: 'Рибосома', definition: 'синтез белка' }] },
]) });
await api('POST', 'notes', { title: 'Немецкий', body: '- Haus :: дом\n- Baum :: дерево\n- Katze :: кошка' });

const AI = 'Конечно! Вот тест:\n```json\n{"type":"test","title":"Столицы мира","subject":"География","timeLimit":10,"questions":[\n' +
  '{"type":"single","q":"Столица Франции?","options":["Лион","Париж","Ницца"],"answer":1,"explanation":"**Париж** — столица с 508 года"},\n' +
  '{"type":"multiple","q":"Какие города в Италии?","options":["Рим","Мадрид","Милан"],"answer":[0,2],"explanation":"Мадрид — в Испании"},\n' +
  '{"type":"truefalse","q":"Берлин — столица Германии","answer":true,"explanation":"Да"},\n' +
  '{"type":"input","q":"Столица Японии","answer":["Токио"],"explanation":"Токио"},\n' +
  '{"type":"order","q":"С севера на юг","items":["Осло","Берлин","Рим"],"explanation":"Широта убывает"},\n' +
  '{"type":"match","q":"Страна — столица","pairs":[["Испания","Мадрид"],["Польша","Варшава"]],"extra":["Прага"],"explanation":"—"},\n' +
  '{"type":"fill","q":"Столица России — {{Москва}}","explanation":"Москва"},\n]}\n```';

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };

  /* ---------- главная ---------- */
  await page.goto(BASE + '/#/m/learn');
  await page.locator('.ln-hero').waitFor();
  ok(await page.locator('.ln-badge').innerText() === '1' && await page.locator('.ln-heat i').count() === 84, 'уровень 1, тепловая карта на 12 недель');
  ok(/Повторить · 10/.test(await page.locator('.ln-go').innerText()), 'кнопка «Повторить» с числом карточек (5 + 2 + 3)');
  ok(await page.locator('.ln-sub h3', { hasText: 'Английский' }).count() === 1 && await page.locator('.ln-ntile').count() === 2, 'колода в своём предмете, две заметки с карточками (лекция и «Немецкий»)');

  /* ---------- импорт ---------- */
  await page.getByRole('button', { name: 'Импорт' }).first().click();
  await page.locator('.ln-ta').waitFor();
  await page.locator('.ln-prompt summary').click();
  await page.locator('.ln-prompt .btn').click();
  ok(/"type":"test"/.test(await page.evaluate(() => navigator.clipboard.readText())), 'промпт для ИИ копируется');
  await page.locator('.ln-ta').fill(AI);
  await shot('l1-import');
  await page.locator('.sheet-actions .btn.primary').click();
  await page.locator('.ln-imp-r').waitFor();
  ok(/Столицы мира/.test(await page.locator('.ln-imp-r').innerText()) && /7 вопросов/.test(await page.locator('.ln-imp-r').innerText()) && /Починил: убрал лишние запятые/.test(await page.locator('.ln-fixes').innerText()), 'импорт: 7 вопросов, лишняя запятая починена');
  await shot('l2-imported');
  await page.locator('.ln-imp-r .btn', { hasText: 'Открыть' }).click();

  /* ---------- тренировка ---------- */
  await page.locator('.ln-mode', { hasText: 'Тренировка' }).waitFor();
  ok(await page.locator('.ln-ititle h2').innerText() === 'Столицы мира' && /#\/m\/learn\/i\d+$/.test(page.url()), 'экран теста, адрес с id');
  await page.locator('.ln-mode', { hasText: 'Тренировка' }).click();
  await page.locator('.ln-qcard').waitFor();
  ok(await page.locator('.ln-next').isDisabled(), '«Проверить» неактивна без ответа');
  await page.keyboard.press('1'); // Лион — неверно
  await page.keyboard.press('Enter');
  await page.locator('.ln-fb-in.wrong').waitFor();
  ok(/Правильно: Париж/.test(await page.locator('.ln-fb-in').innerText()) && await page.locator('.ln-fb-in strong', { hasText: 'Париж' }).count() === 1 && await page.locator('.ln-opt.right').count() === 1 && await page.locator('.ln-opt.wrong').count() === 1, 'клавиша 1 + Enter: неверно, правильный вариант и объяснение (markdown)');
  await shot('l3-practice-wrong');
  await page.keyboard.press('Enter');
  // несколько
  await page.locator('.ln-opt', { hasText: 'Рим' }).click();
  await page.locator('.ln-opt', { hasText: 'Милан' }).click();
  await page.locator('.ln-next').click();
  await page.locator('.ln-fb-in.correct').waitFor();
  await page.locator('.ln-next').click();
  // верно/неверно
  await page.locator('.ln-opt', { hasText: /^1Верно$/ }).click();
  await page.locator('.ln-next').click(); await page.locator('.ln-fb-in.correct').waitFor(); await page.locator('.ln-next').click();
  // ввод с опечаткой — «почти»
  await page.locator('.ln-in').fill('Токиа');
  await page.keyboard.press('Enter');
  await page.locator('.ln-fb-in.partial').waitFor();
  ok(/Почти/.test(await page.locator('.ln-fb-in').innerText()), 'ввод: опечатка — «Почти!»');
  await page.keyboard.press('Enter');
  // порядок: стрелками собрать Осло, Берлин, Рим
  for (let k = 0; k < 6; k++) {
    const items = await page.locator('.ln-otext').allInnerTexts();
    const want = ['Осло', 'Берлин', 'Рим'];
    const i = items.findIndex((x, j) => x !== want[j]);
    if (i < 0) break;
    const from = items.indexOf(want[i]);
    await page.locator('.ln-orow').nth(from).getByRole('button', { name: 'Выше' }).click();
  }
  await page.locator('.ln-next').click(); await page.locator('.ln-fb-in.correct').waitFor();
  ok(await page.locator('.ln-orow.right').count() === 3, 'порядок собран стрелками — верно');
  await page.locator('.ln-next').click();
  // сопоставление
  await page.locator('.ln-msel').nth(0).selectOption({ label: 'Мадрид' });
  await page.locator('.ln-msel').nth(1).selectOption({ label: 'Прага' });
  await page.locator('.ln-next').click(); await page.locator('.ln-fb-in.partial').waitFor();
  ok(await page.locator('.ln-msel.correct').count() === 1 && await page.locator('.ln-msel.wrong').count() === 1, 'сопоставление: одна пара верно, одна — нет');
  await page.locator('.ln-next').click();
  // пропуски
  await page.locator('.ln-fin').fill('москва');
  await shot('l4-fill');
  await page.locator('.ln-next').click(); await page.locator('.ln-fb-in.correct').waitFor();
  ok(/Результат/.test(await page.locator('.ln-next').innerText()), 'последний вопрос — кнопка «Результат»');
  await page.locator('.ln-next').click();

  /* ---------- результат ---------- */
  await page.locator('.ln-rhero').waitFor();
  ok(await page.locator('.ln-big').innerText() === '71%' && /4 из 7 верно/.test(await page.locator('.ln-rhero').innerText()), 'результат: 71%, 4 из 7 (частичные — по долям)');
  ok(await page.locator('.ln-det').count() === 7 && await page.locator('.ln-det.wrong[open]').count() === 1 && /Твой ответ: Лион/.test(await page.locator('.ln-det.wrong').innerText()), 'разбор: ошибки раскрыты, видно мой ответ');
  await shot('l5-result');
  await page.getByRole('button', { name: 'Работа над ошибками' }).click();
  await page.locator('.ln-qcard').waitFor();
  ok(/1 \/ 3/.test(await page.locator('.ln-rhead').innerText()), 'работа над ошибками: 3 вопроса (неверный и два частичных)');
  await page.locator('.ln-rhead .icon-btn').click();
  await page.locator('.ln-mode', { hasText: 'Экзамен' }).waitFor();

  /* ---------- экзамен ---------- */
  ok(/3 вопроса/.test(await page.locator('.ln-mode', { hasText: 'Работа над ошибками' }).innerText()) && /3 в повторении/.test(await page.locator('.ln-mode', { hasText: 'Карточки ошибок' }).innerText()), 'на экране теста: 3 ошибки, 3 карточки ошибок');
  await page.locator('.ln-mode', { hasText: 'Экзамен' }).click();
  await page.locator('.ln-time').waitFor();
  ok(/^⏱ (10:00|9:5\d)$/.test(await page.locator('.ln-time').innerText()) && await page.locator('.ln-dots button').count() === 7, 'экзамен: таймер на 10 минут, точки вопросов');
  await page.keyboard.press('2'); await page.keyboard.press('Enter');
  ok(await page.locator('.ln-fb-in').count() === 0 && await page.locator('.ln-dots button.done').count() === 1, 'в экзамене без подсказок, ответ отмечен точкой');
  await shot('l6-exam');
  await page.locator('.ln-dots button').nth(6).click();
  await page.locator('.ln-fin').fill('Москва');
  await page.locator('.ln-next').click();
  await page.locator('.sheet').waitFor();
  ok(/Без ответа: 5/.test(await page.locator('.sheet').innerText()), 'завершить экзамен: предупреждение о пропущенных');
  await page.locator('.sheet .btn.primary').click();
  await page.locator('.ln-rhero').waitFor();
  ok(await page.locator('.ln-big').innerText() === '29%' && await page.locator('.ln-det.skipped').count() === 5, 'экзамен: 2 из 7, пропущенные отмечены');
  await page.getByRole('button', { name: 'К тесту' }).click();
  await page.locator('.ln-hrow').first().waitFor();
  ok(await page.locator('.ln-hrow').count() === 2, 'история: две попытки');

  /* ---------- повторение ---------- */
  await page.locator('.ln-back').click();
  await page.locator('.ln-go').waitFor();
  await page.locator('.ln-go').click();
  await page.locator('.ln-flash').waitFor();
  ok(/Пробел — показать ответ/.test(await page.locator('.ln-flash').innerText()), 'карточка: подсказка «пробел»');
  await shot('l7-review-front');
  await page.keyboard.press(' ');
  await page.locator('.ln-grade').first().waitFor();
  ok(await page.locator('.ln-grade').count() === 4 && /10 мин/.test(await page.locator('.ln-grade.bad').innerText()) && /завтра/.test(await page.locator('.ln-grade.ok').innerText()), 'ответ показан, 4 оценки с интервалами');
  await shot('l8-review-back');
  const total = +(await page.locator('.ln-rhead .faint').innerText()).split(' / ')[1];
  await page.keyboard.press('1');
  await page.waitForFunction(() => /^2 \//.test(document.querySelector('.ln-rhead .faint').textContent));
  ok(+(await page.locator('.ln-rhead .faint').innerText()).split(' / ')[1] === total + 1, '«Снова» — карточка вернётся в этой же сессии');
  for (let k = 0; k < 40 && await page.locator('.ln-flash').count(); k++) { await page.keyboard.press(' '); await page.locator('.ln-grade').first().waitFor(); await page.keyboard.press('3'); await page.waitForTimeout(80); }
  await page.locator('.ln-donecard').waitFor();
  ok(new RegExp('Повторено ' + (total + 1)).test(await page.locator('.ln-donecard').innerText()), 'сессия закончена: всё повторено');
  await shot('l9-review-done');
  await page.locator('.ln-donecard .btn', { hasText: 'Готово' }).click();
  await page.waitForFunction(() => { const b = document.querySelector('.ln-go'); return b && /На сегодня всё/.test(b.textContent); }, null, { timeout: 5000 }).catch(() => {});
  ok(await page.locator('.ln-go').isDisabled() && /На сегодня всё/.test(await page.locator('.ln-go').innerText()) && /🔥 1 день/.test(await page.locator('.ln-streak').innerText()), 'на главной: «на сегодня всё», серия 1 день');
  ok(!/null/.test(await page.locator('.ln-page').innerText()), 'на главной нет мусора');
  ok(await page.locator('.ln-heat i.on').count() === 1, 'сегодня закрашено на тепловой карте');
  await shot('l10-home');

  /* ---------- колода ---------- */
  await page.locator('.ln-tile', { hasText: 'English — глаголы' }).click();
  await page.locator('.ln-card').first().waitFor();
  ok(await page.locator('.ln-card').count() === 5 && await page.locator('.ln-card .ln-st.learning').count() === 5, 'колода: 5 карточек, все «учу»');
  await page.getByRole('button', { name: 'Карточка' }).click();
  await page.locator('.sheet textarea').first().fill('to sing');
  await page.locator('.sheet textarea').nth(1).fill('петь');
  await page.locator('.sheet .btn.primary').click();
  await page.waitForTimeout(300);
  ok(await page.locator('.sheet textarea').first().inputValue() === '', '«Добавить ещё» — поля очистились');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelectorAll('.ln-card').length === 6);
  await page.locator('.ln-rev .switch').click();
  await page.waitForFunction(() => document.querySelectorAll('.ln-card').length === 12);
  ok(await page.locator('.ln-card-f', { hasText: 'петь' }).count() === 1, '«Обе стороны» — обратные карточки');
  await page.locator('.ln-dsearch').fill('sing');
  await page.waitForFunction(() => document.querySelectorAll('.ln-card').length === 2);
  ok(true, 'поиск по колоде');
  await shot('l11-deck');

  /* ---------- Ctrl+K ---------- */
  await page.keyboard.press('Control+k');
  await page.locator('.pal-wrap input').fill('Столицы мира');
  await page.locator('.pal-wrap .pal-item, .pal-wrap [role=option]').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.ln-ititle h2', { hasText: 'Столицы мира' }).waitFor();
  ok(true, 'Ctrl+K открывает тест');

  /* ---------- телефон ---------- */
  const ph = await browser.newContext({ ...devices['iPhone 13'] });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage();
  pp.on('pageerror', (e) => errs.push('phone: ' + e.message));
  await pp.goto(BASE + '/#/m/learn');
  await pp.locator('.ln-hero').waitFor();
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: главная без горизонтальной прокрутки');
  await shot('l12-phone-home', pp);
  await api('POST', 'learn/items/' + (await api('GET', 'learn')).items.find((x) => x.kind === 'cards').id + '/cards', { front: 'to dance', back: 'танцевать' });
  await pp.goto(BASE + '/#/m/learn/review');
  await pp.locator('.ln-flash').waitFor();
  await pp.locator('.ln-flash').click();
  await pp.locator('.ln-grade').first().waitFor();
  ok(await pp.evaluate(() => { const r = document.querySelector('.ln-grades').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; }), 'телефон: оценки видны на экране');
  await shot('l13-phone-review', pp);
  await ph.close();

  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('\nВсе проверки интерфейса учёбы пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
