// Файлы на сервере: безопасные пути, листинг, отдача с Range, загрузка потоком,
// корзина, поиск, ZIP на лету (без сжатия, без зависимостей), ссылки для скачивания.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { db } from './db.js';
import { fail } from './http.js';

export const ROOT = path.resolve(process.env.WS_FILES_DIR || path.join(config.dataDir, 'files'));
const TRASH = path.join(config.dataDir, 'files-trash');
fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
fs.mkdirSync(TRASH, { recursive: true, mode: 0o700 });
const REAL_ROOT = fs.realpathSync(ROOT);
export const TRASH_DAYS = 30;
export const TMP_PREFIX = '.ws-upload-';

/* ---------- пути ---------- */
/** "/a/b" → ['a','b']; запрещены '..', '.', пустые и служебные имена */
export function parts(p) {
  const list = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean);
  for (const x of list) if (x === '.' || x === '..' || x.includes('\0') || x.length > 255) fail(400, 'Недопустимый путь');
  return list;
}
export const norm = (p) => '/' + parts(p).join('/');
export function checkName(name) {
  name = String(name || '').trim();
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name) || name.length > 255) fail(400, 'Недопустимое имя');
  if (name.startsWith(TMP_PREFIX)) fail(400, 'Недопустимое имя');
  return name;
}
const abs = (p) => path.join(ROOT, ...parts(p));
/** абсолютный путь существующего объекта, symlink наружу запрещён */
export async function real(p) {
  let r;
  try { r = await fsp.realpath(abs(p)); } catch { fail(404, 'Не найдено: ' + norm(p)); }
  if (r !== REAL_ROOT && !r.startsWith(REAL_ROOT + path.sep)) fail(403, 'Путь ведёт за пределы хранилища');
  return r;
}
/** путь для создания: родитель должен существовать и быть внутри */
async function target(dir, name) {
  const parent = await real(dir);
  const st = await fsp.stat(parent);
  if (!st.isDirectory()) fail(400, 'Это не папка');
  return path.join(parent, checkName(name));
}
const exists = (a) => fsp.lstat(a).then(() => true, () => false);
/** "отчёт.pdf" → "отчёт (1).pdf", если занято */
async function freeName(dirAbs, name) {
  if (!(await exists(path.join(dirAbs, name)))) return name;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 10000; i++) { const n = base + ' (' + i + ')' + ext; if (!(await exists(path.join(dirAbs, n)))) return n; }
  fail(409, 'Слишком много файлов с таким именем');
}
const relOf = (a) => '/' + path.relative(REAL_ROOT, a).split(path.sep).join('/');

/* ---------- типы ---------- */
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', heic: 'image/heic',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', m4v: 'video/mp4',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  pdf: 'application/pdf', zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar',
  json: 'application/json', html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', xml: 'application/xml',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const TEXT_EXT = new Set('txt md markdown log csv tsv ini conf cfg toml yaml yml env sh bash zsh fish py rb go rs java kt c h cpp hpp cs php pl lua sql js mjs cjs ts tsx jsx json jsonc css scss less html htm xml svg vue svelte dockerfile makefile gitignore editorconfig service rules properties gradle tf hcl nginx caddyfile srt vtt'.split(' '));
export function kindOf(name, isDir) {
  if (isDir) return 'dir';
  const ext = path.extname(name).slice(1).toLowerCase() || name.toLowerCase();
  const m = MIME[ext] || '';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXT.has(ext)) return 'text';
  if (/^(zip|gz|tar|7z|rar|tgz|xz|bz2)$/.test(ext)) return 'archive';
  if (/^(docx?|odt|rtf|xlsx?|ods|pptx?|odp)$/.test(ext)) return 'doc';
  return 'file';
}
// встраиваем только то, что не исполняет скрипты; html/svg/js — только скачиванием или как text/plain
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp|x-icon)|video\/|audio\/|application\/pdf$)/;
export function contentType(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  const m = MIME[ext] || (TEXT_EXT.has(ext) ? 'text/plain' : 'application/octet-stream');
  const inline = INLINE.test(m);
  if (!inline && (m.startsWith('text/') || TEXT_EXT.has(ext) || m === 'application/json' || m === 'application/xml' || m === 'image/svg+xml')) return { type: 'text/plain; charset=utf-8', inline: true };
  return { type: m, inline };
}
export function disposition(kind, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return kind + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(name);
}

