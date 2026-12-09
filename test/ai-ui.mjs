// Браузерный тест ИИ (этап 9): настройки (ключ, «Проверить», избранные модели), чат с потоком и действиями агента,
// «Разрешить», смена модели, правка сообщения, список чатов, шторка Ctrl+J с контекстом раздела,
// ✨-кнопки в разделах, Ctrl+K, телефон. Провайдеры — поддельные (как поддельный Telegram), деньги не тратятся.
// Запуск: node test/ai-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8838, LLM = 9349, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-aiui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

/* ---------- поддельный Claude / OpenAI ---------- */
const reqs = [], script = [];
const ev = (e, d) => 'event: ' + e + '\ndata: ' + JSON.stringify(d) + '\n\n';
const A = {
  text: (t) => [ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 1200 } } }), ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ...t.match(/[\s\S]{1,12}/g).map((x) => ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: x } })),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 80 } })],
  tool: (id, name, input, say = '') => [ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 1200 } } }),
    ...(say ? [ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: say } })] : []),
    ev('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name, input: {} } }),
    ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } })],
};
const O = { text: (t) => ['data: ' + JSON.stringify({ choices: [{ delta: { content: t } }] }) + '\n\n', 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n', 'data: [DONE]\n\n'] };
const llm = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  reqs.push({ url: req.url, body: b ? JSON.parse(b) : null });
  if (req.url.startsWith('/a/v1/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }, { id: 'claude-haiku-5-5' }] })); }
  if (req.url === '/o/models') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] })); }
  const next = script.shift() || A.text('(нет сценария)');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of next) { res.write(chunk); await sleep(15); }
  res.end();
}).listen(LLM, '127.0.0.1');

