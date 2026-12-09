// API файлов. Пути — относительно корня источника:
//   src=local (по умолчанию) — хранилище на этом сервере (WS_FILES_DIR, по умолчанию <данные>/files);
//   src=<id сервера> — папка на другом сервере по SFTP (см. lib/sftp.js).
import path from 'node:path';
import fsp from 'node:fs/promises';
import * as F from '../lib/files.js';
import * as S from '../lib/sftp.js';
import { fail } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';
import { notify, tg } from '../lib/telegram.js';

/** локальное хранилище с тем же набором операций, что и SFTP-источник */
const LOCAL = {
  id: 'local', name: 'Этот сервер', remote: false,
  list: (p) => F.list(p),
  info: async (p) => { const st = await fsp.stat(await F.real(p)); return { dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs }; },
  open: async (p) => (await import('node:fs')).createReadStream(await F.real(p)),
  send: async (req, res, p, download) => F.send(req, res, await F.real(p), path.posix.basename(F.norm(p)), { download }),
  zip: (res, paths, name) => F.zip(res, paths, name),
  upload: (stream, dir, name, overwrite) => F.upload(stream, dir, name, overwrite),
  mkdir: (dir, name, free) => F.mkdir(dir, name, free),
  rename: (p, name) => F.rename(p, name),
  moveMany: (paths, dest, copy) => F.moveMany(paths, dest, copy),
  remove: (paths) => F.trash(paths),
  readText: (p) => F.readText(p),
  writeText: (p, text, mtime) => F.writeText(p, text, mtime),
  search: (p, q) => F.search(p, q),
};
export const srcOf = (v) => (!v || v === 'local' ? LOCAL : S.source(String(v)));
const src = (ctx) => srcOf(ctx.query.get('src') || (ctx.body && ctx.body.src));
const q = (ctx, k) => ctx.query.get(k) || '/';
const list = (v) => { if (!Array.isArray(v) || !v.length || v.length > 1000) fail(400, 'Нужен список путей'); return v.map(String); };
const shareUrl = (t) => (config.domain ? 'https://' + config.domain : '') + '/s/' + t;
const shareOut = (s) => ({ ...s, url: shareUrl(s.token), name: path.posix.basename(s.path) || 'files' });
const done = (s, v) => { if (!s.remote) F.dropUsageCache(); return v; };

/* ---------- загрузка частями: части складываются во временный файл, последняя — отдаёт его в upload ---------- */
const PARTS = path.join(config.dataDir, 'uploads');
const CHUNK_MAX = 96 << 20;
/** дописать часть; вернёт путь к целому файлу, когда пришла последняя часть, иначе null */
async function chunk(ctx, up) {
  if (!/^[\w-]{16,64}$/.test(up)) fail(400, 'Неверный id загрузки');
  const off = Number(ctx.query.get('off')), total = Number(ctx.query.get('total'));
  const len = Number(ctx.req.headers['content-length']);
  if (![off, total, len].every(Number.isSafeInteger) || off < 0 || len < 0 || len > CHUNK_MAX || off + len > total) fail(400, 'Неверная часть файла');
  await fsp.mkdir(PARTS, { recursive: true, mode: 0o700 });
  // недокачанное больше суток назад — удаляем
  for (const f of await fsp.readdir(PARTS)) { const st = await fsp.stat(path.join(PARTS, f)).catch(() => null); if (st && st.mtimeMs < Date.now() - 86400e3) await fsp.rm(path.join(PARTS, f), { force: true }); }
  const file = path.join(PARTS, ctx.user.user_id + '-' + up + '.part');
  const have = (await fsp.stat(file).catch(() => ({ size: 0 }))).size;
  if (have !== off) fail(409, 'Часть не по порядку', 'upload-offset', { have });
  const { pipeline } = await import('node:stream/promises');
  const fs = await import('node:fs');
  let got = 0;
  ctx.req.on('data', (d) => { got += d.length; });
  await pipeline(ctx.req, fs.createWriteStream(file, { flags: off ? 'a' : 'w', mode: 0o600 }));
  if (got !== len) { await fsp.truncate(file, off).catch(() => {}); fail(400, 'Часть пришла не целиком'); }
  return off + len === total ? file : null;
}

