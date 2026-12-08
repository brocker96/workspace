// Telegram-бот: долгий опрос getUpdates, команды и кнопки под оповещениями.
// Отвечает только чатам из «Настройки → Telegram». Чужим на /start подсказывает их chat ID — и всё.
import { call, send, isAllowedChat, telegramReady, tg, keyboard } from './telegram.js';
import { logEvent } from './db.js';
import * as M from './monitor.js';
import * as sys from './system.js';
import * as V from './vpn.js';
import * as N from './notes.js';
import * as T from './todo.js';
import * as FIN from './finance.js';
import * as L from './learn.js';
import * as AI from './ai.js';
import * as G from './gate.js';

const esc = tg.esc;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (n) => { const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 1 : 0) : Math.round(n)) + ' ' + u[i]; };
const pct = (x) => Math.round(x * 100) + '%';

const COMMANDS = [
  ['status', 'Сервер и проверки'], ['checks', 'Все проверки'], ['alerts', 'Открытые инциденты'],
  ['top', 'Самые прожорливые процессы'], ['vpn', 'VPN: устройства и трафик'], ['summary', 'Сводка за день'], ['tasks', 'Задачи на сегодня'], ['fin', 'Накопления: /fin +500 конверт'], ['task', 'Новая задача: /task текст завтра 18:00'], ['cards', 'Повторить карточки'], ['ai', 'Спросить ИИ: /ai вопрос'], ['today', 'Заметка дня'], ['unlock', 'Открыть панель на 30 минут (шлюз)'], ['mutes', 'Что заглушено'], ['help', 'Что я умею'],
];
const STATE_ICON = { up: '🟢', down: '🔴', pending: '⚪️', paused: '⏸' };

export const botState = { running: false, offset: 0, lastError: null, lastUpdate: 0 };
let stopped = false;

export function startBot() {
  if (!telegramReady() || botState.running) return;
  botState.running = true;
  call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
  loop();
}
export function stopBot() { stopped = true; }

