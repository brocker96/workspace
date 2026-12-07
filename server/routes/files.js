// API файлов. Пути — относительно хранилища (WS_FILES_DIR, по умолчанию <данные>/files).
// Параметр src оставлен под будущие источники (SFTP-серверы); сейчас есть только local.
import path from 'node:path';
import * as F from '../lib/files.js';
import { fail } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';
import { notify, tg } from '../lib/telegram.js';

const src = (ctx) => { const s = ctx.query.get('src') || (ctx.body && ctx.body.src) || 'local'; if (s !== 'local') fail(400, 'Источник пока не поддерживается'); return s; };
const q = (ctx, k) => ctx.query.get(k) || '/';
const list = (v) => { if (!Array.isArray(v) || !v.length || v.length > 1000) fail(400, 'Нужен список путей'); return v.map(String); };
const shareUrl = (t) => (config.domain ? 'https://' + config.domain : '') + '/s/' + t;
const shareOut = (s) => ({ ...s, url: shareUrl(s.token), name: path.posix.basename(s.path) || 'files' });

export function registerFiles(r) {
  r.get('/api/files/list', async (ctx) => { src(ctx); return F.list(q(ctx, 'path')); });
  r.get('/api/files/usage', () => F.usage());
  r.get('/api/files/search', async (ctx) => { src(ctx); return F.search(q(ctx, 'path'), ctx.query.get('q')); });

  // скачивание и просмотр (Range — для видео и докачки)
  r.get('/api/files/raw', async (ctx) => {
    src(ctx);
    const p = q(ctx, 'path');
    await F.send(ctx.req, ctx.res, await F.real(p), path.posix.basename(F.norm(p)), { download: ctx.query.get('dl') === '1' });
  });
  r.get('/api/files/zip', async (ctx) => {
    src(ctx);
    const paths = ctx.query.getAll('p');
    if (!paths.length || paths.length > 1000) fail(400, 'Нечего упаковывать');
    const name = paths.length === 1 ? (path.posix.basename(F.norm(paths[0])) || 'files') + '.zip' : 'files-' + new Date().toISOString().slice(0, 10) + '.zip';
    await F.zip(ctx.res, paths, name);
  });

  // загрузка: тело запроса — сам файл, без JSON
  r.put('/api/files/upload', async (ctx) => {
    src(ctx);
    const out = await F.upload(ctx.req, q(ctx, 'path'), ctx.query.get('name'), ctx.query.get('overwrite') === '1');
    F.dropUsageCache();
    return out;
  }, { raw: true });

  r.post('/api/files/mkdir', async (ctx) => { src(ctx); return { path: await F.mkdir(ctx.body.path || '/', ctx.body.name) }; });
  r.post('/api/files/rename', async (ctx) => { src(ctx); return { path: await F.rename(ctx.body.path, ctx.body.name) }; });
  r.post('/api/files/move', async (ctx) => {
    src(ctx);
    const out = await F.moveMany(list(ctx.body.paths), ctx.body.dest || '/', !!ctx.body.copy);
    F.dropUsageCache();
    return { paths: out };
  });
  r.post('/api/files/delete', async (ctx) => {
    src(ctx);
    const n = await F.trash(list(ctx.body.paths));
    F.dropUsageCache();
    logEvent('files-deleted', { ip: ctx.ip, ua: ctx.ua, detail: n + ' шт.: ' + ctx.body.paths.slice(0, 3).join(', ') });
    return { trashed: n };
  });
  r.get('/api/files/text', async (ctx) => { src(ctx); return F.readText(q(ctx, 'path')); });
  r.put('/api/files/text', async (ctx) => { src(ctx); return F.writeText(ctx.body.path, ctx.body.text, ctx.body.mtime); });

  r.get('/api/files/trash', async () => { await F.purgeOld(); return { items: F.trashList(), days: F.TRASH_DAYS }; });
  r.post('/api/files/trash/:id/restore', async (ctx) => ({ path: await F.restore(ctx.params.id) }));
  r.del('/api/files/trash/:id', async (ctx) => { await F.purge(ctx.params.id); F.dropUsageCache(); return { ok: true }; });
  r.del('/api/files/trash', async () => { const n = await F.purge(); F.dropUsageCache(); return { removed: n }; });

  r.get('/api/files/shares', () => ({ shares: F.shareList().map(shareOut) }));
  r.post('/api/files/shares', async (ctx) => {
    src(ctx);
    await F.real(ctx.body.path);
    const s = F.shareCreate(ctx.body.path, +ctx.body.days || 0, +ctx.body.max || 0);
    logEvent('file-shared', { ip: ctx.ip, ua: ctx.ua, detail: s.path });
    return { share: shareOut(s) };
  });
  r.del('/api/files/shares/:token', (ctx) => ({ ok: !!F.shareDelete(ctx.params.token) }));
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
      notify('📥 <b>Скачали по ссылке</b>\n' + tg.esc(name) + '\n<code>' + tg.esc(ip) + '</code>').catch(() => {});
    }
  }
  if (st.isDirectory()) return F.zip(res, [s.path], name + '.zip');
  return F.send(req, res, a, name, { download: true });
}
