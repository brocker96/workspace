// Тест VPN-узлов: «свой сервер» — поддельный SSH-узел (test/vpn-node-server.mjs) с настоящим bash, агентом
// deploy/vpn-node.sh и настоящим Xray. Workspace входит по паролю один раз (кладёт свой ключ, пароль не хранит),
// ставит агент и Xray, раздаёт ключи устройств на лету, считает трафик узла; подписка отдаёт оба сервера;
// устройство можно оставить только на узле; смена порта, отключение, удаление с очисткой.
// Нужен xray: WS_XRAY_BIN=/путь/к/xray (и curl, openssl).   Запуск: WS_XRAY_BIN=… node test/vpn-nodes.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import https from 'node:https'; import http from 'node:http';
import { spawn, execFileSync, execFile } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { startNode } from './vpn-node-server.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8814, BASE = 'http://127.0.0.1:' + PORT;
const P = { api: 18187, vpn: 18550, node: 18551, node2: 18552, ssh: 18222, dest: 18549, web: 18181, s1: 18210, s2: 18211, s3: 18212, s4: 18233 };
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpnn-'));
const HOME = path.join(DATA, 'node-root'), NODE_DIR = path.join(HOME, 'etc-workspace-node');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const procs = [];
let log = '';

execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=dest.test',
  '-keyout', path.join(DATA, 'k.pem'), '-out', path.join(DATA, 'c.pem')], { stdio: 'ignore' });
const dest = https.createServer({ key: fs.readFileSync(path.join(DATA, 'k.pem')), cert: fs.readFileSync(path.join(DATA, 'c.pem')), ALPNProtocols: ['h2', 'http/1.1'], minVersion: 'TLSv1.3' }, (q, r) => r.end('x')).listen(P.dest, '127.0.0.1');
const BIG = Buffer.alloc(2 << 20, 9);
const web = http.createServer((q, r) => r.end(q.url === '/big' ? BIG : 'hello-through-vpn\n')).listen(P.web, '127.0.0.1');
const node = await startNode({ port: P.ssh, password: 'root-secret-pass', home: HOME,
  env: { NODE_DIR, XRAY_BIN: XRAY, NODE_MODE: 'child', XRAY_API_PORT: '10085' } });

const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: String(P.api), WS_XRAY_ALLOW_LOCAL: String(P.web), WS_VPN_TICK_MS: '800',
    WS_VPN_NODE_AGENT: path.join(HOME, 'agent', 'workspace-vpn-node') },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const nodePid = () => { try { return +fs.readFileSync(path.join(NODE_DIR, 'xray.pid'), 'utf8'); } catch { return 0; } };
async function done(c) {
  for (const p of procs) p.kill();
  if (c) try { console.error('xray на узле:', fs.readFileSync(path.join(NODE_DIR, 'xray.log'), 'utf8').slice(-1500), '\nконфиг узла:', fs.readFileSync(path.join(NODE_DIR, 'xray.json'), 'utf8').slice(0, 1500)); } catch { /* */ }
  const pid = nodePid(); if (pid) try { process.kill(pid); } catch { /* */ }
  srv.kill(); node.close(); dest.close(); web.close(); await sleep(800);
  fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 });
  if (c) console.error(log.slice(-2500));
  process.exit(c);
}
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => {
  const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) j._status = r.status; return j;
};
const curl = (socks, url) => new Promise((res) => execFile('curl', ['-sS', '--noproxy', '', '--max-time', '6', '--socks5-hostname', '127.0.0.1:' + socks, url],
  { encoding: 'buffer', maxBuffer: 8 << 20 }, (e, out) => res(e ? null : out)));
