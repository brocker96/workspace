// Тест мониторинга и бота: поднимает фейковый Telegram Bot API и сам Workspace в отдельной папке данных.
// Запуск: node test/monitor.mjs
process.removeAllListeners('warning');
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TG_PORT = 9311, WS_PORT = 8791;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-mon-'));
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- фейковый Telegram ---------- */
const sent = [], calls = [], updates = [];
let upd = 1, waiter = null;
const tgServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : {};
  const method = req.url.split('/').pop();
  calls.push({ method, body: j });
  const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, result })); };
  if (method === 'getUpdates') {
    const take = () => updates.splice(0).filter((u) => u.update_id >= (j.offset || 0));
    let list = take();
    if (!list.length) { await new Promise((r) => { waiter = r; setTimeout(r, 800); }); list = take(); }
    return reply(list);
  }
  if (method === 'sendMessage') { sent.push(j); return reply({ message_id: sent.length, chat: { id: j.chat_id }, text: j.text }); }
  if (method === 'getMe') return reply({ username: 'test_ws_bot', first_name: 'WS' });
  reply(true);
});
await new Promise((r) => tgServer.listen(TG_PORT, '127.0.0.1', r));
const push = (u) => { updates.push({ update_id: upd++, ...u }); if (waiter) waiter(); };
const waitFor = async (fn, ms = 8000, what = '') => { const t = Date.now(); while (Date.now() - t < ms) { const x = fn(); if (x) return x; await sleep(100); } throw new Error('не дождался: ' + what); };

/* ---------- Workspace ---------- */
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(WS_PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '1:TEST', TELEGRAM_API: 'http://127.0.0.1:' + TG_PORT, TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
function cleanup(code = 0) { srv.kill(); tgServer.close(); fs.rmSync(DATA, { recursive: true, force: true }); if (code) console.error(log.slice(-2000)); process.exit(code); }
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });
await waitFor(() => /слушает/.test(log), 8000, 'старт сервера');

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; throw e; } return j;
}
const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
ok(cookie, 'владелец создан, есть сессия');
await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });

/* ---------- проверки ---------- */
const mk = (b) => api('POST', 'monitor/checks', b);
const up = (await mk({ kind: 'http', name: 'Сам Workspace', target: BASE + '/api/state', interval: 30, cfg: { keyword: 'setup' } })).check;
const down = (await mk({ kind: 'http', name: 'Мёртвый сайт', target: 'http://127.0.0.1:59998/', interval: 30, cfg: { retries: 1, timeout: 2 } })).check;
const kw = (await mk({ kind: 'http', name: 'Нет слова', target: BASE + '/api/state', interval: 30, cfg: { keyword: 'нет-такого-слова', retries: 1 } })).check;
const tcp = (await mk({ kind: 'tcp', name: 'Порт API', target: '127.0.0.1:' + WS_PORT, interval: 30 })).check;
const hbRes = await mk({ kind: 'heartbeat', name: 'Бэкап', interval: 3600 });
const svc = (await mk({ kind: 'service', name: 'Несуществующий', target: 'nope-workspace-test.service', interval: 30 })).check;
ok(hbRes.hbUrl && hbRes.hbUrl.includes('/hb/'), 'heartbeat получил URL');
for (const bad of [{ kind: 'http', name: 'x', target: 'ftp://a' }, { kind: 'tcp', name: 'x', target: 'nohost' }, { kind: 'service', name: 'x', target: '-rf' }, { kind: 'http', name: '', target: 'https://a.b' }]) {
  let err = null; try { await mk(bad); } catch (e) { err = e; }
  ok(err && err.status === 400, 'отклонено: ' + JSON.stringify(bad));
}

