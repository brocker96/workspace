// Telegram: отправка сообщений тем, с кем бот работает (chat ID из настроек). Токен — только в конфиге сервера.
import { config } from './config.js';
import { getSetting } from './db.js';

export const telegramReady = () => !!config.telegramToken;
export const telegramChats = () => (getSetting('telegram.chats', []) || []).filter((c) => c && c.id);

async function call(method, body) {
  if (!config.telegramToken) throw new Error('Токен бота не задан в конфиге сервера');
  const r = await fetch('https://api.telegram.org/bot' + config.telegramToken + '/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || 'Telegram ответил ошибкой ' + r.status);
  return j.result;
}
const escHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** Отправить всем разрешённым чатам. text — HTML (экранируй данные через tg.esc) */
export async function notify(text, opts = {}) {
  if (!telegramReady()) return { sent: 0 };
  const chats = opts.chats || telegramChats();
  let sent = 0;
  const errors = [];
  for (const c of chats) {
    try { await call('sendMessage', { chat_id: c.id, text, parse_mode: 'HTML', disable_web_page_preview: true }); sent++; }
    catch (e) { errors.push(c.id + ': ' + e.message); }
  }
  return { sent, errors };
}
export async function botInfo() {
  if (!telegramReady()) return null;
  try { const me = await call('getMe', {}); return { username: me.username, name: me.first_name }; } catch (e) { return { error: e.message }; }
}
export const tg = { esc: escHtml };
