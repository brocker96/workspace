// SFTP: файлы на других серверах. Подключение держится только в памяти процесса.
// Пароль или ключ присылает браузер (из хранилища паролей) при подключении; на диск не пишется.
// Ключ хоста запоминается при первом подключении (после подтверждения отпечатка) и сверяется дальше.
import crypto from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import ssh2 from 'ssh2';
import { db } from './db.js';
import { fail, HttpError } from './http.js';
import { parts, checkName, kindOf, sendRange, zipStream, TMP_PREFIX } from './files.js';

const { Client } = ssh2;
const P = path.posix;
const IDLE_MS = 15 * 60e3;

/* ---------- серверы ---------- */
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*|\d{1,3}(?:\.\d{1,3}){3}|\[?[0-9a-f:]+\]?)$/i;
function clean(b) {
  const name = String(b.name || '').trim().slice(0, 60);
  const host = String(b.host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const port = b.port == null || b.port === '' ? 22 : +b.port;
  const user = String(b.user || '').trim();
  const root = String(b.root || '').trim();
  const vault = b.vault ? String(b.vault) : null;
  if (!host || host.length > 253 || !HOST_RE.test(host)) fail(400, 'Адрес сервера выглядит неправильно');
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(400, 'Порт — число от 1 до 65535');
  if (!/^[a-z_][\w.@-]{0,63}$/i.test(user)) fail(400, 'Имя пользователя выглядит неправильно');
  if (root.length > 1024 || root.includes('\0')) fail(400, 'Неправильная папка');
  if (vault && !/^[\w-]{8,64}$/.test(vault)) fail(400, 'Неправильная ссылка на запись хранилища');
  return { name: name || user + '@' + host, host, port, user, root, vault };
}
const out = (r) => ({ ...r, connected: pool.has(r.id) });
export const hostsList = () => db.prepare('SELECT * FROM sftp_hosts ORDER BY name').all().map(out);
export function hostGet(id) {
  const r = typeof id === 'string' && db.prepare('SELECT * FROM sftp_hosts WHERE id = ?').get(id);
  if (!r) fail(404, 'Такого сервера нет');
  return r;
}
export function hostAdd(b) {
  const c = clean(b);
  const id = 'h' + crypto.randomBytes(6).toString('hex');
  db.prepare('INSERT INTO sftp_hosts (id, name, host, port, user, root, vault, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, c.name, c.host, c.port, c.user, c.root, c.vault, Date.now());
  return out(hostGet(id));
}
export function hostUpdate(id, b) {
  const old = hostGet(id);
  const c = clean({ ...old, ...b });
  // сменился адрес — старый ключ хоста больше не про этот сервер
  const keepKey = c.host === old.host && c.port === old.port ? old.hostkey : null;
  db.prepare('UPDATE sftp_hosts SET name = ?, host = ?, port = ?, user = ?, root = ?, vault = ?, hostkey = ? WHERE id = ?').run(c.name, c.host, c.port, c.user, c.root, c.vault, keepKey, id);
  disconnect(id);
  return out(hostGet(id));
}
export function hostDelete(id) { hostGet(id); disconnect(id); db.prepare('DELETE FROM sftp_hosts WHERE id = ?').run(id); }
export function forgetHostKey(id) { hostGet(id); disconnect(id); db.prepare('UPDATE sftp_hosts SET hostkey = NULL WHERE id = ?').run(id); }

/* ---------- подключения ---------- */
const pool = new Map(); // id → { conn, sftp, root, last }
setInterval(() => { for (const [id, c] of pool) if (Date.now() - c.last > IDLE_MS) disconnect(id); }, 60e3).unref();

function keyInfo(key) {
  const fp = 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
  let type = '';
  try { const n = key.readUInt32BE(0); if (n < 64) type = key.subarray(4, 4 + n).toString(); } catch { /* */ }
  return { fingerprint: fp, type };
}

export function disconnect(id) {
  const c = pool.get(id);
  if (!c) return false;
  pool.delete(id);
  try { c.conn.end(); } catch { /* */ }
  return true;
}

export function disconnectAll() { for (const id of [...pool.keys()]) disconnect(id); }

/** SSH-подключение с проверкой ключа хоста (общее для SFTP и терминала).
 * creds: { password } или { privateKey, passphrase }; trust — подтверждённый отпечаток для нового сервера */
export async function sshOpen(h, creds = {}, trust = null) {
  if (!creds.password && !creds.privateKey) fail(400, 'Нужен пароль или ключ', 'sftp-creds');
  if (creds.privateKey && (typeof creds.privateKey !== 'string' || creds.privateKey.length > 32768)) fail(400, 'Ключ выглядит неправильно');
  const conn = new Client();
  let seen = null;
  const ready = new Promise((resolve, reject) => {
    conn.once('ready', resolve);
    conn.once('error', reject);
    conn.once('close', () => reject(new Error('closed')));
  });
  try {
    conn.connect({
      host: h.host, port: h.port, username: h.user,
      password: creds.password || undefined,
      privateKey: creds.privateKey || undefined,
      passphrase: creds.passphrase || undefined,
      tryKeyboard: !!creds.password,
      readyTimeout: 15000, keepaliveInterval: 20000, keepaliveCountMax: 3,
      hostVerifier: (key) => {
        seen = keyInfo(key);
        if (h.hostkey) return h.hostkey === seen.fingerprint;
        return !!trust && trust === seen.fingerprint;
      },
    });
    if (creds.password) conn.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => creds.password)));
  } catch (e) { fail(400, 'Ключ не читается: ' + e.message, 'sftp-key'); }
  try {
    await ready;
  } catch (e) {
    try { conn.end(); } catch { /* */ }
    if (seen && h.hostkey && seen.fingerprint !== h.hostkey) fail(409, 'Ключ сервера изменился! Это может быть подмена. Если ты переустанавливал сервер — сбрось запомненный ключ.', 'hostkey-changed', { ...seen, known: h.hostkey });
    if (seen && !h.hostkey && trust !== seen.fingerprint) fail(409, 'Первое подключение: сверь отпечаток ключа сервера', 'hostkey-new', seen);
    const m = String(e && e.message || e);
    if (/authentication methods failed/i.test(m)) fail(400, 'Сервер не принял логин, пароль или ключ', 'sftp-auth');
    if (/passphrase|encrypted/i.test(m)) fail(400, 'Ключ зашифрован — нужен пароль ключа', 'sftp-key');
    if (/Cannot parse privateKey|Unsupported key/i.test(m)) fail(400, 'Ключ не читается: ' + m, 'sftp-key');
    if (/ENOTFOUND|EAI_AGAIN/.test(m)) fail(502, 'Сервер не найден: ' + h.host);
    if (/ECONNREFUSED/.test(m)) fail(502, 'Порт ' + h.port + ' закрыт на ' + h.host);
    if (/Timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(m)) fail(504, 'Сервер не отвечает');
    fail(502, 'Не получилось подключиться: ' + m);
  }
  if (!h.hostkey && seen) db.prepare('UPDATE sftp_hosts SET hostkey = ? WHERE id = ?').run(seen.fingerprint, h.id);
  db.prepare('UPDATE sftp_hosts SET used = ? WHERE id = ?').run(Date.now(), h.id);
  return { conn, seen };
}

