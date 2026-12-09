// Доступ к панели («шлюз»): когда он включён, Workspace отвечает только тем, кто пришёл через пропуск, —
// WireGuard на этом же сервере (адреса 10.77.0.x / fd77:7:7::x) или VPN-ключ Xray с галочкой «Доступ к панели»
// (Xray отправляет такие подключения прямо в Caddy на 127.0.0.1). Остальным сайт отвечает «404 page not found»,
// как пустой сервер. Открытыми остаются ссылки, которые должны работать снаружи: подписки VPN (/sub/), heartbeat (/hb/),
// ссылки на файлы (/s/), дверь приглашения гостя (/i/…) и дверь /u/… из Telegram (/unlock — открыть свой IP на 30 минут).
// Сам WireGuard поднимает root-служба workspace-wg (deploy/wg-sync.py) по файлу wg.json, который пишет Workspace.
// Приватный ключ пропуска показывается один раз и нигде не хранится — потерял конфиг, выпусти новый.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail, parseCookies } from './http.js';
import { reservePorts } from './servers.js';
import * as V from './vpn.js';
import * as M from './monitor.js';
import { notify } from './telegram.js';

const JSON_FILE = path.join(config.dataDir, 'wg.json');
const STATUS_FILE = path.join(config.dataDir, 'wg.status');
export const NET4 = '10.77.0.', NET6 = 'fd77:7:7::';
const UNLOCK_MIN = 30;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const b64 = (u) => Buffer.from(u, 'base64url').toString('base64');
const KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;

/** пара ключей X25519 в виде WireGuard (обычный base64 с «=») */
export function keypair() {
  const j = crypto.generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
  return { priv: b64(j.d), pub: b64(j.x) };
}
/** публичный ключ по приватному (для проверок) */
export function pubOf(priv) {
  const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), Buffer.from(priv, 'base64')]);
  return b64(crypto.createPublicKey(crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })).export({ format: 'jwk' }).x);
}

/* ---------- настройки ---------- */
export function settings() {
  let s = getSetting('gate', null);
  if (!s || !s.privateKey) {
    const k = keypair();
    s = { enabled: false, port: 51820, ip: '', ip6: '', ...(s || {}), privateKey: k.priv, publicKey: k.pub };
    setSetting('gate', s);
  }
  return s;
}
/** глобальный IPv6 сервера с интерфейсов (без локальных fe80:: и fc00::/7) */
export function publicIp6() {
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family === 'IPv6' && !a.internal && !/^(fe80|fc|fd|::1)/i.test(a.address)) return a.address;
  }
  return '';
}
const serverIp = (s = settings()) => s.ip || V.publicIp();
const serverIp6 = (s = settings()) => s.ip6 || publicIp6();
/** почему шлюз нельзя включить (или он не действует) */
function blocker() {
  if (config.gateOff) return 'Шлюз выключен в конфиге (WS_GATE_OFF) — убери строку и перезапусти Workspace';
  if (config.cloudflare) return 'Домен за Cloudflare (оранжевое облако): сервер видит адреса Cloudflare, а не твои. Для шлюза нужно серое облако';
  return '';
}
/** шлюз действует прямо сейчас */
export const active = () => !!settings().enabled && !blocker();

/* ---------- кто пришёл ---------- */
/** адрес для шлюза: за Caddy — последний адрес из X-Forwarded-For (его ставит сам Caddy, подделать нельзя) */
export function gateIp(req) {
  if (config.trustProxy) { const f = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean); if (f.length) return f.at(-1); }
  return req.socket.remoteAddress || '';
}
const norm = (ip) => String(ip || '').replace(/^::ffff:/i, '').toLowerCase();
const unlocked = () => getSetting('gate.unlocked', {}) || {};
/** как человек прошёл: local — с самого сервера (так приходят VPN-ключи с доступом к панели), wg — WireGuard, unlock — /unlock */
export function via(ip) {
  ip = norm(ip);
  if (ip === '127.0.0.1' || ip === '::1') return 'local';
  if (ip.startsWith(NET4) || ip.startsWith(NET6)) return 'wg';
  const u = unlocked()[ip];
  if (u && u > Date.now()) return 'unlock';
  return null;
}

