// Тест конструктора аккаунтов: гость без прав не проходит ни один маршрут API (перебор всех маршрутов из routes/*.js),
// разделы и действия включаются по одному, VPN/почта/серверы — «свои» или все по праву управления,
// ИИ — свои чаты без инструментов и без памяти владельца, терминал и задачи «Кода» — только свои.
// Запуск: node test/perms.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8823, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-perms-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (secret) => hotp(secret, Math.floor(Date.now() / 30000));

function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; const t = await r.text(); try { j = JSON.parse(t); } catch { j = { _text: t }; } if (Array.isArray(j)) j = { list: j }; j._status = r.status; return j;
  };
  c.ws = (q) => new Promise((resolve) => {
    const req = http.request(BASE + q, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), origin: BASE, cookie: c.cookie } });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve(101); });
    req.on('error', () => resolve(0));
    req.end();
  });
  return c;
}
const own = client();
async function guest(name, perms = {}) {
  const r = await own.api('POST', 'guests', { username: name, perms });
  const c = client(), token = r.link.split('/i/')[1];
  const s = await c.api('POST', 'invite/start', { token, password: name + ' strong password' });
  await c.api('POST', 'invite/finish', { ticket: s.ticket, code: code(s.secret) });
  c.id = r.guest.id;
  return c;
}
const setPerms = (g, perms) => own.api('PUT', 'guests/' + g.id, { perms });

// все маршруты API из исходников
function allRoutes() {
  const out = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'server/routes'))) {
    const src = fs.readFileSync(path.join(ROOT, 'server/routes', f), 'utf8');
    for (const m of src.matchAll(/r\.(get|post|put|del)\(\s*'(\/api\/[^']*)'/g)) out.push([{ del: 'DELETE' }[m[1]] || m[1].toUpperCase(), m[2]]);
  }
  return out;
}
// гостю без прав открыто только своё: аккаунт, сессии, оформление; и публичное (вход, приглашение, установка)
const OPEN = new Set(['GET /api/state', 'POST /api/logout', 'GET /api/me/sessions', 'DELETE /api/me/sessions/:id', 'POST /api/me/sessions/others', 'POST /api/me/password',
  'POST /api/me/recovery', 'GET /api/prefs']);