const byId = async () => Object.fromEntries((await api('GET', 'monitor/checks')).checks.map((c) => [c.id, c]));
await waitFor(() => sent.some((m) => m.text.includes('Мёртвый сайт')), 8000, 'оповещение о мёртвом сайте');
const cs = await waitFor(async () => null, 10, '').catch(() => null) || await (async () => { await sleep(1500); return byId(); })();
ok(cs[up.id].state === 'up' && cs[up.id].lastMs != null, 'живой сайт — up, есть время ответа');
ok(cs[down.id].state === 'down' && /отклонено/i.test(cs[down.id].lastError), 'мёртвый сайт — down: ' + cs[down.id].lastError);
ok(cs[kw.id].state === 'down' && /нет «/.test(cs[kw.id].lastError), 'ключевое слово не найдено — down');
ok(cs[tcp.id].state === 'up', 'TCP-порт — up');
ok(cs[svc.id].state === 'down', 'несуществующий сервис — down: ' + cs[svc.id].lastError);
ok(cs[hbRes.check.id].state === 'pending', 'heartbeat ждёт первого сигнала');

const alertMsg = sent.find((m) => m.text.includes('Мёртвый сайт'));
ok(alertMsg.text.startsWith('🔴') && alertMsg.chat_id === '111', 'оповещение 🔴 ушло в разрешённый чат');
const kb = alertMsg.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
ok(kb.includes('m:60:check:' + down.id) && kb.includes('r:' + down.id), 'у оповещения кнопки «заглушить» и «проверить»');
const svcMsg = sent.find((m) => m.text.includes('Несуществующий'));
ok(svcMsg && svcMsg.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'rs:' + svc.id), 'у сервиса кнопка «перезапустить»');
const n1 = sent.filter((m) => m.text.includes('Мёртвый сайт')).length;
await api('POST', 'monitor/checks/' + down.id + '/run');
await api('POST', 'monitor/checks/' + down.id + '/run');
ok(sent.filter((m) => m.text.includes('Мёртвый сайт')).length === n1, 'повторные падения не спамят');

/* heartbeat */
const hbToken = hbRes.check.target;
let r = await fetch(BASE + '/hb/' + hbToken); ok(r.status === 200 && (await r.text()).startsWith('OK'), 'heartbeat GET принят');
r = await fetch(BASE + '/hb/' + hbToken, { method: 'POST' }); ok(r.status === 200, 'heartbeat POST без CSRF-заголовка принят');
r = await fetch(BASE + '/hb/wrong-token-1234567'); ok(r.status === 404, 'чужой токен — 404');
ok((await byId())[hbRes.check.id].state === 'up', 'heartbeat — up');

/* восстановление: чиним «Нет слова» и ждём 🟢 */
await api('PUT', 'monitor/checks/' + kw.id, { name: 'Нет слова', target: BASE + '/api/state', interval: 30, cfg: { keyword: 'version', retries: 1 } });
await api('POST', 'monitor/checks/' + kw.id + '/run');
await waitFor(() => sent.some((m) => m.text.startsWith('🟢') && m.text.includes('Нет слова')), 5000, 'сообщение о восстановлении');
ok(true, 'после починки пришло 🟢 с длительностью');
ok(sent.find((m) => m.text.startsWith('🟢') && m.text.includes('Нет слова')).text.includes('Длилось'), 'в восстановлении есть «Длилось»');

/* ---------- бот ---------- */
const before = sent.length;
push({ message: { message_id: 1, chat: { id: 111 }, from: { id: 111 }, text: '/status' } });
await waitFor(() => sent.slice(before).find((m) => m.text.includes('Проверки')), 5000, 'ответ на /status');
ok(true, '/status отвечает');
push({ message: { message_id: 2, chat: { id: 111 }, from: { id: 111 }, text: '/checks' } });
const chk = await waitFor(() => sent.slice(before).find((m) => m.text.includes('<b>Проверки</b>')), 5000, '/checks');
ok(chk.text.includes('Мёртвый сайт') && chk.text.includes('🔴'), '/checks показывает статусы');
push({ message: { message_id: 3, chat: { id: 111 }, from: { id: 111 }, text: '/top' } });
await waitFor(() => sent.slice(before).find((m) => m.text.includes('Процессы')), 5000, '/top');
ok(true, '/top показывает процессы');
push({ message: { message_id: 4, chat: { id: 999 }, from: { id: 999, username: 'stranger' }, text: '/status' } });
push({ message: { message_id: 5, chat: { id: 999 }, from: { id: 999 }, text: '/start' } });
const str = await waitFor(() => sent.find((m) => String(m.chat_id) === '999'), 5000, 'ответ чужому на /start');
ok(str.text.includes('999') && !str.text.includes('Проверки'), 'чужому — только его chat ID, без данных');
ok(sent.filter((m) => String(m.chat_id) === '999').length === 1, 'на /status от чужого — тишина');

