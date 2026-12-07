// Заметки — только владельцу (гостям раздел закрыт белым списком в access.js).
import * as N from '../lib/notes.js';
import { zipStream } from '../lib/files.js';
import * as T from '../lib/todo.js';
import { syncNote, syncAllNotes } from '../lib/learn.js';

const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });

export function registerNotes(r) {
  r.get('/api/notes', (ctx) => {
    const q = ctx.query;
    return N.list({ folder: q.has('folder') ? q.get('folder') : null, tag: q.get('tag'), q: q.get('q'), trash: q.get('trash') === '1', pinned: q.get('pinned') === '1' });
  });
  r.get('/api/notes/meta', () => N.meta());
  r.get('/api/notes/graph', () => N.graph());
  // строки «лицо :: оборот» в заметке — карточки в «Учёбе»: после каждой правки их обновляем
  const sync = (n) => { if (n && n.id) syncNote(n.id); return n; };
  r.post('/api/notes', (ctx) => sync(N.create(ctx.body, meta(ctx))), { limit: 3 << 20 });
  r.post('/api/notes/daily', (ctx) => N.daily(ctx.body.day));
  r.post('/api/notes/import', (ctx) => { const r = N.importNotes(ctx.body.notes, meta(ctx)); syncAllNotes(); return r; }, { limit: 60 << 20 });
  r.get('/api/notes/export', async (ctx) => { await N.exportZip(ctx.res, zipStream); });
  r.post('/api/notes/trash/empty', () => N.emptyTrash(0));
  r.post('/api/notes/folders', (ctx) => N.addFolder(ctx.body.path));
  r.put('/api/notes/folders', (ctx) => N.moveFolder(ctx.body.from, ctx.body.to));
  r.del('/api/notes/folders', (ctx) => N.removeFolder(ctx.query.get('path')));
  r.put('/api/notes/files', async (ctx) => N.saveFile(ctx.req), { raw: true });
  r.get('/api/notes/files/:name', async (ctx) => { N.sendFile(ctx.params.name, ctx.res); });
  // к заметке — задачи, которые на неё ссылаются [[…]]; переименование чинит ссылки и в задачах
  const withTasks = (n) => ({ ...n, tasks: n.deleted ? [] : T.linkedTo(n.title) });
  r.get('/api/notes/:id', (ctx) => withTasks(N.get(ctx.params.id)));
  r.put('/api/notes/:id', (ctx) => {
    const before = N.get(ctx.params.id).title;
    const n = N.update(ctx.params.id, ctx.body, meta(ctx));
    syncNote(n.id);
    if (n.title !== before && ctx.body.relink !== false) n.relinked += T.relinkNote(before, n.title);
    return withTasks(n);
  }, { limit: 3 << 20 });
  r.del('/api/notes/:id', (ctx) => N.remove(ctx.params.id, { forever: ctx.query.get('forever') === '1' }, meta(ctx)));
  r.post('/api/notes/:id/restore', (ctx) => sync(N.restore(ctx.params.id)));
  r.get('/api/notes/:id/versions', (ctx) => N.versions(ctx.params.id));
  r.get('/api/notes/:id/versions/:vid', (ctx) => N.version(ctx.params.id, ctx.params.vid));
}
