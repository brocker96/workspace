// Тест VPN 6b на настоящем Xray: почасовая история и графики, лимит (ключ уходит из Xray на лету и возвращается),
// новый месяц, срок, оповещения в Telegram с кнопками (+10 ГБ, обнулить, +30 дней), /vpn в боте, строки в сводке,
// VPN для гостей (свои устройства, лимит по умолчанию, чужое не видно, забрали VPN — туннель закрылся).
// Нужен xray: WS_XRAY_BIN=/путь/к/xray (и curl, openssl).   Запуск: WS_XRAY_BIN=… node test/vpn-limits.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import https from 'node:https'; import http from 'node:http';
import { spawn, execFileSync, execFile } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8816, BASE = 'http://127.0.0.1:' + PORT;
const P = { api: 18189, vpn: 18570, dest: 18569, web: 18191, tg: 9322, s1: 18271, s2: 18272 };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpnl-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const procs = [];
let log = '';

/* ---------- окружение: чужой сайт для Reality, сайт «в интернете», фейковый Telegram ---------- */
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=dest.test',
  '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
const dest = https.createServer({ key: fs.readFileSync(path.join(DATA, 'k.pem')), cert: fs.readFileSync(path.join(DATA, 'c.pem')), minVersion: 'TLSv1.3', ALPNProtocols: ['h2', 'http/1.1'] }, (q, r) => r.end('x')).listen(P.dest, '127.0.0.1');
const BIG = Buffer.alloc(2 << 20, 7);
const web = http.createServer((q, r) => r.end(q.url === '/big' ? BIG : 'hello-through-vpn\n')).listen(P.web, '127.0.0.1');
const sent = [], calls = [], updates = [];
let upd = 1, waiter = null;
const tg = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  const j = body ? JSON.parse(body) : {};
  const method = req.url.split('/').pop();
  calls.push({ method, body: j });
  const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, result })); };
  if (method === 'getUpdates') {
    const take = () => updates.splice(0).filter((u) => u.update_id >= (j.offset || 0));
    let list = take();
    if (!list.length) { await new Promise((r) => { waiter = r; setTimeout(r, 600); }); list = take(); }
    return reply(list);
  }
  if (method === 'sendMessage') { sent.push(j); return reply({ message_id: sent.length, chat: { id: j.chat_id }, text: j.text }); }
  reply(true);
}).listen(P.tg, '127.0.0.1');
const push = (u) => { updates.push({ update_id: upd++, ...u }); if (waiter) waiter(); };
const waitFor = async (fn, what, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = await fn(); if (x) return x; await sleep(150); } throw new Error('не дождался: ' + what); };
let cbn = 0;
async function press(data) {
  const id = 'cb' + ++cbn;
  push({ callback_query: { id, from: { id: 111 }, data, message: { message_id: 5, chat: { id: 111 }, text: 'x' } } });
  return (await waitFor(() => calls.find((c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === id), 'ответ на кнопку ' + data)).body.text;
}
const msgWith = (re, from = 0) => waitFor(() => sent.slice(from).find((m) => re.test(m.text)), 'сообщение ' + re);

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '1:TEST', TELEGRAM_API: 'http://127.0.0.1:' + P.tg, WS_RUNNER_SOCKET: '', TZ: 'UTC',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: String(P.api), WS_XRAY_ALLOW_LOCAL: String(P.web), WS_VPN_TICK_MS: '700' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) {
  for (const p of procs) p.kill();
  srv.kill(); dest.close(); web.close(); tg.close(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2500));
  process.exit(c);
}
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
function client() {
  const c = { cookie: '' };
  c.api = async (m, p, b) => {
    const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; try { j = await r.json(); } catch { j = {}; } j._status = r.status; return j;
  };
  return c;
}
const own = client(), g = client();
const curl = (socks, url) => new Promise((res) => execFile('curl', ['-sS', '--noproxy', '', '--max-time', '5', '--socks5-hostname', '127.0.0.1:' + socks, url],
  { encoding: 'buffer', maxBuffer: 8 << 20 }, (e, out) => res(e ? null : out)));
