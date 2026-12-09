// ИИ: действия агента по всем разделам Workspace. Каждое — { name, mod, d (описание), p (параметры), req, danger, run }.
// danger: true (или функция от аргументов) — выполнится только после «Разрешить» в чате: удаление, отправка письма,
// команды на сервере, перезапуски, перезапись файлов. Остальное (поиск, чтение, создание заметок и задач) — сразу.
import * as N from './notes.js';
import * as T from './todo.js';
import * as L from './learn.js';
import * as F from './files.js';
import * as S from './system.js';
import * as MON from './monitor.js';
import * as SRV from './servers.js';
import * as VPN from './vpn.js';
import * as MAIL from './mail.js';
import * as WM from './webmail.js';
import * as R from './runner.js';
import * as tg from './telegram.js';
import { db } from './db.js';

const s = (d, extra = {}) => ({ type: 'string', description: d, ...extra });
const n = (d, extra = {}) => ({ type: 'integer', description: d, ...extra });
const b = (d) => ({ type: 'boolean', description: d });
const arr = (d, items = { type: 'string' }) => ({ type: 'array', description: d, items });
const noteBrief = (x) => ({ id: x.id, title: x.title, folder: x.folder, tags: x.tags, updated: x.updated, pinned: x.pinned, snippet: x.snippet });
const taskBrief = (t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, due: t.due, at: t.at, repeat: t.repeat, project: t.project, tags: t.tags, checklist: t.checklist.length ? t.checklist.map((c) => (c.done ? '[x] ' : '[ ] ') + c.t) : undefined });
function findNote(a) {
  if (a.id) return N.get(a.id);
  const t = String(a.title || '').trim().toLowerCase();
  if (!t) throw new Error('Нужен id или title заметки');
  const r = db.prepare('SELECT id FROM notes WHERE deleted IS NULL AND lower(title) = ?').get(t) || N.list({ q: a.title, limit: 1 }).notes?.[0];
  if (!r) throw new Error('Заметка «' + a.title + '» не найдена');
  return N.get(r.id);
}
const projectId = (name) => {
  if (name == null || name === '') return undefined;
  if (Number.isInteger(+name)) return +name;
  const all = T.list().projects || [];
  const p = all.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return p ? p.id : T.addProject({ name: String(name) }).id;
};
const ownBox = (id, ctx = {}) => {
  const ov = MAIL.overview();
  const boxes = (ov.mailboxes || ov.boxes || []).filter((x) => !x.user_id || x.user_id === ctx.userId);
  const box = id ? boxes.find((x) => x.id === +id) : boxes[0];
  if (!box) throw new Error(id ? 'Нет такого ящика' : 'Почтовых ящиков пока нет');
  return WM.boxOf(box.id);
};

