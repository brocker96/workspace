// Графические программы рабочего стола. По SSH (те же серверы и ключи, что у терминала) запускаем Xvnc (TigerVNC):
// X-сервер и VNC в одном процессе, слушает только unix-сокет в личной папке пользователя (0600, без TCP-порта).
// Внутри — программа и matchbox-window-manager (разворачивает её на всё окно). Картинку браузер получает через
// SSH-туннель к этому сокету (direct-streamlocal) и рисует noVNC. Программа работает от того пользователя, под
// которым вход по SSH, и на процессоре того сервера. Сессия живёт как терминал: закрыл вкладку — ждёт до 30 минут.
import crypto from 'node:crypto';
import { hostGet, sshOpen } from './sftp.js';
import { fail } from './http.js';

const DETACH_MIN = 30;
const MAX = 8;
const sessions = new Map();
const clamp = (v, a, b, d) => { v = Math.floor(+v); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** скрипт на сервере: свободный дисплей, Xvnc на сокете, оконный менеджер, программа; всё гасится вместе с сессией */
/** Пользователь, от которого работают программы, если зашли по SSH под root: браузеры, Electron (Discord, VS Code),
 * Steam и flatpak не любят root и без него отключают свою песочницу. Его заводит install.sh и служба установки. */
export const DESK_USER = 'wsdesk';
export function script(cmd, w, h) {
  const inner = [
    'cd "$HOME" 2>/dev/null || cd /',
    'command -v Xvnc >/dev/null 2>&1 || { echo "WSGUI:missing:Xvnc"; exit 127; }',
    'D=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/wsgui.XXXXXX") || exit 1; chmod 700 "$D"; S="$D/vnc.sock"',
    // своя папка выполнения (её ждут flatpak, dbus, Chrome) — сеанса входа у нас нет
    '[ -n "$XDG_RUNTIME_DIR" ] && [ -w "$XDG_RUNTIME_DIR" ] || { mkdir -p "$D/run" && chmod 700 "$D/run" && export XDG_RUNTIME_DIR="$D/run"; }',
    'N=40; while [ -e /tmp/.X11-unix/X$N ] || [ -e /tmp/.X$N-lock ]; do N=$((N+1)); done',
    'trap \'trap - EXIT; kill 0 2>/dev/null; rm -rf "$D"\' EXIT HUP INT TERM',
    // сторож: канал SSH закрылся (окно закрыли, связь оборвалась) — гасим всю группу: X-сервер, программу, менеджер окон
    'exec 3<&0; { cat <&3 >/dev/null 2>&1; kill 0; } & exec 0</dev/null',
    `Xvnc :$N -geometry ${w}x${h} -depth 24 -rfbport -1 -rfbunixpath "$S" -rfbunixmode 0600 -SecurityTypes None -AlwaysShared -nolisten tcp -desktop Workspace >"$D/x.log" 2>&1 &`,
    'i=0; while [ ! -S "$S" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done',
    '[ -S "$S" ] || { echo "WSGUI:xfail"; tail -n 5 "$D/x.log"; exit 1; }',
    'export DISPLAY=:$N',
    'command -v matchbox-window-manager >/dev/null 2>&1 && { matchbox-window-manager -use_titlebar no >/dev/null 2>&1 & }',
    'echo "WSGUI:ready:$S"',
    // своя шина сеанса: без неё Electron, flatpak и GTK-программы ругаются или висят
    'R=; command -v dbus-run-session >/dev/null 2>&1 && R="dbus-run-session --"',
    `$R sh -c ${q(cmd)} </dev/null 2>&1; echo "WSGUI:exit:$?"`,
    'sleep 0.3',
  ].join('\n');
  // зашли под root и есть пользователь рабочего стола — всё (X-сервер тоже) работает от него. Сокет X-сервера — его,
  // 0600; root-процесс sshd по-прежнему открывает его для туннеля
  return `if [ "$(id -u)" = 0 ] && id ${DESK_USER} >/dev/null 2>&1; then exec runuser -u ${DESK_USER} -- env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games HOME="$(getent passwd ${DESK_USER} | cut -d: -f6)" USER=${DESK_USER} LOGNAME=${DESK_USER} SHELL=/bin/bash LANG="\${LANG:-C.UTF-8}" sh -c ${q(inner)}; fi\n` + inner;
}

export function list() {
  return [...sessions.values()].map((s) => ({ id: s.id, host: s.host.id, name: s.host.name, cmd: s.cmd, created: s.created, attached: s.clients.size > 0, exited: s.exited }));
}

export async function open(hostId, creds, trust, cmd, w, h) {
  cmd = String(cmd || '').trim();
  if (!cmd || cmd.length > 500 || /[\0\n\r]/.test(cmd)) fail(400, 'Какую программу запустить?');
  if ([...sessions.values()].filter((s) => !s.exited).length >= MAX) fail(429, 'Открыто слишком много программ — закрой ненужные');
  w = clamp(w, 320, 3840, 1024); h = clamp(h, 200, 2160, 700);
  const host = hostGet(hostId);
  const { conn } = await sshOpen(host, creds, trust);
  const stream = await new Promise((resolve, reject) => conn.exec(script(cmd, w, h), (e, st) => (e ? reject(e) : resolve(st))))
    .catch((e) => { conn.end(); fail(502, 'Сервер не дал запустить программу: ' + e.message); });
  const s = { id: crypto.randomBytes(9).toString('base64url'), host, conn, stream, cmd, created: Date.now(), sock: null, exited: false, out: '', clients: new Set(), timer: null };
  // ждём, пока X-сервер поднимется (или не поднимется)
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 20000);
    const onData = (d) => {
      s.out = (s.out + d.toString('utf8')).slice(-4000);
      const m = /WSGUI:(ready|missing|xfail):?(\S*)/.exec(s.out);
      if (!m) return;
      clearTimeout(t); stream.off('data', onData);
      if (m[1] === 'ready') { s.sock = m[2]; resolve(); } else reject(Object.assign(new Error(m[1]), { what: m[2] }));
    };
    stream.on('data', onData);
    stream.on('close', () => { clearTimeout(t); reject(new Error('closed')); });
  }).catch((e) => {
    try { conn.end(); } catch { /* */ }
    if (e.message === 'missing') fail(424, 'На «' + host.name + '» нет поддержки графических программ. Поставь пакеты tigervnc-standalone-server и matchbox-window-manager (в «Магазине» — кнопка «Включить графику»).', 'gui-missing');
    if (e.message === 'xfail') fail(502, 'X-сервер не запустился: ' + s.out.split('WSGUI:xfail').pop().trim().slice(-300));
    fail(502, 'Программа не запустилась: ' + (s.out.trim().slice(-300) || e.message));
  });
  sessions.set(s.id, s);
  stream.on('data', (d) => {
    s.out = (s.out + d.toString('utf8')).slice(-4000);
    const m = /WSGUI:exit:(\d+)/.exec(s.out);
    if (m) s.code = +m[1];
  });
  const end = () => {
    if (s.exited) return;
    s.exited = true;
    for (const ws of s.clients) { ws.json({ t: 'exit', code: s.code ?? null, out: tail(s) }); ws.close(1000, 'exit'); }
    try { conn.end(); } catch { /* */ }
    clearTimeout(s.timer); s.timer = setTimeout(() => sessions.delete(s.id), 60e3);
  };
  stream.on('close', end);
  conn.on('close', end);
  conn.on('error', end);
  return s;
}
/** что программа написала перед выходом (без служебных строк) — показать, если она сразу закрылась */
const tail = (s) => s.out.split('\n').filter((l) => !/WSGUI:/.test(l)).join('\n').trim().slice(-600);

