// Тест сборки и запуска: раннер, задачи проекта, мастер Minecraft-плагинов (Paper/Velocity → Maven → jar),
// Python с вводом, повторное подключение к выводу, остановка, запуск файла, распаковка zip.
// Нужны java (25 для Paper 26.x), mvn, python3. Запуск: node test/run.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8801;
const BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-run-'));
// кэш Maven между запусками теста, чтобы не качать всё заново
const M2 = path.join(os.tmpdir(), 'ws-run-m2');
let srv = null, runner = null, log = '';
function cleanup(code = 0) {
  if (srv) srv.kill();
  if (runner) runner.kill();
  fs.rmSync(DATA, { recursive: true, force: true });
  if (code) console.error(log.slice(-3000));
  process.exit(code);
}
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

fs.mkdirSync(path.join(DATA, 'runner-home'), { recursive: true });
fs.mkdirSync(M2, { recursive: true });
try { fs.symlinkSync(M2, path.join(DATA, 'runner-home', '.m2')); } catch { /* */ }
// в песочнице с прокси Maven сам его не видит — подсказываем через settings.xml
const px = process.env.https_proxy || process.env.HTTPS_PROXY;
if (px) { const u = new URL(px); fs.writeFileSync(path.join(M2, 'settings.xml'), `<settings><proxies><proxy><id>p</id><active>true</active><protocol>https</protocol><host>${u.hostname}</host><port>${u.port}</port><nonProxyHosts>localhost|127.0.0.1</nonProxyHosts></proxy></proxies></settings>`); }
// Paper 26.x и Velocity 4 требуют Java 25
const JDK25 = ['/usr/lib/jvm/java-25-openjdk-amd64'].find((d) => fs.existsSync(d));
// раннер — отдельной службой, как на VPS: тогда задачи переживают перезапуск Workspace
const SOCK = path.join(DATA, 'runner.sock');
fs.mkdirSync(path.join(DATA, 'files'), { recursive: true });
runner = spawn(process.execPath, [path.join(ROOT, 'server/runner.js'), '--socket', SOCK, '--root', path.join(DATA, 'files'), '--home', path.join(DATA, 'runner-home')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MAVEN_OPTS: '-Duser.home=' + path.join(DATA, 'runner-home'), ...(JDK25 ? { JAVA_HOME: JDK25, PATH: JDK25 + '/bin:' + process.env.PATH } : {}) } });
runner.stdout.on('data', (d) => { log += d; });
runner.stderr.on('data', (d) => { log += d; });
async function startServer() {
  srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: SOCK, NODE_USE_ENV_PROXY: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let mine = '';
  srv.stdout.on('data', (d) => { log += d; mine += d; });
  srv.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80 && !/слушает/.test(mine); i++) await new Promise((r) => setTimeout(r, 100));
}
await startServer();

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; e.code = j.code; e.data = j.data; throw e; } return j;
}
const err = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
const FILES = path.join(DATA, 'files');

/* ---------- маленький WebSocket-клиент (маскирует кадры, как браузер) ---------- */
function wsConnect(p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(BASE + p, { headers: {
      connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'),
      origin: BASE, cookie, ...headers } });
    req.on('response', (res) => resolve({ status: res.statusCode }));
    req.on('error', reject);
    req.on('upgrade', (res, sock, head) => {
      const c = { status: 101, out: '', msgs: [], closed: false, sock, waiters: [] };
      let buf = head;
      const check = () => { c.waiters = c.waiters.filter((w) => !w()); };
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let len = buf[1] & 0x7f, off = 2;
          if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { if (buf.length < 10) break; len = buf.readUInt32BE(6); off = 10; }
          if (buf.length < off + len) break;
          const op = buf[0] & 0x0f, data = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 2) c.out += data.toString('utf8');
          else if (op === 1) c.msgs.push(JSON.parse(data.toString('utf8')));
          else if (op === 8) { c.closed = true; c.closeCode = data.length >= 2 ? data.readUInt16BE(0) : null; }
          else if (op === 9) frame(0xa, data);
        }
        check();
      });
      sock.on('close', () => { c.closed = true; check(); });
      function frame(op, payload) {
        const mask = crypto.randomBytes(4);
        const n = payload.length;
        const head2 = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : Buffer.from([0x80 | op, 0x80 | 126, n >> 8, n & 255]);
        const body = Buffer.from(payload); for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
        sock.write(Buffer.concat([head2, mask, body]));
      }
      c.json = (o) => frame(1, Buffer.from(JSON.stringify(o)));
      c.type = (s) => frame(2, Buffer.from(s));
      c.close = () => { frame(8, Buffer.from([0x03, 0xe8])); sock.end(); };
      c.drop = () => sock.destroy(); // как пропавшая сеть
      c.until = (fn, ms = 5000) => new Promise((res2, rej2) => {
        const t = setTimeout(() => rej2(new Error('не дождался: ' + fn.toString() + '\nвывод: ' + JSON.stringify(c.out.slice(-300)) + '\nсообщения: ' + JSON.stringify(c.msgs))), ms);
        const w = () => { if (fn(c)) { clearTimeout(t); res2(c); return true; } return false; };
        if (!w()) c.waiters.push(w);
      });
      resolve(c);
    });
    req.end();
  });
}

