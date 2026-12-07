// Базы данных как серверы: PostgreSQL, MariaDB (MySQL) и Redis — свои экземпляры в папке сервера,
// от пользователя раннера (wsrun), без системных служб. Управление — через раннер:
//   PostgreSQL — суперпользователь postgres только через unix-сокет в папке сервера (trust), по TCP — пароли (scram);
//   MariaDB — администратор = пользователь ОС раннера через unix_socket, приложения — свои пользователи с паролями;
//   Redis — один пароль (requirepass) в redis.conf.
// Пароли пользователей не хранятся: показываются один раз при создании или сбросе.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as R from './runner.js';
import { fail } from './http.js';
import { logEvent } from './db.js';

export const DB_KINDS = {
  postgres: { title: 'PostgreSQL', db: true, sig: 'INT', port: 5432 },
  mariadb: { title: 'MariaDB (MySQL)', db: true, sig: 'TERM', port: 3306 },
  redis: { title: 'Redis', db: true, sig: 'TERM', port: 6379 },
};
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
const SYS_DB = { postgres: ['postgres'], mariadb: ['mysql', 'information_schema', 'performance_schema', 'sys'] };
const genPass = () => crypto.randomBytes(18).toString('base64url');

/* ---------- где лежат программы ---------- */
let pgDir;
function pgBin(name) {
  if (pgDir === undefined) {
    pgDir = process.env.WS_PG_BIN || null;
    if (!pgDir) {
      let vers = []; try { vers = fs.readdirSync('/usr/lib/postgresql').filter((v) => /^\d+$/.test(v)).sort((a, b) => b - a); } catch { /* */ }
      for (const v of vers) if (fs.existsSync('/usr/lib/postgresql/' + v + '/bin/postgres')) { pgDir = '/usr/lib/postgresql/' + v + '/bin'; break; }
    }
  }
  return pgDir ? path.join(pgDir, name) : null;
}
const which = (names) => { for (const n of names) for (const d of ['/usr/sbin', '/usr/bin', '/usr/local/bin', '/usr/local/sbin']) if (fs.existsSync(path.join(d, n))) return path.join(d, n); return null; };
/** что установлено на сервере: {postgres: '16', mariadb: true, redis: true} или null и подсказка */
export function available() {
  const pg = pgBin('postgres');
  return {
    postgres: pg ? { ok: true, version: path.basename(path.dirname(path.dirname(pg))) } : { ok: false, hint: 'sudo apt install postgresql (или запусти install.sh ещё раз)' },
    mariadb: which(['mariadbd', 'mysqld']) && which(['mariadb-install-db', 'mysql_install_db']) ? { ok: true } : { ok: false, hint: 'sudo apt install mariadb-server-core mariadb-client' },
    redis: which(['redis-server']) ? { ok: true } : { ok: false, hint: 'sudo apt install redis-server' },
  };
}

/* ---------- раскладка папки ---------- */
const paths = (dir) => ({ data: path.join(dir, 'data'), run: path.join(dir, 'run'), backups: path.join(dir, 'backups'), sock: path.join(dir, 'run', 'mysqld.sock'), conf: path.join(dir, 'redis.conf') });
const open = (s) => !!(s.ports[0] && s.ports[0].open);
const port = (s) => (s.ports[0] ? s.ports[0].port : DB_KINDS[s.kind].port);
async function exec(argv, cwd, opts) {
  const r = await R.exec(argv, cwd, { timeout: 10 * 60000, ...opts });
  if (r.code !== 0) fail(400, (r.out.trim().split('\n').filter(Boolean).slice(-3).join('\n') || 'код ' + r.code).slice(0, 600), 'db');
  return r.out;
}

