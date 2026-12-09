// Финансы: накопления в конвертах (наличные), операции «положил / взял / переложил», цель с прогнозом и бюджетом,
// курсы к гривне (EUR, USD, RUB, KZT) — сколько накоплено в каждой валюте. Суммы хранятся в копейках (целые).
import { db, getSetting, setSetting } from './db.js';
import { fail } from './http.js';
import { today, addDays } from './todo.js';


export const CURRENCIES = ['UAH', 'EUR', 'USD', 'RUB', 'KZT'];
export const SHOW = ['EUR', 'USD', 'RUB', 'KZT'];
export const COLORS = ['graphite', 'steel', 'gold', 'emerald', 'ocean', 'violet', 'rose', 'sunset', 'steppe'];
const MAX = 1e13; // 100 млрд в копейках — защита от опечаток
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------- курсы: единиц валюты за 1 гривну ---------- */
const FX_URL = () => process.env.WS_FX_URL || 'https://open.er-api.com/v6/latest/UAH';
const NBU_URL = () => process.env.WS_FX_NBU_URL || 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json';
const FX_TTL = 6 * 3600e3;
let fxBusy = null;
export function rates() {
  const r = getSetting('fin:rates', null);
  return r && r.rates ? r : { base: 'UAH', rates: {}, ts: 0, source: '' };
}
async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Workspace/1.0' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
/** обновить курсы: open.er-api (все валюты), если не вышло — НБУ (там нет рубля) */
export async function refreshRates(force = false) {
  const cur = rates();
  if (!force && cur.ts && Date.now() - cur.ts < FX_TTL) return cur;
  if (fxBusy) return fxBusy;
  fxBusy = (async () => {
    const out = {};
    let source = '';
    try {
      const j = await fetchJson(FX_URL());
      const r = j.rates || {};
      for (const c of CURRENCIES) if (c !== 'UAH' && +r[c] > 0) out[c] = +r[c];
      source = 'open.er-api.com';
    } catch { /* пробуем НБУ */ }
    if (SHOW.some((c) => !out[c])) {
      try {
        const list = await fetchJson(NBU_URL());
        for (const x of Array.isArray(list) ? list : []) if (CURRENCIES.includes(x.cc) && x.cc !== 'UAH' && !out[x.cc] && +x.rate > 0) out[x.cc] = 1 / +x.rate;
        source = source ? source + ' + НБУ' : 'НБУ';
      } catch { /* */ }
    }
    if (!Object.keys(out).length) { if (cur.ts) return cur; fail(502, 'Не удалось получить курсы валют — попробуй позже'); }
    const next = { base: 'UAH', rates: { ...cur.rates, ...out }, ts: Date.now(), source };
    setSetting('fin:rates', next);
    return next;
  })().finally(() => { fxBusy = null; });
  return fxBusy;
}
/** перевести копейки валюты cur в копейки гривны (null — курса нет) */
export function toUah(amount, cur, r = rates().rates) {
  if (cur === 'UAH') return amount;
  return r[cur] ? Math.round(amount / r[cur]) : null;
}

/* ---------- проверка ввода ---------- */
function money(v, what = 'Сумма') {
  const n = typeof v === 'string' ? Number(v.replace(/\s/g, '').replace(',', '.')) : Number(v);
  if (!Number.isFinite(n)) fail(400, what + ': нужно число');
  const k = Math.round(n * 100);
  if (Math.abs(k) > MAX) fail(400, what + ': слишком много');
  return k;
}
const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const envRow = (id) => db.prepare('SELECT * FROM fin_envelopes WHERE id = ?').get(+id) || fail(404, 'Нет такого конверта');
const balanceOf = (id) => db.prepare('SELECT COALESCE(SUM(amount), 0) s FROM fin_ops WHERE env_id = ?').get(id).s;

