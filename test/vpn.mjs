// Тест VPN на настоящем Xray: Workspace поднимает Xray (WS_XRAY=child), устройство получает ссылку-подписку,
// клиент Xray с конфигом из подписки ходит через туннель Reality; трафик считается по устройствам;
// второе устройство добавляется на лету, отключённое — перестаёт работать, удалённое — ссылка 404;
// API Xray и прочие порты сервера из VPN закрыты. Нужен xray: WS_XRAY_BIN=/путь/к/xray (и curl, openssl).
// Запуск: WS_XRAY_BIN=… node test/vpn.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import https from 'node:https'; import http from 'node:http';
import { spawn, execFileSync, execFile } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8812, BASE = 'http://127.0.0.1:' + PORT;
const P = { api: 18185, vpn: 18544, vpn2: 18545, dest: 18543, web: 18180, socks1: 18208, socks2: 18209 };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpn-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const procs = [];
let log = '';

// маскировка: локальный TLS 1.3 «чужой сайт» и обычный сайт, к которому ходим через VPN
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=dest.test',
  '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
const dest = https.createServer({ key: fs.readFileSync(path.join(DATA, 'k.pem')), cert: fs.readFileSync(path.join(DATA, 'c.pem')), ALPNProtocols: ['h2', 'http/1.1'], minVersion: 'TLSv1.3' }, (q, r) => r.end('camouflage\n')).listen(P.dest, '127.0.0.1');
const BIG = Buffer.alloc(3 << 20, 7);
const web = http.createServer((q, r) => r.end(q.url === '/big' ? BIG : 'hello-through-vpn\n')).listen(P.web, '127.0.0.1');

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: String(P.api), WS_XRAY_ALLOW_LOCAL: String(P.web), WS_VPN_TICK_MS: '700' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) {
  for (const p of procs) p.kill();
  srv.kill(); dest.close(); web.close(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2500));
  process.exit(c);
}
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b, ck = cookie) => {
  const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: ck }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc && ck === cookie) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) j._status = r.status; return j;
};
// curl через SOCKS клиента (NO_PROXY в окружении не должен обходить прокси)
const curl = (socks, url, extra = []) => new Promise((res) => execFile('curl', ['-sS', '--noproxy', '', '--max-time', '6', '--socks5-hostname', '127.0.0.1:' + socks, ...extra, url],
  { encoding: 'buffer', maxBuffer: 8 << 20 }, (e, out) => res(e ? null : out)));
