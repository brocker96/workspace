// Серверы: игровые (Paper, Velocity) и любые свои программы (jar, Python, Node, команда) — как в Pterodactyl.
// Процессы живут в раннере (от пользователя wsrun) с id «srv-<id>»: переживают перезапуск Workspace.
// Сторож раз в несколько секунд сверяет «должен работать» (want) с тем, что идёт: поднимает упавшие,
// запускает после перезагрузки VPS (autostart) и сдаётся, если сервер падает по кругу.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, logEvent } from './db.js';
import { fail } from './http.js';
import { config } from './config.js';
import * as R from './runner.js';
import * as F from './files.js';
import * as DB from './databases.js';

export const KINDS = {
  paper: { title: 'Minecraft · Paper', java: true, mc: true, stop: 'stop', jar: 'server.jar', port: 25565 },
  velocity: { title: 'Minecraft · Velocity (прокси)', java: true, mc: true, stop: 'end', jar: 'velocity.jar', port: 25577 },
  jar: { title: 'Java-приложение (jar)', java: true, port: 30000 },
  python: { title: 'Python', port: 30000 },
  node: { title: 'Node.js', port: 30000 },
  custom: { title: 'Своя команда', port: 30000 },
  ...DB.DB_KINDS,
};
const PAPER_API = (process.env.WS_PAPER_API || 'https://fill.papermc.io').replace(/\/$/, '');
const UA = 'Workspace/' + config.version + ' (self-hosted server panel)';
const TICK_MS = +(process.env.WS_SRV_TICK_MS || 5000);
const STOP_WAIT = +(process.env.WS_SRV_STOP_MS || 45000);
const BACKOFF = +(process.env.WS_SRV_BACKOFF_MS || 3000);
const PORTS_FILE = path.join(config.dataDir, 'ports.json');
const PORTS_STATUS = path.join(config.dataDir, 'ports.status');
const jobId = (id) => 'srv-' + id;
const depsId = (id) => 'srvdeps-' + id;

/* ---------- хранение ---------- */
const st = new Map(); // id → состояние в памяти: остановка, падения, установка, игроки, CPU
const S = (id) => { if (!st.has(id)) st.set(id, { crashes: [], stopping: false, installing: null, players: null, note: '' }); return st.get(id); };
function rowOf(r) {
  if (!r) return null;
  let cfg = {}, ports = [];
  try { cfg = JSON.parse(r.cfg); } catch { /* */ }
  try { ports = JSON.parse(r.ports); } catch { /* */ }
  return { id: r.id, name: r.name, kind: r.kind, dir: r.dir, cfg, ports, autostart: !!r.autostart, restart: !!r.restart, want: !!r.want, created: r.created };
}
export const get = (id) => rowOf(db.prepare('SELECT * FROM servers WHERE id = ?').get(+id));
const must = (id) => get(id) || fail(404, 'Нет такого сервера');
const all = () => db.prepare('SELECT * FROM servers ORDER BY id').all().map(rowOf);
const setWant = (id, v) => db.prepare('UPDATE servers SET want = ? WHERE id = ?').run(v ? 1 : 0, id);
const absDir = (s) => F.real(s.dir);

/* ---------- порты ---------- */
function listening() {
  const out = new Set();
  for (const [f, udp] of [['tcp', 0], ['tcp6', 0], ['udp', 1], ['udp6', 1]]) {
    let t; try { t = fs.readFileSync('/proc/net/' + f, 'utf8'); } catch { continue; }
    for (const line of t.split('\n').slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c.length < 4) continue;
      if (!udp && c[3] !== '0A') continue; // LISTEN
      out.add((udp ? 'udp:' : 'tcp:') + parseInt(c[1].split(':')[1], 16));
    }
  }
  return out;
}
const protos = (p) => (p === 'both' ? ['tcp', 'udp'] : [p === 'udp' ? 'udp' : 'tcp']);
const RESERVED = new Set([22, 80, 443, config.port]);
/** свободен ли порт: не занят другим сервером из списка и никем в системе (кроме самого сервера, если он запущен) */
export function portFree(port, proto = 'tcp', selfId = null) {
  port = +port;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { free: false, reason: 'Порт — число от 1024 до 65535' };
  if (RESERVED.has(port)) return { free: false, reason: 'Порт занят Workspace или системой' };
  for (const [key, list] of extraPorts) if (list.some((p) => p.port === port && protos(proto).includes(p.proto))) return { free: false, reason: 'Порт занят: ' + key };
  for (const s of all()) if (s.id !== +selfId && s.ports.some((p) => +p.port === port && protos(p.proto).some((x) => protos(proto).includes(x)))) return { free: false, reason: 'Порт уже у сервера «' + s.name + '»' };
  const self = selfId != null && R.get(jobId(selfId)) && R.get(jobId(selfId)).running;
  const busy = listening();
  if (!self && protos(proto).some((x) => busy.has(x + ':' + port))) return { free: false, reason: 'Порт уже слушает другая программа' };
  return { free: true };
}
export function suggestPort(kind, selfId = null) {
  const from = (KINDS[kind] || KINDS.custom).port;
  for (let p = from; p < from + 2000; p++) if (portFree(p, 'tcp', selfId).free) return p;
  return null;
}
function cleanPorts(list, selfId) {
  if (!Array.isArray(list)) fail(400, 'Порты — список');
  if (list.length > 10) fail(400, 'Не больше 10 портов');
  const seen = new Set();
  return list.map((p, i) => {
    const port = +p.port, proto = ['tcp', 'udp', 'both'].includes(p.proto) ? p.proto : 'tcp';
    const chk = portFree(port, proto, selfId);
    if (!chk.free) fail(409, 'Порт ' + (p.port || '?') + ': ' + chk.reason, 'port');
    for (const x of protos(proto)) { if (seen.has(x + port)) fail(409, 'Порт ' + port + ' указан дважды', 'port'); seen.add(x + port); }
    return { port, proto, name: String(p.name || (i ? 'Порт ' + (i + 1) : 'Основной')).slice(0, 40), open: p.open !== false };
  });
}
/** порты других разделов Workspace (VPN): заняты для «Серверов» и открываются в ufw вместе с ними */
const extraPorts = new Map();
export function reservePorts(key, list) { extraPorts.set(key, list.map((p) => ({ port: +p.port, proto: p.proto || 'tcp' }))); syncPorts(); }
/** список портов, которые должны быть открыты в ufw; root-служба workspace-ports применяет его */
function syncPorts() {
  const want = [];
  for (const [key, list] of extraPorts) for (const p of list) want.push({ port: p.port, proto: p.proto, server: key });
  for (const s of all()) for (const p of s.ports) if (p.open) for (const x of protos(p.proto)) want.push({ port: p.port, proto: x, server: s.id });
  try { fs.writeFileSync(PORTS_FILE + '.tmp', JSON.stringify({ ts: Date.now(), ports: want })); fs.renameSync(PORTS_FILE + '.tmp', PORTS_FILE); } catch (e) { console.error('ports.json:', e.message); }
}
export function firewall() {
  try { return JSON.parse(fs.readFileSync(PORTS_STATUS, 'utf8')); } catch { return { ufw: 'unknown' }; }
}