const exited = (c) => c.msgs.some((m) => m.t === 'exit');
async function runAndWait(body, ms = 240000) {
  const { id } = await api('POST', 'code/run', { cols: 100, rows: 30, ...body });
  const c = await wsConnect('/api/code/job?id=' + id);
  await c.until(exited, ms);
  return { id, c, code: c.msgs.find((m) => m.t === 'exit').code };
}

/* ---------- WebSocket защищён ---------- */
const saved = cookie; cookie = '';
ok((await wsConnect('/api/code/job?id=x')).status === 401, 'без входа вывод задачи не открывается');
cookie = saved;
ok((await wsConnect('/api/code/job?id=x', { origin: 'https://evil.example' })).status === 403, 'чужой Origin — 403');

/* ---------- мастер: Paper ---------- */
const vers = await api('GET', 'code/scaffold/versions');
ok(vers.paper.length && vers.velocity.length && vers.spigot.length, 'версии API: Paper ' + vers.paper[0].label + ', Velocity ' + vers.velocity[0].label + (vers.live.length ? ' (из репозиториев: ' + vers.live.join(', ') + ')' : ' (запасные)'));
ok((await err(() => api('POST', 'code/scaffold', { platform: 'paper', name: '1bad name', path: '/' }))).status === 400, 'кривое имя плагина отклоняется');
ok((await err(() => api('POST', 'code/scaffold', { platform: 'paper', name: 'Ok', group: 'Bad Group', path: '/' }))).status === 400, 'кривая группа отклоняется');
const pv = vers.paper[0];
const sc = await api('POST', 'code/scaffold', { platform: 'paper', name: 'HelloCraft', group: 'me.brocker', version: pv.v, author: 'brocker', description: 'Тестовый плагин', path: '/' });
ok(sc.path === '/HelloCraft' && sc.main === '/HelloCraft/src/main/java/me/brocker/hellocraft/HelloCraft.java', 'проект плагина создан, главный класс на месте');
const yml = fs.readFileSync(path.join(FILES, 'HelloCraft/src/main/resources/plugin.yml'), 'utf8');
ok(/main: me\.brocker\.hellocraft\.HelloCraft/.test(yml) && /api-version: '\d+\.\d+'/.test(yml) && /hello:/.test(yml), 'plugin.yml: main, api-version, команда');
ok((await err(() => api('POST', 'code/scaffold', { platform: 'paper', name: 'HelloCraft', path: '/' }))).status === 409, 'повторно в ту же папку нельзя');

let t = await api('GET', 'code/tasks?path=/HelloCraft');
ok(t.kinds.includes('maven') && t.minecraft && t.tasks.find((x) => x.main).id === 'mvn-package', 'задачи: Maven, плагин Minecraft, главная — «Собрать jar»');

