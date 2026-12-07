// Тест учёбы (этап 8c): импорт в формате Quizer (тест, колода, лекция → заметка), починка кривого JSON от ИИ,
// проверка ответов всех типов, попытка → ошибки в повторение, интервальное повторение (SM-2), лимит новых,
// карточки из заметок «лицо :: оборот» (синхронизация, удаление/восстановление, шифрование), опыт и серия,
// закрыто для гостей, Telegram: /cards — ответ по кнопке, оценка, следующая карточка.
// Запуск: node test/learn.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8835, BASE = 'http://127.0.0.1:' + PORT, TG = 9345;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-learn-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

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
    TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG, TZ: 'UTC' },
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
const waitFor = async (fn, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { const x = fn(); if (x) return x; await sleep(100); } return null; };

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });

  let O = await api('GET', 'learn');
  ok(O.items.length === 0 && O.srs.total === 0 && O.game.level === 1 && O.game.xp === 0 && O.game.heat.length === 84 && O.settings.newPerDay === 20, 'пусто: уровень 1, 0 опыта, тепловая карта на 12 недель');

  /* ---------- импорт ---------- */
  ok((await api('POST', 'learn/import', { text: '' }))._status === 400, 'пустой импорт — ошибка');
  const cut = await api('POST', 'learn/import', { text: '{"type":"test","questions":[{"q":"a"' });
  ok(cut._status === 400 && /оборван/.test(cut.error), 'оборванный JSON — понятная ошибка');

  // ответ ИИ как есть: текст вокруг, ```json, лишняя запятая, перенос строки в тексте, «умные» кавычки
  const aiAnswer = 'Вот твой тест:\n```json\n{\n "type": "test", "title": "Столицы", "subject": "География", "timeLimit": 5,\n "questions": [\n' +
    '  {"type":"single","q":"Столица Франции?","options":["Лион","Париж","Ницца"],"answer":1,"explanation":"Париж —\nстолица"},\n' +
    '  {"type":"multiple","q":"Города Италии","options":["Рим","Мадрид","Милан"],"answer":[0,2]},\n' +
    '  {"type":"truefalse","q":"Берлин — столица Германии","answer":true},\n' +
    '  {"type":"input","q":"Столица Японии","answer":["Токио","Tokyo"]},\n' +
    '  {"type":"order","q":"С севера на юг","items":["Осло","Берлин","Рим"]},\n' +
    '  {"type":"match","q":"Страна — столица","pairs":[["Испания","Мадрид"],["Польша","Варшава"]],"extra":["Прага"]},\n' +
    '  {"type":"fill","q":"Столица России — {{Москва}}, Украины — {{Киев|Київ}}"},\n' +
    '  {"type":"code","q":"напиши функцию"},\n' +
    ' ],\n}\n```\nУдачи!';
  let imp = await api('POST', 'learn/import', { text: aiAnswer });
  const test = imp.results[0];
  ok(imp.imported === 1 && test.type === 'test' && test.count === 7 && imp.fixes.length >= 2, 'тест из ответа ИИ: JSON найден и починен (' + imp.fixes.join(', ') + ')');
  ok(test.warnings.some((w) => /вопрос 8 пропущен: задачи с кодом/.test(w)), 'задача с кодом пропущена с понятным предупреждением');

  imp = await api('POST', 'learn/import', { text: JSON.stringify([
    { type: 'cards', title: 'English A1', subject: 'Английский', reverse: true, cards: [['cat', 'кошка'], { front: 'dog', back: 'собака', example: 'A dog barks' }, 'sun — солнце', ['cat', 'кот'], { front: '' }] },
    { type: 'lecture', title: 'Клетка', subject: 'Биология', blocks: [{ kind: 'heading', text: 'Строение' }, { kind: 'text', text: 'Клетка — единица жизни.' },
      { kind: 'term', term: 'Митохондрия', definition: 'энергостанция клетки' }, { kind: 'vocab', items: [['ядро', 'хранит ДНК']] }, { kind: 'callout', style: 'tip', text: 'Запомни!' }] },
    { type: 'poem', title: 'Непонятное' },
  ]) });
  const deck = imp.results[0], lec = imp.results[1];
  ok(imp.imported === 2 && deck.count === 3 && deck.warnings.length === 2, 'колода: 3 карточки, дубль и пустая — предупреждения');
  ok(lec.type === 'lecture' && lec.note && lec.cards === 2, 'лекция стала заметкой, термины и слова — карточками');
  ok(imp.results[2].errors.length === 1 && /type/.test(imp.results[2].errors[0]), 'непонятный объект — ошибка с подсказкой');
  const note = await api('GET', 'notes/' + lec.note);
  ok(note.folder === 'Учёба/Биология' && /## Строение/.test(note.body) && /Митохондрия :: энергостанция клетки/.test(note.body) && /> \[!tip\]/.test(note.body), 'заметка лекции: папка «Учёба/Биология», заголовки, выноски, строки «::»');

  O = await api('GET', 'learn');
  ok(O.items.length === 2 && O.notes.length === 1 && O.srs.total === 3 * 2 + 2, 'на главной: тест, колода, заметка с карточками; всего карт ' + O.srs.total);

  /* ---------- тест: проверка ответов ---------- */
  let T = await api('GET', 'learn/items/' + test.id);
  ok(T.kind === 'test' && T.list.length === 7 && T.timeLimit === 5 && T.subject === 'География', 'тест открыт: 7 вопросов, 5 минут');
  const q = Object.fromEntries(T.list.map((x) => [x.type, x]));
  const chk = (qq, response) => api('POST', 'learn/items/' + test.id + '/check', { question: qq.id, response });
  let c = await chk(q.single, 1);
  ok(c.status === 'correct' && /Париж —\nстолица/.test(c.explanation), 'один ответ: верно, объяснение с переносом строки');
  ok((await chk(q.single, 0)).status === 'wrong' && (await chk(q.single, 0)).correct === 'Париж', 'один ответ: неверно, показан правильный');
  c = await chk(q.multiple, [0]);
  ok(c.status === 'partial' && c.score === 0.5, 'несколько ответов: половина — частично');
  ok((await chk(q.multiple, [0, 1, 2])).score === 0.5 && (await chk(q.multiple, [2, 0])).status === 'correct', 'лишний вариант штрафует, порядок неважен');
  ok((await chk(q.truefalse, true)).status === 'correct' && (await chk(q.truefalse, false)).status === 'wrong', 'верно/неверно');
  ok((await chk(q.input, ' токио! ')).status === 'correct' && (await chk(q.input, 'Tokio')).status === 'partial' && (await chk(q.input, 'Осака')).status === 'wrong', 'ввод: регистр и знаки не важны, опечатка — «почти»');
  ok((await chk(q.order, [0, 1, 2])).status === 'correct' && (await chk(q.order, [1, 0, 2])).status === 'partial' && (await chk(q.order, [0, 0, 1])).status === 'skipped', 'порядок: верно, частично, кривой ответ — пропуск');
  ok((await chk(q.match, [0, 1])).status === 'correct' && (await chk(q.match, [2, 1])).score === 0.5, 'сопоставление с лишним вариантом');
  c = await chk(q.fill, ['москва', 'Київ']);
  ok(c.status === 'correct' && q.fill.parts.join('').indexOf('Москва') < 0, 'пропуски: варианты ответа, в тексте вопроса ответов нет');
  ok((await chk({ id: 'nope' }, 1))._status === 404, 'нет такого вопроса — 404');

  /* ---------- попытка: опыт, ошибки → повторение ---------- */
  const resp = { [q.single.id]: 1, [q.multiple.id]: [0, 2], [q.truefalse.id]: true, [q.input.id]: 'Токио', [q.order.id]: [0, 1, 2], [q.match.id]: [0, 1], [q.fill.id]: ['Москва', 'Киев'] };
  let F = await api('POST', 'learn/items/' + test.id + '/finish', { mode: 'exam', answers: resp, seconds: 42 });
  ok(F.score === 1 && F.correct === 7 && F.xp === 7 * 10 + 20 && F.game.xp === 90 && F.game.level === 1 && F.game.to === 100, 'идеальная попытка: 70 + 20 опыта, до 2-го уровня — 100');
  F = await api('POST', 'learn/items/' + test.id + '/finish', { mode: 'practice', answers: { ...resp, [q.single.id]: 0, [q.input.id]: '' } });
  ok(F.correct === 5 && F.details.find((d) => d.id === q.single.id).status === 'wrong' && F.details.find((d) => d.id === q.input.id).status === 'skipped' && F.xp === 50, 'две ошибки: 5 из 7, 50 опыта, подробности по каждому');
  T = await api('GET', 'learn/items/' + test.id);
  ok(T.mistakes === 2 && T.history.length === 2 && T.attempts === 2 && T.best === 1, 'история попыток, лучший результат, 2 ошибки');
  const mk = T.deck.filter((x) => x.kind === 'mistake');
  ok(mk.length === 2 && mk.some((x) => x.front === 'Столица Франции?' && /^Париж/.test(x.back)), 'ошибки стали карточками «вопрос → ответ»');
  const M = await api('GET', 'learn/items/' + test.id + '/mistakes');
  ok(M.questions.length === 2, 'режим «работа над ошибками»: 2 вопроса');
  F = await api('POST', 'learn/items/' + test.id + '/finish', { mode: 'mistakes', questions: M.questions.map((x) => x.id), answers: resp });
  ok(F.total === 2 && F.correct === 2 && F.xp === 10, 'ошибки исправлены: опыт вдвое меньше');
  ok((await api('GET', 'learn/items/' + test.id)).mistakes === 0, 'ошибок больше нет');
  ok((await api('POST', 'learn/items/' + test.id + '/finish', { questions: ['zzz'] }))._status === 400, 'попытка без вопросов — ошибка');

  /* ---------- повторение ---------- */
  await api('PUT', 'learn/settings', { newPerDay: 3 });
  let Q = await api('GET', 'learn/queue');
  ok(Q.cards.length === 3 && Q.stats.newLeft === 3 && Q.cards[0].preview[1] === '10 мин', 'лимит новых в день: 3; подсказки интервалов');
  const first = Q.cards[0];
  let R = await api('POST', 'learn/cards/' + first.id + '/review', { grade: 3 });
  ok(R.status === 'learning' && R.next === 'завтра', '«Хорошо» на новой — завтра');
  ok((await api('POST', 'learn/cards/' + first.id + '/review', { grade: 7 }))._status === 400, 'оценка только 1–4');
  Q = await api('GET', 'learn/queue');
  ok(Q.cards.length === 2 && !Q.cards.some((x) => x.id === first.id), 'повторённая ушла из очереди, лимит новых тратится');
  R = await api('POST', 'learn/cards/' + Q.cards[0].id + '/review', { grade: 1 });
  ok(R.next === '10 мин', '«Снова» — через 10 минут');
  Q = await api('GET', 'learn/queue?src=i' + deck.id + '&extraNew=50');
  ok(Q.cards.every((x) => x.src === 'i' + deck.id) && Q.cards.length >= 4, 'очередь одной колоды и «ещё новых»');
  const G = (await api('GET', 'learn')).game;
  ok(G.reviews === 2 && G.today === 90 + 50 + 10 + 4 && G.streak === 1, 'опыт за повторения, серия — 1 день');

  /* ---------- колода: карточки вручную, обе стороны ---------- */
  let D = await api('GET', 'learn/items/' + deck.id);
  ok(D.reverse && D.deck.length === 6 && D.deck.some((x) => x.front === 'кошка' && x.back === 'cat'), 'обе стороны: есть обратные карточки');
  D = await api('POST', 'learn/items/' + deck.id + '/cards', { front: 'moon', back: 'луна' });
  ok(D.deck.length === 8, 'карточка добавлена (с обратной)');
  ok((await api('POST', 'learn/items/' + deck.id + '/cards', { front: 'moon', back: 'x' }))._status === 409, 'дубль — 409');
  ok((await api('POST', 'learn/items/' + deck.id + '/cards', { front: 'x' }))._status === 400, 'без оборота — 400');
  const moonRev = D.deck.find((x) => x.front === 'луна');
  await api('PUT', 'learn/cards/' + moonRev.id, { front: 'месяц' });
  D = await api('GET', 'learn/items/' + deck.id);
  ok(D.deck.some((x) => x.front === 'moon' && x.back === 'месяц') && D.deck.some((x) => x.front === 'месяц' && x.back === 'moon'), 'правка обратной правит обе');
  D = await api('PUT', 'learn/items/' + deck.id, { reverse: false, title: 'English A1+' });
  ok(!D.reverse && D.deck.length === 4 && D.title === 'English A1+', 'обе стороны выключены — обратные убраны');
  await api('DELETE', 'learn/cards/' + D.deck.find((x) => x.front === 'moon').id);
  ok((await api('GET', 'learn/items/' + deck.id)).deck.length === 3, 'карточка удалена');
  ok((await api('PUT', 'learn/items/' + test.id, { timeLimit: 999 }))._status === 400, 'время теста проверяется');
  const manual = await api('POST', 'learn/items', { kind: 'cards', title: 'Своя колода', subject: 'Разное' });
  ok(manual.kind === 'cards' && manual.deck.length === 0, 'пустая колода вручную');
  ok((await api('POST', 'learn/items', { kind: 'cards', title: '' }))._status === 400, 'колода без названия — 400');

  /* ---------- карточки из заметок ---------- */
  const n = await api('POST', 'notes', { title: 'Слова', body: 'Немецкий\n\n- Haus :: дом\n- Baum :: дерево\n\n```\ncode :: не карточка\n```\n| a :: b |\nпросто текст' });
  let nc = (await api('GET', 'learn/queue?src=n' + n.id + '&extraNew=50')).cards;
  ok(nc.length === 2 && nc[0].front === 'Haus' && nc[0].title === 'Слова', 'строки «::» стали карточками (код и таблицы — нет)');
  await api('POST', 'learn/cards/' + nc[0].id + '/review', { grade: 4 });
  await api('PUT', 'notes/' + n.id, { body: '- Haus :: дом, здание\n- Katze :: кошка' });
  let all = (await api('GET', 'learn')).notes.find((x) => x.id === n.id);
  nc = (await api('GET', 'learn/queue?src=n' + n.id + '&extraNew=50')).cards;
  ok(all.cards.total === 2 && nc.length === 1 && nc[0].front === 'Katze', 'правка заметки: прогресс у «Haus» остался, «Baum» ушёл, «Katze» новая');
  ok((await api('PUT', 'learn/cards/' + nc[0].id, { front: 'x' }))._status === 400, 'карточку из заметки правят в заметке');
  await api('DELETE', 'notes/' + n.id);
  ok(!(await api('GET', 'learn')).notes.some((x) => x.id === n.id), 'заметка в корзине — её карточек не видно');
  await api('POST', 'notes/' + n.id + '/restore');
  all = (await api('GET', 'learn')).notes.find((x) => x.id === n.id);
  ok(all && all.cards.total === 2, 'восстановили — карточки вернулись с прогрессом');

  /* ---------- гости ---------- */
  const inv = await api('POST', 'guests', { username: 'friend' });
  const token = new URL(inv.link.replace('#/invite', 'invite')).searchParams.get('token');
  const gs = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: gs.ticket, code: code(gs.secret) });
  for (const [m, pth] of [['GET', 'learn'], ['GET', 'learn/queue'], ['POST', 'learn/import'], ['GET', 'learn/items/' + test.id], ['POST', 'learn/cards/' + first.id + '/review']])
    ok((await g.api(m, pth, m === 'GET' ? undefined : {}))._status === 403, 'гостю закрыто: ' + m + ' ' + pth);

  /* ---------- Telegram: /cards ---------- */
  await api('PUT', 'learn/settings', { newPerDay: 50 });
  updates = [{ update_id: 1, message: { message_id: 20, chat: { id: 111 }, from: { id: 111 }, text: '/cards' } }];
  const front = await waitFor(() => sent.find((x) => /^🃏/.test(x.text)));
  const lv = front && front.reply_markup.inline_keyboard[0][0];
  ok(front && /осталось \d+/.test(front.text) && lv.text === '👀 Показать ответ' && /^lv:\d+$/.test(lv.callback_data), '/cards: вопрос и кнопка «Показать ответ»');
  const cid = +lv.callback_data.slice(3);
  updates = [{ update_id: 2, callback_query: { id: 'k1', data: lv.callback_data, message: { message_id: 30, chat: { id: 111 }, text: front.text } } }];
  const back = await waitFor(() => edits.find((x) => x.m === 'editMessageText' && /— — —/.test(x.text)));
  const gb = back.reply_markup.inline_keyboard.flat();
  ok(gb.length === 4 && gb[0].text.startsWith('Снова · 10 мин') && gb[2].callback_data === 'lg:' + cid + ':3', 'ответ показан, 4 оценки с интервалами');
  const before = sent.length;
  updates = [{ update_id: 3, callback_query: { id: 'k2', data: 'lg:' + cid + ':3', message: { message_id: 30, chat: { id: 111 }, text: '' } } }];
  ok(await waitFor(() => edits.find((x) => x.m === 'editMessageText' && /^✅ .* → завтра$/.test(x.text))), 'оценка: «✅ … → завтра»');
  ok(await waitFor(() => sent.slice(before).find((x) => /^🃏/.test(x.text) && !x.reply_markup.inline_keyboard[0][0].callback_data.endsWith(':' + cid) && x.reply_markup.inline_keyboard[0][0].callback_data !== 'lv:' + cid)), 'следом пришла следующая карточка');
  updates = [{ update_id: 4, callback_query: { id: 'k3', data: 'lv:' + cid, message: { message_id: 30, chat: { id: 111 }, text: '' } } }];
  await waitFor(() => answers.find((a) => a.callback_query_id === 'k3'));
  ok(/уже повторил/.test(answers.find((a) => a.callback_query_id === 'k3').text), 'старая кнопка — «уже повторил»');
  // доучить всё — «на сегодня всё»
  for (const x of (await api('GET', 'learn/queue')).cards) await api('POST', 'learn/cards/' + x.id + '/review', { grade: 4 });
  updates = [{ update_id: 5, message: { message_id: 21, chat: { id: 111 }, from: { id: 111 }, text: '/learn' } }];
  ok(await waitFor(() => sent.find((x) => /На сегодня всё/.test(x.text) && /Серия: 1/.test(x.text))), '/learn, когда всё повторено: «на сегодня всё», серия');
  updates = [{ update_id: 6, message: { message_id: 22, chat: { id: 111 }, from: { id: 111 }, text: '/summary' } }];
  ok(await waitFor(() => sent.find((x) => /📋 <b>Сводка/.test(x.text) && /📚 <b>Учёба<\/b>: сегодня \+\d+ опыта, повторено \d+/.test(x.text))), 'строка учёбы в вечерней сводке');

  /* ---------- удаление ---------- */
  ok((await api('DELETE', 'learn/items/' + deck.id)).ok && (await api('GET', 'learn/items/' + deck.id))._status === 404, 'колода удалена');
  ok(!(await api('GET', 'learn/queue?extraNew=100')).cards.some((x) => x.src === 'i' + deck.id), 'вместе с её карточками');

  console.log('\nВсе проверки учёбы пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
