// Тест шлюза (этап 10): пропуска WireGuard (ключи, конфиг, wg.json, root-скрипт wg-sync.py на поддельных wg / wg-quick / systemctl),
// включение только через пропуск, панель скрыта для остальных («404 page not found»), открытые ссылки (/hb/, /sub/),
// приглашение гостя через дверь /i/ с выдачей пропуска, /unlock из Telegram (фейковый Bot API), WebSocket без пропуска,
// аварийное WS_GATE_OFF, и — если есть xray — VPN-ключ с доступом к панели на настоящем Xray.
// Запуск: node test/gate.mjs   (с Xray: WS_XRAY_BIN=/путь/к/xray node test/gate.mjs)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import https from 'node:https'; import net from 'node:net';
import { spawn, execFile, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8841, BASE = 'http://127.0.0.1:' + PORT, TG = 9351;
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
const HAS_XRAY = fs.existsSync(XRAY);
const P = { api: 18285, vpn: 18644, dest: 18643, socks1: 18308, socks2: 18309 };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-gate-'));
const FAKE = path.join(DATA, 'fake'), WGDIR = path.join(DATA, 'etc-wireguard');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const OUT = '203.0.113.9', OUT2 = '198.51.100.20';

/* ---------- поддельные wg, wg-quick, systemctl: пишут, что с ними делали ---------- */
fs.mkdirSync(FAKE, { recursive: true });
const sh = (name, body) => { fs.writeFileSync(path.join(FAKE, name), '#!/bin/bash\necho "' + name + ' $*" >> "$FAKE/log"\n' + body + '\n', { mode: 0o755 }); };
sh('wg', `
if [ "$1" = show ] && [ -z "$3" ]; then [ -f "$FAKE/up" ]; exit; fi
if [ "$1" = show ] && [ "$3" = dump ]; then
  printf 'srvpriv\\tsrvpub\\t51820\\toff\\n'
  grep '^PublicKey' "$WG_DIR/wsgate.conf" | awk -v now="$(date +%s)" '{printf "%s\\t(none)\\t198.51.100.7:40000\\t10.77.0.0/32\\t%s\\t1000\\t2000\\toff\\n", $3, now}'
  exit 0; fi
if [ "$1" = syncconf ]; then cp "$3" "$FAKE/synced"; exit 0; fi
exit 0`);
sh('wg-quick', `if [ "$1" = strip ]; then grep -vE '^(Address|PostUp|PostDown) ' "$WG_DIR/$2.conf"; fi; exit 0`);
sh('systemctl', `
case "$1" in
  restart) touch "$FAKE/up" ;;
  disable) [ "$2" = --now ] && rm -f "$FAKE/up" ;;
esac
exit 0`);
const fakeLog = () => { try { return fs.readFileSync(path.join(FAKE, 'log'), 'utf8'); } catch { return ''; } };

/* ---------- фейковый Telegram ---------- */
const sent = [];
let updates = [], uid = 1;
const tg = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = req.url.split('/').pop(), j = b ? JSON.parse(b) : {};
  if (m === 'sendMessage') sent.push(j);
  let result = { message_id: 1 };
  if (m === 'getUpdates') { result = updates; updates = []; if (!result.length) await sleep(300); }
  if (m === 'getMe') result = { username: 'b' };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result }));
}).listen(TG, '127.0.0.1');
const say = (text) => updates.push({ update_id: uid++, message: { message_id: uid, chat: { id: 111 }, from: { id: 111 }, text } });

/* ---------- маскировка для Reality ---------- */
let dest = null;
if (HAS_XRAY) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=dest.test',
    '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
  dest = https.createServer({ key: fs.readFileSync(path.join(DATA, 'k.pem')), cert: fs.readFileSync(path.join(DATA, 'c.pem')), minVersion: 'TLSv1.3' }, (q, r) => r.end('camouflage\n')).listen(P.dest, '127.0.0.1');
}

