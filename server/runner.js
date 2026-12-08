// Workspace Runner — отдельная служба, которая запускает сборки, скрипты, языковые серверы и (дальше) игровые серверы.
// На VPS работает от своего пользователя (wsrun) без доступа к данным Workspace: видит только папку файлов.
// Связь — unix-сокет, по строке JSON на сообщение (данные — base64):
//   → {op:'spawn', id, argv, cwd, env, pty, cols, rows, meta}   ← {op:'spawned', id, pid} | {op:'error', id, msg}
//   → {op:'input', id, data}  → {op:'kill', id, sig}  → {op:'attach', id}  → {op:'forget', id}
//   ← {op:'out', id, data}  ← {op:'exit', id, code, signal}  ← {op:'hello', jobs}  ← {op:'replay', id, data}
// Процессы живут дольше подключения Workspace: после его перезапуска задачи и вывод на месте.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : (process.env['WS_RUNNER_' + k.toUpperCase()] || d); };
const SOCKET = arg('socket');
const ROOT = fs.realpathSync(arg('root'));
const HOME = path.resolve(arg('home', process.env.HOME || ROOT));
const BUF = 256 * 1024;
const MAX_JOBS = 40;
if (!SOCKET) { console.error('нужен --socket'); process.exit(2); }
fs.mkdirSync(HOME, { recursive: true });

const jobs = new Map();
const clients = new Set();
const send = (m) => { const s = JSON.stringify(m) + '\n'; for (const c of clients) if (!c.destroyed) c.write(s); };
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const info = (j) => ({ id: j.id, pid: j.pid, running: j.running, code: j.code, signal: j.signal, started: j.started, ended: j.ended, meta: j.meta });

/** путь внутри корня файлов (симлинки раскрываются) */
function inside(p) {
  let real;
  try { real = fs.realpathSync(p); } catch { return null; }
  return real === ROOT || real.startsWith(ROOT + path.sep) || real === HOME || real.startsWith(HOME + path.sep) ? real : null;
}
function baseEnv(extra) {
  const env = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TERM: 'xterm-256color', COLORTERM: 'truecolor', FORCE_COLOR: '1', PYTHONUNBUFFERED: '1' };
  // настройки прокси и Java пробрасываем, если они заданы службе (например, корпоративный прокси)
  for (const k of ['http_proxy', 'https_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JAVA_HOME', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'PIP_CERT', 'REQUESTS_CA_BUNDLE', 'MAVEN_OPTS', 'MAVEN_ARGS', 'GRADLE_OPTS', 'GRADLE_USER_HOME']) if (process.env[k]) env[k] = process.env[k];
  for (const [k, v] of Object.entries(extra || {})) if (/^[A-Z_][A-Z0-9_]*$/i.test(k) && typeof v === 'string' && !/^(LD_|PATH$|HOME$)/.test(k)) env[k] = v;
  if (extra && typeof extra.PATH_PREPEND === 'string') env.PATH = extra.PATH_PREPEND + ':' + env.PATH;
  delete env.PATH_PREPEND;
  return env;
}
/* ---------- песочница (bubblewrap) для серверов, к которым есть доступ у гостей ----------
   Код такого сервера (плагины, npm-скрипты) пишет гость, поэтому процесс видит файловую систему только для чтения,
   а из папки файлов — только папку своего сервера. Спрятаны: остальные файлы владельца, дом раннера, сокет раннера,
   процессы снаружи (свой /proc). Сеть общая — серверу нужны его порты. */