/* ---------- Java ---------- */
let javaCache = null;
export function javaList() {
  if (javaCache && Date.now() - javaCache.ts < 60000) return javaCache.list;
  const list = [];
  const base = process.env.WS_JVM_DIR || '/usr/lib/jvm';
  let dirs = []; try { dirs = fs.readdirSync(base); } catch { /* */ }
  for (const d of dirs) {
    const bin = path.join(base, d, 'bin', 'java');
    let rel = ''; try { rel = fs.readFileSync(path.join(base, d, 'release'), 'utf8'); } catch { continue; }
    const m = /JAVA_VERSION="(\d+)(?:\.(\d+))?/.exec(rel);
    if (!m || !fs.existsSync(bin)) continue;
    const v = m[1] === '1' ? +m[2] : +m[1];
    if (!list.some((x) => x.version === v)) list.push({ version: v, path: bin, name: d });
  }
  list.sort((a, b) => b.version - a.version);
  javaCache = { ts: Date.now(), list };
  return list;
}
function javaFor(s) {
  if (s.cfg.java && s.cfg.java !== 'auto') { const j = javaList().find((x) => String(x.version) === String(s.cfg.java)); if (j) return j.path; }
  const need = +s.cfg.javaMin || 0;
  const ok = javaList().filter((x) => x.version >= need);
  return ok.length ? ok[ok.length - 1].path : 'java';
}

