// Workspace — сервер. Запуск: node server/index.js
import http from 'node:http';
import { config } from './lib/config.js';
import { router, json, readJson, parseCookies, clientIp, securityHeaders, serveStatic, HttpError } from './lib/http.js';
import { sessionFromToken, cookieName, setupToken, hasOwner } from './lib/auth.js';
import { registerApi } from './routes/api.js';
import { registerMonitor } from './routes/monitor.js';
import { registerVault } from './routes/vault.js';
import { registerFiles, serveShare } from './routes/files.js';
import { registerTerm, handleUpgrade } from './routes/term.js';
import { registerCode, codeUpgrade } from './routes/code.js';
import { registerServers, serversUpgrade } from './routes/servers.js';
import { startSupervisor } from './lib/servers.js';
import { startMonitor, heartbeat, summaryHooks } from './lib/monitor.js';
import { startBot } from './lib/bot.js';
import { guard } from './lib/access.js';
import { registerGuests } from './routes/guests.js';
import { registerVpn, serveSub } from './routes/vpn.js';
import { startVpn } from './lib/vpn.js';
import { registerMail } from './routes/mail.js';
import { registerNotes } from './routes/notes.js';
import { startNotes } from './lib/notes.js';
import { registerTodo } from './routes/todo.js';
import { startTodo } from './lib/todo.js';
import { registerLearn } from './routes/learn.js';
import { registerAi } from './routes/ai.js';
import { registerGate } from './routes/gate.js';
import { registerFinance } from './routes/finance.js';
import { registerNotify } from './routes/notify.js';
import { registerDesktop, desktopUpgrade, serveNovnc } from './routes/desktop.js';
import { startBadges } from './lib/badges.js';
import { startFinance } from './lib/finance.js';
import { gate, upgradeOk, startGate } from './lib/gate.js';
import { startLearn } from './lib/learn.js';
import { startMail } from './lib/mail.js';
import { startWebmail } from './lib/webmail.js';

const r = router();
registerApi(r);
registerMonitor(r);
registerVault(r);
registerFiles(r);
registerTerm(r);
registerCode(r);
registerServers(r);
registerGuests(r);
registerVpn(r);
registerMail(r);
registerNotes(r);
registerTodo(r);
registerLearn(r);
registerAi(r);
registerGate(r);
registerFinance(r);
registerNotify(r);
registerDesktop(r);

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    // шлюз: без пропуска панель не видна (открыты только /hb/, /s/, /sub/ и двери /i/, /u/)
    if (gate(req, res, p)) return;
    // heartbeat от cron-задач: GET/POST/HEAD /hb/<токен>, без входа и cookie
    if (p.startsWith('/hb/')) {
      const okHb = /^\/hb\/[\w-]{10,64}$/.test(p) && heartbeat(p.slice(4));
      req.resume();
      res.writeHead(okHb ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(okHb ? 'OK\n' : 'Unknown\n');
    }
    // публичные ссылки на файлы
    if (p.startsWith('/s/') && (req.method === 'GET' || req.method === 'HEAD')) return await serveShare(req, res, p.slice(3), clientIp(req));
    // VPN: ссылка-подписка устройства (браузеру — страница с кнопками, клиенту — ключи)
    if (p.startsWith('/sub/') && (req.method === 'GET' || req.method === 'HEAD')) return await serveSub(req, res, p.slice(5), clientIp(req));
    if (p.startsWith('/api/')) {
      const m = r.match(req.method, p);
      if (!m) return json(res, 404, { error: 'Нет такого метода API' });
      // защита от CSRF: изменяющие запросы — только из нашего фронта (свой заголовок + SameSite=Strict cookie)
      if (req.method !== 'GET' && req.headers['x-ws'] !== '1') return json(res, 403, { error: 'Запрос отклонён' });
      const cookies = [];
      const ctx = {
        req, res, params: m.params, query: url.searchParams, ip: clientIp(req), ua: req.headers['user-agent'] || '',
        user: sessionFromToken(parseCookies(req)[cookieName()]),
        setCookie: (c) => cookies.push(c),
        body: req.method === 'GET' || m.route.opts.raw ? {} : await readJson(req, m.route.opts.limit),
      };
      if (!m.route.opts.public && !ctx.user) return json(res, 401, { error: 'Нужно войти', code: 'auth' });
      // гость: только белый список (свои серверы и их файлы), владелец — всё
      if (ctx.user && !m.route.opts.public) await guard(ctx, m.route.key);
      const out = await m.route.handler(ctx);
      if (res.headersSent) return;
      return json(res, 200, out == null ? { ok: true } : out, cookies.length ? { 'set-cookie': cookies } : {});
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Метод не поддерживается' });
    if (serveNovnc(req, res, p, serveStatic)) return;
    if (serveStatic(req, res, p)) return;
    // SPA: всё остальное — главная страница
    serveStatic(req, res, '/index.html') || json(res, 404, { error: 'Не найдено' });
  } catch (e) {
    if (e instanceof HttpError) return res.headersSent ? res.destroy() : json(res, e.status, { error: e.message, code: e.code, data: e.data });
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Ошибка на сервере' });
  }
});

// WebSocket терминала
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  if (!upgradeOk(req)) return socket.destroy();
  try { if (req.url.startsWith('/api/code/')) codeUpgrade(req, socket, head); else if (req.url.startsWith('/api/desktop/')) desktopUpgrade(req, socket, head); else if (req.url.startsWith('/api/servers/')) serversUpgrade(req, socket, head); else handleUpgrade(req, socket, head); } catch (e) { console.error(e); socket.destroy(); }
});

server.listen(config.port, config.host, () => {
  startMonitor();
  startBot();
  startSupervisor();
  startVpn();
  startMail();
  startWebmail();
  startNotes();
  startFinance();
  startBadges();
  startTodo(summaryHooks);
  startLearn(summaryHooks);
  startGate();
  console.log(`Workspace ${config.version} слушает http://${config.host}:${config.port}` + (config.domain ? ` (домен ${config.domain})` : ''));
  if (config.configFile) console.log('Конфиг: ' + config.configFile);
  if (!hasOwner()) {
    const t = setupToken();
    const base = config.domain ? 'https://' + config.domain : `http://${config.host}:${config.port}`;
    console.log('\n  Первый запуск. Открой и создай аккаунт:\n  ' + base + '/#/setup?token=' + t + '\n');
  }
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); process.exit(0); });