/** подключить браузер: свой туннель к сокету Xvnc на каждое подключение (noVNC начинает разговор с начала) */
export function attach(id, ws) {
  const s = sessions.get(id);
  if (!s) return null;
  if (s.exited) { ws.json({ t: 'exit', code: s.code ?? null, out: tail(s) }); ws.close(1000, 'exit'); return s; }
  clearTimeout(s.timer);
  s.conn.openssh_forwardOutStreamLocal(s.sock, (err, ch) => {
    if (err) { ws.json({ t: 'error', msg: 'Туннель к программе не открылся: ' + err.message }); ws.close(4000, 'tunnel'); return; }
    if (!ws.open) { ch.close(); return; }
    s.clients.add(ws);
    let go = false;
    ws.json({ t: 'ready', id: s.id, host: s.host.id, name: s.host.name, cmd: s.cmd });
    ch.on('data', (d) => {
      if (!go) { (ch._pend = ch._pend || []).push(d); return; }
      ws.send(d);
      if (ws.buffered > 4 << 20 && !ch.isPaused()) { ch.pause(); ws.socket.once('drain', () => ch.resume()); }
    });
    ch.on('close', () => { if (ws.open && !s.exited) ws.close(4002, 'tunnel closed'); });
    ws.on('message', (data, binary) => {
      if (binary) { ch.write(data); return; }
      let m; try { m = JSON.parse(data); } catch { return; }
      // браузер готов: отдаём то, что Xvnc успел сказать, и дальше просто трубу
      if (m.t === 'go' && !go) { go = true; for (const d of ch._pend || []) ws.send(d); ch._pend = null; }
    });
    ws.on('close', () => {
      s.clients.delete(ws);
      try { ch.close(); } catch { /* */ }
      if (!s.clients.size && !s.exited) { clearTimeout(s.timer); s.timer = setTimeout(() => kill(s.id), DETACH_MIN * 60e3); }
    });
  });
  return s;
}

export function kill(id) {
  const s = sessions.get(id);
  if (!s) return false;
  sessions.delete(id);
  clearTimeout(s.timer);
  try { s.stream.close(); } catch { /* */ }
  try { s.conn.end(); } catch { /* */ }
  for (const ws of s.clients) { ws.json({ t: 'exit', code: null }); ws.close(1000, 'killed'); }
  return true;
}
export function killAll() { for (const id of [...sessions.keys()]) kill(id); }