async function client(sub, socks) {
  const cfgRes = await fetch(sub + '?format=json');
  const cfg = await cfgRes.json();
  cfg.inbounds = [{ listen: '127.0.0.1', port: socks, protocol: 'socks', settings: { udp: true } }];
  const f = path.join(DATA, 'cli-' + socks + '.json');
  fs.writeFileSync(f, JSON.stringify(cfg));
  const p = spawn(XRAY, ['run', '-c', f], { stdio: 'ignore' });
  procs.push(p);
  await sleep(700);
  return p;
}

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

  let o = await api('GET', 'vpn');
  ok(o.installed && /^\d+\./.test(o.version) && o.enabled === false, 'Xray найден (' + o.version + '), VPN выключен по умолчанию');
  ok(o.publicKey.length === 43, 'ключи Reality созданы');
  ok((await api('PUT', 'vpn', { port: 80 }))._status === 409, 'порт 80 не дать');
  ok((await api('PUT', 'vpn', { sni: 'not a domain' }))._status === 400, 'кривой SNI не принять');
  o = await api('PUT', 'vpn', { enabled: true, port: P.vpn, sni: 'dest.test', target: '127.0.0.1:' + P.dest, host: '127.0.0.1' });
  ok(o.enabled && o.running && o.port === P.vpn, 'VPN включён, Xray работает на порту ' + P.vpn);
  const conf = JSON.parse(fs.readFileSync(path.join(DATA, 'xray/config.json'), 'utf8'));
  const derived = execFileSync(XRAY, ['x25519', '-i', conf.inbounds[1].streamSettings.realitySettings.privateKey], { encoding: 'utf8' });
  ok(derived.includes(o.publicKey), 'публичный ключ совпадает с тем, что выводит xray x25519');
  const ports = JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8')).ports;
  ok(ports.some((p) => p.port === P.vpn && p.proto === 'tcp' && p.server === 'VPN'), 'порт VPN попал в список для ufw');
  const pf = await api('GET', 'servers/port?port=' + P.vpn);
  ok(pf.free === false, 'порт VPN занят для «Серверов»: ' + pf.reason);

  // устройство 1
  const a = await api('POST', 'vpn/devices', { name: 'iPhone', platform: 'ios' });
  ok(a.device.id && a.sub.includes('/sub/') && a.vless.startsWith('vless://'), 'устройство: ссылка-подписка и vless://');
  const q = new URL(a.vless.replace('vless://', 'http://'));
  ok(q.searchParams.get('security') === 'reality' && q.searchParams.get('pbk') === o.publicKey && q.searchParams.get('flow') === 'xtls-rprx-vision' && q.port === String(P.vpn), 'в vless:// Reality, Vision, ключ и порт');
  // подписка
  const sr = await fetch(a.sub, { headers: { 'user-agent': 'HiddifyNext/2.5.7 (android) like ClashMeta v2ray sing-box' } });
  const body = Buffer.from(await sr.text(), 'base64').toString('utf8');
  ok(body.trim() === a.vless, 'подписка для клиента: base64 со ссылкой');
  ok(/total=0; expire=0/.test(sr.headers.get('subscription-userinfo')) && Buffer.from(sr.headers.get('profile-title').slice(7), 'base64').toString() === 'Workspace · iPhone', 'заголовки подписки: трафик и название профиля');
  const page = await fetch(a.sub, { headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', accept: 'text/html' } });
  const html = await page.text();
  ok(page.headers.get('content-type').startsWith('text/html') && html.includes('id="os-ios" checked') && html.includes('apps.apple.com') && html.includes('hiddify://import/'), 'браузер iPhone: страница устройства с App Store и кнопкой «Открыть в Hiddify»');
  const pageWin = await (await fetch(a.sub, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140', accept: 'text/html' } })).text();
  ok(pageWin.includes('id="os-windows" checked') && pageWin.includes('<svg'), 'браузер Windows: вкладка Windows и QR для телефона');
  ok((await fetch(BASE + '/sub/' + 'x'.repeat(24))).status === 404, 'чужая ссылка — 404');

  // туннель
  await client(a.sub, P.socks1);
  const r1 = await curl(P.socks1, 'http://127.0.0.1:' + P.web + '/');
  ok(r1 && r1.toString() === 'hello-through-vpn\n', 'через туннель Reality сайт открывается');
  const big = await curl(P.socks1, 'http://127.0.0.1:' + P.web + '/big');
  ok(big && big.length === BIG.length, 'скачали 3 МБ через VPN');
  ok(await curl(P.socks1, 'http://127.0.0.1:' + P.api + '/') === null, 'API Xray из VPN недоступен');
  ok(await curl(P.socks1, 'http://127.0.0.1:' + PORT + '/api/state') === null, 'Workspace на этом сервере из VPN недоступен');
  await sleep(1600);
  o = await api('GET', 'vpn');
  const dev = o.devices.find((d) => d.id === a.device.id);
  console.log('  online:', dev.online);
  ok(dev.down >= BIG.length && dev.up > 0 && dev.seen, 'трафик устройства посчитан: ↓' + dev.down + ' ↑' + dev.up);

  // устройство 2 — на лету, первое не рвётся
  const restarts = (await api('GET', 'vpn')).restarts;
  const b = await api('POST', 'vpn/devices', { name: 'Ноутбук', platform: 'linux' });
  await client(b.sub, P.socks2);
  ok((await curl(P.socks2, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n', 'второе устройство подключилось сразу после добавления');
  ok((await curl(P.socks1, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n', 'первое продолжает работать');
  ok((await api('GET', 'vpn')).restarts === restarts, 'Xray не перезапускался (ключ добавлен через API)');

  // отключить первое
  await api('PUT', 'vpn/devices/' + a.device.id, { disabled: true });
  ok(await curl(P.socks1, 'http://127.0.0.1:' + P.web + '/') === null, 'отключённое устройство больше не подключается');
  ok((await curl(P.socks2, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n', 'второе работает');
  const subOff = Buffer.from(await (await fetch(a.sub, { headers: { 'user-agent': 'v2rayNG/1.9' } })).text(), 'base64').toString();
  ok(subOff === '', 'подписка отключённого — пустая');
  await api('PUT', 'vpn/devices/' + a.device.id, { disabled: false });
  ok((await curl(P.socks1, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n', 'включили обратно — снова работает');
  ok((await api('GET', 'vpn')).restarts === restarts, 'отключение и включение — тоже без перезапуска Xray');

  // новый ключ: старый не работает, старая ссылка — 404
  const rot = await api('POST', 'vpn/devices/' + b.device.id + '/rotate');
  ok(rot.sub !== b.sub && (await fetch(b.sub)).status === 404, 'новый ключ: старая ссылка перестала работать');
  ok(await curl(P.socks2, 'http://127.0.0.1:' + P.web + '/') === null, 'старый ключ отклоняется');

  // смена порта — перезапуск с новым конфигом
  o = await api('PUT', 'vpn', { port: P.vpn2 });
  ok(o.running && o.port === P.vpn2, 'порт поменяли — Xray перезапущен');
  const c3 = await client(a.sub, P.socks1 + 10);
  ok((await curl(P.socks1 + 10, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n', 'клиент по обновлённой подписке подключается к новому порту');
  c3.kill();

  // удалить
  await api('DELETE', 'vpn/devices/' + a.device.id);
  ok((await fetch(a.sub)).status === 404, 'удалённое устройство — ссылка 404');

  // гость не видит VPN
  const g = await api('POST', 'guests', { username: 'vasya' });
  const tok = g.link.split('token=')[1];
  let gck = '';
  const gs = await fetch(BASE + '/api/invite/start', { method: 'POST', headers: { 'x-ws': '1', 'content-type': 'application/json' }, body: JSON.stringify({ token: tok, password: 'vasya super password' }) }).then((r) => r.json());
  const gf = await fetch(BASE + '/api/invite/finish', { method: 'POST', headers: { 'x-ws': '1', 'content-type': 'application/json' }, body: JSON.stringify({ ticket: gs.ticket, code: hotp(gs.secret, Math.floor(Date.now() / 30000)) }) });
  gck = gf.headers.get('set-cookie').split(';')[0];
  ok((await api('GET', 'vpn', null, gck))._status === 403 && (await api('POST', 'vpn/devices', { name: 'x' }, gck))._status === 403, 'гостю VPN закрыт');

  // выключить VPN
  o = await api('PUT', 'vpn', { enabled: false });
  ok(o.running && !JSON.parse(fs.readFileSync(path.join(DATA, 'xray/config.json'), 'utf8')).inbounds.some((i) => i.tag === 'vless'), 'VPN выключен: порт закрыт, Xray держит только API');
  ok(!JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8')).ports.some((p) => p.server === 'VPN'), 'порт VPN убран из ufw');
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