export const TOOLS = [
  /* ---------- заметки ---------- */
  { name: 'notes_search', mod: 'notes', d: 'Найти заметки: полнотекстовый поиск, фильтр по папке или тегу. Без q — последние.', p: { q: s('что искать'), folder: s('папка'), tag: s('тег без #'), limit: n('сколько, до 50') },
    run: (a) => (N.list({ q: a.q || '', folder: a.folder ?? null, tag: a.tag || null, limit: Math.min(50, a.limit || 20) }).notes || []).map(noteBrief) },
  { name: 'notes_get', mod: 'notes', d: 'Открыть заметку целиком (текст markdown, ссылки, обратные ссылки) по id или точному названию.', p: { id: n('id'), title: s('название') },
    run: (a) => { const x = findNote(a); return { id: x.id, title: x.title, folder: x.folder, tags: x.tags, enc: x.enc, body: x.enc ? '(зашифрована — содержимое недоступно)' : x.body, links: x.links, backlinks: (x.backlinks || []).map((l) => l.title) }; } },
  { name: 'notes_create', mod: 'notes', d: 'Создать заметку (markdown). Ссылки на другие заметки — [[Название]], теги — #тег, карточки для учёбы — строки «вопрос :: ответ».', p: { title: s('название'), body: s('текст markdown'), folder: s('папка, например Работа/Идеи') }, req: ['title'],
    run: (a) => { const x = N.create({ title: a.title, body: a.body || '', folder: a.folder || '' }, { log: false }); L.syncNote(x.id); return { id: x.id, title: x.title, folder: x.folder }; } },
  { name: 'notes_update', mod: 'notes', d: 'Изменить заметку: заменить текст целиком, переименовать, перенести в папку, закрепить.', p: { id: n('id'), title: s('новое название'), body: s('новый текст целиком'), folder: s('папка'), pinned: b('закрепить') }, req: ['id'],
    run: (a) => { const cur = N.get(a.id); const x = N.update(a.id, { rev: cur.rev, ...(a.title != null ? { title: a.title } : {}), ...(a.body != null ? { body: a.body } : {}), ...(a.folder != null ? { folder: a.folder } : {}), ...(a.pinned != null ? { pinned: a.pinned } : {}) }); L.syncNote(x.id); return { id: x.id, title: x.title, folder: x.folder }; } },
  { name: 'notes_append', mod: 'notes', d: 'Дописать текст в конец заметки.', p: { id: n('id'), title: s('или название'), text: s('что дописать') }, req: ['text'],
    run: (a) => { const cur = findNote(a); if (cur.enc) throw new Error('Заметка зашифрована'); const x = N.update(cur.id, { rev: cur.rev, body: cur.body.replace(/\s*$/, '') + '\n\n' + a.text + '\n' }); L.syncNote(x.id); return { id: x.id, title: x.title, ok: true }; } },
  { name: 'notes_replace', mod: 'notes', d: 'Заменить фрагмент текста в заметке (точное совпадение).', p: { id: n('id'), find: s('что заменить'), replace: s('на что') }, req: ['id', 'find', 'replace'],
    run: (a) => { const cur = N.get(a.id); if (!cur.body.includes(a.find)) throw new Error('Фрагмент не найден'); const x = N.update(a.id, { rev: cur.rev, body: cur.body.replace(a.find, a.replace) }); L.syncNote(x.id); return { ok: true }; } },
  { name: 'notes_delete', mod: 'notes', d: 'Удалить заметку в корзину (30 дней можно восстановить).', p: { id: n('id') }, req: ['id'], danger: true, run: (a) => N.remove(a.id) },
  { name: 'notes_restore', mod: 'notes', d: 'Восстановить заметку из корзины.', p: { id: n('id') }, req: ['id'], run: (a) => { const x = N.restore(a.id); L.syncNote(a.id); return x; } },
  { name: 'notes_folders', mod: 'notes', d: 'Папки и теги заметок со счётчиками.', p: {}, run: () => { const m = N.meta(); return { folders: m.folders, tags: m.tags, total: m.total }; } },
  { name: 'notes_folder_create', mod: 'notes', d: 'Создать папку заметок.', p: { path: s('путь, например Учёба/Химия') }, req: ['path'], run: (a) => N.addFolder(a.path) },
  { name: 'notes_folder_move', mod: 'notes', d: 'Переименовать или перенести папку заметок.', p: { from: s('откуда'), to: s('куда') }, req: ['from', 'to'], run: (a) => N.moveFolder(a.from, a.to) },
  { name: 'notes_daily', mod: 'notes', d: 'Заметка дня (ежедневник): открыть или создать на дату.', p: { day: s('YYYY-MM-DD, по умолчанию сегодня') }, run: (a) => { const x = N.daily(a.day); return { id: x.id, title: x.title, body: x.body }; } },
  { name: 'notes_versions', mod: 'notes', d: 'История версий заметки.', p: { id: n('id') }, req: ['id'], run: (a) => N.versions ? N.versions(a.id) : [] },

  /* ---------- задачи ---------- */
  { name: 'tasks_list', mod: 'tasks', d: 'Задачи: открытые (по умолчанию), на сегодня, просроченные, выполненные, по проекту или тегу.', p: { filter: s('open | today | overdue | done | all', { enum: ['open', 'today', 'overdue', 'done', 'all'] }), project: s('проект (название или id)'), tag: s('тег'), q: s('поиск в названии') },
    run: (a) => {
      const L0 = T.list(), today = L0.today;
      let list = L0.tasks;
      const f = a.filter || 'open';
      if (f === 'open') list = list.filter((t) => t.status !== 'done');
      if (f === 'today') list = list.filter((t) => t.status !== 'done' && t.due && t.due <= today);
      if (f === 'overdue') list = list.filter((t) => t.status !== 'done' && t.due && t.due < today);
      if (f === 'done') list = list.filter((t) => t.status === 'done');
      if (a.project != null) { const pid = Number.isInteger(+a.project) ? +a.project : (L0.projects.find((p) => p.name.toLowerCase() === String(a.project).toLowerCase()) || {}).id; list = list.filter((t) => t.project === pid); }
      if (a.tag) list = list.filter((t) => t.tags.includes(a.tag));
      if (a.q) list = list.filter((t) => t.title.toLowerCase().includes(a.q.toLowerCase()));
      return { today, projects: L0.projects.map((p) => ({ id: p.id, name: p.name })), tasks: list.slice(0, 100).map(taskBrief) };
    } },
  { name: 'tasks_get', mod: 'tasks', d: 'Задача целиком (описание, чек-лист).', p: { id: n('id') }, req: ['id'], run: (a) => T.get(a.id) },
  { name: 'tasks_create', mod: 'tasks', d: 'Создать задачу. Можно одной строкой по-русски в title с quick=true: «Позвонить маме завтра в 18:00 !1 #дом @Семья».', p: { title: s('что сделать'), quick: b('разобрать дату, время, !приоритет, #теги, @проект из title'), due: s('YYYY-MM-DD'), at: s('HH:MM'), priority: n('0–3'), project: s('проект'), tags: arr('теги'), body: s('описание markdown'), checklist: arr('пункты чек-листа'), repeat: s('daily | weekdays | weekly | monthly | yearly') }, req: ['title'],
    run: (a) => { const x = T.create({ title: a.title, ...(a.due ? { due: a.due } : {}), ...(a.at ? { at: a.at } : {}), ...(a.priority != null ? { priority: a.priority } : {}), ...(a.project != null ? { project: projectId(a.project) } : {}), ...(a.tags ? { tags: a.tags } : {}), ...(a.body ? { body: a.body } : {}), ...(a.repeat ? { repeat: a.repeat } : {}), ...(a.checklist ? { checklist: a.checklist.map((t) => ({ t })) } : {}) }, { quick: !!a.quick }); return taskBrief(x); } },
  { name: 'tasks_update', mod: 'tasks', d: 'Изменить задачу: название, срок, приоритет, статус (todo | doing | done), проект, описание, чек-лист.', p: { id: n('id'), title: s(''), status: s('todo | doing | done'), due: s('YYYY-MM-DD или пусто'), at: s('HH:MM'), priority: n('0–3'), project: s('проект'), body: s('описание'), checklist: arr('чек-лист целиком'), tags: arr('теги') }, req: ['id'],
    run: (a) => { const { id, project, checklist, ...rest } = a; const x = T.update(id, { ...rest, ...(project !== undefined ? { project: projectId(project) ?? null } : {}), ...(checklist ? { checklist: checklist.map((t) => ({ t })) } : {}) }); return taskBrief(x); } },
  { name: 'tasks_done', mod: 'tasks', d: 'Отметить задачу выполненной (повторяющаяся переедет на следующий срок).', p: { id: n('id') }, req: ['id'], run: (a) => { const x = T.update(a.id, { status: 'done' }); return { ...taskBrief(x), next: x.next }; } },
  { name: 'tasks_snooze', mod: 'tasks', d: 'Отложить напоминание: на N минут или до завтра.', p: { id: n('id'), minutes: n('минут'), tomorrow: b('до завтра') }, req: ['id'], run: (a) => taskBrief(T.snooze(a.id, a.tomorrow ? 'tomorrow' : a.minutes || 60)) },
  { name: 'tasks_delete', mod: 'tasks', d: 'Удалить задачу.', p: { id: n('id') }, req: ['id'], danger: true, run: (a) => T.remove(a.id) },
  { name: 'tasks_projects', mod: 'tasks', d: 'Проекты задач.', p: {}, run: () => T.list().projects },
  { name: 'tasks_project_create', mod: 'tasks', d: 'Создать проект задач.', p: { name: s('название'), color: s('#rrggbb') }, req: ['name'], run: (a) => T.addProject({ name: a.name, color: a.color }) },
  { name: 'tasks_project_delete', mod: 'tasks', d: 'Удалить проект (задачи остаются без проекта или удаляются).', p: { id: n('id'), withTasks: b('удалить и задачи') }, req: ['id'], danger: true, run: (a) => T.removeProject(a.id, { tasks: a.withTasks ? 'delete' : 'keep' }) },
  { name: 'tasks_parse', mod: 'tasks', d: 'Разобрать фразу по-русски в срок/время/повтор без создания задачи.', p: { text: s('фраза') }, req: ['text'], run: (a) => T.parse(a.text) },

  /* ---------- учёба ---------- */
  { name: 'learn_overview', mod: 'learn', d: 'Учёба: тесты и колоды по предметам, сколько карточек ждут, уровень, опыт, серия.', p: {}, run: () => { const o = L.overview(); return { items: o.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, subject: i.subject, questions: i.questions, cards: i.cards.total, due: i.cards.due, best: i.best })), notes: o.notes.map((x) => ({ id: x.id, title: x.title, cards: x.cards.total })), srs: o.srs, level: o.game.level, xp: o.game.xp, streak: o.game.streak, today: o.game.today, goal: o.game.goal }; } },
  { name: 'learn_import', mod: 'learn', d: 'Добавить тест, колоду или лекцию в формате Quizer (JSON-текст). Тест: {"type":"test","title","subject","questions":[{"type":"single","q","options","answer":1,"explanation"}, …]} — типы single, multiple, truefalse, input, order (items), match (pairs), fill ({{ответ}}). Колода: {"type":"cards","title","subject","cards":[{"front","back","example"}]}. Лекция: {"type":"lecture","title","subject","blocks":[{"kind":"heading|text|list|term|vocab|callout|table|summary", …}]}.', p: { json: s('JSON одного или нескольких материалов') }, req: ['json'],
    run: (a) => L.importText(a.json, {}) },
  { name: 'learn_get', mod: 'learn', d: 'Тест или колода целиком: вопросы с ответами, карточки, история попыток.', p: { id: n('id') }, req: ['id'], run: (a) => { const x = L.getItem(a.id); return { ...x, deck: x.deck.slice(0, 300).map((c) => ({ id: c.id, front: c.front, back: c.back, status: c.status, kind: c.kind })) }; } },
  { name: 'learn_deck_create', mod: 'learn', d: 'Создать пустую колоду.', p: { title: s(''), subject: s('предмет') }, req: ['title'], run: (a) => { const x = L.addItem({ kind: 'cards', title: a.title, subject: a.subject }); return { id: x.id, title: x.title }; } },
  { name: 'learn_cards_add', mod: 'learn', d: 'Добавить карточки в колоду.', p: { id: n('id колоды'), cards: arr('карточки', { type: 'object', properties: { front: s(''), back: s(''), example: s('') }, required: ['front', 'back'] }) }, req: ['id', 'cards'],
    run: (a) => { let ok = 0; const skipped = []; for (const c of a.cards.slice(0, 500)) { try { L.addCard(a.id, c); ok++; } catch (e) { skipped.push(c.front + ': ' + e.message); } } return { added: ok, skipped }; } },
  { name: 'learn_card_update', mod: 'learn', d: 'Исправить карточку колоды.', p: { id: n('id карточки'), front: s(''), back: s(''), example: s('') }, req: ['id'], run: (a) => L.updateCard(a.id, a) },
  { name: 'learn_card_delete', mod: 'learn', d: 'Удалить карточку колоды.', p: { id: n('id карточки') }, req: ['id'], danger: true, run: (a) => L.removeCard(a.id) },
  { name: 'learn_item_update', mod: 'learn', d: 'Переименовать материал, сменить предмет, время экзамена, обе стороны у колоды.', p: { id: n('id'), title: s(''), subject: s(''), description: s(''), timeLimit: n('минут'), reverse: b('карточки в обе стороны') }, req: ['id'], run: (a) => { const { id, ...rest } = a; const x = L.updateItem(id, rest); return { id: x.id, title: x.title }; } },
  { name: 'learn_item_delete', mod: 'learn', d: 'Удалить тест или колоду со всем прогрессом.', p: { id: n('id') }, req: ['id'], danger: true, run: (a) => L.removeItem(a.id) },
  { name: 'learn_due', mod: 'learn', d: 'Карточки, которые ждут повторения сейчас.', p: { limit: n('сколько') }, run: (a) => { const q = L.queue({ limit: Math.min(50, a.limit || 20) }); return { stats: q.stats, cards: q.cards.map((c) => ({ id: c.id, front: c.front, back: c.back, from: c.title, status: c.status })) }; } },
  { name: 'learn_mistakes', mod: 'learn', d: 'Вопросы теста, где были ошибки в последней попытке.', p: { id: n('id теста') }, req: ['id'], run: (a) => L.mistakes(a.id) },
  { name: 'learn_settings', mod: 'learn', d: 'Настройки учёбы: новых карточек в день, цель опыта на день.', p: { newPerDay: n(''), goal: n('') }, run: (a) => (a.newPerDay != null || a.goal != null ? L.setSettings(a) : L.settings()) },

  /* ---------- файлы ---------- */
  { name: 'files_list', mod: 'files', d: 'Список файлов и папок в одной папке хранилища (путь от корня, например /Документы). Чтобы увидеть структуру глубже — files_tree, а не обход по одной папке.', p: { path: s('папка, по умолчанию /') }, run: async (a) => { const r = await F.list(a.path || '/'); return { path: r.path, items: (r.items || []).slice(0, 300).map((i) => ({ name: i.name, dir: i.dir, size: i.size, mtime: i.mtime })) }; } },
  { name: 'files_tree', mod: 'files', d: 'Дерево папок за ОДИН вызов (по умолчанию 4 уровня, только папки; files=true — и файлы). Используй, чтобы сразу найти нужную папку/подпапку.', p: { path: s('откуда, по умолчанию /'), depth: n('глубина 1–8, по умолчанию 4'), files: b('показать и файлы') },
    run: (a) => F.tree(a.path || '/', { depth: Math.max(1, Math.min(8, +a.depth || 4)), files: !!a.files, max: 600 }) },
  { name: 'files_read', mod: 'files', d: 'Прочитать текстовый файл (до 2 МБ).', p: { path: s('путь к файлу') }, req: ['path'], run: async (a) => { const r = await F.readText(a.path); return { size: r.size, text: r.text.slice(0, 100000), cut: r.text.length > 100000 }; } },
  { name: 'files_write', mod: 'files', d: 'Записать текстовый файл по полному пути: создать новый или перезаписать (перезапись — с подтверждением). Недостающие папки по пути создаются сами — не создавай их отдельно и не проверяй заранее.', p: { path: s('полный путь к файлу, например /Проекты/Сайт/index.html'), text: s('содержимое целиком') }, req: ['path', 'text'],
    danger: async (a) => { try { await F.real(a.path); return true; } catch { return false; } },
    run: async (a) => {
      const rel = String(a.path).split('/').filter(Boolean).join('/');
      try { await F.real(a.path); } catch { const r = await F.upload(textReq(a.text), '/', rel, false); return { created: r.path, size: r.size }; }
      return F.writeText(a.path, a.text);
    } },
  { name: 'files_mkdir', mod: 'files', d: 'Создать папку (можно сразу вложенную: name «Учёба/2025/Математика»). Для файла не нужна — files_write создаёт папки сам.', p: { dir: s('где, по умолчанию /'), name: s('имя или путь из нескольких папок') }, req: ['name'],
    run: async (a) => {
      const segs = String(a.name).split('/').filter(Boolean);
      if (segs.length < 2) return F.mkdir(a.dir || '/', a.name, false);
      let cur = a.dir || '/';
      for (const sname of segs) { const next = (cur === '/' ? '' : cur) + '/' + sname; try { await F.real(next); } catch { await F.mkdir(cur, sname, false); } cur = next; }
      return { path: cur };
    } },
  { name: 'files_rename', mod: 'files', d: 'Переименовать файл или папку.', p: { path: s(''), name: s('новое имя') }, req: ['path', 'name'], danger: true, run: (a) => F.rename(a.path, a.name) },
  { name: 'files_move', mod: 'files', d: 'Переместить или скопировать файлы в папку.', p: { paths: arr('пути'), dest: s('папка назначения'), copy: b('копировать вместо переноса') }, req: ['paths', 'dest'], danger: (a) => !a.copy, run: (a) => F.moveMany(a.paths, a.dest, !!a.copy) },
  { name: 'files_trash', mod: 'files', d: 'Удалить файлы в корзину.', p: { paths: arr('пути') }, req: ['paths'], danger: true, run: (a) => F.trash(a.paths) },
  { name: 'files_search', mod: 'files', d: 'Найти файлы и папки по части имени во всём хранилище за один вызов (регистр и «ё» не важны). dirs=true — только папки.', p: { q: s('часть имени'), from: s('папка, по умолчанию /'), dirs: b('только папки') }, req: ['q'], run: async (a) => (await F.search(a.from || '/', a.q, 100, { dirsOnly: !!a.dirs })) },
  { name: 'files_usage', mod: 'files', d: 'Сколько места занимают файлы и сколько свободно.', p: {}, run: () => F.usage() },
  { name: 'files_share', mod: 'files', d: 'Создать публичную ссылку на файл (на N дней).', p: { path: s(''), days: n('дней, по умолчанию 7') }, req: ['path'], danger: true, run: (a) => F.shareCreate(a.path, a.days || 7, null) },

  /* ---------- сервер и мониторинг ---------- */
  { name: 'system_status', mod: 'monitor', d: 'Состояние сервера сейчас: CPU, память, диск, сеть, аптайм, нагрузка.', p: {}, run: () => S.snapshot() },
  { name: 'system_processes', mod: 'monitor', d: 'Самые тяжёлые процессы.', p: { limit: n('сколько') }, run: (a) => S.processes(Math.min(30, a.limit || 10)) },
  { name: 'system_ports', mod: 'monitor', d: 'Открытые порты и кто их слушает.', p: {}, run: () => S.ports() },
  { name: 'system_updates', mod: 'monitor', d: 'Доступные обновления пакетов.', p: {}, run: () => S.updatesInfo() },
  { name: 'monitor_overview', mod: 'monitor', d: 'Мониторинг: сводка, проверки, инциденты, прогноз диска.', p: { range: s('1h | 24h | 7d') }, run: (a) => { const o = MON.overview(a.range || '24h'); return { ...o, series: undefined }; } },
  { name: 'monitor_alerts', mod: 'monitor', d: 'Последние оповещения и инциденты.', p: { limit: n('') }, run: (a) => MON.listAlerts(Math.min(100, a.limit || 30)) },
  { name: 'monitor_checks', mod: 'monitor', d: 'Проверки сайтов, портов, сервисов, SSL и их состояние.', p: {}, run: () => MON.listChecks() },
  { name: 'monitor_check_create', mod: 'monitor', d: 'Добавить проверку: http (url), tcp (host, port), service (systemd-имя), ssl (host), heartbeat.', p: { type: s('http | tcp | service | ssl | heartbeat'), name: s(''), url: s(''), host: s(''), port: n(''), service: s(''), interval: n('секунд') }, req: ['type', 'name'], run: (a) => MON.createCheck(a) },
  { name: 'monitor_check_run', mod: 'monitor', d: 'Проверить сейчас.', p: { id: n('id проверки') }, req: ['id'], run: (a) => MON.runCheck(a.id) },
  { name: 'monitor_mute', mod: 'monitor', d: 'Заглушить оповещение на N минут.', p: { key: s('ключ оповещения'), minutes: n('') }, req: ['key', 'minutes'], run: (a) => MON.mute(a.key, a.minutes) },
  { name: 'service_logs', mod: 'monitor', d: 'Последние строки журнала сервиса из проверок (systemd).', p: { id: n('id проверки-сервиса'), lines: n('') }, req: ['id'], run: (a) => MON.serviceLogs(a.id, Math.min(200, a.lines || 50)) },
  { name: 'service_restart', mod: 'monitor', d: 'Перезапустить сервис из проверок.', p: { id: n('id проверки-сервиса') }, req: ['id'], danger: true, run: (a) => MON.serviceRestart(a.id) },
  { name: 'shell', mod: 'monitor', d: 'Выполнить команду bash на сервере от отдельного пользователя-раннера (без root, в его домашней папке). Для диагностики, сборки, скриптов. Ограничение — 2 минуты.', p: { command: s('команда'), cwd: s('папка, по умолчанию домашняя') }, req: ['command'], danger: true,
    run: async (a) => { const r = await R.exec(['bash', '-lc', a.command], a.cwd || R.runnerHome(), { timeout: 120000, max: 200000 }); return { code: r.code, output: r.out.slice(-30000) }; } },
  { name: 'telegram_send', mod: 'monitor', d: 'Отправить сообщение себе в Telegram.', p: { text: s('текст (можно <b>, <i>, <code>)') }, req: ['text'], run: async (a) => { await tg.notify(a.text, { app: false }); return { ok: true }; } },

  /* ---------- игровые серверы и базы ---------- */
  { name: 'servers_list', mod: 'servers', d: 'Серверы (Minecraft и др.) и базы данных: состояние, порты, онлайн.', p: {}, run: () => SRV.list() },
  { name: 'servers_get', mod: 'servers', d: 'Подробно о сервере: настройки, игроки, последние строки консоли.', p: { id: n('id') }, req: ['id'], run: (a) => SRV.detail(a.id) },
  { name: 'servers_start', mod: 'servers', d: 'Запустить сервер.', p: { id: n('id') }, req: ['id'], danger: true, run: (a) => SRV.start(a.id) },
  { name: 'servers_stop', mod: 'servers', d: 'Остановить или перезапустить сервер.', p: { id: n('id'), restart: b('перезапустить') }, req: ['id'], danger: true, run: (a) => SRV.stop(a.id, { restart: !!a.restart }) },
  { name: 'servers_command', mod: 'servers', d: 'Отправить команду в консоль сервера (например say, whitelist add, op).', p: { id: n('id'), line: s('команда') }, req: ['id', 'line'], danger: true, run: (a) => SRV.command(a.id, a.line) },
  { name: 'servers_properties', mod: 'servers', d: 'Настройки server.properties.', p: { id: n('id') }, req: ['id'], run: (a) => SRV.properties(a.id) },
  { name: 'servers_set_properties', mod: 'servers', d: 'Изменить server.properties.', p: { id: n('id'), patch: { type: 'object', description: 'ключ → значение', additionalProperties: { type: 'string' } } }, req: ['id', 'patch'], danger: true, run: (a) => SRV.setProperties(a.id, a.patch) },
  { name: 'servers_plugins', mod: 'servers', d: 'Плагины и моды сервера.', p: { id: n('id') }, req: ['id'], run: (a) => SRV.plugins(a.id) },
  { name: 'servers_firewall', mod: 'servers', d: 'Открытые в файрволе порты.', p: {}, run: () => SRV.firewall() },

  /* ---------- почта ---------- */
  { name: 'mail_boxes', mod: 'mail', d: 'Почтовые домены и ящики.', p: {}, run: () => MAIL.overview() },
  { name: 'mail_list', mod: 'mail', d: 'Письма в папке ящика (по умолчанию первый свой ящик, INBOX). Поиск, только непрочитанные.', p: { box: n('id ящика'), folder: s('INBOX, Sent, Junk…'), q: s('поиск'), unread: b('только непрочитанные'), page: n('') }, run: async (a, ctx) => WM.messages(ownBox(a.box, ctx), { folder: a.folder || 'INBOX', q: a.q || '', unread: !!a.unread, page: a.page || 1, size: 30 }) },
  { name: 'mail_read', mod: 'mail', d: 'Прочитать письмо (текст, от кого, вложения).', p: { box: n('id ящика'), folder: s(''), uid: n('uid письма') }, req: ['uid'], run: async (a, ctx) => { const m = await WM.message(ownBox(a.box, ctx), a.folder || 'INBOX', a.uid); return { ...m, html: undefined, text: String(m.text || '').slice(0, 30000) }; } },
  { name: 'mail_send', mod: 'mail', d: 'Отправить письмо со своего ящика.', p: { box: n('id ящика'), to: s('кому, через запятую'), cc: s(''), subject: s('тема'), text: s('текст'), inReplyTo: s('Message-ID письма, на которое отвечаем') }, req: ['to', 'subject', 'text'], danger: true,
    run: async (a, ctx) => WM.send(ownBox(a.box, ctx), { to: a.to, cc: a.cc, subject: a.subject, text: a.text, inReplyTo: a.inReplyTo }) },
  { name: 'mail_draft', mod: 'mail', d: 'Сохранить черновик письма (не отправляя).', p: { box: n('id ящика'), to: s(''), subject: s(''), text: s('') }, req: ['subject', 'text'], run: async (a, ctx) => WM.saveDraft(ownBox(a.box, ctx), { to: a.to || '', subject: a.subject, text: a.text }) },
  { name: 'mail_mark', mod: 'mail', d: 'Отметить письма прочитанными/непрочитанными или важными.', p: { box: n(''), folder: s(''), uids: arr('uid', { type: 'integer' }), seen: b('прочитано'), flagged: b('важное') }, req: ['uids'], run: async (a, ctx) => WM.flags(ownBox(a.box, ctx), a.folder || 'INBOX', { uids: a.uids, ...(a.seen != null ? { seen: a.seen } : {}), ...(a.flagged != null ? { flagged: a.flagged } : {}) }) },
  { name: 'mail_delete', mod: 'mail', d: 'Удалить письма (в корзину).', p: { box: n(''), folder: s(''), uids: arr('uid', { type: 'integer' }) }, req: ['uids'], danger: true, run: async (a, ctx) => WM.remove(ownBox(a.box, ctx), a.folder || 'INBOX', { uids: a.uids }) },

  /* ---------- VPN ---------- */
  { name: 'vpn_overview', mod: 'vpn', d: 'VPN: устройства, трафик, лимиты, сроки, состояние Xray.', p: {}, run: async () => { const o = await VPN.overview(''); return o; } },
  { name: 'vpn_stats', mod: 'vpn', d: 'Трафик VPN за период.', p: { range: s('24h | 7d | 30d') }, run: (a) => VPN.stats({ range: a.range || '24h' }) },
  { name: 'vpn_device_add', mod: 'vpn', d: 'Добавить устройство в VPN (выдаст ссылку для подключения).', p: { name: s('название устройства') }, req: ['name'], danger: true, run: (a, ctx) => VPN.addDevice(ctx.userId, { name: a.name }) },
  { name: 'vpn_device_remove', mod: 'vpn', d: 'Удалить устройство из VPN.', p: { id: n('id устройства') }, req: ['id'], danger: true, run: (a) => VPN.removeDevice(a.id) },
  /* ---------- память ИИ и уборка контекста (сам ИИ решает, что помнить и когда сжимать) ---------- */
  { name: 'memory_list', mod: 'memory', d: 'Долгая память: все запомненные факты о владельце, его проектах и предпочтениях (видны всем моделям и чатам).', p: {}, run: () => db.prepare('SELECT id, text, updated FROM ai_memory ORDER BY id').all() },
  { name: 'memory_save', mod: 'memory', d: 'Запомнить надолго устойчивый факт (предпочтение, проект, договорённость, данные о сервере). Одна мысль — один факт. С id — обновить существующий. Не храни пароли и ключи.', p: { text: s('факт одним-двумя предложениями'), id: n('id для обновления') }, req: ['text'],
    run: (a, ctx) => {
      const t = String(a.text || '').trim().slice(0, 1000), now = Date.now();
      if (!t) throw new Error('Пустой факт');
      if (/(sk-[\w-]{10,}|-----BEGIN|password\s*[:=])/i.test(t)) throw new Error('Секреты в память не сохраняю — для них есть «Пароли»');
      if (a.id) { const r = db.prepare('UPDATE ai_memory SET text = ?, updated = ? WHERE id = ?').run(t, now, a.id); if (!r.changes) throw new Error('Нет факта ' + a.id); return { id: a.id, text: t }; }
      if (db.prepare('SELECT COUNT(*) n FROM ai_memory').get().n >= 300) throw new Error('Память заполнена (300 фактов) — удали или объедини старые');
      return { id: db.prepare('INSERT INTO ai_memory (text, chat_id, created, updated) VALUES (?, ?, ?, ?)').run(t, ctx.chatId || null, now, now).lastInsertRowid, text: t };
    } },
  { name: 'memory_delete', mod: 'memory', d: 'Забыть факт из долгой памяти (устарел, неверен, владелец попросил забыть).', p: { id: n('id факта') }, req: ['id'], run: (a) => ({ ok: !!db.prepare('DELETE FROM ai_memory WHERE id = ?').run(a.id).changes }) },
  { name: 'chat_compact', mod: 'memory', d: 'Убрать «шум» из контекста этого чата: старая часть разговора заменится твоей сводкой (сами сообщения остаются в истории у владельца, модели уходит только сводка). Вызывай, когда разговор стал длинным или сменилась тема. Сводка должна сохранить всё важное: цели, решения, факты, id созданных объектов, незаконченные дела.', p: { summary: s('полная сводка всего, что было до последних сообщений (заменит прежнюю сводку — включи и её важное)'), keep: n('сколько последних реплик владельца оставить целиком, по умолчанию 3') }, req: ['summary'],
    run: (a, ctx) => {
      if (!ctx.chatId) throw new Error('Только внутри чата');
      const keep = Math.max(1, Math.min(20, a.keep || 3));
      const users = db.prepare("SELECT id FROM ai_messages WHERE chat_id = ? AND role = 'user' ORDER BY id DESC LIMIT ?").all(ctx.chatId, keep);
      if (users.length < keep) throw new Error('Разговор ещё короткий — сжимать нечего');
      const upto = users[users.length - 1].id, sum = String(a.summary || '').trim().slice(0, 30000);
      if (sum.length < 20) throw new Error('Сводка слишком короткая');
      db.prepare('UPDATE ai_chats SET memory = ?, memory_upto = ? WHERE id = ?').run(sum, upto, ctx.chatId);
      return { ok: true, note: 'Со следующего шага модели уходит сводка + последние ' + keep + ' реплик. Вся переписка сохранена у владельца.' };
    } },
];
// пустой поток для создания нового файла через upload
import { Readable } from 'node:stream';
function textReq(text) { const r = Readable.from([Buffer.from(text)]); r.headers = { 'content-length': String(Buffer.byteLength(text)) }; return r; }

export const MODULES = { memory: 'Память и уборка контекста', notes: 'Заметки', tasks: 'Задачи', learn: 'Учёба', files: 'Файлы', monitor: 'Сервер и мониторинг', servers: 'Серверы', mail: 'Почта', vpn: 'VPN' };
export const byName = new Map(TOOLS.map((t) => [t.name, t]));
for (const t of TOOLS) t.params = { type: 'object', properties: t.p, ...(t.req ? { required: t.req } : {}) };
export async function isDanger(t, args) { return typeof t.danger === 'function' ? !!(await t.danger(args)) : !!t.danger; }
export function catalog() { return TOOLS.map((t) => ({ name: t.name, mod: t.mod, description: t.d, danger: !!t.danger })); }
