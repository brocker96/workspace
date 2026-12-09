// Мониторинг: метрики сервера, проверки (сайты, порты, сервисы, heartbeat), инциденты,
// SSH-входы и подбор паролей, обновления, вечерняя сводка. Оповещения — в Telegram.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, getSetting, setSetting } from './db.js';
import { notify, tg, telegramReady } from './telegram.js';
import { config } from './config.js';
import { fail } from './http.js';
import * as sys from './system.js';

const MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
const esc = tg.esc;

/* ================= настройки ================= */
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const DEFAULTS = {
  rules: {
    cpu: { on: true, limit: 90, minutes: 5 },
    mem: { on: true, limit: 90, minutes: 5 },
    swap: { on: false, limit: 50, minutes: 10 },
    disk: { on: true, limit: 85 },
    forecast: { on: true, days: 7 },
  },
  ssh: { logins: true, brute: true, limit: 30 },
  ssl: { days: 14 },
  updates: { on: true },
  quiet: { on: false, from: '23:00', to: '08:00', loudCritical: true },
  summary: { on: true, at: '21:00' },
  tz: LOCAL_TZ,
};
function merge(d, v) {
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const o = {};
    for (const k of Object.keys(d)) o[k] = merge(d[k], v && typeof v === 'object' ? v[k] : undefined);
    return o;
  }
  return v !== undefined && v !== null && typeof v === typeof d ? v : d;
}
export const getMonitorSettings = () => merge(DEFAULTS, getSetting('monitor', {}));
const clamp = (x, a, b) => Math.min(b, Math.max(a, Math.round(+x || 0)));
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export function setMonitorSettings(patch) {
  const s = merge(getMonitorSettings(), patch || {});
  const r = s.rules;
  r.cpu.limit = clamp(r.cpu.limit, 10, 100); r.cpu.minutes = clamp(r.cpu.minutes, 1, 15);
  r.mem.limit = clamp(r.mem.limit, 10, 100); r.mem.minutes = clamp(r.mem.minutes, 1, 15);
  r.swap.limit = clamp(r.swap.limit, 5, 100); r.swap.minutes = clamp(r.swap.minutes, 1, 15);
  r.disk.limit = clamp(r.disk.limit, 10, 99); r.forecast.days = clamp(r.forecast.days, 1, 90);
  s.ssh.limit = clamp(s.ssh.limit, 3, 10000);
  s.ssl.days = clamp(s.ssl.days, 1, 60);
  if (!HM.test(s.quiet.from) || !HM.test(s.quiet.to) || !HM.test(s.summary.at)) fail(400, 'Время — в формате ЧЧ:ММ');
  try { new Intl.DateTimeFormat('ru', { timeZone: s.tz }); } catch { fail(400, 'Неизвестный часовой пояс'); }
  setSetting('monitor', s);
  return s;
}

/* ================= время ================= */
function localParts(ts, tz) {
  const o = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ts)).forEach((p) => { o[p.type] = p.value; });
  return { date: o.year + '-' + o.month + '-' + o.day, hm: o.hour + ':' + o.minute, min: +o.hour * 60 + +o.minute };
}
const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
export function inQuiet(s = getMonitorSettings(), ts = Date.now()) {
  if (!s.quiet.on) return false;
  const m = localParts(ts, s.tz).min, a = toMin(s.quiet.from), b = toMin(s.quiet.to);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}
const fmtWhen = (ts, tz) => new Date(ts).toLocaleString('ru-RU', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function dur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + ' с';
  const m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return d + ' д ' + (h % 24) + ' ч';
  if (h) return h + ' ч ' + (m % 60) + ' мин';
  return m + ' мин';
}
const bytes = (n) => { const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 1 : 0) : Math.round(n)) + ' ' + u[i]; };
const pct = (x) => Math.round(x * 100) + '%';

/* ================= заглушки ================= */
const checkKey = (key) => { const m = /^(?:check|ssl|svc):(\d+)$/.exec(key || ''); return m ? +m[1] : null; };
export function mute(key, minutes) {
  const until = minutes > 0 ? Date.now() + minutes * MIN : 0;
  const id = checkKey(key);
  if (id) db.prepare('UPDATE checks SET muted_until = ? WHERE id = ?').run(until, id);
  else {
    const mm = getSetting('monitor.mutes', {});
    if (until) mm[key] = until; else delete mm[key];
    setSetting('monitor.mutes', mm);
  }
  return until;
}
export function isMuted(key) {
  const id = checkKey(key);
  if (id) { const c = db.prepare('SELECT muted_until FROM checks WHERE id = ?').get(id); return !!c && c.muted_until > Date.now(); }
  return (getSetting('monitor.mutes', {})[key] || 0) > Date.now();
}
export function mutes() {
  const now = Date.now();
  const list = Object.entries(getSetting('monitor.mutes', {})).filter(([, u]) => u > now).map(([key, until]) => ({ key, until, name: KEY_NAMES[key] || key }));
  db.prepare('SELECT id, name, muted_until FROM checks WHERE muted_until > ?').all(now).forEach((c) => list.push({ key: 'check:' + c.id, until: c.muted_until, name: c.name }));
  return list;
}
const KEY_NAMES = { 'sys:cpu': 'Процессор', 'sys:mem': 'Память', 'sys:swap': 'Swap', 'sys:disk': 'Диск', 'sys:forecast': 'Прогноз диска', 'sys:updates': 'Обновления', 'sys:reboot': 'Перезагрузка', 'ssh:login': 'SSH-входы', 'ssh:brute': 'Подбор SSH' };