/** первый запуск: создать каталог данных */
export async function prepare(s, dir) {
  const p = paths(dir);
  for (const d of [p.run, p.backups]) await fsp.mkdir(d, { recursive: true });
  if (s.kind === 'postgres') {
    if (!pgBin('postgres')) fail(400, 'PostgreSQL не установлен: ' + available().postgres.hint, 'no-db');
    if (!fs.existsSync(path.join(p.data, 'PG_VERSION'))) {
      await exec([pgBin('initdb'), '-D', p.data, '-U', 'postgres', '-E', 'UTF8', '--locale=C.UTF-8', '--auth-local=trust', '--auth-host=scram-sha-256'], dir);
      // по TCP — только пользователи с паролем; слушать ли наружу, решает listen_addresses при запуске
      await exec(['bash', '-c', 'printf "\\n# Workspace: доступ снаружи только с паролем\\nhost all all 0.0.0.0/0 scram-sha-256\\nhost all all ::/0 scram-sha-256\\n" >> "$1/pg_hba.conf" && chmod 700 "$1"', 'x', p.data], dir);
      logEvent('db-init', { detail: s.name + ' (PostgreSQL)' });
    }
  } else if (s.kind === 'mariadb') {
    if (!available().mariadb.ok) fail(400, 'MariaDB не установлена: ' + available().mariadb.hint, 'no-db');
    if (!fs.existsSync(path.join(p.data, 'mysql'))) {
      await exec(myArgv(which(['mariadb-install-db', 'mysql_install_db']), '--auth-root-socket-user=', '--datadir=' + p.data, '--auth-root-authentication-method=socket', '--skip-test-db'), dir);
      logEvent('db-init', { detail: s.name + ' (MariaDB)' });
    }
  } else if (s.kind === 'redis') {
    if (!available().redis.ok) fail(400, 'Redis не установлен: ' + available().redis.hint, 'no-db');
    await fsp.mkdir(p.data, { recursive: true });
    const ram = +s.cfg.ram || 0;
    const conf = ['# Создаётся Workspace при каждом запуске — правь настройки в Workspace', 'port ' + port(s), 'bind ' + (open(s) ? '0.0.0.0 ::' : '127.0.0.1'), 'protected-mode no',
      'dir ' + p.data, 'requirepass ' + s.cfg.password, 'appendonly yes', 'daemonize no', 'supervised no', 'save 3600 1 300 100 60 10000',
      ...(ram ? ['maxmemory ' + ram + 'mb', 'maxmemory-policy ' + (s.cfg.policy || 'noeviction')] : [])];
    await fsp.writeFile(p.conf, conf.join('\n') + '\n', { mode: 0o660 });
  }
}
export function argv(s, dir) {
  const p = paths(dir), ram = +s.cfg.ram || 0;
  if (s.kind === 'postgres') return [pgBin('postgres'), '-D', p.data, '-k', p.run, '-p', String(port(s)), '-c', 'listen_addresses=' + (open(s) ? '*' : '127.0.0.1'), ...(ram ? ['-c', 'shared_buffers=' + Math.max(16, Math.round(ram / 4)) + 'MB'] : [])];
  if (s.kind === 'mariadb') return [which(['mariadbd', 'mysqld']), '--no-defaults', '--datadir=' + p.data, '--socket=' + p.sock, '--port=' + port(s), '--bind-address=' + (open(s) ? '0.0.0.0' : '127.0.0.1'), '--pid-file=' + path.join(p.run, 'mysqld.pid'), '--skip-name-resolve', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_unicode_ci', ...(ram ? ['--innodb-buffer-pool-size=' + Math.max(32, Math.round(ram / 2)) + 'M'] : [])];
  return [which(['redis-server']), p.conf];
}
export const newConfig = (kind) => (kind === 'redis' ? { password: genPass() } : {});

/* ---------- запросы ---------- */
const qi = (n) => '"' + n + '"';        // имя в PostgreSQL (уже проверено NAME)
const bq = (n) => '`' + n + '`';        // имя в MariaDB
function pgSql(s, dir, sql, db = 'postgres') { return exec([pgBin('psql'), '-h', paths(dir).run, '-p', String(port(s)), '-U', 'postgres', '-d', db, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', '-F', '\t', '-c', sql], dir); }
function mySql(s, dir, sql) { return exec(myArgv(which(['mariadb', 'mysql']), '--user=', '--socket=' + paths(dir).sock, '-N', '-B', '-e', sql), dir); }
/** программа MariaDB с --no-defaults и именем пользователя ОС, от которого работает раннер (unix_socket) */
const myArgv = (bin, opt, ...args) => ['bash', '-c', 'b=$1; o=$2; shift 2; exec "$b" --no-defaults "$o""$(id -un)" "$@"', 'x', bin, opt, ...args];
const rows = (out) => out.split('\n').filter(Boolean).map((l) => l.split('\t'));
function redisCli(s, dir, args) { return exec([which(['redis-cli']), '-p', String(port(s)), '--no-auth-warning', ...args], dir, { env: { REDISCLI_AUTH: s.cfg.password || '' } }); }
const check = (n, what) => { if (!NAME.test(String(n || ''))) fail(400, what + ': латиница, цифры и _, начинается с буквы (до 48 символов)'); return String(n); };

export async function info(s, dir, host) {
  const base = { kind: s.kind, host, port: port(s), external: open(s) };
  let backups = [];
  try {
    backups = (await fsp.readdir(paths(dir).backups)).filter((n) => !n.startsWith('.')).map((n) => { const st = fs.statSync(path.join(paths(dir).backups, n)); return { name: n, size: st.size, mtime: st.mtimeMs }; }).sort((a, b) => b.mtime - a.mtime);
  } catch { /* */ }
  base.backups = backups;
  base.backupsDir = s.dir + '/backups';
  if (s.kind === 'redis') {
    base.password = s.cfg.password;
    base.url = 'redis://:' + encodeURIComponent(s.cfg.password) + '@' + host + ':' + port(s);
  }
  if (!s.running) return { ...base, live: false };
  if (s.kind === 'postgres') {
    const dbs = rows(await pgSql(s, dir, "SELECT datname, pg_database_size(datname), pg_get_userbyid(datdba) FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY 1"));
    const users = rows(await pgSql(s, dir, "SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname <> 'postgres' ORDER BY 1"));
    const ver = (await pgSql(s, dir, 'SHOW server_version')).trim();
    return { ...base, live: true, version: 'PostgreSQL ' + ver.split(' ')[0], databases: dbs.map(([name, size, owner]) => ({ name, size: +size, owner })), users: users.map(([u]) => ({ name: u })) };
  }
  if (s.kind === 'mariadb') {
    const dbs = rows(await mySql(s, dir, "SELECT s.schema_name, COALESCE(SUM(t.data_length + t.index_length), 0) FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name WHERE s.schema_name NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys') GROUP BY s.schema_name ORDER BY 1"));
    const users = rows(await mySql(s, dir, "SELECT DISTINCT user FROM mysql.user WHERE user NOT IN ('root', 'mariadb.sys', 'mysql', '') AND user <> SUBSTRING_INDEX(CURRENT_USER(), '@', 1) ORDER BY 1"));
    const ver = (await mySql(s, dir, 'SELECT VERSION()')).trim();
    return { ...base, live: true, version: 'MariaDB ' + ver.split('-')[0], databases: dbs.map(([name, size]) => ({ name, size: +size })), users: users.map(([u]) => ({ name: u })) };
  }
  const raw = await redisCli(s, dir, ['INFO']);
  const kv = Object.fromEntries(raw.split(/\r?\n/).filter((l) => l.includes(':') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]));
  const keys = Object.keys(kv).filter((k) => /^db\d+$/.test(k)).reduce((a, k) => a + (+(/keys=(\d+)/.exec(kv[k]) || [])[1] || 0), 0);
  return { ...base, live: true, version: 'Redis ' + kv.redis_version, keys, memory: +kv.used_memory || 0, clients: +kv.connected_clients || 0, lastSave: (+kv.rdb_last_save_time || 0) * 1000 };
}

const url = (s, host, user, pass, db) => (s.kind === 'postgres' ? 'postgresql://' : 'mysql://') + user + ':' + encodeURIComponent(pass) + '@' + host + ':' + port(s) + '/' + db;

/** новая база и (если нет) пользователь-владелец с паролем */
export async function createDb(s, dir, host, b) {
  const db = check(b.db, 'Имя базы'), user = check(b.user || b.db, 'Имя пользователя');
  if ((SYS_DB[s.kind] || []).includes(db.toLowerCase())) fail(400, 'Это имя занято системой');
  const pass = genPass();
  let created = false;
  if (s.kind === 'postgres') {
    const has = (await pgSql(s, dir, "SELECT 1 FROM pg_roles WHERE rolname = '" + user + "'")).trim() === '1';
    if (!has) { await pgSql(s, dir, 'CREATE ROLE ' + qi(user) + " LOGIN PASSWORD '" + pass + "'"); created = true; }
    await pgSql(s, dir, 'CREATE DATABASE ' + qi(db) + ' OWNER ' + qi(user) + " ENCODING 'UTF8'");
    await pgSql(s, dir, 'REVOKE ALL ON DATABASE ' + qi(db) + ' FROM PUBLIC');
  } else if (s.kind === 'mariadb') {
    const has = (await mySql(s, dir, "SELECT COUNT(*) FROM mysql.user WHERE user = '" + user + "'")).trim() !== '0';
    if (!has) { await mySql(s, dir, "CREATE USER '" + user + "'@'%' IDENTIFIED BY '" + pass + "'"); created = true; }
    await mySql(s, dir, 'CREATE DATABASE ' + bq(db) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    await mySql(s, dir, 'GRANT ALL PRIVILEGES ON ' + bq(db) + ".* TO '" + user + "'@'%'");
  } else fail(400, 'У Redis нет отдельных баз — используй номера 0–15');
  logEvent('db-create', { detail: s.name + ': ' + db + ' (' + user + ')' });
  return { db, user, password: created ? pass : null, url: created ? url(s, host, user, pass, db) : null };
}
export async function dropDb(s, dir, name) {
  const db = check(name, 'Имя базы');
  if ((SYS_DB[s.kind] || []).includes(db.toLowerCase())) fail(400, 'Системную базу удалить нельзя');
  if (s.kind === 'postgres') await pgSql(s, dir, 'DROP DATABASE ' + qi(db) + ' WITH (FORCE)');
  else if (s.kind === 'mariadb') await mySql(s, dir, 'DROP DATABASE ' + bq(db));
  logEvent('db-drop', { detail: s.name + ': ' + db });
  return { ok: true };
}
export async function createUser(s, dir, host, b) {
  const user = check(b.user, 'Имя пользователя'), pass = genPass();
  const dbs = (Array.isArray(b.dbs) ? b.dbs : []).map((d) => check(d, 'Имя базы'));
  if (s.kind === 'postgres') {
    await pgSql(s, dir, 'CREATE ROLE ' + qi(user) + " LOGIN PASSWORD '" + pass + "'");
    for (const d of dbs) { await pgSql(s, dir, 'GRANT ALL ON DATABASE ' + qi(d) + ' TO ' + qi(user)); await pgSql(s, dir, 'GRANT ALL ON SCHEMA public TO ' + qi(user), d); }
  } else if (s.kind === 'mariadb') {
    await mySql(s, dir, "CREATE USER '" + user + "'@'%' IDENTIFIED BY '" + pass + "'");
    for (const d of dbs) await mySql(s, dir, 'GRANT ALL PRIVILEGES ON ' + bq(d) + ".* TO '" + user + "'@'%'");
  } else fail(400, 'У Redis один пароль');
  logEvent('db-user', { detail: s.name + ': ' + user });
  return { user, password: pass, url: dbs[0] ? url(s, host, user, pass, dbs[0]) : null };
}
export async function dropUser(s, dir, name) {
  const user = check(name, 'Имя пользователя');
  if (s.kind === 'postgres') {
    const owns = rows(await pgSql(s, dir, "SELECT datname FROM pg_database WHERE pg_get_userbyid(datdba) = '" + user + "'"));
    if (owns.length) fail(409, 'Пользователь владеет базами: ' + owns.map((r) => r[0]).join(', ') + ' — сначала удали их');
    await pgSql(s, dir, 'DROP ROLE ' + qi(user));
  } else if (s.kind === 'mariadb') await mySql(s, dir, "DROP USER '" + user + "'@'%'");
  logEvent('db-user-drop', { detail: s.name + ': ' + user });
  return { ok: true };
}
/** новый пароль пользователя (для Redis — общий пароль, применится после перезапуска) */
export async function resetPassword(s, dir, host, name) {
  const pass = genPass();
  if (s.kind === 'redis') {
    if (s.running) await redisCli(s, dir, ['CONFIG', 'SET', 'requirepass', pass]);
    return { password: pass, redis: true, url: 'redis://:' + encodeURIComponent(pass) + '@' + host + ':' + port(s) };
  }
  const user = check(name, 'Имя пользователя');
  if (s.kind === 'postgres') await pgSql(s, dir, 'ALTER ROLE ' + qi(user) + " PASSWORD '" + pass + "'");
  else await mySql(s, dir, "ALTER USER '" + user + "'@'%' IDENTIFIED BY '" + pass + "'");
  logEvent('db-password', { detail: s.name + ': ' + user });
  return { user, password: pass };
}

/** резервная копия в backups/ */
export async function backup(s, dir, name) {
  const p = paths(dir);
  await fsp.mkdir(p.backups, { recursive: true });
  const ts = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
  let file;
  if (s.kind === 'postgres') { const db = check(name, 'Имя базы'); file = db + '-' + ts + '.dump'; await exec([pgBin('pg_dump'), '-h', p.run, '-p', String(port(s)), '-U', 'postgres', '-Fc', '-f', path.join(p.backups, file), db], dir); }
  else if (s.kind === 'mariadb') { const db = check(name, 'Имя базы'); file = db + '-' + ts + '.sql'; await exec(myArgv(which(['mariadb-dump', 'mysqldump']), '--user=', '--socket=' + p.sock, '--single-transaction', '--routines', '--triggers', '--result-file=' + path.join(p.backups, file), db), dir); }
  else { file = 'redis-' + ts + '.rdb'; await redisCli(s, dir, ['--rdb', path.join(p.backups, file)]); }
  logEvent('db-backup', { detail: s.name + ': ' + file });
  return { file, path: s.dir + '/backups/' + file };
}
/** восстановить базу из копии (PostgreSQL — .dump, MariaDB — .sql); содержимое базы заменяется */
export async function restore(s, dir, name, file) {
  const db = check(name, 'Имя базы');
  file = String(file || '');
  if (!/^[\w.-]+$/.test(file)) fail(400, 'Неверное имя файла');
  const f = path.join(paths(dir).backups, file);
  if (!fs.existsSync(f)) fail(404, 'Нет такой копии');
  if (s.kind === 'postgres') {
    if (!file.endsWith('.dump')) fail(400, 'Для PostgreSQL нужна копия .dump');
    await exec([pgBin('pg_restore'), '-h', paths(dir).run, '-p', String(port(s)), '-U', 'postgres', '--clean', '--if-exists', '--no-owner', '--role=' + ((rows(await pgSql(s, dir, "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '" + db + "'"))[0] || ['postgres'])[0]), '-d', db, f], dir);
  } else if (s.kind === 'mariadb') {
    if (!file.endsWith('.sql')) fail(400, 'Для MariaDB нужна копия .sql');
    await exec(['bash', '-c', 'exec "$1" --no-defaults --user="$(id -un)" --socket="$2" "$3" < "$4"', 'x', which(['mariadb', 'mysql']), paths(dir).sock, db, f], dir);
  } else fail(400, 'Redis восстанавливается заменой dump.rdb при остановленном сервере');
  logEvent('db-restore', { detail: s.name + ': ' + db + ' ← ' + file });
  return { ok: true };
}
