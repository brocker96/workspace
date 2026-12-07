// Тест задач (этап 8b): быстрый ввод по-русски, проверки полей, проекты (создание из @Проекта, удаление с задачами и без),
// статусы и порядок на доске, повторы (следующий срок, сброс чек-листа), связь с заметками [[…]] и переименование,
// отложить напоминание, закрыто для гостей, Telegram (фейковый Bot API): напоминание с кнопками, «Готово», «+1 час»,
// /task и /tasks, утренний список, строка в вечерней сводке.
// Запуск: node test/todo.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8833, BASE = 'http://127.0.0.1:' + PORT, TG = 9343;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-todo-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

// фейковый Telegram
const sent = [], edits = [], answers = [];
let updates = [];
const tg = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = req.url.split('/').pop(), j = b ? JSON.parse(b) : {};
  if (m === 'sendMessage') sent.push(j);
  if (m === 'editMessageText' || m === 'editMessageReplyMarkup') edits.push({ m, ...j });
  if (m === 'answerCallbackQuery') answers.push(j);
  let result = { message_id: 1 };
  if (m === 'getUpdates') { result = updates; updates = []; if (!result.length) await sleep(300); }
  if (m === 'getMe') result = { username: 'b' };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result }));
}).listen(TG, '127.0.0.1');

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG, TZ: 'UTC', WS_TODO_TICK: '400' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); tg.close(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2500)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
function client() {
  const c = { cookie: '' };
  c.api = async (m, p, b) => {
    const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const j = await r.json().catch(() => ({})); j._status = r.status; return j;
  };
  return c;
}
const own = client(), g = client();
const api = own.api;
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
const iso = (d) => d.toISOString().slice(0, 10);
const plus = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const waitFor = async (fn, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { const x = fn(); if (x) return x; await sleep(100); } return null; };

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });
  // утренний список пока выключен — включим в конце
  await api('PUT', 'tasks/digest', { on: false });

  let L = await api('GET', 'tasks');
  const TODAY = L.today;
  ok(L.tasks.length === 0 && L.projects.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(TODAY) && L.tz === 'UTC', 'пусто, сегодня — ' + TODAY + ' (пояс сервера)');

  /* ---------- быстрый ввод ---------- */
  let p = await api('POST', 'tasks/parse', { text: 'Позвонить маме завтра в 18:00 !1 #дом @Семья' });
  ok(p.title === 'Позвонить маме' && p.due === plus(TODAY, 1) && p.at === '18:00' && p.priority === 3 && p.tags.join() === 'дом' && p.project === 'Семья', 'разбор: завтра, время, !1, #тег, @проект');
  p = await api('POST', 'tasks/parse', { text: 'Отчёт через 3 дня в 9 утра' });
  ok(p.title === 'Отчёт' && p.due === plus(TODAY, 3) && p.at === '09:00', 'разбор: «через 3 дня», «в 9 утра»');
  p = await api('POST', 'tasks/parse', { text: 'Полить цветы по будням' });
  ok(p.title === 'Полить цветы' && p.repeat === 'weekdays' && p.due, 'разбор: «по будням» — повтор и ближайший будний день');
  p = await api('POST', 'tasks/parse', { text: 'Задача #123 срочно!' });
  ok(p.title === 'Задача #123 срочно!' && !p.tags.length && !p.priority && !p.due, '«#123» — не тег, «срочно!» — не приоритет');

  let mom = await api('POST', 'tasks', { title: 'Позвонить маме завтра в 18:00 !1 #дом @Семья', quick: true });
  L = await api('GET', 'tasks');
  const fam = L.projects.find((x) => x.name === 'Семья');
  ok(mom.title === 'Позвонить маме' && mom.project === fam.id && mom.priority === 3 && mom.due === plus(TODAY, 1) && mom.at === '18:00' && mom.remind === Date.parse(plus(TODAY, 1) + 'T18:00:00Z'), 'задача из быстрого ввода: проект создан, напоминание в 18:00 по UTC');
  const again = await api('POST', 'tasks', { title: 'Купить торт @семья', quick: true });
  ok(again.project === fam.id && (await api('GET', 'tasks')).projects.length === 1, '@семья — тот же проект (регистр не важен)');
  const explicit = await api('POST', 'tasks', { title: 'Купить хлеб завтра', quick: true, due: TODAY });
  ok(explicit.title === 'Купить хлеб' && explicit.due === TODAY, 'явные поля важнее распознанного');

  /* ---------- проверки ---------- */
  ok((await api('POST', 'tasks', { title: '   ' }))._status === 400, 'пустая задача — 400');
  ok((await api('POST', 'tasks', { title: 'завтра #дом', quick: true }))._status === 400, 'только дата и теги, без дела — 400');
  ok((await api('POST', 'tasks', { title: 'x', at: '10:00' }))._status === 400, 'время без даты — 400');
  ok((await api('POST', 'tasks', { title: 'x', due: '2026-02-30' }))._status === 400, 'несуществующая дата — 400');
  ok((await api('POST', 'tasks', { title: 'x', due: TODAY, repeat: 'hourly' }))._status === 400, 'неизвестный повтор — 400');
  ok((await api('POST', 'tasks', { title: 'x', project: 999 }))._status === 400, 'чужой проект — 400');
  ok((await api('PUT', 'tasks/999', { title: 'x' }))._status === 404, 'нет задачи — 404');

  /* ---------- статусы, порядок, чек-лист ---------- */
  let t = await api('POST', 'tasks', { title: 'Ремонт', checklist: [{ t: 'Купить краску' }, { t: '  ' }, { t: 'Покрасить', done: true }], tags: ['#Дом', 'дом', 'плохой тег!'] });
  ok(t.checklist.length === 2 && t.checklist[1].done && t.tags.join() === 'дом', 'чек-лист без пустых пунктов, теги чистятся');
  const top = (await api('GET', 'tasks')).tasks.filter((x) => x.status === 'todo').sort((a, b) => a.sort - b.sort)[0];
  ok(top.id === t.id, 'новая задача — наверху колонки');
  t = await api('PUT', 'tasks/' + t.id, { status: 'doing', sort: 5.5 });
  ok(t.status === 'doing' && t.sort === 5.5 && !t.done, 'перенос в «В работе» с местом на доске');
  t = await api('PUT', 'tasks/' + t.id, { status: 'done' });
  ok(t.status === 'done' && t.done > 0 && t.count === 1 && t.next === null, 'готово: время выполнения и счётчик');
  t = await api('PUT', 'tasks/' + t.id, { status: 'todo' });
  ok(t.status === 'todo' && !t.done, 'вернули в работу');

  /* ---------- повторы ---------- */
  let rep = await api('POST', 'tasks', { title: 'Зарядка', due: TODAY, at: '07:00', repeat: 'daily', checklist: [{ t: 'Отжимания', done: true }] });
  rep = await api('PUT', 'tasks/' + rep.id, { status: 'done' });
  ok(rep.status === 'todo' && rep.due === plus(TODAY, 1) && rep.next === plus(TODAY, 1) && rep.count === 1 && !rep.checklist[0].done && rep.remind === Date.parse(plus(TODAY, 1) + 'T07:00:00Z'),
    'повтор каждый день: переехала на завтра, чек-лист сброшен, напоминание пересчитано');
  let old = await api('POST', 'tasks', { title: 'Платёж', due: plus(TODAY, -40), repeat: 'monthly' });
  old = await api('PUT', 'tasks/' + old.id, { status: 'done' });
  ok(old.due > TODAY && old.due <= plus(TODAY, 31) && (old.due.slice(8) === plus(TODAY, -40).slice(8) || +old.due.slice(8) >= 28), 'просроченный ежемесячный: следующий срок — после сегодня, то же число');

  /* ---------- проекты ---------- */
  const work = await api('POST', 'tasks/projects', { name: 'Работа' });
  ok(work.id && work.color, 'проект создан, цвет выбран сам');
  ok((await api('POST', 'tasks/projects', { name: 'работа' }))._status === 409, 'проект с таким же названием — 409');
  ok((await api('PUT', 'tasks/projects/' + work.id, { name: 'Семья' }))._status === 409, 'переименовать в занятое — 409');
  const w1 = await api('POST', 'tasks', { title: 'Отчёт', project: work.id });
  const w2 = await api('POST', 'tasks', { title: 'Созвон', project: work.id });
  ok((await api('PUT', 'tasks/projects/' + work.id, { archived: true })).archived, 'проект в архиве');
  ok((await api('DELETE', 'tasks/projects/' + work.id)).ok, 'проект удалён');
  ok((await api('GET', 'tasks/' + w1.id)).project === null, 'его задачи — во «Входящих»');
  const tmp = await api('POST', 'tasks/projects', { name: 'Временный' });
  await api('PUT', 'tasks/' + w2.id, { project: tmp.id });
  await api('DELETE', 'tasks/projects/' + tmp.id + '?tasks=delete');
  ok((await api('GET', 'tasks/' + w2.id))._status === 404, 'удалить проект с задачами — задачи тоже удалены');

  /* ---------- связь с заметками ---------- */
  const note = await api('POST', 'notes', { title: 'План ремонта', body: 'Купить краску' });
  const linked = await api('POST', 'tasks', { title: 'Выбрать цвет', body: 'См. [[план ремонта#Краска|план]] и [[Нет такой]]' });
  ok(linked.links.join() === 'план ремонта,нет такой', 'ссылки [[…]] из описания задачи');
  let n = await api('GET', 'notes/' + note.id);
  ok(n.tasks.length === 1 && n.tasks[0].id === linked.id, 'заметка видит задачу, которая на неё ссылается');
  n = await api('PUT', 'notes/' + note.id, { title: 'Ремонт кухни' });
  ok(n.relinked >= 1 && n.tasks.length === 1, 'переименование заметки чинит ссылку в задаче');
  const lt = await api('GET', 'tasks/' + linked.id);
  ok(lt.body === 'См. [[Ремонт кухни#Краска|план]] и [[Нет такой]]' && lt.links[0] === 'ремонт кухни', 'в описании задачи — новое название, раздел и подпись сохранены');

  /* ---------- отложить ---------- */
  const s1 = await api('POST', 'tasks/' + mom.id + '/snooze', { what: 15 });
  ok(Math.abs(s1.remind - (Date.now() + 15 * 60e3)) < 5000, 'отложить на 15 минут');
  const s2 = await api('POST', 'tasks/' + explicit.id + '/snooze', { what: 'tomorrow' });
  ok(s2.due === plus(TODAY, 1) && s2.at === '09:00' && s2.remind === Date.parse(plus(TODAY, 1) + 'T09:00:00Z'), 'на завтра: без времени — в 09:00');

  /* ---------- гость ---------- */
  const inv = await api('POST', 'guests', { username: 'friend' });
  const token = new URL(inv.link.replace('#/invite', 'invite')).searchParams.get('token');
  const gs = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: gs.ticket, code: code(gs.secret) });
  for (const [m, pth] of [['GET', 'tasks'], ['POST', 'tasks'], ['GET', 'tasks/' + mom.id], ['PUT', 'tasks/' + mom.id], ['POST', 'tasks/projects'], ['POST', 'tasks/parse']])
    ok((await g.api(m, pth, m === 'GET' ? undefined : {}))._status === 403, 'гостю закрыто: ' + m + ' ' + pth);

  /* ---------- Telegram: напоминание ---------- */
  const hm = new Date().toISOString().slice(11, 16);
  const ring = await api('POST', 'tasks', { title: 'Выпить таблетку', due: TODAY, at: hm, checklist: [{ t: 'Запить водой' }] });
  const msg = await waitFor(() => sent.find((x) => /⏰ <b>Выпить таблетку<\/b>/.test(x.text)));
  ok(msg && /☑️ 0 из 1/.test(msg.text), 'напоминание пришло в срок (с чек-листом)');
  const kb = msg.reply_markup.inline_keyboard.flat().map((b) => b.text + '=' + b.callback_data);
  ok(kb.join() === ['✅ Готово=td:' + ring.id, '+15 мин=ts:' + ring.id + ':15', '+1 час=ts:' + ring.id + ':60', 'Завтра=ts:' + ring.id + ':t'].join(), 'кнопки: Готово, +15 мин, +1 час, Завтра');
  await sleep(1000);
  ok(sent.filter((x) => /Выпить таблетку/.test(x.text)).length === 1, 'напоминание — один раз');
  updates = [{ update_id: 1, callback_query: { id: 'c1', data: 'ts:' + ring.id + ':60', message: { message_id: 9, chat: { id: 111 }, text: msg.text } } }];
  await waitFor(() => answers.find((a) => a.callback_query_id === 'c1'));
  ok(/Напомню через час/.test(answers.find((a) => a.callback_query_id === 'c1').text) && Math.abs((await api('GET', 'tasks/' + ring.id)).remind - (Date.now() + 3600e3)) < 10000, '«+1 час» — напомню через час');
  updates = [{ update_id: 2, callback_query: { id: 'c2', data: 'td:' + ring.id, message: { message_id: 9, chat: { id: 111 }, text: msg.text } } }];
  await waitFor(() => answers.find((a) => a.callback_query_id === 'c2'));
  ok((await api('GET', 'tasks/' + ring.id)).status === 'done' && /Готово/.test(answers.find((a) => a.callback_query_id === 'c2').text), '«Готово» из Telegram закрывает задачу');
  updates = [{ update_id: 3, callback_query: { id: 'c3', data: 'td:' + rep.id, message: { message_id: 10, chat: { id: 111 }, text: '⏰' } } }];
  await waitFor(() => answers.find((a) => a.callback_query_id === 'c3'));
  ok(/Следующий раз/.test(answers.find((a) => a.callback_query_id === 'c3').text), 'повторяющаяся из Telegram: «следующий раз — …»');

  /* ---------- Telegram: /task и /tasks ---------- */
  updates = [{ update_id: 4, message: { message_id: 11, chat: { id: 111 }, from: { id: 111 }, text: '/task Оплатить интернет сегодня !1 #дом' } }];
  const created = await waitFor(() => sent.find((x) => /✅ Задача: <b>Оплатить интернет<\/b>/.test(x.text)));
  ok(created && /сегодня/.test(created.text), '/task — задача создана, срок понят');
  const fromTg = (await api('GET', 'tasks')).tasks.find((x) => x.title === 'Оплатить интернет');
  ok(fromTg && fromTg.priority === 3 && fromTg.due === TODAY && fromTg.tags.join() === 'дом', '/task: приоритет, срок, тег');
  updates = [{ update_id: 5, message: { message_id: 12, chat: { id: 111 }, from: { id: 111 }, text: '/task' } }];
  ok(await waitFor(() => sent.find((x) => /Напиши задачу после команды/.test(x.text))), '/task без текста — подсказка');
  updates = [{ update_id: 6, message: { message_id: 13, chat: { id: 111 }, from: { id: 111 }, text: '/tasks' } }];
  const list = await waitFor(() => sent.find((x) => /📋 <b>Задачи на/.test(x.text)));
  ok(list && /🔴 Оплатить интернет/.test(list.text) && /Купить торт/.test(list.text) === false, '/tasks — сегодняшние (важные с 🔴), без задач без срока');
  ok(list.reply_markup.inline_keyboard.some((r) => r[0].callback_data === 'td:' + fromTg.id), '/tasks — кнопки «✅» у задач');
  updates = [{ update_id: 7, message: { message_id: 14, chat: { id: 999 }, from: { id: 999 }, text: '/task Чужая задача' } }];
  await sleep(1000);
  ok(!(await api('GET', 'tasks')).tasks.some((x) => x.title === 'Чужая задача'), 'чужой чат задачи не создаёт');
  updates = [{ update_id: 8, callback_query: { id: 'c4', data: 'tx:' + fromTg.id, message: { message_id: 15, chat: { id: 111 }, text: created.text } } }];
  await waitFor(() => answers.find((a) => a.callback_query_id === 'c4'));
  ok((await api('GET', 'tasks/' + fromTg.id))._status === 404, '«Удалить» под новой задачей');

  /* ---------- утренний список и сводка ---------- */
  await api('POST', 'tasks', { title: 'Сдать отчёт', due: plus(TODAY, -2), priority: 2 });
  const before = sent.length;
  const d = await api('PUT', 'tasks/digest', { on: true, at: new Date(Date.now() - 60e3).toISOString().slice(11, 16) });
  ok(d.on && /^\d\d:\d\d$/.test(d.at), 'утренний список включён');
  const morning = await waitFor(() => sent.slice(before).find((x) => /📋 <b>Задачи на/.test(x.text)));
  ok(morning && /🟠 Сдать отчёт · ⚠️/.test(morning.text), 'утренний список: просроченные с ⚠️');
  await sleep(1200);
  ok(sent.slice(before).filter((x) => /📋 <b>Задачи на/.test(x.text)).length === 1, 'утренний список — раз в день');
  ok((await api('PUT', 'tasks/digest', { at: '25:00' }))._status === 400, 'время списка проверяется');
  updates = [{ update_id: 9, message: { message_id: 16, chat: { id: 111 }, from: { id: 111 }, text: '/summary' } }];
  const sum = await waitFor(() => sent.find((x) => /📋 <b>Сводка/.test(x.text)));
  ok(sum && /✅ <b>Задачи<\/b>: сделано сегодня \d+/.test(sum.text) && /просрочено 1/.test(sum.text), 'вечерняя сводка: сделано, на завтра, просрочено');

  /* ---------- удаление ---------- */
  ok((await api('DELETE', 'tasks/' + mom.id)).ok && (await api('GET', 'tasks/' + mom.id))._status === 404, 'задача удалена');

  console.log('\nВсе проверки задач пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