/* ================= инциденты и доставка ================= */
const ICON = { crit: '🔴', warn: '🟠', info: '🔵', ok: '🟢' };
const appUrl = (hash = '') => (config.domain ? 'https://' + config.domain + '/' + hash : null);

export function alertButtons(key, checkId) {
  if (!key) return undefined;
  const rows = [[{ text: '🔕 1 ч', data: 'm:60:' + key }, { text: '🔕 24 ч', data: 'm:1440:' + key }]];
  const c = checkId ? db.prepare('SELECT id, kind FROM checks WHERE id = ?').get(checkId) : null;
  if (c && c.kind !== 'heartbeat') rows[0].push({ text: '🔄 Проверить', data: 'r:' + c.id });
  if (c && c.kind === 'service') rows.push([{ text: '♻️ Перезапустить', data: 'rs:' + c.id }, { text: '📜 Логи', data: 'lg:' + c.id }]);
  if (key.startsWith('sys:cpu') || key.startsWith('sys:mem')) rows[0].push({ text: '📊 Процессы', data: 'top' });
  const u = appUrl('#/m/monitor');
  if (u) rows.push([{ text: 'Открыть Workspace', url: u }]);
  return rows;
}
function deliver(level, title, text, { key, checkId, buttons, loud = false } = {}) {
  if (key && isMuted(key)) return;
  const s = getMonitorSettings();
  const quiet = inQuiet(s) && !(level === 'crit' && s.quiet.loudCritical);
  const silent = quiet || (!loud && (level === 'info' || level === 'ok'));
  const msg = ICON[level] + ' <b>' + esc(title) + '</b>' + (text ? '\n' + esc(text) : '');
  const srv = key && key.startsWith('server:');
  notify(msg, { buttons: buttons !== undefined ? buttons : alertButtons(key, checkId), silent, mod: srv ? 'servers' : 'monitor', level, url: srv ? '#/m/servers' : '#/m/monitor' }).catch(() => {});
}
const openAlert = (key) => db.prepare('SELECT id, ts, level FROM alerts WHERE key = ? AND resolved IS NULL').get(key);
/** Открыть инцидент (если по этому ключу уже открыт — молчим). */
export function raise(key, level, title, text, { checkId = null, buttons, loud } = {}) {
  if (openAlert(key)) return false;
  db.prepare('INSERT INTO alerts (key, level, title, text, check_id, ts) VALUES (?, ?, ?, ?, ?, ?)').run(key, level, title, text || null, checkId, Date.now());
  deliver(level, title, text, { key, checkId, buttons, loud });
  return true;
}
/** Закрыть инцидент. title — что написать в Telegram (без title — молча). */
export function resolve(key, title, text) {
  const a = openAlert(key);
  if (!a) return false;
  db.prepare('UPDATE alerts SET resolved = ? WHERE id = ?').run(Date.now(), a.id);
  if (title) deliver('ok', title, (text ? text + '\n' : '') + 'Длилось: ' + dur(Date.now() - a.ts), { key, buttons: null, loud: a.level === 'crit' });
  return true;
}
/** Разовое событие — сразу закрытое. */
export function event(key, level, title, text, opts = {}) {
  const now = Date.now();
  db.prepare('INSERT INTO alerts (key, level, title, text, check_id, ts, resolved) VALUES (?, ?, ?, ?, ?, ?, ?)').run(key, level, title, text || null, opts.checkId || null, now, now);
  deliver(level, title, text, { key, ...opts });
}
export function listAlerts(limit = 100) {
  const open = db.prepare('SELECT * FROM alerts WHERE resolved IS NULL ORDER BY ts DESC').all();
  const recent = db.prepare('SELECT * FROM alerts WHERE resolved IS NOT NULL ORDER BY ts DESC LIMIT ?').all(limit);
  return { open, recent };
}

/* ================= проверки ================= */
const KIND_TITLE = { http: 'Сайт', tcp: 'Порт', service: 'Сервис', heartbeat: 'Heartbeat' };
const DOWN_TITLE = { http: 'Сайт недоступен', tcp: 'Порт не отвечает', service: 'Сервис не работает', heartbeat: 'Нет сигнала' };
const parse = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const rowToCheck = (r) => r && { ...r, cfg: parse(r.cfg), meta: parse(r.meta), enabled: !!r.enabled };
export const getCheck = (id) => rowToCheck(db.prepare('SELECT * FROM checks WHERE id = ?').get(id));