export async function connect(id, creds = {}, trust = null) {
  const h = hostGet(id);
  disconnect(id);
  const { conn, seen } = await sshOpen(h, creds, trust);
  const sftp = await new Promise((resolve, reject) => conn.sftp((e, s) => (e ? reject(e) : resolve(s)))).catch((e) => { conn.end(); fail(502, 'На сервере не включён SFTP: ' + e.message); });
  let root;
  try { root = await call(sftp, 'realpath', h.root || '.'); } catch (e) { conn.end(); fail(400, 'Папка «' + (h.root || '~') + '» на сервере не открывается'); }
  const c = { conn, sftp, root, last: Date.now() };
  pool.set(id, c);
  const drop = () => { if (pool.get(id) === c) pool.delete(id); };
  conn.on('close', drop); conn.on('error', drop);
  return { root, ...(seen || {}) };
}

/* ---------- операции ---------- */
function call(sftp, m, ...a) {
  return new Promise((resolve, reject) => sftp[m](...a, (e, v) => (e ? reject(e) : resolve(v))));
}
function mapErr(e, p) {
  if (e instanceof HttpError) return e;
  if (e && e.code === 2) return new HttpError(404, 'Не найдено: ' + p);
  if (e && e.code === 3) return new HttpError(403, 'Нет прав на сервере: ' + p);
  return new HttpError(502, 'Ошибка SFTP: ' + (e && e.message || e));
}

