// VPN-узлы: свои серверы (Ubuntu) как дополнительные точки выхода — те же устройства, те же ссылки.
// Workspace подключается к узлу по SSH своим ключом (пароль root нужен один раз — чтобы положить ключ, нигде не хранится),
// кладёт туда агент deploy/vpn-node.sh и дальше управляет Xray только через него: установка, конфиг, ключи на лету, статистика.
// API Xray на узле слушает 127.0.0.1 и наружу не выходит; ключ SSH узла запоминается при добавлении (подмену заметим).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ssh2 from 'ssh2';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail, HttpError } from './http.js';
import * as V from './vpn.js';

const { Client, utils } = ssh2;
const AGENT = fs.readFileSync(path.join(config.root, 'deploy/vpn-node.sh'), 'utf8');
const AGENT_VER = (AGENT.match(/^VERSION=(\d+)/m) || [])[1];
const AGENT_PATH = config.vpnNodeAgent;
const NODE_API = 10085;

/* ---------- свой SSH-ключ Workspace для узлов ---------- */
function sshKey() {
  let k = getSetting('vpn.ssh', null);
  if (!k || !k.private) { const p = utils.generateKeyPairSync('ed25519', { comment: 'workspace-vpn' }); k = { private: p.private, public: p.public.trim() }; setSetting('vpn.ssh', k); }
  return k;
}
export const sshPublicKey = () => sshKey().public;

/* ---------- узлы в базе ---------- */
export const all = () => db.prepare('SELECT * FROM vpn_nodes ORDER BY id').all();
const get = (id) => db.prepare('SELECT * FROM vpn_nodes WHERE id = ?').get(+id) || fail(404, 'Нет такого узла');
const setState = (id, state, error = null, extra = {}) => {
  db.prepare('UPDATE vpn_nodes SET state = ?, error = ? WHERE id = ?').run(state, error ? String(error).slice(0, 500) : null, id);
  if (extra.version) db.prepare('UPDATE vpn_nodes SET version = ? WHERE id = ?').run(extra.version, id);
};
const alive = (n) => !!n.seen && n.seen > Date.now() - Math.max(3 * config.vpnTickMs, 4 * 60e3);
export function view(n) {
  let health = null; try { health = JSON.parse(n.health); } catch { /* */ }
  return {
    id: n.id, name: n.name, host: n.host, sshPort: n.ssh_port, user: n.ssh_user, port: n.port, sni: n.sni, target: n.target, enabled: !!n.enabled,
    state: n.state, error: n.error, version: n.version, up: n.up, down: n.down, health, seen: n.seen,
    online: n.state === 'ready' && alive(n), hostkey: n.hostkey, devices: V.activeDevices(n.id).length,
  };
}
/** настройки узла в том же виде, что у основного сервера: для общего построителя конфига Xray */
const nodeSettings = (n) => ({ enabled: !!n.enabled, port: n.port, sni: n.sni, target: n.target || '', privateKey: n.private_key, publicKey: n.public_key, shortId: n.short_id });