/* ---------- PaperMC (Fill API v3): версии и скачивание ---------- */
const vcache = new Map();
async function papi(p) {
  const r = await fetch(PAPER_API + p, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw Object.assign(new Error('PaperMC ответил ' + r.status), { status: 502 });
  return r.json();
}
const vkey = (v) => v.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? x.padStart(5, '0') : '~' + x)).join('.');
export async function versions(kind) {
  if (!KINDS[kind] || !KINDS[kind].mc) fail(400, 'Версии есть только у Paper и Velocity');
  const c = vcache.get(kind);
  if (c && Date.now() - c.ts < 3600e3) return c.list;
  let data;
  try { data = await papi('/v3/projects/' + kind); }
  catch (e) { if (c) return c.list; fail(502, 'Не удалось получить версии с PaperMC: ' + e.message, 'paper-api'); }
  const flat = [];
  const v = data.versions || {};
  for (const g of Object.keys(v)) for (const x of (Array.isArray(v[g]) ? v[g] : [])) flat.push(String(x));
  const list = [...new Set(flat)].sort((a, b) => vkey(b).localeCompare(vkey(a))).map((x) => ({ v: x, pre: /pre|rc|snapshot|beta|alpha/i.test(x) }));
  vcache.set(kind, { ts: Date.now(), list });
  return list;
}
/** последняя сборка версии: {build, url, sha256, size, java} */
async function latestBuild(kind, version) {
  const vi = await papi('/v3/projects/' + kind + '/versions/' + encodeURIComponent(version)).catch(() => null);
  const java = vi && vi.version && vi.version.java && vi.version.java.version ? +vi.version.java.version.minimum || 0 : 0;
  const builds = await papi('/v3/projects/' + kind + '/versions/' + encodeURIComponent(version) + '/builds');
  const list = Array.isArray(builds) ? builds : builds.builds || [];
  const b = list.find((x) => String(x.channel).toUpperCase() === 'STABLE') || list[0];
  if (!b) fail(404, 'У версии ' + version + ' нет сборок');
  const d = (b.downloads || {})['server:default'] || Object.values(b.downloads || {})[0];
  if (!d || !d.url) fail(502, 'PaperMC не дал ссылку на скачивание');
  return { build: b.id, url: d.url, sha256: d.checksums && d.checksums.sha256, size: d.size || 0, java, channel: b.channel };
}
/** скачать jar Paper/Velocity в папку сервера (в фоне, прогресс — в состоянии) */
export async function install(id, version) {
  const s = must(id);
  const k = KINDS[s.kind];
  if (!k.mc) fail(400, 'Скачивание есть только у Paper и Velocity');
  const x = S(s.id);
  if (x.installing && !x.installing.error) fail(409, 'Уже скачивается');
  version = String(version || s.cfg.version || '');
  if (!version) version = (await versions(s.kind)).find((v) => !v.pre).v;
  x.installing = { pct: 0, msg: 'Ищу сборку ' + version + '…', version };
  const dir = await absDir(s);
  (async () => {
    try {
      const b = await latestBuild(s.kind, version);
      x.installing.msg = 'Скачиваю ' + s.kind + ' ' + version + ' #' + b.build;
      const r = await fetch(b.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(10 * 60000) });
      if (!r.ok || !r.body) throw new Error('загрузка: ' + r.status);
      const total = +r.headers.get('content-length') || b.size || 0;
      const tmp = path.join(dir, '.' + k.jar + '.part');
      const out = fs.createWriteStream(tmp);
      const hash = crypto.createHash('sha256');
      let got = 0;
      for await (const ch of r.body) {
        hash.update(ch); got += ch.length;
        if (!out.write(ch)) await new Promise((res) => out.once('drain', res));
        if (total) x.installing.pct = Math.round((got / total) * 100);
      }
      await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
      if (b.sha256 && hash.digest('hex') !== b.sha256) { await fsp.unlink(tmp).catch(() => {}); throw new Error('контрольная сумма не совпала'); }
      await fsp.rename(tmp, path.join(dir, k.jar));
      await fsp.chmod(path.join(dir, k.jar), 0o660).catch(() => {});
      const cur = must(s.id);
      update(s.id, { cfg: { ...cur.cfg, version, build: b.build, javaMin: b.java || cur.cfg.javaMin || 0 } }, true);
      x.installing = null;
      x.note = 'Установлен ' + s.kind + ' ' + version + ' #' + b.build;
      logEvent('server-install', { detail: s.name + ' ' + version + ' #' + b.build });
    } catch (e) {
      x.installing = { error: e.message || String(e), version };
    }
  })();
  return { ok: true };
}