function parseHostPort(t) {
  const m = /^\[([0-9a-f:.]+)\]:(\d+)$/i.exec(t) || /^([^\s:/]+):(\d+)$/.exec(t);
  if (!m) return null;
  const port = +m[2];
  return port >= 1 && port <= 65535 ? { host: m[1], port } : null;
}
export function validateCheck(b, old) {
  const kind = old ? old.kind : b.kind;
  if (!KIND_TITLE[kind]) fail(400, 'Неизвестный тип проверки');
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) fail(400, 'Дай проверке имя');
  const cfg = {};
  let target = String(b.target || '').trim();
  let interval = clamp(b.interval || 60, 30, 3600);
  if (kind === 'http') {
    let u;
    try { u = new URL(target); } catch { fail(400, 'Нужен адрес вида https://example.com'); }
    if (!/^https?:$/.test(u.protocol)) fail(400, 'Адрес должен начинаться с http:// или https://');
    target = u.toString();
    cfg.method = b.cfg && b.cfg.method === 'HEAD' ? 'HEAD' : 'GET';
    const ex = String((b.cfg && b.cfg.expect) || '').trim();
    if (ex && !/^[1-5]\d\d$/.test(ex)) fail(400, 'Ожидаемый код — три цифры, например 200');
    cfg.expect = ex;
    cfg.keyword = String((b.cfg && b.cfg.keyword) || '').slice(0, 120);
    if (cfg.keyword && cfg.method === 'HEAD') fail(400, 'Для поиска слова нужен метод GET');
    cfg.timeout = clamp((b.cfg && b.cfg.timeout) || 10, 2, 30);
    cfg.retries = clamp((b.cfg && b.cfg.retries) || 2, 1, 5);
    cfg.ssl = u.protocol === 'https:' && !(b.cfg && b.cfg.ssl === false);
  } else if (kind === 'tcp') {
    if (!parseHostPort(target)) fail(400, 'Нужно хост:порт, например db.example.com:5432');
    cfg.timeout = clamp((b.cfg && b.cfg.timeout) || 5, 1, 30);
    cfg.retries = clamp((b.cfg && b.cfg.retries) || 2, 1, 5);
  } else if (kind === 'service') {
    if (!/^[A-Za-z0-9][\w@.:-]{0,120}$/.test(target)) fail(400, 'Имя юнита systemd, например nginx или docker.service');
  } else if (kind === 'heartbeat') {
    target = old ? old.target : crypto.randomBytes(15).toString('base64url');
    interval = clamp(b.interval || 3600, 60, 7 * 86400);
    cfg.grace = clamp((b.cfg && b.cfg.grace) || Math.max(60, Math.round(interval * 0.1)), 30, 86400);
  }
  return { kind, name, target, cfg, interval };
}
export function createCheck(b) {
  const v = validateCheck(b);
  if (db.prepare('SELECT COUNT(*) n FROM checks').get().n >= 200) fail(400, 'Слишком много проверок');
  const now = Date.now();
  const r = db.prepare('INSERT INTO checks (kind, name, target, cfg, interval, created, next_ts, since) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(v.kind, v.name, v.target, JSON.stringify(v.cfg), v.interval, now, now, now);
  const id = Number(r.lastInsertRowid);
  if (v.kind !== 'heartbeat') runCheck(id).catch(() => {});
  return getCheck(id);
}
export function updateCheck(id, b) {
  const old = getCheck(id);
  if (!old) fail(404, 'Проверка не найдена');
  const v = validateCheck(b, old);
  const enabled = b.enabled === undefined ? old.enabled : !!b.enabled;
  db.prepare('UPDATE checks SET name = ?, target = ?, cfg = ?, interval = ?, enabled = ?, next_ts = ?, ssl_ts = CASE WHEN target = ? THEN ssl_ts ELSE NULL END WHERE id = ?')
    .run(v.name, v.target, JSON.stringify(v.cfg), v.interval, enabled ? 1 : 0, Date.now(), v.target, id);
  if (!enabled) closeCheckAlerts(id);
  return getCheck(id);
}
function closeCheckAlerts(id) {
  db.prepare("UPDATE alerts SET resolved = ? WHERE resolved IS NULL AND key IN (?, ?, ?)").run(Date.now(), 'check:' + id, 'ssl:' + id, 'svc:' + id);
}
export function deleteCheck(id) {
  closeCheckAlerts(id);
  db.prepare('DELETE FROM checks WHERE id = ?').run(id);
}

function humanError(e) {
  const c = (e && e.cause && e.cause.code) || (e && e.code) || '';
  const map = {
    ENOTFOUND: 'Домен не найден (DNS)', EAI_AGAIN: 'DNS не ответил', ECONNREFUSED: 'Соединение отклонено', ECONNRESET: 'Соединение сброшено',
    EHOSTUNREACH: 'Хост недоступен', ENETUNREACH: 'Сеть недоступна', ETIMEDOUT: 'Таймаут соединения',
    CERT_HAS_EXPIRED: 'SSL-сертификат истёк', DEPTH_ZERO_SELF_SIGNED_CERT: 'Самоподписанный сертификат', ERR_TLS_CERT_ALTNAME_INVALID: 'Сертификат не для этого домена',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Не удалось проверить сертификат', SELF_SIGNED_CERT_IN_CHAIN: 'Самоподписанный сертификат в цепочке',
  };
  if (map[c]) return map[c];
  if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'Не ответил вовремя';
  return String((e && e.cause && e.cause.message) || (e && e.message) || e).slice(0, 200);
}
function run(cmd, args, timeout = 15000) {
  return new Promise((res, rej) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 << 20, env: { ...process.env, SYSTEMD_PAGER: '', LANG: 'C.UTF-8' } }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') return rej(new Error(cmd + ' недоступен на этом сервере'));
      if (err && !stdout) return rej(new Error((stderr || err.message).trim().split('\n')[0]));
      res({ stdout: String(stdout), stderr: String(stderr), code: err ? err.code : 0 });
    });
  });
}
async function readLimited(res, limit) {
  const reader = res.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length;
    if (size >= limit) { reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}
function sslExpiry(host, port) {
  return new Promise((res, rej) => {
    const s = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 10000 }, () => {
      const c = s.getPeerCertificate();
      s.end();
      c && c.valid_to ? res(Date.parse(c.valid_to)) : rej(new Error('Нет сертификата'));
    });
    s.on('timeout', () => { s.destroy(); rej(new Error('Таймаут TLS')); });
    s.on('error', rej);
  });
}

