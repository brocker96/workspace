// Учёба: тесты и колоды карточек (формат Quizer, импорт прямо из ответа ИИ), лекции → заметки,
// карточки из заметок (строки «лицо :: оборот»), интервальное повторение (SM-2, день начинается в 4 утра),
// работа над ошибками (ошибки из тестов попадают в повторение), опыт, уровни, серия дней.
import crypto from 'node:crypto';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { fail } from './http.js';
import { today, zonedTs, addDays } from './todo.js';
import * as N from './notes.js';
import * as S from './learn-schema.js';

const MIN = 60e3, MATURE = 21;
export const XP = { review: 2, perQuestion: 10, perfect: 20 };
const DEFAULTS = { newPerDay: 20, goal: 50 };
const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const hash = (s) => crypto.createHash('sha1').update(String(s).trim().toLowerCase()).digest('base64url').slice(0, 12);

/* ---------- настройки и учебный день (с 4 утра в поясе сервера) ---------- */
export function settings() { const s = getSetting('learn', null); return { ...DEFAULTS, ...(s && typeof s === 'object' ? s : {}) }; }
export function setSettings(b = {}) {
  const s = settings();
  if (b.newPerDay !== undefined) { const n = +b.newPerDay; if (!Number.isInteger(n) || n < 0 || n > 500) fail(400, 'Новых в день — от 0 до 500', 'newPerDay'); s.newPerDay = n; }
  if (b.goal !== undefined) { const n = +b.goal; if (!Number.isInteger(n) || n < 10 || n > 5000) fail(400, 'Цель — от 10 до 5000 опыта', 'goal'); s.goal = n; }
  setSetting('learn', s);
  return s;
}
const studyDay = (now = Date.now()) => today(now - 4 * 3600e3);
const dayStart = (now = Date.now()) => zonedTs(studyDay(now), '04:00');
const dueAt = (now, days) => zonedTs(addDays(studyDay(now), days), '04:00');
function addDay(xp, reviews = 0, now = Date.now()) {
  db.prepare('INSERT INTO learn_days (day, reviews, xp) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET reviews = reviews + excluded.reviews, xp = xp + excluded.xp').run(studyDay(now), reviews, xp);
}

/* ---------- SM-2 (как в Quizer) ---------- */
function fuzz(i, key) {
  if (i < 4) return i;
  const f = ((parseInt(crypto.createHash('md5').update(key + i).digest('hex').slice(0, 6), 16) % 1000) / 1000 - 0.5) * 0.1;
  return Math.max(1, Math.round(i * (1 + f)));
}
export function schedule(s, g, now, key = '') {
  s = s ? { ...s } : { i: 0, e: 2.5, r: 0, l: 0, f: now };
  let due;
  if (g === 1) {
    if (s.r > 0) s.l++;
    s.r = 0; s.i = 0; s.e = Math.max(1.3, +(s.e - 0.2).toFixed(2));
    due = now + 10 * MIN;
  } else {
    let i;
    if (s.r === 0) i = g === 4 ? 4 : 1;
    else if (s.r === 1) i = g === 2 ? 2 : g === 3 ? 3 : 6;
    else i = g === 2 ? s.i * 1.2 : g === 3 ? s.i * s.e : s.i * s.e * 1.3;
    if (s.r >= 1 && g >= 3) i = Math.max(i, s.i + 1);
    if (g === 2) s.e = Math.max(1.3, +(s.e - 0.15).toFixed(2));
    if (g === 4) s.e = +(s.e + 0.15).toFixed(2);
    s.i = Math.min(3650, fuzz(Math.max(1, Math.round(i)), key));
    s.r++;
    due = dueAt(now, s.i);
  }
  s.t = now;
  return { s, due };
}
const fmtDays = (d) => (d <= 1 ? 'завтра' : d < 30 ? d + ' д' : d < 365 ? Math.round(d / 30) + ' мес' : (d / 365).toFixed(1).replace('.0', '') + ' г');
function preview(st, key) {
  const now = Date.now(), out = {};
  for (const g of [1, 2, 3, 4]) { const n = schedule(st, g, now, key); out[g] = g === 1 ? '10 мин' : fmtDays(n.s.i); }
  return out;
}
const statusOf = (st) => (!st ? 'new' : st.r > 0 && st.i >= MATURE ? 'mature' : 'learning');

