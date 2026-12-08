// «Серверы»: список, создание, управление, консоль, порты, плагины, server.properties.
import os from 'node:os';
import * as V from '../lib/servers.js';
import { fail } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { guardUpgrade } from './term.js';
import { rejectUpgrade } from '../lib/ws.js';
import { pipeJob } from './code.js';
import { isGuest, scoped, serverPerms, seesServer, guestConsole } from '../lib/access.js';

/** гость с правом «Серверы — создавать и настраивать» видит всё, как владелец */
const limited = (u) => scoped(u, 'servers', 'manage');

const id = (ctx) => +ctx.params.id;
const who = (ctx) => (isGuest(ctx.user) ? ' — гость ' + ctx.user.username : '');
const act = (fn, kind) => async (ctx) => { const r = await fn(id(ctx)); logEvent('server-' + kind, { ip: ctx.ip, ua: ctx.ua, detail: (V.get(id(ctx)) || {}).name + who(ctx) }); return r; };
/** что видит гость: без переменных окружения и команд; пароль Redis — только с правом db; plus права */
function forGuest(ctx, s) {
  if (!limited(ctx.user)) return { ...s, access: null };
  const perms = [...serverPerms(ctx.user, s.id)];
  const cfg = { ...s.cfg };
  for (const k of ['env', 'cmd', 'args', 'jvm', 'stopCmd']) delete cfg[k];
  if (!perms.includes('db')) delete cfg.password;
  return { ...s, cfg, access: perms, javaPath: undefined };
}

export function registerServers(r) {
  r.get('/api/servers', async (ctx) => {
    const all = await V.list();
    const mine = all.filter((s) => seesServer(ctx.user, s.id));
    return { servers: mine.map((s) => forGuest(ctx, s)), firewall: limited(ctx.user) ? null : V.firewall(), ram: os.totalmem(), cores: os.cpus().length, guest: limited(ctx.user) };
  });
  r.get('/api/servers/meta', () => ({ kinds: V.KINDS, java: V.javaList(), ram: os.totalmem(), firewall: V.firewall(), dbs: V.dbAvailable() }));
  r.get('/api/servers/versions', async (ctx) => ({ versions: await V.versions(ctx.query.get('kind')) }));
  r.get('/api/servers/port', (ctx) => {
    const q = ctx.query;
    if (q.get('suggest')) return { port: V.suggestPort(q.get('suggest'), q.get('id') || null) };
    return V.portFree(q.get('port'), q.get('proto') || 'tcp', q.get('id') || null);
  });
  r.post('/api/servers', async (ctx) => ({ server: await V.create(ctx.body) }));
  r.get('/api/servers/:id', async (ctx) => ({ server: forGuest(ctx, await V.detail(id(ctx), ctx.query.get('fresh') === '1')) }));
  r.put('/api/servers/:id', (ctx) => ({ server: V.update(id(ctx), ctx.body) }));
  r.del('/api/servers/:id', (ctx) => V.remove(id(ctx), ctx.query.get('files') === '1'));
  r.post('/api/servers/:id/start', act(V.start, 'start'));
  r.post('/api/servers/:id/stop', act(V.stop, 'stop'));
  r.post('/api/servers/:id/restart', act(V.restart, 'restart'));
  r.post('/api/servers/:id/kill', act(V.kill, 'kill'));
  r.post('/api/servers/:id/command', (ctx) => { if (isGuest(ctx.user)) logEvent('server-command', { ip: ctx.ip, ua: ctx.ua, detail: (V.get(id(ctx)) || {}).name + who(ctx) + ': ' + String(ctx.body.cmd || '').slice(0, 100) }); return V.command(id(ctx), ctx.body.cmd); });
  r.post('/api/servers/:id/install', (ctx) => V.install(id(ctx), ctx.body.version));
  r.post('/api/servers/:id/eula', (ctx) => V.acceptEula(id(ctx)));
  r.post('/api/servers/:id/deps', (ctx) => V.deps(id(ctx)));
  r.get('/api/servers/:id/properties', (ctx) => V.properties(id(ctx)));
  r.put('/api/servers/:id/properties', (ctx) => V.setProperties(id(ctx), ctx.body.props || {}));
  r.get('/api/servers/:id/plugins', (ctx) => V.plugins(id(ctx)));
  r.post('/api/servers/:id/plugins', (ctx) => V.addPlugin(id(ctx), ctx.body.from));
  r.post('/api/servers/:id/plugins/toggle', (ctx) => V.togglePlugin(id(ctx), ctx.body.name));
  // базы данных; host — адрес, по которому браузер открыл Workspace: подставляется в строки подключения
  const host = (ctx) => String(ctx.req.headers.host || 'localhost').replace(/:\d+$/, '').replace(/[^\w.:[\]-]/g, '');
  r.get('/api/servers/:id/db', (ctx) => V.dbInfo(id(ctx), host(ctx)));
  r.post('/api/servers/:id/db/databases', (ctx) => V.dbCreate(id(ctx), host(ctx), ctx.body));
  r.del('/api/servers/:id/db/databases/:name', (ctx) => V.dbDrop(id(ctx), host(ctx), ctx.params.name));
  r.post('/api/servers/:id/db/users', (ctx) => V.dbUser(id(ctx), host(ctx), ctx.body));
  r.del('/api/servers/:id/db/users/:name', (ctx) => V.dbDropUser(id(ctx), host(ctx), ctx.params.name));
  r.post('/api/servers/:id/db/password', (ctx) => V.dbPassword(id(ctx), host(ctx), ctx.body.user));
  r.post('/api/servers/:id/db/backup', (ctx) => V.dbBackup(id(ctx), host(ctx), ctx.body.db));
  r.post('/api/servers/:id/db/restore', (ctx) => V.dbRestore(id(ctx), host(ctx), ctx.body.db, ctx.body.file));
}

/** WebSocket /api/servers/console?id=<сервер>[&deps=1] — вывод и ввод консоли */
export function serversUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/servers/console') return rejectUpgrade(socket, 404, 'Not Found');
  const deps = url.searchParams.get('deps') === '1';
  const ws = guardUpgrade(req, socket, head, (u) => !deps && guestConsole(u, url.searchParams.get('id')));
  if (!ws) return;
  const s = V.get(url.searchParams.get('id'));
  if (!s) { ws.json({ t: 'error', code: 'gone', msg: 'Нет такого сервера' }); ws.close(4004, 'gone'); return; }
  const job = (url.searchParams.get('deps') === '1' ? 'srvdeps-' : 'srv-') + s.id;
  pipeJob(ws, job, { input: true }).catch((e) => { ws.json({ t: 'error', code: e.code || null, msg: e.status ? e.message : 'Ошибка на сервере' }); ws.close(4000, 'error'); });
}