async function probe(c) {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    if (c.kind === 'http') {
      const r = await fetch(c.target, { method: c.cfg.method || 'GET', redirect: 'follow', signal: AbortSignal.timeout(c.cfg.timeout * 1000), headers: { 'user-agent': 'Workspace-Monitor/1.0', 'cache-control': 'no-cache' } });
      const took = ms();
      const okCode = c.cfg.expect ? String(r.status) === c.cfg.expect : r.status < 400;
      if (!okCode) { r.body && r.body.cancel().catch(() => {}); return { ok: false, ms: took, error: 'Ответ HTTP ' + r.status + (c.cfg.expect ? ', ждали ' + c.cfg.expect : '') }; }
      if (c.cfg.keyword) {
        const body = await readLimited(r, 2 << 20);
        if (!body.includes(c.cfg.keyword)) return { ok: false, ms: took, error: 'На странице нет «' + c.cfg.keyword + '»' };
      } else if (r.body) r.body.cancel().catch(() => {});
      return { ok: true, ms: took };
    }
    if (c.kind === 'tcp') {
      const { host, port } = parseHostPort(c.target);
      await new Promise((res, rej) => {
        const s = net.connect({ host, port });
        s.setTimeout(c.cfg.timeout * 1000);
        s.once('connect', () => { s.destroy(); res(); });
        s.once('timeout', () => { s.destroy(); rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); });
        s.once('error', rej);
      });
      return { ok: true, ms: ms() };
    }
    if (c.kind === 'service') {
      const { stdout } = await run('systemctl', ['show', c.target, '-p', 'ActiveState,SubState,NRestarts,LoadState,Result', '--no-pager']);
      const p = {};
      stdout.split('\n').forEach((l) => { const i = l.indexOf('='); if (i > 0) p[l.slice(0, i)] = l.slice(i + 1); });
      if (p.LoadState === 'not-found') return { ok: false, ms: ms(), error: 'Юнит не найден' };
      const ok = p.ActiveState === 'active';
      return { ok, ms: ms(), error: ok ? null : 'Состояние: ' + (p.ActiveState || '?') + (p.SubState ? ' (' + p.SubState + ')' : '') + (p.Result && p.Result !== 'success' ? ', ' + p.Result : ''), restarts: +p.NRestarts || 0, sub: p.SubState };
    }
  } catch (e) { return { ok: false, ms: ms(), error: humanError(e) }; }
  return { ok: false, ms: 0, error: 'Неизвестный тип' };
}

function applyResult(c, res) {
  const now = Date.now();
  db.prepare('INSERT INTO check_results (check_id, ts, ok, ms) VALUES (?, ?, ?, ?)').run(c.id, now, res.ok ? 1 : 0, res.ms == null ? null : res.ms);
  const need = c.kind === 'http' || c.kind === 'tcp' ? c.cfg.retries || 2 : 1;
  const fails = res.ok ? 0 : c.fails + 1;
  let state = c.state, since = c.since;
  const key = 'check:' + c.id;
  if (res.ok && state !== 'up') {
    if (state === 'down') resolve(key, c.name + ' — снова в строю', KIND_TITLE[c.kind] + ' · ' + displayTarget(c));
    state = 'up'; since = now;
  } else if (!res.ok && fails >= need && state !== 'down') {
    state = 'down'; since = now;
    raise(key, 'crit', DOWN_TITLE[c.kind] + ': ' + c.name, displayTarget(c) + '\n' + (res.error || ''), { checkId: c.id });
  }
  const meta = c.meta;
  if (c.kind === 'service' && res.restarts != null) {
    meta.nr = (meta.nr || []).filter((x) => now - x[0] < 20 * MIN).concat([[now, res.restarts]]);
    const first = meta.nr[0];
    if (first && res.restarts - first[1] >= 3) raise('svc:' + c.id, 'warn', c.name + ' перезапускается по кругу', 'Перезапусков за ' + dur(now - first[0]) + ': ' + (res.restarts - first[1]), { checkId: c.id });
    else if (first && now - first[0] >= 15 * MIN && res.restarts === first[1]) resolve('svc:' + c.id);
  }
  const retry = !res.ok && fails < need ? Math.min(c.interval, 20) : c.interval;
  db.prepare('UPDATE checks SET state = ?, since = ?, fails = ?, last_ts = ?, last_ms = ?, last_error = ?, next_ts = ?, meta = ? WHERE id = ?')
    .run(state, since, fails, now, res.ms == null ? null : res.ms, res.ok ? null : res.error || null, now + retry * 1000, JSON.stringify(meta), c.id);
}
const displayTarget = (c) => (c.kind === 'heartbeat' ? 'каждые ' + dur(c.interval * 1000) : c.kind === 'service' ? c.target : c.target.replace(/\/$/, ''));

async function checkSsl(c) {
  if (c.kind !== 'http' || !c.cfg.ssl) return;
  if (c.ssl_ts && Date.now() - c.ssl_ts < 6 * HOUR) return;
  const u = new URL(c.target);
  let exp = null;
  try { exp = await sslExpiry(u.hostname, +u.port || 443); } catch { /* сайт лежит — об этом скажет основная проверка */ }
  db.prepare('UPDATE checks SET ssl_expires = ?, ssl_ts = ? WHERE id = ?').run(exp, Date.now(), c.id);
  if (!exp) return;
  const days = Math.floor((exp - Date.now()) / DAY);
  const lim = getMonitorSettings().ssl.days;
  if (days <= lim) raise('ssl:' + c.id, days <= 3 ? 'crit' : 'warn', 'SSL истекает через ' + Math.max(0, days) + ' дн.: ' + c.name, u.hostname + ' — до ' + new Date(exp).toLocaleDateString('ru-RU'), { checkId: c.id });
  else resolve('ssl:' + c.id, 'SSL обновлён: ' + c.name, u.hostname + ' — до ' + new Date(exp).toLocaleDateString('ru-RU'));
}