/* ---------- файлы конфигурации ---------- */
const propsPath = async (s) => path.join(await absDir(s), 'server.properties');
function parseProps(t) {
  const o = {};
  for (const line of t.split('\n')) { const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]\s*(.*?)\s*$/.exec(line); if (m) o[m[1]] = m[2]; }
  return o;
}
async function readFile(p) { try { return await fsp.readFile(p, 'utf8'); } catch { return null; } }
export async function properties(id) {
  const s = must(id);
  if (s.kind !== 'paper') fail(400, 'server.properties есть только у Paper');
  const t = await readFile(await propsPath(s));
  return { exists: t != null, props: t ? parseProps(t) : {} };
}
/** поменять ключи, сохранив остальные строки и комментарии */
export async function setProperties(id, patch, quiet) {
  const s = must(id);
  const file = await propsPath(s);
  const t = (await readFile(file)) || '#Minecraft server properties\n';
  const left = new Map(Object.entries(patch).map(([k, v]) => [String(k).trim(), String(v).replace(/[\r\n]/g, ' ')]));
  for (const k of left.keys()) if (!/^[\w.-]+$/.test(k)) fail(400, 'Недопустимый ключ: ' + k);
  const lines = t.replace(/\n$/, '').split('\n').map((line) => {
    const m = /^\s*([^#!=:\s][^=:]*?)\s*[=:]/.exec(line);
    if (m && left.has(m[1])) { const v = left.get(m[1]); left.delete(m[1]); return m[1] + '=' + v; }
    return line;
  });
  for (const [k, v] of left) lines.push(k + '=' + v);
  await fsp.writeFile(file, lines.join('\n') + '\n', { mode: 0o660 });
  if (!quiet) logEvent('server-props', { detail: s.name + ': ' + Object.keys(patch).join(', ').slice(0, 200) });
  return properties(id);
}
async function eulaOk(s) { return /^\s*eula\s*=\s*true\s*$/m.test((await readFile(path.join(await absDir(s), 'eula.txt'))) || ''); }
export async function acceptEula(id) {
  const s = must(id);
  await fsp.writeFile(path.join(await absDir(s), 'eula.txt'), '# Принято в Workspace ' + new Date().toISOString() + ' — https://aka.ms/MinecraftEULA\neula=true\n', { mode: 0o660 });
  logEvent('server-eula', { detail: s.name });
  return { ok: true };
}
/** Velocity: адрес прослушивания в velocity.toml → основной порт. true — если файл поменялся */
async function velocityBind(s) {
  const file = path.join(await absDir(s), 'velocity.toml');
  const t = await readFile(file);
  if (t == null || !s.ports[0]) return false;
  const want = 'bind = "0.0.0.0:' + s.ports[0].port + '"';
  if (new RegExp('^\\s*' + want.replace(/[.*+?^${}()|[\]\\"]/g, '\\$&') + '\\s*$', 'm').test(t)) return false;
  const n = /^\s*bind\s*=.*$/m.test(t) ? t.replace(/^\s*bind\s*=.*$/m, want) : want + '\n' + t;
  await fsp.writeFile(file, n);
  return true;
}

/* ---------- запуск ---------- */
export function splitArgs(s) {
  const out = []; let cur = '', q = null, has = false;
  for (const c of String(s || '')) {
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; has = true; continue; }
    if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; continue; }
    cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}
async function argvOf(s, dir) {
  const c = s.cfg, k = KINDS[s.kind], ram = Math.max(0, +c.ram || 0);
  if (k.db) return DB.argv(s, dir);
  const args = splitArgs(c.args);
  if (k.java) {
    const jar = s.kind === 'jar' ? String(c.jar || '') : k.jar;
    if (!jar) fail(400, 'Не выбран jar-файл', 'no-jar');
    if (!fs.existsSync(path.join(dir, jar))) fail(400, k.mc ? 'Ядро сервера ещё не скачано' : 'Нет файла ' + jar, 'no-jar');
    const mem = ram ? (k.mc ? ['-Xms' + ram + 'M', '-Xmx' + ram + 'M'] : ['-Xmx' + ram + 'M']) : [];
    const gc = k.mc ? ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200', '-XX:+DisableExplicitGC'] : [];
    const tail = s.kind === 'paper' ? ['--nogui'] : [];
    return [javaFor(s), ...mem, ...gc, '-Dfile.encoding=UTF-8', '-Dterminal.jline=false', '-Dterminal.ansi=true', ...splitArgs(c.jvm), '-jar', jar, ...tail, ...args];
  }
  if (s.kind === 'python') {
    const entry = String(c.entry || 'main.py');
    const venv = path.join(dir, '.venv', 'bin', 'python');
    return [fs.existsSync(venv) ? venv : 'python3', '-u', entry, ...args];
  }
  if (s.kind === 'node') return ['node', ...(ram ? ['--max-old-space-size=' + ram] : []), String(c.entry || 'index.js'), ...args];
  const cmd = String(c.cmd || '').trim();
  if (!cmd) fail(400, 'Не указана команда запуска', 'no-cmd');
  return ['bash', '-c', cmd];
}
/** у сервера есть гости → его код (плагины, npm-скрипты) мог написать гость: запуск в песочнице, видна только своя папка */
const guestCode = (s, dir) => (db.prepare('SELECT 1 FROM server_access WHERE server_id = ? LIMIT 1').get(s.id) ? { dir } : undefined);
function envOf(s) {
  const env = {};
  if (s.ports[0]) { env.PORT = String(s.ports[0].port); env.SERVER_PORT = env.PORT; }
  s.ports.forEach((p, i) => { env['PORT_' + i] = String(p.port); });
  for (const [k, v] of Object.entries(s.cfg.env || {})) if (/^[A-Z_][A-Z0-9_]*$/i.test(k)) env[k] = String(v);
  return env;
}
const running = (id) => { const j = R.get(jobId(id)); return !!(j && j.running); };

async function spawnServer(s) {
  const dir = await absDir(s);
  if (s.kind === 'paper') {
    if (!(await eulaOk(s))) fail(400, 'Нужно принять EULA Minecraft', 'eula');
    if (s.ports[0]) await setProperties(s.id, { 'server-port': s.ports[0].port, 'query.port': s.ports[0].port }, true);
  }
  if (s.kind === 'velocity') await velocityBind(s);
  if (KINDS[s.kind].db) await DB.prepare(s, dir);
  const argv = await argvOf(s, dir);
  const x = S(s.id);
  x.stopping = false; x.note = ''; x.cpu = null;
  await R.run({ id: jobId(s.id), argv, cwd: dir, env: envOf(s), pty: false, sandbox: guestCode(s, dir), meta: { kind: 'server', sid: s.id, name: s.name, stop: KINDS[s.kind].stop || null, sig: KINDS[s.kind].sig || null } });
  x.started = Date.now();
  // Velocity при первом запуске сам создаёт velocity.toml с портом 25577 — подставим наш и перезапустим
  if (s.kind === 'velocity') watchVelocity(s.id);
}
function watchVelocity(id) {
  let n = 0;
  const t = setInterval(async () => {
    const s = get(id);
    if (!s || !running(id) || ++n > 60) return clearInterval(t);
    try {
      if (await velocityBind(s)) { clearInterval(t); S(id).note = 'Порт записан в velocity.toml — перезапускаю'; S(id).stopping = true; await R.input(jobId(id), '\nend\n'); }
      else if (fs.existsSync(path.join(await absDir(s), 'velocity.toml'))) clearInterval(t);
    } catch { clearInterval(t); }
  }, 1000);
  t.unref();
}

export async function start(id) {
  const s = must(id);
  if (S(s.id).installing && !S(s.id).installing.error) fail(409, 'Подожди — ядро ещё скачивается');
  if (!running(s.id)) await spawnServer(s);
  setWant(s.id, 1);
  S(s.id).crashes = [];
  S(s.id).gaveUp = false;
  return { ok: true };
}
export async function stop(id, { restart = false } = {}) {
  const s = must(id);
  setWant(s.id, restart ? 1 : 0);
  const x = S(s.id);
  if (!running(s.id)) return { ok: true };
  x.stopping = true;
  const cmd = KINDS[s.kind].stop || s.cfg.stopCmd;
  if (cmd) await R.input(jobId(s.id), cmd + '\n'); else await R.kill(jobId(s.id), KINDS[s.kind].sig || 'INT');
  clearTimeout(x.stopT);
  // не остановился сам — TERM, раннер через 15 с добьёт KILL
  x.stopT = setTimeout(() => { if (running(s.id)) R.kill(jobId(s.id), 'TERM').catch(() => {}); }, STOP_WAIT);
  x.stopT.unref();
  return { ok: true };
}
export const restart = (id) => stop(id, { restart: true });
export async function kill(id) { const s = must(id); setWant(s.id, 0); S(s.id).stopping = true; await R.kill(jobId(s.id), 'KILL'); return { ok: true }; }
export async function command(id, line) {
  const s = must(id);
  if (!running(s.id)) fail(409, 'Сервер не запущен');
  line = String(line || '').replace(/[\r\n]+/g, ' ').slice(0, 2000);
  await R.input(jobId(s.id), line + '\n');
  return { ok: true };
}
/** установка зависимостей Python/Node — отдельная задача с выводом */
export async function deps(id) {
  const s = must(id);
  const dir = await absDir(s);
  let cmd;
  if (s.kind === 'python') {
    if (!fs.existsSync(path.join(dir, 'requirements.txt'))) fail(400, 'Нет requirements.txt');
    cmd = '[ -x .venv/bin/python ] || python3 -m venv .venv && .venv/bin/pip install --disable-pip-version-check -r requirements.txt';
  } else if (s.kind === 'node') {
    if (!fs.existsSync(path.join(dir, 'package.json'))) fail(400, 'Нет package.json');
    cmd = fs.existsSync(path.join(dir, 'package-lock.json')) ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
  } else fail(400, 'Зависимости ставятся только для Python и Node');
  const j = R.get(depsId(s.id));
  if (j && j.running) fail(409, 'Установка уже идёт');
  if (j) await R.forget(depsId(s.id));
  await R.run({ id: depsId(s.id), argv: ['bash', '-c', cmd], cwd: dir, pty: true, sandbox: guestCode(s, dir), cols: 120, rows: 30, meta: { kind: 'server-deps', sid: s.id, name: s.name } });
  return { id: depsId(s.id) };
}

/* ---------- сторож ---------- */
let tickT = null, booted = false;
async function tick() {
  try {
    await R.list();
    if (!booted) {
      booted = true;
      // после перезапуска Workspace: работает — оставляем; после перезагрузки VPS — поднимаем только autostart
      for (const s of all()) setWant(s.id, running(s.id) || s.autostart ? 1 : 0);
    }
    for (const s of all()) {
      const x = S(s.id);
      if (!s.want || running(s.id) || (x.installing && !x.installing.error)) continue;
      if (x.next && Date.now() < x.next) continue;
      try { await spawnServer(s); }
      catch (e) { x.note = 'Не запустился: ' + e.message; setWant(s.id, 0); }
    }
  } catch { /* раннер недоступен — попробуем в следующий раз */ }
}
function onExit(m) {
  if (!m.id || !m.id.startsWith('srv-')) return;
  const id = +m.id.slice(4), s = get(id);
  if (!s) return;
  const x = S(id);
  clearTimeout(x.stopT);
  const crashed = !x.stopping && m.code !== 0 && !(m.signal === 'SIGINT' || m.signal === 'SIGTERM');
  if (x.stopping) { x.stopping = false; if (s.want) x.next = Date.now() + 1000; return; }
  if (!crashed) { setWant(id, 0); x.note = m.code === 0 ? 'Сервер остановился сам (код 0)' : 'Остановлен сигналом ' + m.signal; return; }
  x.crashes = x.crashes.filter((t) => Date.now() - t < 10 * 60000).concat(Date.now());
  if (!s.restart) { setWant(id, 0); x.note = 'Упал с кодом ' + m.code; notify(s, 'упал с кодом ' + m.code); return; }
  if (x.crashes.length >= 5) {
    setWant(id, 0); x.gaveUp = true; x.note = 'Падает по кругу — автоперезапуск выключен до ручного старта';
    notify(s, 'падает по кругу (5 раз за 10 минут), автоперезапуск остановлен');
    return;
  }
  x.next = Date.now() + Math.min(60000, BACKOFF * 2 ** (x.crashes.length - 1));
  x.note = 'Упал с кодом ' + m.code + ' — перезапуск через ' + Math.round((x.next - Date.now()) / 1000) + ' с';
  notify(s, 'упал с кодом ' + m.code + ', перезапускаю');
}
async function notify(s, text) {
  try { const M = await import('./monitor.js'); M.event('server:' + s.id, 'warn', 'Сервер «' + s.name + '» ' + text, null); } catch { /* */ }
}
export function startSupervisor() {
  if (tickT) return;
  R.onExit(onExit);
  syncPorts();
  tick();
  tickT = setInterval(tick, TICK_MS);
  tickT.unref();
}

/* ---------- нагрузка: CPU и память группы процессов ---------- */
const HZ = 100;
let scan = { ts: 0, groups: new Map() };
function procScan() {
  if (Date.now() - scan.ts < 1500) return scan.groups;
  const groups = new Map();
  let pids = []; try { pids = fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)); } catch { /* */ }
  for (const pid of pids) {
    let t; try { t = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); } catch { continue; }
    const f = t.slice(t.lastIndexOf(')') + 2).split(' ');
    const pg = +f[2], ticks = +f[11] + +f[12], rss = +f[21] * 4096;
    const g = groups.get(pg) || { ticks: 0, rss: 0, n: 0 };
    g.ticks += ticks; g.rss += rss; g.n++;
    groups.set(pg, g);
  }
  scan = { ts: Date.now(), groups };
  return groups;
}
function usage(id) {
  const j = R.get(jobId(id));
  if (!j || !j.running) return null;
  const g = procScan().get(j.pid);
  if (!g) return null;
  const x = S(id), now = Date.now();
  if (x.cpuPrev && x.cpuPrev.pid === j.pid && now - x.cpuPrev.ts > 500) x.cpu = Math.max(0, ((g.ticks - x.cpuPrev.ticks) / HZ) / ((now - x.cpuPrev.ts) / 1000) * 100);
  if (!x.cpuPrev || now - x.cpuPrev.ts > 1000) x.cpuPrev = { pid: j.pid, ticks: g.ticks, ts: now };
  return { cpu: x.cpu == null ? null : Math.round(x.cpu * 10) / 10, mem: g.rss, procs: g.n };
}

/* ---------- игроки: пинг Minecraft (Server List Ping) ---------- */
const varint = (n) => { const b = []; n >>>= 0; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); };
const mcStr = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); };
const packet = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([varint(body.length), body]); };
function readVarint(b, o) { let n = 0, sh = 0, c; do { if (o >= b.length) return null; c = b[o++]; n |= (c & 0x7f) << sh; sh += 7; } while (c & 0x80 && sh < 35); return [n >>> 0, o]; }
export function slp(port, host = '127.0.0.1', ms = 3000) {
  return new Promise((resolve) => {
    const c = net.createConnection({ host, port });
    let buf = Buffer.alloc(0), done = false;
    const end = (v) => { if (done) return; done = true; clearTimeout(t); c.destroy(); resolve(v); };
    const t = setTimeout(() => end(null), ms);
    c.on('connect', () => {
      const hp = Buffer.alloc(2); hp.writeUInt16BE(port);
      c.write(Buffer.concat([packet(varint(0), varint(0xffffffff), mcStr(host), hp, varint(1)), packet(varint(0))]));
    });
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const a = readVarint(buf, 0); if (!a) return;
      if (buf.length < a[1] + a[0]) return;
      const p = readVarint(buf, a[1]); if (!p || p[0] !== 0) return end(null);
      const l = readVarint(buf, p[1]); if (!l) return end(null);
      try {
        const j = JSON.parse(buf.slice(l[1], l[1] + l[0]).toString('utf8'));
        const motd = typeof j.description === 'string' ? j.description : j.description ? [j.description.text || '', ...(j.description.extra || []).map((e) => (typeof e === 'string' ? e : e.text || ''))].join('') : '';
        end({ online: j.players ? j.players.online : 0, max: j.players ? j.players.max : 0, sample: ((j.players && j.players.sample) || []).map((x) => x.name).slice(0, 20), version: j.version ? j.version.name : '', motd: motd.replace(/§./g, '') });
      } catch { end(null); }
    });
    c.on('error', () => end(null));
  });
}
async function players(s, fresh) {
  if (!KINDS[s.kind].mc || !s.ports[0] || !running(s.id)) return null;
  const x = S(s.id);
  if (!fresh && x.players && Date.now() - x.players.ts < 15000) return x.players.v;
  const v = await slp(s.ports[0].port);
  x.players = { ts: Date.now(), v };
  return v;
}

