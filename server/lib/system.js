// Состояние сервера: CPU, память, диск, сеть, аптайм. Сэмплы каждые 5 с, история за 15 минут.
import os from 'node:os';
import fs from 'node:fs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const HISTORY = 180; // 180 × 5 с = 15 минут

function cpuTimes() {
  const line = read('/proc/stat').split('\n')[0];
  if (line.startsWith('cpu ')) {
    const v = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = v[3] + (v[4] || 0);
    return { idle, total: v.reduce((a, b) => a + b, 0) };
  }
  let idle = 0, total = 0;
  for (const c of os.cpus()) { const t = c.times; idle += t.idle; total += t.user + t.nice + t.sys + t.idle + t.irq; }
  return { idle, total };
}
function memInfo() {
  const txt = read('/proc/meminfo');
  if (!txt) return { total: os.totalmem(), used: os.totalmem() - os.freemem(), swapTotal: 0, swapUsed: 0 };
  const m = {};
  txt.split('\n').forEach((l) => { const x = /^(\w+):\s+(\d+)/.exec(l); if (x) m[x[1]] = +x[2] * 1024; });
  const avail = m.MemAvailable ?? m.MemFree;
  return { total: m.MemTotal, used: m.MemTotal - avail, swapTotal: m.SwapTotal || 0, swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0) };
}
function netBytes() {
  let rx = 0, tx = 0;
  read('/proc/net/dev').split('\n').slice(2).forEach((l) => {
    const [name, rest] = l.split(':');
    if (!rest || /^\s*(lo|docker|veth|br-)/.test(name)) return;
    const v = rest.trim().split(/\s+/).map(Number);
    rx += v[0]; tx += v[8];
  });
  return { rx, tx };
}
export function disk(p = '/') {
  try {
    const s = fs.statfsSync(p);
    const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
    return { total, used: total - s.bfree * s.bsize, free };
  } catch { return null; }
}
function osName() {
  const r = read('/etc/os-release');
  const m = /^PRETTY_NAME="?([^"\n]+)/m.exec(r);
  return m ? m[1] : os.type() + ' ' + os.release();
}

const hist = [];
let prevCpu = cpuTimes(), prevNet = netBytes(), prevT = Date.now();
function sample() {
  const now = Date.now(), c = cpuTimes(), n = netBytes(), dt = (now - prevT) / 1000 || 1;
  const cpu = c.total - prevCpu.total > 0 ? 1 - (c.idle - prevCpu.idle) / (c.total - prevCpu.total) : 0;
  const mem = memInfo();
  hist.push({ t: now, cpu: Math.max(0, Math.min(1, cpu)), mem: mem.used / mem.total, swap: mem.swapTotal ? mem.swapUsed / mem.swapTotal : 0, load: os.loadavg()[0], rx: Math.max(0, (n.rx - prevNet.rx) / dt), tx: Math.max(0, (n.tx - prevNet.tx) / dt) });
  if (hist.length > HISTORY) hist.shift();
  prevCpu = c; prevNet = n; prevT = now;
}
sample();
setInterval(sample, 5000).unref();

export function snapshot() {
  const mem = memInfo();
  const last = hist[hist.length - 1] || {};
  return {
    hostname: os.hostname(), os: osName(), kernel: os.release(), arch: os.arch(), node: process.version,
    cores: os.cpus().length, load: os.loadavg(), uptime: os.uptime(), appUptime: process.uptime(),
    cpu: last.cpu || 0, mem, disk: disk('/'), net: { rx: last.rx || 0, tx: last.tx || 0 },
    history: hist.map((x) => [x.t, +x.cpu.toFixed(3), +x.mem.toFixed(3), Math.round(x.rx), Math.round(x.tx)]),
  };
}

/** Средние за последние ms миллисекунд по 5-секундным сэмплам */
export function recent(ms) {
  const from = Date.now() - ms;
  const xs = hist.filter((x) => x.t >= from);
  if (!xs.length) return null;
  const avg = (k) => xs.reduce((a, x) => a + (x[k] || 0), 0) / xs.length;
  return { n: xs.length, span: xs.length ? Date.now() - xs[0].t : 0, cpu: avg('cpu'), mem: avg('mem'), swap: avg('swap'), load: avg('load'), rx: avg('rx'), tx: avg('tx') };
}
export const cores = () => os.cpus().length || 1;

