// VPN: свой Xray (VLESS + Reality + Vision) на отдельном порту. Для наблюдателя это TLS к чужому сайту (SNI),
// у каждого устройства свой ключ: добавить и отключить можно на лету, через API Xray, не обрывая остальных.
// Xray слушает API только на 127.0.0.1, а из самого VPN адреса сервера закрыты (правило Xray по умолчанию),
// так что через VPN не попасть ни к API, ни к Workspace, ни к базам на этом сервере.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { portFree, reservePorts } from './servers.js';
import * as N from './vpn-nodes.js';

const DIR = path.join(config.dataDir, 'xray');
const CONF = path.join(DIR, 'config.json');
const API = '--server=127.0.0.1:' + config.xrayApiPort;
const UNIT = 'workspace-xray';
export const PLATFORMS = ['ios', 'android', 'windows', 'linux', 'macos'];
const DEFAULT_SNI = 'www.microsoft.com';
const email = (id) => 'd' + id;

function run(cmd, args, timeout = 15000) {
  return new Promise((res, rej) => execFile(cmd, args, { timeout, maxBuffer: 4 << 20 }, (e, out, err) =>
    (e ? rej(Object.assign(e, { stderr: String(err || '') })) : res(String(out)))));
}
const xray = (args, timeout) => run(config.xrayBin, args, timeout);
const api = (cmd, ...args) => xray(['api', cmd, API, ...args], 8000);

export const installed = () => { try { fs.accessSync(config.xrayBin, fs.constants.X_OK); return true; } catch { return false; } };
let version = null;
async function xrayVersion() {
  if (version == null && installed()) { try { version = ((await xray(['version'], 5000)).match(/Xray ([\d.]+)/) || [])[1] || ''; } catch { version = ''; } }
  return version;
}

/* ---------- настройки: порт, маскировка (SNI), адрес для клиентов, ключи Reality ---------- */
export function settings() {
  let s = getSetting('vpn', null);
  if (!s || !s.privateKey) {
    // ключи x25519 в том же виде, что у `xray x25519`: base64url без «=»
    const j = crypto.generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
    s = { enabled: false, port: 8443, sni: DEFAULT_SNI, target: '', host: '', ...(s || {}), privateKey: j.d, publicKey: j.x, shortId: crypto.randomBytes(8).toString('hex') };
    setSetting('vpn', s);
  }
  return s;
}
const targetOf = (s) => s.target || s.sni + ':443';
const hostRe = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const ip4Re = /^(\d{1,3})(\.\d{1,3}){3}$/;
const validHost = (h) => hostRe.test(h) || ip4Re.test(h) || /^[0-9a-f:]+$/i.test(h) && h.includes(':');
/** внешний IPv4 этого сервера (с сетевых интерфейсов; за NAT его там нет) */
export function publicIp() {
  const priv = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !priv.test(a.address)) return a.address;
  return '';
}
/** адрес, к которому подключаются клиенты: из настроек → (за Cloudflare — IP сервера) → домен Workspace → адрес из запроса.
 *  Через оранжевое облако Cloudflare VPN не пройдёт: прокси пускает только HTTP(S) на свои порты */