const running = new Set();
export async function runCheck(id) {
  if (running.has(id)) return getCheck(id);
  const c = getCheck(id);
  if (!c || c.kind === 'heartbeat') return c;
  running.add(id);
  try {
    const res = await probe(c);
    applyResult(getCheck(id) || c, res);
    await checkSsl(getCheck(id) || c);
  } finally { running.delete(id); }
  return getCheck(id);
}

/** Сигнал heartbeat: /hb/<токен> */
export function heartbeat(token) {
  const r = db.prepare("SELECT id FROM checks WHERE kind = 'heartbeat' AND target = ?").get(String(token));
  if (!r) return false;
  const c = getCheck(r.id);
  if (!c.enabled) return true;
  applyResult(c, { ok: true, ms: null });
  return true;
}
function heartbeatTick() {
  const now = Date.now();
  for (const r of db.prepare("SELECT * FROM checks WHERE kind = 'heartbeat' AND enabled = 1 AND state != 'down'").all()) {
    const c = rowToCheck(r);
    const last = c.last_ts || c.created;
    if (now - last > (c.interval + c.cfg.grace) * 1000) {
      applyResult(c, { ok: false, ms: null, error: c.last_ts ? 'Последний сигнал ' + dur(now - c.last_ts) + ' назад' : 'Ни одного сигнала с момента создания' });
    }
  }
}
async function checksTick() {
  heartbeatTick();
  const due = db.prepare("SELECT id FROM checks WHERE enabled = 1 AND kind != 'heartbeat' AND next_ts <= ? ORDER BY next_ts LIMIT 20").all(Date.now());
  for (const { id } of due) {
    if (running.size >= 6) break;
    runCheck(id).catch((e) => console.error('check', id, e));
  }
}

export function listChecks() {
  const now = Date.now();
  const stats = new Map();
  db.prepare('SELECT check_id, AVG(ok) up, AVG(ms) ms, COUNT(*) n FROM check_results WHERE ts >= ? GROUP BY check_id').all(now - DAY)
    .forEach((r) => stats.set(r.check_id, { up24: r.up, ms24: r.ms, n24: r.n }));
  db.prepare('SELECT check_id, AVG(ok) up FROM check_results WHERE ts >= ? GROUP BY check_id').all(now - 30 * DAY)
    .forEach((r) => Object.assign(stats.get(r.check_id) || (stats.set(r.check_id, {}), stats.get(r.check_id)), { up30: r.up }));
  const recentQ = db.prepare('SELECT ts, ok, ms FROM check_results WHERE check_id = ? ORDER BY ts DESC LIMIT 45');
  return db.prepare('SELECT * FROM checks ORDER BY created').all().map((r) => {
    const c = rowToCheck(r);
    const st = stats.get(c.id) || {};
    return {
      id: c.id, kind: c.kind, name: c.name, target: c.target, cfg: c.cfg, interval: c.interval, enabled: c.enabled,
      state: c.enabled ? c.state : 'paused', since: c.since, lastTs: c.last_ts, lastMs: c.last_ms, lastError: c.last_error,
      mutedUntil: c.muted_until > now ? c.muted_until : 0, sslExpires: c.ssl_expires,
      hbUrl: c.kind === 'heartbeat' ? heartbeatUrl(c.target) : null,
      up24: st.up24 == null ? null : +st.up24.toFixed(4), up30: st.up30 == null ? null : +st.up30.toFixed(4), ms24: st.ms24 == null ? null : Math.round(st.ms24),
      recent: recentQ.all(c.id).reverse().map((x) => [x.ts, x.ok, x.ms]),
    };
  });
}
export const heartbeatUrl = (token) => (config.domain ? 'https://' + config.domain : 'http://' + config.host + ':' + config.port) + '/hb/' + token;