/* ---------- список и карточка ---------- */
function stateOf(s) {
  const x = S(s.id), j = R.get(jobId(s.id));
  const run = !!(j && j.running);
  let state = run ? (x.stopping ? 'stopping' : 'running') : (x.installing && !x.installing.error ? 'installing' : s.want ? 'starting' : 'stopped');
  if (!run && x.gaveUp) state = 'crashed';
  return { state, started: run ? j.started : null, exit: !run && j ? { code: j.code, signal: j.signal, ended: j.ended } : null, note: x.note || '', installing: x.installing };
}
async function view(s, fresh) {
  return { ...s, ...stateOf(s), usage: usage(s.id), players: await players(s, fresh).catch(() => null), title: KINDS[s.kind].title, mc: !!KINDS[s.kind].mc, db: !!KINDS[s.kind].db };
}
export async function list() {
  await R.list().catch(() => {});
  return Promise.all(all().map((s) => view(s)));
}
const duCache = new Map();
function du(dir) {
  const c = duCache.get(dir);
  if (c && Date.now() - c.ts < 60000) return Promise.resolve(c.v);
  return new Promise((res) => execFile('du', ['-sb', dir], { timeout: 10000 }, (e, out) => { const v = e ? null : +String(out).split(/\s/)[0]; duCache.set(dir, { ts: Date.now(), v }); res(v); }));
}
export async function detail(id, fresh) {
  const s = must(id);
  await R.list().catch(() => {});
  const out = await view(s, fresh);
  try { out.disk = await du(await absDir(s)); } catch { out.disk = null; }
  if (s.kind === 'paper') out.eula = await eulaOk(s).catch(() => false);
  if (KINDS[s.kind].java) out.javaPath = javaFor(s);
  const d = R.get(depsId(s.id));
  out.deps = d ? { id: d.id, running: d.running, code: d.code } : null;
  return out;
}

