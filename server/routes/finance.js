// Финансы: конверты, операции, цель «Переезд», курсы. Гостям — только по праву «Финансы» из конструктора (access.js).
import * as F from '../lib/finance.js';

export function registerFinance(r) {
  r.get('/api/finance', () => F.overview());
  r.post('/api/finance/rates', async () => { await F.refreshRates(true); return F.overview(); });
  r.post('/api/finance/envelopes', (ctx) => ({ envelope: F.createEnvelope(ctx.body) }));
  r.put('/api/finance/envelopes/order', (ctx) => F.reorder(ctx.body.ids));
  r.put('/api/finance/envelopes/:id', (ctx) => ({ envelope: F.updateEnvelope(ctx.params.id, ctx.body) }));
  r.del('/api/finance/envelopes/:id', (ctx) => F.removeEnvelope(ctx.params.id));
  r.get('/api/finance/ops', (ctx) => F.ops({ env: ctx.query.get('env'), limit: ctx.query.get('limit'), before: ctx.query.get('before') }));
  r.post('/api/finance/ops', (ctx) => F.addOp(ctx.body));
  r.post('/api/finance/move', (ctx) => F.move(ctx.body));
  r.del('/api/finance/ops/:id', (ctx) => F.removeOp(ctx.params.id));
  r.put('/api/finance/goal', (ctx) => F.setGoal(ctx.body));
}
