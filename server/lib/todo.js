// Задачи (раздел «Задачи»; tasks.js — это сборка кода): проекты, канбан (сделать · в работе · готово), сроки и время,
// приоритеты, теги, чек-листы, повторы, напоминания и утренний список в Telegram, связи [[заметка]] — как в «Заметках».
// Быстрый ввод понимает русский: «Позвонить маме завтра в 18:00 !1 #дом @Семья», «каждый понедельник», «25 декабря».
import { db, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { getMonitorSettings, inQuiet } from './monitor.js';
import { notify, telegramReady, tg } from './telegram.js';
import { linksOf, keyOf } from './notes.js';

export const STATUSES = ['todo', 'doing', 'done'];
export const REPEATS = ['daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
const MAX_BODY = 100 << 10, DONE_DAYS = 14;
const DIGEST = { on: true, at: '08:30' };

/* ---------- даты: всё в поясе из настроек мониторинга ---------- */
export const tz = () => { try { return getMonitorSettings().tz; } catch { return 'UTC'; } };
function parts(ts = Date.now(), zone = tz()) {
  const o = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ts)).forEach((p) => { o[p.type] = p.value; });
  return { day: o.year + '-' + o.month + '-' + o.day, hm: o.hour + ':' + o.minute };
}
export const today = (ts) => parts(ts).day;
const D = (s) => new Date(s + 'T12:00:00Z');
const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const wd = (s) => D(s).getUTCDay(); // 0 — воскресенье
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/, HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const validDay = (s) => typeof s === 'string' && DAY_RE.test(s) && iso(D(s)) === s;
function addMonths(s, n, dom) {
  const d = D(s), y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(dom || d.getUTCDate(), last), 12)));
}
/** день + ЧЧ:ММ в поясе → метка времени (с учётом перехода на летнее время) */
export function zonedTs(day, hm, zone = tz()) {
  const [y, mo, d] = day.split('-').map(Number), [hh, mm] = hm.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, hh, mm);
  let ts = want;
  for (let i = 0; i < 3; i++) {
    const p = parts(ts, zone), [py, pm, pd] = p.day.split('-').map(Number), [ph, pmin] = p.hm.split(':').map(Number);
    ts += want - Date.UTC(py, pm - 1, pd, ph, pmin);
  }
  return ts;
}
/** следующий срок повторяющейся задачи — строго позже сегодняшнего дня */
export function nextDue(due, repeat, now = today()) {
  const dom = +due.slice(8, 10);
  let k = 0;
  const step = (s) => {
    switch (repeat) {
      case 'daily': return addDays(s, 1);
      case 'weekdays': { let x = addDays(s, 1); while (wd(x) === 0 || wd(x) === 6) x = addDays(x, 1); return x; }
      case 'weekly': return addDays(s, 7);
      // месяцы считаем от исходной даты: 31 января → 28 февраля → 31 марта
      case 'monthly': return addMonths(due, ++k, dom);
      case 'yearly': return addMonths(due, 12 * ++k, dom);
      default: return s;
    }
  };
  let x = step(due);
  for (let i = 0; x <= now && i < 5000; i++) x = step(x);
  return x;
}

/* ---------- быстрый ввод ---------- */
const L = '[\\p{L}\\p{N}_]';
const W = (re) => new RegExp('(?<!' + L + ')(?:' + re + ')(?!' + L + ')', 'iu');
const WEEKDAYS = [['воскресенье', 'вс'], ['понедельник', 'пн'], ['вторник', 'вт'], ['сред[ау]', 'ср'], ['четверг', 'чт'], ['пятниц[ау]', 'пт'], ['суббот[ау]', 'сб']];
const WD_ANY = WEEKDAYS.map(([a, b]) => a + '|' + b).join('|');
const wdIndex = (w) => WEEKDAYS.findIndex(([a, b]) => new RegExp('^(?:' + a + '|' + b + ')$', 'iu').test(w));
const MONTHS = ['январ[ья]', 'феврал[ья]', 'марта?', 'апрел[ья]', 'ма[йя]', 'июн[ья]', 'июл[ья]', 'августа?', 'сентябр[ья]', 'октябр[ья]', 'ноябр[ья]', 'декабр[ья]'];
const monthIndex = (w) => MONTHS.findIndex((m) => new RegExp('^' + m + '$', 'iu').test(w));
/** ближайший такой день недели — после сегодняшнего («в пятницу», сказанное в пятницу, — это следующая) */
const nextWd = (from, i) => { let x = addDays(from, 1); while (wd(x) !== i) x = addDays(x, 1); return x; };