try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  const note = await own.api('POST', 'notes', { title: 'Личное владельца', body: 'секрет' });
  fs.writeFileSync(path.join(DATA, 'files/personal.txt'), 'личное');
  const g = await guest('support');
  let r = await g.api('GET', 'state');
  ok(r.user.role === 'guest' && JSON.stringify(r.user.perms) === '{}', 'state: гость без прав, perms пустые');
  r = await own.api('GET', 'guests');
  ok(r.modules && r.modules.notes && r.modules.servers.acts.manage && r.guests[0].perms, 'владельцу — список разделов и действий для конструктора');

  // перебор: гость без прав — нигде, кроме своего
  const routes = allRoutes();
  ok(routes.length > 150, 'маршрутов в исходниках: ' + routes.length);
  const leaks = [];
  for (const [m, p] of routes) {
    const key = m + ' ' + p;
    if (OPEN.has(key) || p.startsWith('/api/notify')) continue; // уведомления у каждого свои — проверяет test/notify.mjs
    const url = p.slice(5).replace(/:(\w+)/g, '1');
    const x = await g.api(m, url, m === 'GET' ? undefined : {});
    // 401 — публичный маршрут, который сам требует вход владельца/токен; 400/404 до прав — только у публичных
    if (x._status === 403 || x._status === 404 && /Нет такого|не найден|нет/i.test(x.error || '')) continue;
    if (x._status === 403) continue;
    leaks.push(key + ' → ' + x._status + ' ' + (x.error || '').slice(0, 60));
  }
  const pub = leaks.filter((l) => /\/api\/(login|setup|invite|gate|unlock|share|sub)/.test(l));
  const bad = leaks.filter((l) => !pub.includes(l));
  ok(!bad.length, 'гость без прав не проходит ни один маршрут' + (bad.length ? ':\n  ' + bad.join('\n  ') : ''));
  ok((await g.ws('/api/term/ws')) === 403 && (await g.ws('/api/code/lsp?path=/')) === 403, 'WebSocket терминала и «Кода» — закрыты');

  // заметки: смотреть, но не менять
  await setPerms(g, { notes: ['view'] });
  r = await g.api('GET', 'notes');
  ok(r._status === 200, 'notes.view: список заметок открыт');
  ok((await g.api('POST', 'notes', { title: 'x' }))._status === 403, 'notes.view: создать нельзя');
  ok((await g.api('DELETE', 'notes/' + note.note?.id || 1))._status === 403, 'notes.view: удалить нельзя');
  ok((await g.api('GET', 'tasks'))._status === 403, 'другие разделы так и закрыты');
  await setPerms(g, { notes: ['view', 'edit'] });
  r = await g.api('POST', 'notes', { title: 'От поддержки' });
  ok(r._status === 200, 'notes.edit: создать можно');
  r = await g.api('PUT', 'guests/' + g.id, { perms: { notes: ['view', 'edit'], guests: ['all'] } });
  ok(r._status === 403, 'гость не меняет права сам себе');
  await own.api('PUT', 'guests/' + g.id, { perms: { notes: ['view'], bogus: ['x'], vault: ['nope', 'view'] } });
  ok(JSON.stringify((await g.api('GET', 'state')).user.perms) === JSON.stringify({ notes: ['view'], vault: ['view'] }), 'неизвестные разделы и действия отбрасываются');

  // главная и мониторинг
  await setPerms(g, { home: ['view'] });
  ok((await g.api('GET', 'system'))._status === 200, 'home.view: сводка сервера');
  ok((await g.api('GET', 'monitor/overview'))._status === 403, 'home.view: мониторинг закрыт');
  await setPerms(g, { monitor: ['view'] });
  ok((await g.api('GET', 'monitor/overview'))._status === 200 && (await g.api('GET', 'system'))._status === 200, 'monitor.view: графики и сводка');
  ok((await g.api('POST', 'monitor/checks', { name: 'x', type: 'http', target: 'http://x' }))._status === 403, 'monitor.view: проверки не меняет');

  // файлы
  await setPerms(g, { files: ['view'] });
  r = await g.api('GET', 'files/list?path=/');
  ok(r._status === 200 && JSON.stringify(r).includes('personal.txt'), 'files.view: всё хранилище видно');
  ok((await g.api('PUT', 'files/text', { path: '/personal.txt', text: 'взлом' }))._status === 403, 'files.view: менять нельзя');
  ok((await g.api('GET', 'files/hosts'))._status === 403 && (await g.api('GET', 'files/list?path=/&src=1'))._status === 403, 'files.view: SFTP-хосты закрыты');
  await setPerms(g, { files: ['view', 'edit'] });
  r = await g.api('PUT', 'files/text', { path: '/personal.txt', text: 'ок' });
  ok(r._status === 200 && fs.readFileSync(path.join(DATA, 'files/personal.txt'), 'utf8') === 'ок', 'files.edit: запись');
  // «Код» сам по себе даёт файлы проекта (через хранилище)
  await setPerms(g, { code: ['view'] });
  ok((await g.api('GET', 'code/projects'))._status === 200 && (await g.api('GET', 'files/text?path=/personal.txt'))._status === 200, 'code.view: проекты и чтение файлов');
  ok((await g.api('PUT', 'files/text', { path: '/personal.txt', text: 'x' }))._status === 403 && (await g.api('POST', 'code/run', { path: '/', cmd: 'id' }))._status === 403, 'code.view: без записи и запуска');
  ok((await g.ws('/api/code/lsp?path=/')) === 101, 'code.view: языковой сервер открывается');
  ok((await g.ws('/api/code/job?id=srv-1')) === 403, 'code: консоль сервера через задачи — закрыта');

  // терминал
  await setPerms(g, { terminal: ['use'] });
  ok((await g.api('GET', 'term/sessions'))._status === 200 && (await g.ws('/api/term/ws')) === 101, 'terminal.use: сессии и WebSocket');

  // ИИ: свои чаты, без инструментов и памяти; настройки — без лишнего
  const oc = (await own.api('POST', 'ai/chats', { title: 'Чат владельца' }));
  await setPerms(g, { ai: ['chat'] });
  r = await g.api('GET', 'ai/settings');
  ok(r._status === 200 && r.guest === true && !r.instructions && !r.tools.length && !Object.keys(r.personas).length, 'ai.chat: настройки без пожеланий, характеров и инструментов');
  r = await g.api('GET', 'ai/chats');
  ok(r._status === 200 && !JSON.stringify(r).includes('Чат владельца'), 'ai.chat: чатов владельца не видно');
  const gc = await g.api('POST', 'ai/chats', { title: 'Чат поддержки' });
  ok(gc._status === 200 && gc.id, 'ai.chat: свой чат');
  ok((await g.api('GET', 'ai/chats/' + oc.id))._status === 404 && (await g.api('DELETE', 'ai/chats/' + oc.id))._status === 404, 'ai.chat: чужой чат — 404');
  ok(!JSON.stringify(await own.api('GET', 'ai/chats')).includes('Чат поддержки'), 'у владельца чат гостя не мешается');
  for (const [m, p] of [['GET', 'ai/memory'], ['PUT', 'ai/settings'], ['PUT', 'ai/providers/openai'], ['POST', 'ai/memory']]) ok((await g.api(m, p, m === 'GET' ? undefined : {}))._status === 403, 'ai.chat: ' + m + ' /api/' + p + ' — владельцу');

  // серверы: «все серверы» по праву раздела, управление — отдельно
  const s1 = (await own.api('POST', 'servers', { kind: 'python', name: 'Бот', sample: true, env: { TOKEN: 'секрет' } })).server;
  ok((await g.api('GET', 'servers'))._status === 403, 'без раздела «Серверы» список закрыт');
  await setPerms(g, { servers: ['view'] });
  r = await g.api('GET', 'servers');
  ok(r.servers.length === 1 && !r.servers[0].cfg.env && r.guest === true, 'servers.view: все серверы, без переменных окружения');
  ok((await g.api('POST', 'servers/' + s1.id + '/start'))._status === 403 && (await g.api('PUT', 'servers/' + s1.id, { name: 'x' }))._status === 403, 'servers.view: ни запуска, ни настроек');
  ok((await g.ws('/api/servers/console?id=' + s1.id)) === 403, 'servers.view: консоль закрыта');
  await setPerms(g, { servers: ['view', 'console'] });
  ok((await g.ws('/api/servers/console?id=' + s1.id)) === 101, 'servers.console: консоль открыта');
  await setPerms(g, { servers: ['manage'] });
  r = await g.api('GET', 'servers');
  ok(r.servers[0].cfg.env && r.servers[0].cfg.env.TOKEN === 'секрет' && r.guest === false, 'servers.manage: видит как владелец');
  ok((await g.api('PUT', 'servers/' + s1.id, { name: 'Бот 2' }))._status === 200, 'servers.manage: настройки');

  // VPN: без права — только свои; с правом — всё
  await setPerms(g, {});
  ok((await g.api('GET', 'vpn'))._status === 403, 'VPN не выдан — закрыт');
  await setPerms(g, { vpn: ['admin'] });
  r = await g.api('GET', 'vpn');
  ok(r._status === 200 && !r.guest, 'vpn.admin: обзор как у владельца');
  ok((await g.api('PUT', 'vpn/rules', {}))._status !== 403, 'vpn.admin: правила маршрутизации доступны');

  // почта
  await setPerms(g, {});
  ok((await g.api('GET', 'mail'))._status === 403, 'почта закрыта');
  await setPerms(g, { mail: ['admin'] });
  ok((await g.api('GET', 'mail'))._status === 200, 'mail.admin: домены и ящики');
  ok((await g.api('PUT', 'mail/web/1/notify', { on: true }))._status === 403, 'mail.admin: уведомления в Telegram владельца — нет');

  // владельческое — никогда
  await setPerms(g, Object.fromEntries(Object.entries(r = (await own.api('GET', 'guests')).modules).map(([k, v]) => [k, Object.keys(v.acts)])));
  for (const [m, p] of [['GET', 'guests'], ['GET', 'settings/telegram'], ['GET', 'me/events'], ['PUT', 'prefs'], ['GET', 'gate'], ['PUT', 'ai/settings'], ['GET', 'ai/memory']])
    ok((await g.api(m, p, m === 'GET' ? undefined : {}))._status === 403, 'все права, но ' + m + ' /api/' + p + ' — только владельцу');

  console.log('ВСЁ ПРОШЛО');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
