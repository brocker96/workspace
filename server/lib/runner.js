// Клиент службы-раннера (server/runner.js). На VPS раннер — отдельная служба от пользователя wsrun
// (сокет WS_RUNNER_SOCKET), в разработке и тестах — дочерний процесс Workspace.
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { ROOT as FILES_ROOT } from './files.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ext = config.runnerSocket;
const ev = new EventEmitter();
ev.setMaxListeners(0);
let sock = null, ready = null, child = null, jobs = new Map(), home = null, sandboxState = null;

function startLocal() {
  const s = path.join(config.dataDir, 'runner.sock');
  const h = path.join(config.dataDir, 'runner-home');
  child = spawn(process.execPath, [path.join(HERE, '..', 'runner.js'), '--socket', s, '--root', FILES_ROOT, '--home', h, '--with-parent'], { stdio: ['ignore', 'ignore', 'inherit'] });
  child.unref();
  const kill = () => { try { child.kill('SIGTERM'); } catch { /* */ } };
  process.once('exit', kill);
  return s;
}

function connect() {
  if (ready) return ready;
  ready = new Promise((resolve, reject) => {
    const target = ext || startLocal();
    let tries = 0;
    const attempt = () => {
      const c = net.createConnection(target);
      let buf = '';
      c.on('connect', () => { sock = c; });
      c.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch { continue; }
          if (m.op === 'hello') { jobs = new Map(m.jobs.map((j) => [j.id, j])); home = m.home; sandboxState = m.sandbox || null; resolve(); }
          onMsg(m);
        }
      });
      c.on('error', (e) => {
        if (sock === c) return;
        if (++tries < 50) setTimeout(attempt, 100);
        else { ready = null; reject(Object.assign(new Error(ext ? 'Служба запуска недоступна: sudo systemctl start workspace-runner' : 'Не удалось запустить раннер: ' + e.message), { status: 503 })); }
      });
      c.on('close', () => {
        if (sock !== c) return;
        sock = null; ready = null;
        for (const j of jobs.values()) if (j.running) ev.emit('lost:' + j.id);
        // переподключимся при следующем обращении; отключение службы — не повод падать
      });
    };
    attempt();
  });
  return ready;
}
function onMsg(m) {
  if (m.op === 'out') ev.emit('out:' + m.id, Buffer.from(m.data, 'base64'));
  else if (m.op === 'exit') { const j = jobs.get(m.id); if (j) Object.assign(j, { running: false, code: m.code, signal: m.signal, ended: Date.now() }); ev.emit('exit:' + m.id, m); ev.emit('exit', m); }
  else if (m.op === 'spawned' || m.op === 'error' || m.op === 'replay' || m.op === 'pong') ev.emit('reply:' + m.op + ':' + m.id, m);
}
const write = (m) => sock.write(JSON.stringify(m) + '\n');
function reply(op, id, ms = 10000) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => { ev.removeListener('reply:' + op + ':' + id, ok); ev.removeListener('reply:error:' + id, bad); rej(new Error('Раннер не ответил')); }, ms);
    const ok = (m) => { clearTimeout(t); ev.removeListener('reply:error:' + id, bad); res(m); };
    const bad = (m) => { clearTimeout(t); ev.removeListener('reply:' + op + ':' + id, ok); rej(Object.assign(new Error(m.msg), { status: 400 })); };
    ev.once('reply:' + op + ':' + id, ok);
    ev.once('reply:error:' + id, bad);
  });
}

/** запустить процесс: argv, cwd (абсолютный путь внутри хранилища), pty, meta → {id, pid} */
export async function run({ id, argv, cwd, env, pty = false, cols, rows, meta, stderr, raw, sandbox }) {
  await connect();
  id = id || crypto.randomBytes(8).toString('hex');
  const p = reply('spawned', id);
  write({ op: 'spawn', id, argv, cwd, env, pty, cols, rows, meta, stderr, raw, sandbox });
  const r = await p;
  jobs.set(id, { id, pid: r.pid, running: true, code: null, started: Date.now(), meta: meta || null });
  return { id, pid: r.pid };
}
export async function input(id, data) { await connect(); write({ op: 'input', id, data: Buffer.from(data).toString('base64') }); }
export async function closeStdin(id) { await connect(); write({ op: 'close-stdin', id }); }
export async function kill(id, sig = 'TERM') { await connect(); write({ op: 'kill', id, sig }); }
export async function forget(id) { await connect(); write({ op: 'forget', id }); jobs.delete(id); }
/** последний вывод (до 256 КБ) и состояние */
export async function attach(id, onSync) { await connect(); const p = reply('replay', id); if (onSync) ev.once('reply:replay:' + id, onSync); write({ op: 'attach', id }); const r = await p; return { data: Buffer.from(r.data, 'base64'), job: r.job }; }
export async function list() { await connect(); return [...jobs.values()]; }
export const get = (id) => jobs.get(id) || null;
export const on = (event, id, fn) => { ev.on(event + ':' + id, fn); return () => ev.removeListener(event + ':' + id, fn); };
export const onExit = (fn) => { ev.on('exit', fn); return () => ev.removeListener('exit', fn); };
/** песочница для гостевых серверов: 'ok' или почему недоступна (старый раннер — null) */
export async function sandboxInfo() { await connect(); return sandboxState; }
export async function runnerHome() { await connect(); return home; }
/** выполнить команду и дождаться результата (без терминала) */
export async function exec(argv, cwd, { env, timeout = 120000, max = 4 * 1024 * 1024 } = {}) {
  // подписываемся до запуска: первый вывод может прийти в том же пакете, что и ответ «запущено»
  const id = crypto.randomBytes(8).toString('hex');
  let out = Buffer.alloc(0), t = null;
  const off1 = on('out', id, (d) => { if (out.length < max) out = Buffer.concat([out, d]); });
  const done = new Promise((resolve) => {
    const off2 = on('exit', id, (m) => { off1(); off2(); clearTimeout(t); forget(id).catch(() => {}); resolve({ code: m.code, out: out.toString('utf8') }); });
  });
  try { await run({ id, argv, cwd, env }); } catch (e) { off1(); throw e; }
  t = setTimeout(() => kill(id, 'KILL'), timeout);
  return done;
}
export const external = !!ext;
export const filesRoot = () => FILES_ROOT;
export function stopLocal() { if (child) try { child.kill('SIGTERM'); } catch { /* */ } }
fs.mkdirSync(config.dataDir, { recursive: true });