/* ---------- листинг ---------- */
export async function list(p) {
  const dir = await real(p);
  const st = await fsp.stat(dir);
  if (!st.isDirectory()) fail(400, 'Это не папка');
  const names = await fsp.readdir(dir);
  const items = [];
  await Promise.all(names.filter((n) => !n.startsWith(TMP_PREFIX)).map(async (name) => {
    try {
      const ls = await fsp.lstat(path.join(dir, name));
      let s = ls, link = false;
      if (ls.isSymbolicLink()) { link = true; try { s = await fsp.stat(path.join(dir, name)); } catch { return; } }
      const isDir = s.isDirectory();
      items.push({ name, dir: isDir, size: isDir ? null : s.size, mtime: s.mtimeMs, kind: kindOf(name, isDir), link: link || undefined });
    } catch { /* исчез между readdir и stat */ }
  }));
  return { path: relOf(dir), items };
}

/* ---------- отдача файла с Range ---------- */
export async function send(req, res, a, name, opts = {}) {
  const st = await fsp.stat(a);
  if (!st.isFile()) fail(400, 'Это не файл');
  return sendRange(req, res, { size: st.size, mtime: st.mtimeMs, name, ...opts }, (start, end) => fs.createReadStream(a, { start, end }));
}
/** общая отдача для любых источников: open(start, end) → поток байтов */
export async function sendRange(req, res, { size, mtime, name, download = false, extraHeaders = {} }, open) {
  const ct = contentType(name);
  const headers = {
    'content-type': ct.type,
    'accept-ranges': 'bytes',
    'cache-control': 'private, no-cache',
    'last-modified': new Date(mtime).toUTCString(),
    'content-disposition': disposition(download || !ct.inline ? 'attachment' : 'inline', name),
    // даже если что-то откроется во вкладке — без скриптов и без доступа к нашему origin
    // (PDF — без sandbox: иначе Chrome не покажет встроенный просмотрщик; он и так изолирован)
    'content-security-policy': (ct.type === 'application/pdf' ? '' : 'sandbox; ') + "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'",
    'x-frame-options': 'SAMEORIGIN',
    ...extraHeaders,
  };
  let start = 0, end = size - 1, status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && size > 0) {
    if (m[1] === '') { start = Math.max(0, size - +m[2]); } else { start = +m[1]; if (m[2] !== '') end = Math.min(+m[2], size - 1); }
    if (start > end || start >= size) { res.writeHead(416, { 'content-range': 'bytes */' + size }); return res.end(); }
    status = 206;
    headers['content-range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['content-length'] = size ? end - start + 1 : 0;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !size) return res.end();
  await pipeline(open(start, end), res).catch(() => {});
}

/* ---------- изменения ---------- */
export async function mkdir(dir, name, free) {
  let t = await target(dir, name);
  if (await exists(t)) { if (!free) fail(409, 'Такое имя уже есть'); t = path.join(path.dirname(t), await freeName(path.dirname(t), path.basename(t))); }
  await fsp.mkdir(t);
  return relOf(t);
}
/** загрузка потоком: name может содержать подпапки (загрузка папки целиком) */
export async function upload(req, dir, name, overwrite) {
  const segs = parts(name);
  if (!segs.length) fail(400, 'Нет имени файла');
  segs.forEach(checkName);
  let base = await real(dir);
  for (const s of segs.slice(0, -1)) {
    const d = path.join(base, s);
    try { await fsp.mkdir(d); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    base = await real(relOf(d));
    if (!(await fsp.stat(base)).isDirectory()) fail(409, 'Вместо папки лежит файл: ' + s);
  }
  const want = segs[segs.length - 1];
  const fin = overwrite ? want : await freeName(base, want);
  const tmp = path.join(base, TMP_PREFIX + crypto.randomBytes(6).toString('hex'));
  try {
    await pipeline(req, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o660 }));
    if (req.aborted) fail(400, 'Загрузка прервана');
    await fsp.rename(tmp, path.join(base, fin));
  } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
  const st = await fsp.stat(path.join(base, fin));
  return { path: relOf(path.join(base, fin)), name: fin, size: st.size };
}
export async function rename(p, newName) {
  const from = await real(p);
  if (from === REAL_ROOT) fail(400, 'Корень переименовать нельзя');
  const to = path.join(path.dirname(from), checkName(newName));
  if (to === from) return relOf(from);
  if (await exists(to) && to.toLowerCase() !== from.toLowerCase()) fail(409, 'Такое имя уже есть');
  await fsp.rename(from, to);
  return relOf(to);
}
async function copyTree(from, to) {
  const st = await fsp.lstat(from);
  if (st.isSymbolicLink()) return; // ссылки не копируем
  if (st.isDirectory()) {
    await fsp.mkdir(to);
    for (const n of await fsp.readdir(from)) await copyTree(path.join(from, n), path.join(to, n));
  } else await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
}
/** переместить или скопировать список путей в папку; занятые имена получают «(1)» */
export async function moveMany(paths, dest, copy) {
  const d = await real(dest);
  if (!(await fsp.stat(d)).isDirectory()) fail(400, 'Назначение — не папка');
  const out = [];
  for (const p of paths) {
    const from = await real(p);
    if (from === REAL_ROOT) fail(400, 'Корень переместить нельзя');
    if (d === from || d.startsWith(from + path.sep)) fail(400, 'Нельзя положить папку внутрь самой себя');
    if (!copy && path.dirname(from) === d) { out.push(relOf(from)); continue; }
    const to = path.join(d, await freeName(d, path.basename(from)));
    if (copy) await copyTree(from, to);
    else await fsp.rename(from, to).catch(async (e) => { if (e.code !== 'EXDEV') throw e; await copyTree(from, to); await fsp.rm(from, { recursive: true }); });
    out.push(relOf(to));
  }
  return out;
}