/* ---------- процессы: CPU% считаем по разнице тиков между двумя замерами ---------- */
const CLK = 100;
const PAGE = 4096;
function procTable() {
  const out = new Map();
  let names;
  try { names = fs.readdirSync('/proc'); } catch { return out; }
  for (const pid of names) {
    if (!/^\d+$/.test(pid)) continue;
    const st = read('/proc/' + pid + '/stat');
    const i = st.lastIndexOf(')');
    if (i < 0) continue;
    const comm = st.slice(st.indexOf('(') + 1, i);
    const f = st.slice(i + 2).split(' ');
    out.set(pid, { pid: +pid, name: comm, state: f[0], ticks: +f[11] + +f[12], rss: +f[21] * PAGE });
  }
  return out;
}
let prevProc = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function processes(limit = 10) {
  if (!prevProc || Date.now() - prevProc.t > 30000) { prevProc = { t: Date.now(), map: procTable() }; await sleep(600); }
  const now = Date.now(), map = procTable(), dt = (now - prevProc.t) / 1000 || 1;
  const list = [];
  for (const [pid, p] of map) {
    const was = prevProc.map.get(pid);
    const cpu = was ? Math.max(0, (p.ticks - was.ticks) / CLK / dt) : 0;
    let cmd = read('/proc/' + pid + '/cmdline').split('\0').filter(Boolean).join(' ');
    list.push({ pid: p.pid, name: p.name, cmd: cmd.slice(0, 160), cpu: +cpu.toFixed(3), rss: p.rss, state: p.state });
  }
  prevProc = { t: now, map };
  const total = memInfo().total;
  list.forEach((p) => { p.mem = +(p.rss / total).toFixed(4); });
  const byCpu = [...list].sort((a, b) => b.cpu - a.cpu || b.rss - a.rss).slice(0, limit);
  const byMem = [...list].sort((a, b) => b.rss - a.rss).slice(0, limit);
  return { count: list.length, byCpu, byMem };
}

/* ---------- открытые порты (TCP LISTEN) ---------- */
function hexIp(h) {
  if (h.length === 8) return [3, 2, 1, 0].map((i) => parseInt(h.slice(i * 2, i * 2 + 2), 16)).join('.');
  // IPv6: 4 слова по 4 байта в обратном порядке байт
  const words = [];
  for (let w = 0; w < 4; w++) { const x = h.slice(w * 8, w * 8 + 8); words.push(x.slice(6, 8) + x.slice(4, 6), x.slice(2, 4) + x.slice(0, 2)); }
  const v6 = words.map((x) => x.replace(/^0+(?=.)/, '')).join(':').replace(/(^|:)0(:0)+(:|$)/, '::');
  if (/^::ffff:/i.test(v6)) return v6;
  return v6;
}
export function ports() {
  const seen = new Map();
  for (const [file, v6] of [['/proc/net/tcp', false], ['/proc/net/tcp6', true]]) {
    read(file).split('\n').slice(1).forEach((l) => {
      const f = l.trim().split(/\s+/);
      if (f.length < 4 || f[3] !== '0A') return;
      const [ipHex, portHex] = f[1].split(':');
      const ip = hexIp(ipHex), port = parseInt(portHex, 16);
      const local = /^127\.|^::1$|^::ffff:127\./.test(ip);
      const k = port + (local ? 'l' : 'p');
      if (!seen.has(k)) seen.set(k, { port, ip: v6 && ip === '::' ? '::' : ip, public: !local });
    });
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

/* ---------- обновления Ubuntu и перезагрузка ---------- */
export function updatesInfo() {
  const txt = read('/var/lib/update-notifier/updates-available');
  const reboot = fs.existsSync('/var/run/reboot-required');
  const pkgs = reboot ? read('/var/run/reboot-required.pkgs').split('\n').filter(Boolean) : [];
  if (!txt) return { known: false, reboot, rebootPkgs: pkgs };
  const all = /(\d+) (?:update|обновлен)/i.exec(txt);
  const sec = /(\d+) (?:of these updates (?:is a|are)|из них)[^\n]*?(?:security|безопасност)/i.exec(txt) || /(\d+)[^\n]*security update/i.exec(txt);
  return { known: true, total: all ? +all[1] : 0, security: sec ? +sec[1] : 0, reboot, rebootPkgs: pkgs };
}
