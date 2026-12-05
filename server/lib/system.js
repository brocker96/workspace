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
function disk(p = '/') {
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
  hist.push({ t: now, cpu: Math.max(0, Math.min(1, cpu)), mem: mem.used / mem.total, rx: Math.max(0, (n.rx - prevNet.rx) / dt), tx: Math.max(0, (n.tx - prevNet.tx) / dt) });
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
