// Тест графических программ рабочего стола против настоящего OpenSSH и TigerVNC (Xvnc): запуск программы по SSH,
// RFB через туннель к unix-сокету (рукопожатие и размер экрана), переподключение, закрытие гасит X-сервер,
// программа, которая сразу вышла, кривая команда, гостю закрыто, noVNC отдаётся как статика (и только core/vendor).
// Нужны: root, openssh-server, tigervnc-standalone-server, x11-apps, novnc. Без них тест пропускается.
// Запуск: node test/gui.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { spawn, execSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { startSshd } from './sshd.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8841, SSH_PORT = 8842, BASE = 'http://127.0.0.1:' + PORT;
const has = (b) => { try { execSync('command -v ' + b, { stdio: 'ignore', shell: '/bin/sh' }); return true; } catch { return false; } };
if (!has('Xvnc') || !has('xclock') || !fs.existsSync('/usr/share/novnc/core/rfb.js')) { console.log('пропуск: нет Xvnc, xclock или novnc'); process.exit(0); }
const sshd = await startSshd({ port: SSH_PORT });
if (!sshd) { console.log('пропуск: нужен root и openssh-server'); process.exit(0); }
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-gui-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); sshd.close(); await sleep(400); fs.rmSync(DATA, { recursive: true, force: true }); if (c) console.error(log.slice(-2000), sshd.log().slice(-1000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const step = () => Math.floor(Date.now() / 30000);
function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const j = await r.json().catch(() => ({})); j._status = r.status; return j;
  };
  return c;
}
/* маленький WebSocket-клиент (маскирует кадры, как браузер) */
function wsConnect(q, cookie, p = '/api/desktop/gui/ws') {
  return new Promise((resolve) => {
    const req = http.request(BASE + p + q, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), origin: BASE, cookie } });
    req.on('response', (res) => resolve({ status: res.statusCode }));
    req.on('upgrade', (res, sock, head) => {
      const c = { status: 101, msgs: [], bin: Buffer.alloc(0), closed: false };
      let buf = head;
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let len = buf[1] & 127, off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
          if (buf.length < off + len) return;
          const op = buf[0] & 15, pl = buf.subarray(off, off + len); buf = buf.subarray(off + len);
          if (op === 1) c.msgs.push(JSON.parse(pl.toString())); else if (op === 2) c.bin = Buffer.concat([c.bin, pl]); else if (op === 8) c.closed = true;
        }
      });
      sock.on('close', () => { c.closed = true; });
      const frame = (op, data) => { const mask = crypto.randomBytes(4); const p = Buffer.from(data); const hd = p.length < 126 ? Buffer.from([0x80 | op, 0x80 | p.length]) : Buffer.from([0x80 | op, 0x80 | 126, p.length >> 8, p.length & 255]); const m = Buffer.from(p.map((b, i) => b ^ mask[i % 4])); sock.write(Buffer.concat([hd, mask, m])); };
      c.json = (o) => frame(1, JSON.stringify(o)); c.send = (b) => frame(2, b);
      c.wait = async (pred, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = pred(c); if (v) return v; await sleep(30); } return null; };
      c.close = () => sock.destroy();
      resolve(c);
    });
    req.end();
  });
}
/** RFB: версия, без пароля (None), ClientInit → размер экрана из ServerInit */
async function rfb(c) {
  await c.json({ t: 'go' });
  if (!(await c.wait((x) => x.bin.length >= 12))) return null;
  const ver = c.bin.subarray(0, 12).toString(); c.bin = c.bin.subarray(12);
  c.send(Buffer.from('RFB 003.008\n'));
  if (!(await c.wait((x) => x.bin.length >= 1 && x.bin.length >= 1 + x.bin[0]))) return null;
  const types = [...c.bin.subarray(1, 1 + c.bin[0])]; c.bin = c.bin.subarray(1 + types.length);
  c.send(Buffer.from([1]));
  if (!(await c.wait((x) => x.bin.length >= 4))) return null;
  const res = c.bin.readUInt32BE(0); c.bin = c.bin.subarray(4);
  c.send(Buffer.from([1]));
  if (!(await c.wait((x) => x.bin.length >= 24))) return null;
  return { ver, types, res, w: c.bin.readUInt16BE(0), h: c.bin.readUInt16BE(2), name: c.bin.subarray(24, 24 + c.bin.readUInt32BE(20)).toString() };
}
const xvnc = () => { try { return execSync("pgrep -fc 'Xvnc :4[0-9]'", { shell: '/bin/sh' }).toString().trim() | 0; } catch { return 0; } };