/* ---------- корзина ---------- */
async function sizeOf(a, budget = { n: 20000 }) {
  const st = await fsp.lstat(a);
  if (!st.isDirectory()) return st.size;
  let s = 0;
  for (const n of await fsp.readdir(a)) { if (--budget.n < 0) return null; const x = await sizeOf(path.join(a, n), budget); if (x == null) return null; s += x; }
  return s;
}
export async function trash(paths) {
  const now = Date.now();
  let n = 0;
  for (const p of paths) {
    const from = await real(p);
    if (from === REAL_ROOT) fail(400, 'Корень удалить нельзя');
    const id = crypto.randomBytes(9).toString('base64url');
    const st = await fsp.lstat(from);
    const size = await sizeOf(from).catch(() => null);
    await fsp.mkdir(path.join(TRASH, id), { mode: 0o700 });
    await fsp.rename(from, path.join(TRASH, id, 'item')).catch(async (e) => { if (e.code !== 'EXDEV') throw e; await copyTree(from, path.join(TRASH, id, 'item')); await fsp.rm(from, { recursive: true }); });
    db.prepare('INSERT INTO file_trash (id, name, orig, dir, size, ts) VALUES (?, ?, ?, ?, ?, ?)').run(id, path.basename(from), relOf(path.dirname(from)), st.isDirectory() ? 1 : 0, size, now);
    n++;
  }
  return n;
}
export const trashList = () => db.prepare('SELECT * FROM file_trash ORDER BY ts DESC').all().map((r) => ({ ...r, dir: !!r.dir }));
export async function restore(id) {
  const r = db.prepare('SELECT * FROM file_trash WHERE id = ?').get(id);
  if (!r) fail(404, 'В корзине такого нет');
  let dir;
  try { dir = await real(r.orig); } catch { dir = REAL_ROOT; } // исходной папки нет — в корень
  const to = path.join(dir, await freeName(dir, r.name));
  await fsp.rename(path.join(TRASH, id, 'item'), to);
  await fsp.rm(path.join(TRASH, id), { recursive: true, force: true });
  db.prepare('DELETE FROM file_trash WHERE id = ?').run(id);
  return relOf(to);
}
export async function purge(id) {
  const rows = id ? db.prepare('SELECT id FROM file_trash WHERE id = ?').all(id) : db.prepare('SELECT id FROM file_trash').all();
  for (const r of rows) { await fsp.rm(path.join(TRASH, r.id), { recursive: true, force: true }); db.prepare('DELETE FROM file_trash WHERE id = ?').run(r.id); }
  return rows.length;
}
export async function purgeOld() {
  for (const r of db.prepare('SELECT id FROM file_trash WHERE ts < ?').all(Date.now() - TRASH_DAYS * 864e5)) await purge(r.id);
}

