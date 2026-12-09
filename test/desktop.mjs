// Тест рабочего стола (сервер): вход в журнал, поиск и сведения о пакетах (apt-cache подменён), ярлыки из .desktop,
// установка только с 2FA и «sudo на 10 минут», одна работа за раз, журнал по кусочкам, запрет удалять системное,
// проверка имён, гостю закрыто, разблокировка экрана паролем. Root-службу заменяет фейк (WS_APT_SYNC).
// Запуск: node test/desktop.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8836, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-desk-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

/* ---------- фейки: apt-cache, исполнитель заявок, ярлыки ---------- */
const BIN = path.join(DATA, 'bin'), APPS = path.join(DATA, 'apps');
fs.mkdirSync(BIN); fs.mkdirSync(APPS);
fs.writeFileSync(path.join(BIN, 'apt-cache'), `#!/bin/sh
echo "$@" >> "${DATA}/apt-cache.args"
if [ "$1" = search ]; then
  printf 'htop-extra - fake extra\\nhtop - interactive processes viewer\\nbashtop - old monitor\\nBad Name - broken line\\n'
elif [ "$1" = show ] && [ "$4" = htop ]; then
  printf 'Package: htop\\nVersion: 3.3.0-4\\nSection: utils\\nInstalled-Size: 434\\nDepends: libc6 (>= 2.34), libncursesw6\\nHomepage: https://htop.dev\\nDescription: interactive processes viewer\\n Htop is an ncursed-based process viewer.\\n .\\n Second paragraph.\\n\\nPackage: htop\\nVersion: 2.0\\n'
fi
`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'apt-sync'), `#!/bin/sh
# $1 заявка, $2 итог, $3 журнал — как root-служба, только без apt
python3 - "$1" "$2" "$3" <<'PY'
import json, sys, time
req = json.load(open(sys.argv[1]))
st = dict(id=req['id'], action=req['action'], pkgs=req['pkgs'], started=int(time.time()*1000))
json.dump(dict(st, state='running'), open(sys.argv[2], 'w'))
with open(sys.argv[3], 'w') as log:
    for p in req['pkgs'] or ['lists']:
        log.write('Setting up ' + p + ' ...\\n'); log.flush(); time.sleep(0.6)
fail = 'broken-pkg' in req['pkgs']
open(sys.argv[3], 'a').write('Ошибка\\n' if fail else 'Готово ✓\\n')
json.dump(dict(st, state='error' if fail else 'done', code=100 if fail else 0, finished=int(time.time()*1000)), open(sys.argv[2], 'w'))
PY
`, { mode: 0o755 });
// Flathub: свой сервер вместо flathub.org; flatpak — список установленного
fs.writeFileSync(path.join(BIN, 'flatpak'), '#!/bin/sh\n[ "$1" = list ] && printf "com.valvesoftware.Steam\\t1.0.0.87\\n"\nexit 0\n', { mode: 0o755 });
const FH_PORT = 9363, fhSeen = [];
const fh = (await import('node:http')).createServer((q, res) => {
  let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => {
    fhSeen.push(q.method + ' ' + q.url + ' ' + b);
    const send = (o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (q.url === '/search') return send({ hits: [
      { app_id: 'com.valvesoftware.Steam', name: 'Steam', summary: 'Launcher for Steam', type: 'desktop-application', icon: 'https://dl.flathub.org/media/com/valvesoftware/Steam/abc/icons/128x128/com.valvesoftware.Steam.png', developer_name: 'Valve', installs_last_month: 88000 },
      { app_id: 'org.evil.App;rm', name: 'Evil', type: 'desktop-application' }, { app_id: 'org.freedesktop.Platform', name: 'Runtime', type: 'runtime' },
      { app_id: 'com.jetbrains.IntelliJ-IDEA-Community', name: 'IntelliJ IDEA', summary: 'IDE', type: 'desktop-application', icon: 'https://evil.example/x.png' }] });
    if (q.url === '/appstream/com.valvesoftware.Steam') return send({ name: 'Steam', summary: 'Launcher', description: '<p>Steam is <b>great</b></p><ul><li>games</li></ul>', developer_name: 'Valve', project_license: 'proprietary', urls: { homepage: 'https://store.steampowered.com/' }, releases: [{ version: '1.0.0.87' }], categories: ['Game'] });
    send({ error: 'not found' }, 404);
  });
}).listen(FH_PORT, '127.0.0.1');
fs.writeFileSync(path.join(APPS, 'htop.desktop'), '[Desktop Entry]\nType=Application\nName=Htop\nName[ru]=Монитор htop\nComment=Process viewer\nExec=htop %F\nTerminal=true\nCategories=System;Monitor;\nIcon=htop\n\n[Desktop Action New]\nName=Other\nExec=evil\n');
fs.writeFileSync(path.join(APPS, 'gimp.desktop'), '[Desktop Entry]\nType=Application\nName=GIMP\nExec=gimp-2.10 %U\nTerminal=false\n');
fs.writeFileSync(path.join(APPS, 'hidden.desktop'), '[Desktop Entry]\nType=Application\nName=Hidden\nExec=x\nNoDisplay=true\n');
fs.writeFileSync(path.join(APPS, 'link.desktop'), '[Desktop Entry]\nType=Link\nName=Link\nURL=http://x\n');

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_APT_CACHE: path.join(BIN, 'apt-cache'), WS_APT_SYNC: path.join(BIN, 'apt-sync'), WS_APP_DIRS: APPS + ':/nonexistent', WS_FLATHUB_API: 'http://127.0.0.1:' + FH_PORT, WS_FLATPAK: path.join(BIN, 'flatpak') },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { fh.close(); srv.kill(); await sleep(400); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const step = () => Math.floor(Date.now() / 30000);
function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; const t = await r.text(); try { j = JSON.parse(t); } catch { j = { _text: t }; } j._status = r.status; return j;
  };
  return c;
}
const waitJob = async (c, ms = 8000) => { const t = Date.now(); let r; while (Date.now() - t < ms) { r = await c.api('GET', 'desktop/apt/job'); if (!r.busy && r.job && r.job.state !== 'running') return r; await sleep(150); } return r; };
const own = client();
try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, step()) });
  const secret = st.secret;

  let r = await own.api('POST', 'desktop/enter');
  ok(r.ok && r.apt === true && r.sudo === 0, 'вход в рабочий стол: магазин доступен, sudo ещё нет');
  r = await own.api('GET', 'me/events');
  ok((r.items || r.events).some((e) => e.kind === 'desktop'), 'вход в рабочий стол — в журнале безопасности');

  /* ---------- поиск и сведения ---------- */
  r = await own.api('GET', 'desktop/apt/search?q=htop');
  const fl = r.items.filter((x) => x.src === 'flathub');
  ok(r.flathub === true && fl.length === 2 && fl[0].pkg === 'flathub:com.valvesoftware.Steam' && fl[0].installed === '1.0.0.87' && fl[0].run === 'flatpak run com.valvesoftware.Steam' && fl[0].gui,
    'поиск и во Flathub: программы с окнами, установленное отмечено, кривые id и среды выполнения отброшены');
  ok(/^\/api\/desktop\/icon\?u=https%3A%2F%2Fdl\.flathub\.org%2Fmedia%2F/.test(fl[0].icon) && fl[1].icon === null, 'иконки — только с dl.flathub.org и через свой сервер');
  ok(fhSeen.some((x) => x.startsWith('POST /search') && /"query":"htop"/.test(x)), 'Flathub получил запрос');
  r.items = r.items.filter((x) => x.src !== 'flathub');
  ok(r.items[0].pkg === 'htop' && r.items.length === 3 && !r.items.some((x) => / /.test(x.pkg)) && r.items[0].featured, 'поиск: точное имя первым, кривые строки отброшены, «проверенная» отмечена');
  ok((await own.api('GET', 'desktop/apt/search?q=' + encodeURIComponent('a;rm -rf /')))._status === 400 && (await own.api('GET', 'desktop/apt/search?q=-o'))._status === 400, 'запрос с ; и короткий флаг — отказ');
  r = await own.api('GET', 'desktop/apt/show?pkg=' + encodeURIComponent('flathub:com.valvesoftware.Steam'));
  ok(r.src === 'flathub' && r.version === '1.0.0.87' && r.dev === 'Valve' && r.installed && /Steam is great\n• games/.test(r.description) && !/</.test(r.description), 'сведения из Flathub: версия, автор, описание без HTML');
  ok((await own.api('GET', 'desktop/apt/show?pkg=' + encodeURIComponent('flathub:org.nope.App')))._status === 404, 'нет во Flathub — 404');
  ok((await own.api('GET', 'desktop/icon?u=' + encodeURIComponent('https://evil.example/a.png')))._status === 400 && (await own.api('GET', 'desktop/icon?u=' + encodeURIComponent('https://dl.flathub.org/media/../../etc.png')))._status === 400, 'иконки: чужой сайт и .. — отказ');
  r = await own.api('GET', 'desktop/apt/featured');
  ok(r.items.find((x) => x.pkg === 'flathub:com.valvesoftware.Steam').installed === '1.0.0.87' && r.items.find((x) => x.pkg === 'firefox').src === 'Mozilla' && r.items.filter((x) => x.src === 'flathub' && x.cat === 'IDE и разработка').length >= 5, 'витрина: Steam из Flathub отмечен установленным, Firefox от Mozilla, IDE');
  ok(/--names-only -- htop/.test(fs.readFileSync(path.join(DATA, 'apt-cache.args'), 'utf8')), 'apt-cache получает запрос после --');
  r = await own.api('GET', 'desktop/apt/show?pkg=htop');
  ok(r.version === '3.3.0-4' && r.size === 434 * 1024 && r.summary === 'interactive processes viewer' && /ncursed/.test(r.description) && r.depends.join() === 'libc6,libncursesw6' && r.run === 'htop', 'сведения: версия, размер, описание, зависимости, команда запуска');
  ok((await own.api('GET', 'desktop/apt/show?pkg=nope'))._status === 404 && (await own.api('GET', 'desktop/apt/show?pkg=..%2Fx'))._status === 400, 'нет пакета — 404, кривое имя — 400');
  r = await own.api('GET', 'desktop/apt/featured');
  ok(r.items.length > 20 && r.items.every((x) => x.pkg && (x.run || x.base) && x.cat && x.d), 'витрина: проверенные программы с описанием и командой');
  ok(r.items.filter((x) => x.base).length === 1 && r.items.find((x) => x.base).pkgs.includes('matchbox-window-manager') && r.items.filter((x) => x.gui).length >= 5, 'витрина: «Графика» — основа (Xvnc + оконный менеджер) и программы с окнами');

  /* ---------- ярлыки ---------- */
  r = await own.api('GET', 'desktop/apps');
  ok(r.items.length === 2 && r.items.find((a) => a.id === 'htop').name === 'Монитор htop' && r.items.find((a) => a.id === 'htop').exec === 'htop' && r.items.find((a) => a.id === 'htop').terminal && r.items.find((a) => a.id === 'gimp').exec === 'gimp-2.10' && !r.items.find((a) => a.id === 'gimp').terminal,
    'ярлыки: русское имя, Exec без %F, консольная/графическая; скрытые и ссылки не показаны, [Desktop Action] не перетирает');

  /* ---------- установка: 2FA ---------- */
  r = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['htop'] });
  ok(r._status === 403 && r.code === 'code' && !fs.existsSync(path.join(DATA, 'apt-request.json')), 'установка без кода 2FA — нельзя, заявка не записана');
  r = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['htop'], code: '000000' });
  ok(r._status === 403 && /не подошёл/.test(r.error), 'неверный код — нельзя');
  ok((await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['htop; reboot'], code: hotp(secret, step() + 1) }))._status === 400, 'кривое имя пакета — 400 (код не потрачен)');
  ok((await own.api('POST', 'desktop/apt', { action: 'remove', pkgs: ['openssh-server'], code: hotp(secret, step() + 1) }))._status === 400 && (await own.api('POST', 'desktop/apt', { action: 'remove', pkgs: ['linux-image-6.8.0-31-generic'] }))._status === 400, 'удалить openssh-server или ядро — нельзя');
  ok((await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['flathub:org.evil;rm'] }))._status === 400 && (await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['flathub:evil.app'] }))._status === 400, 'Flathub: кривой id — 400');
  ok((await own.api('POST', 'desktop/apt', { action: 'purge', pkgs: ['htop'] }))._status === 400 && (await own.api('POST', 'desktop/apt', { action: 'install', pkgs: Array.from({ length: 21 }, (_, i) => 'p' + i) }))._status === 400, 'неизвестное действие и больше 20 пакетов — нельзя');
  r = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['htop', 'mc'], code: hotp(secret, step() + 1) });
  ok(r._status === 200 && r.id && r.sudo > 9 * 60e3, 'с кодом — заявка принята, дальше 10 минут без кода');
  const req = JSON.parse(fs.readFileSync(path.join(DATA, 'apt-request.json'), 'utf8'));
  ok(req.id === r.id && req.action === 'install' && req.pkgs.join() === 'htop,mc', 'заявка для root-службы записана');
  const busy = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['tree'] });
  ok(busy._status === 409, 'пока идёт установка, вторую не начать');
  await sleep(300);
  r = await own.api('GET', 'desktop/apt/job');
  ok(r.busy && r.job.state === 'running' && /Setting up htop/.test(r.log), 'журнал идёт вживую');
  const from = r.size;
  r = await waitJob(own);
  ok(r.job.state === 'done' && r.job.code === 0 && !r.busy, 'установка закончилась');
  const tail = await own.api('GET', 'desktop/apt/job?from=' + from);
  ok(!/Setting up htop/.test(tail.log) && /Готово/.test(tail.log), 'журнал отдаётся с места, где остановились');
  r = await own.api('GET', 'notify');
  ok(r.items.some((n) => /Установка: htop, mc/.test(n.title || n.body) && n.url === '#/desktop'), 'о конце установки — уведомление со ссылкой на рабочий стол');

  /* ---------- без кода в окне sudo; ошибка apt ---------- */
  r = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['broken-pkg'] });
  ok(r._status === 200, 'в течение 10 минут — без нового кода');
  r = await waitJob(own);
  ok(r.job.state === 'error' && r.job.code === 100 && /Ошибка/.test(r.log), 'ошибка apt видна: статус и журнал');
  r = await own.api('GET', 'notify');
  ok(r.items.some((n) => /broken-pkg/.test(n.title) && n.level === 'warn'), 'о неудаче — предупреждение');
  r = await own.api('POST', 'desktop/apt', { action: 'remove', pkgs: ['htop'] });
  ok(r._status === 200 && (await waitJob(own)).job.state === 'done', 'удалить обычную программу можно');
  r = await own.api('POST', 'desktop/apt', { action: 'install', pkgs: ['flathub:com.valvesoftware.Steam'] });
  ok(r._status === 200 && JSON.parse(fs.readFileSync(path.join(DATA, 'apt-request.json'), 'utf8')).pkgs.join() === 'flathub:com.valvesoftware.Steam' && (await waitJob(own)).job.state === 'done', 'Steam из Flathub: заявка для службы');
  r = await own.api('POST', 'desktop/apt', { action: 'upgrade', pkgs: ['htop'] });
  ok(r._status === 200 && JSON.parse(fs.readFileSync(path.join(DATA, 'apt-request.json'), 'utf8')).action === 'upgrade' && JSON.parse(fs.readFileSync(path.join(DATA, 'apt-request.json'), 'utf8')).pkgs.length === 0 && (await waitJob(own)).job.state === 'done', '«Обновить всё» — без списка пакетов');

  /* ---------- разблокировка экрана ---------- */
  ok((await own.api('POST', 'desktop/unlock', { password: 'wrong' }))._status === 403 && (await own.api('POST', 'desktop/unlock', { password: 'correct horse battery' })).ok, 'экран: чужой пароль — нет, свой — да');

  /* ---------- гостю закрыто ---------- */
  const gr = await own.api('POST', 'guests', { username: 'support', perms: { terminal: ['use'] } });
  const g = client(), s = await g.api('POST', 'invite/start', { token: gr.link.split('/i/')[1], password: 'support strong password' });
  await g.api('POST', 'invite/finish', { ticket: s.ticket, code: hotp(s.secret, step()) });
  for (const [m, p] of [['POST', 'desktop/enter'], ['GET', 'desktop/apps'], ['GET', 'desktop/apt/search?q=htop'], ['GET', 'desktop/apt/job'], ['POST', 'desktop/apt']])
    ok((await g.api(m, p, m === 'POST' ? { action: 'update' } : undefined))._status === 403, 'гость: ' + m + ' ' + p + ' — 403');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