async function loop() {
  let delay = 1000;
  while (!stopped) {
    try {
      const ups = await call('getUpdates', { offset: botState.offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, 65000);
      delay = 1000; botState.lastError = null;
      for (const u of ups) {
        botState.offset = u.update_id + 1;
        botState.lastUpdate = Date.now();
        await handle(u).catch((e) => console.error('bot:', e.message));
      }
    } catch (e) {
      botState.lastError = e.message;
      if (e.code === 409) await call('deleteWebhook', {}).catch(() => {});
      if (e.code === 401 || e.code === 404) { console.error('Telegram: токен не подошёл — бот выключен'); botState.running = false; return; }
      await sleep(e.retryAfter ? e.retryAfter * 1000 : delay);
      delay = Math.min(delay * 2, 60000);
    }
  }
  botState.running = false;
}

/* ---------- чужие ---------- */
const strangers = new Map();
async function stranger(chat, from) {
  const now = Date.now();
  if (now - (strangers.get(chat) || 0) < 60000 || strangers.size > 500) return;
  strangers.set(chat, now);
  logEvent('telegram-stranger', { ok: false, detail: chat + (from && from.username ? ' @' + from.username : '') });
  await send(chat, '🔒 Это личный бот Workspace.\nТвой chat ID: <code>' + esc(chat) + '</code>\n\nЕсли бот твой — добавь этот ID в Workspace → Настройки → Telegram.');
}

/* ---------- тексты ---------- */
function statusText() {
  const s = sys.snapshot();
  const st = M.statusSummary();
  const d = s.disk;
  const lines = [
    '🖥 <b>' + esc(s.hostname) + '</b> · аптайм ' + esc(M.dur(s.uptime * 1000)),
    'CPU ' + pct(s.cpu) + ' · память ' + pct(s.mem.used / s.mem.total) + ' (' + bytes(s.mem.used) + ' из ' + bytes(s.mem.total) + ')',
    d ? 'Диск ' + pct(d.used / d.total) + ' · свободно ' + bytes(d.free) : '',
    'Нагрузка: ' + s.load.map((x) => x.toFixed(2)).join(' '),
  ].filter(Boolean);
  const c = st.checks;
  if (c.total) {
    lines.push('', '🌐 Проверки: ' + c.up + ' из ' + (c.total - c.paused) + ' в норме');
    M.listChecks().filter((x) => x.state === 'down').forEach((x) => lines.push('🔴 ' + esc(x.name) + ' — ' + esc(x.lastError || 'не отвечает')));
  } else lines.push('', '🌐 Проверок пока нет — добавь в Workspace → Мониторинг');
  const open = st.alerts.crit + st.alerts.warn + st.alerts.info;
  lines.push(open ? '⚠️ Открыто инцидентов: ' + open : '✅ Открытых инцидентов нет');
  if (M.inQuiet()) lines.push('🌙 Сейчас тихие часы');
  return lines.join('\n');
}
const statusButtons = () => [[{ text: '🔄 Обновить', data: 'cmd:status' }, { text: '🌐 Проверки', data: 'cmd:checks' }], [{ text: '📊 Процессы', data: 'top' }, { text: '📋 Сводка', data: 'cmd:summary' }]];
function checksText() {
  const list = M.listChecks();
  if (!list.length) return '🌐 Проверок пока нет.\nДобавь сайты, порты, сервисы и cron-задачи в Workspace → Мониторинг.';
  return '🌐 <b>Проверки</b>\n\n' + list.map((c) => {
    const st = STATE_ICON[c.state] || '⚪️';
    const extra = c.state === 'down' ? esc(c.lastError || 'не отвечает') : [c.lastMs != null ? c.lastMs + ' мс' : null, c.up24 != null ? 'аптайм ' + (c.up24 * 100).toFixed(c.up24 < 1 ? 2 : 0) + '%' : null].filter(Boolean).join(' · ');
    return st + ' <b>' + esc(c.name) + '</b> · ' + esc(M.KIND_TITLE[c.kind]) + (c.mutedUntil ? ' 🔕' : '') + (extra ? '\n     ' + extra : '');
  }).join('\n');
}
function alertsText() {
  const { open } = M.listAlerts(0);
  if (!open.length) return '✅ Открытых инцидентов нет';
  const icon = { crit: '🔴', warn: '🟠', info: '🔵' };
  return '⚠️ <b>Открытые инциденты</b>\n\n' + open.map((a) => icon[a.level] + ' ' + esc(a.title) + '\n     уже ' + esc(M.dur(Date.now() - a.ts))).join('\n');
}
async function topText() {
  const p = await sys.processes(5);
  const row = (x, k) => '• <code>' + esc(x.name) + '</code> — ' + (k === 'cpu' ? Math.round(x.cpu * 100) + '%' : bytes(x.rss));
  return '📊 <b>Процессы</b> (всего ' + p.count + ')\n\n<b>CPU</b>\n' + p.byCpu.map((x) => row(x, 'cpu')).join('\n') + '\n\n<b>Память</b>\n' + p.byMem.map((x) => row(x, 'mem')).join('\n');
}
function mutesText() {
  const list = M.mutes();
  if (!list.length) return { text: '🔔 Ничего не заглушено' };
  return {
    text: '🔕 <b>Заглушено</b>\n\n' + list.map((m) => '• ' + esc(m.name) + ' — до ' + new Date(m.until).toLocaleString('ru-RU', { timeZone: M.getMonitorSettings().tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })).join('\n'),
    buttons: list.slice(0, 8).map((m) => [{ text: '🔔 Включить: ' + m.name.slice(0, 30), data: 'um:' + m.key }]),
  };
}
/* ---------- VPN ---------- */
const VPN_ICON = { ok: '⚪️', off: '⏸', limit: '⛔️', expired: '⌛️', user: '🚫' };
async function vpnText() {
  const o = await V.overview('');
  const t = V.today();
  const head = !o.installed ? '🛡 <b>VPN</b> · Xray не установлен' : !o.enabled ? '🛡 <b>VPN выключен</b>' : (o.running ? '🛡 <b>VPN работает</b>' : '🛡 <b>VPN не отвечает</b> 🔴') + ' · порт ' + o.port;
  const lines = [head, 'Сегодня ↓ ' + bytes(t.down) + ' ↑ ' + bytes(t.up)];
  if (o.devices.length) {
    lines.push('', '<b>Устройства</b> (в сети ' + o.devices.filter((d) => d.online && d.status === 'ok').length + ' из ' + o.devices.length + ')');
    for (const d of o.devices.slice(0, 30)) {
      const icon = d.status === 'ok' ? (d.online ? '🟢' : '⚪️') : VPN_ICON[d.status];
      const parts = [d.limit ? bytes(d.used) + ' из ' + bytes(d.limit) + (d.period === 'month' ? ' за месяц' : '') : bytes(d.up + d.down) + ' всего'];
      if (d.expires) parts.push((d.status === 'expired' ? 'срок вышел ' : 'до ') + new Date(d.expires).toLocaleDateString('ru-RU', { timeZone: M.getMonitorSettings().tz, day: 'numeric', month: 'short' }));
      if (d.status === 'limit') parts.push('лимит исчерпан');
      lines.push(icon + ' ' + esc(d.name) + (d.guest ? ' <i>(' + esc(d.guest) + ')</i>' : '') + ' — ' + esc(parts.join(' · ')));
    }
  } else lines.push('', 'Устройств пока нет — добавь в Workspace → VPN');
  if (o.nodes.length) lines.push('', '<b>Серверы</b>: ' + [(o.running ? '🟢 ' : '🔴 ') + esc(o.name), ...o.nodes.map((n) => (!n.enabled ? '⏸ ' : n.online ? '🟢 ' : n.state === 'installing' ? '🟡 ' : '🔴 ') + esc(n.name))].join(' · '));
  return lines.join('\n');
}
/** кнопки: выключить/включить устройство (не больше 12), обновить */
function vpnButtons() {
  const list = V.devices().slice(0, 12).map(V.view);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2).map((d) => ({ text: (d.disabled ? '▶️ ' : '⏸ ') + d.name.slice(0, 22), data: (d.disabled ? 've:' : 'vd:') + d.id })));
  rows.push([{ text: '🔄 Обновить', data: 'cmd:vpn' }]);
  return rows;
}
const editVpn = async (q) => call('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: await vpnText(), parse_mode: 'HTML', reply_markup: keyboard(vpnButtons()) }).catch(() => {});

const HELP = '👋 <b>Workspace-бот</b>\n\nПрисылаю оповещения мониторинга с кнопками: заглушить, проверить, перезапустить сервис, логи. Каждый вечер — сводка.\n' +
  'Просто напиши мне текст — он ляжет в заметки, в папку «Входящие».\n' +
  'ИИ — /ai вопрос или просьба: найдёт, создаст заметку или задачу, ответит. Опасное подтверждается в Workspace.\n' +
  'Карточки — /cards: покажу вопрос, ответ — по кнопке, оценишь — придёт следующая.\n' +
  'Задача — через /task: <code>/task Позвонить маме завтра в 18:00 !1 #дом</code> — в срок напомню.\n\n' +
  COMMANDS.map(([c, d]) => '/' + c + ' — ' + d.toLowerCase()).join('\n');

async function command(chat, cmd, args = '') {
  switch (cmd) {
    case 'start': case 'help': return send(chat, HELP);
    case 'status': return send(chat, statusText(), { buttons: statusButtons() });
    case 'checks': return send(chat, checksText(), { buttons: [[{ text: '🔄 Проверить все', data: 'ra' }]] });
    case 'alerts': return send(chat, alertsText());
    case 'top': return send(chat, await topText());
    case 'vpn': return send(chat, await vpnText(), { buttons: vpnButtons() });
    case 'summary': return send(chat, M.buildSummary());
    case 'today': {
      const n = N.daily();
      const text = n.enc ? '🔒 Заметка дня зашифрована — открой её в Workspace' : n.body.trim() || '(пока пусто)';
      return send(chat, '📅 <b>' + esc(n.title) + '</b>\n\n' + esc(text.length > 3500 ? text.slice(0, 3500) + '…' : text));
    }
    case 'tasks': { const t = T.todayText(); return send(chat, t.text, { buttons: T.todayButtons(t.list) }); }
    case 'task': case 'remind': {
      if (!args) return send(chat, '✍️ Напиши задачу после команды, например:\n<code>/task Оплатить интернет в пятницу !1</code>\n<code>/task Тренировка по будням в 7 утра</code>\n<code>/task Купить подарок 25 декабря #дом @Семья</code>');
      let t; try { t = T.create({ title: args }, { quick: true }); } catch (e) { return send(chat, '⚠️ ' + esc(e.message)); }
      const when = [T.human(t.due), t.at].filter(Boolean).join(' ');
      return send(chat, '✅ Задача: <b>' + esc(t.title) + '</b>' + (when ? '\n📅 ' + esc(when) + (t.at && t.notify ? ' — напомню' : '') : '') + (t.repeat ? ' 🔁' : ''),
        { silent: true, buttons: [[{ text: '✅ Готово', data: 'td:' + t.id }, { text: '🗑 Удалить', data: 'tx:' + t.id }]] });
    }
    case 'fin': case 'money': {
      if (!args) return send(chat, FIN.summaryText());
      let r; try { r = FIN.quickOp(args); } catch (e) { return send(chat, '⚠️ ' + esc(e.message)); }
      const o = FIN.overview();
      return send(chat, (r.op.amount > 0 ? '💵 Положил ' : '💸 Взял ') + FIN.fmt(Math.abs(r.op.amount), r.envelope.currency) + ' — <b>' + esc(r.envelope.name) + '</b>' + (r.op.note ? ' (' + esc(r.op.note) + ')' : '') +
        '\nВ конверте: ' + FIN.fmt(r.envelope.balance, r.envelope.currency) + '\nВсего: ' + FIN.fmt(o.total) + (o.goal.target ? ' · цель ' + Math.round(o.goal.pct * 100) + '%' : ''), { silent: true });
    }
    case 'cards': case 'learn': return sendCard(chat);
    case 'ai': {
      if (!args) return send(chat, 'Напиши вопрос после команды: <code>/ai что у меня на сегодня?</code>');
      await call('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => {});
      let r;
      try { r = await AI.ask(args, { ip: 'telegram' }); } catch (e) { return send(chat, '🤖 ' + esc(e.message)); }
      const body = (r.text || (r.error ? '⚠️ ' + r.error : '…')).slice(0, 3800);
      const extra = r.confirm ? '\n\n⏳ <b>Нужно подтверждение</b>: ' + esc(r.confirm.map((c) => c.name).join(', ')) + ' — открой Workspace → ИИ.' : '';
      return send(chat, '🤖 ' + esc(body) + extra);
    }
    case 'unlock': {
      if (!G.active()) return send(chat, '🔓 Шлюз выключен — панель и так открыта (вход по паролю и 2FA).');
      // ссылку открывают с того устройства, которое надо пустить: сервер запомнит его IP на 30 минут
      return send(chat, '🔑 <b>Аварийный вход</b>\nОткрой ссылку на устройстве, с которого хочешь зайти, — его IP пустят на 30 минут. Ссылка одноразовая и живёт 10 минут.\n\nВход всё равно по паролю и 2FA.',
        { buttons: [[{ text: '🔓 Открыть панель', url: G.unlockLink() }]] });
    }
    case 'mutes': { const m = mutesText(); return send(chat, m.text, { buttons: m.buttons }); }
    default: return send(chat, 'Не знаю такую команду. /help — что я умею.');
  }
}

/* ---------- учёба: карточки в Telegram ---------- */
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
async function sendCard(chat) {
  const q = L.queue({ limit: 1 }), c = q.cards[0];
  if (!c) {
    const g = L.game();
    return send(chat, '🎉 <b>На сегодня всё!</b>' + (q.stats.tomorrow ? '\nЗавтра ждут ' + q.stats.tomorrow + ' карт.' : '') + (g.streak ? '\n🔥 Серия: ' + g.streak + ' дн.' : '') + '\n\nНовые карточки — в Workspace → Учёба или строками «вопрос :: ответ» в заметках.');
  }
  return send(chat, cardFront(c, q.stats.today), { silent: true, buttons: [[{ text: '👀 Показать ответ', data: 'lv:' + c.id }]] });
}
const cardFront = (c, left) => '🃏 <b>' + esc(cut(c.front, 1500)) + '</b>' + (c.hint ? '\n💡 <i>' + esc(cut(c.hint, 300)) + '</i>' : '') + '\n\n<i>' + esc(cut(c.title, 80)) + (c.status === 'new' ? ' · новая' : '') + (left ? ' · осталось ' + left : '') + '</i>';
const cardBack = (c) => '🃏 <b>' + esc(cut(c.front, 1200)) + '</b>\n— — —\n' + esc(cut(c.back, 2000)) + (c.example ? '\n\n<i>' + esc(cut(c.example, 400)) + '</i>' : '');

/* ---------- обработка ---------- */
// групповой чат (id начинается с «-»): писать туда может любой участник, поэтому там — только оповещения и состояние.
// ИИ (он читает заметки и файлы), /unlock, заметки, задачи, карточки и VPN — только в личном чате с ботом
const isGroup = (chat) => String(chat).startsWith('-');
const GROUP_CMDS = new Set(['start', 'help', 'status', 'checks', 'alerts', 'summary', 'top', 'mutes']);
const GROUP_CB = /^(m:\d+:|um:|r:\d+$|ra$|x:|top$|cmd:status$)/;
async function handle(u) {
  if (u.message) {
    const msg = u.message, chat = msg.chat.id, text = (msg.text || '').trim();
    if (!isAllowedChat(chat)) { if (/^\/start\b/.test(text)) await stranger(chat, msg.from); return; }
    const m = /^\/(\w+)(?:@\w+)?/.exec(text);
    if (isGroup(chat)) {
      if (!m) return;
      if (!GROUP_CMDS.has(m[1].toLowerCase())) return send(chat, '🔒 В группе я только присылаю оповещения и показываю состояние. Остальное — в личном чате со мной.');
    }
    if (m) return command(chat, m[1].toLowerCase(), text.slice(m[0].length).trim());
    // обычный текст — в заметки («Входящие»); кнопка переносит его в заметку дня
    const n = text ? N.fromTelegram(text) : null;
    if (!n) return send(chat, 'Пришли текст — сохраню его в заметки. /help — что ещё я умею.');
    return send(chat, '📝 В заметках, во «Входящих»: <b>' + esc(n.title) + '</b>', { silent: true, buttons: [[{ text: '📅 В заметку дня', data: 'nd:' + n.id }]] });
  }
  if (u.callback_query) {
    const q = u.callback_query, chat = q.message && q.message.chat && q.message.chat.id;
    if (!isAllowedChat(chat) || (isGroup(chat) && !GROUP_CB.test(String(q.data || '')))) return call('answerCallbackQuery', { callback_query_id: q.id, text: 'Нет доступа' + (isGroup(chat) ? ': в группе — только оповещения' : '') }).catch(() => {});
    let answer = '';
    try { answer = (await callback(q, chat, String(q.data || ''))) || ''; }
    catch (e) { answer = '⚠️ ' + e.message; }
    return call('answerCallbackQuery', { callback_query_id: q.id, text: answer.slice(0, 190), show_alert: answer.length > 60 }).catch(() => {});
  }
}
const editKeyboard = (q, buttons) => call('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: keyboard(buttons) || { inline_keyboard: [] } }).catch(() => {});
const checkIdOf = (key) => { const m = /^(?:check|ssl|svc):(\d+)$/.exec(key); return m ? +m[1] : null; };

async function callback(q, chat, data) {
  let m;
  if ((m = /^nd:(\d+)$/.exec(data))) {
    let src; try { src = N.get(+m[1]); } catch { return 'Заметки уже нет'; }
    if (src.deleted) return 'Заметка уже в корзине';
    const day = N.daily();
    if (day.enc) return 'Заметка дня зашифрована — дописать в неё отсюда нельзя';
    const time = new Intl.DateTimeFormat('ru-RU', { timeZone: M.getMonitorSettings().tz, hour: '2-digit', minute: '2-digit' }).format(Date.now());
    N.update(day.id, { body: day.body.replace(/\s*$/, '') + '\n\n- ' + time + ' ' + src.body.replace(/\n/g, '\n  ') + '\n' });
    N.remove(src.id, { forever: true });
    await editKeyboard(q, []);
    await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: '📅 Дописал в заметку дня (' + day.title + ')' }).catch(() => {});
    return '📅 В заметке дня';
  }
  // карточки: показать ответ, оценить
  if ((m = /^lv:(\d+)$/.exec(data))) {
    const c = L.queue({ limit: 500 }).cards.find((x) => x.id === +m[1]);
    if (!c) { await editKeyboard(q, []); return 'Эту карточку уже повторил'; }
    const names = ['Снова', 'Трудно', 'Хорошо', 'Легко'];
    await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: cardBack(c), parse_mode: 'HTML',
      reply_markup: keyboard([[1, 2].map((g) => ({ text: names[g - 1] + ' · ' + c.preview[g], data: 'lg:' + c.id + ':' + g })), [3, 4].map((g) => ({ text: names[g - 1] + ' · ' + c.preview[g], data: 'lg:' + c.id + ':' + g }))]) }).catch(() => {});
    return '';
  }
  if ((m = /^lg:(\d+):([1-4])$/.exec(data))) {
    let r; try { r = L.review(+m[1], +m[2]); } catch (e) { await editKeyboard(q, []); return e.message; }
    await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: (+m[2] === 1 ? '🔁 ' : '✅ ') + esc(cut(r.front, 300)) + ' → ' + r.next, parse_mode: 'HTML' }).catch(() => {});
    await sendCard(chat);
    return '';
  }
  // задачи: готово, отложить, удалить
  if ((m = /^td:(\d+)$/.exec(data))) {
    let t; try { t = T.done(+m[1]); } catch { await editKeyboard(q, []); return 'Задачи уже нет'; }
    if (q.message.text && q.message.text.startsWith('📋')) { const x = T.todayText(); await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: x.text, parse_mode: 'HTML', reply_markup: keyboard(T.todayButtons(x.list)) }).catch(() => {}); }
    else await editKeyboard(q, []);
    return t.next ? '✅ Готово! Следующий раз — ' + T.human(t.next) : '✅ Готово: ' + t.title;
  }
  if ((m = /^ts:(\d+):(\d+|t)$/.exec(data))) {
    let t; try { t = T.snooze(+m[1], m[2] === 't' ? 'tomorrow' : +m[2]); } catch (e) { await editKeyboard(q, []); return e.message; }
    await editKeyboard(q, []);
    return m[2] === 't' ? '⏰ Напомню завтра в ' + t.at : '⏰ Напомню через ' + (m[2] === '60' ? 'час' : m[2] + ' мин');
  }
  if ((m = /^tx:(\d+)$/.exec(data))) {
    try { T.remove(+m[1]); } catch { /* уже нет */ }
    await editKeyboard(q, []);
    await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: '🗑 Задача удалена' }).catch(() => {});
    return 'Удалено';
  }
  if ((m = /^m:(\d+):(.+)$/.exec(data))) {
    const until = M.mute(m[2], +m[1]);
    await editKeyboard(q, [[{ text: '🔔 Включить снова', data: 'um:' + m[2] }]]);
    return '🔕 Заглушено до ' + new Date(until).toLocaleString('ru-RU', { timeZone: M.getMonitorSettings().tz, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
  }
  if ((m = /^um:(.+)$/.exec(data))) {
    M.mute(m[1], 0);
    if (q.message.text && q.message.text.startsWith('🔕')) { const t = mutesText(); await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: t.text, parse_mode: 'HTML', reply_markup: keyboard(t.buttons) }).catch(() => {}); }
    else await editKeyboard(q, M.alertButtons(m[1], checkIdOf(m[1])));
    return '🔔 Оповещения снова включены';
  }
  if ((m = /^r:(\d+)$/.exec(data))) {
    const c = await M.runCheck(+m[1]);
    if (!c) return 'Проверка удалена';
    return c.state === 'up' ? '🟢 ' + c.name + ': работает' + (c.last_ms != null ? ' · ' + c.last_ms + ' мс' : '') : '🔴 ' + c.name + ': ' + (c.last_error || 'не отвечает');
  }
  if (data === 'ra') {
    const list = M.listChecks().filter((c) => c.enabled && c.kind !== 'heartbeat');
    await Promise.all(list.map((c) => M.runCheck(c.id).catch(() => {})));
    await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: checksText(), parse_mode: 'HTML', reply_markup: keyboard([[{ text: '🔄 Проверить все', data: 'ra' }]]) }).catch(() => {});
    return 'Проверил ' + list.length;
  }
  if ((m = /^rs:(\d+)$/.exec(data))) {
    const c = M.getCheck(+m[1]);
    if (!c) return 'Проверка удалена';
    await editKeyboard(q, [[{ text: '✅ Да, перезапустить ' + c.target.slice(0, 30), data: 'rsy:' + c.id }], [{ text: '✖️ Отмена', data: 'x:check:' + c.id }]]);
    return 'Точно перезапустить ' + c.target + '?';
  }
  if ((m = /^rsy:(\d+)$/.exec(data))) {
    const c = M.getCheck(+m[1]);
    if (!c) return 'Проверка удалена';
    await editKeyboard(q, M.alertButtons('check:' + c.id, c.id));
    await M.serviceRestart(c.id);
    logEvent('service-restart', { detail: c.target + ' (из Telegram)' });
    setTimeout(async () => {
      const after = await M.runCheck(c.id).catch(() => null);
      if (after) send(chat, (after.state === 'up' ? '🟢 ' : '🔴 ') + '<b>' + esc(c.target) + '</b> после перезапуска: ' + (after.state === 'up' ? 'работает' : esc(after.last_error || 'не поднялся')), { silent: true }).catch(() => {});
    }, 6000);
    return '♻️ Перезапускаю ' + c.target + '…';
  }
  if ((m = /^x:(.+)$/.exec(data))) { await editKeyboard(q, M.alertButtons(m[1], checkIdOf(m[1]))); return 'Отменено'; }
  if ((m = /^lg:(\d+)$/.exec(data))) {
    const logs = await M.serviceLogs(+m[1], 40);
    const c = M.getCheck(+m[1]);
    const tail = logs.length > 3500 ? '…' + logs.slice(-3500) : logs;
    await send(chat, '📜 <b>' + esc(c.target) + '</b>\n<pre>' + esc(tail) + '</pre>', { silent: true });
    return '';
  }
  if (data === 'top') { await send(chat, await topText(), { silent: true }); return ''; }
  // VPN: выключить/включить устройство, +10 ГБ, обнулить счётчик, +30 дней
  if ((m = /^v([devrlx]):(\d+)$/.exec(data))) {
    const id = +m[2];
    let d; try { d = V.deviceOf(id); } catch { return 'Устройство удалено'; }
    const name = '«' + d.name + '»';
    switch (m[1]) {
      case 'd': await V.updateDevice(id, { disabled: true }, { detail: 'telegram' }); logEvent('vpn-device-off', { detail: d.name + ' (из Telegram)' }); await editVpn(q); return '⏸ ' + name + ' выключено';
      case 'e': await V.updateDevice(id, { disabled: false }, { detail: 'telegram' }); logEvent('vpn-device-on', { detail: d.name + ' (из Telegram)' }); await editVpn(q); return '▶️ ' + name + ' включено';
      case 'l': { const r = await V.addLimit(id, 10 * 1024 ** 3); await editKeyboard(q, null); return '➕ Лимит ' + name + ': ' + bytes(r.limit_bytes); }
      case 'r': await V.updateDevice(id, { resetUsed: true }, { detail: 'telegram' }); await editKeyboard(q, null); return '♻️ Счётчик ' + name + ' обнулён';
      case 'x': { const r = await V.extend(id, 30); await editKeyboard(q, null); return '➕ ' + name + ' до ' + new Date(r.expires).toLocaleDateString('ru-RU', { timeZone: M.getMonitorSettings().tz, day: 'numeric', month: 'long' }); }
      default: return 'Кнопка устарела';
    }
  }
  if ((m = /^cmd:(\w+)$/.exec(data))) {
    if (m[1] === 'vpn') { await editVpn(q); return 'Обновлено'; }
    if (m[1] === 'tasks') { const x = T.todayText(); await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: x.text, parse_mode: 'HTML', reply_markup: keyboard(T.todayButtons(x.list)) }).catch(() => {}); return 'Обновлено'; }
    if (m[1] === 'status') { await call('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: statusText(), parse_mode: 'HTML', reply_markup: keyboard(statusButtons()) }).catch(() => {}); return 'Обновлено'; }
    await command(chat, m[1]);
    return '';
  }
  return 'Кнопка устарела';
}