/* ---------- двери: приглашение гостя и /unlock ---------- */
const INV_COOKIE = () => (config.secureCookies ? '__Host-wsinv' : 'wsinv');
const pendingInvite = (token) => token && db.prepare("SELECT id FROM users WHERE role = 'guest' AND invite = ? AND invite_exp > ? AND disabled = 0").get(sha(token), Date.now());
const INVITE_API = new Set(['/api/state', '/api/invite', '/api/invite/start', '/api/invite/finish']);
const PUBLIC = /^\/(hb|s|sub)\//;
const unlockTokens = new Map();
export const base = () => (config.domain ? 'https://' + config.domain : `http://${config.host}:${config.port}`);
/** одноразовая ссылка из Telegram: открывший её IP пускается на 30 минут (ссылка живёт 10 минут) */
export function unlockLink() {
  const t = crypto.randomBytes(18).toString('base64url');
  for (const [k, exp] of unlockTokens) if (exp < Date.now()) unlockTokens.delete(k);
  unlockTokens.set(sha(t), Date.now() + 10 * 60e3);
  return base() + '/u/' + t;
}
export function hidden(res) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('404 page not found\n');
}
const redirect = (res, to, cookie) => { res.writeHead(302, { location: to, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) }); res.end(); };

/** проверка до всего остального; true — ответ уже отправлен */
export function gate(req, res, p) {
  // дверь приглашения работает всегда: ставит на час cookie, с которой видны только страница приглашения и его API
  if (p.startsWith('/i/')) {
    req.resume();
    const t = p.slice(3);
    if (!/^[\w-]{20,64}$/.test(t)) { if (active()) return hidden(res), true; return redirect(res, '/'), true; }
    if (!pendingInvite(t)) { if (active()) return hidden(res), true; return redirect(res, '/#/invite?token=' + t), true; }
    redirect(res, '/#/invite?token=' + t, `${INV_COOKIE()}=${t}; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax${config.secureCookies ? '; Secure' : ''}`);
    return true;
  }
  if (p.startsWith('/u/')) {
    req.resume();
    const t = p.slice(3), h = sha(t), exp = unlockTokens.get(h);
    if (!exp || exp < Date.now()) { unlockTokens.delete(h); if (active()) return hidden(res), true; return redirect(res, '/'), true; }
    unlockTokens.delete(h);
    const ip = norm(gateIp(req)), until = Date.now() + UNLOCK_MIN * 60e3;
    const u = unlocked(); u[ip] = until; setSetting('gate.unlocked', u);
    logEvent('gate-unlock', { ip, ua: req.headers['user-agent'] || '' });
    notify('🔓 <b>Панель открыта</b> для IP <code>' + ip + '</code> на ' + UNLOCK_MIN + ' минут (по ссылке из /unlock).', { mod: 'security', level: 'warn', url: '#/settings/gate' }).catch(() => {});
    redirect(res, '/');
    return true;
  }
  if (!active() || PUBLIC.test(p) || via(gateIp(req))) return false;
  const inv = parseCookies(req)[INV_COOKIE()];
  if (inv && pendingInvite(inv) && (p.startsWith('/api/') ? INVITE_API.has(p) : req.method === 'GET' || req.method === 'HEAD')) return false;
  req.resume();
  hidden(res);
  return true;
}
/** WebSocket (терминал, код, консоли серверов) — только через пропуск */
export const upgradeOk = (req) => !active() || !!via(gateIp(req));