push({ callback_query: { id: 'cb1', from: { id: 111 }, data: 'm:60:check:' + down.id, message: { message_id: 7, chat: { id: 111 }, text: '🔴 x' } } });
await waitFor(() => calls.find((c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === 'cb1'), 5000, 'ответ на кнопку');
ok(calls.find((c) => c.body.callback_query_id === 'cb1').body.text.includes('Заглушено'), 'кнопка «заглушить» отвечает');
ok((await byId())[down.id].mutedUntil > Date.now(), 'проверка заглушена');
ok(calls.some((c) => c.method === 'editMessageReplyMarkup' && JSON.stringify(c.body).includes('um:check:' + down.id)), 'под сообщением появилась «включить снова»');
push({ callback_query: { id: 'cb2', from: { id: 999 }, data: 'm:60:sys:cpu', message: { message_id: 8, chat: { id: 999 } } } });
await waitFor(() => calls.find((c) => c.body.callback_query_id === 'cb2'), 5000, 'чужая кнопка');
ok(calls.find((c) => c.body.callback_query_id === 'cb2').body.text === 'Нет доступа', 'чужие кнопки не работают');
push({ callback_query: { id: 'cb3', from: { id: 111 }, data: 'r:' + up.id, message: { message_id: 9, chat: { id: 111 } } } });
await waitFor(() => calls.find((c) => c.body.callback_query_id === 'cb3'), 5000, 'проверить');
ok(calls.find((c) => c.body.callback_query_id === 'cb3').body.text.includes('работает'), 'кнопка «проверить» отвечает статусом');

/* ---------- настройки, сводка, обзор ---------- */
let err = null;
try { await api('PUT', 'monitor/settings', { settings: { quiet: { from: '25:00' } } }); } catch (e) { err = e; }
ok(err && err.status === 400, 'неверное время тихих часов отклонено');
const s = (await api('PUT', 'monitor/settings', { settings: { rules: { cpu: { limit: 150 } }, quiet: { on: true, from: '00:00', to: '23:59' } } })).settings;
ok(s.rules.cpu.limit === 100 && s.quiet.on, 'настройки сохраняются, значения ограничены');
await api('POST', 'monitor/checks/' + kw.id + '/run');
const b2 = sent.length;
await api('PUT', 'monitor/checks/' + kw.id, { name: 'Нет слова', target: BASE + '/api/state', interval: 30, cfg: { keyword: 'zzz-none', retries: 1 } });
await api('POST', 'monitor/checks/' + kw.id + '/run');
const quietMsg = await waitFor(() => sent.slice(b2).find((m) => m.text.includes('Нет слова')), 5000, 'оповещение в тихие часы');
ok(quietMsg.disable_notification === false, 'критичное в тихие часы — со звуком (loudCritical)');
await api('PUT', 'monitor/settings', { settings: { quiet: { loudCritical: false } } });
await api('POST', 'monitor/summary/send');
const sum = await waitFor(() => sent.find((m) => m.text.startsWith('📋')), 5000, 'сводка');
ok(sum.text.includes('Проверки') && sum.disable_notification === true, 'сводка ушла, в тихие часы — без звука');
const ov = await api('GET', 'monitor/overview?range=1h');
ok(Array.isArray(ov.series) && Array.isArray(ov.ports) && ov.ports.some((p) => p.port === WS_PORT), 'обзор: ряды и открытые порты');
const al = await api('GET', 'monitor/alerts');
ok(al.open.some((a) => a.key === 'check:' + down.id) && al.recent.some((a) => a.title.includes('Нет слова')), 'инциденты: открытые и закрытые');
await api('DELETE', 'monitor/checks/' + down.id);
ok(!(await api('GET', 'monitor/alerts')).open.some((a) => a.key === 'check:' + down.id), 'удаление закрывает инциденты');
const pr = await api('GET', 'monitor/processes');
ok(pr.byCpu.length > 0 && pr.byMem[0].rss > 0, 'список процессов');

console.log('ВСЁ ПРОШЛО');
cleanup(0);
