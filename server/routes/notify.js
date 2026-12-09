// Уведомления: колокольчик, поток событий во вкладки, пуш на устройства, настройки по разделам.
// У каждого свои: гость видит только свои уведомления и свои устройства.
import { isGuest } from '../lib/access.js';
import * as N from '../lib/notify.js';

const uid = (ctx) => (isGuest(ctx.user) ? ctx.user.user_id : null);

export function registerNotify(r) {
  r.get('/api/notify', (ctx) => ({ items: N.list(uid(ctx), { before: ctx.query.get('before') }), ...N.summary(uid(ctx)), push: { key: N.vapid().pub, devices: N.devices(uid(ctx)) } }));
  r.get('/api/notify/events', (ctx) => N.stream(ctx, uid(ctx)));
  r.post('/api/notify/read', (ctx) => ({ unread: N.markRead(uid(ctx), ctx.body.ids) }));
  r.del('/api/notify', (ctx) => { N.clear(uid(ctx)); return { ok: true }; });
  r.put('/api/notify/prefs', (ctx) => ({ prefs: N.setPrefs(ctx.body, uid(ctx)) }));
  r.post('/api/notify/push', (ctx) => ({ devices: N.subscribe(ctx.body, uid(ctx), ctx.ua) }));
  r.post('/api/notify/push/remove', (ctx) => ({ devices: N.unsubscribe(ctx.body, uid(ctx)) }));
  r.post('/api/notify/test', async (ctx) => { await N.test(uid(ctx)); return { ok: true }; });
}