/** источник «удалённый сервер» с тем же набором операций, что и локальный */
export function source(id) {
  const h = hostGet(id);
  const c = pool.get(id);
  if (!c) fail(428, 'Нужно подключиться к «' + h.name + '»', 'sftp-connect', { id, name: h.name, vault: h.vault });
  c.last = Date.now();
  const { sftp, root } = c;
  const abs = (p) => P.join(root, ...parts(p));
  const rel = (a) => '/' + P.relative(root, a);
  const run = async (p, fn) => { try { return await fn(); } catch (e) { throw mapErr(e, p); } };
  const stat = (a) => call(sftp, 'stat', a);
  const exists = (a) => call(sftp, 'lstat', a).then(() => true, () => false);
  async function freeName(dirA, name) {
    if (!(await exists(P.join(dirA, name)))) return name;
    const ext = P.extname(name), base = name.slice(0, name.length - ext.length);
    for (let i = 1; i < 1000; i++) { const n = base + ' (' + i + ')' + ext; if (!(await exists(P.join(dirA, n)))) return n; }
    fail(409, 'Слишком много файлов с таким именем');
  }
  async function readdir(a) { return (await call(sftp, 'readdir', a)).filter((e) => e.filename !== '.' && e.filename !== '..' && !e.filename.startsWith(TMP_PREFIX)); }
  const item = (name, attrs) => { const dir = attrs.isDirectory(); return { name, dir, size: dir ? null : attrs.size, mtime: attrs.mtime * 1000, kind: kindOf(name, dir), link: attrs.isSymbolicLink() || undefined }; };
  async function move(from, to) {
    // posix-rename перезаписывает и работает атомарно; если расширения нет — обычный rename
    if (sftp.ext_openssh_rename) { try { return await call(sftp, 'ext_openssh_rename', from, to); } catch { /* ниже */ } }
    return call(sftp, 'rename', from, to);
  }
  async function rmTree(a) {
    const st = await call(sftp, 'lstat', a);
    if (st.isDirectory()) { for (const e of await call(sftp, 'readdir', a)) if (e.filename !== '.' && e.filename !== '..') await rmTree(P.join(a, e.filename)); await call(sftp, 'rmdir', a); }
    else await call(sftp, 'unlink', a);
  }
  async function copyTree(from, to) {
    const st = await call(sftp, 'lstat', from);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) { await call(sftp, 'mkdir', to); for (const e of await readdir(from)) await copyTree(P.join(from, e.filename), P.join(to, e.filename)); }
    else await pipeline(sftp.createReadStream(from), sftp.createWriteStream(to, { flags: 'wx', mode: st.mode & 0o777 }));
  }

  return {
    id, name: h.name, remote: true,
    async list(p) {
      const a = abs(p);
      return run(p, async () => {
        const items = [];
        for (const e of await readdir(a)) {
          let attrs = e.attrs;
          if (attrs.isSymbolicLink()) { try { attrs = await stat(P.join(a, e.filename)); attrs.isSymbolicLink = () => true; } catch { continue; } }
          items.push(item(e.filename, attrs));
        }
        return { path: rel(a), items };
      });
    },
    async info(p) { const a = abs(p); return run(p, async () => { const s = await stat(a); return { dir: s.isDirectory(), size: s.size, mtime: s.mtime * 1000 }; }); },
    open: (p) => sftp.createReadStream(abs(p)),
    async send(req, res, p, download) {
      const a = abs(p);
      const st = await run(p, () => stat(a));
      if (!st.isFile()) fail(400, 'Это не файл');
      return sendRange(req, res, { size: st.size, mtime: st.mtime * 1000, name: P.basename(a), download }, (start, end) => sftp.createReadStream(a, { start, end }));
    },
    async zip(res, paths, zipName) {
      const roots = paths.map(abs);
      for (const r of roots) await run(r, () => stat(r));
      return zipStream(res, zipName, async (add) => {
        async function walk(a, name) {
          const st = await call(sftp, 'lstat', a);
          if (st.isSymbolicLink()) return;
          await add(name, { dir: st.isDirectory(), mtime: st.mtime * 1000, open: () => sftp.createReadStream(a) });
          if (st.isDirectory()) for (const e of (await readdir(a)).sort((x, y) => (x.filename < y.filename ? -1 : 1))) await walk(P.join(a, e.filename), name + '/' + e.filename);
        }
        for (const r of roots) await walk(r, P.basename(r) || 'files');
      });
    },
    async upload(stream, dir, name, overwrite) {
      const segs = parts(name);
      if (!segs.length) fail(400, 'Нет имени файла');
      segs.forEach(checkName);
      let base = abs(dir);
      return run(dir, async () => {
        for (const s of segs.slice(0, -1)) {
          base = P.join(base, s);
          try { await call(sftp, 'mkdir', base); } catch { if (!(await stat(base)).isDirectory()) fail(409, 'Вместо папки лежит файл: ' + s); }
        }
        const fin = overwrite ? segs[segs.length - 1] : await freeName(base, segs[segs.length - 1]);
        const tmp = P.join(base, TMP_PREFIX + crypto.randomBytes(6).toString('hex'));
        try {
          await pipeline(stream, sftp.createWriteStream(tmp, { flags: 'wx', mode: 0o644 }));
          if (stream.aborted) fail(400, 'Загрузка прервана');
          await move(tmp, P.join(base, fin)).catch(async (e) => { if (!overwrite) throw e; await call(sftp, 'unlink', P.join(base, fin)); await call(sftp, 'rename', tmp, P.join(base, fin)); });
        } catch (e) { await call(sftp, 'unlink', tmp).catch(() => {}); throw e; }
        const st = await stat(P.join(base, fin));
        return { path: rel(P.join(base, fin)), name: fin, size: st.size };
      });
    },
    async mkdir(dir, name, free) {
      const d = abs(dir);
      return run(dir, async () => {
        let n = checkName(name);
        if (await exists(P.join(d, n))) { if (!free) fail(409, 'Такое имя уже есть'); n = await freeName(d, n); }
        await call(sftp, 'mkdir', P.join(d, n));
        return rel(P.join(d, n));
      });
    },
    async rename(p, newName) {
      const from = abs(p);
      if (from === root) fail(400, 'Корень переименовать нельзя');
      const to = P.join(P.dirname(from), checkName(newName));
      if (to === from) return rel(from);
      return run(p, async () => {
        if (await exists(to) && to.toLowerCase() !== from.toLowerCase()) fail(409, 'Такое имя уже есть');
        await call(sftp, 'rename', from, to);
        return rel(to);
      });
    },
    async moveMany(paths, dest, copy) {
      const d = abs(dest);
      return run(dest, async () => {
        if (!(await stat(d)).isDirectory()) fail(400, 'Назначение — не папка');
        const res = [];
        for (const p of paths) {
          const from = abs(p);
          if (from === root) fail(400, 'Корень переместить нельзя');
          if (d === from || d.startsWith(from + '/')) fail(400, 'Нельзя положить папку внутрь самой себя');
          if (!copy && P.dirname(from) === d) { res.push(rel(from)); continue; }
          const to = P.join(d, await freeName(d, P.basename(from)));
          if (copy) await copyTree(from, to); else await call(sftp, 'rename', from, to);
          res.push(rel(to));
        }
        return res;
      });
    },
    /** на удалённом сервере корзины нет — удаляем насовсем */
    async remove(paths) {
      let n = 0;
      for (const p of paths) {
        const a = abs(p);
        if (a === root) fail(400, 'Корень удалить нельзя');
        await run(p, () => rmTree(a));
        n++;
      }
      return n;
    },
    async readText(p) {
      const a = abs(p);
      return run(p, async () => {
        const st = await stat(a);
        if (!st.isFile()) fail(400, 'Это не файл');
        if (st.size > 2 * 1024 * 1024) fail(413, 'Файл больше 2 МБ — открой его скачиванием');
        const chunks = [];
        for await (const ch of sftp.createReadStream(a)) chunks.push(ch);
        const buf = Buffer.concat(chunks);
        if (buf.subarray(0, 8000).includes(0)) fail(415, 'Это двоичный файл');
        return { text: buf.toString('utf8'), mtime: st.mtime * 1000, size: st.size };
      });
    },
    async writeText(p, text, mtime) {
      if (typeof text !== 'string' || Buffer.byteLength(text) > 2 * 1024 * 1024) fail(413, 'Текст больше 2 МБ');
      const a = abs(p);
      return run(p, async () => {
        const st = await stat(a);
        if (!st.isFile()) fail(400, 'Это не файл');
        // у SFTP время с точностью до секунды
        if (mtime != null && Math.floor(mtime / 1000) !== st.mtime) fail(409, 'Файл изменился с момента открытия — обнови, чтобы не затереть чужие правки', 'conflict');
        const tmp = P.join(P.dirname(a), TMP_PREFIX + crypto.randomBytes(6).toString('hex'));
        try {
          await new Promise((resolve, reject) => { const w = sftp.createWriteStream(tmp, { flags: 'wx', mode: st.mode & 0o777 }); w.on('error', reject); w.on('close', resolve); w.end(Buffer.from(text, 'utf8')); });
          await move(tmp, a).catch(async () => { await call(sftp, 'unlink', a); await call(sftp, 'rename', tmp, a); });
        } catch (e) { await call(sftp, 'unlink', tmp).catch(() => {}); throw e; }
        return { mtime: (await stat(a)).mtime * 1000 };
      });
    },
    async search(from, q, limit = 300) {
      q = String(q || '').trim().toLowerCase();
      if (q.length < 2) fail(400, 'Минимум 2 символа');
      const results = [];
      const queue = [abs(from)];
      let seen = 0;
      while (queue.length && results.length < limit && seen < 20000) {
        const d = queue.shift();
        let list; try { list = await readdir(d); } catch { continue; }
        for (const e of list) {
          seen++;
          const a = P.join(d, e.filename);
          const dir = e.attrs.isDirectory();
          if (dir) queue.push(a);
          if (e.filename.toLowerCase().includes(q)) { results.push({ ...item(e.filename, e.attrs), path: rel(a), parent: rel(d) }); if (results.length >= limit) break; }
        }
      }
      return { results, truncated: results.length >= limit || seen >= 20000 };
    },
  };
}
