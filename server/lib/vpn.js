// VPN: свой Xray (VLESS + Reality + Vision) на отдельном порту. Для наблюдателя это TLS к чужому сайту (SNI),
// у каждого устройства свой ключ: добавить и отключить можно на лету, через API Xray, не обрывая остальных.
// Xray слушает API только на 127.0.0.1, а из самого VPN адреса сервера закрыты (правило Xray по умолчанию),
// так что через VPN не попасть ни к API, ни к Workspace, ни к базам на этом сервере.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import tls from 'node:tls';
import { execFile, spawn } from 'node:child_process';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import { portFree, reservePorts } from './servers.js';
import * as N from './vpn-nodes.js';
import * as M from './monitor.js';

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
  WHERE d.disabled = 0 AND u.disabled = 0 AND (u.role != 'guest' OR u.vpn_max > 0) ORDER BY d.id`).all().filter((d) => usable(d) && allowedOn(d, nodeId));
/** месяц (ГГГГ-ММ) и день (ГГГГ-ММ-ДД) в часовом поясе из настроек мониторинга: лимит «в месяц» обнуляется 1-го числа */
const tzOf = () => { try { return M.getMonitorSettings().tz || undefined; } catch { return undefined; } };
export const monthKey = (ts = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tzOf(), year: 'numeric', month: '2-digit' }).format(ts);
const dayKey = (ts, tz = tzOf()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);
/** трафик в счёт лимита: за этот месяц (лимит «в месяц») или с последнего сброса («всего») */
export const usedOf = (d) => (d.limit_period === 'month' && d.used_month !== monthKey() ? 0 : d.used || 0);
export const overLimit = (d) => !!d.limit_bytes && usedOf(d) >= d.limit_bytes;
export const expired = (d) => !!d.expires && d.expires <= Date.now();
export const usable = (d) => !d.disabled && !expired(d) && !overLimit(d);
/** хозяин устройства может пользоваться VPN: не выключен, а гостю владелец выдал VPN */
const userOk = (u) => !!u && !u.disabled && (u.role !== 'guest' || u.vpn_max > 0);
const userOf = (id) => db.prepare('SELECT id, username, role, disabled, vpn_max, vpn_limit FROM users WHERE id = ?').get(id);
export const client = (d) => ({ id: d.uuid, email: email(d.id), flow: 'xtls-rprx-vision', level: 0 });
export function inbound(s, clients) {
  return {
    tag: 'vless', listen: '0.0.0.0', port: s.port, protocol: 'vless',
    settings: { clients, decryption: 'none' },
    streamSettings: { network: 'tcp', security: 'reality', realitySettings: { target: targetOf(s), serverNames: [s.sni], privateKey: s.privateKey, shortIds: ['', s.shortId] } },
    sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: true },
  };
}
/* ---------- правила (общие для этого сервера и узлов) ---------- */
// ads — реклама и трекеры в блок (geosite:category-ads-all), torrents — торренты в блок, ipv4 — наружу только по IPv4
// (если у сервера сломан IPv6), ruDirect — российские сайты мимо VPN в конфиге Xray для клиента (Hiddify — своей настройкой «Регион»)
export const RULE_KEYS = ['ads', 'torrents', 'ipv4', 'ruDirect'];
export const rulesOf = () => ({ ads: false, torrents: true, ipv4: false, ruDirect: false, ...(getSetting('vpn.rules', {}) || {}) });
export function buildConfig(s, nodeId = 0, apiPort = config.xrayApiPort) {
  const inbounds = [{ tag: 'api', listen: '127.0.0.1', port: apiPort, protocol: 'dokodemo-door', settings: { address: '127.0.0.1' } }];
  if (s.enabled) inbounds.push(inbound(s, activeDevices(nodeId).map(client)));
  const R = rulesOf();
  const direct = { tag: 'direct', protocol: 'freedom', settings: {} };
  if (R.ipv4) direct.streamSettings = { sockopt: { domainStrategy: 'UseIPv4' } };
  if (config.xrayAllowLocal) direct.settings.finalRules = [{ action: 'allow', network: 'tcp', ip: ['127.0.0.1'], port: config.xrayAllowLocal }];
  if (!Object.keys(direct.settings).length) delete direct.settings;
  const rules = [{ inboundTag: ['api'], outboundTag: 'api' }];
  const outbounds = [direct, { tag: 'block', protocol: 'blackhole' }];
  // ключи с доступом к панели (шлюз): их HTTPS к домену Workspace уходит прямо в Caddy на этом сервере —
  // для шлюза такой запрос приходит с 127.0.0.1. Остальным ключам адреса сервера по-прежнему закрыты
  const panel = nodeId === 0 && config.domain && s.enabled ? activeDevices(0).filter((d) => d.panel).map((d) => email(d.id)) : [];
  if (panel.length) {
    const [th, tp] = config.panelTarget.split(/:(?=\d+$)/);
    outbounds.push({ tag: 'panel', protocol: 'freedom', settings: { redirect: config.panelTarget, finalRules: [{ action: 'allow', network: 'tcp', ip: [th], port: tp }] } });
    rules.push({ user: panel, network: 'tcp', port: '443', domain: ['full:' + config.domain], outboundTag: 'panel' });
    const g = getSetting('gate', {}) || {};
    const ips = [...new Set([g.ip, g.ip6, publicIp()].filter(Boolean))];
    if (ips.length) rules.push({ user: panel, network: 'tcp', port: '443', ip: ips, outboundTag: 'panel' });
  }
  if (R.torrents) rules.push({ protocol: ['bittorrent'], outboundTag: 'block' });
  if (R.ads) rules.push({ domain: ['geosite:category-ads-all'], outboundTag: 'block' });
  return {
    log: { loglevel: 'warning', access: 'none' },
    api: { tag: 'api', services: ['HandlerService', 'StatsService'] },
    stats: {},
    policy: { levels: { 0: { statsUserUplink: true, statsUserDownlink: true, statsUserOnline: true } } },
    inbounds,
    outbounds,
    routing: { rules },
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
const hotAdd = async (d) => { if (!isUsable(d)) return; await mainAdd(d); await N.hotAdd(d); };
const hotRemove = async (id) => { await mainRemove(id); await N.hotRemove(id); };
/** трафик с сервера nodeId (0 — этот): счётчики устройства, лимит и почасовая история */
export function addStats(add, nodeId = 0) {
  if (!add.size) return;
  const now = Date.now(), hour = now - (now % 3600e3), mk = monthKey(now);
  const upd = db.prepare(`UPDATE vpn_devices SET up = up + ?, down = down + ?, seen = ?,
    used = (CASE WHEN limit_period = 'month' AND used_month IS NOT ? THEN 0 ELSE used END) + ?, used_month = ? WHERE id = ?`);
  const hist = db.prepare(`INSERT INTO vpn_traffic (device_id, node_id, ts, up, down) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM vpn_devices WHERE id = ?)
    ON CONFLICT (device_id, node_id, ts) DO UPDATE SET up = up + excluded.up, down = down + excluded.down`);
  db.exec('BEGIN');
  try {
    for (const [id, a] of add) { upd.run(a.up, a.down, now, mk, a.up + a.down, mk, id); hist.run(id, nodeId, hour, a.up, a.down, id); }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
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
let mainFails = 0;
async function tick() {
  if (!installed() || !settings().enabled) { mainFails = 0; M.resolve('vpn:main'); return; }
  let j;
  try { j = JSON.parse((await api('statsquery', '-pattern', 'user>>>', '-reset')) || '{}'); mainFails = 0; }
  catch {
    // два опроса подряд без ответа — Xray лежит (сам он перезапустится, а мы скажем)
    if (++mainFails >= 2 && M.raise('vpn:main', 'crit', 'VPN не работает', 'Xray на этом сервере не отвечает. ' + (logTail.slice(-2).join(' ') || ''), { buttons: appButtons() })) note('оповещение: VPN не отвечает');
    return;
  }
  M.resolve('vpn:main', 'VPN снова работает');
  addStats(parseStats(j));
}

/* ---------- лимиты и сроки: ключ убирается из Xray на лету и сам возвращается (новый месяц, +ГБ, продлили) ---------- */
const appUrl = (hash) => (config.domain ? 'https://' + config.domain + '/' + hash : null);
const appButtons = () => { const u = appUrl('#/m/vpn'); return u ? [[{ text: 'Открыть VPN', url: u }]] : null; };
const GB = 1024 ** 3;
export const fmtBytes = (n) => { const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0; n = Number(n) || 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 1 : 0) : Math.round(n)) + ' ' + u[i]; };
const fmtDate = (ts) => new Date(ts).toLocaleDateString('ru-RU', { timeZone: tzOf(), day: 'numeric', month: 'long' });
const devTitle = (d, u) => '«' + d.name + '»' + (u && u.role === 'guest' ? ' (гость ' + u.username + ')' : '');
let enforcing = null;
export function enforce() {
  if (enforcing) return enforcing;
  enforcing = (async () => {
    const users = new Map(db.prepare('SELECT id, username, role, disabled, vpn_max FROM users').all().map((u) => [u.id, u]));
    for (const d of devices()) {
      const u = users.get(d.user_id);
      const ok = usable(d) && userOk(u);
      if (!ok && !d.cut && !d.disabled) { db.prepare('UPDATE vpn_devices SET cut = 1 WHERE id = ?').run(d.id); await hotRemove(d.id); }
      else if (d.cut && (ok || d.disabled)) { db.prepare('UPDATE vpn_devices SET cut = 0 WHERE id = ?').run(d.id); if (ok) await hotAdd(row(d.id)); }
      deviceAlerts(d, u);
    }
  })().finally(() => { enforcing = null; });
  return enforcing;
}
function deviceAlerts(d, u) {
  const k = (x) => 'vpn:' + x + ':' + d.id;
  if (d.disabled || !userOk(u)) { for (const x of ['limit', 'limit80', 'exp', 'exp3']) M.resolve(k(x)); return; }
  const name = devTitle(d, u);
  const used = usedOf(d), per = d.limit_period === 'month' ? ' за месяц' : '';
  const limitBtns = [[{ text: '➕ 10 ГБ', data: 'vl:' + d.id }, { text: '♻️ Обнулить счётчик', data: 'vr:' + d.id }], ...(appButtons() || [])];
  if (d.limit_bytes && used >= d.limit_bytes) {
    M.raise(k('limit'), 'warn', 'VPN: ' + name + ' — лимит исчерпан', 'Использовано ' + fmtBytes(used) + ' из ' + fmtBytes(d.limit_bytes) + per + '. Устройство отключено' + (d.limit_period === 'month' ? ' до 1-го числа.' : '.'), { buttons: limitBtns, loud: true });
  } else {
    M.resolve(k('limit'), 'VPN: ' + name + ' снова работает');
    if (d.limit_bytes && used >= 0.8 * d.limit_bytes) M.raise(k('limit80'), 'info', 'VPN: ' + name + ' — израсходовано ' + Math.floor((used / d.limit_bytes) * 100) + '% лимита', fmtBytes(used) + ' из ' + fmtBytes(d.limit_bytes) + per, { buttons: limitBtns });
    else M.resolve(k('limit80'));
  }
  const left = d.expires ? d.expires - Date.now() : Infinity;
  const expBtns = [[{ text: '➕ 30 дней', data: 'vx:' + d.id }], ...(appButtons() || [])];
  if (left <= 0) M.raise(k('exp'), 'warn', 'VPN: ' + name + ' — срок вышел', 'Срок закончился ' + fmtDate(d.expires) + '. Устройство отключено.', { buttons: expBtns, loud: true });
  else {
    M.resolve(k('exp'), 'VPN: ' + name + ' снова работает', 'Срок до ' + fmtDate(d.expires));
    if (left <= 3 * 864e5) M.raise(k('exp3'), 'info', 'VPN: ' + name + ' — срок заканчивается ' + fmtDate(d.expires), 'Осталось ' + M.dur(left) + '. Потом устройство отключится само.', { buttons: expBtns });
    else M.resolve(k('exp3'));
  }
}
/** узлы: не отвечают — оповещение (раз), вернулись — «снова на связи» */
function nodeAlerts() {
  const now = Date.now(), live = new Set();
  for (const n of N.all()) {
    const key = 'vpn:node:' + n.id;
    live.add(key);
    if (n.state !== 'ready' || !n.enabled) { M.resolve(key); continue; }
    const v = N.view(n);
    if (!v.online && (n.seen || n.created) < now - 5 * 60e3) M.raise(key, 'warn', 'VPN-узел «' + n.name + '» не отвечает', (n.error || 'Нет связи по SSH') + '\nУстройства переключатся на другие серверы в списке Hiddify.', { buttons: appButtons() });
    else if (v.online) M.resolve(key, 'VPN-узел «' + n.name + '» снова на связи');
  }
  // удалённые узлы — закрыть их инциденты молча
  for (const a of db.prepare("SELECT key FROM alerts WHERE key LIKE 'vpn:node:%' AND resolved IS NULL").all()) if (!live.has(a.key)) M.resolve(a.key);
}
/** история: часы за год, остальное удаляется */
let pruned = 0;
function prune() { if (Date.now() - pruned < 3600e3) return; pruned = Date.now(); db.prepare('DELETE FROM vpn_traffic WHERE ts < ?').run(Date.now() - 366 * 864e5); }

/* ---------- статистика для графиков: сутки и неделя — по часам, месяц — по дням ---------- */
export const RANGES = { '24h': { n: 24, step: 3600e3 }, '7d': { n: 168, step: 3600e3 }, '30d': { n: 30, day: true } };
export function stats({ range = '24h', device = null, userId = null } = {}) {
  const R = RANGES[range] || RANGES['24h'];
  const now = Date.now(), tz = tzOf();
  let times, keyOf, from;
  if (R.day) {
    times = Array.from({ length: R.n }, (_, i) => now - (R.n - 1 - i) * 864e5);
    const keys = times.map((t) => dayKey(t, tz));
    const idx = new Map(keys.map((k, i) => [k, i]));
    keyOf = (ts) => idx.get(dayKey(ts, tz));
    from = now - R.n * 864e5 - 864e5;
  } else {
    const h0 = now - (now % 3600e3);
    times = Array.from({ length: R.n }, (_, i) => h0 - (R.n - 1 - i) * 3600e3);
    keyOf = (ts) => { const i = R.n - 1 - Math.round((h0 - ts) / 3600e3); return i >= 0 && i < R.n ? i : undefined; };
    from = times[0];
  }
  const where = ['t.ts >= ?'], args = [from];
  if (device != null) { where.push('t.device_id = ?'); args.push(+device); }
  if (userId != null) { where.push('d.user_id = ?'); args.push(+userId); }
  const rows = db.prepare(`SELECT t.device_id, t.node_id, t.ts, t.up, t.down FROM vpn_traffic t JOIN vpn_devices d ON d.id = t.device_id WHERE ${where.join(' AND ')}`).all(...args);
  const up = times.map(() => 0), down = times.map(() => 0);
  const byDev = new Map(), byNode = new Map();
  const acc = (m, id, r) => { const a = m.get(id) || { up: 0, down: 0 }; a.up += r.up; a.down += r.down; m.set(id, a); };
  for (const r of rows) {
    const i = keyOf(r.ts);
    if (i === undefined) continue;
    up[i] += r.up; down[i] += r.down;
    acc(byDev, r.device_id, r); acc(byNode, r.node_id, r);
  }
  const names = new Map(devices().map((d) => [d.id, d.name]));
  const nodeNames = new Map([[0, settings().name || 'Основной'], ...N.all().map((n) => [n.id, n.name])]);
  const list = (m, nm) => [...m].map(([id, a]) => ({ id, name: nm.get(id) || '—', ...a })).sort((a, b) => b.up + b.down - (a.up + a.down));
  return {
    range, times, up, down, total: { up: up.reduce((a, b) => a + b, 0), down: down.reduce((a, b) => a + b, 0) },
    devices: list(byDev, names), nodes: userId != null ? [] : list(byNode, nodeNames),
  };
}
/** трафик за сегодня (для бота и сводки) */
export function today(userId = null) {
  const tz = tzOf(), k = dayKey(Date.now(), tz);
  const rows = db.prepare('SELECT t.ts, t.up, t.down, t.device_id FROM vpn_traffic t JOIN vpn_devices d ON d.id = t.device_id WHERE t.ts >= ?' + (userId != null ? ' AND d.user_id = ?' : ''))
    .all(...[Date.now() - 26 * 3600e3, ...(userId != null ? [userId] : [])]).filter((r) => dayKey(r.ts, tz) === k);
  return { up: rows.reduce((a, r) => a + r.up, 0), down: rows.reduce((a, r) => a + r.down, 0), devices: new Set(rows.map((r) => r.device_id)).size };
}

/* ---------- устройства ---------- */
const row = (id) => db.prepare('SELECT * FROM vpn_devices WHERE id = ?').get(+id) || fail(404, 'Нет такого устройства');
export function view(d) {
  const u = userOf(d.user_id);
  return {
    id: d.id, name: d.name, platform: d.platform, disabled: !!d.disabled, created: d.created,
    up: d.up, down: d.down, seen: d.seen, fetched: d.fetched, online: !!d.seen && d.seen > Date.now() - Math.max(2.5 * config.vpnTickMs, 3 * 60e3), userId: d.user_id,
    guest: u && u.role === 'guest' ? u.username : null,
    limit: d.limit_bytes || 0, period: d.limit_period || 'month', used: usedOf(d), expires: d.expires || null, nodes: nodesOf(d),
    // почему не работает: off — выключено, limit — лимит, expired — срок, user — у хозяина нет доступа
    status: d.disabled ? 'off' : expired(d) ? 'expired' : overLimit(d) ? 'limit' : !userOk(u) ? 'user' : 'ok',
  };
}
export const devices = (userId = null) => (userId == null ? db.prepare('SELECT * FROM vpn_devices ORDER BY id').all() : db.prepare('SELECT * FROM vpn_devices WHERE user_id = ? ORDER BY id').all(+userId));
export const deviceOf = (id) => row(id);
const cleanName = (n) => { const s = String(n || '').trim().replace(/\s+/g, ' ').slice(0, 40); if (!s) fail(400, 'Назови устройство: «iPhone», «Ноутбук»…'); return s; };
const cleanPlatform = (p) => (PLATFORMS.includes(p) ? p : '');
export async function addDevice(userId, b, meta = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM vpn_devices').get().n >= 200) fail(400, 'Не больше 200 устройств');
  const u = userOf(userId);
  if (u && u.role === 'guest') {
    if (!u.vpn_max) fail(403, 'Владелец не выдал тебе VPN', 'forbidden');
    if (devices(u.id).length >= u.vpn_max) fail(400, 'Можно не больше ' + u.vpn_max + ' устройств — удали лишнее или попроси владельца');
  }
  const id = Number(db.prepare('INSERT INTO vpn_devices (user_id, name, platform, uuid, token, created, limit_bytes, limit_period, used_month) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, cleanName(b.name), cleanPlatform(b.platform), crypto.randomUUID(), crypto.randomBytes(18).toString('base64url'), Date.now(),
      u && u.role === 'guest' ? u.vpn_limit || 0 : 0, 'month', monthKey()).lastInsertRowid);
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
  // лимит (байты, 0 — без лимита), период (month — в месяц, total — всего), срок (мс, null — бессрочно), обнулить счётчик
  let recheck = false;
  if (b.limit !== undefined) {
    const v = Math.round(Number(b.limit) || 0);
    if (v < 0 || v > 1e15) fail(400, 'Лимит — от 0 (без лимита)');
    db.prepare('UPDATE vpn_devices SET limit_bytes = ? WHERE id = ?').run(v, d.id); recheck = true;
  }
  if (b.period !== undefined) {
    if (!['month', 'total'].includes(b.period)) fail(400, 'Период лимита — month или total');
    if (b.period !== d.limit_period) db.prepare('UPDATE vpn_devices SET limit_period = ?, used = 0, used_month = ? WHERE id = ?').run(b.period, monthKey(), d.id);
    recheck = true;
  }
  if (b.expires !== undefined) {
    const v = b.expires == null || b.expires === '' ? null : Math.round(Number(b.expires));
    if (v != null && !(v > 0)) fail(400, 'Срок — дата');
    db.prepare('UPDATE vpn_devices SET expires = ? WHERE id = ?').run(v, d.id); recheck = true;
  }
  if (b.resetUsed) { db.prepare('UPDATE vpn_devices SET used = 0, used_month = ? WHERE id = ?').run(monthKey(), d.id); recheck = true; }
  if (recheck) logEvent('vpn-device-limit', { ...meta, detail: d.name + ': ' + JSON.stringify({ limit: b.limit, period: b.period, expires: b.expires, reset: !!b.resetUsed }) });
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
  if (recheck || b.disabled !== undefined) await enforce();
  return row(d.id);
}
/** из Telegram: +ГБ к лимиту, +дни к сроку (от сегодня, если срок уже вышел) */
export async function addLimit(id, bytes) { const d = row(id); return updateDevice(d.id, { limit: (d.limit_bytes || 0) + bytes }, { detail: 'telegram' }); }
export async function extend(id, days) { const d = row(id); return updateDevice(d.id, { expires: Math.max(d.expires || 0, Date.now()) + days * 864e5 }, { detail: 'telegram' }); }
/** все ключи пользователя — убрать из Xray (перед удалением гостя) */
export async function dropUser(userId) { for (const d of devices(userId)) await hotRemove(d.id); }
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
export const isUsable = (d) => usable(d) && userOk(userOf(d.user_id));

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
      streamSettings: { network: 'tcp', security: 'reality', realitySettings: { serverName: src.sni, fingerprint: 'chrome', publicKey: src.publicKey, shortId: src.shortId } } },
    { tag: 'direct', protocol: 'freedom' }],
    // «российские сайты мимо VPN»: вместе с ними напрямую и локальная сеть
    routing: { domainStrategy: 'IPIfNonMatch', rules: rulesOf().ruDirect ? [
      { ip: ['geoip:private'], outboundTag: 'direct' },
      { domain: ['geosite:category-ru', 'domain:ru', 'domain:su', 'domain:xn--p1ai'], outboundTag: 'direct' }, { ip: ['geoip:ru'], outboundTag: 'direct' },
    ] : [] },
  };
}

/* ---------- обзор и настройки ---------- */
/** то, что видит гость: свои устройства, а настройки и узлы — нет */
export async function guestOverview(userId, reqHost) {
  const s = settings(), u = userOf(userId);
  return { guest: true, enabled: !!s.enabled, running: installed() ? await alive() : false, max: u ? u.vpn_max : 0, defaultLimit: u ? u.vpn_limit : 0,
    servers: sources({ nodes: null }, reqHost).map((x) => x.name), devices: devices(userId).map(view) };
}
export async function overview(reqHost) {
  const s = settings();
  const inst = installed();
  return {
    installed: inst, version: await xrayVersion(), mode: config.xrayMode, running: inst ? await alive() : false,
    enabled: !!s.enabled, port: s.port, sni: s.sni, target: s.target, host: s.host, hostAuto: hostFor({ ...s, host: '' }, reqHost),
    publicKey: s.publicKey, name: s.name || 'Основной', restarts, rules: rulesOf(), nodes: N.all().map(N.view), sshKey: N.sshPublicKey(), cloudflare: config.cloudflare, cfNoIp: config.cloudflare && !s.host && !publicIp(), devices: devices().map(view), log: inst && !(await alive()) ? logTail.slice(-8) : [],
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
/** правила: этот сервер (перезапуск Xray, если конфиг поменялся) и все узлы */
export async function setRules(b, meta = {}) {
  const r = rulesOf();
  for (const k of RULE_KEYS) if (b[k] !== undefined) r[k] = !!b[k];
  setSetting('vpn.rules', r);
  logEvent('vpn-rules', { ...meta, detail: JSON.stringify(r) });
  await sync();
  await N.pushAll();
  return r;
}

/* ---------- подбор маскировки: сайт с TLS 1.3 и h2, настоящим сертификатом и поближе к серверу ---------- */
export const SNI_CANDIDATES = ['www.microsoft.com', 'www.apple.com', 'dl.google.com', 'www.samsung.com', 'www.nvidia.com', 'www.amd.com', 'www.intel.com',
  'www.cisco.com', 'www.oracle.com', 'www.mozilla.org', 'addons.mozilla.org', 'www.lovelive-anime.jp', 'swdist.apple.com', 'www.yahoo.com', 'www.asus.com', 'www.dell.com'];
const hostPortRe = /^(?=.{1,253}(:\d{1,5})?$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
export const cleanHosts = (list) => [...new Set((Array.isArray(list) && list.length ? list : SNI_CANDIDATES).map((x) => String(x).trim().toLowerCase()).filter((x) => hostPortRe.test(x)))].slice(0, 30);
function probe(hp, timeout = 4000) {
  const [host, port] = hp.includes(':') ? [hp.split(':')[0], +hp.split(':')[1]] : [hp, 443];
  return new Promise((res) => {
    const t0 = process.hrtime.bigint();
    let done = false;
    const end = (r) => { if (done) return; done = true; s.destroy(); res({ host: hp, ...r }); };
    const s = tls.connect({ host, port, servername: host, ALPNProtocols: ['h2', 'http/1.1'], rejectUnauthorized: false, timeout }, () => {
      end({ ok: true, ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e6), tls13: s.getProtocol() === 'TLSv1.3', h2: s.alpnProtocol === 'h2', cert: s.authorized });
    });
    s.on('error', (e) => end({ ok: false, error: e.code || e.message }));
    s.on('timeout', () => end({ ok: false, error: 'нет ответа' }));
  });
}
/** годится: TLS 1.3 и h2; лучше — с настоящим сертификатом и быстрее */
export const rankSni = (list) => list.map((r) => ({ ...r, good: !!(r.ok && r.tls13 && r.h2) }))
  .sort((a, b) => (b.good - a.good) || ((b.cert ? 1 : 0) - (a.cert ? 1 : 0)) || ((a.ms ?? 1e9) - (b.ms ?? 1e9)));
export async function sniCheck(hosts) {
  const list = cleanHosts(hosts);
  const out = [];
  for (let i = 0; i < list.length; i += 8) out.push(...await Promise.all(list.slice(i, i + 8).map((h) => probe(h))));
  return rankSni(out);
}

export function startVpn() {
  settings();
  if (config.xrayMode === 'child') process.on('exit', () => { childWant = false; if (child) child.kill('SIGTERM'); });
  sync().catch((e) => console.error('VPN:', e.message));
  setInterval(() => {
    Promise.allSettled([tick(), N.tick()]).then(() => { nodeAlerts(); prune(); return enforce(); }).catch((e) => console.error('VPN:', e.message));
  }, config.vpnTickMs).unref();
  M.summaryHooks.push(summaryLines);
  N.startNodes();
}

/** строки VPN для вечерней сводки */
function summaryLines() {
  const all = devices();
  if (!all.length && !N.all().length) return null;
  const t = today();
  const lines = ['🛡 <b>VPN</b>: за сутки ↓ ' + fmtBytes(t.down) + ' ↑ ' + fmtBytes(t.up) + ' · было в сети ' + t.devices + ' из ' + all.length + ' устройств'];
  const cut = all.map(view).filter((d) => d.status === 'limit' || d.status === 'expired');
  if (cut.length) lines.push('⛔️ Отключены: ' + cut.map((d) => M.esc(d.name) + (d.status === 'limit' ? ' (лимит)' : ' (срок)')).join(', '));
  const down = N.all().filter((n) => n.state === 'ready' && n.enabled && !N.view(n).online);
  if (down.length) lines.push('🔴 Узлы не отвечают: ' + down.map((n) => M.esc(n.name)).join(', '));
  return lines;
}
