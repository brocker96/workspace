// Рабочий стол: только владелец (гостям /api/desktop закрыт — см. access.js). Установка программ — с 2FA.
import * as D from '../lib/desktop.js';

export function registerDesktop(r) {
  r.post('/api/desktop/enter', (ctx) => D.entered(ctx));
  r.post('/api/desktop/unlock', (ctx) => D.unlock(ctx, ctx.body.password));
  r.get('/api/desktop/apps', () => ({ items: D.apps() }));
  r.get('/api/desktop/apt/featured', () => D.featured());
  r.get('/api/desktop/apt/search', (ctx) => D.search(ctx.query.get('q')));
  r.get('/api/desktop/apt/show', (ctx) => D.show(String(ctx.query.get('pkg') || '')));
  r.get('/api/desktop/apt/job', (ctx) => ({ ...D.status(ctx.query.get('from')), sudo: D.sudoLeft(ctx) }));
  r.post('/api/desktop/apt', (ctx) => D.start(ctx, ctx.body || {}));
}
