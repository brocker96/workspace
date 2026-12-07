// Тест баз данных: PostgreSQL, MariaDB и Redis как серверы Workspace — создание, запуск, база и пользователь,
// подключение по TCP с выданным паролем, резервная копия, восстановление, сброс пароля, удаление, остановка.
// Базы не запускаются от root: под root тест сам перезапускает себя от WS_TEST_USER (по умолчанию wstest).
// Нужны postgresql, mariadb-server-core + mariadb-client, redis-server. Запуск: node test/databases.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TUSER = process.env.WS_TEST_USER || 'wstest';
const PORT = 8808, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-db-'));
const last = (o) => String(o).trim().split('\n').pop();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '';
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

// от root — сервер Workspace (и раннер внутри него) работает от обычного пользователя
const asUser = process.getuid() === 0;
if (asUser) execFileSync('chown', ['-R', TUSER + ':' + TUSER, DATA]);
const [cmd, ...pre] = asUser ? ['runuser', '-u', TUSER, '--', process.execPath] : [process.execPath];
const srv = spawn(cmd, [...pre, '--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, HOME: DATA, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_SRV_TICK_MS: '300', WS_SRV_STOP_MS: '15000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) {
  try { for (const s of (await api('GET', 'servers')).servers || []) if (s.state === 'running') await api('POST', 'servers/' + s.id + '/kill'); } catch { /* */ }
  await sleep(1000); srv.kill(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-3000));
  process.exit(c);
}
for (let i = 0; i < 100 && !/слушает http/.test(log); i++) await sleep(100);

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); j._status = r.status; return j;
}
const until = async (fn, ms = 30000, what = '') => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(250); } throw new Error('не дождался ' + what); };
const sh = (argv, env = {}, input) => { try { return execFileSync(argv[0], argv.slice(1), { env: { ...process.env, ...env }, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20000 }); } catch (e) { return 'ERR ' + (e.stderr || e.message); } };
const which = (n) => { for (const d of ['/usr/bin', '/usr/sbin', '/usr/local/bin']) if (fs.existsSync(path.join(d, n))) return path.join(d, n); return null; };
const pick = async (base) => { for (let p = base; p < base + 200; p++) if ((await api('GET', 'servers/port?port=' + p)).free) return p; return base; };

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
  const meta = await api('GET', 'servers/meta');
  ok(meta.kinds.postgres && meta.kinds.postgres.db && meta.dbs, 'типы баз в мастере и что установлено: ' + Object.entries(meta.dbs).map(([k, v]) => k + '=' + (v.ok ? 'да' : 'нет')).join(', '));
  const PSQL = '/usr/lib/postgresql/' + (meta.dbs.postgres.version || '16') + '/bin/psql';

  /* ---------- PostgreSQL ---------- */
  const pgPort = await pick(15432);
  const pg = (await api('POST', 'servers', { kind: 'postgres', name: 'Основная база', ports: [{ port: pgPort, proto: 'tcp', name: 'Основной', open: false }], autostart: true })).server;
  ok(pg && pg.dir === '/servers/osnovnaya-baza' && pg.kind === 'postgres', 'PostgreSQL создан в /servers/osnovnaya-baza');
  let r = await api('GET', 'servers/' + pg.id + '/db');
  ok(r.live === false && r.port === pgPort, 'пока не запущен — карточка подключения без списка баз');
  r = await api('POST', 'servers/' + pg.id + '/db/databases', { db: 'app' });
  ok(r._status === 409 && r.code === 'not-running', 'создать базу до запуска нельзя — понятная ошибка');
  r = await api('POST', 'servers/' + pg.id + '/start');
  ok(r.ok, 'запуск PostgreSQL (initdb при первом запуске): ' + (r.error || 'ok'));
  r = await until(async () => { const x = await api('GET', 'servers/' + pg.id + '/db'); return x.live ? x : (x.error && !/сокет|socket|connect/i.test(x.error) ? x : null); }, 60000, 'postgres live');
  ok(r.live && /^PostgreSQL \d/.test(r.version) && r.databases.length === 0, 'работает: ' + r.version);
  r = await api('POST', 'servers/' + pg.id + '/db/databases', { db: 'app', user: 'app' });
  ok(r.db === 'app' && r.user === 'app' && r.password && r.url.startsWith('postgresql://app:'), 'база app + пользователь app, пароль показан один раз');
  const pgPass = r.password;
  let out = sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'app', '-d', 'app', '-Atc', 'CREATE TABLE t(x int); INSERT INTO t VALUES (42); SELECT x FROM t'], { PGPASSWORD: pgPass });
  ok(last(out) === '42', 'подключение по TCP с паролем: таблица создана, 42 прочитано ' + (last(out) === '42' ? '' : out));
  out = sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'app', '-d', 'app', '-Atc', 'SELECT 1'], { PGPASSWORD: 'wrong' });
  ok(/^ERR/.test(out) && /password/i.test(out), 'неверный пароль не пускает');
  out = sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres', '-Atc', 'SELECT 1'], { PGPASSWORD: '' });
  ok(/^ERR/.test(out), 'суперпользователь postgres по TCP без пароля не входит');
  r = await api('POST', 'servers/' + pg.id + '/db/databases', { db: 'bad-name; DROP' });
  ok(r._status === 400, 'недопустимое имя базы отклонено');
  r = await api('POST', 'servers/' + pg.id + '/db/backup', { db: 'app' });
  ok(r.file && /^app-.*\.dump$/.test(r.file), 'резервная копия app: ' + r.file);
  const pgDump = r.file;
  sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'app', '-d', 'app', '-Atc', 'DELETE FROM t'], { PGPASSWORD: pgPass });
  r = await api('POST', 'servers/' + pg.id + '/db/restore', { db: 'app', file: pgDump });
  ok(r.ok, 'восстановление из копии: ' + (r.error || 'ok'));
  out = sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'app', '-d', 'app', '-Atc', 'SELECT x FROM t'], { PGPASSWORD: pgPass });
  ok(last(out) === '42', 'данные вернулись из копии');
  r = await api('POST', 'servers/' + pg.id + '/db/users', { user: 'reader', dbs: ['app'] });
  ok(r.user === 'reader' && r.password, 'второй пользователь с доступом к app');
  r = await api('POST', 'servers/' + pg.id + '/db/password', { user: 'app' });
  ok(r.password && r.password !== pgPass, 'сброс пароля');
  out = sh([PSQL, '-h', '127.0.0.1', '-p', String(pgPort), '-U', 'app', '-d', 'app', '-Atc', 'SELECT 1'], { PGPASSWORD: r.password });
  ok(last(out) === '1', 'новый пароль работает');
  r = await api('DELETE', 'servers/' + pg.id + '/db/users/app');
  ok(r._status === 409, 'владельца базы удалить нельзя, пока есть база');
  r = await api('GET', 'servers/' + pg.id + '/db');
  ok(r.databases.length === 1 && r.databases[0].owner === 'app' && r.users.length === 2 && r.backups.length === 1, 'список: 1 база, 2 пользователя, 1 копия');
  ok((await api('DELETE', 'servers/' + pg.id + '/db/databases/app')).ok && (await api('DELETE', 'servers/' + pg.id + '/db/users/app')).ok, 'удаление базы и пользователя');
  const pgList = (await api('GET', 'servers')).servers.find((s) => s.id === pg.id);
  ok(pgList.db === true && pgList.state === 'running' && pgList.usage, 'в списке серверов: метка базы, статус, нагрузка');
  r = await api('POST', 'servers/' + pg.id + '/stop');
  await until(async () => (await api('GET', 'servers/' + pg.id)).server.state === 'stopped', 30000, 'pg stop');
  const pgEx = (await api('GET', 'servers/' + pg.id)).server.exit;
  ok(pgEx && pgEx.code === 0, 'PostgreSQL остановлен аккуратно (INT, код 0)');

  /* ---------- MariaDB ---------- */
  const myPort = await pick(13306);
  const my = (await api('POST', 'servers', { kind: 'mariadb', name: 'Сайт', ports: [{ port: myPort, proto: 'tcp', name: 'Основной', open: false }] })).server;
  r = await api('POST', 'servers/' + my.id + '/start');
  ok(r.ok, 'запуск MariaDB (mariadb-install-db при первом запуске): ' + (r.error || 'ok'));
  let lastErr = '';
  r = await until(async () => { const x = await api('GET', 'servers/' + my.id + '/db'); lastErr = x.error || JSON.stringify((await api('GET', 'servers/' + my.id)).server.exit); return x.live ? x : null; }, 60000, 'mariadb live').catch((e) => { throw new Error(e.message + ': ' + lastErr); });
  ok(/^MariaDB \d/.test(r.version) && r.users.length === 0, 'работает: ' + r.version + ', системных пользователей в списке нет');
  r = await api('POST', 'servers/' + my.id + '/db/databases', { db: 'shop' });
  ok(r.user === 'shop' && r.password && r.url.startsWith('mysql://shop:'), 'база shop + пользователь shop');
  const myPass = r.password;
  const MY = which('mariadb') || which('mysql');
  out = sh([MY, '--no-defaults', '-h', '127.0.0.1', '-P', String(myPort), '-u', 'shop', '-p' + myPass, '-N', '-B', 'shop', '-e', "CREATE TABLE t(x VARCHAR(20)); INSERT INTO t VALUES ('привет'); SELECT x FROM t"]);
  ok(last(out) === 'привет', 'подключение по TCP: utf8mb4 «привет»');
  out = sh([MY, '--no-defaults', '-h', '127.0.0.1', '-P', String(myPort), '-u', 'root', '-N', '-B', '-e', 'SELECT 1']);
  ok(/^ERR/.test(out), 'root по TCP не входит');
  r = await api('POST', 'servers/' + my.id + '/db/backup', { db: 'shop' });
  ok(/^shop-.*\.sql$/.test(r.file || ''), 'резервная копия shop: ' + r.file);
  sh([MY, '--no-defaults', '-h', '127.0.0.1', '-P', String(myPort), '-u', 'shop', '-p' + myPass, 'shop', '-e', 'DROP TABLE t']);
  r = await api('POST', 'servers/' + my.id + '/db/restore', { db: 'shop', file: r.file });
  out = sh([MY, '--no-defaults', '-h', '127.0.0.1', '-P', String(myPort), '-u', 'shop', '-p' + myPass, '-N', '-B', 'shop', '-e', 'SELECT x FROM t']);
  ok(r.ok && last(out) === 'привет', 'восстановление из копии');
  r = await api('POST', 'servers/' + my.id + '/db/restore', { db: 'shop', file: '../../etc/passwd' });
  ok(r._status === 400, 'чужой путь в восстановлении отклонён');
  r = await api('POST', 'servers/' + my.id + '/db/password', { user: 'shop' });
  out = sh([MY, '--no-defaults', '-h', '127.0.0.1', '-P', String(myPort), '-u', 'shop', '-p' + r.password, '-N', '-B', '-e', 'SELECT 7']);
  ok(last(out) === '7', 'сброс пароля MariaDB');
  ok((await api('DELETE', 'servers/' + my.id + '/db/databases/shop')).ok && (await api('DELETE', 'servers/' + my.id + '/db/users/shop')).ok, 'удаление базы и пользователя');
  r = await api('GET', 'servers/' + my.id + '/db');
  ok(r.databases.length === 0 && r.users.length === 0, 'пусто после удаления');
  await api('POST', 'servers/' + my.id + '/stop');
  await until(async () => (await api('GET', 'servers/' + my.id)).server.state === 'stopped', 30000, 'mariadb stop');
  ok((await api('GET', 'servers/' + my.id)).server.exit.code === 0, 'MariaDB остановлена аккуратно (TERM, код 0)');

  /* ---------- Redis ---------- */
  const rdPort = await pick(16379);
  const rd = (await api('POST', 'servers', { kind: 'redis', name: 'Кэш', ports: [{ port: rdPort, proto: 'tcp', name: 'Основной', open: false }], ram: 128 })).server;
  ok(rd.cfg.password && rd.cfg.password.length >= 20, 'Redis: пароль сгенерирован');
  r = await api('POST', 'servers/' + rd.id + '/start');
  ok(r.ok, 'запуск Redis');
  r = await until(async () => { const x = await api('GET', 'servers/' + rd.id + '/db'); return x.live ? x : null; }, 20000, 'redis live');
  ok(/^Redis \d/.test(r.version) && r.url === 'redis://:' + encodeURIComponent(rd.cfg.password) + '@127.0.0.1:' + rdPort, 'работает: ' + r.version + ', строка подключения');
  const RC = which('redis-cli');
  ok(sh([RC, '-p', String(rdPort), '--no-auth-warning', 'SET', 'k', 'v'], { REDISCLI_AUTH: rd.cfg.password }).trim() === 'OK', 'SET с паролем');
  ok(/NOAUTH|Authentication/i.test(sh([RC, '-p', String(rdPort), 'GET', 'k'])), 'без пароля — NOAUTH');
  ok(/maxmemory:134217728/.test(sh([RC, '-p', String(rdPort), '--no-auth-warning', 'INFO', 'memory'], { REDISCLI_AUTH: rd.cfg.password })), 'лимит памяти 128 МБ из настроек');
  r = await api('POST', 'servers/' + rd.id + '/db/backup', {});
  ok(/^redis-.*\.rdb$/.test(r.file || ''), 'снимок Redis: ' + r.file);
  r = await api('POST', 'servers/' + rd.id + '/db/password', {});
  const np = r.password;
  ok(np && sh([RC, '-p', String(rdPort), '--no-auth-warning', 'GET', 'k'], { REDISCLI_AUTH: np }).trim() === 'v', 'новый пароль Redis действует сразу');
  await api('POST', 'servers/' + rd.id + '/restart');
  await sleep(1500);
  await until(async () => (await api('GET', 'servers/' + rd.id)).server.state === 'running', 20000, 'redis restart');
  await until(async () => sh([RC, '-p', String(rdPort), '--no-auth-warning', 'GET', 'k'], { REDISCLI_AUTH: np }).trim() === 'v', 10000, 'redis after restart');
  ok(true, 'после перезапуска: новый пароль сохранён, данные на месте (AOF)');
  r = await api('POST', 'servers/' + rd.id + '/db/databases', { db: 'x' });
  ok(r._status === 400, 'у Redis нет отдельных баз — понятная ошибка');
  await api('POST', 'servers/' + rd.id + '/stop');
  await until(async () => (await api('GET', 'servers/' + rd.id)).server.state === 'stopped', 20000, 'redis stop');
  ok((await api('GET', 'servers/' + rd.id)).server.exit.code === 0, 'Redis остановлен аккуратно');

  /* ---------- автозапуск и удаление ---------- */
  ok((await api('DELETE', 'servers/' + rd.id + '?files=1')).ok, 'удаление сервера Redis вместе с файлами');
  r = await api('GET', 'servers/' + 999 + '/db');
  ok(r._status === 404, 'несуществующий сервер — 404');
  r = await api('GET', 'servers/' + my.id + '/db');
  ok(r.live === false && r.backups.length === 1, 'остановленная база: копии видны и без запуска');
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) {
  console.error(e.message);
  try { const l = fs.readdirSync(path.join(DATA, 'runner'), { recursive: true }).filter((f) => f.endsWith('.log')); for (const f of l) console.error('--- ' + f + '\n' + fs.readFileSync(path.join(DATA, 'runner', f), 'utf8').slice(-1500)); } catch { /* */ }
  await done(1);
}