/* ---------- создание, правка, удаление ---------- */
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g' };
const slug = (n) => [...n.toLowerCase()].map((c) => TR[c] ?? c).join('').normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
function cleanCfg(kind, b, old = {}) {
  const c = { ...old };
  const str = (k, max = 500) => { if (b[k] !== undefined) c[k] = String(b[k] ?? '').slice(0, max); };
  if (b.ram !== undefined) { const r = Math.round(+b.ram || 0); if (r && (r < 128 || r > Math.floor(os.totalmem() / 1048576))) fail(400, 'Память: от 128 МБ до объёма сервера'); c.ram = r; }
  str('args'); str('jvm'); str('entry', 200); str('cmd', 2000); str('stopCmd', 100); str('jar', 200); str('java', 20); str('version', 40);
  for (const k of ['entry', 'jar']) if (c[k] && (c[k].includes('..') || c[k].startsWith('/'))) fail(400, 'Путь к файлу — внутри папки сервера');
  if (b.env !== undefined) {
    if (typeof b.env !== 'object' || Array.isArray(b.env) || !b.env) fail(400, 'Переменные — объект');
    const e = {};
    for (const [k, v] of Object.entries(b.env).slice(0, 50)) { if (!/^[A-Z_][A-Z0-9_]*$/i.test(k)) fail(400, 'Имя переменной: ' + k); e[k] = String(v).slice(0, 2000); }
    c.env = e;
  }
  return c;
}
export async function create(b) {
  const kind = String(b.kind || '');
  if (!KINDS[kind]) fail(400, 'Неизвестный тип сервера');
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) fail(400, 'Нужно название');
  // папка: указанная или /servers/<имя>
  let dir = b.dir ? F.norm(String(b.dir)) : null;
  if (!dir) {
    const base = '/servers/' + (slug(name) || kind);
    dir = base;
    for (let i = 2; fs.existsSync(path.join(F.ROOT, ...F.parts(dir))); i++) dir = base + '-' + i;
  }
  if (dir === '/') fail(400, 'Нельзя использовать корень хранилища');
  if (all().some((s) => s.dir === dir)) fail(409, 'Эта папка уже у другого сервера');
  let ports = b.ports;
  if (!Array.isArray(ports) || !ports.length) { const p = suggestPort(kind); ports = p ? [{ port: p, proto: 'tcp', name: 'Основной', open: !KINDS[kind].db }] : []; }
  ports = cleanPorts(ports, null);
  const cfg = { ...cleanCfg(kind, b), ...DB.newConfig(kind) };
  if (KINDS[kind].mc && !cfg.ram) cfg.ram = kind === 'velocity' ? 512 : 2048;
  const absd = path.join(F.ROOT, ...F.parts(dir));
  await fsp.mkdir(absd, { recursive: true });
  const r = db.prepare('INSERT INTO servers (name, kind, dir, cfg, ports, autostart, restart, want, created) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)')
    .run(name, kind, dir, JSON.stringify(cfg), JSON.stringify(ports), b.autostart ? 1 : 0, b.restart === false ? 0 : 1, Date.now());
  const id = Number(r.lastInsertRowid);
  syncPorts();
  if (kind === 'paper') {
    if (b.eula) await acceptEula(id);
    if (!fs.existsSync(path.join(absd, 'server.properties'))) await setProperties(id, { motd: name.replace(/[^\x20-\x7e]/g, '') || 'A Minecraft Server', 'server-port': ports[0] ? ports[0].port : 25565 }, true);
  }
  if (kind === 'python' && !fs.existsSync(path.join(absd, cfg.entry || 'main.py')) && b.sample) await fsp.writeFile(path.join(absd, cfg.entry || 'main.py'), 'import os, time\n\nprint("Запущен на порту", os.environ.get("PORT"))\nwhile True:\n    time.sleep(60)\n', { mode: 0o660 });
  if (KINDS[kind].mc && b.download !== false) await install(id, cfg.version).catch((e) => { S(id).installing = { error: e.message }; });
  logEvent('server-create', { detail: name + ' (' + kind + ') ' + dir });
  return get(id);
}
export function update(id, b, quiet) {
  const s = must(id);
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 60) || s.name : s.name;
  const cfg = b.cfg ? (quiet ? b.cfg : cleanCfg(s.kind, b.cfg, s.cfg)) : s.cfg;
  const ports = b.ports !== undefined ? cleanPorts(b.ports, s.id) : s.ports;
  db.prepare('UPDATE servers SET name = ?, cfg = ?, ports = ?, autostart = ?, restart = ? WHERE id = ?')
    .run(name, JSON.stringify(cfg), JSON.stringify(ports), (b.autostart !== undefined ? b.autostart : s.autostart) ? 1 : 0, (b.restart !== undefined ? b.restart : s.restart) ? 1 : 0, s.id);
  if (b.ports !== undefined) syncPorts();
  if (!quiet) logEvent('server-update', { detail: name });
  return get(s.id);
}
export async function remove(id, withFiles) {
  const s = must(id);
  if (running(s.id)) fail(409, 'Сначала останови сервер');
  db.prepare('DELETE FROM servers WHERE id = ?').run(s.id);
  for (const j of [jobId(s.id), depsId(s.id)]) if (R.get(j)) await R.forget(j).catch(() => {});
  st.delete(s.id);
  syncPorts();
  if (withFiles) await F.trash([s.dir]).catch(() => {});
  logEvent('server-delete', { detail: s.name + (withFiles ? ' (файлы в корзину)' : '') });
  return { ok: true };
}