/* ---------- конверты ---------- */
function envView(e, r) {
  const bal = balanceOf(e.id);
  const last = db.prepare('SELECT MAX(day) d, COUNT(*) n FROM fin_ops WHERE env_id = ?').get(e.id);
  return { id: e.id, name: e.name, color: e.color, currency: e.currency, goal: e.goal, inGoal: !!e.in_goal, note: e.note, archived: !!e.archived,
    sort: e.sort, balance: bal, uah: toUah(bal, e.currency, r), last: last.d || null, ops: last.n, created: e.created };
}
export function createEnvelope(b = {}) {
  const name = text(b.name, 40);
  if (!name) fail(400, 'Назови конверт');
  const currency = b.currency || 'UAH';
  if (!CURRENCIES.includes(currency)) fail(400, 'Валюта — одна из: ' + CURRENCIES.join(', '));
  const color = COLORS.includes(b.color) ? b.color : COLORS[db.prepare('SELECT COUNT(*) n FROM fin_envelopes').get().n % COLORS.length];
  const sort = (db.prepare('SELECT MAX(sort) m FROM fin_envelopes').get().m || 0) + 1;
  const id = db.prepare('INSERT INTO fin_envelopes (name, color, currency, goal, in_goal, note, sort, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(name, color, currency, b.goal ? Math.max(0, money(b.goal, 'Цель')) : 0, b.inGoal === false ? 0 : 1, text(b.note, 200), sort, Date.now()).lastInsertRowid;
  // то, что уже лежало в конверте, — начальный остаток: не считается в темп накопления
  if (b.start) { const a = Math.abs(money(b.start, 'Сумма')); if (a) db.prepare("INSERT INTO fin_ops (env_id, amount, note, day, kind, created) VALUES (?, ?, 'Было в конверте', ?, 'start', ?)").run(id, a, today(), Date.now()); }
  return envView(envRow(id), rates().rates);
}
export function updateEnvelope(id, b = {}) {
  const e = envRow(id), f = {};
  if (b.name !== undefined) { f.name = text(b.name, 40); if (!f.name) fail(400, 'Назови конверт'); }
  if (b.color !== undefined) { if (!COLORS.includes(b.color)) fail(400, 'Нет такого цвета'); f.color = b.color; }
  if (b.currency !== undefined && b.currency !== e.currency) {
    if (!CURRENCIES.includes(b.currency)) fail(400, 'Нет такой валюты');
    if (balanceOf(e.id) || db.prepare('SELECT 1 FROM fin_ops WHERE env_id = ?').get(e.id)) fail(409, 'Валюту можно сменить только у пустого конверта без истории');
    f.currency = b.currency;
  }
  if (b.goal !== undefined) f.goal = b.goal ? Math.max(0, money(b.goal, 'Цель')) : 0;
  if (b.inGoal !== undefined) f.in_goal = b.inGoal ? 1 : 0;
  if (b.note !== undefined) f.note = text(b.note, 200);
  if (b.archived !== undefined) f.archived = b.archived ? 1 : 0;
  if (b.sort !== undefined) f.sort = Math.round(+b.sort || 0);
  if (Object.keys(f).length) db.prepare('UPDATE fin_envelopes SET ' + Object.keys(f).map((k) => k + ' = ?').join(', ') + ' WHERE id = ?').run(...Object.values(f), e.id);
  return envView(envRow(e.id), rates().rates);
}
export function removeEnvelope(id) {
  const e = envRow(id);
  if (balanceOf(e.id)) fail(409, 'В конверте ещё есть деньги — переложи их или отправь в архив');
  db.prepare('DELETE FROM fin_envelopes WHERE id = ?').run(e.id);
  return { ok: true };
}
export function reorder(ids) {
  if (!Array.isArray(ids)) fail(400, 'Нужен список');
  const up = db.prepare('UPDATE fin_envelopes SET sort = ? WHERE id = ?');
  ids.forEach((id, i) => up.run(i + 1, +id));
  return { ok: true };
}

/* ---------- операции ---------- */
function dayOf(v) {
  if (v == null || v === '') return today();
  if (!DAY_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) fail(400, 'Дата — ГГГГ-ММ-ДД');
  if (v > addDays(today(), 1)) fail(400, 'Дата из будущего');
  return v;
}
const opView = (o) => ({ id: o.id, env: o.env_id, name: o.name, currency: o.currency, color: o.color, amount: o.amount, note: o.note, day: o.day, pair: o.pair, start: o.kind === 'start', created: o.created });
/** положить (kind=in) или взять (kind=out) */
export function addOp(b = {}) {
  const e = envRow(b.env);
  const a = Math.abs(money(b.amount));
  if (!a) fail(400, 'Сумма — больше нуля');
  const out = b.kind === 'out';
  if (out && a > balanceOf(e.id)) fail(400, 'В конверте столько нет — там ' + fmt(balanceOf(e.id), e.currency));
  const id = db.prepare('INSERT INTO fin_ops (env_id, amount, note, day, created) VALUES (?, ?, ?, ?, ?)').run(e.id, out ? -a : a, text(b.note, 120), dayOf(b.day), Date.now()).lastInsertRowid;
  return { op: opGet(id), envelope: envView(envRow(e.id), rates().rates) };
}
/** переложить из конверта в конверт (в другой валюте — по сумме, которую указал, или по курсу) */
export function move(b = {}) {
  const from = envRow(b.from), to = envRow(b.to);
  if (from.id === to.id) fail(400, 'Это один и тот же конверт');
  const a = Math.abs(money(b.amount));
  if (!a) fail(400, 'Сумма — больше нуля');
  if (a > balanceOf(from.id)) fail(400, 'В конверте столько нет — там ' + fmt(balanceOf(from.id), from.currency));
  let got = a;
  if (from.currency !== to.currency) {
    if (b.got != null && b.got !== '') got = Math.abs(money(b.got, 'Получено'));
    else { const r = rates().rates; const u = toUah(a, from.currency, r); if (u == null || (to.currency !== 'UAH' && !r[to.currency])) fail(400, 'Нет курса — укажи, сколько получилось'); got = to.currency === 'UAH' ? u : Math.round(u * r[to.currency]); }
  }
  const note = text(b.note, 120), day = dayOf(b.day), now = Date.now();
  db.exec('BEGIN');
  try {
    const x = db.prepare('INSERT INTO fin_ops (env_id, amount, note, day, created) VALUES (?, ?, ?, ?, ?)').run(from.id, -a, note || '→ ' + to.name, day, now).lastInsertRowid;
    const y = db.prepare('INSERT INTO fin_ops (env_id, amount, note, day, pair, created) VALUES (?, ?, ?, ?, ?, ?)').run(to.id, got, note || '← ' + from.name, day, x, now).lastInsertRowid;
    db.prepare('UPDATE fin_ops SET pair = ? WHERE id = ?').run(y, x);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { ok: true };
}
const OPS_SQL = 'SELECT o.*, e.name, e.currency, e.color FROM fin_ops o JOIN fin_envelopes e ON e.id = o.env_id';
const opGet = (id) => opView(db.prepare(OPS_SQL + ' WHERE o.id = ?').get(+id));
export function ops({ env = null, limit = 100, before = null } = {}) {
  const w = [], a = [];
  if (env) { w.push('o.env_id = ?'); a.push(+env); }
  if (before) { w.push('o.id < ?'); a.push(+before); }
  const n = Math.max(1, Math.min(500, +limit || 100));
  return { ops: db.prepare(OPS_SQL + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY o.day DESC, o.id DESC LIMIT ' + n).all(...a).map(opView) };
}
export function removeOp(id) {
  const o = db.prepare('SELECT * FROM fin_ops WHERE id = ?').get(+id) || fail(404, 'Нет такой операции');
  // удаление пополнения не должно увести конверт в минус
  const ids = [o.id, o.pair].filter(Boolean);
  for (const x of ids) {
    const r = db.prepare('SELECT * FROM fin_ops WHERE id = ?').get(x);
    if (r && r.amount > 0 && balanceOf(r.env_id) - r.amount < 0) fail(409, 'Из этих денег уже брали — сначала удали более поздние траты');
  }
  db.prepare('DELETE FROM fin_ops WHERE id IN (' + ids.map(() => '?').join(',') + ')').run(...ids);
  return { ok: true };
}

/* ---------- цель: переезд ---------- */
const GOAL = { name: 'Переезд в Казахстан', target: 0, date: '', budget: [] };
export const goalRaw = () => ({ ...GOAL, ...(getSetting('fin:goal', null) || {}) });
export function setGoal(b = {}) {
  const g = goalRaw();
  if (b.name !== undefined) g.name = text(b.name, 60) || GOAL.name;
  if (b.target !== undefined) g.target = b.target ? Math.max(0, money(b.target, 'Цель')) : 0;
  if (b.date !== undefined) { if (b.date && !DAY_RE.test(b.date)) fail(400, 'Дата — ГГГГ-ММ-ДД'); g.date = b.date || ''; }
  if (b.budget !== undefined) {
    if (!Array.isArray(b.budget) || b.budget.length > 60) fail(400, 'Бюджет — список до 60 строк');
    g.budget = b.budget.map((x, i) => {
      const cur = CURRENCIES.includes(x.currency) ? x.currency : 'UAH';
      return { id: x.id || 'b' + Date.now().toString(36) + i, name: text(x.name, 60) || 'Без названия', amount: Math.max(0, money(x.amount || 0)), currency: cur, done: !!x.done };
    });
    // если цель не задана руками — она равна сумме бюджета
  }
  setSetting('fin:goal', g);
  return overview();
}
/** сколько в месяц откладывается в конверты цели: среднее за последние 90 дней (без перекладываний между ними) */
function pace(ids, r) {
  if (!ids.length) return 0;
  const since = addDays(today(), -90);
  const first = db.prepare("SELECT MIN(day) d FROM fin_ops WHERE kind != 'start' AND env_id IN (" + ids.map(() => '?').join(',') + ')').get(...ids).d;
  if (!first) return 0;
  const from = first > since ? first : since;
  const days = Math.max(14, Math.round((Date.parse(today()) - Date.parse(from)) / 864e5) + 1);
  const set = new Set(ids);
  let sum = 0;
  for (const o of db.prepare("SELECT o.amount, o.pair, e.currency, (SELECT env_id FROM fin_ops p WHERE p.id = o.pair) pe FROM fin_ops o JOIN fin_envelopes e ON e.id = o.env_id WHERE o.kind != 'start' AND o.env_id IN (" + ids.map(() => '?').join(',') + ') AND o.day >= ?').all(...ids, from)) {
    if (o.pair && set.has(o.pe)) continue; // переложил из одного конверта цели в другой — не накопление
    sum += toUah(o.amount, o.currency, r) || 0;
  }
  return Math.round(sum / days * 30.44);
}
function monthsBetween(a, b) { return (Date.parse(b) - Date.parse(a)) / (30.44 * 864e5); }

export function overview() {
  const r = rates();
  const envs = db.prepare('SELECT * FROM fin_envelopes ORDER BY archived, sort, id').all().map((e) => envView(e, r.rates));
  const live = envs.filter((e) => !e.archived);
  const total = live.reduce((s, e) => s + (e.uah || 0), 0);
  const noRate = live.filter((e) => e.uah == null && e.balance).map((e) => e.currency);
  const inAll = Object.fromEntries(SHOW.map((c) => [c, r.rates[c] ? Math.round(total * r.rates[c]) : null]));
  const g = goalRaw();
  const gEnvs = live.filter((e) => e.inGoal);
  const saved = gEnvs.reduce((s, e) => s + (e.uah || 0), 0);
  const budgetUah = g.budget.reduce((s, x) => s + (toUah(x.amount, x.currency, r.rates) || 0), 0);
  const target = g.target || budgetUah;
  const perMonth = pace(gEnvs.map((e) => e.id), r.rates);
  const left = Math.max(0, target - saved);
  let eta = null, needPerMonth = null;
  if (target && left && perMonth > 0) eta = addDays(today(), Math.ceil(left / perMonth * 30.44));
  if (target && left && g.date) { const m = monthsBetween(today(), g.date); needPerMonth = m > 0 ? Math.ceil(left / m) : left; }
  // месяц: сколько положил и сколько взял (без перекладываний)
  const m0 = today().slice(0, 8) + '01';
  const month = { in: 0, out: 0 };
  for (const o of db.prepare("SELECT o.amount, e.currency FROM fin_ops o JOIN fin_envelopes e ON e.id = o.env_id WHERE o.day >= ? AND o.pair IS NULL AND o.kind != 'start'").all(m0)) {
    const u = toUah(o.amount, o.currency, r.rates) || 0;
    if (u > 0) month.in += u; else month.out -= u;
  }
  // по месяцам за год — для графика (накопленный итог на конец месяца)
  const history = [];
  const ops = db.prepare('SELECT o.amount, o.day, e.currency FROM fin_ops o JOIN fin_envelopes e ON e.id = o.env_id WHERE e.archived = 0 ORDER BY o.day').all();
  const start = new Date(today().slice(0, 7) + '-01T12:00:00Z'); start.setUTCMonth(start.getUTCMonth() - 11);
  for (let i = 0; i < 12; i++) {
    const d = new Date(start); d.setUTCMonth(d.getUTCMonth() + i + 1);
    const end = d.toISOString().slice(0, 10);
    const label = new Date(start.getTime()); label.setUTCMonth(label.getUTCMonth() + i);
    history.push({ month: label.toISOString().slice(0, 7), total: ops.filter((o) => o.day < end).reduce((s, o) => s + (toUah(o.amount, o.currency, r.rates) || 0), 0) });
  }
  return {
    currencies: CURRENCIES, colors: COLORS, rates: r, envelopes: envs, total, inAll, noRate: [...new Set(noRate)], month, history,
    goal: { name: g.name, target, manual: !!g.target, date: g.date, budget: g.budget.map((x) => ({ ...x, uah: toUah(x.amount, x.currency, r.rates) })), budgetUah,
      saved, left, pct: target ? Math.min(1, saved / target) : 0, perMonth, eta, needPerMonth },
  };
}

/* ---------- для Telegram ---------- */
const SYM = { UAH: '₴', EUR: '€', USD: '$', RUB: '₽', KZT: '₸' };
export function fmt(kop, cur = 'UAH') {
  const v = Math.round(kop) / 100;
  const s = Math.abs(v).toLocaleString('ru-RU', { maximumFractionDigits: Number.isInteger(v) ? 0 : 2, minimumFractionDigits: Number.isInteger(v) ? 0 : 2 }).replace(/ /g, ' ');
  return (v < 0 ? '−' : '') + s + ' ' + (SYM[cur] || cur);
}
export function summaryText() {
  const o = overview(), g = o.goal;
  const lines = ['💰 <b>Накоплено: ' + fmt(o.total) + '</b>'];
  const other = SHOW.filter((c) => o.inAll[c] != null).map((c) => fmt(o.inAll[c], c));
  if (other.length) lines.push(other.join(' · '));
  if (g.target) {
    const bar = '▓'.repeat(Math.round(g.pct * 10)) + '░'.repeat(10 - Math.round(g.pct * 10));
    lines.push('', '🎯 <b>' + g.name + '</b>', bar + ' ' + Math.round(g.pct * 100) + '% — ' + fmt(g.saved) + ' из ' + fmt(g.target));
    if (g.left && g.eta) lines.push('📅 При твоём темпе (' + fmt(g.perMonth) + '/мес) — к ' + new Date(g.eta).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }));
    if (g.left && g.needPerMonth) lines.push('⏱ Чтобы успеть к ' + new Date(g.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) + ' — по ' + fmt(g.needPerMonth) + ' в месяц');
    if (!g.left) lines.push('🎉 Цель собрана!');
  }
  const live = o.envelopes.filter((e) => !e.archived);
  if (live.length) lines.push('', ...live.map((e) => '✉️ ' + e.name + ' — ' + fmt(e.balance, e.currency)));
  else lines.push('', 'Конвертов пока нет — заведи их в Workspace → Финансы.');
  lines.push('', '<i>Пополнить: /fin +500 [конверт] [заметка] · взять: /fin -200 …</i>');
  return lines.join('\n');
}
/** «/fin +500 Казахстан на билеты» — конверт по началу названия (без него — первый в цели) */
export function quickOp(args) {
  const m = /^([+-])?\s*(\d[\d\s]*(?:[.,]\d{1,2})?)\s*(.*)$/.exec(String(args).trim());
  if (!m) fail(400, 'Формат: /fin +500 конверт заметка');
  const rest = m[3].trim();
  const live = db.prepare('SELECT * FROM fin_envelopes WHERE archived = 0 ORDER BY sort, id').all();
  if (!live.length) fail(400, 'Сначала заведи конверт в Workspace → Финансы');
  const low = rest.toLowerCase();
  const e = live.filter((x) => low.startsWith(x.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0]
    || live.find((x) => low.split(' ')[0] && x.name.toLowerCase().startsWith(low.split(' ')[0]))
    || live.find((x) => x.in_goal) || live[0];
  let note = rest;
  if (low.startsWith(e.name.toLowerCase())) note = rest.slice(e.name.length).trim();
  else if (low.split(' ')[0] && e.name.toLowerCase().startsWith(low.split(' ')[0])) note = rest.split(' ').slice(1).join(' ');
  const r = addOp({ env: e.id, amount: m[2].replace(/\s/g, ''), kind: m[1] === '-' ? 'out' : 'in', note });
  return { envelope: r.envelope, op: r.op };
}

/* ---------- фон: курсы раз в 6 часов ---------- */
export function startFinance() {
  const tick = () => refreshRates().catch(() => {});
  setTimeout(tick, 5000).unref?.();
  setInterval(tick, FX_TTL).unref?.();
}