/* ================= метрики и системные правила ================= */
function writeMetrics() {
  const r = sys.recent(MIN);
  if (!r) return;
  const d = sys.disk('/') || {};
  const ts = Math.floor(Date.now() / MIN) * MIN;
  db.prepare('INSERT OR REPLACE INTO metrics (ts, cpu, mem, swap, load, disk_used, disk_total, rx, tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ts, +r.cpu.toFixed(4), +r.mem.toFixed(4), +r.swap.toFixed(4), +r.load.toFixed(2), d.used || null, d.total || null, Math.round(r.rx), Math.round(r.tx));
}
const RANGES = { '1h': [HOUR, MIN], '24h': [DAY, 5 * MIN], '7d': [7 * DAY, 30 * MIN], '30d': [30 * DAY, 2 * HOUR] };
export function series(range) {
  const [span, bucket] = RANGES[range] || RANGES['24h'];
  return db.prepare(`SELECT CAST(ts / ? AS INTEGER) * ? AS t, AVG(cpu) cpu, MAX(cpu) cpuMax, AVG(mem) mem, AVG(swap) swap, AVG(load) load,
      MAX(disk_used) disk, MAX(disk_total) diskTotal, AVG(rx) rx, AVG(tx) tx
    FROM metrics WHERE ts >= ? GROUP BY CAST(ts / ? AS INTEGER) ORDER BY t`).all(bucket, bucket, Date.now() - span, bucket)
    .map((x) => [x.t, +(+x.cpu).toFixed(4), +(+x.cpuMax).toFixed(4), +(+x.mem).toFixed(4), +(+x.swap).toFixed(4), +(+x.load).toFixed(2), x.disk, x.diskTotal, Math.round(x.rx), Math.round(x.tx)]);
}
/** Прогноз диска: линейная регрессия по последним 7 дням (нужно ≥ 6 ч данных). */
export function forecast() {
  const pts = db.prepare('SELECT ts, disk_used u FROM metrics WHERE ts >= ? AND disk_used IS NOT NULL ORDER BY ts').all(Date.now() - 7 * DAY);
  const d = sys.disk('/');
  if (!d || pts.length < 30 || pts[pts.length - 1].ts - pts[0].ts < 6 * HOUR) return { ready: false };
  const n = pts.length, mx = pts.reduce((a, p) => a + p.ts, 0) / n, my = pts.reduce((a, p) => a + p.u, 0) / n;
  let num = 0, den = 0;
  for (const p of pts) { num += (p.ts - mx) * (p.u - my); den += (p.ts - mx) ** 2; }
  const perDay = den ? (num / den) * DAY : 0;
  return { ready: true, perDay: Math.round(perDay), daysLeft: perDay > 0 ? +(d.free / perDay).toFixed(1) : null };
}
const procLine = (p, k) => p.name + ' — ' + (k === 'cpu' ? Math.round(p.cpu * 100) + '% CPU' : bytes(p.rss));
async function systemRules() {
  const s = getMonitorSettings();
  for (const [k, label] of [['cpu', 'Процессор'], ['mem', 'Память'], ['swap', 'Swap']]) {
    const rule = s.rules[k], key = 'sys:' + k;
    if (!rule.on) { resolve(key); continue; }
    const r = sys.recent(rule.minutes * MIN);
    if (!r || r.span < rule.minutes * MIN * 0.8) continue;
    const v = r[k] * 100;
    if (v >= rule.limit && !openAlert(key)) {
      let top = '';
      if (k !== 'swap') { try { const p = await sys.processes(3); top = '\nБольше всех: ' + (k === 'cpu' ? p.byCpu : p.byMem).map((x) => procLine(x, k)).join(', '); } catch { /* ок */ } }
      raise(key, 'warn', label + ': ' + Math.round(v) + '% уже ' + rule.minutes + ' мин', 'Порог ' + rule.limit + '%' + top);
    } else if (v < rule.limit - 5) resolve(key, label + ' в норме', 'Сейчас ' + Math.round(v) + '%');
  }
  const d = sys.disk('/');
  if (d) {
    const p = d.used / d.total;
    if (s.rules.disk.on && p * 100 >= s.rules.disk.limit) raise('sys:disk', p >= 0.95 ? 'crit' : 'warn', 'Диск заполнен на ' + pct(p), 'Свободно ' + bytes(d.free) + ' из ' + bytes(d.total));
    else if (!s.rules.disk.on || p * 100 < s.rules.disk.limit - 2) resolve('sys:disk', s.rules.disk.on ? 'Место на диске есть' : null, 'Занято ' + pct(p));
  }
  const f = forecast();
  if (f.ready) {
    if (s.rules.forecast.on && f.daysLeft != null && f.daysLeft < s.rules.forecast.days) raise('sys:forecast', 'warn', 'Диск закончится через ~' + Math.max(1, Math.round(f.daysLeft)) + ' дн.', 'Растёт на ' + bytes(f.perDay) + ' в день');
    else if (!s.rules.forecast.on || f.daysLeft == null || f.daysLeft > s.rules.forecast.days * 1.5) resolve('sys:forecast');
  }
}
function updatesRule() {
  const s = getMonitorSettings();
  const u = sys.updatesInfo();
  if (s.updates.on && u.security > 0) raise('sys:updates', 'info', 'Обновления безопасности: ' + u.security, 'Всего доступно: ' + u.total + '\nУстановить: sudo apt update && sudo apt upgrade');
  else resolve('sys:updates', u.known && s.updates.on ? 'Обновления безопасности установлены' : null);
  if (s.updates.on && u.reboot) raise('sys:reboot', 'info', 'Серверу нужна перезагрузка', u.rebootPkgs.length ? 'После обновления: ' + u.rebootPkgs.slice(0, 6).join(', ') : '');
  else resolve('sys:reboot', s.updates.on ? 'Сервер перезагружен' : null);
  return u;
}

/* ================= SSH: входы и подбор паролей (из журнала systemd) ================= */
export const ssh = { ok: null, error: null, recentFails: [], lastBrute: 0, checked: 0 };
function dayStats() {
  const s = getMonitorSettings();
  const today = localParts(Date.now(), s.tz).date;
  let st = getSetting('monitor.day', null);
  if (!st || st.date !== today) st = { date: today, sshFails: 0, sshLogins: 0, ips: {}, logins: [] };
  return st;
}
let dayCache = null, dayDirty = false;
function stats() { if (!dayCache || dayCache.date !== localParts(Date.now(), getMonitorSettings().tz).date) dayCache = dayStats(); return dayCache; }
function saveStats() { if (dayDirty) { setSetting('monitor.day', dayCache); dayDirty = false; } }

const RE_OK = /^Accepted (\S+) for (\S+) from (\S+) port (\d+)/;
const RE_FAIL = [
  /^Failed \S+ for (?!invalid user)(\S+) from (\S+) port/,
  /^Invalid user (\S*) from (\S+) port/,
  /^Connection closed by authenticating user (\S+) (\S+) port \d+ \[preauth\]/,
];
async function sshTick() {
  const s = getMonitorSettings();
  const cursor = getSetting('monitor.sshCursor', null);
  const args = ['-t', 'sshd', '-t', 'sshd-session', '-o', 'json', '--no-pager', '-q', '--output-fields=MESSAGE'];
  if (cursor) args.push('--after-cursor=' + cursor); else args.push('--since=-2min');
  let out;
  try { out = await run('journalctl', args, 20000); }
  catch (e) { ssh.ok = false; ssh.error = e.message; return; }
  if (/not seeing messages|insufficient permissions/i.test(out.stderr)) { ssh.ok = false; ssh.error = 'Нет доступа к системному журналу — перезапусти install.sh'; return; }
  ssh.ok = true; ssh.error = null; ssh.checked = Date.now();
  let last = null;
  const st = stats();
  for (const line of out.stdout.split('\n')) {
    if (!line) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    last = e.__CURSOR || last;
    const msg = typeof e.MESSAGE === 'string' ? e.MESSAGE : '';
    const ts = Math.floor(+e.__REALTIME_TIMESTAMP / 1000) || Date.now();
    let m = RE_OK.exec(msg);
    if (m) {
      st.sshLogins++; st.logins = (st.logins || []).concat([[ts, m[2], m[3], m[1]]]).slice(-20); dayDirty = true;
      if (s.ssh.logins) event('ssh:login', 'warn', 'SSH-вход: ' + m[2], 'С адреса ' + m[3] + ' · ' + m[1] + '\nНе ты? Срочно смени ключи и пароли.', { loud: true, buttons: [[{ text: '🔕 Не сообщать 24 ч', data: 'm:1440:ssh:login' }]] });
      continue;
    }
    for (const re of RE_FAIL) {
      m = re.exec(msg);
      if (m) {
        const ip = m[2];
        st.sshFails++; st.ips[ip] = (st.ips[ip] || 0) + 1; dayDirty = true;
        ssh.recentFails.push([ts, ip, m[1]]);
        break;
      }
    }
  }
  if (last) setSetting('monitor.sshCursor', last);
  const ips = Object.entries(st.ips);
  if (ips.length > 300) st.ips = Object.fromEntries(ips.sort((a, b) => b[1] - a[1]).slice(0, 200));
  const now = Date.now();
  ssh.recentFails = ssh.recentFails.filter((x) => now - x[0] < 10 * MIN);
  if (s.ssh.brute && ssh.recentFails.length >= s.ssh.limit && now - ssh.lastBrute > HOUR) {
    ssh.lastBrute = now;
    const by = {};
    ssh.recentFails.forEach((x) => { by[x[1]] = (by[x[1]] || 0) + 1; });
    const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ip, n]) => ip + ' ×' + n).join(', ');
    event('ssh:brute', 'warn', 'Подбор пароля SSH: ' + ssh.recentFails.length + ' попыток за 10 мин', 'Больше всех: ' + top + '\nСовет: вход только по ключу и fail2ban.');
  }
  saveStats();
}
export function sshInfo() {
  const st = stats();
  return { ok: ssh.ok, error: ssh.error, checked: ssh.checked, fails10m: ssh.recentFails.length, today: { fails: st.sshFails, logins: st.sshLogins, top: Object.entries(st.ips).sort((a, b) => b[1] - a[1]).slice(0, 8), recent: (st.logins || []).slice(-8).reverse() } };
}

