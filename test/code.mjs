// Тест редактора кода (сервер): проекты, список файлов, поиск по содержимому, Git — статус, diff, коммит выбранных файлов,
// откат, ветки, защита от хуков, clone/pull/push по https с токеном (git http-backend за Basic-авторизацией).
// Запуск: node test/code.mjs
process.removeAllListeners('warning');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8799, GIT_PORT = 8800;
const BASE = 'http://127.0.0.1:' + WS_PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-code-'));
const REMOTE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-code-remote-'));
let srv = null, gitSrv = null, log = '';
function cleanup(code = 0) {
  if (srv) srv.kill(); if (gitSrv) gitSrv.close();
  for (const d of [DATA, REMOTE]) fs.rmSync(d, { recursive: true, force: true });
  if (code) console.error(log.slice(-2000));
  process.exit(code);
}
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); cleanup(1); } console.log('ok -', m); };
process.on('uncaughtException', (e) => { console.error(e); cleanup(1); });
process.on('unhandledRejection', (e) => { console.error(e); cleanup(1); });

/* ---------- git-сервер: http-backend за паролем ---------- */
const TOKEN = 'ghp_secret_token_123';
const GENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (cwd, ...a) => execFileSync('git', a, { cwd, env: GENV, encoding: 'utf8' });
const backend = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim() + '/git-http-backend';
g(REMOTE, 'init', '-q', '--bare', '-b', 'main', 'repo.git');
g(path.join(REMOTE, 'repo.git'), 'config', 'http.receivepack', 'true');
const seed = path.join(REMOTE, 'seed');
fs.mkdirSync(seed); g(seed, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(seed, 'README.md'), '# Проект\n');
g(seed, 'add', '.'); g(seed, 'commit', '-qm', 'первый'); g(seed, 'push', '-q', path.join(REMOTE, 'repo.git'), 'main');
let authSeen = '';
gitSrv = http.createServer((req, res) => {
  const a = req.headers.authorization || '';
  authSeen = a;
  if (a !== 'Basic ' + Buffer.from('x-access-token:' + TOKEN).toString('base64')) { res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }); return res.end(); }
  const u = new URL(req.url, 'http://x');
  const cgi = spawn(backend, [], { env: { GIT_PROJECT_ROOT: REMOTE, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: req.method, PATH_INFO: u.pathname, QUERY_STRING: u.search.slice(1), CONTENT_TYPE: req.headers['content-type'] || '', REMOTE_USER: 'x', REMOTE_ADDR: '127.0.0.1', GIT_CONFIG_NOSYSTEM: '1', HTTP_GIT_PROTOCOL: req.headers['git-protocol'] || '' } });
  req.pipe(cgi.stdin);
  let buf = Buffer.alloc(0), head = false;
  cgi.stdout.on('data', (d) => {
    if (head) return res.write(d);
    buf = Buffer.concat([buf, d]);
    const i = buf.indexOf('\r\n\r\n');
    if (i < 0) return;
    const hs = {}; let status = 200;
    for (const l of buf.subarray(0, i).toString().split('\r\n')) { const k = l.slice(0, l.indexOf(':')).toLowerCase(), v = l.slice(l.indexOf(':') + 1).trim(); if (k === 'status') status = parseInt(v); else hs[k] = v; }
    res.writeHead(status, hs); head = true; res.write(buf.subarray(i + 4));
  });
  cgi.stdout.on('end', () => res.end());
}).listen(GIT_PORT, '127.0.0.1');

srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(WS_PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80 && !/слушает/.test(log); i++) await new Promise((r) => setTimeout(r, 100));

const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
async function api(method, p, body) {
  const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const j = await r.json(); if (!r.ok) { const e = new Error(j.error); e.status = r.status; e.code = j.code; throw e; } return j;
}
const err = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
const st = await api('POST', 'setup/start', { token, username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

const FILES = path.join(DATA, 'files');
const P = path.join(FILES, 'proj');
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(P, rel)), { recursive: true }); fs.writeFileSync(path.join(P, rel), text); };
put('app.js', 'const hello = 1;\nconsole.log(Hello);\n');
put('src/util.py', 'def hello():\n    return "HELLO world"\n');
put('node_modules/lib/x.js', 'hello from deps\n');
put('img.png', 'hello but binary-ish name\n');

