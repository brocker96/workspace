// Почта: домены, ящики, пересылки, DNS-записи — только владельцу. Веб-почта — владельцу и гостям,
// которым владелец отдал ящик (гость видит только свои ящики; белый список маршрутов — в access.js).
import { fail } from '../lib/http.js';
import { isGuest as anyGuest, scoped } from '../lib/access.js';

/** гость без права «Почта — управление» видит только свои ящики */
const isGuest = (u) => scoped(u, 'mail', 'admin');
import * as M from '../lib/mail.js';
import * as WM from '../lib/webmail.js';

const owner = (ctx) => { if (isGuest(ctx.user)) fail(403, 'Нет прав: управление почтой', 'forbidden'); };
const realOwner = (ctx) => { if (anyGuest(ctx.user)) fail(403, 'Только для владельца', 'forbidden'); };
const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });

export function registerMail(r) {
  r.get('/api/mail', (ctx) => { owner(ctx); return M.overview(); });
  r.post('/api/mail/sync', async (ctx) => { owner(ctx); await M.sync(); return M.overview(); });
  r.post('/api/mail/domains', async (ctx) => { owner(ctx); return { domain: await M.addDomain(ctx.body, meta(ctx)) }; });
  r.del('/api/mail/domains/:id', async (ctx) => { owner(ctx); await M.removeDomain(ctx.params.id, meta(ctx)); return { ok: true }; });
  r.get('/api/mail/domains/:id/dns', (ctx) => { owner(ctx); return M.dnsRecords(ctx.params.id); });
  r.post('/api/mail/domains/:id/dns-check', async (ctx) => { owner(ctx); return M.dnsCheck(ctx.params.id); });
  r.post('/api/mail/domains/:id/deliverability', async (ctx) => { owner(ctx); return M.deliverability(ctx.params.id); });
  r.put('/api/mail/deliver', async (ctx) => { owner(ctx); return { deliver: await M.setDeliver(ctx.body) }; });
  r.post('/api/mail/deliver/test', async (ctx) => { owner(ctx); return M.testSend(ctx.body); });
  r.post('/api/mail/mailboxes', async (ctx) => { owner(ctx); return M.addMailbox(ctx.body, meta(ctx)); });
  r.put('/api/mail/mailboxes/:id', async (ctx) => { owner(ctx); return M.updateMailbox(ctx.params.id, ctx.body, meta(ctx)); });
  r.del('/api/mail/mailboxes/:id', async (ctx) => { owner(ctx); WM.drop(+ctx.params.id); await M.removeMailbox(ctx.params.id, meta(ctx)); return { ok: true }; });
  r.post('/api/mail/aliases', async (ctx) => { owner(ctx); return { alias: await M.addAlias(ctx.body, meta(ctx)) }; });
  r.put('/api/mail/aliases/:id', async (ctx) => { owner(ctx); return { alias: await M.updateAlias(ctx.params.id, ctx.body, meta(ctx)) }; });
  r.del('/api/mail/aliases/:id', async (ctx) => { owner(ctx); await M.removeAlias(ctx.params.id, meta(ctx)); return { ok: true }; });

  /* ---------- веб-почта ---------- */
  const box = (ctx) => {
    const b = WM.boxOf(ctx.params.box);
    if (isGuest(ctx.user) && b.user_id !== ctx.user.user_id) fail(404, 'Нет такого ящика');
    return b;
  };
  const folder = (ctx) => String(ctx.query.get('folder') || 'INBOX').slice(0, 300);
  const uid = (ctx) => { const u = +ctx.params.uid; if (!Number.isInteger(u) || u < 1) fail(400, 'Неверный номер письма'); return u; };
  const BIG = { limit: 40 << 20 };
  r.get('/api/mail/web', (ctx) => {
    const on = new Set(WM.notifyBoxes());
    const guest = isGuest(ctx.user);
    const list = guest ? M.guestBoxes(ctx.user.user_id) : M.overview().mailboxes;
    // уведомления в Telegram идут владельцу — гостю переключатель не показываем
    return { enabled: M.enabled(), guest, client: M.clientSettings(), boxes: list.map((b) => ({ id: b.id, addr: b.addr, display: b.display, name: b.name, active: b.active,
      quota_mb: b.quota_mb, used: b.used, guest: b.guest || null, notify: anyGuest(ctx.user) ? null : on.has(b.id) })) };
  });
  r.get('/api/mail/web/:box/folders', async (ctx) => ({ folders: await WM.folders(box(ctx)) }));
  r.get('/api/mail/web/:box/messages', async (ctx) => WM.messages(box(ctx), { folder: folder(ctx), page: ctx.query.get('page'), q: ctx.query.get('q'), unread: ctx.query.get('unread') === '1' }));
  r.get('/api/mail/web/:box/message/:uid', async (ctx) => { const m = await WM.message(box(ctx), folder(ctx), uid(ctx)); WM.poke(+ctx.params.box); return m; });
  r.get('/api/mail/web/:box/html/:uid', async (ctx) => { await WM.html(box(ctx), folder(ctx), uid(ctx), ctx.query.get('images') === '1', ctx.res); });
  r.get('/api/mail/web/:box/att/:uid/:i', async (ctx) => { await WM.attachment(box(ctx), folder(ctx), uid(ctx), +ctx.params.i, ctx.res); });
  r.get('/api/mail/web/:box/raw/:uid', async (ctx) => { await WM.raw(box(ctx), folder(ctx), uid(ctx), ctx.res); });
  r.post('/api/mail/web/:box/flags', async (ctx) => { await WM.flags(box(ctx), folder(ctx), ctx.body); WM.poke(+ctx.params.box); return { ok: true }; });
  r.post('/api/mail/web/:box/move', async (ctx) => { await WM.move(box(ctx), folder(ctx), ctx.body); WM.poke(+ctx.params.box); return { ok: true }; });
  r.post('/api/mail/web/:box/spam', async (ctx) => { const x = await WM.spam(box(ctx), folder(ctx), ctx.body); WM.poke(+ctx.params.box); return x; });
  // новый пароль для почтовой программы на телефоне — показывается один раз (и владельцу, и гостю для своего ящика)
  r.post('/api/mail/web/:box/password', async (ctx) => { const b = box(ctx); WM.drop(b.id); const r2 = await M.updateMailbox(b.id, { reset: true }, meta(ctx)); return { password: r2.password, addr: b.display, client: M.clientSettings() }; });
  r.post('/api/mail/web/:box/delete', async (ctx) => { await WM.remove(box(ctx), folder(ctx), ctx.body); WM.poke(+ctx.params.box); return { ok: true }; });
  r.post('/api/mail/web/:box/send', async (ctx) => WM.send(box(ctx), ctx.body), BIG);
  r.post('/api/mail/web/:box/draft', async (ctx) => WM.saveDraft(box(ctx), ctx.body), BIG);
  r.get('/api/mail/web/:box/draft/:uid', async (ctx) => WM.draft(box(ctx), uid(ctx)));
  r.put('/api/mail/web/:box/notify', (ctx) => { realOwner(ctx); box(ctx); WM.setNotify(ctx.params.box, !!ctx.body.on); return { ok: true }; });
}