/* ================= обзор и сводка ================= */
export function statusSummary() {
  const rows = db.prepare('SELECT state, enabled FROM checks').all();
  const c = { total: rows.length, up: 0, down: 0, pending: 0, paused: 0 };
  rows.forEach((r) => { c[r.enabled ? r.state : 'paused']++; });
  const open = db.prepare('SELECT level, COUNT(*) n FROM alerts WHERE resolved IS NULL GROUP BY level').all();
  const alerts = { crit: 0, warn: 0, info: 0 };
  open.forEach((r) => { alerts[r.level] = r.n; });
  return { checks: c, alerts, telegram: telegramReady() };
}
let updCache = null;
export function overview(range) {
  return { series: series(range), forecast: forecast(), updates: updCache || sys.updatesInfo(), ports: sys.ports(), ssh: sshInfo(), status: statusSummary() };
}
/** другие разделы (VPN) добавляют свои строки в вечернюю сводку: () => [строки HTML] | null */
export const summaryHooks = [];
export { esc };
export function buildSummary() {
  const s = getMonitorSettings();
  const now = Date.now();
  const lines = ['📋 <b>Сводка · ' + esc(new Date().toLocaleDateString('ru-RU', { timeZone: s.tz, day: 'numeric', month: 'long' })) + '</b>', ''];
  const m = db.prepare('SELECT AVG(cpu) cpu, MAX(cpu) cpuMax, AVG(mem) mem, MAX(mem) memMax FROM metrics WHERE ts >= ?').get(now - DAY);
  const d = sys.disk('/');
  const f = forecast();
  lines.push('🖥 <b>Сервер</b>');
  if (m && m.cpu != null) lines.push('CPU: в среднем ' + pct(m.cpu) + ', пик ' + pct(m.cpuMax) + ' · память ' + pct(m.mem) + ' (пик ' + pct(m.memMax) + ')');
  if (d) lines.push('Диск: занято ' + pct(d.used / d.total) + ', свободно ' + bytes(d.free) + (f.ready && f.daysLeft != null ? ' · хватит на ~' + Math.round(f.daysLeft) + ' дн.' : ''));
  const checks = listChecks().filter((c) => c.enabled);
  if (checks.length) {
    const down = checks.filter((c) => c.state === 'down');
    const ups = checks.filter((c) => c.up24 != null);
    const avg = ups.length ? ups.reduce((a, c) => a + c.up24, 0) / ups.length : null;
    lines.push('', '🌐 <b>Проверки</b>: ' + (checks.length - down.length) + ' из ' + checks.length + ' в норме' + (avg != null ? ' · аптайм за сутки ' + (avg * 100).toFixed(avg < 0.9995 ? 2 : 1) + '%' : ''));
    down.forEach((c) => lines.push('🔴 ' + esc(c.name) + ' — не работает ' + dur(now - c.since)));
    checks.filter((c) => c.up24 != null && c.up24 < 0.999 && c.state !== 'down').forEach((c) => lines.push('🟠 ' + esc(c.name) + ' — аптайм ' + (c.up24 * 100).toFixed(2) + '%'));
  }
  for (const f of summaryHooks) { try { const l = f(); if (l && l.length) lines.push('', ...l); } catch (e) { console.error('сводка:', e.message); } }
  const inc = db.prepare("SELECT COUNT(*) n FROM alerts WHERE ts >= ? AND level != 'info' AND key NOT LIKE 'ssh:login%'").get(now - DAY).n;
  const open = db.prepare('SELECT COUNT(*) n FROM alerts WHERE resolved IS NULL').get().n;
  lines.push('', (inc ? '⚠️' : '✅') + ' Инцидентов за сутки: ' + inc + (open ? ' · открыто сейчас: ' + open : ''));
  const sh = sshInfo();
  if (sh.ok) lines.push('🔐 SSH: входов ' + sh.today.logins + ', неудачных попыток ' + sh.today.fails + (sh.today.top.length ? ' (больше всех ' + esc(sh.today.top.slice(0, 3).map(([ip, n]) => ip + ' ×' + n).join(', ')) + ')' : ''));
  const u = updCache || sys.updatesInfo();
  if (u.known && (u.security || u.total)) lines.push('📦 Обновления: ' + u.total + (u.security ? ', из них безопасности ' + u.security : ''));
  if (u.reboot) lines.push('🔁 Нужна перезагрузка сервера');
  return lines.join('\n');
}
export async function sendSummary() {
  const u = appUrl('#/m/monitor');
  return notify(buildSummary(), { app: false, silent: inQuiet(), buttons: u ? [[{ text: 'Открыть мониторинг', url: u }]] : undefined });
}
function summaryTick() {
  const s = getMonitorSettings();
  if (!s.summary.on || !telegramReady()) return;
  const p = localParts(Date.now(), s.tz);
  if (toMin(p.hm) < toMin(s.summary.at)) return;
  if (getSetting('monitor.lastSummary', '') === p.date) return;
  // не шлём сводку «задним числом», если сервер был выключен в нужную минуту больше часа
  setSetting('monitor.lastSummary', p.date);
  if (toMin(p.hm) - toMin(s.summary.at) > 60) return;
  sendSummary().catch(() => {});
}