/** копирование между источниками (этот сервер ⇄ SFTP или SFTP ⇄ SFTP) */
async function transfer(from, to, p, destDir) {
  const i = await from.info(p);
  const name = path.posix.basename(F.norm(p)) || 'files';
  if (i.dir) {
    const nd = await to.mkdir(destDir, name, true);
    for (const it of (await from.list(p)).items) if (!it.link) await transfer(from, to, path.posix.join(F.norm(p), it.name), nd);
    return nd;
  }
  return (await to.upload(await from.open(p), destDir, name, false)).path;
}

export function registerFiles(r) {
  r.get('/api/files/list', async (ctx) => src(ctx).list(q(ctx, 'path')));
  r.get('/api/files/usage', () => F.usage());
  r.get('/api/files/search', async (ctx) => src(ctx).search(q(ctx, 'path'), ctx.query.get('q')));

  // скачивание и просмотр (Range — для видео и докачки)
  r.get('/api/files/raw', async (ctx) => { await src(ctx).send(ctx.req, ctx.res, q(ctx, 'path'), ctx.query.get('dl') === '1'); });
  r.get('/api/files/zip', async (ctx) => {
    const s = src(ctx);
    const paths = ctx.query.getAll('p');
    if (!paths.length || paths.length > 1000) fail(400, 'Нечего упаковывать');
    const name = paths.length === 1 ? (path.posix.basename(F.norm(paths[0])) || 'files') + '.zip' : 'files-' + new Date().toISOString().slice(0, 10) + '.zip';
    await s.zip(ctx.res, paths, name);
  });

  // загрузка: тело запроса — сам файл, без JSON. Большие файлы — частями (up=<id>&off=<смещение>&total=<размер>):
  // Cloudflare и другие прокси не пропускают запросы больше 100 МБ
  r.put('/api/files/upload', async (ctx) => {
    const s = src(ctx);
    const up = ctx.query.get('up');
    if (!up) return done(s, await s.upload(ctx.req, q(ctx, 'path'), ctx.query.get('name'), ctx.query.get('overwrite') === '1'));
    const part = await chunk(ctx, up);
    if (!part) return { have: +ctx.query.get('off') + +(ctx.req.headers['content-length'] || 0) };
    try { return done(s, await s.upload((await import('node:fs')).createReadStream(part), q(ctx, 'path'), ctx.query.get('name'), ctx.query.get('overwrite') === '1')); }
    finally { await fsp.rm(part, { force: true }); }
  }, { raw: true });

  r.post('/api/files/mkdir', async (ctx) => { const s = src(ctx); return { path: await s.mkdir(ctx.body.path || '/', ctx.body.name) }; });
  r.post('/api/files/rename', async (ctx) => ({ path: await src(ctx).rename(ctx.body.path, ctx.body.name) }));
  r.post('/api/files/move', async (ctx) => {
    const s = src(ctx);
    const paths = list(ctx.body.paths);
    const to = ctx.body.to == null ? s : srcOf(ctx.body.to);
    if (to.id === s.id) return done(s, { paths: await s.moveMany(paths, ctx.body.dest || '/', !!ctx.body.copy) });
    // между разными источниками: копируем потоком, при переносе — потом удаляем исходное
    const out = [];
    for (const p of paths) out.push(await transfer(s, to, p, ctx.body.dest || '/'));
    if (!ctx.body.copy) await s.remove(paths);
    F.dropUsageCache();
    logEvent('files-transfer', { ip: ctx.ip, ua: ctx.ua, detail: s.name + ' → ' + to.name + ': ' + paths.length + ' шт.' });
    return { paths: out };
  });
  r.post('/api/files/delete', async (ctx) => {
    const s = src(ctx);
    const n = await s.remove(list(ctx.body.paths));
    logEvent('files-deleted', { ip: ctx.ip, ua: ctx.ua, detail: (s.remote ? s.name + ', насовсем: ' : '') + n + ' шт.: ' + ctx.body.paths.slice(0, 3).join(', ') });
    return done(s, s.remote ? { removed: n } : { trashed: n });
  });
  r.get('/api/files/text', async (ctx) => src(ctx).readText(q(ctx, 'path')));
  r.put('/api/files/text', async (ctx) => src(ctx).writeText(ctx.body.path, ctx.body.text, ctx.body.mtime));

  r.get('/api/files/trash', async () => { await F.purgeOld(); return { items: F.trashList(), days: F.TRASH_DAYS }; });
  r.post('/api/files/trash/:id/restore', async (ctx) => ({ path: await F.restore(ctx.params.id) }));
  r.del('/api/files/trash/:id', async (ctx) => { await F.purge(ctx.params.id); F.dropUsageCache(); return { ok: true }; });
  r.del('/api/files/trash', async () => { const n = await F.purge(); F.dropUsageCache(); return { removed: n }; });

  r.get('/api/files/shares', () => ({ shares: F.shareList().map(shareOut) }));
  r.post('/api/files/shares', async (ctx) => {
    if (src(ctx).remote) fail(400, 'Ссылки — только для файлов на этом сервере. Скопируй файл сюда.');
    await F.real(ctx.body.path);
    const s = F.shareCreate(ctx.body.path, +ctx.body.days || 0, +ctx.body.max || 0);
    logEvent('file-shared', { ip: ctx.ip, ua: ctx.ua, detail: s.path });
    return { share: shareOut(s) };
  });
  r.del('/api/files/shares/:token', (ctx) => ({ ok: !!F.shareDelete(ctx.params.token) }));

  /* ---------- SFTP-серверы ---------- */
  r.get('/api/files/hosts', () => ({ hosts: S.hostsList() }));
  r.post('/api/files/hosts', async (ctx) => ({ host: S.hostAdd(ctx.body) }));
  r.put('/api/files/hosts/:id', async (ctx) => ({ host: S.hostUpdate(ctx.params.id, ctx.body) }));
  r.del('/api/files/hosts/:id', (ctx) => { S.hostDelete(ctx.params.id); return { ok: true }; });
  r.post('/api/files/hosts/:id/forget-key', (ctx) => { S.forgetHostKey(ctx.params.id); logEvent('sftp-key-reset', { ip: ctx.ip, ua: ctx.ua, detail: ctx.params.id }); return { ok: true }; });
  r.post('/api/files/hosts/:id/connect', async (ctx) => {
    const b = ctx.body;
    const h = S.hostGet(ctx.params.id);
    try {
      const res = await S.connect(ctx.params.id, { password: b.password, privateKey: b.privateKey, passphrase: b.passphrase }, b.trust);
      logEvent('sftp-connect', { ip: ctx.ip, ua: ctx.ua, detail: h.user + '@' + h.host + ':' + h.port });
      return { ok: true, root: res.root };
    } catch (e) {
      if (e.code === 'hostkey-changed') {
        logEvent('sftp-hostkey-changed', { ip: ctx.ip, ua: ctx.ua, detail: h.host + ' ' + e.data.fingerprint });
        notify('⚠️ <b>Ключ SFTP-сервера изменился</b>\n' + tg.esc(h.user + '@' + h.host) + '\nПодключение отклонено. Если сервер не переустанавливали — это может быть подмена.', { mod: 'files', level: 'warn', url: '#/m/files' }).catch(() => {});
      }
      throw e;
    }
  });
  r.post('/api/files/hosts/:id/disconnect', (ctx) => ({ ok: S.disconnect(ctx.params.id) }));
}

/** публичная ссылка /s/<token>: файл отдаётся как есть, папка — ZIP-архивом */
const hitNotified = new Map();
export async function serveShare(req, res, token, ip) {
  const s = F.shareGet(token);
  const gone = () => { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end('Ссылка недействительна или истекла\n'); };
  if (!s) return gone();
  let a;
  try { a = await F.real(s.path); } catch { return gone(); }
  const st = await (await import('node:fs/promises')).stat(a);
  const name = path.posix.basename(s.path) || 'files';
  // считаем только полноценные скачивания, не докачку кусками
  const counts = req.method === 'GET' && (!req.headers.range || /^bytes=0-/.test(req.headers.range));
  if (counts) {
    F.shareHit(token);
    const last = hitNotified.get(token) || 0;
    if (Date.now() - last > 10 * 60e3) {
      hitNotified.set(token, Date.now());
      notify('📥 <b>Скачали по ссылке</b>\n' + tg.esc(name) + '\n<code>' + tg.esc(ip) + '</code>', { mod: 'files', url: '#/m/files' }).catch(() => {});
    }
  }
  if (st.isDirectory()) return F.zip(res, [s.path], name + '.zip');
  return F.send(req, res, a, name, { download: true });
}
