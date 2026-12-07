// Доступ к панели: шлюз, пропуска WireGuard, VPN-ключи с доступом к панели. Только владелец.
import { fail } from '../lib/http.js';
import { isGuest } from '../lib/access.js';
import * as G from '../lib/gate.js';

const ownerOnly = (ctx) => { if (isGuest(ctx.user)) fail(403, 'Только для владельца', 'forbidden'); };
const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });

export function registerGate(r) {
  r.get('/api/gate', (ctx) => { ownerOnly(ctx); return G.overview(ctx.req); });
  r.put('/api/gate', (ctx) => { ownerOnly(ctx); return G.update(ctx.body, ctx.req, meta(ctx)); });
  r.post('/api/gate/peers', (ctx) => { ownerOnly(ctx); return G.addPeer(ctx.body.userId || ctx.user.user_id, ctx.body.name, meta(ctx)); });
  r.put('/api/gate/peers/:id', (ctx) => { ownerOnly(ctx); return { peer: G.updatePeer(ctx.params.id, ctx.body, meta(ctx)) }; });
  r.post('/api/gate/peers/:id/rotate', (ctx) => { ownerOnly(ctx); return G.rotatePeer(ctx.params.id, meta(ctx)); });
  r.del('/api/gate/peers/:id', (ctx) => { ownerOnly(ctx); G.removePeer(ctx.params.id, meta(ctx)); return { ok: true }; });
  r.put('/api/gate/devices/:id', async (ctx) => { ownerOnly(ctx); await G.setDevicePanel(ctx.params.id, !!ctx.body.panel, meta(ctx)); return G.overview(ctx.req); });
}