/* ---------- SSH ---------- */
const fpOf = (key) => 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
function friendly(e, n, seen) {
  const m = String((e && e.message) || e);
  if (seen && n.hostkey && seen !== n.hostkey) return new HttpError(409, 'Ключ SSH узла изменился (' + seen + '). Если ты переустанавливал сервер — нажми «Доверять новому ключу».', 'hostkey-changed');
  if (/authentication methods failed/i.test(m)) return new HttpError(400, 'Узел не принял вход: проверь пароль root или добавь ключ Workspace в authorized_keys');
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return new HttpError(502, 'Сервер не найден: ' + n.host);
  if (/ECONNREFUSED/.test(m)) return new HttpError(502, 'Порт SSH ' + n.ssh_port + ' закрыт на ' + n.host);
  if (/Timed out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(m)) return new HttpError(504, 'Сервер ' + n.host + ' не отвечает');
  return new HttpError(502, 'SSH: ' + m);
}
async function open(n, password) {
  const conn = new Client();
  let seen = null;
  try {
    await new Promise((resolve, reject) => {
      conn.once('ready', resolve); conn.once('error', reject); conn.once('close', () => reject(new Error('closed')));
      if (password) conn.on('keyboard-interactive', (_a, _b, _c, prompts, finish) => finish(prompts.map(() => password)));
      conn.connect({
        host: n.host, port: n.ssh_port, username: n.ssh_user,
        password: password || undefined, privateKey: password ? undefined : sshKey().private, tryKeyboard: !!password,
        readyTimeout: 20000, keepaliveInterval: 20000, keepaliveCountMax: 3,
        hostVerifier: (key) => { seen = fpOf(key); return !n.hostkey || n.hostkey === seen; },
      });
    });
  } catch (e) { try { conn.end(); } catch { /* */ } throw friendly(e, n, seen); }
  if (!n.hostkey && seen) { db.prepare('UPDATE vpn_nodes SET hostkey = ? WHERE id = ?').run(seen, n.id); n.hostkey = seen; }
  return conn;
}
function execOn(conn, cmd, stdin = null, timeout = 60000) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, ch) => {
      if (err) return reject(err);
      let out = '', errOut = '', code = null;
      const t = setTimeout(() => { try { ch.close(); } catch { /* */ } reject(new Error('узел не ответил за ' + Math.round(timeout / 1000) + ' с')); }, timeout);
      ch.on('data', (d) => { out += d; });
      ch.stderr.on('data', (d) => { errOut += d; });
      ch.on('exit', (c) => { code = c; });
      ch.on('close', () => {
        clearTimeout(t);
        if (code === 0) return resolve(out);
        const msg = (errOut.match(/ERR (.+)/) || [])[1] || errOut.trim().split('\n').slice(-2).join(' ') || 'код ' + code;
        reject(new HttpError(502, msg.slice(0, 300)));
      });
      if (stdin != null) ch.end(stdin); else ch.end();
    });
  });
}
const pool = new Map();
async function conn(n) {
  const have = pool.get(n.id);
  if (have) return have;
  const p = open(n).then((c) => { c.on('close', () => { if (pool.get(n.id) === p) pool.delete(n.id); }); c.on('error', () => {}); return c; });
  pool.set(n.id, p);
  p.catch(() => { if (pool.get(n.id) === p) pool.delete(n.id); });
  return p;
}
const drop = (id) => { const p = pool.get(id); pool.delete(id); if (p) p.then((c) => c.end(), () => {}); };
const sudo = (n) => (n.ssh_user === 'root' ? '' : 'sudo -n ');
/** команда агента на узле; повторяет один раз через новое соединение, если старое оборвалось */
async function agent(n, args, stdin = null, timeout = 60000) {
  const cmd = sudo(n) + AGENT_PATH + ' ' + args;
  try { return await execOn(await conn(n), cmd, stdin, timeout); }
  catch (e) {
    if (e.status === 502 && !/closed|Not connected|No response|ECONNRESET/i.test(e.message)) throw e;
    drop(n.id);
    return execOn(await conn(n), cmd, stdin, timeout);
  }
}
/** положить агент на узел (или обновить, если версия другая) */
async function ensureAgent(n, c) {
  const v = await execOn(c, sudo(n) + AGENT_PATH + ' version', null, 15000).catch(() => '');
  if (v.split(' ')[0] === AGENT_VER) return;
  const dir = path.posix.dirname(AGENT_PATH);
  await execOn(c, sudo(n) + `sh -c 'umask 077; mkdir -p "${dir}" && cat > "${AGENT_PATH}.tmp" && chmod 0700 "${AGENT_PATH}.tmp" && mv -f "${AGENT_PATH}.tmp" "${AGENT_PATH}"'`, AGENT, 30000);
}

/* ---------- очередь на узел: конфиг и ключи по одному ---------- */
const chains = new Map();
const serial = (id, fn) => { const prev = chains.get(id) || Promise.resolve(); const p = prev.then(fn, fn); chains.set(id, p.catch(() => {})); return p; };
const configOf = (n) => JSON.stringify(V.buildConfig(nodeSettings(n), n.id, NODE_API), null, 1);
const push = (n, mode = 'config') => agent(n, mode, configOf(n));