export const hostFor = (s, reqHost) => s.host || (config.cloudflare && publicIp()) || config.domain || String(reqHost || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

/* ---------- конфиг Xray (общий для этого сервера и узлов; nodeId 0 — этот сервер) ---------- */
/** где устройству можно подключаться: NULL — везде, иначе список узлов (0 — этот сервер) */
export const nodesOf = (d) => { try { const v = JSON.parse(d.nodes); return Array.isArray(v) ? v.map(Number) : null; } catch { return null; } };
export const allowedOn = (d, nodeId) => { const l = nodesOf(d); return !l || l.includes(nodeId); };
export const activeDevices = (nodeId = 0) => db.prepare(`SELECT d.* FROM vpn_devices d JOIN users u ON u.id = d.user_id
  WHERE d.disabled = 0 AND u.disabled = 0 ORDER BY d.id`).all().filter((d) => usable(d) && allowedOn(d, nodeId));
export const usable = (d) => !d.disabled && (!d.expires || d.expires > Date.now()) && (!d.limit_bytes || d.up + d.down < d.limit_bytes);
export const client = (d) => ({ id: d.uuid, email: email(d.id), flow: 'xtls-rprx-vision', level: 0 });
export function inbound(s, clients) {
  return {
    tag: 'vless', listen: '0.0.0.0', port: s.port, protocol: 'vless',
    settings: { clients, decryption: 'none' },
    streamSettings: { network: 'tcp', security: 'reality', realitySettings: { target: targetOf(s), serverNames: [s.sni], privateKey: s.privateKey, shortIds: ['', s.shortId] } },
    sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: true },
  };
}
export function buildConfig(s, nodeId = 0, apiPort = config.xrayApiPort) {
  const inbounds = [{ tag: 'api', listen: '127.0.0.1', port: apiPort, protocol: 'dokodemo-door', settings: { address: '127.0.0.1' } }];
  if (s.enabled) inbounds.push(inbound(s, activeDevices(nodeId).map(client)));
  const direct = { tag: 'direct', protocol: 'freedom' };
  if (config.xrayAllowLocal) direct.settings = { finalRules: [{ action: 'allow', network: 'tcp', ip: ['127.0.0.1'], port: config.xrayAllowLocal }] };
  return {
    log: { loglevel: 'warning', access: 'none' },
    api: { tag: 'api', services: ['HandlerService', 'StatsService'] },
    stats: {},
    policy: { levels: { 0: { statsUserUplink: true, statsUserDownlink: true, statsUserOnline: true } } },
    inbounds,
    outbounds: [direct, { tag: 'block', protocol: 'blackhole' }],
    routing: { rules: [{ inboundTag: ['api'], outboundTag: 'api' }, { protocol: ['bittorrent'], outboundTag: 'block' }] },
  };
}
/** записать конфиг; true — если он поменялся */
function writeConfig() {
  const text = JSON.stringify(buildConfig(settings()), null, 1);
  let old = null; try { old = fs.readFileSync(CONF, 'utf8'); } catch { /* */ }
  if (old === text) return false;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CONF + '.tmp', text);
  fs.chmodSync(CONF + '.tmp', 0o640); // служба Xray (wsxray) читает его через группу папки
  fs.renameSync(CONF + '.tmp', CONF);
  return true;
}

/* ---------- запуск: служба systemd или дочерний процесс ---------- */
let child = null, childWant = false, restarts = 0;
const logTail = [];
const note = (line) => { logTail.push(line); if (logTail.length > 40) logTail.shift(); };
function spawnChild() {
  const c = spawn(config.xrayBin, ['run', '-c', CONF], { stdio: ['ignore', 'pipe', 'pipe'] });
  child = c;
  const onData = (d) => String(d).split('\n').filter(Boolean).forEach(note);
  c.stdout.on('data', onData); c.stderr.on('data', onData);
  c.on('error', (e) => note('xray: ' + e.message));
  c.on('exit', (code) => { if (child !== c) return; child = null; note('xray вышел: ' + code); if (childWant) setTimeout(() => { if (childWant && !child) spawnChild(); }, 3000); });
}
async function restartXray() {
  if (!installed()) return;
  restarts++;
  if (config.xrayMode === 'child') {
    childWant = true;
    const old = child;
    child = null;
    if (old) await new Promise((r) => { old.once('exit', r); old.kill('SIGTERM'); setTimeout(r, 3000); });
    spawnChild();
  } else {
    await run('systemctl', ['--no-ask-password', 'restart', UNIT], 30000);
  }
  for (let i = 0; i < 40 && !(await alive()); i++) await new Promise((r) => setTimeout(r, 150));
}
async function alive() { try { await api('statsquery', '-pattern', 'nothing'); return true; } catch { return false; } }

/** привести Xray к настройкам и списку устройств: перезапуск, только если конфиг поменялся или Xray лежит */
let chain = Promise.resolve();
const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
export const sync = (force = false) => serial(async () => {
  const s = settings();
  reservePorts('VPN', s.enabled ? [{ port: s.port, proto: 'tcp' }] : []);
  if (!installed()) return;
  const changed = writeConfig();
  if (changed || force || !(await alive())) {
    try { await restartXray(); } catch (e) { note('перезапуск: ' + (e.stderr || e.message).trim()); throw Object.assign(new Error('Не удалось перезапустить Xray: ' + (e.stderr || e.message).trim().slice(0, 200)), { status: 502 }); }
  }
});

