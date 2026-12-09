// Telegram: отправка сообщений тем, с кем бот работает (chat ID из настроек). Токен — только в конфиге сервера.
import { config } from './config.js';
import { getSetting } from './db.js';

export const telegramReady = () => !!config.telegramToken;
export const telegramChats = () => (getSetting('telegram.chats', []) || []).filter((c) => c && c.id);
export const isAllowedChat = (id) => telegramChats().some((c) => String(c.id) === String(id));

/** Вызов Bot API. timeout — в мс (для долгого опроса getUpdates больше). */
export async function call(method, body = {}, timeout = 10000) {
  if (!config.telegramToken) throw new Error('Токен бота не задан в конфиге сервера');
  const r = await fetch(config.telegramApi + '/bot' + config.telegramToken + '/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) { const e = new Error(j.description || 'Telegram ответил ошибкой ' + r.status); e.code = j.error_code || r.status; e.retryAfter = j.parameters && j.parameters.retry_after; throw e; }
  return j.result;
}
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** buttons: [[{text, data} | {text, url}]] → inline_keyboard */
export function keyboard(buttons) {
  if (!buttons || !buttons.length) return undefined;
  const rows = buttons.map((row) => row.filter(Boolean).map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: String(b.data).slice(0, 64) }))).filter((r) => r.length);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

/** Отправить одному чату. text — HTML (данные экранируй через tg.esc). */
export function send(chatId, text, { buttons, silent = false } = {}) {
  return call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4096), parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: silent, reply_markup: keyboard(buttons) });
}

// всё, что уходит в Telegram, — ещё и в уведомления Workspace (колокольчик, пуш); регистрирует notify.js
let hook = null;
export const onNotify = (fn) => { hook = fn; };
/** Отправить всем разрешённым чатам (и в уведомления Workspace; opts.app === false — только в Telegram).
 *  opts.mod / opts.url / opts.level — раздел, ссылка (#/…) и важность для уведомления. */
export async function notify(text, opts = {}) {
  if (hook && !opts.chats) { try { hook(text, opts); } catch { /* уведомления не должны ломать Telegram */ } }
  if (opts.tg === false) return { sent: 0 };
  if (!telegramReady()) return { sent: 0 };
  const chats = opts.chats || telegramChats();
  let sent = 0;
  const errors = [];
  for (const c of chats) {
    try { await send(c.id, text, opts); sent++; }
    catch (e) { errors.push(c.id + ': ' + e.message); }
  }
  if (errors.length) console.error('Telegram: ' + errors.join('; '));
  return { sent, errors };
}
export async function botInfo() {
  if (!telegramReady()) return null;
  try { const me = await call('getMe', {}); return { username: me.username, name: me.first_name }; } catch (e) { return { error: e.message }; }
}
export const tg = { esc: escHtml };