const own = client();
try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, step()) });
  const host = (await own.api('POST', 'files/hosts', { name: 'Этот сервер', host: '127.0.0.1', port: SSH_PORT, user: sshd.user })).host;
  const before = xvnc();

  // первое подключение: отпечаток ключа
  let c = await wsConnect('', own.cookie);
  c.json({ t: 'open', host: host.id, privateKey: sshd.privateKey, cmd: 'xclock', w: 900, h: 600 });
  let m = await c.wait((x) => x.msgs[0]);
  ok(m.t === 'error' && m.code === 'hostkey-new' && m.data.fingerprint, 'первое подключение — сверить отпечаток');
  const trust = m.data.fingerprint;

  c = await wsConnect('', own.cookie);
  c.json({ t: 'open', host: host.id, privateKey: sshd.privateKey, trust, cmd: 'xclock', w: 900, h: 600 });
  m = await c.wait((x) => x.msgs.find((y) => y.t === 'ready' || y.t === 'error'), 25000);
  ok(m && m.t === 'ready' && m.id && m.cmd === 'xclock', 'программа запущена по SSH: ready');
  const id = m.id;
  const r = await rfb(c);
  ok(r && r.ver === 'RFB 003.008\n' && r.types.includes(1) && r.res === 0, 'RFB через туннель: версия, вход без пароля (сокет 0600 у самого пользователя)');
  ok(r.w === 900 && r.h === 600 && /Workspace/.test(r.name), 'экран нужного размера: 900×600, «Workspace»');
  ok(xvnc() === before + 1, 'на сервере поднят один Xvnc');
  { let wsdesk = false; try { execSync('id wsdesk', { stdio: 'ignore' }); wsdesk = true; } catch { /* */ }
    if (wsdesk) {
      const who = execSync("ps -eo user:20,args | grep -E 'Xvnc :4[0-9]|xclock' | grep -vE 'grep|runuser|sh -c' | awk '{print $1}' | sort -u", { shell: '/bin/sh' }).toString().trim();
      ok(who === 'wsdesk', 'зашли под root — X-сервер и программа работают от пользователя wsdesk (' + who.replace(/\n/g, ',') + ')');
    } else console.log('# пропуск: нет пользователя wsdesk'); }
  ok(!/:59\d\d|:6\d\d\d/.test(execSync('ss -ltn 2>/dev/null || true', { shell: '/bin/sh' }).toString().split('\n').filter((l) => /Xvnc/.test(l)).join()), 'Xvnc не слушает TCP-порты');
  const list = await own.api('GET', 'desktop/gui');
  ok(list.novnc === true && list.items.length === 1 && list.items[0].attached, 'список программ; noVNC есть');
  ok((await own.api('GET', 'me/events')).events.some((e) => e.kind === 'desktop-gui' && /xclock/.test(e.detail)), 'запуск — в журнале безопасности');

  // переподключение (перезагрузил страницу)
  c.close(); await sleep(300);
  const c2 = await wsConnect('?id=' + encodeURIComponent(id), own.cookie);
  m = await c2.wait((x) => x.msgs[0]);
  const r2 = m && m.t === 'ready' ? await rfb(c2) : null;
  ok(r2 && r2.w === 900, 'вернулся к той же программе: новый туннель, тот же экран');

  // закрыть
  ok((await own.api('DELETE', 'desktop/gui/' + id)).ok, 'закрыть программу');
  await c2.wait((x) => x.closed, 5000);
  let gone = false; for (let i = 0; i < 50 && !gone; i++) { await sleep(100); gone = xvnc() === before; }
  ok(gone, 'X-сервер на сервере погашен');

  // программа сразу вышла
  c = await wsConnect('', own.cookie);
  c.json({ t: 'open', host: host.id, privateKey: sshd.privateKey, trust, cmd: 'echo нет такого файла >&2; exit 3', w: 640, h: 480 });
  m = await c.wait((x) => x.msgs.find((y) => y.t === 'exit'), 15000);
  ok(m && m.code === 3 && /нет такого файла/.test(m.out), 'программа сразу закрылась — код и её последние слова');
  for (let i = 0; i < 30 && xvnc() !== before; i++) await sleep(100);
  ok(xvnc() === before, 'и X-сервер за ней тоже');

  /* ---------- звук: программа играет 440 Гц — в канал звука приходит PCM ---------- */
  if (has('pulseaudio') && has('parec') && has('pacat')) {
    const tone = `python3 -c 'import math,struct,sys;b=b"".join(struct.pack("<hh",v,v) for v in (int(8000*math.sin(i*2*math.pi*440/48000)) for i in range(4800)));[sys.stdout.buffer.write(b) for _ in iter(int,1)]' | pacat --raw --format=s16le --rate=48000 --channels=2`;
    c = await wsConnect('', own.cookie);
    c.json({ t: 'open', host: host.id, privateKey: sshd.privateKey, trust, cmd: tone, w: 640, h: 480 });
    m = await c.wait((x) => x.msgs.find((y) => y.t === 'ready' || y.t === 'error' || y.t === 'exit'), 25000);
    ok(m && m.t === 'ready', 'программа со звуком запущена');
    const a = await wsConnect('?id=' + encodeURIComponent(m.id), own.cookie, '/api/desktop/gui/audio');
    const am = await a.wait((x) => x.msgs[0]);
    ok(am && am.t === 'audio' && am.rate === 48000 && am.channels === 2, 'канал звука: 48 кГц, стерео');
    await a.wait((x) => x.bin.length >= 48000 * 4, 15000);
    const pcm = new Int16Array(a.bin.buffer.slice(a.bin.byteOffset, a.bin.byteOffset + (a.bin.length & ~3)));
    let peak = 0, cross = 0; for (let i = 0; i < pcm.length; i += 2) { peak = Math.max(peak, Math.abs(pcm[i])); if (i && (pcm[i - 2] < 0) !== (pcm[i] < 0)) cross++; }
    const hz = cross / 2 / (pcm.length / 2 / 48000);
    ok(a.bin.length >= 48000 * 4 && peak > 6000 && peak < 9000 && Math.abs(hz - 440) < 40, 'звук дошёл: громкость ' + peak + ', частота ≈ ' + Math.round(hz) + ' Гц');
    const parec = () => { try { return execSync("pgrep -fc '[p]arec --server'", { shell: '/bin/sh' }).toString().trim() | 0; } catch { return 0; } };
    ok(parec() === 1, 'на сервере один parec на слушателя');
    a.close();
    let off = false; for (let i = 0; i < 40 && !off; i++) { await sleep(100); off = parec() === 0; }
    ok(off, 'выключил звук — parec на сервере завершился (трафика нет)');
    const bad = await wsConnect('?id=nope', own.cookie, '/api/desktop/gui/audio');
    ok((await bad.wait((x) => x.msgs[0])).code === 'gone', 'звук чужой или закрытой программы — нет');
    ok((await own.api('DELETE', 'desktop/gui/' + m.id)).ok, 'закрыл программу со звуком');
    let quiet = false; for (let i = 0; i < 50 && !quiet; i++) { await sleep(100); quiet = !/pulseaudio -n/.test(execSync('ps -eo args', { shell: '/bin/sh' }).toString()); }
    ok(quiet, 'и её PulseAudio погашен');
  } else console.log('# пропуск звука: нет pulseaudio/parec');

  c = await wsConnect('', own.cookie);
  c.json({ t: 'open', host: host.id, privateKey: sshd.privateKey, trust, cmd: 'a\nb', w: 640, h: 480 });
  m = await c.wait((x) => x.msgs[0]);
  ok(m.t === 'error' && /Какую программу/.test(m.msg), 'команда с переводом строки — отказ');

  // noVNC
  const nv = await fetch(BASE + '/novnc/core/rfb.js');
  ok(nv.status === 200 && /javascript/.test(nv.headers.get('content-type')) && /class RFB/.test(await nv.text()), 'noVNC отдаётся со своего сайта');
  ok((await fetch(BASE + '/novnc/vendor/pako/lib/zlib/inflate.js')).status === 200 && !/class RFB/.test(await (await fetch(BASE + '/novnc/vnc.html')).text()) && !(await (await fetch(BASE + '/novnc/core/../../../etc/passwd')).text()).includes('root:'), 'только core/ и vendor/, без выхода из папки');

  // гостю — нет
  const gr = await own.api('POST', 'guests', { username: 'support', perms: { terminal: ['use'] } });
  const g = client(), s = await g.api('POST', 'invite/start', { token: gr.link.split('/i/')[1], password: 'support strong password' });
  await g.api('POST', 'invite/finish', { ticket: s.ticket, code: hotp(s.secret, step()) });
  ok((await wsConnect('', g.cookie)).status === 403 && (await g.api('GET', 'desktop/gui'))._status === 403, 'гостю (даже с терминалом) графика закрыта');
  ok((await wsConnect('', '')).status === 401, 'без входа — 401');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
