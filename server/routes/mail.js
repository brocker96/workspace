// Почта: домены, ящики, пересылки, DNS-записи — только владельцу (гостям раздел закрыт в access.js).
import { fail } from '../lib/http.js';
import { isGuest } from '../lib/access.js';
import * as M from '../lib/mail.js';

const owner = (ctx) => { if (isGuest(ctx.user)) fail(403, 'Только для владельца', 'forbidden'); };
const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });

export function registerMail(r) {
  r.get('/api/mail', (ctx) => { owner(ctx); return M.overview(); });
  r.post('/api/mail/sync', async (ctx) => { owner(ctx); await M.sync(); return M.overview(); });
  r.post('/api/mail/domains', async (ctx) => { owner(ctx); return { domain: await M.addDomain(ctx.body, meta(ctx)) }; });
  r.del('/api/mail/domains/:id', async (ctx) => { owner(ctx); await M.removeDomain(ctx.params.id, meta(ctx)); return { ok: true }; });
  r.get('/api/mail/domains/:id/dns', (ctx) => { owner(ctx); return M.dnsRecords(ctx.params.id); });
  r.post('/api/mail/domains/:id/dns-check', async (ctx) => { owner(ctx); return M.dnsCheck(ctx.params.id); });
  r.post('/api/mail/mailboxes', async (ctx) => { owner(ctx); return M.addMailbox(ctx.body, meta(ctx)); });
  r.put('/api/mail/mailboxes/:id', async (ctx) => { owner(ctx); return M.updateMailbox(ctx.params.id, ctx.body, meta(ctx)); });
  r.del('/api/mail/mailboxes/:id', async (ctx) => { owner(ctx); await M.removeMailbox(ctx.params.id, meta(ctx)); return { ok: true }; });
  r.post('/api/mail/aliases', async (ctx) => { owner(ctx); return { alias: await M.addAlias(ctx.body, meta(ctx)) }; });
  r.put('/api/mail/aliases/:id', async (ctx) => { owner(ctx); return { alias: await M.updateAlias(ctx.params.id, ctx.body, meta(ctx)) }; });
  r.del('/api/mail/aliases/:id', async (ctx) => { owner(ctx); await M.removeAlias(ctx.params.id, meta(ctx)); return { ok: true }; });
}
