// VPN: настройки, устройства (API для владельца) и публичная ссылка-подписка /sub/<ключ>.
import { config } from '../lib/config.js';
import { fail } from '../lib/http.js';
import * as A from '../lib/auth.js';
import { scoped } from '../lib/access.js';

/** гость без права «VPN — управление» видит только свои устройства */
const isGuest = (u) => scoped(u, 'vpn', 'admin');
import * as V from '../lib/vpn.js';
import * as N from '../lib/vpn-nodes.js';
import { devicePage, osFromUa } from '../lib/vpn-page.js';

const ownerOnly = (ctx) => { if (isGuest(ctx.user)) fail(403, 'Нет прав: управление VPN', 'forbidden'); };
const reqHost = (req) => String(req.headers.host || '').replace(/[^\w.:[\]-]/g, '');
const base = (req) => (config.domain ? 'https://' + config.domain : (req.headers['x-forwarded-proto'] === 'https' ? 'https://' : 'http://') + (reqHost(req) || 'localhost'));
const meta = (ctx) => ({ ip: ctx.ip, ua: ctx.ua });
/** устройство, которое можно трогать: владельцу — любое, гостю — только своё (чужое для него «не существует») */
const mine = (ctx) => {
  const d = V.deviceOf(ctx.params.id);
  if (isGuest(ctx.user) && d.user_id !== ctx.user.user_id) fail(404, 'Нет такого устройства');
  return d;
};
/** гость меняет у своего устройства только название и платформу; лимиты, срок, серверы и выключение — владелец */
const GUEST_FIELDS = ['name', 'platform'];
const bodyFor = (ctx) => (isGuest(ctx.user) ? Object.fromEntries(GUEST_FIELDS.filter((k) => ctx.body[k] !== undefined).map((k) => [k, ctx.body[k]])) : ctx.body);
function withLinks(ctx, d) {
  const links = V.links(d, reqHost(ctx.req));
  return { device: V.view(d), sub: base(ctx.req) + '/sub/' + d.token, links, vless: links[0] ? links[0].link : '', name: V.label(d) };
}

export function registerVpn(r) {
  r.get('/api/vpn', async (ctx) => (isGuest(ctx.user) ? V.guestOverview(ctx.user.user_id, reqHost(ctx.req)) : V.overview(reqHost(ctx.req))));
  r.get('/api/vpn/stats', (ctx) => {
    const dev = ctx.query.get('device');
    if (dev && isGuest(ctx.user)) mine({ ...ctx, params: { id: dev } });
    return V.stats({ range: ctx.query.get('range') || '24h', device: dev ? +dev : null, userId: isGuest(ctx.user) ? ctx.user.user_id : null });
  });
  r.put('/api/vpn', async (ctx) => { ownerOnly(ctx); await V.update(ctx.body, meta(ctx)); return V.overview(reqHost(ctx.req)); });
  r.post('/api/vpn/restart', async (ctx) => { ownerOnly(ctx); await V.restart(); return V.overview(reqHost(ctx.req)); });
  r.post('/api/vpn/devices', async (ctx) => withLinks(ctx, await V.addDevice(ctx.user.user_id, bodyFor(ctx), meta(ctx))));
  r.get('/api/vpn/devices/:id', (ctx) => withLinks(ctx, mine(ctx)));
  r.put('/api/vpn/devices/:id', async (ctx) => { mine(ctx); return withLinks(ctx, await V.updateDevice(ctx.params.id, bodyFor(ctx), meta(ctx))); });
  r.post('/api/vpn/devices/:id/rotate', async (ctx) => { mine(ctx); return withLinks(ctx, await V.rotateDevice(ctx.params.id, meta(ctx))); });
  r.del('/api/vpn/devices/:id', async (ctx) => { mine(ctx); await V.removeDevice(ctx.params.id, meta(ctx)); return { ok: true }; });

  r.put('/api/vpn/rules', async (ctx) => { ownerOnly(ctx); return { rules: await V.setRules(ctx.body, meta(ctx)) }; });
  r.post('/api/vpn/sni-check', async (ctx) => {
    ownerOnly(ctx);
    const node = +ctx.body.node || 0;
    return { results: node ? await N.sniCheck(node, ctx.body.hosts) : await V.sniCheck(ctx.body.hosts) };
  });
  // узлы: свои серверы как дополнительные точки выхода
  r.post('/api/vpn/nodes', async (ctx) => { ownerOnly(ctx); return { node: N.view(await N.add(ctx.body, meta(ctx))) }; });
  r.put('/api/vpn/nodes/:id', async (ctx) => { ownerOnly(ctx); return { node: N.view(await N.update(ctx.params.id, ctx.body, meta(ctx))) }; });
  r.post('/api/vpn/nodes/:id/reinstall', async (ctx) => { ownerOnly(ctx); return { node: N.view(await N.reinstall(ctx.params.id, ctx.body, meta(ctx))) }; });
  r.post('/api/vpn/nodes/:id/forget-hostkey', (ctx) => { ownerOnly(ctx); return { node: N.view(N.forgetHostKey(ctx.params.id)) }; });
  r.del('/api/vpn/nodes/:id', async (ctx) => { ownerOnly(ctx); await N.remove(ctx.params.id, ctx.query.get('wipe') === '1', meta(ctx)); return { ok: true }; });
}