const hello = async (socks) => (await curl(socks, 'http://127.0.0.1:' + P.web + '/'))?.toString() === 'hello-through-vpn\n';
async function client(sub, socks, nodeId) {
  const r = await fetch(sub + '?format=json' + (nodeId != null ? '&node=' + nodeId : ''));
  if (!r.ok) return null;
  const cfg = await r.json();
  cfg.inbounds = [{ listen: '127.0.0.1', port: socks, protocol: 'socks', settings: { udp: true } }];
  const f = path.join(DATA, 'cli-' + socks + '-' + Date.now() + '.json');
  fs.writeFileSync(f, JSON.stringify(cfg));
  const p = spawn(XRAY, ['run', '-c', f], { stdio: 'ignore' });
  procs.push(p);
  await sleep(700);
  return p;
}
const linksOf = async (sub) => Buffer.from(await (await fetch(sub, { headers: { 'user-agent': 'HiddifyNext/2' } })).text(), 'base64').toString().split('\n').filter(Boolean);
const waitNode = async (id, want = 'ready') => { for (let i = 0; i < 100; i++) { const n = (await api('GET', 'vpn')).nodes.find((x) => x.id === id); if (n && n.state !== 'installing') return n; await sleep(200); } return null; };

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
  await api('PUT', 'vpn', { enabled: true, port: P.vpn, sni: 'dest.test', target: '127.0.0.1:' + P.dest, host: '127.0.0.1' });
  const a = await api('POST', 'vpn/devices', { name: 'iPhone', platform: 'ios' });
  ok((await linksOf(a.sub)).length === 1, 'без узлов — одна ссылка');

  // добавить узел
  const bad = await api('POST', 'vpn/nodes', { name: 'Нидерланды', host: '127.0.0.1', sshPort: P.ssh, password: 'wrong', port: P.node, sni: 'dest.test' });
  ok(bad._status === 400 && /не принял вход/.test(bad.error) && !(await api('GET', 'vpn')).nodes.length, 'неверный пароль root — понятная ошибка, узел не создан');
  const add = await api('POST', 'vpn/nodes', { name: 'Нидерланды', host: '127.0.0.1', sshPort: P.ssh, password: 'root-secret-pass', port: P.node, sni: 'dest.test', target: '127.0.0.1:' + P.dest });
  ok(add.node && add.node.state === 'installing', 'узел добавлен, ставится в фоне');
  const n1 = await waitNode(add.node.id);
  ok(n1 && n1.state === 'ready' && /^\d+\./.test(n1.version), 'узел готов: агент и Xray ' + (n1 && n1.version) + (n1 && n1.error ? ' / ' + n1.error : ''));
  ok(n1.hostkey === node.fingerprint, 'ключ SSH узла запомнен');
  const ak = fs.readFileSync(path.join(HOME, '.ssh/authorized_keys'), 'utf8');
  ok(ak.includes((await api('GET', 'vpn')).sshKey.split(' ')[1]) && /workspace-vpn/.test(ak), 'ключ Workspace лёг в authorized_keys');
  const dbBytes = fs.readFileSync(path.join(DATA, 'workspace.sqlite'));
  ok(!dbBytes.includes('root-secret-pass'), 'пароль root нигде не сохранён');
  ok((fs.statSync(path.join(HOME, 'agent', 'workspace-vpn-node')).mode & 0o777) === 0o700, 'агент на узле, права 700');

  // подписка: два сервера
  const L = await linksOf(a.sub);
  ok(L.length === 2 && L[0].endsWith('#' + encodeURIComponent('Основной')) && L[1].endsWith('#' + encodeURIComponent('Нидерланды')) && L[1].includes(':' + P.node + '?'), 'подписка: «Основной» и «Нидерланды»');
  await client(a.sub, P.s1, n1.id);
  ok(await hello(P.s1), 'через узел сайт открывается (ключ, выданный до узла, тоже там)');
  const big = await curl(P.s1, 'http://127.0.0.1:' + P.web + '/big');
  ok(big && big.length === BIG.length, 'скачали 2 МБ через узел');
  await sleep(2000);
  let o = await api('GET', 'vpn');
  const nn = o.nodes[0], dev = o.devices.find((d) => d.id === a.device.id);
  ok(nn.down >= BIG.length && dev.down >= BIG.length && nn.online && nn.health && nn.health.memTotal > 0, 'трафик узла и устройства посчитан, нагрузка и память узла видны');

  // новое устройство — на лету, без перезапуска Xray на узле
  const pid = nodePid();
  const b = await api('POST', 'vpn/devices', { name: 'Ноутбук', platform: 'linux' });
  await client(b.sub, P.s2, n1.id);
  ok(await hello(P.s2) && nodePid() === pid, 'новое устройство сразу работает на узле, Xray там не перезапускался');
  ok(fs.readFileSync(path.join(NODE_DIR, 'xray.json'), 'utf8').includes('"d' + b.device.id + '"'), 'конфиг на узле сохранён (переживёт перезагрузку)');

  // только узел
  await api('PUT', 'vpn/devices/' + b.device.id, { nodes: [n1.id] });
  const Lb = await linksOf(b.sub);
  ok(Lb.length === 1 && Lb[0].includes(':' + P.node + '?'), 'устройство только на узле: в подписке один сервер');
  await client(b.sub, P.s3, null);
  ok(await hello(P.s3), 'и через него работает');
  const cfgMain = JSON.parse(fs.readFileSync(path.join(DATA, 'xray/config.json'), 'utf8'));
  ok(!JSON.stringify(cfgMain).includes('"d' + b.device.id + '"'), 'на основном сервере его ключа больше нет');

  // отключить устройство — пропадает и на узле
  await api('PUT', 'vpn/devices/' + a.device.id, { disabled: true });
  ok(!(await hello(P.s1)), 'отключённое устройство не подключается и к узлу');

  // порт узла
  const up = await api('PUT', 'vpn/nodes/' + n1.id, { port: P.node2 });
  ok(up.node.port === P.node2 && (await linksOf(b.sub))[0].includes(':' + P.node2 + '?'), 'порт узла поменяли — ссылки обновились');
  await client(b.sub, P.s4, null);
  ok(await hello(P.s4), 'клиент по новой подписке подключается к узлу на новом порту');

  // выключить узел
  await api('PUT', 'vpn/nodes/' + n1.id, { enabled: false });
  ok((await linksOf(b.sub)).length === 0, 'узел выключен — его нет в подписках');
  await api('PUT', 'vpn/nodes/' + n1.id, { enabled: true });

  // 6c: правила доходят до узла, подбор маскировки — с самого узла (openssl на нём)
  await waitNode(n1.id);
  await api('PUT', 'vpn/rules', { ads: true });
  ok(/geosite:category-ads-all/.test(fs.readFileSync(path.join(NODE_DIR, 'xray.json'), 'utf8')), 'правила применились и на узле');
  await api('PUT', 'vpn/rules', { ads: false });
  const sc = await api('POST', 'vpn/sni-check', { node: n1.id, hosts: ['127.0.0.1:' + P.dest, '127.0.0.1:1'] });
  ok(sc.results && sc.results[0].good && sc.results[0].tls13 && sc.results[0].h2 && sc.results[1].ok === false, 'подбор маскировки с узла: TLS 1.3 и h2 видно, мёртвый — внизу');

  // удалить с очисткой
  const del = await api('DELETE', 'vpn/nodes/' + n1.id + '?wipe=1');
  ok(del.ok && !fs.existsSync(NODE_DIR), 'узел удалён, Xray с сервера убран');
  await api('PUT', 'vpn/devices/' + a.device.id, { disabled: false });
  ok((await linksOf(a.sub)).length === 1, 'в подписке снова один сервер');
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