const b1 = await runAndWait({ path: '/HelloCraft', task: 'mvn-package' }, 480000);
if (b1.code !== 0) console.log(b1.c.out.slice(-3000));
ok(b1.code === 0 && /BUILD SUCCESS/.test(b1.c.out), 'Maven собрал плагин Paper (Java ' + pv.java + ')');
const art = (await api('GET', 'code/artifacts?path=/HelloCraft')).artifacts;
ok(art.length === 1 && art[0].name === 'HelloCraft-1.0.0.jar' && art[0].path === '/HelloCraft/target/HelloCraft-1.0.0.jar', 'артефакт: HelloCraft-1.0.0.jar (без original-)');
const inJar = execFileSync('unzip', ['-p', path.join(FILES, 'HelloCraft/target/HelloCraft-1.0.0.jar'), 'plugin.yml'], { encoding: 'utf8' });
ok(/version: '1\.0\.0'/.test(inJar), 'в jar версия подставлена в plugin.yml');
const cls = execFileSync('unzip', ['-l', path.join(FILES, 'HelloCraft/target/HelloCraft-1.0.0.jar')], { encoding: 'utf8' });
ok(/HelloCommand\.class/.test(cls) && /JoinListener\.class/.test(cls), 'команда и слушатель скомпилированы');
// повторное подключение к завершённой задаче — тот же вывод
const again = await wsConnect('/api/code/job?id=' + b1.id);
await again.until(exited);
ok(/BUILD SUCCESS/.test(again.out) && again.msgs[0].t === 'ready' && again.msgs[0].job.name.includes('Собрать'), 'повторное подключение: вывод и имя задачи на месте');
again.close();
ok((await api('GET', 'code/jobs?path=/HelloCraft')).jobs.some((j) => j.id === b1.id && !j.running && j.code === 0), 'задача в списке проекта');

/* ---------- мастер: Velocity ---------- */
const vv = vers.velocity[0];
await api('POST', 'code/scaffold', { platform: 'velocity', name: 'ProxyHello', group: 'me.brocker', version: vv.v, path: '/' });
const b2 = await runAndWait({ path: '/ProxyHello', task: 'mvn-package' }, 480000);
ok(b2.code === 0, 'Maven собрал плагин Velocity ' + vv.label);
const vjson = execFileSync('unzip', ['-p', path.join(FILES, 'ProxyHello/target/ProxyHello-1.0.0.jar'), 'velocity-plugin.json'], { encoding: 'utf8' });
ok(JSON.parse(vjson).id === 'proxyhello', 'velocity-plugin.json создан обработчиком аннотаций');

/* ---------- мастер: Spigot (только файлы: репозиторий Spigot может быть недоступен) ---------- */
await api('POST', 'code/scaffold', { platform: 'spigot', name: 'SpigotHi', group: 'me.brocker', version: vers.spigot[0].v, path: '/' });
ok(/ChatColor/.test(fs.readFileSync(path.join(FILES, 'SpigotHi/src/main/java/me/brocker/spigothi/commands/HelloCommand.java'), 'utf8')), 'Spigot: шаблон на ChatColor');

/* ---------- Python: окружение, ввод, остановка ---------- */
fs.mkdirSync(path.join(FILES, 'py'));
fs.writeFileSync(path.join(FILES, 'py/requirements.txt'), '');
fs.writeFileSync(path.join(FILES, 'py/main.py'), 'import sys\nprint("prefix", sys.prefix)\nname = input("Имя? ")\nprint("Привет,", name)\n');
t = await api('GET', 'code/tasks?path=/py');
ok(t.kinds.includes('python') && t.tasks.find((x) => x.main).id === 'py-run', 'Python: задачи и главная — запуск main.py');
const v = await runAndWait({ path: '/py', task: 'py-venv' }, 240000);
ok(v.code === 0 && fs.existsSync(path.join(FILES, 'py/.venv/bin/python')), 'окружение .venv создано');
const r1 = await api('POST', 'code/run', { path: '/py', task: 'py-run', cols: 80, rows: 24 });
const c1 = await wsConnect('/api/code/job?id=' + r1.id);
await c1.until((c) => c.out.includes('Имя?'), 20000);
ok(c1.out.includes(path.join(FILES, 'py/.venv')), 'скрипт запущен в .venv проекта');
ok((await err(() => api('POST', 'code/run', { path: '/py', task: 'py-run' }))).code === 'running', 'та же задача второй раз не запускается (отдаёт id идущей)');
c1.type('Брат\r');
await c1.until(exited, 20000);
ok(/Привет, Брат/.test(c1.out) && c1.msgs.find((m) => m.t === 'exit').code === 0, 'ввод в программу через терминал');

