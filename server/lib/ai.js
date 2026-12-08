// ИИ: ключи провайдеров (зашифрованы AES-256-GCM ключом из data/ai.key — в базе и бэкапах их не прочитать),
// чаты с общей историей для всех моделей, агент с действиями по разделам. Опасные действия ждут «Разрешить»:
// ход останавливается, в чате появляется карточка, решение продолжает ход. Ответы идут потоком (SSE).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, getSetting, setSetting, logEvent } from './db.js';
import { config } from './config.js';
import { fail } from './http.js';
import * as P from './ai-providers.js';
import { TOOLS, MODULES, byName, isDanger } from './ai-tools.js';
import { tz } from './todo.js';
import * as FS from './files.js';
import * as SZ from './spryzen.js';

/* ---------- шифрование ключей ---------- */
const KEY_FILE = path.join(config.dataDir, 'ai.key');
let master = null;
function masterKey() {
  if (master) return master;
  try { master = fs.readFileSync(KEY_FILE); } catch { master = crypto.randomBytes(32); fs.writeFileSync(KEY_FILE, master, { mode: 0o600 }); }
  if (master.length !== 32) throw new Error('data/ai.key повреждён');
  return master;
}
const seal = (plain) => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((x) => x.toString('base64')).join('.');
};
const open = (s) => {
  try {
    const [iv, tag, enc] = String(s).split('.').map((x) => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', masterKey(), iv); d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch { return ''; }
};

/* ---------- настройки ---------- */
// сколько истории (в символах) отдавать модели до автоматической уборки: сводка + свежие сообщения
const CONTEXTS = { small: { chars: 90000, name: 'Экономно (~25 тыс. токенов)' }, medium: { chars: 300000, name: 'Обычно (~85 тыс. токенов)' }, large: { chars: 1200000, name: 'Много (~350 тыс. токенов, для больших моделей)' } };
const DEFAULTS = { providers: {}, provider: '', model: '', effort: '', modules: Object.keys(MODULES), instructions: '', autoApprove: false, fallbacks: true, personas: {}, context: 'medium', brand: {} };
const raw = () => { const s = getSetting('ai', null); return { ...DEFAULTS, ...(s && typeof s === 'object' ? s : {}) }; };
const cleanBase = (v) => { const u = String(v || '').trim().replace(/\/+$/, ''); if (u && !/^https?:\/\/[^\s]+$/.test(u)) fail(400, 'Адрес — вида https://…', 'base'); return u; };
/** для клиента: ключи не отдаём никогда — только «есть» и последние 4 символа */
export function settings() {
  const s = raw();
  const providers = Object.entries(P.PROVIDERS).map(([id, d]) => {
    const p = s.providers[id] || {};
    const key = p.key ? open(p.key) : '';
    return { id, name: d.name, kind: d.kind, keyUrl: d.keyUrl || null, note: d.note || null, noKey: !!d.noKey, local: !!d.local, suggest: d.suggest || null,
      base: p.base || '', defaultBase: d.base, hasKey: !!key, last4: key ? key.slice(-4) : '', models: p.models || [], favorites: p.favorites || [], on: !!(key || (d.noKey && p.on)), checked: p.checked || null };
  });
  return { providers, brand: brandView(s), provider: s.provider, model: s.model, effort: s.effort, modules: s.modules, allModules: MODULES, instructions: s.instructions, personas: s.personas || {}, context: s.context || 'medium', contexts: CONTEXTS, autoApprove: !!s.autoApprove, fallbacks: s.fallbacks !== false,
    tools: TOOLS.map((t) => ({ name: t.name, mod: t.mod, description: t.d, danger: !!t.danger })) };
}
/* ---------- SpryzenAI: подмодели и их двигатели ---------- */
const brandOf = (s) => { const b = s.brand && typeof s.brand === 'object' ? s.brand : {}; return { tier: SZ.tierOf(b.tier), prompt: typeof b.prompt === 'string' ? b.prompt : '', engines: b.engines && typeof b.engines === 'object' ? b.engines : {} }; };
const provOk = (s, id) => { const d = P.PROVIDERS[id], p = s.providers[id] || {}; return !!d && (d.noKey ? !!p.on : !!p.key); };
/** двигатели подмодели по порядку (первый — основной, дальше запасные); не настроена — основная модель, соседние подмодели, любая мощность */
function enginesFor(tier) {
  const s = raw(), b = brandOf(s);
  const list = (t) => (Array.isArray(b.engines[t]) ? b.engines[t] : []).filter((e) => e && e.model && provOk(s, e.provider));
  const own = list(tier);
  if (own.length) return own;
  // своих нет — основная модель из прежних настроек (её владелец выбрал сам), затем соседние подмодели
  if (s.provider && s.model && provOk(s, s.provider)) return [{ provider: s.provider, model: s.model }];
  const near = { flash: ['spark', 'omen'], omen: ['spark', 'flash'], spark: ['omen', 'flash'] }[tier] || [];
  for (const t of near) { const l = list(t); if (l.length) return l; }
  const d = defaultModel();
  return d.prov && d.mdl ? [{ provider: d.prov, model: d.mdl }] : [];
}
function brandView(s) {
  const b = brandOf(s);
  return { name: SZ.BRAND, tier: b.tier, prompt: b.prompt || SZ.DEFAULT_PROMPT, custom: !!b.prompt, defaultPrompt: SZ.DEFAULT_PROMPT, engines: Object.fromEntries(SZ.TIER_IDS.map((t) => [t, Array.isArray(b.engines[t]) ? b.engines[t] : []])),
    tiers: SZ.TIER_IDS.map((id) => ({ id, name: SZ.TIERS[id].name, icon: SZ.TIERS[id].icon, blurb: SZ.TIERS[id].blurb, ready: enginesFor(id).length > 0 })) };
}
/** гостю и в выбор подмодели: только имена — без двигателей и характера */
const brandPublic = (s) => { const v = brandView(s); return { name: v.name, tier: v.tier, tiers: v.tiers }; };
function setBrand(s, b) {
  const cur = brandOf(s), out = { ...cur };
  if (b.tier !== undefined) { if (!SZ.TIERS[b.tier]) fail(400, 'Нет такой подмодели'); out.tier = b.tier; }
  if (b.prompt !== undefined) { const t = String(b.prompt || '').trim(); out.prompt = t === SZ.DEFAULT_PROMPT.trim() ? '' : t.slice(0, 20000); }
  if (b.engines !== undefined) {
    if (!b.engines || typeof b.engines !== 'object') fail(400, 'Неверный формат двигателей');
    out.engines = { ...cur.engines };
    for (const [t, l] of Object.entries(b.engines)) {
      if (!SZ.TIERS[t]) fail(400, 'Нет такой подмодели');
      if (!Array.isArray(l)) fail(400, 'Неверный формат двигателей');
      out.engines[t] = l.slice(0, 5).map((e) => {
        const provider = String((e && e.provider) || ''), model = String((e && e.model) || '').trim().slice(0, 200);
        if (!P.PROVIDERS[provider]) fail(400, 'Нет такой мощности: ' + provider);
        if (!model) fail(400, 'Не указана модель двигателя');
        return { provider, model };
      });
    }
  }
  s.brand = out;
}
export function setSettings(b = {}) {
  const s = raw();
  if (b.brand !== undefined) { if (!b.brand || typeof b.brand !== 'object') fail(400, 'Неверный формат'); setBrand(s, b.brand); }
  if (b.provider !== undefined) { if (b.provider && !P.PROVIDERS[b.provider]) fail(400, 'Нет такого провайдера'); s.provider = b.provider; }
  if (b.model !== undefined) s.model = String(b.model || '').trim().slice(0, 200);
  if (b.effort !== undefined) { if (b.effort && !['low', 'medium', 'high', 'xhigh', 'max'].includes(b.effort)) fail(400, 'Неизвестный уровень'); s.effort = b.effort || ''; }
  if (b.modules !== undefined) s.modules = (Array.isArray(b.modules) ? b.modules : []).filter((m) => MODULES[m]);
  if (b.instructions !== undefined) s.instructions = String(b.instructions || '').slice(0, 8000);
  if (b.autoApprove !== undefined) s.autoApprove = !!b.autoApprove;
  if (b.context !== undefined) { if (!CONTEXTS[b.context]) fail(400, 'Неизвестный размер контекста'); s.context = b.context; }
  // характер модели: { 'claude-opus-5-5': 'тёплый, дружелюбный…' }; пустой текст — убрать
  if (b.personas !== undefined) {
    if (!b.personas || typeof b.personas !== 'object' || Array.isArray(b.personas)) fail(400, 'Неверный формат характеров');
    const out = {};
    for (const [k, v] of Object.entries(b.personas).slice(0, 200)) { const key = String(k).trim().slice(0, 200), val = String(v || '').trim().slice(0, 4000); if (key && val) out[key] = val; }
    s.personas = out;
  }
  if (b.persona !== undefined) {
    const key = String(b.persona.model || '').trim().slice(0, 200), val = String(b.persona.text || '').trim().slice(0, 4000);
    if (!key) fail(400, 'Не указана модель');
    s.personas = { ...(s.personas || {}) };
    if (val) s.personas[key] = val; else delete s.personas[key];
  }
  if (b.fallbacks !== undefined) s.fallbacks = !!b.fallbacks;
  setSetting('ai', s);
  return settings();
}
/** ключ, адрес, избранные модели провайдера; key: '' — удалить ключ, undefined — не трогать */
export function setProvider(id, b = {}) {
  if (!P.PROVIDERS[id]) fail(404, 'Нет такого провайдера');
  const s = raw(), p = { ...(s.providers[id] || {}) };
  if (b.key !== undefined) {
    const k = String(b.key || '').trim();
    if (k && (k.length < 8 || k.length > 500 || /\s/.test(k))) fail(400, 'Ключ выглядит неправильно', 'key');
    if (k) p.key = seal(k); else delete p.key;
    p.checked = null;
  }
  if (b.base !== undefined) p.base = cleanBase(b.base);
  if (b.on !== undefined) p.on = !!b.on;
  if (b.favorites !== undefined) p.favorites = (Array.isArray(b.favorites) ? b.favorites : []).map((x) => String(x).slice(0, 200)).slice(0, 50);
  s.providers[id] = p;
  if (!s.provider && (p.key || p.on)) { s.provider = id; s.model = s.model || P.PROVIDERS[id].suggest || ''; }
  setSetting('ai', s);
  logEvent('ai-provider', { detail: id + (b.key !== undefined ? (b.key ? ': ключ сохранён' : ': ключ удалён') : '') });
  return settings();
}
function creds(id) {
  const s = raw(), p = s.providers[id] || {}, d = P.PROVIDERS[id];
  if (!d) fail(400, 'Нет такого провайдера');
  const key = p.key ? open(p.key) : '';
  if (!key && !d.noKey) fail(400, 'Для «' + d.name + '» не задан ключ — добавь его в настройках ИИ', 'nokey');
  return { id, key, base: p.base || d.base };
}
/** проверить ключ: получить список моделей */
export async function checkProvider(id) {
  const list = await P.models(creds(id)).catch((e) => fail(400, e.message));
  const s = raw(); s.providers[id] = { ...(s.providers[id] || {}), models: list, checked: Date.now() };
  setSetting('ai', s);
  return { models: list };
}

/** гостю: только какие модели можно выбрать — без пожеланий, характеров, инструментов и адресов */
export function guestSettings() {
  const s = raw();
  return { guest: true, brand: brandPublic(s), providers: [], modules: [], allModules: {}, tools: [], personas: {}, instructions: '', contexts: CONTEXTS, context: s.context || 'medium' };
}
/* ---------- чаты ---------- */
// uid: null — чаты владельца (user_id IS NULL), число — чаты этого гостя; чужие для него «не существуют»
const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const chatRow = (id) => db.prepare('SELECT * FROM ai_chats WHERE id = ?').get(+id);
function needChat(id, uid = null) { const c = chatRow(id); if (!c || (c.user_id ?? null) !== (uid ?? null)) fail(404, 'Чата нет — возможно, его удалили'); return c; }
const whose = (uid) => (uid == null ? 'c.user_id IS NULL' : 'c.user_id = ' + (+uid));
const chatView = (c) => ({ id: c.id, title: c.title || 'Новый чат', module: c.module, provider: 'spryzen', model: SZ.tierOf(c.model, brandOf(raw()).tier), pinned: !!c.pinned, pending: json(c.pending, null), memory: c.memory || '', memoryUpto: c.memory_upto || 0, tokensIn: c.tokens_in, tokensOut: c.tokens_out, created: c.created, updated: c.updated });
export function chats({ q = '', uid = null } = {}) {
  const like = '%' + String(q).trim() + '%';
  const rows = q ? db.prepare('SELECT DISTINCT c.* FROM ai_chats c LEFT JOIN ai_messages m ON m.chat_id = c.id WHERE ' + whose(uid) + ' AND (c.title LIKE ? OR m.content LIKE ?) ORDER BY c.pinned DESC, c.updated DESC LIMIT 300').all(like, like)
    : db.prepare('SELECT * FROM ai_chats c WHERE ' + whose(uid) + ' ORDER BY pinned DESC, updated DESC LIMIT 300').all();
  return rows.map(chatView);
}
export function createChat(b = {}, uid = null) {
  const s = raw(), now = Date.now();
  const id = db.prepare('INSERT INTO ai_chats (title, module, provider, model, created, updated, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(String(b.title || '').slice(0, 120), uid == null ? String(b.module || '').slice(0, 30) : '', 'spryzen', SZ.tierOf(b.model, brandOf(s).tier), now, now, uid ?? null).lastInsertRowid;
  return chatView(chatRow(id));
}
const msgView = (m) => ({ id: m.id, role: m.role, model: SZ.TIERS[m.model] ? m.model : null, created: m.created, ...publicContent(m.role, json(m.content, {})) });
function publicContent(role, c) {
  if (role === 'assistant') return { text: c.text || '', tools: c.tools || [], stop: c.stop || null, error: c.error || null, ms: c.ms || null };
  if (role === 'tool') return { results: (c.results || []).map((r) => ({ ...r, result: short(r.result, 4000) })) };
  return { text: c.text || '', ctx: c.ctx || null };
}
export function getChat(id, uid = null) {
  const c = needChat(id, uid);
  return { ...chatView(c), messages: db.prepare('SELECT * FROM ai_messages WHERE chat_id = ? ORDER BY id').all(c.id).map(msgView) };
}
export function updateChat(id, b = {}, uid = null) {
  const c = needChat(id, uid), f = {};
  if (b.title !== undefined) f.title = String(b.title).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (b.pinned !== undefined) f.pinned = b.pinned ? 1 : 0;
  // подмодель чата: Flash / Spark / Omen (двигатели выбираются на сервере)
  if (b.model !== undefined) { if (!SZ.TIERS[b.model]) fail(400, 'Нет такой подмодели'); f.model = b.model; f.provider = 'spryzen'; }
  if (b.memory !== undefined) { f.memory = String(b.memory || '').slice(0, 30000); if (!f.memory) f.memory_upto = 0; }
  if (b.memoryUpto !== undefined) f.memory_upto = Math.max(0, +b.memoryUpto || 0);
  if (!Object.keys(f).length) return chatView(c);
  db.prepare('UPDATE ai_chats SET ' + Object.keys(f).map((k) => k + ' = ?').join(', ') + ' WHERE id = ?').run(...Object.values(f), c.id);
  return chatView(chatRow(c.id));
}
export function removeChat(id, uid = null) { needChat(id, uid); db.prepare('DELETE FROM ai_chats WHERE id = ?').run(+id); return { ok: true }; }
/** удалить сообщения начиная с id (для «переспросить» и правки своего сообщения) */
export function truncate(chatId, fromId, uid = null) {
  const c = needChat(chatId, uid);
  if (running.has(c.id)) fail(409, 'Чат ещё отвечает — останови его');
  db.prepare('DELETE FROM ai_messages WHERE chat_id = ? AND id >= ?').run(c.id, +fromId);
  db.prepare('UPDATE ai_chats SET pending = NULL, updated = ? WHERE id = ?').run(Date.now(), c.id);
  if (c.memory_upto && +fromId <= c.memory_upto) db.prepare("UPDATE ai_chats SET memory = '', memory_upto = 0 WHERE id = ?").run(c.id);
  return getChat(c.id);
}

/* ---------- ход агента ---------- */
const short = (v, n = 20000) => { const s = typeof v === 'string' ? v : JSON.stringify(v, null, 0); return s && s.length > n ? s.slice(0, n) + '…(обрезано)' : s ?? ''; };
function addMsg(chatId, role, content, prov = '', model = '') {
  const id = db.prepare('INSERT INTO ai_messages (chat_id, role, content, provider, model, created) VALUES (?, ?, ?, ?, ?, ?)').run(chatId, role, JSON.stringify(content), prov, model, Date.now()).lastInsertRowid;
  db.prepare('UPDATE ai_chats SET updated = ? WHERE id = ?').run(Date.now(), chatId);
  return id;
}
/**
 * Что уходит модели. Вся переписка лежит в базе и видна владельцу, а модели — «умно убранная» версия:
 * до memory_upto — только сводка (в системном промпте), старые результаты инструментов и контекст экрана — укорочены.
 */
function history(chatId, prov = '') {
  const upto = (chatRow(chatId) || {}).memory_upto || 0;
  const rows = db.prepare('SELECT id, role, content, provider, created FROM ai_messages WHERE chat_id = ? AND id >= ? ORDER BY id').all(chatId, upto);
  // «старое» считаем от последнего сообщения владельца, а не от числа сообщений: внутри хода начало переписки
  // не меняется от шага к шагу — и провайдер читает его из кеша, а не заново
  let cut = rows.length;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === 'user') { cut = i; break; }
  const fresh = cut - 8; // 8 сообщений до последней реплики владельца и весь текущий ход — целиком
  return rows.map((m, i) => {
    const c = json(m.content, {});
    const old = i < fresh;
    // «сырые» блоки ответа понимает только тот же двигатель — при смене остаются текст и вызовы
    if (c.raw && ((c.engine && c.engine.provider) || m.provider) !== prov) delete c.raw;
    delete c.engine;
    // время — в самом сообщении (а не в системной подсказке, которая иначе меняется каждую минуту и сбивает кеш)
    if (m.role === 'user' && m.created) c.text = '[' + new Date(m.created).toLocaleString('ru-RU', { timeZone: tz(), weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '] ' + (c.text || '');
    if (m.role === 'user' && c.ctx) c.text = (c.text || '') + '\n\n<context>\n' + short(c.ctx, old ? 3000 : 30000) + '\n</context>';
    if (m.role === 'tool' && old) c.results = (c.results || []).map((r) => ({ ...r, result: short(r.result, 1500) }));
    return { role: m.role, content: c };
  }).filter((m) => !(m.role === 'assistant' && m.content.error && !m.content.text && !(m.content.tools || []).length));
}
const sizeOf = (sys, msgs) => sys.length + JSON.stringify(msgs).length;
/** автоуборка: модель сама пишет сводку старой части, свежие реплики остаются как есть */
async function compact(chatId, cr, model, { keep = 3, signal, force = false } = {}) {
  const c = chatRow(chatId);
  const users = db.prepare("SELECT id FROM ai_messages WHERE chat_id = ? AND role = 'user' AND id > ? ORDER BY id DESC LIMIT ?").all(chatId, c.memory_upto || 0, keep + 1);
  if (users.length <= keep) { if (force) fail(400, 'Разговор ещё короткий — сжимать нечего'); return false; }
  const upto = users[keep - 1].id;
  const rows = db.prepare('SELECT role, content, model FROM ai_messages WHERE chat_id = ? AND id >= ? AND id < ? ORDER BY id').all(chatId, c.memory_upto || 0, upto);
  const lines = rows.map((m) => {
    const x = json(m.content, {});
    if (m.role === 'user') return 'Владелец: ' + short(x.text, 4000) + (x.ctx ? '\n[контекст экрана: ' + short(x.ctx, 600) + ']' : '');
    if (m.role === 'assistant') return SZ.BRAND + ': ' + short(x.text, 4000) + ((x.tools || []).length ? '\n[действия: ' + x.tools.map((t) => t.name + ' ' + short(t.args, 200)).join('; ') + ']' : '');
    return '[результаты: ' + (x.results || []).map((r) => r.name + (r.ok ? ' → ' : ' ✗ ') + short(r.result, 400)).join('; ') + ']';
  });
  const prompt = 'Сожми эту часть разговора в сводку для продолжения работы другой (или этой же) моделью. Сохрани ВСЁ важное: цели и задачи владельца, принятые решения, факты и цифры, id и названия созданных или изменённых объектов (заметки, задачи, файлы, серверы), что не доделано и о чём договорились. Убери повторы, приветствия и сырые выводы инструментов. Пиши по-русски, markdown, по пунктам.' +
    (c.memory ? '\n\nПрежняя сводка (включи её важное):\n' + c.memory : '') + '\n\nРазговор:\n' + short(lines.join('\n\n'), 400000);
  const r = await P.stream(cr, { model, system: 'Ты аккуратно ведёшь память разговора. Ответь только сводкой.', messages: [{ role: 'user', content: { text: prompt } }], tools: [] }, {}, signal);
  const sum = String(r.text || '').trim();
  if (sum.length < 20) return false;
  db.prepare('UPDATE ai_chats SET memory = ?, memory_upto = ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE id = ?').run(sum.slice(0, 30000), upto, r.usage.in, r.usage.out, chatId);
  return true;
}
export async function compactNow(chatId, uid = null) {
  const c = needChat(chatId, uid);
  if (running.has(c.id)) fail(409, 'Чат ещё отвечает');
  const tier = SZ.tierOf(c.model, brandOf(raw()).tier), eng = enginesFor(tier)[0];
  if (!eng) fail(400, SZ.brandError(tier, { code: 'nokey' }), 'nokey');
  await compact(c.id, creds(eng.provider), eng.model, { force: true }).catch((e) => { logEvent('ai-engine', { detail: SZ.TIERS[tier].name + ' · ' + eng.provider + '/' + eng.model + ': ' + short(e.message, 300) }); fail(400, e.statusCode ? e.message : SZ.brandError(tier, e)); });
  return getChat(c.id, uid);
}
/* ---------- долгая память ---------- */
export const memoryList = () => db.prepare('SELECT id, text, chat_id chat, created, updated FROM ai_memory ORDER BY id DESC').all();
export function memoryAdd(text) { return byName.get('memory_save').run({ text }, {}); }
export function memoryEdit(id, text) { return byName.get('memory_save').run({ id: +id, text }, {}); }
export function memoryDel(id) { db.prepare('DELETE FROM ai_memory WHERE id = ?').run(+id); return { ok: true }; }
function memText() {
  const rows = db.prepare('SELECT id, text FROM ai_memory ORDER BY id').all();
  if (!rows.length) return '';
  let out = '', n = 0;
  for (const r of rows) { const l = '- [' + r.id + '] ' + r.text + '\n'; if (n + l.length > 12000) break; out += l; n += l.length; }
  return '\n<память>\n' + out + '</память>';
}
/** карта папок хранилища для ИИ — свежая на каждый ход: чтобы не искать папку обходом по одной */
async function filesMap() {
  try { const t = await FS.tree('/', { depth: 3, max: 150 }); return t.tree ? t.tree + (t.truncated ? '\n…(не всё — остальное через files_tree/files_search)' : '') : '(хранилище пустое)'; } catch { return ''; }
}
function systemPrompt(chat, modules, tier, map = '') {
  const s = raw(), now = new Date();
  const when = now.toLocaleString('ru-RU', { timeZone: tz(), dateStyle: 'full' }) + ' (точное время — в скобках у каждого сообщения владельца)';
  return [
    SZ.identity(brandOf(s).prompt, tier),
    '\n# Workspace\nТы живёшь внутри Workspace — личного рабочего пространства владельца на его собственном сервере.',
    'Разделы: ' + Object.values(MODULES).join(', ') + '. У тебя есть инструменты для действий в разделах: ' + modules.map((m) => MODULES[m]).join(', ') + '.',
    'Делай дело, а не описывай его: если просят создать, найти, изменить, проверить — вызывай инструменты. Сначала смотри (поиск, чтение), потом меняй.',
    'Скорость важна: делай за минимум шагов. Независимые вызовы отправляй сразу пачкой в одном ответе. Не проверяй то, что и так видно, не ходи по папкам по одной: используй карту папок ниже, files_tree или files_search. Файл пиши сразу по полному пути через files_write — недостающие папки создадутся сами.',
    'Опасные действия (удаление, отправка писем, команды на сервере, перезапуски, перезапись файлов) владелец подтверждает кнопкой — просто вызывай их, когда нужно; если отклонил — не повторяй, спроси, как лучше.',
    'Отвечай на языке собеседника (обычно по-русски), в markdown — по характеру и подаче выше. Ссылайся на заметки как [[Название]]. Не выдумывай данные — бери из инструментов.',
    'Сейчас: ' + when + ' (' + tz() + ').' + (chat.module ? ' Владелец открыл раздел «' + (MODULES[chat.module] || chat.module) + '».' : ''),
    s.instructions ? '\nПожелания владельца:\n' + s.instructions : '',
    'Память: всё важное и устойчивое о владельце (предпочтения, проекты, договорённости, устройство сервера) сохраняй через memory_save — это увидят все подмодели во всех чатах; устаревшее — memory_delete. Когда разговор разросся или ушёл в сторону — сам вызывай chat_compact с подробной сводкой: подмодель может смениться в любой момент, и сводка — её единственная память о начале разговора.',
    memText(),
    map ? '\n<папки_хранилища>\n' + map + '\n</папки_хранилища>\n(Папки до 3 уровня. Путь пишется от корня: /Папка/Подпапка/файл.txt. Похожее название из просьбы — сопоставь с этой картой сам.)' : '',
    chat.memory ? '\n<сводка_начала_разговора>\n' + chat.memory + '\n</сводка_начала_разговора>\n(Это сжатая ранняя часть этого чата — сообщения до неё тебе не передаются, но владелец их видит.)' : '',
  ].filter(Boolean).join('\n');
}
/** системный текст для гостя: без памяти, пожеланий и характера владельца, без инструментов */
function guestPrompt(chat, tier) {
  const when = new Date().toLocaleString('ru-RU', { timeZone: tz(), dateStyle: 'full', timeStyle: 'short' });
  return [
    SZ.identity(brandOf(raw()).prompt, tier),
    '\nСейчас ты говоришь не с владельцем, а с его гостем: будь так же приятен, но личное о владельце не обсуждай. Действий в системе у тебя нет — только разговор. Отвечай на языке собеседника.',
    'Сейчас: ' + when + ' (' + tz() + ').',
    chat.memory ? '\n<сводка_начала_разговора>\n' + chat.memory + '\n</сводка_начала_разговора>' : '',
  ].filter(Boolean).join('\n');
}
const running = new Map(); // chatId → AbortController
export const isRunning = (id) => running.has(+id);
export function stop(chatId, uid) { if (uid !== undefined) needChat(chatId, uid); const a = running.get(+chatId); if (a) a.abort(); return { ok: true }; }

/** выполнить вызовы: безопасные — сразу, опасные — в pending (если не разрешено заранее) */
async function execCalls(calls, ctx, emit, allow = new Set(), deny = new Set()) {
  const s = raw(), results = [], waiting = [];
  for (const c of calls) {
    const t = byName.get(c.name);
    if (!t) { results.push({ id: c.id, name: c.name, ok: false, result: 'Нет такого инструмента: ' + c.name }); continue; }
    if (c.bad) { results.push({ id: c.id, name: c.name, ok: false, result: 'Аргументы не разобрались (JSON обрезан или с ошибкой) — повтори вызов' }); continue; }
    if (deny.has(c.id)) { results.push({ id: c.id, name: c.name, ok: false, result: 'Владелец отклонил это действие' }); continue; }
    const dangerous = await isDanger(t, c.args).catch(() => true);
    if (dangerous && !allow.has(c.id) && !s.autoApprove) { waiting.push({ ...c, mod: t.mod, description: t.d }); continue; }
    emit('run', { id: c.id, name: c.name });
    try {
      const r = await t.run(c.args || {}, ctx);
      results.push({ id: c.id, name: c.name, ok: true, result: short(r ?? { ok: true }) });
      if (dangerous) logEvent('ai-action', { ip: ctx.ip, detail: c.name + ' ' + short(c.args, 200) });
    } catch (e) { results.push({ id: c.id, name: c.name, ok: false, result: 'Ошибка: ' + (e.message || String(e)) }); }
    emit('result', { id: c.id, name: c.name, ok: results[results.length - 1].ok, result: short(results[results.length - 1].result, 4000) });
  }
  return { results, waiting };
}

/**
 * Ход: text — новое сообщение (или null — продолжить после решения), decisions — { callId: true|false } для pending.
 * emit(event, data) — в поток клиента. Возвращает, когда модель закончила или ждёт «Разрешить».
 */
/**
 * Поток через двигатели подмодели: первый — основной; сбой до первого слова — тихо пробуем следующий.
 * Возвращает { r, eng } или бросает ошибку последнего двигателя (с .tried — сколько пробовали).
 */
async function viaEngines(tier, engs, req, on, signal, { from = 0, onSwitch } = {}) {
  let last;
  for (let i = from; i < engs.length; i++) {
    const eng = engs[i];
    let said = false;
    const h = { text: (d) => { said = true; on.text && on.text(d); }, tool: (n) => { said = true; on.tool && on.tool(n); } };
    try {
      const r = await P.stream(creds(eng.provider), { ...req(eng), model: eng.model }, h, signal);
      return { r, eng, i };
    } catch (e) {
      last = e;
      if (signal && signal.aborted) throw e;
      logEvent('ai-engine', { detail: SZ.TIERS[tier].name + ' · ' + eng.provider + '/' + eng.model + ': ' + short(e.message, 300) });
      if (said || i === engs.length - 1) break;
      if (onSwitch) onSwitch(i + 1);
    }
  }
  throw last;
}
const engineOf = (eng) => ({ provider: eng.provider, model: eng.model });

export async function turn(chatId, { text = null, ctx: uiCtx = null, model, tools = true, decisions = null } = {}, emit = () => {}, reqCtx = {}) {
  const uid = reqCtx.guest ? reqCtx.userId : null;
  const chat = needChat(chatId, uid);
  // гость: только разговор — без действий в разделах, без памяти и пожеланий владельца
  if (uid != null) { tools = false; decisions = null; }
  if (running.has(chat.id)) fail(409, 'Этот чат уже отвечает');
  const s = raw();
  // подмодель: из запроса, иначе чата, иначе по умолчанию; двигатели — только на сервере
  const tier = SZ.tierOf(SZ.TIERS[model] ? model : chat.model, brandOf(s).tier);
  const engs = enginesFor(tier);
  if (!engs.length) fail(400, SZ.brandError(tier, { code: 'nokey' }), 'nokey');
  if (chat.provider !== 'spryzen' || chat.model !== tier) db.prepare("UPDATE ai_chats SET provider = 'spryzen', model = ? WHERE id = ?").run(tier, chat.id);
  const ac = new AbortController();
  running.set(chat.id, ac);
  const ctx = { ...reqCtx, chatId: chat.id };
  try {
    let pending = json(chat.pending, null);
    if (pending) {
      // решение по ожидающим действиям; новое сообщение без решения — значит «нет»
      const allow = new Set(), deny = new Set();
      for (const c of pending.waiting) ((decisions && decisions[c.id]) ? allow : deny).add(c.id);
      const r = await execCalls(pending.waiting, ctx, emit, allow, deny);
      addMsg(chat.id, 'tool', { results: [...pending.results, ...r.results] });
      db.prepare('UPDATE ai_chats SET pending = NULL WHERE id = ?').run(chat.id);
      pending = null;
    } else if (decisions) fail(409, 'Нечего подтверждать');
    if (text != null) {
      const t = String(text).trim();
      if (!t) fail(400, 'Пустое сообщение');
      if (t.length > 200000) fail(400, 'Слишком длинное сообщение');
      addMsg(chat.id, 'user', { text: t, ...(uiCtx ? { ctx: short(uiCtx, 60000) } : {}) });
      if (!chat.title) { const title = t.replace(/\s+/g, ' ').slice(0, 60); db.prepare('UPDATE ai_chats SET title = ? WHERE id = ?').run(title, chat.id); emit('title', { title }); }
    }
    const mods = uid != null ? [] : (s.modules || []).filter((m) => MODULES[m]);
    const list = tools ? TOOLS.filter((t) => mods.includes(t.mod)).map((t) => ({ name: t.name, description: t.d, params: t.params })) : [];
    // карта папок — один раз на ход (внутри хода ИИ и так видит, что сам создал)
    const map = uid == null && mods.includes('files') ? await filesMap() : '';
    const sys = () => (uid != null ? guestPrompt(chatRow(chat.id), tier) : systemPrompt(chatRow(chat.id), mods, tier, map));
    let ei = 0; // текущий двигатель: если основной упал — до конца хода держимся запасного
    for (let step = 0; step < 30; step++) {
      emit('step', { step, tier });
      // умная уборка: история не влезает в бюджет — подмодель сама сжимает раннюю часть в сводку
      const budget = (CONTEXTS[s.context] || CONTEXTS.medium).chars;
      if (sizeOf(sys(), history(chat.id, engs[ei].provider)) > budget) {
        emit('notice', { message: 'Разговор длинный — сжимаю раннюю часть в сводку (переписка остаётся целиком)…' });
        try { if (await compact(chat.id, creds(engs[ei].provider), engs[ei].model, { signal: ac.signal })) emit('compact', { upto: chatRow(chat.id).memory_upto }); }
        catch (e) { if (ac.signal.aborted) { emit('stopped', {}); return; } logEvent('ai-engine', { detail: 'сводка · ' + engs[ei].provider + '/' + engs[ei].model + ': ' + short(e.message, 300) }); emit('notice', { message: 'Не получилось сжать раннюю часть — продолжаю как есть.' }); }
      }
      let r, eng = engs[ei], part = '', first = 0;
      const t0 = Date.now(), mark = () => { if (!first) first = Date.now() - t0; };
      try {
        const out = await viaEngines(tier, engs, (e) => ({ system: sys(), messages: history(chat.id, e.provider), tools: list, effort: s.effort || undefined, fallbacks: s.fallbacks }),
          { text: (d) => { mark(); part += d; emit('text', { d }); }, tool: (name) => { mark(); emit('tool', { name }); } }, ac.signal, { from: ei });
        ({ r, eng } = out); ei = out.i;
      } catch (e) {
        if (ac.signal.aborted) { if (part) addMsg(chat.id, 'assistant', { text: part, tools: [], stop: 'stopped', engine: engineOf(eng) }, 'spryzen', tier); emit('stopped', {}); return; }
        const message = SZ.brandError(tier, e);
        addMsg(chat.id, 'assistant', { text: part, error: message }, 'spryzen', tier);
        emit('error', { message });
        return;
      }
      db.prepare('UPDATE ai_chats SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE id = ?').run(r.usage.in, r.usage.out, chat.id);
      const stopped = ac.signal.aborted;
      const calls = stopped ? [] : r.tools;
      // сколько ждали первое слово / весь шаг и сколько прочитано из кеша — видно под ответом
      const ms = { first: first || Date.now() - t0, total: Date.now() - t0, in: r.usage.in, cached: r.usage.cached || 0 };
      emit('timing', { step, ...ms });
      addMsg(chat.id, 'assistant', { text: r.text, tools: calls, ...(r.raw && !stopped ? { raw: r.raw } : {}), stop: stopped ? 'stopped' : r.stop, ms, engine: engineOf(eng) }, 'spryzen', tier);
      if (stopped) { emit('stopped', {}); return; }
      if (r.stop === 'refusal') { emit('notice', { message: SZ.BRAND + ' не стал отвечать на этот запрос.' }); }
      if (!calls.length) { emit('done', { usage: r.usage }); return; }
      emit('calls', { calls: calls.map((c) => ({ id: c.id, name: c.name, args: c.args, bad: !!c.bad })) });
      const ex = await execCalls(calls, ctx, emit);
      if (ex.waiting.length) {
        db.prepare('UPDATE ai_chats SET pending = ? WHERE id = ?').run(JSON.stringify({ results: ex.results, waiting: ex.waiting }), chat.id);
        emit('confirm', { calls: ex.waiting.map((c) => ({ id: c.id, name: c.name, args: c.args, mod: c.mod, description: c.description })) });
        return;
      }
      addMsg(chat.id, 'tool', { results: ex.results });
      if (ac.signal.aborted) { emit('stopped', {}); return; }
    }
    emit('notice', { message: 'Слишком много шагов подряд — остановился. Напиши «продолжай», если нужно.' });
    emit('done', {});
  } finally { running.delete(chat.id); }
}

/** разовый ответ без истории и действий (кнопки «✨» в разделах: переписать, пересказать, перевести…) */
/** модель по умолчанию: из настроек; если там пусто — из последнего чата, иначе первый подключённый провайдер */
function defaultModel() {
  const s = raw();
  const ok = (id) => { const d = P.PROVIDERS[id], p = s.providers[id] || {}; return !!d && (d.noKey ? !!p.on : !!p.key); };
  if (s.provider && s.model && ok(s.provider)) return { prov: s.provider, mdl: s.model };
  const c = db.prepare("SELECT provider, model FROM ai_chats WHERE provider != '' AND model != '' ORDER BY updated DESC LIMIT 20").all().find((r) => ok(r.provider));
  if (c) return { prov: c.provider, mdl: c.model };
  const id = Object.keys(P.PROVIDERS).find(ok);
  if (!id) return { prov: '', mdl: '' };
  const p = s.providers[id] || {};
  return { prov: id, mdl: (id === s.provider && s.model) || (p.favorites || [])[0] || P.PROVIDERS[id].suggest || (p.models || [])[0] || '' };
}
export async function quick({ prompt, text = '', model, system } = {}, emit = () => {}, signal, guest = false) {
  const s = raw();
  const tier = SZ.TIERS[model] ? model : SZ.DEFAULT_TIER;
  const engs = enginesFor(tier);
  if (!engs.length) fail(400, SZ.brandError(tier, { code: 'nokey' }), 'nokey');
  if (!String(prompt || '').trim()) fail(400, 'Пустой запрос');
  const msg = String(prompt) + (text ? '\n\n<text>\n' + short(text, 150000) + '\n</text>' : '');
  const task = system || 'Выполни просьбу над текстом и верни только результат — без вступлений и пояснений, если о них не просили. Сохраняй язык и разметку markdown исходного текста.';
  const sys = SZ.identity(guest ? '' : brandOf(s).prompt, tier) + '\n\n# Задача\n' + task;
  let r;
  try {
    ({ r } = await viaEngines(tier, engs, () => ({ system: sys, messages: [{ role: 'user', content: { text: msg } }], tools: [], effort: s.effort || undefined, fallbacks: s.fallbacks }),
      { text: (d) => emit('text', { d }) }, signal));
  } catch (e) { if (signal && signal.aborted) throw e; fail(502, SZ.brandError(tier, e)); }
  emit('done', { usage: r.usage });
  return r.text;
}

/** ответ целиком (для Telegram): ход агента, опасные действия — только из браузера */
export async function ask(text, reqCtx = {}) {
  let chat = db.prepare("SELECT * FROM ai_chats WHERE module = 'telegram' ORDER BY updated DESC LIMIT 1").get();
  if (!chat || Date.now() - chat.updated > 6 * 3600e3) chat = chatRow(createChat({ module: 'telegram', title: 'Telegram · ' + new Date().toLocaleDateString('ru-RU', { timeZone: tz() }) }).id);
  let out = '', confirm = null, error = null;
  await turn(chat.id, { text }, (ev, d) => { if (ev === 'text') out += d.d; if (ev === 'step') out = out ? out + '\n' : ''; if (ev === 'confirm') confirm = d.calls; if (ev === 'error') error = d.message; }, reqCtx);
  return { chat: chat.id, text: out.trim(), confirm, error };
}