/* ---------- /sub/<ключ>: браузеру — страница устройства, VPN-клиенту — подписка ---------- */
const CLIENT_UA = /hiddify|v2ray|sing-?box|clash|mihomo|stash|streisand|happ|nekobox|nekoray|shadowrocket|foxray|v2box|karing|xray|quantumult|surge|loon/i;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
export async function serveSub(req, res, token, ip) {
  const url = new URL(req.url, 'http://x');
  const key = 'sub:' + ip;
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (A.throttled(key)) return send(429, 'text/plain; charset=utf-8', 'Слишком много попыток\n');
  const d = V.byToken(token);
  if (!d) { A.noteFail(key); return send(404, 'text/plain; charset=utf-8', 'Ссылка недействительна — попроси новую у владельца\n'); }
  const subUrl = base(req) + '/sub/' + d.token;
  const ua = req.headers['user-agent'] || '';
  const format = url.searchParams.get('format') || '';
  const browser = !format && !CLIENT_UA.test(ua) && /mozilla/i.test(ua) && /text\/html/.test(req.headers.accept || '');
  const usable = V.isUsable(d);
  if (browser) return send(200, 'text/html; charset=utf-8', devicePage({ d, url: subUrl, usable, platform: osFromUa(ua) || d.platform }));
  if (req.method === 'GET') V.markFetched(d);
  const info = {
    'profile-title': 'base64:' + b64(V.label(d)),
    'profile-update-interval': '12',
    'profile-web-page-url': subUrl,
    'subscription-userinfo': `upload=${d.up}; download=${d.down}; total=${d.limit_bytes || 0}; expire=${d.expires ? Math.floor(d.expires / 1000) : 0}`,
  };
  if (format === 'json') {
    const cfg = usable ? V.clientConfig(d, reqHost(req), { node: url.searchParams.get('node') }) : null;
    if (!cfg) return send(403, 'text/plain; charset=utf-8', 'Устройство отключено\n');
    return send(200, 'application/json; charset=utf-8', JSON.stringify(cfg, null, 2), { ...info, 'content-disposition': 'attachment; filename="workspace-vpn.json"' });
  }
  const links = usable ? V.links(d, reqHost(req)).map((x) => x.link) : [];
  if (format === 'plain') return send(200, 'text/plain; charset=utf-8', links.join('\n') + '\n', info);
  return send(200, 'text/plain; charset=utf-8', b64(links.join('\n')), info);
}