/* ---------- пропуска WireGuard ---------- */
const peerRow = (id) => db.prepare('SELECT * FROM gate_peers WHERE id = ?').get(+id) || fail(404, 'Нет такого пропуска');
const ONLINE_MS = 3 * 60e3;
export function peerView(p) {
  const u = db.prepare('SELECT username, role FROM users WHERE id = ?').get(p.user_id) || {};
  return { id: p.id, name: p.name, userId: p.user_id, user: u.username || '?', guest: u.role === 'guest', ip: NET4 + p.n, disabled: !!p.disabled,
    handshake: p.handshake || null, online: !!p.handshake && Date.now() - p.handshake < ONLINE_MS, endpoint: p.endpoint, rx: p.rx, tx: p.tx, created: p.created };
}
function freeN() {
  const used = new Set(db.prepare('SELECT n FROM gate_peers').all().map((r) => r.n));
  for (let n = 2; n < 255; n++) if (!used.has(n)) return n;
  return fail(400, 'Больше 253 пропусков не поместится');
}
/** конфиг для приложения WireGuard: в туннель идут только адреса самого сервера — остальной интернет мимо */
export function clientConfig(priv, n, name = '') {
  const s = settings(), ip4 = serverIp(s), ip6 = serverIp6(s);
  if (!ip4 && !ip6) fail(400, 'Не знаю внешний IP сервера — впиши его в «Доступ → Настройки»');
  const host = ip4 || '[' + ip6 + ']';
  return [
    '# Workspace — пропуск в панель' + (name ? ': ' + name : ''),
    '[Interface]',
    'PrivateKey = ' + priv,
    'Address = ' + [NET4 + n + '/32', ip6 ? NET6 + n + '/128' : ''].filter(Boolean).join(', '),
    '',
    '[Peer]',
    'PublicKey = ' + s.publicKey,
    'Endpoint = ' + host + ':' + s.port,
    'AllowedIPs = ' + [ip4 ? ip4 + '/32' : '', ip6 ? ip6 + '/128' : ''].filter(Boolean).join(', '),
    'PersistentKeepalive = 25',
    '',
  ].join('\n');
}
const cleanName = (v) => {
  const n = String(v || '').trim().replace(/\s+/g, ' ');
  if (!n || n.length > 40) fail(400, 'Название пропуска — от 1 до 40 символов');
  return n;
};
export function addPeer(userId, name, meta = {}) {
  const u = db.prepare('SELECT id, username FROM users WHERE id = ?').get(+userId) || fail(400, 'Нет такого пользователя');
  name = cleanName(name);
  const k = keypair(), n = freeN();
  const conf = clientConfig(k.priv, n, name); // до вставки: без IP сервера пропуск бесполезен
  const id = Number(db.prepare('INSERT INTO gate_peers (user_id, name, pubkey, n, created) VALUES (?, ?, ?, ?, ?)').run(u.id, name, k.pub, n, Date.now()).lastInsertRowid);
  logEvent('gate-peer-add', { ...meta, detail: u.username + ': ' + name });
  apply();
  return { peer: peerView(peerRow(id)), config: conf, file: fileName(name) };
}
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ы: 'y', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'ye', ґ: 'g' };
/** имя файла: приложение WireGuard берёт из него название туннеля (латиница, до 15 символов с «ws-») */
const fileName = (name) => 'ws-' + (String(name).toLowerCase().replace(/[а-яёіїєґ]/g, (c) => TR[c] || '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 12).replace(/-$/, '') || 'pass') + '.conf';
export function rotatePeer(id, meta = {}) {
  const p = peerRow(id), k = keypair();
  const conf = clientConfig(k.priv, p.n, p.name);
  db.prepare('UPDATE gate_peers SET pubkey = ?, handshake = 0, endpoint = \'\' WHERE id = ?').run(k.pub, p.id);
  logEvent('gate-peer-rotate', { ...meta, detail: p.name });
  apply();
  return { peer: peerView(peerRow(p.id)), config: conf, file: fileName(p.name) };
}
export function updatePeer(id, body, meta = {}) {
  const p = peerRow(id);
  if (body.name !== undefined) db.prepare('UPDATE gate_peers SET name = ? WHERE id = ?').run(cleanName(body.name), p.id);
  if (body.disabled !== undefined) { db.prepare('UPDATE gate_peers SET disabled = ? WHERE id = ?').run(body.disabled ? 1 : 0, p.id); logEvent(body.disabled ? 'gate-peer-off' : 'gate-peer-on', { ...meta, detail: p.name }); }
  apply();
  return peerView(peerRow(p.id));
}
export function removePeer(id, meta = {}) {
  const p = peerRow(id);
  db.prepare('DELETE FROM gate_peers WHERE id = ?').run(p.id);
  logEvent('gate-peer-delete', { ...meta, detail: p.name });
  apply();
}
/** пропуск гостю, когда он примет приглашение (если владелец отметил) */
export function inviteGrant(userId) {
  const u = db.prepare('SELECT id, gate_invite FROM users WHERE id = ?').get(userId);
  if (!u || !u.gate_invite) return null;
  db.prepare('UPDATE users SET gate_invite = 0 WHERE id = ?').run(u.id);
  try { return addPeer(u.id, 'Пропуск из приглашения', { ip: 'invite' }); } catch (e) { return { error: e.message }; }
}

/* ---------- wg.json для root-службы ---------- */
const activePeers = () => db.prepare('SELECT p.* FROM gate_peers p JOIN users u ON u.id = p.user_id WHERE p.disabled = 0 AND u.disabled = 0 ORDER BY p.n').all();
export function apply() {
  const s = settings(), peers = activePeers(), six = !!serverIp6(s);
  const up = peers.length > 0 || !!s.enabled;
  reservePorts('Пропуск WireGuard', up ? [{ port: s.port, proto: 'udp' }] : []);
  const data = {
    ts: Date.now(), up, port: s.port, privateKey: s.privateKey, address: [NET4 + '1/24', six ? NET6 + '1/64' : ''].filter(Boolean),
    peers: peers.map((p) => ({ publicKey: p.pubkey, ips: [NET4 + p.n + '/32', six ? NET6 + p.n + '/128' : ''].filter(Boolean) })),
  };
  const text = JSON.stringify(data);
  let old = null; try { old = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8')); } catch { /* */ }
  if (old && JSON.stringify({ ...old, ts: 0 }) === JSON.stringify({ ...data, ts: 0 })) return;
  fs.writeFileSync(JSON_FILE + '.tmp', text, { mode: 0o600 });
  fs.renameSync(JSON_FILE + '.tmp', JSON_FILE);
  runSync();
}
/** разработка и тесты: команда синхронизации вместо root-службы (на сервере её запускает workspace-wg.path) */
let syncChain = Promise.resolve();
function runSync() {
  if (!config.wgSync) return syncChain;
  const [cmd, ...args] = config.wgSync.split(' ').filter(Boolean);
  syncChain = syncChain.then(() => new Promise((res) => execFile(cmd, [...args, JSON_FILE, STATUS_FILE], { timeout: 30000 }, (e, out, err) => { if (e) console.error('wg-sync:', String(err || e.message).trim()); res(); })));
  return syncChain;
}
export function wgStatus() { try { return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')); } catch { return null; } }

/* ---------- раз в минуту: рукопожатия, просроченные /unlock, оповещение, если WireGuard лёг ---------- */
let downSince = 0;
export function tick() {
  const st = wgStatus();
  if (st && st.peers) {
    const upd = db.prepare('UPDATE gate_peers SET handshake = ?, endpoint = ?, rx = ?, tx = ? WHERE pubkey = ?');
    for (const [pub, x] of Object.entries(st.peers)) upd.run((+x.handshake || 0) * 1000, String(x.endpoint || '').replace(/^\(none\)$/, ''), +x.rx || 0, +x.tx || 0, pub);
  }
  const u = unlocked(), now = Date.now();
  const left = Object.fromEntries(Object.entries(u).filter(([, exp]) => exp > now));
  if (Object.keys(left).length !== Object.keys(u).length) setSetting('gate.unlocked', left);
  const s = settings(), want = activePeers().length > 0 || s.enabled;
  const bad = want && (!st || st.installed === false || !st.up || now - (st.ts || 0) > 5 * 60e3);
  if (!bad) { downSince = 0; M.resolve('gate:wg', 'Пропуск WireGuard снова работает'); return; }
  if (!downSince) downSince = now;
  // даём службе пару минут на первый запуск и не шумим, пока шлюз выключен
  if (s.enabled && now - downSince > 2 * 60e3) {
    const why = !st ? 'служба workspace-wg ещё не отчиталась' : st.installed === false ? 'не установлен wireguard-tools' : st.error || 'интерфейс не поднят';
    M.raise('gate:wg', 'crit', 'Пропуск WireGuard не работает', 'Войти в панель можно VPN-ключом с доступом к панели или через /unlock. Причина: ' + why + '.');
  }
}
export function startGate() {
  settings();
  apply();
  tick();
  setInterval(() => { try { tick(); } catch (e) { console.error('gate:', e.message); } }, config.gateTickMs).unref();
}

/* ---------- VPN-ключи с доступом к панели ---------- */
export async function setDevicePanel(id, on, meta = {}) {
  const d = db.prepare('SELECT id, name FROM vpn_devices WHERE id = ?').get(+id) || fail(404, 'Нет такого устройства');
  db.prepare('UPDATE vpn_devices SET panel = ? WHERE id = ?').run(on ? 1 : 0, d.id);
  logEvent(on ? 'gate-vpn-on' : 'gate-vpn-off', { ...meta, detail: d.name });
  await V.sync();
}

/* ---------- обзор и настройки для экрана «Доступ» ---------- */
export function overview(req) {
  const s = settings(), st = wgStatus(), ip = norm(gateIp(req));
  return {
    enabled: !!s.enabled, active: active(), blocker: blocker(), port: s.port, ip: s.ip, ip6: s.ip6, detected: { ip: V.publicIp(), ip6: publicIp6() },
    publicKey: s.publicKey, domain: config.domain, here: { ip, via: via(ip) },
    wg: st ? { installed: st.installed !== false, up: !!st.up, error: st.error || '', ts: st.ts || 0 } : null,
    peers: db.prepare('SELECT * FROM gate_peers ORDER BY id').all().map(peerView),
    devices: db.prepare('SELECT d.id, d.name, d.panel, d.disabled, d.user_id, u.username, u.role FROM vpn_devices d JOIN users u ON u.id = d.user_id ORDER BY d.id').all()
      .map((d) => ({ id: d.id, name: d.name, panel: !!d.panel, disabled: !!d.disabled, user: d.username, guest: d.role === 'guest' })),
    xray: V.installed() && !!V.settings().enabled,
    users: db.prepare("SELECT id, username, role FROM users WHERE disabled = 0 AND (role = 'owner' OR pass != '' OR invite IS NOT NULL) ORDER BY role DESC, id").all(),
    unlocked: Object.entries(unlocked()).filter(([, e]) => e > Date.now()).map(([k, e]) => ({ ip: k, until: e })),
  };
}
const ip4Re = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export function update(body, req, meta = {}) {
  const s = settings();
  if (body.port !== undefined) {
    const port = Math.round(Number(body.port));
    if (!(port >= 1024 && port <= 65535)) fail(400, 'Порт WireGuard — от 1024 до 65535');
    s.port = port;
  }
  if (body.ip !== undefined) { const v = String(body.ip || '').trim(); if (v && !ip4Re.test(v)) fail(400, 'Внешний IPv4 — вида 203.0.113.10'); s.ip = v; }
  if (body.ip6 !== undefined) { const v = String(body.ip6 || '').trim().toLowerCase(); if (v && !(/^[0-9a-f:]+$/.test(v) && v.includes(':'))) fail(400, 'Внешний IPv6 — вида 2001:db8::10'); s.ip6 = v; }
  if (body.enabled !== undefined && !!body.enabled !== !!s.enabled) {
    if (body.enabled) {
      const b = blocker();
      if (b) fail(400, b);
      const how = via(gateIp(req));
      // защита от того, чтобы запереть самого себя: включить можно, только уже зайдя через пропуск
      if (how !== 'wg' && how !== 'local') fail(400, 'Сначала зайди через пропуск — WireGuard или VPN-ключ с доступом к панели. Иначе шлюз сразу закроет панель и для тебя', 'gate-self');
    }
    s.enabled = !!body.enabled;
    logEvent(s.enabled ? 'gate-on' : 'gate-off', meta);
    notify(s.enabled ? '🛡 <b>Шлюз включён</b>: панель видна только через пропуск. Если что — /unlock.' : '⚠️ <b>Шлюз выключен</b>: панель снова открыта всему интернету (вход — по паролю и 2FA).', { mod: 'security', level: 'warn', url: '#/settings/gate' }).catch(() => {});
  }
  setSetting('gate', s);
  apply();
  return overview(req);
}
