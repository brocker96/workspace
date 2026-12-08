// Тест заметок (этап 8a): создание и уникальные названия, связи [[…]] и обратные ссылки, упоминания без ссылки,
// теги из текста, поиск (FTS5, кириллица, префиксы), переименование с обновлением ссылок, конфликт правок (409),
// папки, ежедневная заметка по шаблону, версии, шифрование (сервер не видит текст), корзина, картинки, экспорт и импорт,
// закрыто для гостей, заметки из Telegram (фейковый Bot API).
// Запуск: node test/notes.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8831, BASE = 'http://127.0.0.1:' + PORT, TG = 9341;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-notes-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

// фейковый Telegram: один раз отдаёт сообщение от владельца, потом — пусто
const sent = [], edits = [];
let updates = [];
const tg = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = req.url.split('/').pop(), j = b ? JSON.parse(b) : {};
  if (m === 'sendMessage') sent.push(j);
  if (m === 'editMessageText') edits.push(j);
  let result = { message_id: 1 };
  if (m === 'getUpdates') { result = updates; updates = []; if (!result.length) await sleep(300); }
  if (m === 'getMe') result = { username: 'b' };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result }));
}).listen(TG, '127.0.0.1');

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG, TZ: 'UTC', WS_NOTES_VERSION_GAP: '1' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); tg.close(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2500)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
function client() {
  const c = { cookie: '' };
  c.api = async (m, p, b, raw) => {
    const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json', cookie: c.cookie }, body: raw || (b ? JSON.stringify(b) : undefined) });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const j = await r.json().catch(() => ({})); j._status = r.status; return j;
  };
  return c;
}
const own = client(), g = client();
const api = own.api;
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });

  /* ---------- создание, названия ---------- */
  let a = await api('POST', 'notes', { title: 'Проект Альфа', body: '# Проект\nЦели проекта. #работа #проекты/альфа\nСм. [[Встречи]] и [[Идеи|мои идеи]].\n```\n[[не ссылка]] #неТег\n```\nКод `#тоже_нет`' });
  ok(a.id && a.title === 'Проект Альфа' && a.rev === 1, 'заметка создана');
  ok(a.tags.join() === 'работа,проекты/альфа', 'теги из текста (не из кода): ' + a.tags.join());
  ok(a.links.map((l) => l.title + ':' + l.id).join() === 'Встречи:null,Идеи:null', 'ссылки разобраны, пока ведут в никуда');
  const b2 = await api('POST', 'notes', { title: 'Проект Альфа', body: 'дубль' });
  ok(b2.title === 'Проект Альфа 2', 'одинаковое название получает номер');
  ok((await api('POST', 'notes', { title: 'Плохое [[название]]' }))._status === 400, 'в названии нельзя [[ ]]');
  const empty = await api('POST', 'notes', {});
  ok(empty.title === 'Без названия', 'пустая заметка — «Без названия»');

  const meet = await api('POST', 'notes', { title: 'Встречи', folder: 'Работа', body: 'Созвон по проекту альфа в среду. Вернуться к [[проект альфа]].' });
  a = await api('GET', 'notes/' + a.id);
  ok(a.links.find((l) => l.title === 'Встречи').id === meet.id, 'ссылка ожила, когда заметка появилась');
  ok(a.backlinks.length === 1 && a.backlinks[0].id === meet.id && /Вернуться к проект альфа/.test(a.backlinks[0].context), 'обратная ссылка (без учёта регистра) с контекстом');
  const idea = await api('POST', 'notes', { title: 'Идеи', body: 'Записать мысли про Встречи без ссылки.' });
  const m2 = await api('GET', 'notes/' + meet.id);
  ok(m2.mentions.some((x) => x.id === idea.id) && !m2.mentions.some((x) => x.id === a.id), 'упоминания без ссылки (а с ссылкой — в обратных)');

  /* ---------- поиск, список ---------- */
  let s = await api('GET', 'notes?q=' + encodeURIComponent('созв'));
  ok(s.notes.length === 1 && s.notes[0].id === meet.id && /\u0001Созвон\u0002/.test(s.notes[0].snippet), 'поиск по началу слова, кириллица, подсветка');
  s = await api('GET', 'notes?q=' + encodeURIComponent('ПРОЕКТ'));
  ok(s.notes.slice(0, 2).map((x) => x.id).sort().join() === [a.id, b2.id].sort().join() && s.notes.length === 3, 'совпадения в названии — выше, в тексте — ниже');
  ok((await api('GET', 'notes?q=' + encodeURIComponent('нетакогослова'))).notes.length === 0, 'ничего не нашлось — пустой список');
  s = await api('GET', 'notes?tag=' + encodeURIComponent('проекты'));
  ok(s.notes.length === 1 && s.notes[0].id === a.id, 'фильтр по тегу включает вложенные (проекты/альфа)');
  s = await api('GET', 'notes?folder=' + encodeURIComponent('Работа'));
  ok(s.notes.length === 1 && s.notes[0].id === meet.id && s.notes[0].snippet.startsWith('Созвон'), 'фильтр по папке, короткий текст для списка');
  let meta = await api('GET', 'notes/meta');
  ok(meta.total === 5 && meta.folders.some((f) => f.path === 'Работа' && f.count === 1) && meta.tags.some((t) => t.tag === 'работа'), 'meta: папки, теги, счётчики');
  ok(meta.titles.length === 5, 'meta: названия для подсказки [[…]]');

  /* ---------- переименование ---------- */
  let r = await api('PUT', 'notes/' + meet.id, { title: 'Созвоны', rev: m2.rev });
  ok(r.title === 'Созвоны' && r.relinked === 1, 'переименование обновило ссылку в другой заметке');
  a = await api('GET', 'notes/' + a.id);
  ok(/\[\[Созвоны\]\]/.test(a.body) && a.links.find((l) => l.title === 'Созвоны').id === meet.id && a.rev === 2, 'в «Проекте» теперь [[Созвоны]]');
  ok((await api('PUT', 'notes/' + meet.id, { title: 'идеи' }))._status === 409, 'занятое название — 409');

  /* ---------- конфликт правок ---------- */
  r = await api('PUT', 'notes/' + a.id, { body: a.body + '\nещё', rev: 1 });
  ok(r._status === 409 && r.code === 'conflict' && r.data.note.rev === 2, 'правка старой версии — 409 с актуальной заметкой');
  r = await api('PUT', 'notes/' + a.id, { body: a.body + '\nещё строка', rev: 2 });
  ok(r.rev === 3 && r.body.endsWith('ещё строка'), 'правка актуальной версии');

  /* ---------- версии ---------- */
  await sleep(5);
  r = await api('PUT', 'notes/' + a.id, { body: 'совсем новый текст' });
  const vs = await api('GET', 'notes/' + a.id + '/versions');
  ok(vs.versions.length >= 2, 'версии копятся: ' + vs.versions.length);
  const v = await api('GET', 'notes/' + a.id + '/versions/' + vs.versions[0].id);
  ok(/ещё строка/.test(v.body), 'старая версия открывается');

  /* ---------- папки ---------- */
  meta = await api('POST', 'notes/folders', { path: 'Личное/Пусто' });
  ok(meta.folders.some((f) => f.path === 'Личное') && meta.folders.some((f) => f.path === 'Личное/Пусто'), 'пустая папка (и родитель) видны');
  await api('PUT', 'notes/' + idea.id, { folder: 'Работа/Идеи' });
  meta = await api('PUT', 'notes/folders', { from: 'Работа', to: 'Дела/Работа' });
  ok((await api('GET', 'notes/' + idea.id)).folder === 'Дела/Работа/Идеи' && (await api('GET', 'notes/' + meet.id)).folder === 'Дела/Работа', 'перенос папки со вложенными');
  ok((await api('PUT', 'notes/folders', { from: 'Дела', to: 'Дела/Внутрь' }))._status === 400, 'папку в саму себя — нельзя');
  meta = await api('DELETE', 'notes/folders?path=' + encodeURIComponent('Дела/Работа'));
  ok((await api('GET', 'notes/' + meet.id)).folder === 'Дела' && (await api('GET', 'notes/' + idea.id)).folder === 'Дела/Идеи', 'удаление папки поднимает заметки на уровень выше');
  ok((await api('PUT', 'notes/' + idea.id, { folder: '../etc' }))._status === 400, 'кривой путь папки — 400');

  /* ---------- ежедневная и шаблоны ---------- */
  await api('POST', 'notes', { title: 'Ежедневная', folder: 'Шаблоны', body: '# {{date}}\n\n## Планы\n- [ ] \n' });
  const day = await api('POST', 'notes/daily', {});
  ok(day.title === new Date().toISOString().slice(0, 10) && day.folder === 'Ежедневник' && /^# \S+, \d+ \S+ \d{4}/.test(day.body) && /## Планы/.test(day.body), 'заметка дня по шаблону: ' + day.body.split('\n')[0]);
  ok((await api('POST', 'notes/daily', {})).id === day.id, 'второй раз — та же заметка');
  const old = await api('POST', 'notes/daily', { day: '2026-01-05' });
  ok(old.title === '2026-01-05' && /5 января 2026/.test(old.body), 'заметка за другую дату');
  ok((await api('POST', 'notes/daily', { day: 'вчера' }))._status === 400, 'кривая дата — 400');
  const tpl = (await api('GET', 'notes/meta')).templates.find((t) => t.title === 'Ежедневная');
  const fromTpl = await api('POST', 'notes', { title: 'Своя', template: tpl.id });
  ok(/^# \S+/.test(fromTpl.body) && /Планы/.test(fromTpl.body), 'новая заметка из шаблона');

  /* ---------- шифрование ---------- */
  const secret = await api('POST', 'notes', { title: 'Секрет', body: 'пароль от сейфа 1234 #тайна [[Идеи]]' });
  await sleep(5);
  await api('PUT', 'notes/' + secret.id, { body: 'пароль от сейфа 5678 #тайна [[Идеи]]' });
  ok((await api('GET', 'notes/' + secret.id + '/versions')).versions.length === 1, 'до шифрования у заметки есть открытая версия');
  ok((await api('PUT', 'notes/' + secret.id, { enc: true, body: 'не шифр' }))._status === 400, 'зашифрованная — только {iv, ct}');
  const cipher = JSON.stringify({ iv: 'AAAA', ct: 'BBBB' });
  r = await api('PUT', 'notes/' + secret.id, { enc: true, body: cipher });
  ok(r.enc && r.tags.length === 0 && r.links.length === 0, 'зашифрована: без тегов и ссылок');
  ok((await api('GET', 'notes/' + secret.id + '/versions')).versions.every((x) => x.enc), 'открытые версии стёрты');
  ok((await api('GET', 'notes?q=' + encodeURIComponent('сейфа'))).notes.length === 0, 'текста нет в поиске');
  ok(!(await api('GET', 'notes/' + idea.id)).backlinks.some((x) => x.id === secret.id), 'и нет в обратных ссылках');
  ok((await api('GET', 'notes')).notes.find((x) => x.id === secret.id).snippet === '', 'в списке — без текста');

  /* ---------- корзина ---------- */
  await api('DELETE', 'notes/' + idea.id);
  ok(!(await api('GET', 'notes')).notes.some((x) => x.id === idea.id) && (await api('GET', 'notes?trash=1')).notes[0].id === idea.id, 'удаление — в корзину');
  ok((await api('PUT', 'notes/' + idea.id, { body: 'x' }))._status === 409, 'заметку в корзине не править');
  await api('POST', 'notes', { title: 'Идеи', body: 'новые' });
  r = await api('POST', 'notes/' + idea.id + '/restore');
  ok(r.title === 'Идеи 2' && !r.deleted, 'восстановление: название занято — получает номер');
  await api('DELETE', 'notes/' + empty.id);
  ok((await api('DELETE', 'notes/' + empty.id)).forever && (await api('GET', 'notes/' + empty.id))._status === 404, 'из корзины — насовсем');

  /* ---------- картинки ---------- */
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await api('PUT', 'notes/files', null, PNG);
  ok(/^\/api\/notes\/files\/[a-f0-9]{32}\.png$/.test(up.url), 'картинка загружена');
  const img = await fetch(BASE + up.url, { headers: { cookie: own.cookie } });
  ok(img.headers.get('content-type') === 'image/png' && /sandbox/.test(img.headers.get('content-security-policy')) && Buffer.from(await img.arrayBuffer()).equals(PNG), 'картинка отдаётся как image/png, в песочнице');
  ok((await api('PUT', 'notes/files', null, Buffer.from('<svg onload=alert(1)>')))._status === 400, 'не картинка (SVG, HTML) — 400');
  ok((await fetch(BASE + up.url)).status === 401, 'без входа картинку не взять');

  /* ---------- экспорт, импорт ---------- */
  const zr = await fetch(BASE + '/api/notes/export', { headers: { cookie: own.cookie } });
  const zip = Buffer.from(await zr.arrayBuffer());
  const zs = zip.toString('utf8');
  ok(zr.headers.get('content-type') === 'application/zip' && zs.includes('Дела/Созвоны.md') && zs.includes('Секрет.enc.json') && zs.includes('_files/'), 'экспорт: zip с .md по папкам, шифр — как есть, картинки');
  r = await api('POST', 'notes/import', { notes: [{ title: 'Из Obsidian', body: 'Ссылка на [[Созвоны]]', folder: 'Импорт' }, { title: 'Плохое | имя', body: 'x' }] });
  ok(r.imported === 2 && (await api('GET', 'notes/' + meet.id)).backlinks.some((x) => x.title === 'Из Obsidian'), 'импорт .md: ссылки работают сразу');

  /* ---------- гость ---------- */
  const inv = await api('POST', 'guests', { username: 'friend' });
  const token = inv.link.split('/i/')[1];
  const gs = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: gs.ticket, code: code(gs.secret) });
  for (const [m, p] of [['GET', 'notes'], ['GET', 'notes/' + a.id], ['POST', 'notes'], ['GET', 'notes/meta'], ['GET', 'notes/export'], ['GET', 'notes/files/' + up.name]])
    ok((await g.api(m, p, m === 'POST' ? {} : undefined))._status === 403, 'гостю закрыто: ' + m + ' ' + p);

  /* ---------- Telegram ---------- */
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });
  updates = [{ update_id: 1, message: { message_id: 5, chat: { id: 111 }, from: { id: 111 }, text: 'Купить молоко\nи хлеб к ужину' } }];
  const reply = await (async () => { for (let i = 0; i < 60; i++) { const x = sent.find((y) => /В заметках/.test(y.text)); if (x) return x; await sleep(150); } return null; })();
  ok(reply && /Купить молоко/.test(reply.text), 'бот: текст сохранён в заметки');
  const inbox = (await api('GET', 'notes?folder=' + encodeURIComponent('Входящие'))).notes;
  ok(inbox.length === 1 && inbox[0].title === 'Купить молоко', 'заметка во «Входящих», первая строка — название');
  updates = [{ update_id: 2, message: { message_id: 6, chat: { id: 999 }, from: { id: 999 }, text: 'чужой текст' } }];
  await sleep(900);
  ok(!(await api('GET', 'notes?q=' + encodeURIComponent('чужой'))).notes.length, 'чужой чат в заметки не пишет');
  updates = [{ update_id: 3, callback_query: { id: 'q1', data: reply.reply_markup.inline_keyboard[0][0].callback_data, message: { message_id: 7, chat: { id: 111 }, text: reply.text } } }];
  for (let i = 0; i < 40 && !edits.length; i++) await sleep(150);
  const dnow = await api('GET', 'notes/' + day.id);
  ok(/- \d\d:\d\d Купить молоко\n  и хлеб к ужину/.test(dnow.body) && !(await api('GET', 'notes?folder=' + encodeURIComponent('Входящие'))).notes.length, '«В заметку дня»: дописано в заметку дня, из «Входящих» убрано');
  // группа: писать туда может любой участник — только оповещения и состояние
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }, { id: '-100777', name: 'группа' }] });
  sent.length = 0;
  updates = [{ update_id: 4, message: { message_id: 8, chat: { id: -100777 }, from: { id: 555 }, text: 'секретик в группе' } },
    { update_id: 5, message: { message_id: 9, chat: { id: -100777 }, from: { id: 555 }, text: '/ai покажи мои заметки' } },
    { update_id: 6, message: { message_id: 10, chat: { id: -100777 }, from: { id: 555 }, text: '/today' } },
    { update_id: 7, callback_query: { id: 'q2', data: 'nd:1', message: { message_id: 11, chat: { id: -100777 }, text: 'x' } } }];
  for (let i = 0; i < 40 && sent.filter((x) => x.chat_id === -100777 || x.chat_id === '-100777').length < 2; i++) await sleep(150);
  await sleep(300);
  const toGroup = sent.filter((x) => String(x.chat_id) === '-100777');
  ok(!(await api('GET', 'notes?q=' + encodeURIComponent('секретик'))).notes.length, 'группа: обычный текст в заметки не пишет');
  ok(toGroup.length === 2 && toGroup.every((x) => /только присылаю оповещения/.test(x.text)), 'группа: /ai и /today — отказ, без ответа по делу');

  console.log('\nВсе проверки заметок пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
