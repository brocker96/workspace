// Рабочий стол: только владелец (гостям /api/desktop закрыт — см. access.js). Установка программ — с 2FA.
import fs from 'node:fs';
import * as D from '../lib/desktop.js';
import * as G from '../lib/gui.js';
import { guardUpgrade } from './term.js';
import { rejectUpgrade } from '../lib/ws.js';
import { clientIp, HttpError } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';

export function registerDesktop(r) {
  r.post('/api/desktop/enter', (ctx) => D.entered(ctx));
  r.post('/api/desktop/unlock', (ctx) => D.unlock(ctx, ctx.body.password));
  r.get('/api/desktop/apps', () => ({ items: D.apps() }));
  r.get('/api/desktop/apt/featured', () => D.featured());
  r.get('/api/desktop/apt/search', (ctx) => D.search(ctx.query.get('q')));
  r.get('/api/desktop/apt/show', (ctx) => D.show(String(ctx.query.get('pkg') || '')));
  r.get('/api/desktop/icon', (ctx) => D.icon(ctx));
  r.get('/api/desktop/apt/job', (ctx) => ({ ...D.status(ctx.query.get('from')), sudo: D.sudoLeft(ctx) }));
  r.post('/api/desktop/apt', (ctx) => D.start(ctx, ctx.body || {}));
  // графические программы: есть ли noVNC (рисует их в браузере) и открытые программы
  r.get('/api/desktop/gui', () => ({ items: G.list(), novnc: fs.existsSync(config.novncDir + '/core/rfb.js') }));
  r.del('/api/desktop/gui/:id', (ctx) => ({ ok: G.kill(ctx.params.id) }));
}

/* WebSocket /api/desktop/gui/ws — только владелец.
 *   новая программа: первым сообщением {t:'open', host, password|privateKey, passphrase, trust, cmd, w, h}
 *   вернуться:       ?id=<id>
 * Ответ {t:'ready'}; браузер присылает {t:'go'} — дальше двоичные кадры RFB туда и обратно. */
export function desktopUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/desktop/gui/ws' && url.pathname !== '/api/desktop/gui/audio') return rejectUpgrade(socket, 404, 'Not Found');
  const ws = guardUpgrade(req, socket, head, null);
  if (!ws) return;
  // звук программы — отдельный поток рядом с картинкой
  if (url.pathname === '/api/desktop/gui/audio') { G.attachAudio(String(url.searchParams.get('id') || ''), ws); return; }
  const id = url.searchParams.get('id');
  if (id) {
    if (!G.attach(id, ws)) { ws.json({ t: 'error', code: 'gone', msg: 'Программа уже закрыта' }); ws.close(4004, 'gone'); }
    return;
  }
  const ip = clientIp(req), ua = req.headers['user-agent'] || '';
  const timer = setTimeout(() => ws.close(4000, 'no open'), 30000);
  ws.once('message', async (data, binary) => {
    clearTimeout(timer);
    let m = null;
    if (!binary) { try { m = JSON.parse(data); } catch { /* */ } }
    if (!m || m.t !== 'open') { ws.close(4000, 'bad open'); return; }
    try {
      const s = await G.open(String(m.host || ''), { password: m.password, privateKey: m.privateKey, passphrase: m.passphrase }, m.trust, m.cmd, m.w, m.h);
      logEvent('desktop-gui', { ip, ua, detail: s.host.user + '@' + s.host.host + ': ' + s.cmd.slice(0, 200) });
      if (!ws.open) { G.kill(s.id); return; }
      G.attach(s.id, ws);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      ws.json({ t: 'error', code: e.code || null, msg: e instanceof HttpError ? e.message : 'Ошибка на сервере', data: e.data });
      ws.close(4000, 'error');
    }
  });
}

/** noVNC (пакет novnc на сервере Workspace) — только его core/ и vendor/, как обычная статика */
export function serveNovnc(req, res, p, serveStatic) {
  if (!/^\/novnc\/(core|vendor)\//.test(p)) return false;
  return serveStatic(req, res, p.slice('/novnc'.length), config.novncDir);
}