const r2 = await api('POST', 'code/run', { path: '/py', cmd: 'echo start; sleep 60; echo never' });
const c2 = await wsConnect('/api/code/job?id=' + r2.id);
await c2.until((c) => c.out.includes('start'), 10000);
c2.json({ t: 'stop' });
await c2.until(exited, 10000);
ok(!c2.out.includes('never'), 'остановка (Ctrl+C) из окна вывода');
const r3 = await api('POST', 'code/run', { path: '/py', cmd: 'trap "" INT; echo stubborn; sleep 60' });
const c3 = await wsConnect('/api/code/job?id=' + r3.id);
await c3.until((c) => c.out.includes('stubborn'), 10000);
await api('POST', 'code/jobs/' + r3.id + '/stop', {});
await new Promise((r) => setTimeout(r, 500));
ok(!c3.msgs.some((m) => m.t === 'exit'), 'игнорирует Ctrl+C — ещё жив');
await api('POST', 'code/jobs/' + r3.id + '/stop', { force: true });
await c3.until(exited, 10000);
ok(true, 'принудительная остановка');
ok((await err(() => api('DELETE', 'code/jobs/' + r1.id))) === null && !(await api('GET', 'code/jobs?path=/py')).jobs.some((j) => j.id === r1.id), 'завершённую задачу можно убрать из списка');