/* ---------- текст ---------- */
const TEXT_MAX = 2 * 1024 * 1024;
export async function readText(p) {
  const a = await real(p);
  const st = await fsp.stat(a);
  if (!st.isFile()) fail(400, 'Это не файл');
  if (st.size > TEXT_MAX) fail(413, 'Файл больше 2 МБ — открой его скачиванием');
  const buf = await fsp.readFile(a);
  if (buf.subarray(0, 8000).includes(0)) fail(415, 'Это двоичный файл');
  return { text: buf.toString('utf8'), mtime: st.mtimeMs, size: st.size };
}
export async function writeText(p, text, mtime) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > TEXT_MAX) fail(413, 'Текст больше 2 МБ');
  const a = await real(p);
  const st = await fsp.stat(a);
  if (!st.isFile()) fail(400, 'Это не файл');
  if (mtime != null && Math.abs(st.mtimeMs - mtime) > 1) fail(409, 'Файл изменился с момента открытия — обнови, чтобы не затереть чужие правки', 'conflict');
  const tmp = path.join(path.dirname(a), TMP_PREFIX + crypto.randomBytes(6).toString('hex'));
  await fsp.writeFile(tmp, text, { mode: st.mode & 0o777 });
  await fsp.rename(tmp, a);
  return { mtime: (await fsp.stat(a)).mtimeMs };
}

/* ---------- дерево папок: одним вызовом вместо обхода по одной (для ИИ и подсказок) ---------- */
export async function tree(from = '/', { depth = 3, files = false, max = 400 } = {}) {
  const start = await real(from);
  const lines = [];
  let more = false;
  async function walk(dir, level, pad) {
    if (lines.length >= max) { more = true; return; }
    let ents; try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    ents = ents.filter((e) => !e.name.startsWith(TMP_PREFIX) && !e.name.startsWith('.')).sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name, 'ru'));
    const dirs = ents.filter((e) => e.isDirectory()), fl = files ? ents.filter((e) => !e.isDirectory()) : [];
    for (const e of dirs) {
      if (lines.length >= max) { more = true; return; }
      lines.push(pad + e.name + '/');
      if (level < depth) await walk(path.join(dir, e.name), level + 1, pad + '  ');
    }
    for (const e of fl.slice(0, 40)) { if (lines.length >= max) { more = true; return; } lines.push(pad + e.name); }
    if (fl.length > 40) lines.push(pad + '… ещё файлов: ' + (fl.length - 40));
  }
  await walk(start, 1, '');
  return { root: relOf(start), tree: lines.join('\n'), truncated: more };
}

/* ---------- поиск по имени ---------- */
const fold = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[\s_-]+/g, ' ').trim();
export async function search(from, q, limit = 300, { dirsOnly = false } = {}) {
  q = fold(q);
  if (q.length < 2) fail(400, 'Минимум 2 символа');
  const start = await real(from);
  const out = [];
  const queue = [start];
  let seen = 0;
  while (queue.length && out.length < limit && seen < 50000) {
    const dir = queue.shift();
    let names;
    try { names = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      seen++;
      if (e.name.startsWith(TMP_PREFIX)) continue;
      const a = path.join(dir, e.name);
      const isDir = e.isDirectory();
      if (isDir) queue.push(a);
      if ((!dirsOnly || isDir) && fold(e.name).includes(q)) {
        let st = null; try { st = await fsp.stat(a); } catch { continue; }
        out.push({ name: e.name, path: relOf(a), parent: relOf(dir), dir: isDir, size: isDir ? null : st.size, mtime: st.mtimeMs, kind: kindOf(e.name, isDir) });
        if (out.length >= limit) break;
      }
    }
  }
  return { results: out, truncated: out.length >= limit || seen >= 50000 };
}

/* ---------- место ---------- */
let usageCache = null;
export async function usage() {
  if (usageCache && usageCache.ts > Date.now() - 60e3) return usageCache.v;
  const sf = await fsp.statfs(ROOT);
  const used = await sizeOf(REAL_ROOT, { n: 200000 }).catch(() => null);
  const t = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(size), 0) s FROM file_trash').get();
  const v = { used, total: sf.blocks * sf.bsize, free: sf.bavail * sf.bsize, trash: { count: t.n, size: t.s } };
  usageCache = { ts: Date.now(), v };
  return v;
}
export const dropUsageCache = () => { usageCache = null; };

