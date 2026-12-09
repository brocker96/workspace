// Терминал: SSH-сессии с оболочкой (pty). Сессия живёт на сервере независимо от вкладки:
// закрыл браузер или пропала сеть — она ждёт до DETACH_MIN минут, а при возвращении
// присылает последние ~256 КБ вывода, чтобы экран восстановился.
import crypto from 'node:crypto';
import { hostGet, sshOpen } from './sftp.js';
import { fail } from './http.js';

const DETACH_MIN = 30;
const KEEP_BYTES = 256 * 1024;
const MAX_SESSIONS = 12;
const sessions = new Map(); // id → сессия

const clamp = (v, a, b, d) => { v = Math.floor(+v); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };

/** uid — гость: видит только свои сессии; null — владелец: видит все */
const mine = (s, uid) => uid == null || s.uid === uid;
export function list(uid = null) {
  return [...sessions.values()].filter((s) => mine(s, uid)).map((s) => ({
    id: s.id, host: s.host.id, name: s.host.name, title: s.title, created: s.created,
    attached: !!s.ws, exited: s.exited, last: s.last,
  })).sort((a, b) => a.created - b.created);
}

export async function open(hostId, creds, trust, cols, rows, uid = null) {
  if ([...sessions.values()].filter((s) => !s.exited).length >= MAX_SESSIONS) fail(429, 'Открыто слишком много сессий — закрой ненужные');
  const host = hostGet(hostId);
  const { conn } = await sshOpen(host, creds, trust);
  cols = clamp(cols, 10, 500, 80); rows = clamp(rows, 4, 300, 24);
  const stream = await new Promise((resolve, reject) => conn.shell({ term: 'xterm-256color', cols, rows }, (e, st) => (e ? reject(e) : resolve(st))))
    .catch((e) => { conn.end(); fail(502, 'Сервер не дал оболочку: ' + e.message); });
  const s = {
    id: crypto.randomBytes(9).toString('base64url'), host, conn, stream, title: host.user + '@' + host.host,
    created: Date.now(), last: Date.now(), cols, rows, chunks: [], size: 0, ws: null, exited: false, timer: null, uid,
  };
  sessions.set(s.id, s);
  const onData = (d) => {
    s.chunks.push(d); s.size += d.length;
    while (s.size > KEEP_BYTES && s.chunks.length > 1) s.size -= s.chunks.shift().length;
    // заголовок окна из OSC 0/2 (его ставят многие оболочки)
    const m = /\x1b\][02];([^\x07\x1b]{1,120})(?:\x07|\x1b\\)/.exec(d.toString('utf8'));
    if (m) s.title = m[1];
    if (s.ws) {
      s.ws.send(d);
      // браузер не успевает — притормаживаем вывод с сервера
      if (s.ws.buffered > 1 << 20 && !s.paused) { s.paused = true; stream.pause(); const ws = s.ws; const resume = () => { s.paused = false; stream.resume(); }; ws.socket.once('drain', resume); }
    }
  };
  stream.on('data', onData);
  stream.stderr.on('data', onData);
  const end = (code) => {
    if (s.exited) return;
    s.exited = true;
    if (s.ws) s.ws.json({ t: 'exit', code: code == null ? null : code });
    try { conn.end(); } catch { /* */ }
    // закрытую сессию ещё минуту показываем во вкладке, потом убираем
    clearTimeout(s.timer);
    s.timer = setTimeout(() => kill(s.id), s.ws ? 10 * 60e3 : 60e3);
  };
  stream.on('exit', (code) => { s.code = code; });
  stream.on('close', () => end(s.code));
  conn.on('close', () => end(s.code));
  conn.on('error', () => end(null));
  return s;
}

/** подключить браузер к сессии; старое подключение (другая вкладка) отбирается */
export function attach(id, ws, uid = null) {
  const s = sessions.get(id);
  if (!s || !mine(s, uid)) return null;
  if (s.ws && s.ws !== ws) { s.ws.json({ t: 'taken' }); s.ws.close(4001, 'taken'); }
  s.ws = ws;
  clearTimeout(s.timer);
  s.last = Date.now();
  ws.json({ t: 'ready', id: s.id, title: s.title, host: s.host.id, name: s.host.name, exited: s.exited });
  if (s.chunks.length) ws.send(Buffer.concat(s.chunks));
  if (s.exited) ws.json({ t: 'exit', code: s.code == null ? null : s.code });
  ws.on('message', (data, binary) => {
    s.last = Date.now();
    if (binary) { if (!s.exited) s.stream.write(data); return; }
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.t === 'resize' && !s.exited) {
      s.cols = clamp(m.cols, 10, 500, s.cols); s.rows = clamp(m.rows, 4, 300, s.rows);
      s.stream.setWindow(s.rows, s.cols, 0, 0);
    } else if (m.t === 'in' && typeof m.d === 'string' && !s.exited) s.stream.write(m.d);
  });
  ws.on('close', () => {
    if (s.ws !== ws) return;
    s.ws = null;
    if (s.paused) { s.paused = false; s.stream.resume(); }
    clearTimeout(s.timer);
    s.timer = setTimeout(() => kill(s.id), (s.exited ? 1 : DETACH_MIN) * 60e3);
  });
  return s;
}

export function kill(id, uid = null) {
  const s = sessions.get(id);
  if (!s || !mine(s, uid)) return false;
  sessions.delete(id);
  clearTimeout(s.timer);
  try { s.stream.close(); } catch { /* */ }
  try { s.conn.end(); } catch { /* */ }
  if (s.ws) { s.ws.json({ t: 'exit', code: null }); s.ws.close(1000, 'killed'); }
  return true;
}
export function killAll() { for (const id of [...sessions.keys()]) kill(id); }
export const DETACH_MINUTES = DETACH_MIN;