const env = { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '',
  WS_DOMAIN: 'ws.test', WS_SECURE_COOKIES: 'false', WS_TRUST_PROXY: 'true', WS_GATE_TICK_MS: '500', WS_PANEL_TARGET: '127.0.0.1:' + PORT,
  WS_WG_SYNC: 'python3 ' + path.join(ROOT, 'deploy/wg-sync.py'),
  WG_DIR: WGDIR, WG_BIN: path.join(FAKE, 'wg'), WG_QUICK_BIN: path.join(FAKE, 'wg-quick'), SYSTEMCTL_BIN: path.join(FAKE, 'systemctl'), FAKE,
  TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG,
  WS_XRAY: 'child', WS_XRAY_BIN: HAS_XRAY ? XRAY : '/nonexistent', WS_XRAY_API_PORT: String(P.api), WS_VPN_TICK_MS: '1000' };
let log = '', srv = null;
const procs = [];
async function start(extra = {}) {
  log = '';
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
}
async function stop() { if (!srv) return; const s = srv; srv = null; await new Promise((r) => { s.once('exit', r); s.kill(); }); }
async function done(c) {
  if (c) console.error("FAKE LOG:\n" + fakeLog());
  for (const p of procs) p.kill();
  await stop(); tg.close(); if (dest) dest.close(); await sleep(400);
  if (c) console.error(log.slice(-2500));
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  process.exit(c);
}
await start();
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const { pubOf } = await import(path.join(ROOT, 'server/lib/gate.js'));