/** на лету: добавить/убрать ключ устройства через API Xray; не вышло — перезапуск с новым конфигом */
const hot = (fn) => serial(async () => {
  const s = settings();
  if (!installed()) return;
  writeConfig();
  if (!s.enabled) return;
  try { await fn(s); } catch (e) { note('API: ' + (e.stderr || e.message).trim()); await restartXray(); }
});
const mainAdd = (d) => hot(async (s) => {
  if (!usable(d) || !allowedOn(d, 0)) return;
  const f = path.join(DIR, 'add-' + d.id + '.json');
  fs.writeFileSync(f, JSON.stringify({ inbounds: [inbound(s, [client(d)])] }));
  try { await api('adu', f); } finally { fs.unlinkSync(f); }
});
const mainRemove = (id) => hot(async () => { await api('rmu', '-tag=vless', email(id)).catch((e) => { if (!/not found|не найден/i.test(e.stderr)) throw e; }); });
/** ключ устройства — на этот сервер и на все узлы, где ему можно */
const hotAdd = async (d) => { await mainAdd(d); await N.hotAdd(d); };
const hotRemove = async (id) => { await mainRemove(id); await N.hotRemove(id); };
export const addStats = (add) => {
  const upd = db.prepare('UPDATE vpn_devices SET up = up + ?, down = down + ?, seen = ? WHERE id = ?');
  for (const [id, a] of add) upd.run(a.up, a.down, Date.now(), id);
};
/** разбор statsquery: Map(id устройства → {up, down}) */
export function parseStats(j) {
  const add = new Map();
  for (const st of (j && j.stat) || []) {
    const m = /^user>>>d(\d+)>>>traffic>>>(uplink|downlink)$/.exec(st.name || '');
    const v = Number(st.value) || 0;
    if (!m || !v) continue;
    const a = add.get(+m[1]) || { up: 0, down: 0 };
    a[m[2] === 'uplink' ? 'up' : 'down'] += v;
    add.set(+m[1], a);
  }
  return add;
}

/* ---------- статистика: Xray считает трафик по каждому ключу, раз в минуту забираем и обнуляем.
   «В сети» — был трафик за последние минуты ---------- */
async function tick() {
  if (!installed() || !settings().enabled) return;
  let j;
  try { j = JSON.parse((await api('statsquery', '-pattern', 'user>>>', '-reset')) || '{}'); } catch { return; }
  addStats(parseStats(j));
}