let bwrapState = null;
function bwrapOk() {
  if (bwrapState === null) {
    const r = spawnSync('bwrap', ['--die-with-parent', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--tmpfs', '/tmp', 'true'], { timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] });
    bwrapState = r.status === 0 ? '' : String(r.error ? r.error.message : r.stderr || 'код ' + r.status).trim().slice(0, 300) || 'не запускается';
  }
  return bwrapState;
}
function sandboxed(argv, dir, cwd) {
  const why = bwrapOk();
  if (why) throw new Error('Изоляция сервера недоступна (bubblewrap: ' + why + '). Обнови Workspace через install.sh или забери у гостей доступ к этому серверу');
  const hide = [...new Set([ROOT, HOME, path.dirname(SOCKET)])].flatMap((d) => ['--tmpfs', d]);
  return ['bwrap', '--die-with-parent', '--unshare-pid', '--unshare-ipc', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', ...hide,
    '--bind', dir, dir, '--chdir', cwd, '--', ...argv];
}

function push(j, chunk) {
  if (!j.raw) { j.buf.push(chunk); j.size += chunk.length; }
  while (j.size > BUF && j.buf.length > 1) j.size -= j.buf.shift().length;
  send({ op: 'out', id: j.id, data: chunk.toString('base64') });
}

function start(m) {
  if (jobs.has(m.id)) { const j = jobs.get(m.id); if (j.running) throw new Error('Задача уже запущена'); jobs.delete(m.id); }
  if ([...jobs.values()].filter((j) => j.running).length >= MAX_JOBS) throw new Error('Слишком много запущенных задач');
  if (!Array.isArray(m.argv) || !m.argv.length || !m.argv.every((a) => typeof a === 'string')) throw new Error('Пустая команда');
  const cwd = inside(m.cwd || ROOT);
  if (!cwd) throw new Error('Папка вне хранилища');
  const env = baseEnv(m.env);
  let argv = m.argv;
  let sandbox = null;
  if (m.sandbox) {
    sandbox = inside(m.sandbox.dir);
    if (!sandbox || sandbox === ROOT || !sandbox.startsWith(ROOT + path.sep) || (cwd !== sandbox && !cwd.startsWith(sandbox + path.sep))) throw new Error('Папка сервера вне хранилища');
  }
  if (m.pty) {
    const cols = Math.max(20, Math.min(400, +m.cols || 120)), rows = Math.max(5, Math.min(200, +m.rows || 30));
    env.COLUMNS = String(cols); env.LINES = String(rows);
    // script(1) из util-linux даёт настоящий терминал без нативных модулей
    argv = ['script', '-qfec', 'stty cols ' + cols + ' rows ' + rows + ' 2>/dev/null; exec ' + m.argv.map(q).join(' '), '/dev/null'];
  }
  if (sandbox) argv = sandboxed(argv, sandbox, cwd);
  const p = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: ['pipe', 'pipe', m.stderr === 'ignore' ? 'ignore' : 'pipe'] });
  const j = { id: m.id, p, pid: p.pid, running: true, code: null, signal: null, started: Date.now(), ended: null, meta: m.meta || null, buf: [], size: 0, pty: !!m.pty, raw: !!m.raw };
  jobs.set(m.id, j);
  p.stdout.on('data', (d) => push(j, d));
  if (p.stderr) p.stderr.on('data', (d) => push(j, d));
  p.stdin.on('error', () => {});
  p.on('error', (e) => { push(j, Buffer.from('\r\n' + e.message + '\r\n')); });
  p.on('close', (code, signal) => {
    j.running = false; j.code = code; j.signal = signal; j.ended = Date.now(); clearTimeout(j.killT);
    send({ op: 'exit', id: j.id, code, signal });
    // старые завершённые задачи убираем
    const done = [...jobs.values()].filter((x) => !x.running).sort((a, b) => a.ended - b.ended);
    while (done.length > 60) jobs.delete(done.shift().id);
  });
  return j;
}
function kill(j, sig) {
  if (!j || !j.running) return;
  const s = sig === 'KILL' ? 'SIGKILL' : sig === 'INT' ? 'SIGINT' : 'SIGTERM';
  try { process.kill(-j.pid, s); } catch { try { j.p.kill(s); } catch { /* */ } }
  if (s !== 'SIGKILL') { clearTimeout(j.killT); j.killT = setTimeout(() => { try { process.kill(-j.pid, 'SIGKILL'); } catch { /* */ } }, 15000); }
}

function handle(c, m) {
  const j = m.id ? jobs.get(m.id) : null;
  switch (m.op) {
    case 'spawn':
      try { const nj = start(m); c.write(JSON.stringify({ op: 'spawned', id: nj.id, pid: nj.pid }) + '\n'); }
      catch (e) { c.write(JSON.stringify({ op: 'error', id: m.id, msg: e.message }) + '\n'); }
      break;
    case 'input': if (j && j.running) j.p.stdin.write(Buffer.from(m.data || '', 'base64')); break;
    case 'close-stdin': if (j && j.running) j.p.stdin.end(); break;
    case 'kill': kill(j, m.sig); break;
    case 'attach': c.write(JSON.stringify({ op: 'replay', id: m.id, data: j ? Buffer.concat(j.buf).toString('base64') : '', job: j ? info(j) : null }) + '\n'); break;
    case 'forget': if (j && !j.running) jobs.delete(m.id); break;
    case 'ping': c.write(JSON.stringify({ op: 'pong', n: m.n }) + '\n'); break;
  }
}

try { fs.unlinkSync(SOCKET); } catch { /* */ }
const srv = net.createServer((c) => {
  clients.add(c);
  c.write(JSON.stringify({ op: 'hello', jobs: [...jobs.values()].map(info), root: ROOT, home: HOME, sandbox: bwrapOk() || 'ok' }) + '\n');
  let buf = '';
  c.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      handle(c, m);
    }
    if (buf.length > 64 * 1024 * 1024) c.destroy();
  });
  c.on('close', () => clients.delete(c));
  c.on('error', () => {});
});
srv.listen(SOCKET, () => {
  try { fs.chmodSync(SOCKET, 0o666); } catch { /* */ } // доступ ограничивает папка сокета
  console.log('Workspace Runner слушает ' + SOCKET + ', корень ' + ROOT);
});
// остановка службы: игровым серверам — их команда остановки (stop/end, миры сохранятся), остальным — TERM;
// ждём, пока все завершатся (systemd даёт до 90 с), иначе добиваем
let leaving = false;
const bye = () => {
  if (leaving) return; leaving = true;
  srv.close();
  for (const j of jobs.values()) {
    if (!j.running) continue;
    if (j.meta && j.meta.stop) { try { j.p.stdin.write(j.meta.stop + '\n'); } catch { kill(j, 'TERM'); } }
    else kill(j, j.meta && j.meta.sig === 'INT' ? 'INT' : 'TERM');
  }
  const t0 = Date.now();
  const wait = setInterval(() => {
    const left = [...jobs.values()].filter((j) => j.running);
    if (!left.length) process.exit(0);
    if (Date.now() - t0 > 70000) { for (const j of left) try { process.kill(-j.pid, 'SIGKILL'); } catch { /* */ } process.exit(0); }
    if (Date.now() - t0 > 45000) for (const j of left) if (j.meta && j.meta.stop) { kill(j, 'TERM'); j.meta.stop = null; }
  }, 200);
  wait.unref();
};
process.on('SIGTERM', bye);
process.on('SIGINT', bye);
// родитель (режим разработки) умер — уходим вместе с задачами
if (process.argv.includes('--with-parent')) setInterval(() => { if (process.ppid === 1) bye(); }, 2000).unref();
