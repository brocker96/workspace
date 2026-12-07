// Учёба — только владельцу (гостям раздел закрыт белым списком в access.js).
import * as L from '../lib/learn.js';

const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });
export function registerLearn(r) {
  r.get('/api/learn', () => L.overview());
  r.put('/api/learn/settings', (ctx) => L.setSettings(ctx.body));
  r.post('/api/learn/import', (ctx) => L.importText(ctx.body.text, meta(ctx)), { limit: 21 << 20 });
  r.post('/api/learn/items', (ctx) => L.addItem(ctx.body));
  r.get('/api/learn/queue', (ctx) => L.queue({ src: ctx.query.get('src'), extraNew: ctx.query.get('extraNew') }));
  r.get('/api/learn/items/:id', (ctx) => L.getItem(ctx.params.id));
  r.put('/api/learn/items/:id', (ctx) => L.updateItem(ctx.params.id, ctx.body));
  r.del('/api/learn/items/:id', (ctx) => L.removeItem(ctx.params.id));
  r.post('/api/learn/items/:id/cards', (ctx) => L.addCard(ctx.params.id, ctx.body));
  r.get('/api/learn/items/:id/mistakes', (ctx) => L.mistakes(ctx.params.id));
  r.post('/api/learn/items/:id/check', (ctx) => L.check(ctx.params.id, ctx.body.question, ctx.body.response));
  r.post('/api/learn/items/:id/finish', (ctx) => L.finish(ctx.params.id, ctx.body), { limit: 4 << 20 });
  r.put('/api/learn/cards/:id', (ctx) => L.updateCard(ctx.params.id, ctx.body));
  r.del('/api/learn/cards/:id', (ctx) => L.removeCard(ctx.params.id));
  r.post('/api/learn/cards/:id/review', (ctx) => L.review(ctx.params.id, ctx.body.grade));
}