/** клиент с cookie; from — откуда «пришёл» запрос (X-Forwarded-For от Caddy), null — с самого сервера */
function client(from = OUT) {
  const c = { cookie: '', from };
  c.headers = (extra = {}) => ({ ...(c.from ? { 'x-forwarded-for': c.from } : {}), ...(c.cookie ? { cookie: c.cookie } : {}), ...extra });
  c.api = async (m, p, b) => {
    const r = await fetch(BASE + '/api/' + p, { method: m, headers: c.headers({ 'x-ws': '1', 'content-type': 'application/json' }), body: b ? JSON.stringify(b) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { _text: t }; }
    j._status = r.status; return j;
  };
  c.get = (p, opts = {}) => fetch(BASE + p, { redirect: 'manual', ...opts, headers: c.headers(opts.headers) });
  return c;
}
const own = client();
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
const waitFor = async (fn, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { const x = await fn(); if (x) return x; await sleep(100); } return null; };
const wgJson = () => JSON.parse(fs.readFileSync(path.join(DATA, 'wg.json'), 'utf8'));
const wgConf = () => fs.readFileSync(path.join(WGDIR, 'wsgate.conf'), 'utf8');
const parseConf = (t) => Object.fromEntries(t.split('\n').filter((l) => / = /.test(l)).map((l) => [l.split(' = ')[0], l.split(' = ').slice(1).join(' = ')]));

try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  await own.api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });

  /* ---------- шлюз выключен: всё как раньше ---------- */
  let g = await own.api('GET', 'gate');
  ok(g._status === 200 && g.enabled === false && g.active === false && g.peers.length === 0 && g.here.ip === OUT && g.here.via === null, 'шлюз выключен; сервер видит адрес из X-Forwarded-For');
  ok(g.publicKey.length === 44 && pubOf(JSON.parse(fs.readFileSync(path.join(DATA, 'wg.json'), 'utf8')).privateKey) === g.publicKey, 'ключ сервера WireGuard: публичный совпадает с приватным');
  ok(wgJson().up === false && !fs.existsSync(path.join(FAKE, 'up')), 'пока пропусков нет — WireGuard не поднят');
  ok((await own.api('PUT', 'gate', { port: 80 }))._status === 400 && (await own.api('PUT', 'gate', { ip: '1.2.3' }))._status === 400, 'кривой порт и IP не принять');
  g = await own.api('PUT', 'gate', { ip: '203.0.113.10', port: 51999 });
  ok(g.ip === '203.0.113.10' && g.port === 51999, 'внешний IP и порт сохранены');

  /* ---------- пропуск WireGuard ---------- */
  const p1 = await own.api('POST', 'gate/peers', { name: 'Мой телефон' });
  const c1 = parseConf(p1.config);
  ok(p1.peer && p1.peer.ip === '10.77.0.2' && /^ws-[a-z0-9-]+\.conf$/.test(p1.file), 'пропуск выдан: адрес 10.77.0.2, файл ' + p1.file);
  ok(c1.Address === '10.77.0.2/32' && c1.Endpoint === '203.0.113.10:51999' && c1.AllowedIPs === '203.0.113.10/32' && c1.PublicKey === g.publicKey && c1.PersistentKeepalive === '25',
    'конфиг: в туннель идёт только IP сервера, остальной интернет — мимо');
  ok(pubOf(c1.PrivateKey) === wgJson().peers[0].publicKey && wgJson().up === true && wgJson().port === 51999, 'в wg.json публичный ключ пропуска (приватный нигде не хранится), WireGuard включается');
  await sleep(300);
  const dbBytes = Buffer.concat(['workspace.sqlite', 'workspace.sqlite-wal'].map((f) => { try { return fs.readFileSync(path.join(DATA, f)); } catch { return Buffer.alloc(0); } }));
  ok(!dbBytes.includes(c1.PrivateKey), 'приватного ключа пропуска нет в базе');
  ok((fs.statSync(path.join(DATA, 'wg.json')).mode & 0o777) === 0o600, 'wg.json — только для владельца файла (0600)');
  // root-скрипт
  await waitFor(() => fs.existsSync(path.join(FAKE, 'up')));
  const conf = wgConf();
  ok((fs.statSync(path.join(WGDIR, 'wsgate.conf')).mode & 0o777) === 0o600 && conf.includes('ListenPort = 51999') && conf.includes('Address = 10.77.0.1/24') && conf.includes('AllowedIPs = 10.77.0.2/32') && /FORWARD -i %i -j DROP/.test(conf),
    'wg-sync.py: /etc/wireguard/wsgate.conf (0600), пиры видят только сервер (FORWARD DROP)');
  ok(/systemctl restart wg-quick@wsgate/.test(fakeLog()) && /systemctl enable wg-quick@wsgate/.test(fakeLog()) && fs.existsSync(path.join(FAKE, 'up')), 'интерфейс поднят через wg-quick@wsgate и включён на загрузку');
  const ports = JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8')).ports;
  ok(ports.some((p) => p.port === 51999 && p.proto === 'udp'), 'порт 51999/udp попал в список для ufw');
  // второй пропуск — на лету
  const before = (fakeLog().match(/systemctl restart/g) || []).length;
  const p2 = await own.api('POST', 'gate/peers', { name: 'Ноутбук' });
  await waitFor(() => { try { return fs.readFileSync(path.join(FAKE, 'synced'), 'utf8').includes(pubOf(parseConf(p2.config).PrivateKey)); } catch { return false; } });
  ok(p2.peer.ip === '10.77.0.3' && (fakeLog().match(/systemctl restart/g) || []).length === before && /wg syncconf wsgate/.test(fakeLog()) && fs.readFileSync(path.join(FAKE, 'synced'), 'utf8').includes(pubOf(parseConf(p2.config).PrivateKey)),
    'второй пропуск добавлен на лету (wg syncconf), без перезапуска интерфейса');
  // рукопожатия из wg show dump
  const hs = await waitFor(async () => { const x = await own.api('GET', 'gate'); return x.peers.every((p) => p.online) && x; });
  ok(hs && hs.peers[0].endpoint === '198.51.100.7:40000' && hs.peers[0].rx === 1000 && hs.wg.up && hs.wg.installed, 'рукопожатия, адрес и трафик пропусков видны');
  // перевыпуск и отключение
  const r2 = await own.api('POST', 'gate/peers/' + p2.peer.id + '/rotate');
  await waitFor(() => wgConf().includes(pubOf(parseConf(r2.config).PrivateKey)));
  ok(r2.config && parseConf(r2.config).PrivateKey !== parseConf(p2.config).PrivateKey && !wgConf().includes(pubOf(parseConf(p2.config).PrivateKey)) && wgConf().includes(pubOf(parseConf(r2.config).PrivateKey)), 'перевыпуск: старый ключ перестаёт работать');
  await own.api('PUT', 'gate/peers/' + p2.peer.id, { disabled: true });
  await waitFor(() => !wgConf().includes('10.77.0.3/32'));
  ok(!wgConf().includes('10.77.0.3/32'), 'отключённый пропуск убран из WireGuard');

  /* ---------- включить можно только через пропуск ---------- */
  let e = await own.api('PUT', 'gate', { enabled: true });
  ok(e._status === 400 && e.code === 'gate-self', 'включить шлюз снаружи нельзя — сам себя не запрёшь');
  own.from = '10.77.0.2';
  g = await own.api('GET', 'gate');
  ok(g.here.via === 'wg', 'через WireGuard (10.77.0.2) сервер видит пропуск');
  g = await own.api('PUT', 'gate', { enabled: true });
  ok(g.enabled && g.active, 'шлюз включён через пропуск');
  ok(await waitFor(() => sent.some((m) => /Шлюз включён/.test(m.text))), 'Telegram: шлюз включён');

  /* ---------- снаружи панели не видно ---------- */
  const out = client(OUT);
  for (const p of ['/', '/index.html', '/js/app.js', '/api/state', '/api/login', '/#/settings']) {
    const r = await out.get(p);
    ok(r.status === 404 && (await r.text()) === '404 page not found\n', 'снаружи ' + p + ' → 404 page not found');
  }
  const lg = await out.api('POST', 'login', { username: 'owner', password: 'correct horse battery' });
  ok(lg._status === 404 && !JSON.stringify(lg).includes('owner'), 'вход снаружи даже не начинается');
  const ownOut = client(OUT); ownOut.cookie = own.cookie;
  ok((await ownOut.api('GET', 'state'))._status === 404, 'даже с действующей сессией снаружи — 404');
  ok((await own.api('GET', 'state'))._status === 200, 'через пропуск — всё работает');
  // открытые ссылки
  const hb = await own.api('POST', 'monitor/checks', { kind: 'heartbeat', name: 'Бэкап', interval: 3600 });
  const hbToken = (hb.hbUrl || '').split('/hb/')[1];
  let r = await out.get('/hb/' + hbToken);
  ok(hbToken && r.status === 200 && (await r.text()).startsWith('OK'), 'heartbeat снаружи работает');
  ok((await out.get('/sub/' + 'x'.repeat(24))).status === 404 && (await out.get('/s/' + 'x'.repeat(24))).status === 404, '/sub/ и /s/ снаружи доходят до своих обработчиков');
  // WebSocket снаружи — обрыв
  const wsOut = await new Promise((res) => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write('GET /api/term/ws HTTP/1.1\r\nHost: ws.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Forwarded-For: ' + OUT + '\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
    let got = ''; s.on('data', (d) => { got += d; }); s.on('close', () => res(got)); s.on('error', () => res(got)); setTimeout(() => { s.destroy(); res(got + '<timeout>'); }, 3000);
  });
  ok(wsOut === '', 'WebSocket (терминал) снаружи — соединение просто закрыто');
  // подделать X-Forwarded-For не выйдет: шлюз берёт последний адрес — его ставит Caddy
  const fake = client(OUT); fake.from = '10.77.0.2, ' + OUT;
  ok((await fake.api('GET', 'state'))._status === 404, 'подделка X-Forwarded-For (10.77.0.2 впереди) не помогает');

  /* ---------- гость: дверь /i/ и пропуск из приглашения ---------- */
  const gi = await own.api('POST', 'guests', { username: 'vasya', access: {}, gate: true });
  ok(gi.guest.gate === true && /\/i\/[\w-]{20,}$/.test(gi.link), 'гость с пропуском, ссылка через дверь /i/');
  const token = gi.link.split('/i/')[1];
  const gc = client(OUT2);
  ok((await gc.get('/')).status === 404, 'без двери гость тоже видит 404');
  r = await gc.get('/i/' + token);
  ok(r.status === 302 && r.headers.get('location') === '/#/invite?token=' + token && /HttpOnly/.test(r.headers.get('set-cookie')), 'дверь: cookie приглашения и переход на страницу');
  gc.cookie = r.headers.get('set-cookie').split(';')[0];
  ok((await gc.get('/')).status === 200 && (await gc.get('/js/app.js')).status === 200 && (await gc.api('GET', 'state'))._status === 200, 'с приглашением видна страница входа');
  ok((await gc.api('GET', 'servers'))._status === 404 && (await gc.api('POST', 'login', { username: 'owner', password: 'x' }))._status === 404, '…но не остальное API и не вход');
  ok((await out.get('/i/' + 'y'.repeat(32))).status === 404, 'чужая дверь — 404');
  const inv = await gc.api('GET', 'invite?token=' + token);
  const s1 = await gc.api('POST', 'invite/start', { token, password: 'guest password long' });
  const fin = await gc.api('POST', 'invite/finish', { ticket: s1.ticket, code: code(s1.secret) });
  ok(inv.username === 'vasya' && fin.recovery && fin.gate === true && fin.pass && /PrivateKey = /.test(fin.pass.config) && /^10\.77\.0\.\d+\/32$/.test(parseConf(fin.pass.config).Address), 'гость принял приглашение и получил свой пропуск (' + parseConf(fin.pass.config).Address + ')');
  ok((await gc.api('GET', 'state'))._status === 404, 'приглашение использовано — дальше только через пропуск');
  gc.from = parseConf(fin.pass.config).Address.split('/')[0];
  const gs = await gc.api('GET', 'state');
  ok(gs._status === 200 && gs.user && gs.user.username === 'vasya', 'гость вошёл через свой пропуск');
  ok((await gc.api('GET', 'gate'))._status === 403, 'настройки шлюза гостю закрыты');
  g = await own.api('GET', 'gate');
  ok(g.peers.some((p) => p.user === 'vasya' && p.guest), 'у владельца пропуск гостя в списке');

  /* ---------- /unlock из Telegram ---------- */
  say('/unlock');
  const um = await waitFor(() => sent.find((m) => /Аварийный вход/.test(m.text)));
  const url = um && um.reply_markup.inline_keyboard[0][0].url;
  ok(url && url.startsWith('https://ws.test/u/'), 'бот прислал одноразовую кнопку «Открыть панель»');
  const ul = client(OUT2);
  r = await ul.get(new URL(url).pathname);
  ok(r.status === 302 && r.headers.get('location') === '/', 'по ссылке IP пустили');
  ok((await ul.api('GET', 'state'))._status === 200, 'с этого IP панель видна (дальше — пароль и 2FA)');
  ok((await out.api('GET', 'state'))._status === 404, 'с других IP — по-прежнему 404');
  ok((await client('192.0.2.77').get(new URL(url).pathname)).status === 404 && (await client('192.0.2.77').api('GET', 'state'))._status === 404, 'ссылка одноразовая: второй раз никого не пускает');
  ok(await waitFor(() => sent.some((m) => /Панель открыта.*198\.51\.100\.20/s.test(m.text))), 'Telegram: «панель открыта для IP …»');
  g = await own.api('GET', 'gate');
  ok(g.unlocked.some((u) => u.ip === OUT2 && u.until > Date.now() + 25 * 60e3), 'открыт на 30 минут — видно в настройках');

  /* ---------- VPN-ключ с доступом к панели (настоящий Xray) ---------- */
  if (HAS_XRAY) {
    let o = await own.api('PUT', 'vpn', { enabled: true, port: P.vpn, sni: 'dest.test', target: '127.0.0.1:' + P.dest, host: '127.0.0.1' });
    ok(o.enabled && o.running, 'VPN включён');
    const a = await own.api('POST', 'vpn/devices', { name: 'iPhone', platform: 'ios' });
    const b = await own.api('POST', 'vpn/devices', { name: 'Чужой', platform: 'android' });
    g = await own.api('PUT', 'gate/devices/' + a.device.id, { panel: true });
    ok(g.devices.find((d) => d.id === a.device.id).panel && !g.devices.find((d) => d.id === b.device.id).panel, 'iPhone получил доступ к панели');
    const xc = JSON.parse(fs.readFileSync(path.join(DATA, 'xray/config.json'), 'utf8'));
    const rule = xc.routing.rules.find((x) => x.outboundTag === 'panel');
    ok(rule && rule.user.join() === 'd' + a.device.id && rule.domain[0] === 'full:ws.test' && xc.outbounds.find((x) => x.tag === 'panel').settings.redirect === '127.0.0.1:' + PORT, 'в Xray правило: только этот ключ и только к домену панели');
    const curl = (socks, u) => new Promise((res) => execFile('curl', ['-sS', '--noproxy', '', '--max-time', '6', '--socks5-hostname', '127.0.0.1:' + socks, u], (err, o2) => res(err ? null : o2)));
    const cli = async (dev, socks) => {
      const cfg = await (await fetch(dev.sub.replace('https://ws.test', BASE) + '?format=json')).json();
      cfg.inbounds = [{ listen: '127.0.0.1', port: socks, protocol: 'socks', settings: { udp: true } }];
      const f = path.join(DATA, 'cli-' + socks + '.json'); fs.writeFileSync(f, JSON.stringify(cfg));
      procs.push(spawn(XRAY, ['run', '-c', f], { stdio: 'ignore' })); await sleep(800);
    };
    ok((await out.get(new URL(a.sub).pathname)).status === 200, 'ссылка-подписка VPN снаружи работает и при включённом шлюзе');
    await cli(a, P.socks1); await cli(b, P.socks2);
    const via1 = await curl(P.socks1, 'http://ws.test:443/api/state');
    ok(via1 && JSON.parse(via1).version, 'через VPN-ключ с доступом панель открывается');
    ok(await curl(P.socks2, 'http://ws.test:443/api/state') === null, 'другой VPN-ключ — панели не видит');
    ok(await curl(P.socks1, 'http://127.0.0.1:' + PORT + '/api/state') === null, 'в обход домена к Workspace не пустит и пропуск');
  } else console.log('  (нет xray — проверка VPN-ключа с доступом к панели пропущена)');

  /* ---------- выключение и аварийный WS_GATE_OFF ---------- */
  await stop();
  await start({ WS_GATE_OFF: 'true' });
  const o2 = client(OUT);
  ok((await o2.get('/')).status === 200, 'WS_GATE_OFF=true: панель снова открыта (если запер сам себя)');
  const og = client(OUT); og.cookie = own.cookie;
  g = await og.api('GET', 'gate');
  ok(g.enabled && !g.active && /WS_GATE_OFF/.test(g.blocker), 'в настройках видно, что шлюз выключен конфигом');
  await stop();
  await start();
  ok((await client(OUT).get('/')).status === 404, 'после перезапуска шлюз снова на месте');
  own.from = '10.77.0.2';
  g = await own.api('PUT', 'gate', { enabled: false });
  ok(!g.enabled && (await client(OUT).get('/')).status === 200, 'выключили через пропуск — панель снова открыта');
  // все пропуска удалены — WireGuard гаснет
  for (const p of g.peers) await own.api('DELETE', 'gate/peers/' + p.id);
  await waitFor(() => !fs.existsSync(path.join(WGDIR, 'wsgate.conf')));
  ok(wgJson().up === false && !fs.existsSync(path.join(FAKE, 'up')) && !fs.existsSync(path.join(WGDIR, 'wsgate.conf')) && /systemctl disable --now wg-quick@wsgate/.test(fakeLog()), 'нет пропусков — интерфейс погашен, конфиг удалён');
  ok(!JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8')).ports.some((p) => p.proto === 'udp' && p.port === 51999), 'порт WireGuard закрыт в ufw');
  ok(!/Error|TypeError/.test(log), 'в логе сервера нет ошибок');

  console.log('\nВсе проверки шлюза пройдены ✔');
  await done(0);
} catch (err) {
  console.error(err);
  await done(1);
}