/* ---------- карточки: откуда и какие видны ---------- */
// карточки удалённых и зашифрованных заметок не показываем (вернётся заметка — вернутся и они, с прогрессом)
const VISIBLE = '(c.note_id IS NULL OR c.note_id IN (SELECT id FROM notes WHERE deleted IS NULL AND enc = 0))';
function srcTitle(src) {
  const id = +src.slice(1);
  const r = src[0] === 'i' ? db.prepare('SELECT title FROM learn_items WHERE id = ?').get(id) : db.prepare('SELECT title FROM notes WHERE id = ?').get(id);
  return r ? r.title : '';
}
export function cardView(c, titles) {
  const st = json(c.state, null);
  const title = titles ? (titles.get(c.src) ?? (titles.set(c.src, srcTitle(c.src)), titles.get(c.src))) : srcTitle(c.src);
  return { id: c.id, src: c.src, kind: c.kind, item: c.item_id, note: c.note_id, front: c.front, back: c.back, example: c.example, hint: c.hint, title,
    status: statusOf(st), due: c.due, ivl: st ? st.i : 0, lapses: st ? st.l : 0 };
}

/** строки «лицо :: оборот» в заметке (не в коде и не в таблицах) */
export function noteCards(body) {
  const out = [], seen = new Set();
  let fence = null;
  for (const line of String(body || '').split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) { fence = fence ? (fence === f[1] ? null : fence) : f[1]; continue; }
    if (fence || /^\s*\|/.test(line)) continue;
    const m = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)?(.+?)\s+::\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const front = m[1].trim(), back = m[2].trim();
    if (!front || !back || front.length > 1000 || seen.has(front.toLowerCase())) continue;
    seen.add(front.toLowerCase());
    out.push({ front, back });
  }
  return out.slice(0, 2000);
}
/** заметку сохранили — обновить её карточки (прогресс держится за лицо карточки) */
export function syncNote(noteId) {
  const n = db.prepare('SELECT id, body, enc, deleted FROM notes WHERE id = ?').get(+noteId);
  if (!n || n.enc) return 0;
  const src = 'n' + n.id, list = noteCards(n.body), keys = new Set();
  const now = Date.now();
  N.tx(() => {
    list.forEach((c, i) => {
      const key = hash(c.front);
      keys.add(key);
      db.prepare(`INSERT INTO learn_cards (src, kind, note_id, key, front, back, sort, created) VALUES (?, 'note', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(src, key) DO UPDATE SET front = excluded.front, back = excluded.back, sort = excluded.sort`).run(src, n.id, key, c.front, c.back, i, now);
    });
    for (const r of db.prepare('SELECT id, key FROM learn_cards WHERE src = ?').all(src)) if (!keys.has(r.key)) db.prepare('DELETE FROM learn_cards WHERE id = ?').run(r.id);
  });
  return list.length;
}
export function syncAllNotes() {
  let n = 0;
  for (const r of db.prepare("SELECT id FROM notes WHERE enc = 0 AND body LIKE '% :: %'").all()) n += syncNote(r.id) ? 1 : 0;
  // карточки заметок, где строк «::» больше нет
  for (const r of db.prepare("SELECT DISTINCT note_id FROM learn_cards WHERE kind = 'note'").all()) { const x = db.prepare("SELECT body FROM notes WHERE id = ?").get(r.note_id); if (x && !/ :: /.test(x.body)) syncNote(r.note_id); }
  return n;
}