/* ---------- устройства ---------- */
const row = (id) => db.prepare('SELECT * FROM vpn_devices WHERE id = ?').get(+id) || fail(404, 'Нет такого устройства');
export function view(d) {
  return {
    id: d.id, name: d.name, platform: d.platform, disabled: !!d.disabled, created: d.created,
    up: d.up, down: d.down, seen: d.seen, fetched: d.fetched, online: !!d.seen && d.seen > Date.now() - Math.max(2.5 * config.vpnTickMs, 3 * 60e3), userId: d.user_id,
    limit: d.limit_bytes || 0, expires: d.expires || null, nodes: nodesOf(d),
  };
}
export const devices = () => db.prepare('SELECT * FROM vpn_devices ORDER BY id').all();
const cleanName = (n) => { const s = String(n || '').trim().replace(/\s+/g, ' ').slice(0, 40); if (!s) fail(400, 'Назови устройство: «iPhone», «Ноутбук»…'); return s; };
const cleanPlatform = (p) => (PLATFORMS.includes(p) ? p : '');
export async function addDevice(userId, b, meta = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM vpn_devices').get().n >= 200) fail(400, 'Не больше 200 устройств');
  const id = Number(db.prepare('INSERT INTO vpn_devices (user_id, name, platform, uuid, token, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, cleanName(b.name), cleanPlatform(b.platform), crypto.randomUUID(), crypto.randomBytes(18).toString('base64url'), Date.now()).lastInsertRowid);
  await hotAdd(row(id));
  logEvent('vpn-device-add', { ...meta, detail: row(id).name });
  return row(id);
}
export async function updateDevice(id, b, meta = {}) {
  const d = row(id);
  if (b.name !== undefined) db.prepare('UPDATE vpn_devices SET name = ? WHERE id = ?').run(cleanName(b.name), d.id);
  if (b.platform !== undefined) db.prepare('UPDATE vpn_devices SET platform = ? WHERE id = ?').run(cleanPlatform(b.platform), d.id);
  if (b.disabled !== undefined && !!b.disabled !== !!d.disabled) {
    db.prepare('UPDATE vpn_devices SET disabled = ? WHERE id = ?').run(b.disabled ? 1 : 0, d.id);
    if (b.disabled) await hotRemove(d.id); else await hotAdd(row(d.id));
    logEvent(b.disabled ? 'vpn-device-off' : 'vpn-device-on', { ...meta, detail: d.name });
  }
  if (b.nodes !== undefined) {
    let list = null;
    if (Array.isArray(b.nodes)) {
      const known = new Set([0, ...N.all().map((n) => n.id)]);
      list = [...new Set(b.nodes.map(Number))].filter((x) => known.has(x));
    }
    db.prepare('UPDATE vpn_devices SET nodes = ? WHERE id = ?').run(list ? JSON.stringify(list) : null, d.id);
    // убрать отовсюду и добавить туда, где теперь можно
    await hotRemove(d.id);
    if (!row(d.id).disabled) await hotAdd(row(d.id));
  }
  return row(d.id);
}
export async function removeDevice(id, meta = {}) {
  const d = row(id);
  db.prepare('DELETE FROM vpn_devices WHERE id = ?').run(d.id);
  await hotRemove(d.id);
  logEvent('vpn-device-delete', { ...meta, detail: d.name });
}
/** новый ключ и новая ссылка: старые перестают работать (если ссылку кто-то увидел) */
export async function rotateDevice(id, meta = {}) {
  const d = row(id);
  db.prepare('UPDATE vpn_devices SET uuid = ?, token = ? WHERE id = ?').run(crypto.randomUUID(), crypto.randomBytes(18).toString('base64url'), d.id);
  await hotRemove(d.id);
  await hotAdd(row(d.id));
  logEvent('vpn-device-rotate', { ...meta, detail: d.name });
  return row(d.id);
}
export const byToken = (t) => (t && /^[\w-]{20,40}$/.test(t) ? db.prepare('SELECT * FROM vpn_devices WHERE token = ?').get(t) : null);
export const markFetched = (d) => db.prepare('UPDATE vpn_devices SET fetched = ? WHERE id = ?').run(Date.now(), d.id);
export const isUsable = (d) => usable(d) && !(db.prepare('SELECT disabled FROM users WHERE id = ?').get(d.user_id) || {}).disabled;

/* ---------- ссылки и конфиги для клиентов ---------- */
export const label = (d) => 'Workspace · ' + d.name;
const hostInUrl = (h) => (h.includes(':') ? '[' + h + ']' : h);
/** куда устройство может подключаться: этот сервер и готовые узлы (в порядке списка) */
export function sources(d, reqHost) {
  const s = settings();
  const out = [];
  if (s.enabled && allowedOn(d, 0)) out.push({ id: 0, name: s.name || 'Основной', host: hostFor(s, reqHost), port: s.port, sni: s.sni, publicKey: s.publicKey, shortId: s.shortId });
  for (const n of N.all()) if (n.enabled && n.state === 'ready' && allowedOn(d, n.id)) out.push({ id: n.id, name: n.name, host: n.host, port: n.port, sni: n.sni, publicKey: n.public_key, shortId: n.short_id });
  return out;
}
export function vlessLink(d, src, remark) {
  const q = new URLSearchParams({ encryption: 'none', flow: 'xtls-rprx-vision', security: 'reality', sni: src.sni, fp: 'chrome', pbk: src.publicKey, sid: src.shortId, type: 'tcp' });
  return 'vless://' + d.uuid + '@' + hostInUrl(src.host) + ':' + src.port + '?' + q + '#' + encodeURIComponent(remark);
}
/** ссылки устройства: одна — с названием устройства, несколько — с названиями серверов (их видно в списке клиента) */
export function links(d, reqHost) {
  const list = sources(d, reqHost);
  const many = N.all().length > 0;
  return list.map((src) => ({ id: src.id, name: src.name, link: vlessLink(d, src, many ? src.name : label(d)) }));
}
/** готовый конфиг Xray для клиента (Linux: xray run -c …): SOCKS 10808 и HTTP 10809 на 127.0.0.1; node — какой сервер */
export function clientConfig(d, reqHost, { socks = 10808, http = 10809, node = null } = {}) {
  const list = sources(d, reqHost);
  const src = list.find((x) => node == null || x.id === +node);
  if (!src) return null;
  return {
    log: { loglevel: 'warning' },
    inbounds: [{ tag: 'socks', listen: '127.0.0.1', port: socks, protocol: 'socks', settings: { udp: true } }, { tag: 'http', listen: '127.0.0.1', port: http, protocol: 'http' }],
    outbounds: [{ tag: 'proxy', protocol: 'vless',
      settings: { vnext: [{ address: src.host, port: src.port, users: [{ id: d.uuid, encryption: 'none', flow: 'xtls-rprx-vision' }] }] },
      streamSettings: { network: 'tcp', security: 'reality', realitySettings: { serverName: src.sni, fingerprint: 'chrome', publicKey: src.publicKey, shortId: src.shortId } } }],
  };
}

/* ---------- обзор и настройки ---------- */
export async function overview(reqHost) {
  const s = settings();
  const inst = installed();
  return {
    installed: inst, version: await xrayVersion(), mode: config.xrayMode, running: inst ? await alive() : false,
    enabled: !!s.enabled, port: s.port, sni: s.sni, target: s.target, host: s.host, hostAuto: hostFor({ ...s, host: '' }, reqHost),
    publicKey: s.publicKey, name: s.name || 'Основной', restarts, nodes: N.all().map(N.view), sshKey: N.sshPublicKey(), cloudflare: config.cloudflare, cfNoIp: config.cloudflare && !s.host && !publicIp(), devices: devices().map(view), log: inst && !(await alive()) ? logTail.slice(-8) : [],
  };
}
export async function update(b, meta = {}) {
  const s = { ...settings() };
  if (b.port !== undefined && +b.port !== s.port) {
    const chk = portFree(+b.port, 'tcp');
    if (!chk.free && !/VPN/.test(chk.reason)) fail(409, 'Порт ' + b.port + ': ' + chk.reason, 'port');
    s.port = +b.port;
  }
  if (b.sni !== undefined) { const v = String(b.sni).trim().toLowerCase(); if (!hostRe.test(v) || !v.includes('.')) fail(400, 'Сайт для маскировки — домен, например www.microsoft.com'); s.sni = v; }
  if (b.target !== undefined) { const v = String(b.target || '').trim(); if (v && !/^[\w.-]+:\d{1,5}$|^\[[0-9a-f:]+\]:\d{1,5}$/i.test(v)) fail(400, 'Цель — хост:порт'); s.target = v; }
  if (b.host !== undefined) { const v = String(b.host || '').trim().toLowerCase(); if (v && !validHost(v)) fail(400, 'Адрес — домен или IP этого сервера'); s.host = v; }
  if (b.enabled !== undefined) s.enabled = !!b.enabled;
  if (b.name !== undefined) s.name = String(b.name || '').trim().slice(0, 40);
  setSetting('vpn', s);
  logEvent('vpn-settings', { ...meta, detail: JSON.stringify({ enabled: s.enabled, port: s.port, sni: s.sni }) });
  await sync();
}
export const restart = () => sync(true);

export function startVpn() {
  settings();
  if (config.xrayMode === 'child') process.on('exit', () => { childWant = false; if (child) child.kill('SIGTERM'); });
  sync().catch((e) => console.error('VPN:', e.message));
  setInterval(() => { tick().catch(() => {}); N.tick().catch(() => {}); }, config.vpnTickMs).unref();
  N.startNodes();
}