/* ---------- ZIP на лету (stored, data descriptor, UTF-8 имена) ---------- */
const CRC_T = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf, crc = 0) { crc = ~crc; for (let i = 0; i < buf.length; i++) crc = CRC_T[(crc ^ buf[i]) & 255] ^ (crc >>> 8); return ~crc >>> 0; }
function dosTime(ms) {
  const d = new Date(ms);
  const y = Math.max(1980, d.getFullYear());
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
/** ZIP с любого источника: walk(add) вызывает add(name, { dir, mtime, open }) для каждого объекта */
export async function zipStream(res, zipName, walk) {
  res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': disposition('attachment', zipName), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  let offset = 0;
  const central = [];
  const write = (buf) => new Promise((resolve, reject) => {
    if (res.destroyed) return reject(new Error('aborted'));
    offset += buf.length;
    if (res.write(buf)) resolve(); else res.once('drain', resolve);
  });
  async function add(name, { dir: isDir, mtime, open }) {
    if (offset > 0xfff00000) throw new Error('ZIP больше 4 ГБ — скачай частями');
    const nameBuf = Buffer.from(isDir ? name + '/' : name, 'utf8');
    const { time, date } = dosTime(mtime);
    const flags = 0x0800 | (isDir ? 0 : 0x0008);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt16LE(nameBuf.length, 26);
    const at = offset;
    await write(Buffer.concat([local, nameBuf]));
    let crc = 0, size = 0;
    if (!isDir) {
      for await (const chunk of open()) { crc = crc32(chunk, crc); size += chunk.length; await write(chunk); }
      if (size > 0xffffffff) throw new Error('Файл больше 4 ГБ — в ZIP не влезет');
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc, 4); dd.writeUInt32LE(size, 8); dd.writeUInt32LE(size, 12);
      await write(dd);
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x031e, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(0, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24);
    c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(isDir ? ((0o40755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, 38); c.writeUInt32LE(at, 42);
    central.push(Buffer.concat([c, nameBuf]));
  }
  try {
    await walk(add);
    const cd = Buffer.concat(central);
    const cdAt = offset;
    await write(cd);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Math.min(central.length, 0xffff), 8); end.writeUInt16LE(Math.min(central.length, 0xffff), 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(cdAt, 16);
    await write(end);
    res.end();
  } catch (e) { res.destroy(e); }
}
export async function zip(res, paths, zipName) {
  const roots = [];
  for (const p of paths) roots.push(await real(p));
  return zipStream(res, zipName, async (add) => {
    async function walk(a, name) {
      const st = await fsp.lstat(a);
      if (st.isSymbolicLink()) return;
      await add(name, { dir: st.isDirectory(), mtime: st.mtimeMs, open: () => fs.createReadStream(a) });
      if (st.isDirectory()) for (const n of (await fsp.readdir(a)).sort()) { if (!n.startsWith(TMP_PREFIX)) await walk(path.join(a, n), name + '/' + n); }
    }
    for (const r of roots) await walk(r, path.basename(r) || 'files');
  });
}

/* ---------- ссылки для скачивания ---------- */
export function shareCreate(p, days, maxDownloads) {
  const token = crypto.randomBytes(16).toString('base64url');
  const now = Date.now();
  const expires = days > 0 ? now + Math.min(365, days) * 864e5 : null;
  db.prepare('INSERT INTO file_shares (token, path, created, expires, max, count) VALUES (?, ?, ?, ?, ?, 0)').run(token, norm(p), now, expires, maxDownloads > 0 ? Math.min(100000, maxDownloads | 0) : null);
  return db.prepare('SELECT * FROM file_shares WHERE token = ?').get(token);
}
export const shareList = () => db.prepare('SELECT * FROM file_shares ORDER BY created DESC').all();
export const shareDelete = (t) => db.prepare('DELETE FROM file_shares WHERE token = ?').run(t).changes;
export function shareGet(token) {
  if (!/^[\w-]{20,30}$/.test(token)) return null;
  const s = db.prepare('SELECT * FROM file_shares WHERE token = ?').get(token);
  if (!s) return null;
  if (s.expires && s.expires < Date.now()) return null;
  if (s.max && s.count >= s.max) return null;
  return s;
}
export const shareHit = (token) => db.prepare('UPDATE file_shares SET count = count + 1, last = ? WHERE token = ?').run(Date.now(), token);