/**
 * «Купить молоко завтра в 18:00 !1 #дом @Семья» → { title: 'Купить молоко', due, at, priority: 3, tags: ['дом'], project: 'Семья' }.
 * found — распознанные куски (для подсказок под полем ввода).
 */
export function parse(text, now = today(), nowTs = Date.now()) {
  let s = ' ' + String(text || '').replace(/\s+/g, ' ') + ' ';
  const r = { due: null, at: null, priority: 0, tags: [], project: null, repeat: null, found: [] };
  const take = (re, fn) => {
    const m = re.exec(s);
    if (!m || fn(m) === false) return false;
    r.found.push(m[0].trim());
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return true;
  };

  // повтор: «каждый день», «по будням», «каждую неделю», «каждый понедельник», «ежемесячно»
  take(W('каждый\\s+день|ежедневно'), () => { r.repeat = 'daily'; });
  r.repeat || take(W('по\\s+будням|каждый\\s+будний\\s+день'), () => { r.repeat = 'weekdays'; });
  r.repeat || take(W('кажд(?:ый|ую|ое)\\s+(' + WD_ANY + ')'), (m) => { r.repeat = 'weekly'; r.due = nextWd(addDays(now, -1), wdIndex(m[1])); });
  r.repeat || take(W('каждую\\s+неделю|еженедельно'), () => { r.repeat = 'weekly'; });
  r.repeat || take(W('каждый\\s+месяц|ежемесячно'), () => { r.repeat = 'monthly'; });
  r.repeat || take(W('каждый\\s+год|ежегодно'), () => { r.repeat = 'yearly'; });

  // дата
  r.due || take(W('послезавтра'), () => { r.due = addDays(now, 2); });
  r.due || take(W('завтра'), () => { r.due = addDays(now, 1); });
  r.due || take(W('сегодня'), () => { r.due = now; });
  r.due || take(W('через\\s+(\\d{1,3}|один|одну|два|две|три|неделю|месяц)(?:\\s+(дн[яей]|день|недел[юиь]|месяц(?:а|ев)?))?'), (m) => {
    const w = m[1].toLowerCase(), words = { один: 1, одну: 1, два: 2, две: 2, три: 3 };
    let n = /^\d+$/.test(w) ? +w : words[w], unit = (m[2] || '').toLowerCase();
    if (w === 'неделю') { n = 1; unit = 'неделя'; } else if (w === 'месяц') { n = 1; unit = 'месяц'; }
    if (!n || !unit) return false;
    r.due = unit.startsWith('нед') ? addDays(now, 7 * n) : unit.startsWith('мес') ? addMonths(now, n) : addDays(now, n);
  });
  r.due || take(W('на\\s+выходных'), () => { r.due = wd(now) === 6 ? now : nextWd(now, 6); });
  r.due || take(W('на\\s+следующей\\s+неделе'), () => { r.due = nextWd(now, 1); });
  r.due || take(W('(\\d{1,2})\\s+(' + MONTHS.join('|') + ')(?:\\s+(\\d{4}))?'), (m) => {
    const y = m[3] ? +m[3] : +now.slice(0, 4), mo = monthIndex(m[2]);
    let d = iso(new Date(Date.UTC(y, mo, +m[1], 12)));
    if (+d.slice(8, 10) !== +m[1]) return false;
    if (!m[3] && d < now) d = iso(new Date(Date.UTC(y + 1, mo, +m[1], 12)));
    r.due = d;
  });
  r.due || take(W('(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{4}|\\d{2}))?'), (m) => {
    let y = m[3] ? +m[3] : +now.slice(0, 4); if (y < 100) y += 2000;
    if (+m[2] < 1 || +m[2] > 12) return false;
    let d = iso(new Date(Date.UTC(y, +m[2] - 1, +m[1], 12)));
    if (+d.slice(8, 10) !== +m[1]) return false;
    if (!m[3] && d < now) d = iso(new Date(Date.UTC(y + 1, +m[2] - 1, +m[1], 12)));
    r.due = d;
  });
  // «в пятницу», «во вт» или просто «пятница» (сокращения — только с «в»: «ср» бывает и не днём недели)
  const WD_FULL = WEEKDAYS.map(([x]) => x).join('|');
  r.due || take(W('(?:в|во)\\s+(' + WD_ANY + ')|(' + WD_FULL + ')'), (m) => { r.due = nextWd(now, wdIndex(m[1] || m[2])); });

  // время: «в 18:00», «18:30», «к 9:00», «в 7 вечера», «в 9 утра»
  take(W('(?:(?:в|к)\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)'), (m) => { r.at = m[1].padStart(2, '0') + ':' + m[2]; });
  r.at || take(W('(?:в|к)\\s+(\\d{1,2})\\s+(утра|дня|вечера|ночи)'), (m) => {
    let h = +m[1]; const p = m[2].toLowerCase();
    if (h < 1 || h > 12) return false;
    if ((p === 'дня' || p === 'вечера') && h < 12) h += 12;
    if (p === 'ночи' && h === 12) h = 0;
    r.at = String(h).padStart(2, '0') + ':00';
  });

  // приоритет: !1 (высокий) … !3 (низкий), или !!! / !!
  take(/(?<!\S)!([1-3])(?!\S)/u, (m) => { r.priority = 4 - +m[1]; });
  r.priority || take(/(?<!\S)(!!!?)(?!\S)/u, (m) => { r.priority = m[1].length === 3 ? 3 : 2; });

  // @Проект (подчёркивание — пробел: @Рабочие_дела) и #теги
  take(/(?<!\S)@([\p{L}\p{N}_\-.]{1,60})(?!\S)/u, (m) => { r.project = m[1].replace(/_/g, ' '); });
  const TAG = /(?<!\S)#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)(?!\S)/gu;
  for (const m of s.matchAll(TAG)) {
    const t = m[1].replace(/[/-]+$/, '').toLowerCase();
    if (t && !/^\d+$/.test(t) && !r.tags.includes(t)) { r.tags.push(t); r.found.push('#' + t); }
  }
  s = s.replace(TAG, (all, t) => (/^\d+$/.test(t) ? all : ' '));

  if (r.repeat && !r.due) r.due = r.repeat === 'weekdays' && (wd(now) === 0 || wd(now) === 6) ? nextDue(now, 'weekdays', now) : now;
  // повтор со временем, которое сегодня уже прошло, — со следующего раза
  if (r.repeat && r.at && r.due === now && zonedTs(now, r.at) <= nowTs) r.due = nextDue(now, r.repeat, now);
  // «в 18:00» без дня: сегодня, а если уже прошло — завтра
  if (r.at && !r.due) r.due = zonedTs(now, r.at) > nowTs ? now : addDays(now, 1);
  r.title = s.replace(/\s+/g, ' ').replace(/^[\s,;:—-]+|[\s,;:—-]+$/g, '').trim();
  return r;
}