const hello = async (socks) => (await curl(socks, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n';
async function startClient(sub, socks) {
  const cfg = await (await fetch(sub + '?format=json')).json();
  cfg.inbounds = [{ listen: '127.0.0.1', port: socks, protocol: 'socks', settings: { udp: true } }];
  const f = path.join(DATA, 'cli-' + socks + '.json');
  fs.writeFileSync(f, JSON.stringify(cfg));
  procs.push(spawn(XRAY, ['run', '-c', f], { stdio: 'ignore' }));
  await sleep(700);
}
const dev = async (id, c = own) => (await c.api('GET', 'vpn')).devices.find((d) => d.id === id);
const GB = 1024 ** 3;

try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  await own.api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });
  await own.api('PUT', 'vpn', { enabled: true, port: P.vpn, sni: 'dest.test', target: '127.0.0.1:' + P.dest, host: '127.0.0.1' });
  const a = await own.api('POST', 'vpn/devices', { name: 'iPhone', platform: 'ios' });
  const A = a.device.id;
  await startClient(a.sub, P.s1);
  ok(await hello(P.s1), 'устройство без лимита работает');

  /* ---------- история и графики ---------- */
  ok((await curl(P.s1, 'http://127.0.0.1:' + P.web + '/big'))?.length === BIG.length, 'скачали 2 МБ через VPN');
  await waitFor(async () => (await dev(A)).used >= BIG.length, 'счётчик лимита');
  let s = await own.api('GET', 'vpn/stats?range=24h');
  ok(s.times.length === 24 && s.down.reduce((x, y) => x + y, 0) >= BIG.length && s.devices[0].id === A && s.nodes[0].id === 0, 'статистика за сутки: 24 часа, трафик устройства и сервера');
  ok((await own.api('GET', 'vpn/stats?range=7d')).times.length === 168 && (await own.api('GET', 'vpn/stats?range=30d')).times.length === 30, 'неделя — по часам, месяц — по дням');
  ok((await own.api('GET', 'vpn/stats?range=30d&device=' + A)).total.down >= BIG.length, 'статистика одного устройства');

  /* ---------- лимит ---------- */
  await own.api('PUT', 'vpn/devices/' + A, { limit: 2.4 * 2 ** 20, period: 'month', resetUsed: true });
  ok((await dev(A)).used === 0 && (await dev(A)).limit === Math.round(2.4 * 2 ** 20), 'лимит 2,4 МБ в месяц, счётчик обнулён');
  let from = sent.length;
  await curl(P.s1, 'http://127.0.0.1:' + P.web + '/big');
  let m = await msgWith(/израсходовано \d+% лимита/, from);
  ok(/iPhone/.test(m.text) && m.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'vl:' + A), 'оповещение: 80% лимита, с кнопкой «+10 ГБ»');
  await curl(P.s1, 'http://127.0.0.1:' + P.web + '/big');
  m = await msgWith(/лимит исчерпан/, from);
  ok(/Устройство отключено до 1-го числа/.test(m.text) && m.disable_notification === false, 'оповещение: лимит исчерпан (громко)');
  await waitFor(async () => (await dev(A)).status === 'limit', 'статус «лимит»');
  ok(!(await hello(P.s1)), 'лимит исчерпан — туннель закрыт (ключ убран из Xray на лету)');
  ok((await (await fetch(a.sub, { headers: { 'user-agent': 'HiddifyNext/2' } })).text()) === '', 'подписка без ключей, пока лимит исчерпан');
  from = sent.length;
  ok(/Лимит «iPhone»: 10/.test(await press('vl:' + A)), 'кнопка «+10 ГБ» в Telegram');
  await waitFor(() => hello(P.s1), 'туннель после +10 ГБ');
  ok((await dev(A)).limit === Math.round(2.4 * 2 ** 20) + 10 * GB, 'лимит увеличен, устройство снова работает');
  await msgWith(/«iPhone» снова работает/, from);
  ok(true, 'в Telegram: «снова работает»');

  /* ---------- новый месяц: счётчик «в месяц» обнуляется сам ---------- */
  await own.api('PUT', 'vpn/devices/' + A, { limit: 1 << 20 });
  await waitFor(async () => (await dev(A)).status === 'limit', 'снова лимит');
  const sdb = new DatabaseSync(path.join(DATA, 'workspace.sqlite'));
  sdb.prepare("UPDATE vpn_devices SET used_month = '2000-01' WHERE id = ?").run(A); sdb.close();
  await waitFor(() => hello(P.s1), 'туннель в новом месяце');
  ok((await dev(A)).used < 100000 && (await dev(A)).status === 'ok', 'новый месяц: счётчик с нуля, устройство вернулось само');
  await own.api('PUT', 'vpn/devices/' + A, { limit: 0 });
  // обнулить счётчик
  await own.api('PUT', 'vpn/devices/' + A, { limit: 1 << 20, period: 'total' });
  await curl(P.s1, 'http://127.0.0.1:' + P.web + '/big');
  await waitFor(async () => (await dev(A)).status === 'limit', 'лимит «всего»');
  ok(/обнулён/.test(await press('vr:' + A)), 'кнопка «обнулить счётчик»');
  await waitFor(() => hello(P.s1), 'туннель после обнуления');
  ok((await dev(A)).used < 1 << 20, 'обнулили — работает');
  await own.api('PUT', 'vpn/devices/' + A, { limit: 0 });

  /* ---------- срок ---------- */
  from = sent.length;
  await own.api('PUT', 'vpn/devices/' + A, { expires: Date.now() + 2 * 864e5 });
  m = await msgWith(/срок заканчивается/, from);
  ok(m.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'vx:' + A), 'оповещение: срок заканчивается, кнопка «+30 дней»');
  await own.api('PUT', 'vpn/devices/' + A, { expires: Date.now() - 1000 });
  await msgWith(/срок вышел/, from);
  await waitFor(async () => !(await hello(P.s1)), 'туннель закрыт по сроку');
  ok((await dev(A)).status === 'expired', 'срок вышел: статус и туннель закрыт');
  ok(/до \d+/.test(await press('vx:' + A)), 'кнопка «+30 дней»');
  await waitFor(() => hello(P.s1), 'туннель после продления');
  ok((await dev(A)).expires > Date.now() + 29 * 864e5, 'продлено на 30 дней от сегодня, работает');
  ok((await own.api('PUT', 'vpn/devices/' + A, { expires: 'завтра' }))._status === 400 && (await own.api('PUT', 'vpn/devices/' + A, { period: 'week' }))._status === 400, 'кривой срок и период — отказ');
  await own.api('PUT', 'vpn/devices/' + A, { expires: null });

  /* ---------- бот /vpn ---------- */
  from = sent.length;
  push({ message: { message_id: 1, chat: { id: 111 }, from: { id: 111 }, text: '/vpn' } });
  m = await msgWith(/VPN работает/, from);
  ok(/iPhone/.test(m.text) && /Сегодня ↓/.test(m.text) && m.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'vd:' + A), '/vpn: состояние, трафик за сегодня, устройства и кнопки');
  ok(/выключено/.test(await press('vd:' + A)), 'кнопка «выключить устройство»');
  ok(calls.some((c) => c.method === 'editMessageText' && /⏸ iPhone/.test(c.body.text)), 'сообщение /vpn обновилось');
  await waitFor(async () => !(await hello(P.s1)), 'выключено из бота');
  ok(/включено/.test(await press('ve:' + A)), 'кнопка «включить»');
  await waitFor(() => hello(P.s1), 'включено из бота');
  ok(true, 'выключение и включение из бота работают на лету');
  ok(/🛡 <b>VPN<\/b>: за сутки/.test((await own.api('GET', 'monitor/summary')).html), 'в вечерней сводке есть строка VPN');

  /* ---------- гости ---------- */
  let r = await own.api('POST', 'guests', { username: 'friend', vpn: { max: 1, limit: 5 * GB } });
  const gid = r.guest.id;
  ok(r.guest.vpn.max === 1, 'гость заведён с VPN на одно устройство');
  const token = new URL(r.link.replace('#/', '')).searchParams.get('token');
  r = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: r.ticket, code: code(r.secret) });
  ok((await g.api('GET', 'state')).user.vpn === 1, 'гость вошёл, в профиле — VPN');
  r = await g.api('GET', 'vpn');
  ok(r.guest && r.devices.length === 0 && r.max === 1 && !r.publicKey && !r.nodes, 'гость видит только своё: ни настроек, ни ключей сервера');
  r = await g.api('POST', 'vpn/devices', { name: 'Телефон друга', platform: 'android', limit: 0 });
  const G = r.device.id;
  ok(r.device.limit === 5 * GB && r.device.period === 'month' && r.sub, 'устройство гостя: лимит по умолчанию 5 ГБ в месяц, своя ссылка');
  ok((await g.api('POST', 'vpn/devices', { name: 'Ещё' }))._status === 400, 'больше разрешённого — нельзя');
  ok((await g.api('GET', 'vpn/devices/' + A))._status === 404 && (await g.api('DELETE', 'vpn/devices/' + A))._status === 404 && (await g.api('GET', 'vpn/stats?device=' + A))._status === 404, 'чужие устройства гостю не видны');
  await g.api('PUT', 'vpn/devices/' + G, { name: 'Мой телефон', limit: 0, disabled: true, nodes: [] });
  r = await dev(G, g);
  ok(r.name === 'Мой телефон' && r.limit === 5 * GB && !r.disabled && r.nodes === null, 'гость может переименовать, но не снять лимит, не выключить и не тронуть серверы');
  ok((await g.api('PUT', 'vpn', { enabled: false }))._status === 403 && (await g.api('POST', 'vpn/nodes', {}))._status === 403, 'настройки VPN и узлы гостю закрыты');
  const gs = (await g.api('GET', 'vpn/devices/' + G)).sub;
  await startClient(gs, P.s2);
  ok(await hello(P.s2), 'VPN гостя работает');
  await curl(P.s2, 'http://127.0.0.1:' + P.web + '/');
  await sleep(1600);
  s = await g.api('GET', 'vpn/stats?range=24h');
  ok(s.devices.every((d) => d.id === G) && s.nodes.length === 0, 'статистика гостя — только его устройства');
  ok((await own.api('GET', 'vpn')).devices.find((d) => d.id === G).guest === 'friend', 'владелец видит устройство гостя с подписью');
  await own.api('PUT', 'guests/' + gid, { vpn: { max: 0, limit: 0 } });
  await waitFor(async () => !(await hello(P.s2)), 'туннель гостя закрыт');
  ok((await g.api('GET', 'vpn'))._status === 403 && (await own.api('GET', 'vpn')).devices.find((d) => d.id === G).status === 'user', 'забрали VPN у гостя — туннель закрыт сразу, раздел закрыт');
  await own.api('PUT', 'guests/' + gid, { vpn: { max: 1 } });
  await waitFor(() => hello(P.s2), 'туннель гостя вернулся');
  ok(true, 'вернули VPN — туннель гостя снова работает');
  await own.api('DELETE', 'guests/' + gid);
  await waitFor(async () => !(await hello(P.s2)), 'ключ удалённого гостя');
  ok(!(await own.api('GET', 'vpn')).devices.some((d) => d.id === G), 'гостя удалили — его устройства и ключи ушли');
  ok(await hello(P.s1), 'устройство владельца всё это время работает');

  /* ---------- 6c: правила и подбор маскировки ---------- */
  let rr = await own.api('PUT', 'vpn/rules', { ads: true, ipv4: true, ruDirect: true, torrents: true });
  ok(rr.rules.ads && rr.rules.ipv4 && rr.rules.ruDirect, 'правила сохранены');
  const conf = JSON.parse(fs.readFileSync(path.join(DATA, 'xray', 'config.json'), 'utf8'));
  ok(conf.routing.rules.some((x) => (x.domain || []).includes('geosite:category-ads-all')) && conf.outbounds[0].streamSettings.sockopt.domainStrategy === 'UseIPv4', 'в конфиге Xray: реклама в блок, наружу по IPv4');
  await waitFor(async () => (await own.api('GET', 'vpn')).running, 'Xray поднялся с правилами');
  await waitFor(() => hello(P.s1), 'туннель с правилами');
  ok(true, 'Xray принял правила (geosite), туннель работает');
  const cj = await (await fetch(a.sub + '?format=json')).json();
  ok(cj.routing.rules.some((x) => (x.ip || []).includes('geoip:ru')) && cj.outbounds.some((o) => o.tag === 'direct'), 'конфиг клиента: российские сайты напрямую');
  fs.writeFileSync(path.join(DATA, 'cj.json'), JSON.stringify(cj));
  ok(/Configuration OK/.test(execFileSync(XRAY, ['run', '-test', '-c', path.join(DATA, 'cj.json')], { encoding: 'utf8' })), 'Xray принимает конфиг клиента с правилами');
  await own.api('PUT', 'vpn/rules', { ads: false, ipv4: false, ruDirect: false });
  ok(!JSON.parse(fs.readFileSync(path.join(DATA, 'xray', 'config.json'), 'utf8')).routing.rules.some((x) => x.domain), 'правила выключаются');
  rr = await own.api('POST', 'vpn/sni-check', { hosts: ['127.0.0.1:' + P.dest, '127.0.0.1:1', 'плохой хост;rm'] });
  ok(rr.results.length === 2 && rr.results[0].host === '127.0.0.1:' + P.dest && rr.results[0].good && rr.results[0].tls13 && rr.results[0].h2 && !rr.results[0].cert && rr.results[0].ms >= 0, 'подбор маскировки: TLS 1.3, h2, самоподписанный сертификат — виден, задержка');
  ok(rr.results[1].ok === false, 'недоступный сайт — внизу, «не ответил»');
  ok((await g.api('PUT', 'vpn/rules', { ads: true }))._status === 403 || (await g.api('PUT', 'vpn/rules', { ads: true }))._status === 401, 'правила гостю недоступны');

  console.log('\nВсе проверки лимитов, оповещений и гостей пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
