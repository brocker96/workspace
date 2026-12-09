// Терминал: список сессий, сохранённые команды и WebSocket /api/term/ws.
//   новая сессия:  /api/term/ws         → первым сообщением {t:'open', host, password|privateKey, passphrase, trust, cols, rows}
//   вернуться:     /api/term/ws?id=<id> → сразу {t:'ready'} и последний вывод
// Дальше: двоичные кадры — ввод/вывод терминала, текстовые — {t:'resize', cols, rows}.
import * as T from '../lib/term.js';
import { acceptUpgrade, rejectUpgrade } from '../lib/ws.js';
import { parseCookies, clientIp, fail, HttpError } from '../lib/http.js';
import { sessionFromToken, cookieName } from '../lib/auth.js';
import { getSetting, setSetting, logEvent } from '../lib/db.js';
import { config } from '../lib/config.js';
import { has } from '../lib/access.js';

/** гость видит только свои сессии терминала */
const uidOf = (u) => (u && u.role === 'guest' ? u.user_id ?? u.id : null);

const SNIP_MAX = 60;

export function registerTerm(r) {
  r.get('/api/term/sessions', (ctx) => ({ sessions: T.list(uidOf(ctx.user)), detachMinutes: T.DETACH_MINUTES }));
  r.del('/api/term/sessions/:id', (ctx) => ({ ok: T.kill(ctx.params.id, uidOf(ctx.user)) }));
  r.get('/api/term/snippets', () => ({ snippets: getSetting('term:snippets', []) }));
  r.put('/api/term/snippets', (ctx) => {
    const list = ctx.body.snippets;
    if (!Array.isArray(list) || list.length > SNIP_MAX) fail(400, 'Не больше ' + SNIP_MAX + ' команд');
    const clean = list.map((x) => ({ name: String(x.name || '').trim().slice(0, 60), cmd: String(x.cmd || '').slice(0, 4000), run: !!x.run })).filter((x) => x.cmd.trim());
    setSetting('term:snippets', clean);
    return { snippets: clean };
  });
}

/** разрешаем WebSocket только со своей же страницы: Origin должен совпадать с хостом (защита от CSRF через WS) */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return false;
  let u; try { u = new URL(o); } catch { return false; }
  return u.host === req.headers.host || (!!config.domain && u.host === config.domain);
}

/** общая проверка WebSocket: своя страница (Origin) и действующая сессия входа; null — уже отклонено */
/** allowGuest(user) — можно ли гостю; без него гостям WebSocket закрыт (терминал, «Код») */
export function guardUpgrade(req, socket, head, allowGuest) {
  if (!sameOrigin(req)) { rejectUpgrade(socket, 403, 'Forbidden'); return null; }
  const user = sessionFromToken(parseCookies(req)[cookieName()]);
  if (!user) { rejectUpgrade(socket, 401, 'Unauthorized'); return null; }
  if (user.role === 'guest' && !(allowGuest && allowGuest(user))) { rejectUpgrade(socket, 403, 'Forbidden'); return null; }
  const ws = acceptUpgrade(req, socket, head);
  if (ws) ws.user = user;
  return ws;
}

export function handleUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/term/ws') return rejectUpgrade(socket, 404, 'Not Found');
  const ws = guardUpgrade(req, socket, head, (u) => has(u, 'terminal', 'use'));
  if (!ws) return;
  const uid = uidOf(ws.user);
  const ip = clientIp(req), ua = req.headers['user-agent'] || '';
  const id = url.searchParams.get('id');
  if (id) {
    if (!T.attach(id, ws, uid)) { ws.json({ t: 'error', code: 'gone', msg: 'Сессия уже закрыта' }); ws.close(4004, 'gone'); }
    return;
  }
  const timer = setTimeout(() => ws.close(4000, 'no open'), 30000);
  ws.once('message', async (data, binary) => {
    clearTimeout(timer);
    let m = null;
    if (!binary) { try { m = JSON.parse(data); } catch { /* */ } }
    if (!m || m.t !== 'open') { ws.close(4000, 'bad open'); return; }
    try {
      const s = await T.open(String(m.host || ''), { password: m.password, privateKey: m.privateKey, passphrase: m.passphrase }, m.trust, m.cols, m.rows, uid);
      logEvent('term-open', { ip, ua, detail: s.host.user + '@' + s.host.host + ':' + s.host.port + (uid != null ? ' — гость ' + ws.user.username : '') });
      if (!ws.open) { T.kill(s.id); return; }
      T.attach(s.id, ws);
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      ws.json({ t: 'error', code: e.code || null, msg: e instanceof HttpError ? e.message : 'Ошибка на сервере', data: e.data });
      ws.close(4000, 'error');
    }
  });
}