/* ================= сервисы: перезапуск и логи ================= */
export async function serviceLogs(id, lines = 30) {
  const c = getCheck(id);
  if (!c || c.kind !== 'service') fail(404, 'Это не проверка сервиса');
  const { stdout } = await run('journalctl', ['-u', c.target, '-n', String(lines), '--no-pager', '-o', 'short-iso', '-q']);
  return stdout.trim() || '(журнал пуст или нет доступа)';
}
export async function serviceRestart(id) {
  const c = getCheck(id);
  if (!c || c.kind !== 'service') fail(404, 'Это не проверка сервиса');
  try { await run('systemctl', ['--no-ask-password', 'restart', c.target], 60000); }
  catch (e) { fail(500, 'Не удалось перезапустить: ' + e.message + '. Нужны права — перезапусти install.sh'); }
  setTimeout(() => runCheck(id).catch(() => {}), 3000);
  return true;
}

/* ================= запуск ================= */
let started = false;
export function startMonitor() {
  if (started) return;
  started = true;
  const every = (ms, fn) => setInterval(() => { Promise.resolve().then(fn).catch((e) => console.error('monitor:', e.message)); }, ms).unref();
  every(5000, checksTick);
  every(MIN, () => { writeMetrics(); return systemRules(); });
  every(MIN, summaryTick);
  every(MIN, sshTick);
  every(6 * HOUR, () => { updCache = updatesRule(); });
  every(HOUR, () => {
    const now = Date.now();
    db.prepare('DELETE FROM metrics WHERE ts < ?').run(now - 31 * DAY);
    db.prepare('DELETE FROM check_results WHERE ts < ?').run(now - 31 * DAY);
    db.prepare('DELETE FROM alerts WHERE ts < ? AND resolved IS NOT NULL').run(now - 180 * DAY);
  });
  setTimeout(() => { updCache = updatesRule(); sshTick().catch(() => {}); }, 20000).unref();
  checksTick().catch(() => {});
}
export { KIND_TITLE };