/* ---------- плагины ---------- */
const pluginsDir = async (s) => { const d = path.join(await absDir(s), 'plugins'); await fsp.mkdir(d, { recursive: true }); return d; };
const mcOnly = (s) => { if (!KINDS[s.kind].mc) fail(400, 'Плагины — только у Paper и Velocity'); };
export async function plugins(id) {
  const s = must(id); mcOnly(s);
  const d = await pluginsDir(s);
  const out = [];
  for (const n of await fsp.readdir(d)) {
    if (!/\.jar(\.disabled)?$/.test(n)) continue;
    const t = await fsp.stat(path.join(d, n)).catch(() => null);
    if (t && t.isFile()) out.push({ name: n, on: n.endsWith('.jar'), size: t.size, mtime: t.mtimeMs });
  }
  return { plugins: out.sort((a, b) => a.name.localeCompare(b.name)), dir: s.dir + '/plugins' };
}
const baseOf = (n) => n.replace(/\.jar(\.disabled)?$/, '').replace(/[-_]v?\d[\w.+-]*$/, '').toLowerCase();
/** положить собранный jar из «Кода» (или любой из хранилища) в plugins/; старую версию того же плагина — в корзину */
export async function addPlugin(id, from) {
  const s = must(id); mcOnly(s);
  const src = await F.real(String(from || ''));
  if (!/\.jar$/i.test(src)) fail(400, 'Нужен .jar');
  const d = await pluginsDir(s);
  const name = path.basename(src);
  const replaced = [];
  for (const n of await fsp.readdir(d)) {
    if (n !== name && /\.jar(\.disabled)?$/.test(n) && baseOf(n) === baseOf(name)) { await F.trash([s.dir + '/plugins/' + n]).catch(() => {}); replaced.push(n); }
  }
  await fsp.copyFile(src, path.join(d, name));
  await fsp.chmod(path.join(d, name), 0o660).catch(() => {});
  logEvent('server-plugin', { detail: s.name + ': ' + name });
  return { name, replaced, running: running(s.id) };
}
export async function togglePlugin(id, name) {
  const s = must(id); mcOnly(s);
  name = F.checkName(String(name || ''));
  const d = await pluginsDir(s);
  if (!/\.jar(\.disabled)?$/.test(name) || !fs.existsSync(path.join(d, name))) fail(404, 'Нет такого плагина');
  const to = name.endsWith('.disabled') ? name.slice(0, -9) : name + '.disabled';
  await fsp.rename(path.join(d, name), path.join(d, to));
  return { name: to };
}