/* ---------- проверки ---------- */
const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
function cleanTitle(v) {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!t) fail(400, 'Напиши, что сделать', 'title');
  if (t.length > 300) fail(400, 'Задача — не длиннее 300 символов (подробности — в описание)', 'title');
  return t;
}
function cleanChecklist(v) {
  if (!Array.isArray(v)) fail(400, 'Чек-лист — список пунктов', 'checklist');
  if (v.length > 100) fail(400, 'В чек-листе — не больше 100 пунктов', 'checklist');
  return v.map((x) => ({ t: String((x && x.t) || '').replace(/\s+/g, ' ').trim().slice(0, 300), done: !!(x && x.done) })).filter((x) => x.t);
}
function cleanTags(v) {
  if (!Array.isArray(v)) fail(400, 'Теги — список', 'tags');
  return [...new Set(v.map((t) => String(t).replace(/^#/, '').trim().toLowerCase()).filter((t) => /^[\p{L}\p{N}_][\p{L}\p{N}_\-/]{0,59}$/u.test(t)))].slice(0, 20);
}

/* ---------- проекты ---------- */
export const COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#64748b'];
const projectRow = (id) => db.prepare('SELECT * FROM task_projects WHERE id = ?').get(+id);
const projectView = (p) => ({ id: p.id, name: p.name, color: p.color, sort: p.sort, archived: !!p.archived });
export const projects = () => db.prepare('SELECT * FROM task_projects ORDER BY archived, sort, id').all().map(projectView);
function cleanName(v) {
  const n = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!n) fail(400, 'Назови проект', 'name');
  if (n.length > 60) fail(400, 'Название проекта — не длиннее 60 символов', 'name');
  return n;
}
// lower() в SQLite не знает кириллицы — сравниваем в JS (проектов немного)
const byName = (name) => { const k = String(name).trim().toLowerCase(); return db.prepare('SELECT * FROM task_projects').all().find((p) => p.name.toLowerCase() === k); };
export function addProject(b = {}) {
  const name = cleanName(b.name);
  if (byName(name)) fail(409, 'Проект «' + name + '» уже есть', 'name');
  const n = db.prepare('SELECT COUNT(*) n, MAX(sort) s FROM task_projects').get();
  const color = COLORS.includes(b.color) ? b.color : COLORS[n.n % COLORS.length];
  const id = db.prepare('INSERT INTO task_projects (name, color, sort, created) VALUES (?, ?, ?, ?)').run(name, color, (n.s || 0) + 1, Date.now()).lastInsertRowid;
  return projectView(projectRow(id));
}
export function updateProject(id, b = {}) {
  const p = projectRow(id);
  if (!p) fail(404, 'Проект не найден');
  if (b.name !== undefined) {
    const name = cleanName(b.name), other = byName(name);
    if (other && other.id !== p.id) fail(409, 'Проект «' + name + '» уже есть', 'name');
    db.prepare('UPDATE task_projects SET name = ? WHERE id = ?').run(name, p.id);
  }
  if (b.color !== undefined) { if (!COLORS.includes(b.color)) fail(400, 'Нет такого цвета', 'color'); db.prepare('UPDATE task_projects SET color = ? WHERE id = ?').run(b.color, p.id); }
  if (b.archived !== undefined) db.prepare('UPDATE task_projects SET archived = ? WHERE id = ?').run(b.archived ? 1 : 0, p.id);
  if (b.sort !== undefined && Number.isFinite(+b.sort)) db.prepare('UPDATE task_projects SET sort = ? WHERE id = ?').run(+b.sort, p.id);
  return projectView(projectRow(p.id));
}
/** удалить проект: задачи — во «Входящие» (по умолчанию) или вместе с проектом */
export function removeProject(id, { tasks = 'keep' } = {}) {
  const p = projectRow(id);
  if (!p) fail(404, 'Проект не найден');
  db.exec('BEGIN');
  try {
    if (tasks === 'delete') db.prepare('DELETE FROM tasks WHERE project_id = ?').run(p.id);
    else db.prepare('UPDATE tasks SET project_id = NULL WHERE project_id = ?').run(p.id);
    db.prepare('DELETE FROM task_projects WHERE id = ?').run(p.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}

/* ---------- задачи ---------- */
const row = (id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(+id);
function need(id) { const t = row(id); if (!t) fail(404, 'Задачи нет — возможно, её уже удалили'); return t; }
export function view(t) {
  return {
    id: t.id, title: t.title, body: t.body, status: t.status, priority: t.priority, project: t.project_id, due: t.due, at: t.at,
    repeat: t.repeat, notify: !!t.notify, remind: t.remind, tags: json(t.tags, []), links: json(t.links, []), checklist: json(t.checklist, []),
    sort: t.sort, created: t.created, updated: t.updated, done: t.done_at, count: t.done_count,
  };
}
/** когда напомнить: в срок со временем; без времени — не напоминаем (для этого есть утренний список) */
const remindAt = (t) => (t.notify && t.due && t.at && t.status !== 'done' ? zonedTs(t.due, t.at) : null);
const linkKeys = (body) => [...linksOf(body).keys()].slice(0, 50);

/** разбор полей для создания и правки; t — прежняя задача */
function fields(b, t = {}) {
  const f = {};
  if (b.title !== undefined) f.title = cleanTitle(b.title);
  if (b.body !== undefined) {
    f.body = String(b.body ?? '');
    if (f.body.length > MAX_BODY) fail(400, 'Описание — не больше 100 КБ (длинное лучше держать в заметке)', 'body');
    f.links = JSON.stringify(linkKeys(f.body));
  }
  if (b.status !== undefined) { if (!STATUSES.includes(b.status)) fail(400, 'Неверный статус', 'status'); f.status = b.status; }
  if (b.priority !== undefined) { const p = +b.priority; if (!Number.isInteger(p) || p < 0 || p > 3) fail(400, 'Приоритет — от 0 до 3', 'priority'); f.priority = p; }
  if (b.due !== undefined) { if (b.due !== null && b.due !== '' && !validDay(b.due)) fail(400, 'Дата — ГГГГ-ММ-ДД', 'due'); f.due = b.due || null; }
  if (b.at !== undefined) { if (b.at !== null && b.at !== '' && !HM_RE.test(b.at)) fail(400, 'Время — ЧЧ:ММ', 'at'); f.at = b.at || null; }
  if (b.repeat !== undefined) { if (b.repeat !== null && b.repeat !== '' && !REPEATS.includes(b.repeat)) fail(400, 'Неверный повтор', 'repeat'); f.repeat = b.repeat || null; }
  if (b.notify !== undefined) f.notify = b.notify ? 1 : 0;
  if (b.tags !== undefined) f.tags = JSON.stringify(cleanTags(b.tags));
  if (b.checklist !== undefined) f.checklist = JSON.stringify(cleanChecklist(b.checklist));
  if (b.sort !== undefined) { if (!Number.isFinite(+b.sort)) fail(400, 'Неверный порядок', 'sort'); f.sort = +b.sort; }
  if (b.project !== undefined) {
    if (b.project === null || b.project === '' || b.project === 0) f.project_id = null;
    else if (typeof b.project === 'string' && !/^\d+$/.test(b.project)) { const p = byName(b.project); f.project_id = p ? p.id : addProject({ name: b.project }).id; }
    else { if (!projectRow(b.project)) fail(400, 'Нет такого проекта', 'project'); f.project_id = +b.project; }
  }
  const due = f.due !== undefined ? f.due : t.due, at = f.at !== undefined ? f.at : t.at, rep = f.repeat !== undefined ? f.repeat : t.repeat;
  if (at && !due) fail(400, 'Время без дня не бывает — выбери день', 'due');
  if (rep && !due) fail(400, 'Повтор считается от даты — выбери день', 'due');
  return f;
}
const topSort = (status) => (db.prepare('SELECT MIN(sort) s FROM tasks WHERE status = ?').get(status).s ?? 1) - 1;

/**
 * Новая задача. quick: true — title разбирается как быстрый ввод (дата, время, !приоритет, #теги, @проект),
 * явные поля в b важнее распознанного.
 */
export function create(b = {}, { quick = false } = {}) {
  let src = { ...b };
  if (quick) {
    const p = parse(b.title);
    if (!p.title) fail(400, 'Напиши, что сделать — кроме даты и тегов', 'title');
    src = { ...b, title: p.title };
    for (const k of ['due', 'at', 'repeat']) if (b[k] === undefined && p[k]) src[k] = p[k];
    if (b.priority === undefined && p.priority) src.priority = p.priority;
    if (b.tags === undefined && p.tags.length) src.tags = p.tags;
    if (b.project === undefined && p.project) src.project = p.project;
  }
  if (src.title === undefined) fail(400, 'Напиши, что сделать', 'title');
  const f = fields(src);
  const now = Date.now();
  const t = { status: 'todo', priority: 0, body: '', links: '[]', tags: '[]', checklist: '[]', notify: 1, project_id: null, due: null, at: null, repeat: null, ...f };
  if (t.sort === undefined) t.sort = topSort(t.status);
  t.remind = remindAt(t);
  const id = db.prepare(`INSERT INTO tasks (project_id, title, body, status, priority, due, at, repeat, notify, remind, tags, links, checklist, sort, created, updated, done_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(t.project_id, t.title, t.body, t.status, t.priority, t.due, t.at, t.repeat, t.notify, t.remind, t.tags, t.links, t.checklist, t.sort, now, now, t.status === 'done' ? now : null).lastInsertRowid;
  return view(row(id));
}

/** правка. Повторяющаяся задача, отмеченная «готово», не закрывается, а переезжает на следующий срок (next) */
export function update(id, b = {}) {
  const t = need(id);
  const f = fields(b, t);
  const now = Date.now();
  let next = null;
  if (f.status === 'done' && t.status !== 'done') {
    const rep = f.repeat !== undefined ? f.repeat : t.repeat, due = f.due !== undefined ? f.due : t.due;
    f.done_at = now;
    f.done_count = (t.done_count || 0) + 1;
    if (rep && due) {
      next = f.due = nextDue(due, rep);
      f.status = 'todo';
      f.checklist = JSON.stringify(json(f.checklist ?? t.checklist, []).map((x) => ({ ...x, done: false })));
    }
  } else if (f.status && f.status !== 'done') f.done_at = null;
  const merged = { ...t, ...f };
  // напоминание пересчитываем, если поменялись срок, статус или «напомнить»; иначе (например, отложено) — не трогаем
  if (next || ['due', 'at', 'status', 'notify'].some((k) => f[k] !== undefined && f[k] !== t[k])) { f.remind = remindAt(merged); f.reminded = 0; }
  f.updated = now;
  const keys = Object.keys(f);
  db.prepare('UPDATE tasks SET ' + keys.map((k) => k + ' = ?').join(', ') + ' WHERE id = ?').run(...keys.map((k) => f[k]), t.id);
  return { ...view(row(t.id)), next };
}
export const done = (id) => update(id, { status: 'done' });
export function remove(id) { need(id); db.prepare('DELETE FROM tasks WHERE id = ?').run(+id); return { ok: true }; }
/** отложить напоминание: на N минут или «tomorrow» — завтра в то же время (без времени — в 09:00) */
export function snooze(id, what) {
  const t = need(id);
  if (t.status === 'done') fail(400, 'Задача уже выполнена');
  if (what === 'tomorrow') {
    const day = addDays(today(), 1), at = t.at || '09:00';
    db.prepare('UPDATE tasks SET due = ?, at = ?, remind = ?, reminded = 0, notify = 1, updated = ? WHERE id = ?').run(day, at, zonedTs(day, at), Date.now(), t.id);
  } else {
    const min = Math.max(1, Math.min(7 * 24 * 60, Math.round(+what) || 0));
    db.prepare('UPDATE tasks SET remind = ?, reminded = 0, notify = 1, updated = ? WHERE id = ?').run(Date.now() + min * 60e3, Date.now(), t.id);
  }
  return view(row(t.id));
}

/** всё для экрана: открытые задачи, выполненные за 2 недели, проекты, «сегодня» в поясе сервера */
export function list({ doneBefore = null, limit = 200 } = {}) {
  if (doneBefore) {
    return { tasks: db.prepare("SELECT * FROM tasks WHERE status = 'done' AND done_at < ? ORDER BY done_at DESC LIMIT ?").all(+doneBefore, Math.min(500, +limit || 200)).map(view) };
  }
  const since = Date.now() - DONE_DAYS * 864e5;
  const open = db.prepare("SELECT * FROM tasks WHERE status != 'done' ORDER BY sort, id").all();
  const fin = db.prepare("SELECT * FROM tasks WHERE status = 'done' AND done_at >= ? ORDER BY done_at DESC LIMIT 500").all(since);
  const older = db.prepare("SELECT COUNT(*) n FROM tasks WHERE status = 'done' AND (done_at < ? OR done_at IS NULL)").get(since).n;
  return { tasks: [...open, ...fin].map(view), projects: projects(), today: today(), tz: tz(), olderDone: older, digest: digestSettings(), telegram: telegramReady() };
}
export const get = (id) => view(need(id));
/** задачи, которые ссылаются на заметку [[…]] — показываются в «Заметках» */
export function linkedTo(title) {
  return db.prepare("SELECT t.* FROM tasks t, json_each(t.links) j WHERE j.value = ? ORDER BY t.status = 'done', t.sort").all(keyOf(title))
    .map((t) => ({ id: t.id, title: t.title, status: t.status, due: t.due, at: t.at, priority: t.priority }));
}
/** заметку переименовали: ссылки [[Старое]] в описаниях задач чинятся так же, как в заметках */
export function relinkNote(fromTitle, toTitle) {
  const from = keyOf(fromTitle);
  if (from === keyOf(toTitle)) return 0;
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('\\[\\[\\s*' + esc(String(fromTitle).trim()).replace(/ +/g, '\\s+') + '\\s*(#[^[\\]|\\n]*)?(\\|[^[\\]\\n]*)?\\]\\]', 'giu');
  let n = 0;
  for (const t of db.prepare('SELECT t.* FROM tasks t, json_each(t.links) j WHERE j.value = ?').all(from)) {
    const body = t.body.replace(re, (_, h = '', a = '') => '[[' + toTitle + h + a + ']]');
    if (body !== t.body) { db.prepare('UPDATE tasks SET body = ?, links = ? WHERE id = ?').run(body, JSON.stringify(linkKeys(body)), t.id); n++; }
  }
  return n;
}

/* ---------- Telegram: напоминания и утренний список ---------- */
const appUrl = (hash) => (config.domain ? 'https://' + config.domain + '/' + hash : null);
const esc = tg.esc;
const PRI = ['', '🔵 ', '🟠 ', '🔴 '];
export const human = (day, now = today()) => {
  if (!day) return '';
  if (day === now) return 'сегодня';
  if (day === addDays(now, 1)) return 'завтра';
  if (day === addDays(now, -1)) return 'вчера';
  return D(day).toLocaleDateString('ru-RU', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
};
export const reminderButtons = (id) => [[{ text: '✅ Готово', data: 'td:' + id }], [{ text: '+15 мин', data: 'ts:' + id + ':15' }, { text: '+1 час', data: 'ts:' + id + ':60' }, { text: 'Завтра', data: 'ts:' + id + ':t' }]];
export function line(t, now = today()) {
  const v = Array.isArray(t.tags) ? t : view(t);
  const p = v.project && projectRow(v.project);
  const when = [v.due && v.due < now ? '⚠️ ' + human(v.due, now) : v.due && v.due !== now ? human(v.due, now) : '', v.at || ''].filter(Boolean).join(' ');
  return PRI[v.priority] + esc(v.title) + (when ? ' · ' + esc(when) : '') + (p ? ' · ' + esc(p.name) : '') + (v.repeat ? ' 🔁' : '');
}
/** на сегодня: просроченные и сегодняшние, важные — выше */
export function dueToday(now = today()) {
  return db.prepare("SELECT * FROM tasks WHERE status != 'done' AND due IS NOT NULL AND due <= ? ORDER BY due < ? DESC, priority DESC, at IS NULL, at, sort").all(now, now);
}
export function todayText() {
  const now = today(), list = dueToday(now);
  const doing = db.prepare("SELECT * FROM tasks WHERE status = 'doing' AND (due IS NULL OR due > ?) ORDER BY sort LIMIT 10").all(now);
  if (!list.length && !doing.length) return { text: '✅ На сегодня задач нет', list };
  const lines = ['📋 <b>Задачи на ' + esc(D(now).toLocaleDateString('ru-RU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })) + '</b>', ''];
  list.slice(0, 30).forEach((t) => lines.push('• ' + line(t, now)));
  if (list.length > 30) lines.push('…и ещё ' + (list.length - 30));
  if (doing.length) lines.push('', '<b>В работе</b>', ...doing.map((t) => '• ' + line(t, now)));
  return { text: lines.join('\n'), list };
}
export const todayButtons = (list) => [
  ...list.slice(0, 8).map((t) => [{ text: '✅ ' + t.title.slice(0, 40), data: 'td:' + t.id }]),
  [{ text: '🔄 Обновить', data: 'cmd:tasks' }, ...(appUrl('#/m/tasks') ? [{ text: 'Открыть задачи', url: appUrl('#/m/tasks') }] : [])],
];

export function digestSettings() { const d = getSetting('tasks.digest', null); return { ...DIGEST, ...(d && typeof d === 'object' ? d : {}) }; }
export function setDigest(b = {}) {
  const d = digestSettings();
  if (b.on !== undefined) d.on = !!b.on;
  if (b.at !== undefined) {
    if (!HM_RE.test(b.at)) fail(400, 'Время — ЧЧ:ММ', 'at');
    // новое время — сегодняшний список снова «взведён»
    if (b.at !== d.at) setSetting('tasks.lastDigest', '');
    d.at = b.at;
  }
  setSetting('tasks.digest', d);
  return d;
}

let ticking = false;
/** раз в 20 секунд: пришло время — напоминаем; утром — список на день */
export async function tick(now = Date.now()) {
  if (ticking) return; // напоминания идут и в уведомления Workspace, и в Telegram (если подключён)
  ticking = true;
  try {
    const due = db.prepare("SELECT * FROM tasks WHERE status != 'done' AND notify = 1 AND remind IS NOT NULL AND remind <= ? AND reminded = 0 ORDER BY remind LIMIT 20").all(now);
    for (const t of due) {
      db.prepare('UPDATE tasks SET reminded = 1 WHERE id = ?').run(t.id);
      // пропущенное больше чем на сутки (сервер был выключен) не шлём — задача и так в утреннем списке
      if (now - t.remind > 864e5) continue;
      const v = view(t), p = v.project && projectRow(v.project);
      const checks = v.checklist.length ? '\n☑️ ' + v.checklist.filter((x) => x.done).length + ' из ' + v.checklist.length : '';
      await notify('⏰ <b>' + esc(t.title) + '</b>' + (t.at ? ' · ' + t.at : '') + (p ? '\n📁 ' + esc(p.name) : '') + checks, { buttons: reminderButtons(t.id), silent: inQuiet(), mod: 'tasks', level: 'warn', url: '#/m/tasks' });
    }
    const d = digestSettings(), p = parts(now);
    if (d.on && p.hm >= d.at && getSetting('tasks.lastDigest', '') !== p.day) {
      const [h1, m1] = p.hm.split(':').map(Number), [h2, m2] = d.at.split(':').map(Number);
      // «утро» не шлём в обед (сервер был выключен); пока задач на сегодня нет — ждём, вдруг появятся в ближайшие 2 часа
      if (h1 * 60 + m1 - (h2 * 60 + m2) > 120) setSetting('tasks.lastDigest', p.day);
      else {
        const t = todayText();
        if (t.list.length) { setSetting('tasks.lastDigest', p.day); await notify(t.text, { buttons: todayButtons(t.list), silent: inQuiet(), mod: 'tasks', url: '#/m/tasks' }); }
      }
    }
  } catch (e) { console.error('задачи:', e.message); }
  finally { ticking = false; }
}
/** строчка в вечернюю сводку мониторинга */
export function summaryLines() {
  const now = today(), start = zonedTs(now, '00:00');
  const doneToday = db.prepare('SELECT COUNT(*) n FROM tasks WHERE done_at >= ?').get(start).n;
  const tomorrow = db.prepare("SELECT COUNT(*) n FROM tasks WHERE status != 'done' AND due = ?").get(addDays(now, 1)).n;
  const overdue = db.prepare("SELECT COUNT(*) n FROM tasks WHERE status != 'done' AND due < ?").get(now).n;
  if (!doneToday && !tomorrow && !overdue) return null;
  return ['✅ <b>Задачи</b>: сделано сегодня ' + doneToday + (tomorrow ? ' · на завтра ' + tomorrow : '') + (overdue ? ' · просрочено ' + overdue : '')];
}
export function startTodo(summaryHooks) {
  if (summaryHooks) summaryHooks.push(summaryLines);
  setInterval(() => tick(), +process.env.WS_TODO_TICK || 20e3).unref();
  setTimeout(() => tick(), 3e3).unref();
}
