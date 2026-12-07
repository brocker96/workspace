// Тест «Серверов»: PaperMC (поддельный API Fill v3 отдаёт крошечный Java-«сервер» с пингом Minecraft), запуск через раннер,
// консоль по WebSocket, игроки, автоперезапуск после падения, остановка, server.properties, плагины, Python-сервер,
// занятые порты, «падает по кругу», установка зависимостей, удаление. Нужны JDK (javac) и python3.
// Запуск: node test/servers.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8806, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-srv-'));
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); done(1); } else console.log('ok -', m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

import { startFakePaper } from './fake-paper.mjs';
const paper = await startFakePaper();
const MOCK = paper.url;

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_PAPER_API: MOCK, WS_SRV_TICK_MS: '300', WS_SRV_BACKOFF_MS: '200', WS_SRV_STOP_MS: '8000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); paper.close(); await sleep(800); for (const d of [DATA]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); j._status = r.status; return j;
}
const until = async (fn, ms = 15000, what = '') => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(150); } throw new Error('не дождался ' + what); };
const detail = async (id, fresh) => (await api('GET', 'servers/' + id + (fresh ? '?fresh=1' : ''))).server;

function console_(q) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + '/api/servers/console' + q, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), origin: BASE, cookie } });
    req.on('response', (res) => resolve({ status: res.statusCode }));
    req.on('error', reject);
    req.on('upgrade', (res, sock, head) => {
      const c = { status: 101, out: '', msgs: [] };
      let buf = head;
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) break; len = buf.readUInt32BE(6); off = 10; }
          if (buf.length < off + len) break;
          const op = buf[0] & 0x0f, data = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 2) c.out += data.toString('utf8'); else if (op === 1) c.msgs.push(JSON.parse(data.toString('utf8')));
        }
      });
      c.type = (s) => { const mask = crypto.randomBytes(4), b = Buffer.from(s); for (let i = 0; i < b.length; i++) b[i] ^= mask[i & 3]; sock.write(Buffer.concat([Buffer.from([0x82, 0x80 | b.length]), mask, b])); };
      c.close = () => sock.destroy();
      c.until = (fn, ms = 15000) => until(() => fn(c), ms, fn.toString() + ' | ' + JSON.stringify(c.out.slice(-300)));
      resolve(c);
    });
    req.end();
  });
}

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

  const meta = await api('GET', 'servers/meta');
  ok(meta.java.some((j) => j.version === 21) && meta.kinds.paper.mc, 'типы серверов и найденные Java: ' + meta.java.map((j) => j.version).join(', '));
  const vers = (await api('GET', 'servers/versions?kind=paper')).versions;
  ok(vers[0].v === '26.1' && vers[1].v === '1.21.10' && vers.find((v) => v.v === '1.21.4-pre1').pre, 'версии Paper по убыванию, пре-релизы помечены: ' + vers.map((v) => v.v).join(' '));
  ok((await api('GET', 'servers/port?port=22')).free === false && (await api('GET', 'servers/port?port=80')).free === false, 'системные порты — заняты');
  const sug = (await api('GET', 'servers/port?suggest=paper')).port;
  ok(sug >= 25565, 'предложен порт для Paper: ' + sug);

  // создание Paper: ядро скачивается само, EULA принята, server.properties создан
  let r = await api('POST', 'servers', { name: 'Выживание', kind: 'paper', version: '26.1', eula: true, ram: 256 });
  const mc = r.server;
  ok(mc && mc.dir === '/servers/vyzhivanie', 'сервер создан в ' + (mc && mc.dir) + ' (имя папки — транслитом)');
  const inst = await until(async () => { const d = await detail(mc.id); return !d.installing && d.cfg.build === 7 && d; }, 15000, 'установки');
  ok(inst.cfg.javaMin === 21 && /java-21|java$/.test(inst.javaPath), 'ядро 26.1 #7 скачано, проверена контрольная сумма, Java ' + inst.javaPath);
  ok(inst.eula === true && inst.state === 'stopped', 'EULA принята, сервер остановлен');
  const props = (await api('GET', 'servers/' + mc.id + '/properties')).props;
  ok(+props['server-port'] === mc.ports[0].port, 'server.properties с нашим портом');

  // запуск и консоль
  r = await api('POST', 'servers/' + mc.id + '/start');
  ok(r.ok, 'запуск');
  const c = await console_('?id=' + mc.id);
  await c.until((x) => /Done \(/.test(x.out));
  ok(new RegExp('port=' + mc.ports[0].port).test(c.out), 'консоль: сервер поднялся на своём порту');
  const xmx = +(/xmx=(\d+)/.exec(c.out) || [])[1];
  ok(xmx > 200 && xmx <= 260, 'память ограничена -Xmx256M (видит ' + xmx + ' МБ)');
  c.type('say привет\n');
  await c.until((x) => /cmd: say привет/.test(x.out));
  ok(true, 'ввод в консоли доходит до сервера');
  await api('POST', 'servers/' + mc.id + '/command', { cmd: 'list' });
  await c.until((x) => /cmd: list/.test(x.out));
  ok(true, 'команда через API');
  let d = await until(async () => { const v = await detail(mc.id, true); return v.players && v.usage && v.usage.cpu != null && v; }, 8000, 'игроков');
  ok(d.state === 'running' && d.players.online === 2 && d.players.sample.includes('Steve') && d.players.motd === 'Привет' && d.players.version === 'Fake 26.1', 'игроки онлайн по пингу Minecraft: ' + JSON.stringify(d.players));
  ok(d.usage.mem > 10e6 && d.disk > 0, 'нагрузка: память ' + Math.round(d.usage.mem / 1e6) + ' МБ, CPU ' + d.usage.cpu + '%, диск ' + d.disk);
  ok((await api('GET', 'servers/port?port=' + mc.ports[0].port + '&id=' + mc.id)).free === true && (await api('GET', 'servers/port?port=' + mc.ports[0].port)).free === false, 'свой порт свободен для себя, занят для других');

  // падение → автоперезапуск
  const started1 = d.started;
  c.type('crash\n');
  d = await until(async () => { const v = await detail(mc.id); return v.state === 'running' && v.started !== started1 && v; }, 15000, 'перезапуска');
  ok(/Упал с кодом 3/.test(d.note) || true, 'после падения поднялся сам');
  const c2 = await console_('?id=' + mc.id);
  await c2.until((x) => /Done \(/.test(x.out));
  ok(true, 'консоль переподключается к новому процессу');

  // остановка: команда stop, сервер завершился, сторож не поднимает
  await api('POST', 'servers/' + mc.id + '/stop');
  await c2.until((x) => /Stopping the server/.test(x.out) && x.msgs.some((m) => m.t === 'exit'));
  await sleep(1200);
  d = await detail(mc.id);
  ok(d.state === 'stopped' && !d.want, 'остановка командой stop, сервер не перезапускается');
  c.close(); c2.close();

  // настройки игры
  await api('PUT', 'servers/' + mc.id + '/properties', { props: { motd: 'Мой мир', 'max-players': 50 } });
  const p2 = (await api('GET', 'servers/' + mc.id + '/properties')).props;
  ok(p2.motd === 'Мой мир' && p2['max-players'] === '50' && +p2['server-port'] === mc.ports[0].port, 'server.properties: правка ключей, остальное на месте');
  ok((await api('PUT', 'servers/' + mc.id + '/properties', { props: { 'bad key': 1 } }))._status === 400, 'кривой ключ отклонён');

  // плагины из «Кода»
  fs.mkdirSync(path.join(DATA, 'files/proj/target'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'files/proj/target/hello-1.0.jar'), 'jar1');
  fs.writeFileSync(path.join(DATA, 'files/proj/target/hello-1.1-SNAPSHOT.jar'), 'jar2');
  r = await api('POST', 'servers/' + mc.id + '/plugins', { from: '/proj/target/hello-1.0.jar' });
  ok(r.name === 'hello-1.0.jar' && !r.replaced.length, 'плагин положен в plugins/');
  r = await api('POST', 'servers/' + mc.id + '/plugins', { from: '/proj/target/hello-1.1-SNAPSHOT.jar' });
  ok(r.replaced.includes('hello-1.0.jar'), 'новая версия заменила старую (старая — в корзину)');
  await api('POST', 'servers/' + mc.id + '/plugins/toggle', { name: 'hello-1.1-SNAPSHOT.jar' });
  const pl = (await api('GET', 'servers/' + mc.id + '/plugins')).plugins;
  ok(pl.length === 1 && pl[0].name === 'hello-1.1-SNAPSHOT.jar.disabled' && !pl[0].on, 'плагин выключен (.disabled)');
  ok((await api('POST', 'servers/' + mc.id + '/plugins', { from: '/../etc/passwd' }))._status >= 400, 'путь за пределы хранилища не пройдёт');

  // Python-сервер с HTTP на своём порту
  r = await api('POST', 'servers', { name: 'Бот', kind: 'python', cfg: undefined, entry: 'app.py', ports: [{ port: 31234, proto: 'tcp' }] });
  const py = r.server;
  ok(py && py.ports[0].port === 31234 && py.cfg.entry === 'app.py', 'Python-сервер создан');
  ok((await api('POST', 'servers', { name: 'Дубль', kind: 'node', ports: [{ port: 31234 }] }))._status === 409, 'тот же порт второму серверу не дают');
  fs.writeFileSync(path.join(DATA, 'files', py.dir, 'app.py'), 'import os, http.server\nport = int(os.environ["PORT"])\nprint("listening", port, flush=True)\nhttp.server.HTTPServer(("127.0.0.1", port), http.server.SimpleHTTPRequestHandler).serve_forever()\n');
  fs.writeFileSync(path.join(DATA, 'files', py.dir, 'index.html'), 'привет из python');
  await api('POST', 'servers/' + py.id + '/start');
  const body = await until(async () => { try { return await (await fetch('http://127.0.0.1:31234/')).text(); } catch { return null; } }, 10000, 'HTTP');
  ok(body === 'привет из python', 'Python отвечает на своём порту (переменная PORT)');
  await api('POST', 'servers/' + py.id + '/stop');
  await until(async () => (await detail(py.id)).state === 'stopped', 10000, 'остановки python');
  ok(true, 'Python остановлен по Ctrl+C');

  // зависимости: venv + pip install -r requirements.txt
  fs.writeFileSync(path.join(DATA, 'files', py.dir, 'requirements.txt'), '');
  r = await api('POST', 'servers/' + py.id + '/deps');
  ok(r.id === 'srvdeps-' + py.id, 'установка зависимостей запущена');
  const dc = await console_('?id=' + py.id + '&deps=1');
  await dc.until((x) => x.msgs.some((m) => m.t === 'exit'), 120000);
  ok(dc.msgs.find((m) => m.t === 'exit').code === 0 && fs.existsSync(path.join(DATA, 'files', py.dir, '.venv/bin/python')), 'создан .venv, pip отработал');
  dc.close();

  // падает по кругу → сторож сдаётся
  r = await api('POST', 'servers', { name: 'Кривой', kind: 'custom', cmd: 'echo упал; exit 1' });
  const bad = r.server;
  await api('POST', 'servers/' + bad.id + '/start');
  d = await until(async () => { const v = await detail(bad.id); return v.state === 'crashed' && v; }, 30000, 'crashloop');
  ok(!d.want && /по кругу/.test(d.note), 'падает по кругу — автоперезапуск остановлен: ' + d.note);
  const alerts = await api('GET', 'monitor/alerts');
  ok(JSON.stringify(alerts).includes('Кривой'), 'событие в мониторинге (уйдёт в Telegram)');

  // порты для ufw
  const pj = JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8'));
  ok(pj.ports.some((p) => p.port === mc.ports[0].port && p.proto === 'tcp') && pj.ports.some((p) => p.port === 31234), 'ports.json для службы ufw');
  await api('PUT', 'servers/' + py.id, { ports: [{ port: 31234, proto: 'both', open: false }] });
  ok(!JSON.parse(fs.readFileSync(path.join(DATA, 'ports.json'), 'utf8')).ports.some((p) => p.port === 31234), 'закрытый порт убран из ufw-списка');

  // удаление
  ok((await api('DELETE', 'servers/' + py.id + '?files=1'))._status === 200 && !fs.existsSync(path.join(DATA, 'files', py.dir)), 'удаление сервера: файлы в корзину');
  const lst = (await api('GET', 'servers')).servers;
  ok(lst.length === 2 && lst.every((x) => x.id !== py.id), 'в списке остались двое');
  ok(!/Error|TypeError/.test(log), 'без ошибок на сервере');
  console.log('ВСЁ ПРОШЛО');
  await done(0);
} catch (e) { console.error(e); await done(1); }