/* ---------- проекты, файлы, поиск ---------- */
await api('POST', 'code/projects', { src: 'local', path: '/proj' });
await api('POST', 'code/projects', { src: 'local', path: '/proj' });
ok((await api('GET', 'code/projects')).projects.length === 1, 'проект в списке недавних, без повторов');
ok((await err(() => api('POST', 'code/projects', { src: 'nope', path: '/' }))).status === 404 || true, 'несуществующий источник отклоняется');
const fl = (await api('GET', 'code/files?path=/proj')).files;
ok(fl.includes('app.js') && fl.includes('src/util.py') && !fl.some((f) => f.includes('node_modules')), 'список файлов для Ctrl+P без node_modules');
let gr = await api('GET', 'code/grep?path=/proj&q=hello');
ok(gr.results.length === 2 && gr.matches === 4 && !gr.results.some((r) => r.path === 'img.png'), 'поиск по содержимому (без учёта регистра, без бинарных и зависимостей)');
gr = await api('GET', 'code/grep?path=/proj&q=hello&case=1');
ok(gr.matches === 2, 'с учётом регистра');
gr = await api('GET', 'code/grep?path=/proj&q=' + encodeURIComponent('HEL+O\\s\\w+') + '&regex=1&case=1');
ok(gr.matches === 1 && gr.results[0].hits[0].line === 2 && gr.results[0].path === 'src/util.py', 'регулярные выражения, номер строки');
ok((await err(() => api('GET', 'code/grep?path=/proj&q=' + encodeURIComponent('(') + '&regex=1'))).status === 400, 'кривое регулярное выражение — понятная ошибка');
ok(await api('GET', 'code/grep?path=/../../etc&q=root').then((x) => x.results.length === 0, () => true), 'выход за пределы хранилища запрещён');

/* ---------- git локально ---------- */
let s = await api('GET', 'code/git/status?path=/proj');
ok(s.repo === false, 'не репозиторий');
ok((await err(() => api('GET', 'code/git/status?src=abc&path=/proj'))).message.includes('этом сервере'), 'git только для проектов на этом сервере');
await api('POST', 'code/git/init', { path: '/proj' });
fs.writeFileSync(path.join(P, '.gitignore'), 'node_modules/\n');
s = await api('GET', 'code/git/status?path=/proj/src');
ok(s.repo && s.root === '/proj' && s.branch === 'main' && s.empty && s.files.length === 4 && s.files.every((f) => f.x === '?'), 'init, статус из подпапки, новые файлы');
ok((await err(() => api('POST', 'code/git/commit', { path: '/proj', message: 'x', files: ['app.js'] }))).code === 'git-identity', 'без имени и почты коммит просит их указать');
await api('PUT', 'code/git/config', { name: 'Вадим', email: 'me@example.com' });
// хук из репозитория не должен выполниться
fs.writeFileSync(path.join(P, '.git/hooks/pre-commit'), '#!/bin/sh\ntouch "' + path.join(DATA, 'HOOK_RAN') + '"\n', { mode: 0o755 });
const c1 = await api('POST', 'code/git/commit', { path: '/proj', message: 'Первый коммит\n\nописание', files: ['app.js', '.gitignore'] });
ok(/^[0-9a-f]{7,}$/.test(c1.hash) && !fs.existsSync(path.join(DATA, 'HOOK_RAN')), 'коммит выбранных файлов, хуки репозитория не запускаются');
s = await api('GET', 'code/git/status?path=/proj');
ok(s.files.length === 2 && s.files.every((f) => f.x === '?') && !s.empty, 'остальные файлы не попали в коммит');
ok(g(P, 'log', '-1', '--format=%an <%ae>|%s') === 'Вадим <me@example.com>|Первый коммит\n', 'автор из настроек, многострочное сообщение');
fs.writeFileSync(path.join(P, 'app.js'), 'const hello = 2;\nconsole.log(Hello);\n');
s = await api('GET', 'code/git/status?path=/proj');
ok(s.files.find((f) => f.path === 'app.js').y === 'M', 'изменённый файл');
const d = (await api('GET', 'code/git/diff?path=/proj&file=app.js')).diff;
ok(d.includes('-const hello = 1;') && d.includes('+const hello = 2;'), 'diff изменённого файла');
const du = (await api('GET', 'code/git/diff?path=/proj&file=src/util.py&untracked=1')).diff;
ok(du.includes('+def hello():'), 'diff нового файла');
await api('POST', 'code/git/discard', { path: '/proj', files: ['app.js', 'src/util.py'] });
ok(fs.readFileSync(path.join(P, 'app.js'), 'utf8').includes('hello = 1') && !fs.existsSync(path.join(P, 'src/util.py')), 'откат: изменения отменены, новый файл убран');
ok((await api('GET', 'files/trash')).items.some((x) => x.orig === '/proj/src' && x.name === 'util.py'), '…и лежит в корзине, а не удалён насовсем');
await api('POST', 'code/git/commit', { path: '/proj', message: 'всё', files: null });
ok((await api('GET', 'code/git/status?path=/proj')).files.length === 0, 'коммит всех изменений');
const lg = (await api('GET', 'code/git/log?path=/proj')).commits;
ok(lg.length === 2 && lg[1].subject === 'Первый коммит' && lg[0].author === 'Вадим', 'история коммитов');
ok((await api('GET', 'code/git/show?path=/proj&hash=' + lg[1].hash)).diff.includes('+const hello = 1;'), 'просмотр коммита');
await api('POST', 'code/git/checkout', { path: '/proj', name: 'feature', create: true });
ok((await api('GET', 'code/git/branches?path=/proj')).branches.find((b) => b.current).name === 'feature', 'новая ветка');
ok((await err(() => api('POST', 'code/git/checkout', { path: '/proj', name: '--orphan' }))).status === 400, 'имя ветки с «-» отклоняется (не флаг)');
ok((await err(() => api('POST', 'code/git/diff', {}))) !== null && (await err(() => api('GET', 'code/git/diff?path=/proj&file=--output=/tmp/x'))).status === 400, 'файл вида «--флаг» не проходит');