/* ---------- материалы ---------- */
const itemRow = (id) => db.prepare('SELECT * FROM learn_items WHERE id = ?').get(+id);
function needItem(id) { const it = itemRow(id); if (!it) fail(404, 'Материала нет — возможно, его удалили'); return it; }
function putDeckCards(itemId, cards, reverse, now = Date.now()) {
  const src = 'i' + itemId;
  cards.forEach((c, i) => {
    const key = 'c' + hash(c.front);
    const up = db.prepare(`INSERT INTO learn_cards (src, kind, item_id, key, front, back, example, hint, sort, created) VALUES (?, 'deck', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(src, key) DO UPDATE SET front = excluded.front, back = excluded.back, example = excluded.example, hint = excluded.hint`);
    up.run(src, itemId, key, c.front, c.back, c.example || '', c.hint || '', i * 2, now);
    if (reverse) up.run(src, itemId, key + '~r', c.back, c.front, c.example || '', '', i * 2 + 1, now);
  });
}
function createItem(it, now = Date.now()) {
  const id = db.prepare('INSERT INTO learn_items (kind, title, subject, description, lang, reverse, time_limit, data, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(it.type, it.title, it.subject, it.description, it.lang, it.reverse ? 1 : 0, it.timeLimit || null, JSON.stringify(it.type === 'test' ? { questions: it.questions } : {}), now, now).lastInsertRowid;
  if (it.type === 'cards') putDeckCards(id, it.cards, it.reverse, now);
  return id;
}
/** импорт: JSON от ИИ (или файл .json) → тесты, колоды, лекции-заметки */
export function importText(text, meta = {}) {
  if (String(text || '').length > 20 << 20) fail(400, 'Слишком большой файл — больше 20 МБ');
  const p = S.parseLoose(text);
  if (!p.ok) fail(400, p.error, 'text');
  const results = [];
  N.tx(() => {
    for (const v of p.values.slice(0, 200)) {
      const r = S.normalizeItem(v);
      const out = { type: r.type || null, title: r.item ? r.item.title : r.label, warnings: r.warnings, errors: r.errors };
      if (r.item) {
        if (r.item.type === 'lecture') {
          const folder = 'Учёба/' + N.cleanFolder(r.item.subject.replace(/[\\/]/g, ' ')).slice(0, 60);
          const n = N.create({ title: r.item.title.replace(/[[\]|#^\\]/g, ' '), body: r.item.markdown, folder }, { log: false });
          out.note = n.id; out.title = n.title; out.cards = syncNote(n.id);
        } else {
          out.id = createItem(r.item);
          out.count = r.item.type === 'test' ? r.item.questions.length : r.item.cards.length;
        }
      }
      results.push(out);
    }
  });
  const ok = results.filter((r) => !r.errors.length).length;
  if (ok) logEvent('learn-import', { ...meta, detail: results.filter((r) => !r.errors.length).map((r) => r.title).join(', ').slice(0, 300) });
  return { results, fixes: p.fixes, imported: ok };
}
/** новая колода или тест вручную */
export function addItem(b = {}) {
  const kind = b.kind === 'test' ? 'test' : 'cards';
  const r = S.normalizeItem({ type: kind, title: b.title, subject: b.subject, description: b.description, reverse: !!b.reverse, cards: kind === 'cards' ? [['—', '—']] : undefined, questions: kind === 'test' ? b.questions : undefined });
  if (!r.item) fail(400, r.errors.join('; '));
  if (!String(b.title || '').trim()) fail(400, 'Назови материал', 'title');
  if (kind === 'cards') r.item.cards = [];
  return getItem(createItem(r.item));
}
const subjectOf = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Разное';
export function updateItem(id, b = {}) {
  const it = needItem(id);
  const f = {};
  if (b.title !== undefined) { const t = String(b.title).replace(/\s+/g, ' ').trim(); if (!t) fail(400, 'Назови материал', 'title'); if (t.length > 200) fail(400, 'Название — до 200 символов', 'title'); f.title = t; }
  if (b.subject !== undefined) f.subject = subjectOf(b.subject);
  if (b.description !== undefined) f.description = String(b.description).slice(0, 2000);
  if (b.timeLimit !== undefined && it.kind === 'test') { const n = b.timeLimit ? +b.timeLimit : null; if (n !== null && (!Number.isInteger(n) || n < 1 || n > 600)) fail(400, 'Время — от 1 до 600 минут', 'timeLimit'); f.time_limit = n; }
  if (b.reverse !== undefined && it.kind === 'cards') {
    f.reverse = b.reverse ? 1 : 0;
    if (!f.reverse) db.prepare("DELETE FROM learn_cards WHERE src = ? AND key LIKE '%~r'").run('i' + it.id);
    else if (!it.reverse) putDeckCards(it.id, db.prepare("SELECT * FROM learn_cards WHERE src = ? AND kind = 'deck' AND key NOT LIKE '%~r' ORDER BY sort").all('i' + it.id), true);
  }
  f.updated = Date.now();
  const k = Object.keys(f);
  db.prepare('UPDATE learn_items SET ' + k.map((x) => x + ' = ?').join(', ') + ' WHERE id = ?').run(...k.map((x) => f[x]), it.id);
  return getItem(it.id);
}
export function removeItem(id) { needItem(id); db.prepare('DELETE FROM learn_items WHERE id = ?').run(+id); return { ok: true }; }

function itemBrief(it, stats) {
  const st = stats.get('i' + it.id) || { total: 0, due: 0, new: 0, mature: 0 };
  const best = it.kind === 'test' ? db.prepare('SELECT MAX(score) best, COUNT(*) n, MAX(finished) last FROM learn_attempts WHERE item_id = ?').get(it.id) : null;
  const data = it.kind === 'test' ? json(it.data, { questions: [] }) : null;
  return { id: it.id, kind: it.kind, title: it.title, subject: it.subject, description: it.description, reverse: !!it.reverse, timeLimit: it.time_limit,
    questions: data ? data.questions.length : 0, cards: st, best: best ? best.best : null, attempts: best ? best.n : 0, last: best ? best.last : null, updated: it.updated };
}
/** статистика карточек по источникам */
function cardStats() {
  const now = Date.now(), out = new Map();
  for (const c of db.prepare('SELECT c.src, c.state, c.due FROM learn_cards c WHERE ' + VISIBLE).all()) {
    const s = out.get(c.src) || { total: 0, due: 0, new: 0, learning: 0, mature: 0, mastery: 0 };
    const st = json(c.state, null);
    s.total++; s[statusOf(st)]++;
    if (st && c.due <= now) s.due++;
    s.mastery += st && st.r > 0 ? Math.min(1, st.i / MATURE) : 0;
    out.set(c.src, s);
  }
  for (const s of out.values()) s.mastery = s.total ? s.mastery / s.total : 0;
  return out;
}
export function getItem(id) {
  const it = needItem(id), stats = cardStats();
  const out = itemBrief(it, stats);
  if (it.kind === 'test') {
    out.list = json(it.data, { questions: [] }).questions;
    out.history = db.prepare('SELECT id, mode, score, total, correct, xp, seconds, finished FROM learn_attempts WHERE item_id = ? ORDER BY finished DESC LIMIT 30').all(it.id);
    out.mistakes = mistakeIds(it.id).length;
  }
  const titles = new Map();
  out.deck = db.prepare('SELECT * FROM learn_cards c WHERE src = ? ORDER BY kind, sort, id').all('i' + it.id).map((c) => cardView(c, titles));
  return out;
}

/* ---------- колода: карточки вручную ---------- */
function cleanCard(b) {
  const front = String(b.front ?? '').trim(), back = String(b.back ?? '').trim();
  if (!front) fail(400, 'Нужна лицевая сторона', 'front');
  if (!back) fail(400, 'Нужна обратная сторона', 'back');
  if (front.length > 1000 || back.length > 4000) fail(400, 'Карточка слишком длинная', 'front');
  return { front, back, example: String(b.example ?? '').trim().slice(0, 2000), hint: String(b.hint ?? '').trim().slice(0, 500) };
}
export function addCard(itemId, b = {}) {
  const it = needItem(itemId);
  if (it.kind !== 'cards') fail(400, 'Карточки добавляются в колоду');
  const c = cleanCard(b);
  if (db.prepare('SELECT 1 FROM learn_cards WHERE src = ? AND key = ?').get('i' + it.id, 'c' + hash(c.front))) fail(409, 'Такая карточка уже есть', 'front');
  const max = db.prepare('SELECT MAX(sort) s FROM learn_cards WHERE src = ?').get('i' + it.id).s ?? -1;
  db.prepare("INSERT INTO learn_cards (src, kind, item_id, key, front, back, example, hint, sort, created) VALUES (?, 'deck', ?, ?, ?, ?, ?, ?, ?, ?)").run('i' + it.id, it.id, 'c' + hash(c.front), c.front, c.back, c.example, c.hint, max + 1, Date.now());
  if (it.reverse) db.prepare("INSERT INTO learn_cards (src, kind, item_id, key, front, back, example, sort, created) VALUES (?, 'deck', ?, ?, ?, ?, ?, ?, ?)").run('i' + it.id, it.id, 'c' + hash(c.front) + '~r', c.back, c.front, c.example, max + 2, Date.now());
  db.prepare('UPDATE learn_items SET updated = ? WHERE id = ?').run(Date.now(), it.id);
  return getItem(it.id);
}
const cardRow = (id) => db.prepare('SELECT * FROM learn_cards WHERE id = ?').get(+id);
function needCard(id) { const c = cardRow(id); if (!c) fail(404, 'Карточки нет'); return c; }
export function updateCard(id, b = {}) {
  const c = needCard(id);
  if (c.kind === 'note') fail(400, 'Эта карточка — строка в заметке: поправь её там');
  const v = cleanCard({ front: c.front, back: c.back, example: c.example, hint: c.hint, ...b });
  if (c.kind === 'deck') {
    const base = c.key.replace(/~r$/, ''), rev = c.key.endsWith('~r');
    const f = rev ? { front: v.back, back: v.front } : v; // правим «прямую» карточку, обратная — зеркало
    db.prepare("UPDATE learn_cards SET front = ?, back = ?, example = ?, hint = ? WHERE src = ? AND key = ?").run(f.front, f.back, v.example, rev ? c.hint : v.hint, c.src, base);
    db.prepare("UPDATE learn_cards SET front = ?, back = ?, example = ? WHERE src = ? AND key = ?").run(f.back, f.front, v.example, c.src, base + '~r');
  } else db.prepare('UPDATE learn_cards SET front = ?, back = ?, example = ?, hint = ? WHERE id = ?').run(v.front, v.back, v.example, v.hint, c.id);
  return cardView(cardRow(c.id));
}
export function removeCard(id) {
  const c = needCard(id);
  if (c.kind === 'note') fail(400, 'Эта карточка — строка в заметке: убери её там');
  if (c.kind === 'deck') db.prepare('DELETE FROM learn_cards WHERE src = ? AND key IN (?, ?)').run(c.src, c.key.replace(/~r$/, ''), c.key.replace(/~r$/, '') + '~r');
  else db.prepare('DELETE FROM learn_cards WHERE id = ?').run(c.id);
  return { ok: true };
}

/* ---------- повторение ---------- */
const newToday = (now = Date.now()) => db.prepare("SELECT COUNT(*) n FROM learn_cards WHERE state IS NOT NULL AND json_extract(state, '$.f') >= ?").get(dayStart(now)).n;
/** очередь на сейчас: сначала просроченные, новые вперемешку (каждой пятой), не больше дневного лимита новых */
export function queue({ src = null, limit = 200, extraNew = null } = {}) {
  const now = Date.now(), where = [VISIBLE], args = [];
  if (src) { where.push('c.src = ?'); args.push(String(src)); }
  const due = db.prepare('SELECT * FROM learn_cards c WHERE ' + where.join(' AND ') + ' AND c.state IS NOT NULL AND c.due <= ? ORDER BY c.due LIMIT ?').all(...args, now, limit);
  const left = extraNew != null ? Math.min(500, Math.max(0, +extraNew || 0)) : Math.max(0, settings().newPerDay - newToday(now));
  const fresh = left ? db.prepare('SELECT * FROM learn_cards c WHERE ' + where.join(' AND ') + ' AND c.state IS NULL ORDER BY c.src, c.sort, c.id LIMIT ?').all(...args, left) : [];
  const list = [];
  let ni = 0;
  due.forEach((c, i) => { list.push(c); if ((i + 1) % 4 === 0 && ni < fresh.length) list.push(fresh[ni++]); });
  while (ni < fresh.length) list.push(fresh[ni++]);
  const titles = new Map();
  return { cards: list.slice(0, limit).map((c) => ({ ...cardView(c, titles), preview: preview(json(c.state, null), c.key) })), stats: srsStats(src) };
}
export function srsStats(src = null) {
  const now = Date.now(), tomorrow = dueAt(now, 1);
  const r = { total: 0, new: 0, learning: 0, mature: 0, due: 0, tomorrow: 0 };
  for (const c of db.prepare('SELECT c.state, c.due FROM learn_cards c WHERE ' + VISIBLE + (src ? ' AND c.src = ?' : '')).all(...(src ? [src] : []))) {
    const st = json(c.state, null);
    r.total++; r[statusOf(st)]++;
    if (st && c.due <= now) r.due++; else if (st && c.due <= tomorrow) r.tomorrow++;
  }
  r.newLeft = Math.max(0, settings().newPerDay - newToday(now));
  r.newNow = Math.min(r.new, r.newLeft);
  r.today = r.due + r.newNow;
  return r;
}
/** оценка: 1 — снова, 2 — трудно, 3 — хорошо, 4 — легко */
export function review(id, grade) {
  const c = needCard(id), g = +grade;
  if (![1, 2, 3, 4].includes(g)) fail(400, 'Оценка — от 1 до 4', 'grade');
  const now = Date.now();
  const { s, due } = schedule(json(c.state, null), g, now, c.key);
  db.prepare('UPDATE learn_cards SET state = ?, due = ? WHERE id = ?').run(JSON.stringify(s), due, c.id);
  addDay(XP.review, 1, now);
  return { ...cardView(cardRow(c.id)), next: g === 1 ? '10 мин' : fmtDays(s.i) };
}

/* ---------- тесты ---------- */
function questionsOf(it) { if (it.kind !== 'test') fail(400, 'Это не тест'); return json(it.data, { questions: [] }).questions; }
/** вопросы, на которых последний раз ошибся (или которые уже в повторении) */
function mistakeIds(itemId) {
  const last = {};
  for (const a of db.prepare('SELECT answers FROM learn_attempts WHERE item_id = ? ORDER BY finished').all(itemId)) for (const [qid, r] of Object.entries(json(a.answers, {}))) last[qid] = r.status;
  return Object.entries(last).filter(([, s]) => s !== 'correct').map(([k]) => k);
}
export function mistakes(itemId) { const it = needItem(itemId), ids = new Set(mistakeIds(it.id)); return { questions: questionsOf(it).filter((q) => ids.has(q.id)) }; }
/** проверить один ответ (тренировка: сразу видно, верно ли, и объяснение) */
export function check(itemId, qid, response) {
  const it = needItem(itemId), q = questionsOf(it).find((x) => x.id === String(qid));
  if (!q) fail(404, 'Нет такого вопроса');
  return { ...S.grade(q, response), correct: S.correctText(q), explanation: q.explanation };
}
/** закончить попытку: оценка всех ответов, опыт, ошибки — в повторение */
export function finish(itemId, b = {}) {
  const it = needItem(itemId), all = questionsOf(it);
  const mode = ['practice', 'exam', 'mistakes'].includes(b.mode) ? b.mode : 'practice';
  const resp = b.answers && typeof b.answers === 'object' ? b.answers : {};
  const ids = Array.isArray(b.questions) ? new Set(b.questions.map(String)) : null;
  const qs = ids ? all.filter((q) => ids.has(q.id)) : all;
  if (!qs.length) fail(400, 'В попытке нет вопросов');
  const answers = {}, details = [];
  let sum = 0, correct = 0;
  for (const q of qs) {
    const g = S.grade(q, resp[q.id]);
    answers[q.id] = { status: g.status, score: g.score };
    sum += g.score; if (g.status === 'correct') correct++;
    details.push({ id: q.id, ...g, correct: S.correctText(q), explanation: q.explanation, response: resp[q.id] ?? null });
  }
  const score = sum / qs.length;
  let xp = Math.round(score * qs.length * XP.perQuestion);
  if (score >= 0.999 && qs.length >= 3) xp += XP.perfect;
  if (mode === 'mistakes') xp = Math.round(xp / 2);
  const now = Date.now(), seconds = Math.max(0, Math.min(24 * 3600, Math.round(+b.seconds || 0)));
  return N.tx(() => {
    const id = db.prepare('INSERT INTO learn_attempts (item_id, mode, score, total, correct, answers, xp, seconds, finished) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(it.id, mode, score, qs.length, correct, JSON.stringify(answers), xp, seconds, now).lastInsertRowid;
    addDay(xp, 0, now);
    // ошибки — в повторение: карточка «вопрос → правильный ответ»
    for (const q of qs) {
      if (answers[q.id].status === 'correct') continue;
      const back = S.correctText(q) + (q.explanation ? '\n\n' + q.explanation : '');
      db.prepare(`INSERT INTO learn_cards (src, kind, item_id, key, front, back, sort, created) VALUES (?, 'mistake', ?, ?, ?, ?, 0, ?)
        ON CONFLICT(src, key) DO UPDATE SET front = excluded.front, back = excluded.back`).run('i' + it.id, it.id, 'q' + q.id, S.questionText(q).slice(0, 1000), back.slice(0, 4000), now);
    }
    return { id, score, total: qs.length, correct, xp, details, game: game() };
  });
}

/* ---------- опыт, уровни, серия ---------- */
const need = (L) => 50 * L * (L - 1);
const TITLES = [[1, 'Новичок'], [3, 'Любопытный'], [5, 'Ученик'], [8, 'Знаток'], [12, 'Эрудит'], [16, 'Мастер'], [20, 'Профессор'], [30, 'Мудрец'], [40, 'Легенда']];
export function game(now = Date.now()) {
  const days = db.prepare('SELECT day, reviews, xp FROM learn_days ORDER BY day').all();
  const total = days.reduce((s, d) => s + d.xp, 0), map = new Map(days.map((d) => [d.day, d]));
  let L = 1; while (need(L + 1) <= total) L++;
  const t = studyDay(now), td = map.get(t) || { reviews: 0, xp: 0 };
  // серия: дни подряд с опытом; сегодняшний ещё может прийти — тогда считаем со вчера
  let streak = 0, d = td.xp > 0 ? t : addDays(t, -1);
  while ((map.get(d) || {}).xp > 0) { streak++; d = addDays(d, -1); }
  let best = 0, run = 0, prev = null;
  for (const x of days) { if (x.xp <= 0) continue; run = prev && addDays(prev, 1) === x.day ? run + 1 : 1; best = Math.max(best, run); prev = x.day; }
  const heat = [];
  for (let i = 83; i >= 0; i--) { const k = addDays(t, -i), x = map.get(k); heat.push({ day: k, xp: x ? x.xp : 0, reviews: x ? x.reviews : 0 }); }
  return { xp: total, level: L, from: need(L), to: need(L + 1), title: TITLES.filter(([l]) => L >= l).pop()[1], today: td.xp, reviews: td.reviews, goal: settings().goal, streak, best, heat };
}

/** главный экран: материалы по предметам, заметки с карточками, повторение, опыт */
export function overview() {
  const stats = cardStats();
  const items = db.prepare('SELECT * FROM learn_items ORDER BY subject, updated DESC').all().map((it) => itemBrief(it, stats));
  const notes = db.prepare("SELECT id, title, folder FROM notes WHERE deleted IS NULL AND enc = 0 AND id IN (SELECT DISTINCT note_id FROM learn_cards WHERE kind = 'note') ORDER BY title").all()
    .map((n) => ({ ...n, cards: stats.get('n' + n.id) || { total: 0, due: 0, new: 0 } }));
  return { items, notes, srs: srsStats(), game: game(), settings: settings() };
}
/** строка в вечернюю сводку */
export function summaryLines() {
  const g = game(), s = srsStats();
  if (!g.reviews && !g.today && !s.due) return null;
  return ['📚 <b>Учёба</b>: сегодня +' + g.today + ' опыта, повторено ' + g.reviews + (s.due ? ' · ждут ' + s.due : '') + (g.streak ? ' · серия ' + g.streak + ' дн.' : '')];
}
export function startLearn(summaryHooks) {
  if (summaryHooks) summaryHooks.push(summaryLines);
  try { syncAllNotes(); } catch (e) { console.error('учёба:', e.message); }
}
