// Заметки: markdown, папки, теги прямо в тексте (#тег), связи [[Название]] с обратными ссылками и графом,
// ежедневные заметки и шаблоны, история версий, корзина, полнотекстовый поиск (SQLite FTS5).
// Зашифрованные заметки шифруются в браузере ключом хранилища паролей: сервер хранит только {iv, ct},
// у них нет поиска по тексту, тегов и ссылок — иначе текст утёк бы в индекс.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { getMonitorSettings } from './monitor.js';

export const TRASH_DAYS = 30;
// версия — не чаще раза в 10 минут правки (WS_NOTES_VERSION_GAP — для тестов, мс)
const VERSION_GAP = +process.env.WS_NOTES_VERSION_GAP || 10 * 60e3, VERSIONS_KEEP = 50, MAX_BODY = 2 << 20;
export const INBOX = 'Входящие', DAILY = 'Ежедневник', TEMPLATES = 'Шаблоны';
const FILES = path.join(config.dataDir, 'notes-files');

/* ---------- разбор текста ---------- */
export const keyOf = (t) => String(t || '').trim().replace(/\s+/g, ' ').toLowerCase();
/** без блоков и вставок кода: в них [[…]] и #… — не ссылки и не теги */
const noCode = (s) => String(s || '').replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[ \t]*$|(?![\s\S]))/gm, '').replace(/`[^`\n]*`/g, '');
const LINK = /\[\[([^[\]|#\n]+)(#[^[\]|\n]*)?(\|[^[\]\n]*)?\]\]/g;
export function linksOf(body) {
  const out = new Map();
  for (const m of noCode(body).matchAll(LINK)) { const t = m[1].trim(); if (t) out.set(keyOf(t), t); }
  return out; // key → как написано
}
export function tagsOf(body) {
  const out = new Set();
  for (const m of noCode(body).matchAll(/(^|[\s(,;])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu)) {
    const t = m[2].replace(/[/-]+$/, '').toLowerCase();
    if (t && !/^\d+$/.test(t) && t.length <= 60) out.add(t);
  }
  return [...out].slice(0, 50);
}
/** короткий текст для списка: без разметки markdown */
function plain(body, n = 160) {
  return noCode(body).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}(#{1,6}|>|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s+/gm, '').replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, n);
}

/* ---------- проверки ---------- */
function cleanTitle(v, fallback = 'Без названия') {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  if (t.length > 200) fail(400, 'Название — не длиннее 200 символов', 'title');
  if (/[[\]|#^\\]/.test(t)) fail(400, 'В названии нельзя [ ] | # ^ \\ — они нужны для ссылок [[…]]', 'title');
  return t;
}
export function cleanFolder(v) {
  const parts = String(v || '').split('/').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..' || /[\\\x00-\x1f]/.test(p))) fail(400, 'Неверное имя папки', 'folder');
  const f = parts.join('/');
  if (f.length > 200 || parts.length > 8) fail(400, 'Слишком длинный путь папки', 'folder');
  return f;
}
function cleanBody(v, enc) {
  const b = String(v ?? '');
  if (b.length > MAX_BODY) fail(400, 'Заметка больше 2 МБ — раздели её на несколько', 'body');
  if (enc) {
    let j; try { j = JSON.parse(b); } catch { j = null; }
    if (!j || typeof j.iv !== 'string' || typeof j.ct !== 'string' || Object.keys(j).length !== 2) fail(400, 'Зашифрованная заметка: ожидается {iv, ct}', 'body');
  }
  return b;
}

/* ---------- чтение ---------- */
const row = (id) => db.prepare('SELECT * FROM notes WHERE id = ?').get(+id);
function need(id) { const n = row(id); if (!n) fail(404, 'Заметка не найдена'); return n; }
const alive = (key, except = 0) => db.prepare('SELECT id FROM notes WHERE key = ? AND deleted IS NULL AND id != ?').get(key, except);
const tagList = (n) => { try { return JSON.parse(n.tags); } catch { return []; } };
const brief = (n) => ({ id: n.id, title: n.title, folder: n.folder, tags: tagList(n), pinned: !!n.pinned, day: n.day, enc: !!n.enc, updated: n.updated, created: n.created, deleted: n.deleted || null });

export function list({ folder = null, tag = null, q = '', trash = false, pinned = false, limit = 500 } = {}) {
  q = String(q || '').trim().slice(0, 200);
  if (q && !trash) return search(q, { folder, tag });
  const where = [trash ? 'deleted IS NOT NULL' : 'deleted IS NULL'], args = [];
  if (folder != null && folder !== '' && !trash) { where.push("(folder = ? OR folder LIKE ? ESCAPE '\\')"); args.push(folder, likeEsc(folder) + '/%'); }
  if (tag && !trash) { where.push("EXISTS (SELECT 1 FROM json_each(notes.tags) WHERE value = ? OR value LIKE ? ESCAPE '\\')"); args.push(tag, likeEsc(tag) + '/%'); }
  if (pinned) where.push('pinned = 1');
  const rows = db.prepare(`SELECT * FROM notes WHERE ${where.join(' AND ')} ORDER BY ${trash ? 'deleted DESC' : 'pinned DESC, updated DESC'} LIMIT ?`).all(...args, Math.min(2000, +limit || 500));
  return { notes: rows.map((n) => ({ ...brief(n), snippet: n.enc ? '' : plain(n.body) })) };
}
const likeEsc = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
/** полнотекстовый поиск: каждое слово — префикс; в сниппете \u0001…\u0002 — найденное (клиент подсвечивает) */
function search(q, { folder, tag }) {
  const words = q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
  if (!words.length) return { notes: [], q };
  const match = words.slice(0, 12).map((w) => '"' + w + '"*').join(' ');
  const rows = db.prepare(`SELECT n.*, snippet(notes_fts, 1, char(1), char(2), '…', 14) snip, bm25(notes_fts, 5.0, 1.0) rank
    FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid WHERE notes_fts MATCH ? AND n.deleted IS NULL ORDER BY rank LIMIT 200`).all(match);
  const out = rows.filter((n) => (!folder || n.folder === folder || n.folder.startsWith(folder + '/')) && (!tag || tagList(n).some((t) => t === tag || t.startsWith(tag + '/'))))
    .map((n) => ({ ...brief(n), snippet: n.snip && n.snip.includes('\u0001') ? n.snip.replace(/\s+/g, ' ') : plain(n.body) }));
  return { notes: out, q };
}

export function get(id) {
  const n = need(id);
  const out = { ...brief(n), body: n.body, rev: n.rev };
  if (n.enc) return { ...out, links: [], backlinks: backlinks(n), mentions: [] };
  out.links = [...linksOf(n.body)].map(([k, t]) => ({ title: t, id: alive(k)?.id || null }));
  out.backlinks = backlinks(n);
  out.mentions = mentions(n);
  return out;
}
/** кто ссылается сюда — со строкой вокруг ссылки */
function backlinks(n) {
  return db.prepare(`SELECT s.id, s.title, s.body, s.enc FROM note_links l JOIN notes s ON s.id = l.src
    WHERE l.key = ? AND s.deleted IS NULL AND s.id != ? ORDER BY s.updated DESC LIMIT 100`).all(n.key, n.id).map((s) => {
    const line = s.body.split('\n').find((x) => x.toLowerCase().includes('[[' + n.key)) || '';
    return { id: s.id, title: s.title, context: plain(line, 200) };
  });
}
/** упоминания без ссылки: название встречается в тексте, а [[…]] нет */
function mentions(n) {
  const words = n.key.match(/[\p{L}\p{N}_]+/gu) || [];
  if (!words.length || n.key.length < 3) return [];
  let rows;
  try {
    rows = db.prepare(`SELECT n.id, n.title, n.body FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
      WHERE notes_fts MATCH ? AND n.deleted IS NULL AND n.id != ? AND n.enc = 0 LIMIT 60`).all('body : "' + words.join(' ') + '"', n.id);
  } catch { return []; }
  const linked = new Set(db.prepare('SELECT src FROM note_links WHERE key = ?').all(n.key).map((r) => r.src));
  return rows.filter((r) => !linked.has(r.id)).slice(0, 20).map((r) => {
    const line = r.body.split('\n').find((x) => x.toLowerCase().includes(n.key)) || '';
    return { id: r.id, title: r.title, context: plain(line, 200) };
  }).filter((r) => r.context);
}

/* ---------- запись ---------- */
function index(n) {
  db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(n.id);
  db.prepare('INSERT INTO notes_fts (rowid, title, body) VALUES (?, ?, ?)').run(n.id, n.title, n.enc ? '' : n.body);
  db.prepare('DELETE FROM note_links WHERE src = ?').run(n.id);
  if (!n.enc) { const ins = db.prepare('INSERT OR IGNORE INTO note_links (src, key) VALUES (?, ?)'); for (const k of linksOf(n.body).keys()) if (k !== n.key) ins.run(n.id, k); }
}
function uniqueTitle(t, except = 0) {
  if (!alive(keyOf(t), except)) return t;
  for (let i = 2; i < 1000; i++) { const c = t + ' ' + i; if (!alive(keyOf(c), except)) return c; }
  return t + ' ' + Date.now();
}
/** транзакция; вложенный вызов (импорт → create) просто выполняется внутри внешней */
let depth = 0;
export function tx(fn) {
  if (depth) return fn();
  depth++; db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { depth--; }
}

export function create(b = {}, meta = {}) {
  const enc = !!b.enc;
  let body = cleanBody(b.body ?? '', enc);
  let title = cleanTitle(b.title);
  if (b.template && !enc) {
    const t = need(b.template);
    if (t.enc) fail(400, 'Зашифрованная заметка не может быть шаблоном');
    body = fill(t.body, { title });
  }
  title = uniqueTitle(title);
  const folder = cleanFolder(b.folder);
  const now = Date.now();
  const n = tx(() => {
    const id = db.prepare('INSERT INTO notes (title, key, body, folder, tags, pinned, day, enc, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(title, keyOf(title), body, folder, JSON.stringify(enc ? [] : tagsOf(body)), b.pinned ? 1 : 0, b.day || null, enc ? 1 : 0, now, now).lastInsertRowid;
    const r = row(id); index(r); return r;
  });
  if (meta.log !== false) logEvent('note-add', { ...meta, detail: n.title });
  return get(n.id);
}

/** изменить; rev — какую версию правил клиент (иначе 409 и актуальная заметка) */
export function update(id, b = {}, meta = {}) {
  const n = need(id);
  if (n.deleted) fail(409, 'Заметка в корзине — сначала восстанови её');
  if (b.rev != null && +b.rev !== n.rev) fail(409, 'Заметку успели изменить в другом окне', 'conflict', { note: get(n.id) });
  const enc = b.enc !== undefined ? !!b.enc : !!n.enc;
  const body = b.body !== undefined ? cleanBody(b.body, enc) : n.body;
  if (enc !== !!n.enc && b.body === undefined) fail(400, 'Чтобы зашифровать или расшифровать, пришли новый текст заметки');
  let title = b.title !== undefined ? cleanTitle(b.title) : n.title;
  if (keyOf(title) !== n.key && alive(keyOf(title), n.id)) fail(409, 'Заметка «' + title + '» уже есть — выбери другое название', 'title');
  const folder = b.folder !== undefined ? cleanFolder(b.folder) : n.folder;
  const pinned = b.pinned !== undefined ? (b.pinned ? 1 : 0) : n.pinned;
  const changed = body !== n.body || title !== n.title;
  const now = Date.now();
  let relinked = 0;
  tx(() => {
    if (changed) snapshot(n, now);
    // зашифровали — старые открытые версии удаляем, иначе текст останется на сервере
    if (enc && !n.enc) db.prepare('DELETE FROM note_versions WHERE note_id = ? AND enc = 0').run(n.id);
    db.prepare('UPDATE notes SET title = ?, key = ?, body = ?, folder = ?, tags = ?, pinned = ?, enc = ?, rev = rev + 1, updated = ? WHERE id = ?')
      .run(title, keyOf(title), body, folder, JSON.stringify(enc ? [] : tagsOf(body)), pinned, enc ? 1 : 0, changed || folder !== n.folder ? now : n.updated, n.id);
    index(row(n.id));
    if (keyOf(title) !== n.key && b.relink !== false) relinked = relink(n.title, title, n.id);
  });
  if (enc !== !!n.enc) logEvent(enc ? 'note-encrypt' : 'note-decrypt', { ...meta, detail: title });
  return { ...get(n.id), relinked };
}
/** переименование: [[Старое]], [[Старое#раздел]], [[Старое|текст]] → [[Новое…]] во всех заметках */
function relink(from, to, selfId) {
  const re = new RegExp('\\[\\[\\s*' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+') + '\\s*(#[^\\[\\]|\\n]*)?(\\|[^\\[\\]\\n]*)?\\]\\]', 'giu');
  let count = 0;
  for (const s of db.prepare('SELECT n.* FROM note_links l JOIN notes n ON n.id = l.src WHERE l.key = ? AND n.enc = 0').all(keyOf(from))) {
    if (s.id === selfId) continue;
    const body = s.body.replace(re, (_, h, a) => '[[' + to + (h || '') + (a || '') + ']]');
    if (body === s.body) continue;
    db.prepare('UPDATE notes SET body = ?, tags = ?, rev = rev + 1 WHERE id = ?').run(body, JSON.stringify(tagsOf(body)), s.id);
    index(row(s.id));
    count++;
  }
  return count;
}
function snapshot(n, now) {
  const last = db.prepare('SELECT ts FROM note_versions WHERE note_id = ? ORDER BY ts DESC LIMIT 1').get(n.id);
  if (last && now - last.ts < VERSION_GAP) return;
  if (!n.body.trim() && n.title === 'Без названия') return;
  db.prepare('INSERT INTO note_versions (note_id, title, body, enc, ts) VALUES (?, ?, ?, ?, ?)').run(n.id, n.title, n.body, n.enc, n.updated);
  db.prepare('DELETE FROM note_versions WHERE note_id = ? AND id NOT IN (SELECT id FROM note_versions WHERE note_id = ? ORDER BY ts DESC LIMIT ?)').run(n.id, n.id, VERSIONS_KEEP);
}
export const versions = (id) => { need(id); return { versions: db.prepare('SELECT id, title, ts, enc, length(body) size FROM note_versions WHERE note_id = ? ORDER BY ts DESC').all(+id) }; };
export function version(id, vid) {
  const v = db.prepare('SELECT * FROM note_versions WHERE id = ? AND note_id = ?').get(+vid, +id);
  if (!v) fail(404, 'Нет такой версии');
  return { id: v.id, title: v.title, body: v.body, enc: !!v.enc, ts: v.ts };
}

export function remove(id, { forever = false } = {}, meta = {}) {
  const n = need(id);
  if (forever || n.deleted) {
    tx(() => { db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(n.id); db.prepare('DELETE FROM notes WHERE id = ?').run(n.id); });
    logEvent('note-remove', { ...meta, detail: n.title });
    return { ok: true, forever: true };
  }
  db.prepare('UPDATE notes SET deleted = ?, pinned = 0 WHERE id = ?').run(Date.now(), n.id);
  return { ok: true };
}
export function restore(id) {
  const n = need(id);
  if (!n.deleted) return get(n.id);
  const title = uniqueTitle(n.title, n.id);
  db.prepare('UPDATE notes SET deleted = NULL, title = ?, key = ?, rev = rev + 1 WHERE id = ?').run(title, keyOf(title), n.id);
  index(row(n.id));
  return get(n.id);
}
export function emptyTrash(days = 0) {
  const ids = db.prepare('SELECT id FROM notes WHERE deleted IS NOT NULL AND deleted < ?').all(Date.now() - days * 86400e3).map((r) => r.id);
  tx(() => { for (const id of ids) { db.prepare('DELETE FROM notes_fts WHERE rowid = ?').run(id); db.prepare('DELETE FROM notes WHERE id = ?').run(id); } });
  return { removed: ids.length };
}

/* ---------- ежедневные и шаблоны ---------- */
const tz = () => { try { return getMonitorSettings().tz; } catch { return 'UTC'; } };
export function today(ts = Date.now()) { return new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts); }
const human = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
function fill(tpl, { title = '', day = today() } = {}) {
  const time = new Intl.DateTimeFormat('ru-RU', { timeZone: tz(), hour: '2-digit', minute: '2-digit' }).format(Date.now());
  return String(tpl).replace(/\{\{\s*(title|date|day|time)\s*\}\}/g, (_, k) => ({ title, date: human(day), day, time }[k]));
}
export function templates() {
  return db.prepare("SELECT id, title FROM notes WHERE deleted IS NULL AND enc = 0 AND (folder = ? OR folder LIKE ?) ORDER BY title").all(TEMPLATES, TEMPLATES + '/%');
}
/** заметка дня: есть — отдаём, нет — создаём (по шаблону «Шаблоны/Ежедневная», если он есть) */
export function daily(day) {
  day = day ? String(day) : today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(Date.parse(day))) fail(400, 'Дата — в виде ГГГГ-ММ-ДД');
  const had = db.prepare('SELECT id FROM notes WHERE day = ? AND deleted IS NULL ORDER BY id LIMIT 1').get(day);
  if (had) return get(had.id);
  const tpl = db.prepare('SELECT body FROM notes WHERE key = ? AND folder = ? AND deleted IS NULL AND enc = 0').get('ежедневная', TEMPLATES);
  const body = tpl ? fill(tpl.body, { title: day, day }) : '# ' + human(day).replace(/^./, (c) => c.toUpperCase()) + '\n\n';
  return create({ title: day, body, folder: DAILY, day }, { log: false });
}

/* ---------- папки, теги, граф ---------- */
export function meta() {
  const counts = new Map();
  for (const r of db.prepare('SELECT folder, COUNT(*) n FROM notes WHERE deleted IS NULL GROUP BY folder').all()) counts.set(r.folder, r.n);
  const all = new Set([...(getSetting('notes.folders', []) || []), ...counts.keys()].filter(Boolean));
  for (const f of [...all]) { const p = f.split('/'); for (let i = 1; i < p.length; i++) all.add(p.slice(0, i).join('/')); }
  const folders = [...all].sort((a, b) => a.localeCompare(b, 'ru')).map((p) => ({ path: p, count: counts.get(p) || 0,
    total: [...counts].filter(([k]) => k === p || k.startsWith(p + '/')).reduce((s, [, v]) => s + v, 0) }));
  const tags = db.prepare("SELECT value tag, COUNT(*) n FROM notes, json_each(notes.tags) WHERE deleted IS NULL GROUP BY value ORDER BY n DESC, value LIMIT 300").all();
  const c = db.prepare('SELECT COUNT(*) n, SUM(pinned) p FROM notes WHERE deleted IS NULL').get();
  return {
    folders, tags, total: c.n, pinned: c.p || 0, root: counts.get('') || 0,
    trash: db.prepare('SELECT COUNT(*) n FROM notes WHERE deleted IS NOT NULL').get().n,
    templates: templates(), today: today(),
    titles: db.prepare('SELECT id, title, folder FROM notes WHERE deleted IS NULL ORDER BY updated DESC LIMIT 5000').all(),
  };
}
export function addFolder(p) {
  const f = cleanFolder(p);
  if (!f) fail(400, 'Как назвать папку?', 'path');
  const list = new Set(getSetting('notes.folders', []) || []);
  list.add(f); setSetting('notes.folders', [...list].slice(-500));
  return meta();
}
/** переименовать или перенести папку со всем содержимым */
export function moveFolder(from, to) {
  from = cleanFolder(from); to = cleanFolder(to);
  if (!from || !to) fail(400, 'Укажи папку', 'path');
  if (to === from) return meta();
  if (to.startsWith(from + '/')) fail(400, 'Нельзя перенести папку внутрь самой себя', 'path');
  const sub = (f) => (f === from ? to : to + f.slice(from.length));
  tx(() => { for (const n of db.prepare("SELECT id, folder FROM notes WHERE folder = ? OR folder LIKE ? ESCAPE '\\'").all(from, likeEsc(from) + '/%')) db.prepare('UPDATE notes SET folder = ?, rev = rev + 1 WHERE id = ?').run(sub(n.folder), n.id); });
  setSetting('notes.folders', (getSetting('notes.folders', []) || []).map((f) => (f === from || f.startsWith(from + '/') ? sub(f) : f)));
  return meta();
}
/** удалить папку: заметки поднимаются на уровень выше — сами не удаляются */
export function removeFolder(p) {
  const f = cleanFolder(p);
  if (!f) fail(400, 'Укажи папку', 'path');
  const parent = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
  tx(() => { for (const n of db.prepare("SELECT id, folder FROM notes WHERE folder = ? OR folder LIKE ? ESCAPE '\\'").all(f, likeEsc(f) + '/%')) db.prepare('UPDATE notes SET folder = ?, rev = rev + 1 WHERE id = ?').run(n.folder === f ? parent : (parent ? parent + '/' : '') + n.folder.slice(f.length + 1), n.id); });
  setSetting('notes.folders', (getSetting('notes.folders', []) || []).filter((x) => x !== f && !x.startsWith(f + '/')));
  return meta();
}
export function graph() {
  const nodes = db.prepare('SELECT id, title, folder, key, enc FROM notes WHERE deleted IS NULL').all();
  const byKey = new Map(nodes.map((n) => [n.key, n.id]));
  const edges = [], deg = new Map();
  for (const l of db.prepare('SELECT l.src, l.key FROM note_links l JOIN notes n ON n.id = l.src WHERE n.deleted IS NULL').all()) {
    const dst = byKey.get(l.key);
    if (!dst || dst === l.src) continue;
    edges.push([l.src, dst]);
    deg.set(l.src, (deg.get(l.src) || 0) + 1); deg.set(dst, (deg.get(dst) || 0) + 1);
  }
  return { nodes: nodes.map((n) => ({ id: n.id, title: n.title, folder: n.folder, enc: !!n.enc, links: deg.get(n.id) || 0 })), edges };
}

/* ---------- импорт и экспорт ---------- */
/** импорт .md (например, из Obsidian): [{title, body, folder}] — одинаковые названия получают номер */
export function importNotes(list, meta = {}) {
  if (!Array.isArray(list) || !list.length) fail(400, 'Нечего импортировать');
  if (list.length > 5000) fail(400, 'За раз — не больше 5000 заметок');
  let n = 0;
  tx(() => { for (const x of list) { create({ title: String(x.title || '').replace(/[[\]|#^\\]/g, ' ').slice(0, 200), body: String(x.body || ''), folder: x.folder || '' }, { log: false }); n++; } });
  logEvent('note-import', { ...meta, detail: n + ' шт.' });
  return { imported: n };
}
const safeName = (s) => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) || 'заметка';
export async function exportZip(res, zipStream) {
  const rows = db.prepare('SELECT * FROM notes WHERE deleted IS NULL ORDER BY folder, title').all();
  await zipStream(res, 'Заметки.zip', async (add) => {
    for (const n of rows) {
      const dir = n.folder ? n.folder.split('/').map(safeName).join('/') + '/' : '';
      const name = dir + safeName(n.title) + (n.enc ? '.enc.json' : '.md');
      const data = Buffer.from(n.enc ? JSON.stringify({ title: n.title, encrypted: JSON.parse(n.body) }, null, 1) : n.body, 'utf8');
      await add(name, { mtime: n.updated, open: async function* () { yield data; } });
    }
    for (const f of fs.existsSync(FILES) ? await fsp.readdir(FILES) : []) {
      const p = path.join(FILES, f);
      await add('_files/' + f, { mtime: Date.now(), open: () => fs.createReadStream(p) });
    }
  });
}

/* ---------- картинки в заметках ---------- */
const MAGIC = [['png', [0x89, 0x50, 0x4e, 0x47]], ['jpg', [0xff, 0xd8, 0xff]], ['gif', [0x47, 0x49, 0x46, 0x38]], ['webp', [0x52, 0x49, 0x46, 0x46]]];
const TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export async function saveFile(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 20 << 20) fail(413, 'Картинка больше 20 МБ'); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  const ext = (MAGIC.find(([, m]) => m.every((b, i) => buf[i] === b)) || [])[0];
  if (!ext || (ext === 'webp' && buf.toString('latin1', 8, 12) !== 'WEBP')) fail(400, 'В заметку можно вставить картинку PNG, JPEG, GIF или WebP');
  const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32) + '.' + ext;
  await fsp.mkdir(FILES, { recursive: true, mode: 0o700 });
  const p = path.join(FILES, name);
  if (!fs.existsSync(p)) await fsp.writeFile(p, buf, { mode: 0o600 });
  return { name, url: '/api/notes/files/' + name, size: buf.length };
}
export function sendFile(name, res) {
  const m = /^([a-f0-9]{32})\.(png|jpg|gif|webp)$/.exec(String(name));
  if (!m) fail(404, 'Нет такой картинки');
  const p = path.join(FILES, name);
  let st; try { st = fs.statSync(p); } catch { fail(404, 'Нет такой картинки'); }
  res.writeHead(200, { 'content-type': TYPES[m[2]], 'content-length': st.size, 'cache-control': 'private, max-age=31536000, immutable', 'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff' });
  fs.createReadStream(p).pipe(res);
}

/* ---------- из Telegram ---------- */
/** текст боту → заметка во «Входящих»: первая строка — название */
export function fromTelegram(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const first = t.split('\n')[0].replace(/^#+\s*/, '').replace(/[[\]|#^\\]/g, ' ').replace(/\s+/g, ' ').trim();
  const title = (first.length > 60 ? first.slice(0, 57).replace(/\s+\S*$/, '') + '…' : first) || 'Из Telegram';
  return create({ title, body: t, folder: INBOX }, { log: false });
}

export function startNotes() {
  const purge = () => { try { emptyTrash(TRASH_DAYS); } catch (e) { console.error('notes:', e.message); } };
  purge();
  setInterval(purge, 6 * 3600e3).unref();
}