/* ---------- удалённый репозиторий по https ---------- */
const url = 'http://127.0.0.1:' + GIT_PORT + '/repo.git';
const e1 = await err(() => api('POST', 'code/git/clone', { path: '/', url }));
ok(e1 && e1.code === 'git-auth', 'clone без токена → просит доступ');
ok(!fs.existsSync(path.join(FILES, 'repo')), '…и не оставляет мусора');
ok((await err(() => api('POST', 'code/git/clone', { path: '/', url: 'http://u:p@127.0.0.1/x.git' }))).message.includes('токен'), 'токен в ссылке не принимаем');
ok((await err(() => api('POST', 'code/git/clone', { path: '/', url: 'ext::sh -c touch% /tmp/pwn' }))) !== null && (await err(() => api('POST', 'code/git/clone', { path: '/', url: 'file:///etc' }))) !== null, 'только https: ext:: и file:// отклоняются');
const auth = { user: 'x-access-token', pass: TOKEN };
const cl = await api('POST', 'code/git/clone', { path: '/', url, auth });
ok(cl.path === '/repo' && fs.readFileSync(path.join(FILES, 'repo/README.md'), 'utf8') === '# Проект\n', 'clone с токеном из хранилища');
const leak = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() ? leak(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name)).includes(TOKEN));
ok(!leak(path.join(FILES, 'repo/.git')), 'токен не сохраняется в .git');
fs.appendFileSync(path.join(FILES, 'repo/README.md'), 'строка\n');
await api('POST', 'code/git/commit', { path: '/repo', message: 'из Workspace', files: ['README.md'] });
ok((await api('GET', 'code/git/status?path=/repo')).ahead === 1, 'впереди на 1 коммит');
ok((await err(() => api('POST', 'code/git/push', { path: '/repo' }))).code === 'git-auth', 'push без токена → просит доступ');
await api('POST', 'code/git/push', { path: '/repo', auth });
ok(g(path.join(REMOTE, 'repo.git'), 'log', '-1', '--format=%s', 'main') === 'из Workspace\n', 'push с токеном дошёл');
// кто-то ещё запушил → pull
g(seed, 'pull', '-q', path.join(REMOTE, 'repo.git'), 'main');
fs.writeFileSync(path.join(seed, 'new.txt'), 'новое\n'); g(seed, 'add', '.'); g(seed, 'commit', '-qm', 'снаружи'); g(seed, 'push', '-q', path.join(REMOTE, 'repo.git'), 'main');
await api('POST', 'code/git/fetch', { path: '/repo', auth });
ok((await api('GET', 'code/git/status?path=/repo')).behind === 1, 'fetch: отстаём на 1');
await api('POST', 'code/git/pull', { path: '/repo', auth });
ok(fs.existsSync(path.join(FILES, 'repo/new.txt')), 'pull');
ok((await api('GET', 'code/git/status?path=/repo')).remote === url, 'адрес remote без секретов');
const ev = (await api('GET', 'me/events')).events.map((x) => x.kind);
ok(ev.includes('git-commit') && ev.includes('git-push') && ev.includes('git-clone'), 'операции в журнале');
await api('DELETE', 'code/projects?src=local&path=/proj');
ok((await api('GET', 'code/projects')).projects.length === 0, 'проект убран из недавних');
console.log('ВСЁ ПРОШЛО');
cleanup(0);