/* ---------- установка ---------- */
async function setup(id, password) {
  let n = get(id);
  setState(id, 'installing');
  try {
    if (password) {
      // вход по паролю только чтобы положить ключ Workspace; пароль нигде не сохраняется
      const pc = await open(n, password);
      try {
        const key = sshPublicKey().replace(/'/g, '');
        await execOn(pc, `umask 077; mkdir -p ~/.ssh; touch ~/.ssh/authorized_keys; grep -qxF '${key}' ~/.ssh/authorized_keys || echo '${key}' >> ~/.ssh/authorized_keys`, null, 20000);
      } finally { pc.end(); }
      n = get(id);
    }
    drop(id);
    const c = await conn(n);
    await ensureAgent(n, c);
    const out = await agent(n, 'install ' + n.port, null, 600000);
    setState(id, 'installing', null, { version: (out.match(/OK (\S+)/) || [])[1] || '' });
    await serial(id, () => push(get(id)));
    setState(id, 'ready');
    db.prepare('UPDATE vpn_nodes SET seen = ? WHERE id = ?').run(Date.now(), id);
    logEvent('vpn-node-ready', { detail: n.name + ' (' + n.host + ')' });
  } catch (e) {
    setState(id, 'error', e.message);
    logEvent('vpn-node-error', { ok: false, detail: n.name + ': ' + e.message });
  }
}

const hostRe = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
function clean(b, old = {}) {
  const out = {};
  if (b.name !== undefined || !old.id) { out.name = String(b.name || '').trim().slice(0, 40); if (!out.name) fail(400, 'Назови узел: «Германия», «Амстердам»…'); }
  if (!old.id) {
    out.host = String(b.host || '').trim().toLowerCase();
    if (!hostRe.test(out.host) && !/^[0-9a-f:]+$/i.test(out.host)) fail(400, 'Адрес — IP или домен сервера');
    out.ssh_port = +(b.sshPort || 22);
    if (!Number.isInteger(out.ssh_port) || out.ssh_port < 1 || out.ssh_port > 65535) fail(400, 'Порт SSH — число');
    out.ssh_user = String(b.user || 'root').trim();
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(out.ssh_user)) fail(400, 'Пользователь SSH');
  }
  if (b.port !== undefined || !old.id) { out.port = +(b.port || 8443); if (!Number.isInteger(out.port) || out.port < 1024 || out.port > 65535 || out.port === out.ssh_port || out.port === old.ssh_port) fail(400, 'Порт VPN — от 1024 до 65535, не порт SSH'); }
  if (b.sni !== undefined || !old.id) { out.sni = String(b.sni || V.settings().sni).trim().toLowerCase(); if (!hostRe.test(out.sni) || !out.sni.includes('.')) fail(400, 'Маскировка — домен, например www.microsoft.com'); }
  if (b.target !== undefined) { out.target = String(b.target || '').trim(); if (out.target && !/^[\w.-]+:\d{1,5}$/.test(out.target)) fail(400, 'Цель — хост:порт'); }
  if (b.enabled !== undefined) out.enabled = b.enabled ? 1 : 0;
  return out;
}
export async function add(b, meta = {}) {
  if (all().length >= 30) fail(400, 'Не больше 30 узлов');
  const c = clean(b);
  if (all().some((n) => n.host === c.host)) fail(409, 'Этот сервер уже добавлен');
  const j = crypto.generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' });
  const id = Number(db.prepare(`INSERT INTO vpn_nodes (name, host, ssh_port, ssh_user, port, sni, target, private_key, public_key, short_id, created)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.name, c.host, c.ssh_port, c.ssh_user, c.port, c.sni, c.target || '', j.d, j.x, crypto.randomBytes(8).toString('hex'), Date.now()).lastInsertRowid);
  // сразу проверяем вход (ошибку пароля покажем в окне), а установку ведём в фоне — она до пары минут
  const password = b.password ? String(b.password) : '';
  try { const t = await open(get(id), password || undefined); t.end(); }
  catch (e) { db.prepare('DELETE FROM vpn_nodes WHERE id = ?').run(id); throw e; }
  logEvent('vpn-node-add', { ...meta, detail: c.name + ' (' + c.host + ')' });
  setState(id, 'installing');
  setup(id, password);
  return get(id);
}
export async function reinstall(id, b = {}, meta = {}) {
  const n = get(id);
  if (n.state === 'installing') fail(409, 'Узел уже ставится');
  logEvent('vpn-node-reinstall', { ...meta, detail: n.name });
  setState(n.id, 'installing');
  setup(n.id, b.password ? String(b.password) : '');
  return get(n.id);
}
export async function update(id, b, meta = {}) {
  const n = get(id);
  const c = clean(b, n);
  const sets = Object.keys(c);
  if (sets.length) db.prepare('UPDATE vpn_nodes SET ' + sets.map((k) => k + ' = ?').join(', ') + ' WHERE id = ?').run(...sets.map((k) => c[k]), n.id);
  const now = get(n.id);
  if (now.state === 'ready') {
    await serial(n.id, async () => {
      if (c.port !== undefined && c.port !== n.port) await agent(now, 'open ' + now.port);
      await push(now);
    });
  }
  logEvent('vpn-node-update', { ...meta, detail: now.name });
  return get(n.id);
}
export function forgetHostKey(id) { const n = get(id); drop(n.id); db.prepare('UPDATE vpn_nodes SET hostkey = NULL WHERE id = ?').run(n.id); return get(n.id); }
export async function remove(id, wipe, meta = {}) {
  const n = get(id);
  if (wipe) {
    try { await serial(n.id, () => agent(n, 'uninstall', null, 60000)); }
    catch (e) { fail(502, 'Не получилось убрать Xray с узла: ' + e.message + '. Можно удалить узел без очистки сервера.'); }
  }
  drop(n.id);
  db.prepare('DELETE FROM vpn_nodes WHERE id = ?').run(n.id);
  logEvent('vpn-node-delete', { ...meta, detail: n.name + (wipe ? ', Xray удалён с сервера' : '') });
}

/** правила поменялись — новый конфиг на все живые узлы */
export async function pushAll() {
  await Promise.allSettled(live().map((n) => serial(n.id, () => push(get(n.id))).catch((e) => db.prepare('UPDATE vpn_nodes SET error = ? WHERE id = ?').run('Не применились правила: ' + e.message, n.id))));
}
/** подбор маскировки — проверка с самого узла (openssl на нём): ответ строками «хост протокол alpn код_проверки мс» */
export async function sniCheck(id, hosts) {
  const n = get(id);
  if (n.state !== 'ready') fail(409, 'Узел ещё не готов');
  const list = V.cleanHosts(hosts);
  const out = await serial(n.id, () => agent(n, 'tlscheck ' + list.join(' '), null, 120000));
  const res = [];
  for (const line of out.split('\n')) {
    const [host, proto, alpn, verify, ms] = line.trim().split(/\s+/);
    if (!host || !list.includes(host)) continue;
    const ok = proto !== 'none';
    res.push(ok ? { host, ok, ms: +ms, tls13: proto === 'TLSv1.3', h2: alpn === 'h2', cert: verify === '0' } : { host, ok, error: 'не ответил по TLS 1.3' });
  }
  return V.rankSni(res);
}

/* ---------- ключи устройств на лету ---------- */
const live = () => all().filter((n) => n.state === 'ready' && n.enabled);
/** не вышло на лету — полный конфиг (перезапуск Xray на узле); и это не вышло — узел в ошибку до следующей синхронизации */
const onNode = (n, fn) => serial(n.id, async () => {
  try { await fn(); await push(get(n.id), 'save'); }
  catch (e) { try { await push(get(n.id)); } catch (e2) { db.prepare('UPDATE vpn_nodes SET error = ? WHERE id = ?').run('Не применились ключи: ' + e2.message, n.id); } }
});
export async function hotAdd(d) {
  if (!V.usable(d)) return;
  await Promise.allSettled(live().filter((n) => V.allowedOn(d, n.id)).map((n) => onNode(n, () => agent(n, 'adu', JSON.stringify({ inbounds: [V.inbound(nodeSettings(n), [V.client(d)])] })))));
}
export async function hotRemove(id) {
  await Promise.allSettled(live().map((n) => onNode(n, () => agent(n, 'rmu d' + id))));
}

/* ---------- опрос: трафик (со сбросом), нагрузка, память ---------- */
let ticking = false;
export async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    await Promise.allSettled(all().filter((n) => n.state === 'ready').map(async (n) => {
      try {
        const out = await serial(n.id, () => agent(n, 'stats', null, 20000));
        const [stats, load, mem, up, cpus] = out.split(/^---$/m).map((x) => x.trim());
        let j = {}; try { j = JSON.parse(stats || '{}'); } catch { /* */ }
        const add = V.parseStats(j);
        V.addStats(add, n.id);
        let u = 0, dn = 0; for (const a of add.values()) { u += a.up; dn += a.down; }
        const [l1, l5] = (load || '').split(/\s+/).map(Number);
        const [mt, ma] = (mem || '').split(/\s+/).map(Number);
        const health = { load1: l1 || 0, load5: l5 || 0, cpus: +cpus || 1, memTotal: mt || 0, memAvail: ma || 0, uptime: +up || 0 };
        db.prepare('UPDATE vpn_nodes SET up = up + ?, down = down + ?, health = ?, seen = ?, error = NULL WHERE id = ?').run(u, dn, JSON.stringify(health), Date.now(), n.id);
      } catch (e) {
        db.prepare('UPDATE vpn_nodes SET error = ? WHERE id = ?').run('Не отвечает: ' + e.message, n.id);
      }
    }));
  } finally { ticking = false; }
}
/** при запуске Workspace: привести узлы к текущим устройствам (Xray перезапустится, только если конфиг поменялся) */
export function startNodes() {
  for (const n of all()) {
    if (n.state === 'installing') { setState(n.id, 'error', 'Установка прервалась (Workspace перезапускался) — нажми «Переустановить»'); continue; }
    if (n.state === 'ready') serial(n.id, () => push(n)).catch((e) => db.prepare('UPDATE vpn_nodes SET error = ? WHERE id = ?').run('Не отвечает: ' + e.message, n.id));
  }
}