/* ---------- запуск файла ---------- */
fs.writeFileSync(path.join(FILES, 'py/Hi.java'), 'public class Hi { public static void main(String[] a) { System.out.println("java " + Runtime.version().feature()); } }\n');
const f1 = await runAndWait({ path: '/py', file: '/py/Hi.java' }, 60000);
ok(f1.code === 0 && /java \d+/.test(f1.c.out), 'запуск одного .java-файла');
fs.writeFileSync(path.join(FILES, 'py/x.js'), 'console.log("node", 1 + 1)\n');
const f2 = await runAndWait({ path: '/py', file: '/py/x.js' }, 30000);
ok(f2.code === 0 && /node 2/.test(f2.c.out.replace(/\x1b\[[0-9;]*m/g, '')), 'запуск .js-файла');
ok((await err(() => api('POST', 'code/run', { path: '/py', file: '/py/requirements.txt' }))).code === 'no-runner', 'неизвестный тип файла — понятная ошибка');
ok((await err(() => api('POST', 'code/run', { path: '/py', file: '/../../etc/passwd' }))) !== null, 'файл вне хранилища не запускается');

/* ---------- свои команды ---------- */
await api('PUT', 'code/tasks', { path: '/py', custom: [{ name: 'Привет', cmd: 'echo custom-$((2*21))' }] });
t = await api('GET', 'code/tasks?path=/py');
const my = t.tasks.find((x) => x.group === 'custom');
ok(my && my.name === 'Привет', 'своя команда в списке задач');
const f3 = await runAndWait({ path: '/py', task: my.id }, 20000);
ok(/custom-42/.test(f3.c.out), 'своя команда выполняется');

/* ---------- распаковка zip ---------- */
execFileSync('python3', ['-c', 'import zipfile;z=zipfile.ZipFile("' + path.join(FILES, 'up.zip') + '","w");z.writestr("proj/a.py","print(1)\\n");z.close()']);
fs.mkdirSync(path.join(FILES, 'dest'));
await api('POST', 'code/unzip', { zip: '/up.zip', dest: '/dest' });
ok(fs.readFileSync(path.join(FILES, 'dest/proj/a.py'), 'utf8') === 'print(1)\n', 'zip распакован в папку');
execFileSync('python3', ['-c', 'import zipfile;z=zipfile.ZipFile("' + path.join(FILES, 'evil.zip') + '","w");z.writestr("../evil.txt","x");z.close()']);
ok((await err(() => api('POST', 'code/unzip', { zip: '/evil.zip', dest: '/dest' }))).status === 400 && !fs.existsSync(path.join(FILES, 'evil.txt')), 'zip с ../ отклоняется');

/* ---------- задачи переживают перезапуск Workspace ---------- */
const long = await api('POST', 'code/run', { path: '/py', cmd: 'for i in 1 2 3 4; do echo tick$i; sleep 1; done' });
await new Promise((r) => setTimeout(r, 1200));
srv.kill();
await new Promise((r) => srv.once('exit', r));
await startServer();
const back = await wsConnect('/api/code/job?id=' + long.id);
await back.until(exited, 15000);
ok(/tick1[\s\S]*tick4/.test(back.out) && back.msgs.find((m) => m.t === 'exit').code === 0, 'Workspace перезапустился, а задача доработала — весь вывод на месте');
/* ---------- языковой сервер Java (если jdtls есть: WS_JDTLS_DIR) ---------- */
if (process.env.WS_JDTLS_DIR && fs.existsSync(process.env.WS_JDTLS_DIR)) {
  ok((await api('GET', 'code/tasks?path=/HelloCraft')).lsp === true, 'jdtls найден');
  const L = await wsConnect('/api/code/lsp?path=/HelloCraft');
  let rid = 0;
  const req = (method, params) => { const id = ++rid; L.json({ jsonrpc: '2.0', id, method, params }); return L.until((c) => c.msgs.some((m) => m.id === id), 120000).then((c) => c.msgs.find((m) => m.id === id)); };
  await L.until((c) => c.msgs.some((m) => m.t === 'ready' || m.t === 'error'), 240000);
  const rd = L.msgs.find((m) => m.t === 'ready');
  ok(rd && rd.rootUri.endsWith('/HelloCraft/'), 'jdtls запущен и проинициализирован (через раннер)');
  const uri = rd.rootUri + 'src/main/java/me/brocker/hellocraft/HelloCraft.java';
  let text = fs.readFileSync(path.join(FILES, 'HelloCraft/src/main/java/me/brocker/hellocraft/HelloCraft.java'), 'utf8');
  L.json({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'java', version: 1, text } } });
  // ждём, пока проект Maven импортируется: подсказка по API Bukkit
  const lines = text.split('\n');
  const ln = lines.findIndex((l) => l.includes('getLogger().info'));
  lines.splice(ln, 0, '        getServer().getPlu');
  text = lines.join('\n');
  L.json({ jsonrpc: '2.0', method: 'textDocument/didChange', params: { textDocument: { uri, version: 2 }, contentChanges: [{ text }] } });
  let items = [];
  for (let i = 0; i < 40 && !items.some((x) => /getPluginManager/.test(x.label)); i++) {
    const r = await req('textDocument/completion', { textDocument: { uri }, position: { line: ln, character: '        getServer().getPlu'.length } });
    items = r.result ? (Array.isArray(r.result) ? r.result : r.result.items) : [];
    if (!items.some((x) => /getPluginManager/.test(x.label))) await new Promise((r2) => setTimeout(r2, 3000));
  }
  ok(items.some((x) => /getPluginManager/.test(x.label)), 'подсказка по API Paper: getServer().getPlu → getPluginManager() (' + items.length + ' вариантов)');
  await L.until((c) => c.msgs.some((m) => m.method === 'textDocument/publishDiagnostics' && m.params.uri === uri && m.params.diagnostics.some((d) => d.severity === 1)), 60000);
  ok(true, 'ошибка в незаконченной строке подсвечена (diagnostics)');
  const def = await req('textDocument/definition', { textDocument: { uri }, position: { line: lines.findIndex((l) => l.includes('new HelloCommand')), character: lines.find((l) => l.includes('new HelloCommand')).indexOf('HelloCommand(') + 2 } });
  const loc = Array.isArray(def.result) ? def.result[0] : def.result;
  ok(loc && loc.uri.endsWith('/commands/HelloCommand.java'), 'переход к определению класса');
  const fmt = await req('textDocument/formatting', { textDocument: { uri }, options: { tabSize: 4, insertSpaces: true } });
  ok(Array.isArray(fmt.result), 'форматирование отвечает правками (' + fmt.result.length + ')');
  // вторая вкладка подключается к тому же серверу
  const L2 = await wsConnect('/api/code/lsp?path=/HelloCraft');
  await L2.until((c) => c.msgs.some((m) => m.t === 'ready') && c.msgs.some((m) => m.method === 'textDocument/publishDiagnostics'), 20000).catch((e) => { console.log('L2', L2.status, L2.closed, L2.closeCode, JSON.stringify(L2.msgs).slice(0, 500)); throw e; });
  ok(L2.msgs.some((m) => m.method === 'textDocument/publishDiagnostics'), 'вторая вкладка — тот же сервер, сразу получает ошибки');
  L.close(); L2.close();
}

console.log('\nвсе проверки пройдены 🎉');
cleanup(0);