/* ---------- базы данных ---------- */
/** вызов управления базой: fn(s с флагом running, абсолютная папка, адрес для строк подключения) */
export async function dbCall(id, host, fn) {
  const s = must(id);
  if (!KINDS[s.kind].db) fail(400, 'Это не база данных');
  await R.list().catch(() => {});
  return fn({ ...s, running: running(s.id) }, await absDir(s), host);
}
const needRun = (s) => { if (!s.running) fail(409, 'Сначала запусти сервер базы', 'not-running'); };
export const dbInfo = (id, host) => dbCall(id, host, (s, dir) => DB.info(s, dir, host).then((r) => ({ ...r, available: DB.available()[s.kind] })));
export const dbCreate = (id, host, b) => dbCall(id, host, (s, dir) => { needRun(s); return DB.createDb(s, dir, host, b); });
export const dbDrop = (id, host, name) => dbCall(id, host, (s, dir) => { needRun(s); return DB.dropDb(s, dir, name); });
export const dbUser = (id, host, b) => dbCall(id, host, (s, dir) => { needRun(s); return DB.createUser(s, dir, host, b); });
export const dbDropUser = (id, host, name) => dbCall(id, host, (s, dir) => { needRun(s); return DB.dropUser(s, dir, name); });
export const dbBackup = (id, host, name) => dbCall(id, host, (s, dir) => { needRun(s); return DB.backup(s, dir, name); });
export const dbRestore = (id, host, name, file) => dbCall(id, host, (s, dir) => { needRun(s); return DB.restore(s, dir, name, file); });
export const dbPassword = (id, host, name) => dbCall(id, host, async (s, dir) => {
  if (s.kind !== 'redis') needRun(s);
  const r = await DB.resetPassword(s, dir, host, name);
  if (r.redis) { update(s.id, { cfg: { ...get(s.id).cfg, password: r.password } }, true); logEvent('db-password', { detail: s.name + ' (Redis)' }); } // redis.conf перепишется при следующем запуске
  return r;
});
export const dbAvailable = () => DB.available();