let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '', TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); llm.close(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
const note = await api('POST', 'notes', { title: 'План отпуска', body: '# Отпуск\n\nПоехать в Грузию в мае. Нужно: билеты, жильё, страховка.\nбюджет пока не понятен' });
await api('POST', 'tasks', { title: 'Купить билеты в Тбилиси сегодня !1', quick: true });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };

  /* ---------- первый вход: настройки сами открываются ---------- */
  await page.goto(BASE + '/#/m/ai');
  await page.locator('.ai-set').waitFor();
  ok(await page.locator('.ai-prov').count() >= 20, 'без ключей сразу открылись настройки: ' + await page.locator('.ai-prov').count() + ' провайдеров');
  for (const n of ['Claude', 'ChatGPT', 'Gemini', 'DeepSeek', 'Grok', 'Kimi', 'GitHub Models']) ok(await page.locator('.ai-prov-n b', { hasText: n }).count() >= 1, 'есть ' + n);
  const claude = page.locator('.ai-prov', { has: page.locator('.ai-prov-n b', { hasText: 'Claude' }) }).first();
  await claude.locator('.ai-prov-h').click();
  await claude.locator('input[type=password]').fill('sk-ant-ui-test-5678');
  await claude.locator('input.mono').fill('http://127.0.0.1:' + LLM + '/a');
  await shot('a1-settings');
  await claude.getByRole('button', { name: 'Сохранить' }).click();
  await claude.locator('.ai-m').first().waitFor();
  ok(/работает/.test(await claude.locator('.badge').textContent()) && await claude.locator('.ai-m').count() === 3, 'ключ сохранён, «Проверить» загрузил 3 модели');
  await claude.locator('.ai-m', { hasText: 'claude-sonnet-5-5' }).click();
  await page.waitForFunction(() => document.querySelector('.ai-m.on'));
  ok(await page.locator('.sz-tcard').count() === 3 && await page.locator('.sz-tcard .badge', { hasText: 'автоматически' }).count() === 3 && /Ты — SpryzenAI/.test(await page.locator('.sz-prompt-ta').inputValue()), 'SpryzenAI: характер, три подмодели готовы на первой же мощности');
  const ds = page.locator('.ai-prov', { has: page.locator('.ai-prov-n b', { hasText: 'DeepSeek' }) }).first();
  await ds.locator('.ai-prov-h').click();
  await ds.locator('input[type=password]').fill('sk-deepseek-ui-0000');
  await ds.locator('input.mono').fill('http://127.0.0.1:' + LLM + '/o');
  await ds.getByRole('button', { name: 'Сохранить' }).click();
  await ds.locator('.ai-m').first().waitFor();
  ok(!(await page.content()).includes('sk-ant-ui-test-5678'), 'ключ на странице не виден');
  // Flash — на свой двигатель: DeepSeek
  const flash = page.locator('.sz-tcard', { has: page.locator('.sz-tier-ic.sz-flash') });
  await flash.getByRole('button', { name: 'Назначить двигатель' }).click();
  await flash.locator('.sz-eng').waitFor();
  await flash.locator('.sz-eng select').selectOption('deepseek');
  await page.waitForFunction(() => document.querySelector('.sz-tcard .sz-tier-ic.sz-flash')?.closest('.sz-tcard').querySelector('.sz-eng select')?.value === 'deepseek');
  await flash.locator('.sz-eng input').fill('deepseek-chat');
  await flash.locator('.sz-eng input').press('Tab');
  await page.waitForFunction(() => document.querySelector('.sz-tcard .sz-tier-ic.sz-flash')?.closest('.sz-tcard').querySelector('.badge.ok'));
  const eng = (await api('GET', 'ai/settings')).brand.engines.flash;
  ok(eng.length === 1 && eng[0].provider === 'deepseek' && eng[0].model === 'deepseek-chat', 'Flash получил свой двигатель через настройки');
  await shot('a1b-tiers');
  await page.keyboard.press('Escape');

  /* ---------- чат: действие агента ---------- */
  script.push(A.tool('t1', 'tasks_create', { title: 'Оформить страховку в пятницу', quick: true }, 'Добавляю задачу.'), A.text('Готово ✅ Задача **«Оформить страховку»** стоит на пятницу.\n\n- [[План отпуска]] — там остальное'));
  const input = page.locator('.ai-main .ai-in');
  await input.fill('Поставь задачу оформить страховку в пятницу');
  await input.press('Enter');
  await page.locator('.ai-main .ai-tool.done').waitFor();
  await page.waitForFunction(() => !document.querySelector('.ai-main .ai-send.stop') && /пятницу/.test(document.querySelector('.ai-main .ai-msg.bot:last-child')?.innerText || ''));
  ok(await page.locator('.ai-main .ai-tool-n').first().innerText() === 'tasks_create' && await page.locator('.ai-main .ai-md strong').count() >= 1, 'карточка действия и markdown ответа');
  ok((await api('GET', 'tasks')).tasks.some((t) => t.title === 'Оформить страховку'), 'задача создана агентом');
  ok(await page.locator('.ai-li.on b').innerText() === 'Поставь задачу оформить страховку в пятницу' && /#\/m\/ai\/\d+/.test(page.url()), 'чат появился в списке, адрес с номером чата');
  ok(/↑/.test(await page.locator('.ai-main .ai-head-t').innerText()), 'счётчик токенов в шапке');
  await page.locator('.ai-main .ai-tool-h').first().click();
  ok(/Оформить страховку/.test(await page.locator('.ai-main .ai-tool-args').first().innerText()), 'карточка раскрывается: аргументы и результат');
  await shot('a2-chat');
  await page.locator('.ai-main .ai-md a.wl').click();
  await page.waitForURL(/#\/m\/notes\/\d+/);
  ok(true, '[[ссылка]] в ответе открывает заметку');
  await page.goBack(); await page.locator('.ai-main .ai-msg.bot').first().waitFor();

  /* ---------- опасное: «Разрешить» ---------- */
  const tid = (await api('GET', 'tasks')).tasks.find((t) => t.title === 'Оформить страховку').id;
  script.push(A.tool('t2', 'tasks_delete', { id: tid }), A.text('Удалил задачу.'));
  await input.fill('Удали её');
  await input.press('Enter');
  await page.locator('.ai-main .ai-confirm').waitFor();
  ok(/tasks_delete/.test(await page.locator('.ai-confirm').innerText()) && (await api('GET', 'tasks/' + tid)).id, 'карточка «Нужно твоё разрешение», задача ещё на месте');
  await shot('a3-confirm');
  await page.locator('.ai-confirm').getByRole('button', { name: 'Разрешить' }).click();
  await page.waitForFunction(() => /Удалил задачу/.test(document.querySelector('.ai-main .ai-msgs').innerText) && !document.querySelector('.ai-main .ai-send.stop'));
  ok((await api('GET', 'tasks/' + tid))._status === 404 || (await api('GET', 'tasks/' + tid)).deleted, '«Разрешить» — удалено');

  /* ---------- смена подмодели посреди чата ---------- */
  ok(/Spark/.test(await page.locator('.ai-main .ai-model').innerText()), 'чат на Spark по умолчанию');
  await page.locator('.ai-main .ai-model').click();
  await page.locator('.sz-tier').first().waitFor();
  ok(await page.locator('.sz-tier').count() === 3 && await page.locator('.sz-tier.on', { has: page.locator('.sz-tier-ic.sz-spark') }).count() === 1 && !/claude|deepseek|anthropic/i.test(await page.locator('.sz-tiers').innerText()), 'выбор подмодели: Flash, Omen, Spark — без имён двигателей, текущая отмечена');
  await shot('a4-models');
  await page.locator('.sz-tier', { has: page.locator('.sz-tier-ic.sz-flash') }).click();
  ok(/Flash/.test(await page.locator('.ai-main .ai-model').innerText()), 'подмодель чата сменилась');
  script.push(O.text('Это DeepSeek: вижу, что ты удалил задачу про страховку.'));
  await input.fill('Что мы только что сделали?');
  await input.press('Enter');
  await page.waitForFunction(() => /Это DeepSeek/.test(document.querySelector('.ai-main .ai-msgs').innerText) && !document.querySelector('.ai-main .ai-send.stop'));
  ok(reqs.at(-1).url === '/o/chat/completions' && reqs.at(-1).body.messages.some((m) => m.tool_calls && m.tool_calls[0].function.name === 'tasks_delete'), 'двигатель Flash получил историю Spark вместе с действиями');
  ok(await page.locator('.ai-main .ai-meta', { hasText: 'Flash' }).count() === 1 && await page.locator('.ai-main .ai-meta', { hasText: 'Spark' }).count() >= 1 && !/claude|deepseek/i.test(await page.locator('.ai-main .ai-msgs').evaluate((e) => [...e.querySelectorAll('.ai-meta')].map((x) => x.innerText).join())), 'у каждого ответа подписана подмодель, имён двигателей нет');

  /* ---------- правка своего сообщения ---------- */
  script.push(A.text('Исправленный ответ.'));
  await page.locator('.ai-main .ai-model').click();
  await page.locator('.sz-tier', { has: page.locator('.sz-tier-ic.sz-spark') }).click();
  const lastMe = page.locator('.ai-main .ai-msg.me').last();
  await lastMe.hover();
  await lastMe.locator('button[title^="Изменить"]').click();
  await page.waitForFunction(() => document.querySelector('.ai-main .ai-in').value !== '');
  ok(await input.inputValue() === 'Что мы только что сделали?' && !/Это DeepSeek/.test(await page.locator('.ai-main .ai-msgs').innerText()), 'правка: текст вернулся в поле, ответ после него убран');
  await input.fill('Что мы сделали за сегодня?');
  await input.press('Enter');
  await page.waitForFunction(() => /Исправленный ответ/.test(document.querySelector('.ai-main .ai-msgs').innerText) && !document.querySelector('.ai-main .ai-send.stop'));

  /* ---------- сводка и память ---------- */
  ok(/#\/m\/ai\/\d+/.test(page.url()), 'фоновая вкладка «Заметки» не уводит адрес');
  const cid = (await api('GET', 'ai/chats')).find((c) => /страховку/.test(c.title)).id;
  const msgs = (await api('GET', 'ai/chats/' + cid)).messages;
  await api('PUT', 'ai/chats/' + cid, { memory: 'Сводка: поставили и удалили задачу про страховку.', memoryUpto: msgs.filter((m) => m.role === 'user')[1].id });
  await api('POST', 'ai/memory', { text: 'Летом едет в Грузию' });
  await page.reload();
  await page.locator('.ai-main .ai-memdiv').waitFor();
  ok(await page.locator('.ai-main .ai-msg.me').count() === 3, 'после сжатия в чате видны все сообщения, граница сводки отмечена');
  await page.locator('.ai-main .ai-memdiv button').click();
  ok(/удалили задачу/.test(await page.locator('.sheet textarea').inputValue()), 'сводку можно посмотреть и поправить');
  await shot('a4b-summary');
  await page.keyboard.press('Escape');
  await page.locator('.ai-side button[aria-label="Настройки SpryzenAI"]').click();
  await page.locator('.ai-mem').first().waitFor();
  ok(/Грузию/.test(await page.locator('.ai-memlist').innerText()) && await page.locator('.ai-set .seg button').count() >= 3, 'в настройках — долгая память и размер контекста');
  await page.keyboard.press('Escape');

  /* ---------- второй чат, список, поиск, меню ---------- */
  await page.getByRole('button', { name: 'Новый чат' }).click();
  ok(await page.locator('.ai-main .ai-empty').count() === 1, 'новый чат — приветствие с идеями');
  script.push(A.text('Сервер в порядке.'));
  await page.locator('.ai-main .ai-idea').first().click();
  await page.waitForFunction(() => /Сервер в порядке/.test(document.querySelector('.ai-main .ai-msgs').innerText) && !document.querySelector('.ai-main .ai-send.stop'));
  ok(await page.locator('.ai-li').count() === 2, 'в списке два чата');
  await page.locator('.ai-side input').fill('страховку');
  await page.waitForFunction(() => document.querySelectorAll('.ai-li').length === 1);
  ok(true, 'поиск по содержимому чатов');
  await page.locator('.ai-side input').fill('');
  await page.waitForFunction(() => document.querySelectorAll('.ai-li').length === 2);
  await page.locator('.ai-main .ai-head button[aria-label="Меню чата"]').click();
  await page.locator('.menu button', { hasText: 'Закрепить' }).click();
  await page.waitForFunction(() => document.querySelector('.ai-li .ai-li-t .ic'));
  ok(true, 'закрепление чата');

  /* ---------- шторка Ctrl+J в заметке ---------- */
  await page.goto(BASE + '/#/m/notes/' + note.id);
  await page.locator('.ai-top').first().waitFor();
  await page.waitForTimeout(500);
  await page.keyboard.press('Control+j');
  await page.locator('.ai-drawer.open').waitFor();
  ok(/План отпуска/.test(await page.locator('.ai-drawer .ai-ctx').innerText()), 'шторка знает, какая заметка открыта');
  await page.locator('.ai-drawer').getByRole('button', { name: 'Новый чат' }).click();
  script.push(A.text('В заметке не хватает бюджета и дат.'));
  await page.locator('.ai-drawer .ai-in').fill('Чего не хватает в плане?');
  await page.locator('.ai-drawer .ai-in').press('Enter');
  await page.waitForFunction(() => /не хватает бюджета/.test(document.querySelector('.ai-drawer .ai-msgs').innerText) && !document.querySelector('.ai-drawer .ai-send.stop'));
  const sent = reqs.filter((r) => r.url === '/a/v1/messages').at(-1).body.messages.at(-1).content;
  ok(/<context>[\s\S]*Грузию/.test(typeof sent === 'string' ? sent : JSON.stringify(sent)), 'текст заметки ушёл модели как контекст');
  await shot('a5-drawer');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.ai-drawer.open'));

  /* ---------- ✨ в заметке: исправить ошибки → «Заменить» ---------- */
  await page.locator('.nt-ta').waitFor({ state: 'attached' });
  await page.locator('.nt-bar .ai-btn').click();
  script.push(A.text('# Отпуск\n\nПоехать в Грузию в мае. Нужно: билеты, жильё, страховка.\nБюджет пока не понятен.'));
  await page.locator('.menu button', { hasText: 'Исправить ошибки' }).click();
  await page.locator('.ai-q-a button', { hasText: 'Заменить' }).waitFor();
  await shot('a6-quick');
  await page.locator('.ai-q-a button', { hasText: 'Заменить' }).click();
  ok(/Бюджет пока не понятен\./.test(await page.locator('.nt-ta').inputValue()), '✨ «Исправить ошибки» заменил текст заметки');
  await page.waitForFunction(async (id) => /Бюджет пока/.test((await (await fetch('/api/notes/' + id, { headers: { 'x-ws': '1' } })).json()).body), note.id, { timeout: 8000 });
  ok(true, 'исправленная заметка сохранилась');
  ok(/текст заметки/.test(JSON.stringify(reqs.at(-1).body.messages)) || /Грузию/.test(JSON.stringify(reqs.at(-1).body.messages)), 'модели ушёл текст заметки');

  /* ---------- характер SpryzenAI одинаков в шторке ---------- */
  await page.keyboard.press('Control+j');
  await page.locator('.ai-drawer.open').waitFor();
  ok(await page.locator('.ai-drawer .ai-mood').count() === 0, 'отдельных характеров у моделей больше нет');
  script.push(A.text('Привет, брат! 😊'));
  await page.locator('.ai-drawer .ai-in').fill('Привет');
  await page.locator('.ai-drawer .ai-in').press('Enter');
  await page.waitForFunction(() => /Привет, брат/.test(document.querySelector('.ai-drawer .ai-msgs').innerText) && !document.querySelector('.ai-drawer .ai-send.stop'));
  const sysT = reqs.filter((r) => r.url === '/a/v1/messages').at(-1).body.system[0].text;
  ok(/SpryzenAI/.test(sysT) && /# Подача/.test(sysT) && !/claude|anthropic/i.test(sysT), 'в системном промпте — личность SpryzenAI без следов двигателя');
  await page.keyboard.press('Escape');

  /* ---------- ✨ в задаче: разбить на шаги ---------- */
  await page.goto(BASE + '/#/m/tasks');
  await page.locator('.td-row, .td-card').first().waitFor();
  await page.locator('.td-row, .td-card').first().click();
  await page.locator('.td-sheet .ai-btn').click();
  script.push(A.text('- Сравнить цены на Aviasales\n- Выбрать даты\n- Купить билеты'));
  await page.locator('.menu button', { hasText: 'Разбить на шаги' }).click();
  await page.locator('.ai-q-a button', { hasText: 'Добавить в чек-лист' }).click();
  ok(await page.locator('.td-cl-item').count() === 3, 'шаги от ИИ попали в чек-лист задачи');
  await page.keyboard.press('Escape');

  /* ---------- учёба: сгенерировать тест по теме ---------- */
  await page.goto(BASE + '/#/m/learn');
  await page.locator('.ln-hero').waitFor();
  await page.getByRole('button', { name: 'Сгенерировать' }).click();
  await page.locator('.sheet input.input').first().fill('Столицы Европы');
  script.push(A.text('```json\n{"type":"test","title":"Столицы Европы","subject":"География","questions":[{"type":"single","q":"Столица Франции?","options":["Лион","Париж"],"answer":1},{"type":"truefalse","q":"Берлин — столица Германии","answer":true}]}\n```'));
  await page.locator('.sheet-actions button', { hasText: 'Сгенерировать' }).click();
  await page.locator('.ai-q-a button', { hasText: 'Импортировать' }).click();
  await page.waitForFunction(() => /Столицы Европы/.test(document.body.innerText) && document.querySelector('.ln-page'));
  ok((await api('GET', 'learn')).items.some((i) => i.title === 'Столицы Европы'), 'тест по теме сгенерирован и импортирован');

  /* ---------- главная: спросить ИИ ---------- */
  await page.goto(BASE + '/#/');
  await page.locator('.ai-home-in').waitFor();
  await shot('a7-home');
  script.push(A.text('Сегодня у тебя 1 задача.'));
  await page.locator('.ai-home .ai-chip').first().click();
  await page.waitForFunction(() => /1 задача/.test(document.querySelector('.ai-drawer .ai-msgs')?.innerText || ''));
  ok(true, 'строка ИИ на главной открывает шторку и отправляет вопрос');
  await page.keyboard.press('Escape');

  /* ---------- Ctrl+K ---------- */
  await page.keyboard.press('Control+k');
  await page.locator('.pal-in').fill('подмодели');
  ok(await page.locator('.pal-item', { hasText: 'SpryzenAI: характер, подмодели и мощности' }).count() === 1, 'Ctrl+K: команды SpryzenAI');
  await page.keyboard.press('Escape');

  /* ---------- телефон ---------- */
  const mob = await browser.newContext({ ...devices['iPhone 13'] });
  await mob.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const mp = await mob.newPage();
  mp.on('pageerror', (e) => errs.push('mobile: ' + e.message));
  await mp.goto(BASE + '/#/m/ai');
  await mp.locator('.ai-li').first().waitFor();
  ok(await mp.locator('.ai-main').isHidden(), 'телефон: сначала список чатов');
  await mp.locator('.ai-li').first().click();
  await mp.locator('.ai-main .ai-msg').first().waitFor();
  ok(await mp.locator('.ai-side').isHidden() && await mp.locator('.ai-back').isVisible(), 'телефон: чат на весь экран, кнопка «назад»');
  await shot('a8-phone', mp);
  await mp.locator('.ai-top.m').click();
  await mp.locator('.ai-drawer.open').waitFor();
  await shot('a9-phone-drawer', mp);
  await mob.close();

  console.log('\nВсе проверки интерфейса ИИ пройдены ✔');
  ok(!errs.length, 'без ошибок в консоли: ' + errs.join('; '));
  await done(0);
} catch (e) { console.error(e); await done(1); }
