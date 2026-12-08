// Тест гостей: приглашение (пароль + 2FA + коды), вход, только свои серверы и только выданные права,
// файлы только в папке сервера (и без выхода через симлинк), закрытые разделы, WebSocket, отключение и удаление.
// Запуск: node test/guests.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8810, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-guest-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_SRV_TICK_MS: '300', WS_SRV_STOP_MS: '5000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (secret, shift = 0) => hotp(secret, Math.floor(Date.now() / 30000) + shift);

function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body, raw) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': raw ? 'application/octet-stream' : 'application/json', cookie: c.cookie }, body: raw || (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; try { j = await r.json(); } catch { j = {}; } j._status = r.status; return j;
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
const own = client(), g = client(), g2 = client();

try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  // два сервера: гостю — только первый
  const a = (await own.api('POST', 'servers', { kind: 'python', name: 'Бот друга', sample: true, env: { TOKEN: 'секрет' } })).server;
  const b = (await own.api('POST', 'servers', { kind: 'python', name: 'Мой', sample: true })).server;
  fs.writeFileSync(path.join(DATA, 'files/personal.txt'), 'личное');
  ok(a && b, 'владелец создал два сервера');

  // приглашение
  let r = await own.api('POST', 'guests', { username: 'friend', note: 'Вася', access: { [a.id]: ['console', 'power', 'files'] } });
  ok(r.link && /\/i\/[\w-]{20,}$/.test(r.link) && r.guest.state === 'invited', 'гость заведён, ссылка-приглашение (дверь /i/…)');
  const token = r.link.split('/i/')[1];
  const door = await fetch(r.link, { redirect: 'manual' });
  ok(door.status === 302 && door.headers.get('location') === '/#/invite?token=' + token, 'дверь /i/… ведёт на страницу приглашения');
  const gid = r.guest.id;
  ok((await own.api('POST', 'guests', { username: 'friend' }))._status === 409, 'повторный логин — отказ');
  r = await g.api('POST', 'login', { username: 'friend', password: '' });
  ok(r._status === 401, 'до принятия приглашения войти нельзя');
  r = await g.api('GET', 'invite?token=' + token);
  ok(r.username === 'friend' && r.owner === 'owner', 'ссылка открывается без входа: логин и кто пригласил');
  ok((await g.api('GET', 'invite?token=wrong'))._status === 404, 'чужой ключ приглашения не подходит');
  r = await g.api('POST', 'invite/start', { token, password: '123' });
  ok(r._status === 400, 'слабый пароль отклонён');
  r = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  ok(r.ticket && r.secret, 'пароль принят, выдан секрет 2FA');
  const gsecret = r.secret;
  ok((await g.api('POST', 'invite/finish', { ticket: r.ticket, code: '000000' }))._status === 400, 'неверный код 2FA');
  r = await g.api('POST', 'invite/finish', { ticket: r.ticket, code: code(gsecret) });
  ok(r.recovery && r.recovery.length >= 8 && g.cookie, 'приглашение принято: коды восстановления и вход');
  r = await g.api('GET', 'invite?token=' + token);
  ok(r._status === 404, 'ссылка одноразовая ' + JSON.stringify(r));
  r = await g.api('GET', 'state');
  ok(r.user.role === 'guest' && r.user.username === 'friend', 'state: роль guest');

  // видимость
  r = await g.api('GET', 'servers');
  ok(r.servers.length === 1 && r.servers[0].id === a.id && r.guest === true && r.firewall === null, 'в списке только выданный сервер');
  ok(!r.servers[0].cfg.env && r.servers[0].access.join() === 'console,power,files', 'без переменных окружения (токены), с правами');
  ok((await g.api('GET', 'servers/' + b.id))._status === 404, 'чужой сервер — 404');
  // закрытые разделы
  for (const [m, p, body] of [['GET', 'system'], ['GET', 'me/events'], ['GET', 'vault/items'], ['GET', 'monitor/overview'], ['GET', 'files/usage'], ['GET', 'code/projects'],
    ['POST', 'servers', { kind: 'python', name: 'x' }], ['PUT', 'servers/' + a.id, { name: 'x' }], ['DELETE', 'servers/' + a.id], ['POST', 'servers/' + a.id + '/deps'],
    ['POST', 'servers/' + a.id + '/plugins', { from: '/personal.txt' }], ['GET', 'guests'], ['GET', 'settings/telegram'], ['GET', 'files/trash'], ['POST', 'files/shares', { path: '/servers' }]]) {
    const x = await g.api(m, p, body);
    ok(x._status === 403 || x._status === 404, 'закрыто для гостя: ' + m + ' /api/' + p + ' → ' + x._status);
  }
  // запуск, консоль
  r = await g.api('POST', 'servers/' + a.id + '/start');
  ok(r.ok, 'право power: запуск');
  await sleep(1500);
  ok((await g.api('POST', 'servers/' + a.id + '/command', { cmd: 'hi' })).ok, 'право console: команда');
  ok(await g.ws('/api/servers/console?id=' + a.id) === 101, 'WebSocket консоли своего сервера');
  ok(await g.ws('/api/servers/console?id=' + b.id) === 403, 'WebSocket консоли чужого — 403');
  ok(await g.ws('/api/servers/console?deps=1&id=' + a.id) === 403, 'WebSocket установки зависимостей — 403');
  ok(await g.ws('/api/term/ws') === 403 && await g.ws('/api/code/job?id=x') === 403, 'терминал и «Код» по WebSocket — 403');
  ok(await own.ws('/api/term/ws') === 101, 'владельцу терминал доступен');
  ok((await g.api('POST', 'servers/' + b.id + '/start'))._status === 404, 'чужой сервер не запустить');
  // файлы
  r = await g.api('GET', 'files/list?path=' + encodeURIComponent(a.dir));
  ok(r.items && r.items.some((x) => x.name === 'main.py'), 'файлы своего сервера');
  ok((await g.api('GET', 'files/list?path=/'))._status === 403, 'корень хранилища — 403');
  ok((await g.api('GET', 'files/text?path=/personal.txt'))._status === 403, 'личный файл владельца — 403');
  ok((await g.api('GET', 'files/list?path=' + encodeURIComponent(b.dir)))._status === 403, 'папка чужого сервера — 403');
  ok((await g.api('GET', 'files/text?path=' + encodeURIComponent(a.dir + '/../../personal.txt')))._status === 400, 'выход через .. — отказ');
  r = await g.api('PUT', 'files/text', { path: a.dir + '/main.py', text: 'print("гость")\n' });
  ok(!r.error, 'правка файла в своём сервере');
  // песочница: код сервера пишет гость — пусть попробует дотянуться до чужого изнутри процесса
  const probe = [
    'import os, socket',
    'res = []',
    'def t(name, f):',
    '    try: f(); res.append(name + ":OPEN")',
    '    except Exception: res.append(name + ":DENY")',
    't("personal", lambda: open(' + JSON.stringify(path.join(DATA, 'files/personal.txt')) + ').read())',
    't("other", lambda: os.listdir(' + JSON.stringify(path.join(DATA, 'files', b.dir.slice(1))) + '))',
    't("db", lambda: open(' + JSON.stringify(path.join(DATA, 'workspace.sqlite')) + ', "rb").read(1))',
    't("sock", lambda: socket.socket(socket.AF_UNIX).connect(' + JSON.stringify(path.join(DATA, 'runner.sock')) + '))',
    't("own", lambda: open("main.py").read())',
    'res.append("procs:" + str(len([p for p in os.listdir("/proc") if p.isdigit()])))',
    'open("sbx.txt", "w").write(" ".join(res))',
  ].join('\n') + '\n';
  await g.api('PUT', 'files/text', { path: a.dir + '/main.py', text: probe });
  await g.api('POST', 'servers/' + a.id + '/restart');
  const sbx = path.join(DATA, 'files', a.dir.slice(1), 'sbx.txt');
  for (let i = 0; i < 80 && !fs.existsSync(sbx); i++) await sleep(200);
  const got = fs.existsSync(sbx) ? fs.readFileSync(sbx, 'utf8') : '(нет вывода)';
  ok(/personal:DENY/.test(got) && /other:DENY/.test(got) && /db:DENY/.test(got) && /sock:DENY/.test(got) && /own:OPEN/.test(got), 'песочница: код гостя видит только свою папку — ' + got);
  ok(+(/procs:(\d+)/.exec(got) || [0, 99])[1] <= 5, 'песочница: чужих процессов не видно');
  ok((await g.api('PUT', 'files/upload?path=' + encodeURIComponent(a.dir) + '&name=up.txt', null, 'abc')).path, 'загрузка в папку сервера');
  ok((await g.api('PUT', 'files/upload?path=/&name=up.txt', null, 'abc'))._status === 403, 'загрузка в корень — 403');
  ok((await g.api('POST', 'files/move', { paths: [a.dir + '/up.txt'], dest: '/' }))._status === 403, 'перенос наружу — 403');
  ok((await g.api('POST', 'files/move', { paths: ['/personal.txt'], dest: a.dir }))._status === 403, 'утащить чужой файл к себе — 403');
  ok((await g.api('POST', 'files/delete', { paths: [a.dir] }))._status === 403, 'удалить папку сервера целиком — 403');
  ok((await g.api('POST', 'files/rename', { path: a.dir, name: 'x' }))._status === 403, 'переименовать папку сервера — 403');
  ok((await g.api('GET', 'files/list?src=1&path=/'))._status === 403, 'SFTP-источники — 403');
  // симлинк наружу (могла создать программа сервера)
  fs.symlinkSync(path.join(DATA, 'files'), path.join(DATA, 'files', a.dir.slice(1), 'escape'));
  ok((await g.api('GET', 'files/text?path=' + encodeURIComponent(a.dir + '/escape/personal.txt')))._status === 403, 'симлинк за пределы папки сервера — 403');
  ok((await g.api('PUT', 'files/upload?path=' + encodeURIComponent(a.dir + '/escape') + '&name=z.txt', null, 'z'))._status === 403, 'запись через симлинк — 403');
  // права точечно
  await own.api('PUT', 'guests/' + gid, { access: { [a.id]: ['console'] } });
  ok((await g.api('POST', 'servers/' + a.id + '/stop'))._status === 403, 'без power — стоп запрещён (403)');
  ok((await g.api('GET', 'files/list?path=' + encodeURIComponent(a.dir)))._status === 403, 'без files — файлы закрыты');
  ok((await g.api('GET', 'servers/' + a.id)).server.access.join() === 'console', 'права обновились сразу');
  // журнал у владельца
  const ev = (await own.api('GET', 'me/events')).events;
  ok(ev.some((e) => e.kind === 'guest-joined') && ev.some((e) => e.kind === 'server-start' && /гость friend/.test(e.detail || '')), 'журнал: гость принят, запуск с пометкой «гость friend»');
  // выход гостя не трогает терминалы и SFTP владельца
  await own.api('POST', 'servers/' + a.id + '/stop');
  // повторный вход гостя (пароль + 2FA)
  r = await g2.api('POST', 'login', { username: 'friend', password: 'friend strong password' });
  r = await g2.api('POST', 'login/code', { ticket: r.ticket, code: code(gsecret, 1) });
  ok(r.ok, 'обычный вход гостя с паролем и 2FA');
  r = await own.api('GET', 'guests');
  ok(r.guests[0].state === 'active' && r.guests[0].sessions === 2 && r.guests[0].note === 'Вася', 'владелец видит гостя: активен, 2 сессии');
  // отключение
  await own.api('PUT', 'guests/' + gid, { disabled: true });
  ok((await g.api('GET', 'servers'))._status === 401 && (await g2.api('GET', 'servers'))._status === 401, 'отключён — все сессии закрыты');
  r = await g.api('POST', 'login', { username: 'friend', password: 'friend strong password' });
  ok(r._status === 401, 'отключённый не входит');
  await own.api('PUT', 'guests/' + gid, { disabled: false });
  // сброс через новое приглашение
  r = await own.api('POST', 'guests/' + gid + '/invite');
  ok(r.link && r.guest.state === 'invited', 'новое приглашение сбрасывает пароль и 2FA');
  ok((await g.api('POST', 'login', { username: 'friend', password: 'friend strong password' }))._status === 401, 'старый пароль больше не работает');
  // удаление сервера убирает права, удаление гостя
  await own.api('DELETE', 'servers/' + a.id);
  ok(Object.keys((await own.api('GET', 'guests')).guests[0].access).length === 0, 'сервер удалён — права на него исчезли');
  ok((await own.api('DELETE', 'guests/' + gid)).ok && (await own.api('GET', 'guests')).guests.length === 0, 'гость удалён');
  ok((await own.api('GET', 'state')).user.role === 'owner', 'владелец на месте');
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
