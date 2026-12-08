// Рабочий стол: программы сервера. Поиск в apt (от имени Workspace — права не нужны), установка и удаление —
// через root-службу workspace-apt: Workspace пишет заявку apt-request.json, служба (deploy/apt-sync.py) сама
// ещё раз проверяет имена пакетов и запрещённые к удалению, ставит пакеты и пишет журнал apt-log.txt и итог
// apt-status.json. Установка — только владельцу и только с кодом 2FA (дальше 10 минут без кода в этой сессии).
// Ярлыки программ — из .desktop-файлов: консольные открываются в терминале рабочего стола.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from './config.js';
import { db, logEvent } from './db.js';
import { fail } from './http.js';
import * as A from './auth.js';
import { notify } from './telegram.js';

const REQ = path.join(config.dataDir, 'apt-request.json');
const STATUS = path.join(config.dataDir, 'apt-status.json');
const LOG = path.join(config.dataDir, 'apt-log.txt');

/** имя пакета Debian: строчные буквы, цифры, + - . (и архитектура :amd64) */
export const PKG = /^[a-z0-9][a-z0-9+.-]{0,99}(:[a-z0-9]{1,16})?$/;
/** что нельзя удалить из рабочего стола: без этого сервер (или сам Workspace) перестанет работать.
 * Тот же список проверяет и root-служба — она не доверяет заявке. */
export const PROTECTED = /^(apt|dpkg|libc6|libc-bin|base-files|base-passwd|bash|coreutils|dash|debconf|init|init-system-helpers|login|passwd|mount|util-linux|sudo|systemd|systemd-sysv|libsystemd0|dbus|udev|openssh-server|openssh-client|ssh|caddy|nodejs|python3|python3-minimal|ufw|iptables|nftables|netplan\.io|ifupdown|network-manager|cloud-init|grub.*|linux-image.*|linux-generic.*|linux-headers.*|linux-modules.*|shim-signed|ca-certificates|openssl|tzdata|ubuntu-minimal|ubuntu-server|ubuntu-standard|postfix|dovecot-.*|rspamd|redis-server|wireguard.*|xray)$/;

/* ---------- витрина: проверенные консольные программы ---------- */
export const FEATURED = [
  { pkg: 'htop', name: 'htop', run: 'htop', cat: 'Система', d: 'Процессы и нагрузка в реальном времени: кто ест память и процессор' },
  { pkg: 'btop', name: 'btop', run: 'btop', cat: 'Система', d: 'Красивый монитор системы: графики процессора, памяти, диска и сети' },
  { pkg: 'ncdu', name: 'ncdu', run: 'ncdu /', cat: 'Система', d: 'Что занимает место на диске — по папкам, с удалением прямо из списка' },
  { pkg: 'glances', name: 'Glances', run: 'glances', cat: 'Система', d: 'Всё о сервере на одном экране: нагрузка, диски, сеть, датчики' },
  { pkg: 'neofetch', name: 'neofetch', run: 'neofetch; read -n1 -rsp $\'\\nНажми любую клавишу…\'', cat: 'Система', d: 'Карточка системы с логотипом дистрибутива' },
  { pkg: 'mc', name: 'Midnight Commander', run: 'mc', cat: 'Файлы', d: 'Двухпанельный файловый менеджер: копировать, переносить, править' },
  { pkg: 'ranger', name: 'ranger', run: 'ranger', cat: 'Файлы', d: 'Файловый менеджер в стиле Vim с предпросмотром' },
  { pkg: 'tree', name: 'tree', run: 'tree -L 2 | less -R', cat: 'Файлы', d: 'Дерево папок одной командой' },
  { pkg: 'neovim', name: 'Neovim', run: 'nvim', cat: 'Разработка', d: 'Мощный текстовый редактор для кода и конфигов' },
  { pkg: 'micro', name: 'micro', run: 'micro', cat: 'Разработка', d: 'Простой редактор с привычными Ctrl+S, Ctrl+C, Ctrl+V' },
  { pkg: 'tmux', name: 'tmux', run: 'tmux new -A -s desk', cat: 'Разработка', d: 'Несколько терминалов в одном окне, сессии не умирают' },
  { pkg: 'git', name: 'Git', run: 'git --version; bash', cat: 'Разработка', d: 'Контроль версий' },
  { pkg: 'jq', name: 'jq', run: 'jq --help | less', cat: 'Разработка', d: 'Разбор и фильтрация JSON в терминале' },
  { pkg: 'ripgrep', name: 'ripgrep', run: 'rg --help | less', cat: 'Разработка', d: 'Очень быстрый поиск по тексту в файлах (rg)' },
  { pkg: 'bat', name: 'bat', run: 'batcat --help | less', cat: 'Разработка', d: 'cat с подсветкой синтаксиса и номерами строк (batcat)' },
  { pkg: 'w3m', name: 'w3m', run: 'w3m https://duckduckgo.com/lite', cat: 'Интернет', d: 'Текстовый браузер: страницы прямо в терминале' },
  { pkg: 'lynx', name: 'Lynx', run: 'lynx https://lite.duckduckgo.com', cat: 'Интернет', d: 'Классический текстовый браузер' },
  { pkg: 'newsboat', name: 'Newsboat', run: 'newsboat', cat: 'Интернет', d: 'Читалка RSS-лент' },
  { pkg: 'speedtest-cli', name: 'Speedtest', run: 'speedtest-cli; read -n1 -rsp $\'\\nНажми любую клавишу…\'', cat: 'Сеть', d: 'Скорость интернета у сервера' },
  { pkg: 'iftop', name: 'iftop', run: 'sudo iftop', cat: 'Сеть', d: 'Кто и сколько качает через сеть — по соединениям' },
  { pkg: 'nethogs', name: 'NetHogs', run: 'sudo nethogs', cat: 'Сеть', d: 'Сетевой трафик по программам' },
  { pkg: 'mtr-tiny', name: 'mtr', run: 'mtr 1.1.1.1', cat: 'Сеть', d: 'traceroute и ping в одном: где теряются пакеты' },
  { pkg: 'ffmpeg', name: 'FFmpeg', run: 'ffmpeg -hide_banner -h | less', cat: 'Медиа', d: 'Конвертировать видео и звук' },
  { pkg: 'cmus', name: 'cmus', run: 'cmus', cat: 'Медиа', d: 'Музыкальный плеер для своей медиатеки' },
  { pkg: 'calcurse', name: 'calcurse', run: 'calcurse', cat: 'Офис', d: 'Календарь и список дел в терминале' },
  { pkg: 'sc-im', name: 'sc-im', run: 'sc-im', cat: 'Офис', d: 'Таблицы в терминале (как Excel, только с клавиатуры)' },
  { pkg: 'cmatrix', name: 'cmatrix', run: 'cmatrix', cat: 'Развлечения', d: 'Тот самый «дождь» из «Матрицы»' },
  // графика: программы с окнами рисуются на сервере (Xvnc) и показываются в окне рабочего стола
  { pkg: 'tigervnc-standalone-server', pkgs: ['tigervnc-standalone-server', 'matchbox-window-manager', 'fonts-dejavu-core'], name: 'Графика: основа', cat: 'Графика', base: true, d: 'Нужна для программ с окнами: экран в памяти сервера (Xvnc) и оконный менеджер. Ставится один раз' },
  { pkg: 'mousepad', name: 'Mousepad', run: 'mousepad', gui: true, cat: 'Графика', d: 'Простой текстовый редактор с окнами и вкладками' },
  { pkg: 'galculator', name: 'Калькулятор', run: 'galculator', gui: true, cat: 'Графика', d: 'Обычный и инженерный калькулятор' },
  { pkg: 'thunar', name: 'Thunar', run: 'thunar', gui: true, cat: 'Графика', d: 'Файловый менеджер с окнами: мышкой, перетаскиванием' },
  { pkg: 'ristretto', name: 'Ristretto', run: 'ristretto', gui: true, cat: 'Графика', d: 'Просмотр картинок' },
  { pkg: 'gimp', name: 'GIMP', run: 'gimp', gui: true, cat: 'Графика', d: 'Редактор фотографий и рисунков (тяжёлый — нужен 1 ГБ свободной памяти)' },
  { pkg: 'inkscape', name: 'Inkscape', run: 'inkscape', gui: true, cat: 'Графика', d: 'Векторная графика: логотипы, схемы, SVG' },
  { pkg: 'libreoffice-writer', name: 'LibreOffice Writer', run: 'libreoffice --writer', gui: true, cat: 'Графика', d: 'Документы Word: открыть, поправить, сохранить' },
  { pkg: 'libreoffice-calc', name: 'LibreOffice Calc', run: 'libreoffice --calc', gui: true, cat: 'Графика', d: 'Таблицы Excel' },
  { pkg: 'x11-apps', name: 'xclock и xeyes', run: 'xclock', gui: true, cat: 'Графика', d: 'Крошечные программы, чтобы проверить, что графика работает' },
];
const runOf = new Map(FEATURED.map((f) => [f.pkg, f]));

/* ---------- apt: поиск и сведения ---------- */
const exec = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 20000, maxBuffer: 8 << 20, env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, ...opts }, (err, out, se) => resolve({ err, out: String(out || ''), se: String(se || '') }));
});
/** установленные пакеты из списка: Map(имя → версия) */
async function installed(names) {
  if (!names.length) return new Map();
  const r = await exec('dpkg-query', ['-W', '-f', '${Package}\t${Version}\t${db:Status-Abbrev}\n', '--', ...names]);
  const m = new Map();
  for (const l of r.out.split('\n')) { const [n, v, st] = l.split('\t'); if (n && /^ii/.test(st || '')) m.set(n, v); }
  return m;
}
export async function search(q) {
  q = String(q || '').trim().toLowerCase();
  if (!q) return { items: [] };
  if (!/^\w[\w .+-]{1,59}$/.test(q)) fail(400, 'Ищи по названию: буквы, цифры, пробел, + - .');
  const r = await exec(config.aptCache, ['search', '--names-only', '--', q]);
  if (r.err && r.err.code === 'ENOENT') fail(501, 'На сервере нет apt — магазин работает на Debian и Ubuntu', 'no-apt');
  const words = q.split(/\s+/);
  let items = r.out.split('\n').map((l) => { const i = l.indexOf(' - '); return i > 0 ? { pkg: l.slice(0, i).trim(), d: l.slice(i + 3).trim() } : null; })
    .filter((x) => x && PKG.test(x.pkg));
  // сначала точное имя, потом начинающиеся с запроса, потом короткие
  const rank = (x) => (x.pkg === q ? 0 : x.pkg.startsWith(words[0]) ? 1 : 2) * 1000 + x.pkg.length;
  items = items.sort((a, b) => rank(a) - rank(b)).slice(0, 60);
  const inst = await installed(items.map((x) => x.pkg));
  return { items: items.map((x) => ({ ...x, installed: inst.get(x.pkg) || null, featured: runOf.has(x.pkg), protected: PROTECTED.test(x.pkg) })) };
}
export async function show(pkg) {
  if (!PKG.test(pkg)) fail(400, 'Неверное имя пакета');
  const r = await exec(config.aptCache, ['show', '--no-all-versions', '--', pkg]);
  if (!r.out.trim()) fail(404, 'Пакета «' + pkg + '» нет в apt — может, сначала обновить списки?');
  const f = {}; let last = null;
  for (const l of r.out.split('\n')) {
    if (!l.trim()) { if (Object.keys(f).length) break; continue; }
    if (/^\s/.test(l) && last) { f[last] += '\n' + l.trim().replace(/^\.$/, ''); continue; }
    const i = l.indexOf(':'); if (i < 0) continue;
    last = l.slice(0, i); f[last] = l.slice(i + 1).trim();
  }
  const inst = await installed([pkg]);
  const desc = (f['Description-ru'] || f['Description-en'] || f.Description || '').split('\n');
  return { pkg, version: f.Version || '', section: f.Section || '', size: +(f['Installed-Size'] || 0) * 1024, homepage: f.Homepage || '', summary: desc[0] || '', description: desc.slice(1).join('\n').trim(),
    depends: (f.Depends || '').split(',').map((x) => x.trim().split(' ')[0]).filter(Boolean).slice(0, 40), installed: inst.get(pkg) || null, protected: PROTECTED.test(pkg), run: runOf.has(pkg) ? runOf.get(pkg).run || null : null, gui: !!(runOf.get(pkg) || {}).gui };
}
export async function featured() {
  const inst = await installed(FEATURED.map((f) => f.pkg));
  return { items: FEATURED.map((f) => ({ ...f, installed: inst.get(f.pkg) || null })) };
}

/* ---------- ярлыки программ (.desktop) ---------- */
const unesc = (s) => s.replace(/\\s/g, ' ').replace(/\\n/g, ' ').replace(/\\t/g, ' ').replace(/\\\\/g, '\\');
function parseDesktop(text) {
  const o = {}; let inEntry = false;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (l.startsWith('[')) { inEntry = l === '[Desktop Entry]'; continue; }
    if (!inEntry || !l || l.startsWith('#')) continue;
    const i = l.indexOf('='); if (i < 0) continue;
    o[l.slice(0, i).trim()] = unesc(l.slice(i + 1).trim());
  }
  return o;
}
/** Exec без полевых кодов (%f %U …): что запустить */
const cleanExec = (e) => e.replace(/\s%[fFuUdDnNickvm]/g, '').replace(/%%/g, '%').trim();
export function apps() {
  const out = [], seen = new Set();
  for (const dir of config.appDirs.split(':').filter(Boolean)) {
    let list = []; try { list = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch { continue; }
    for (const f of list.slice(0, 2000)) {
      if (seen.has(f)) continue;
      let t; try { t = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { continue; }
      if (t.length > 200000) continue;
      const d = parseDesktop(t);
      if (d.Type !== 'Application' || !d.Exec || /^true$/i.test(d.NoDisplay || '') || /^true$/i.test(d.Hidden || '')) continue;
      seen.add(f);
      out.push({ id: f.replace(/\.desktop$/, ''), name: d['Name[ru]'] || d.Name || f, comment: d['Comment[ru]'] || d.Comment || d['GenericName[ru]'] || d.GenericName || '',
        exec: cleanExec(d.Exec).slice(0, 500), terminal: /^true$/i.test(d.Terminal || ''), cats: (d.Categories || '').split(';').filter(Boolean).slice(0, 6), icon: (d.Icon || '').slice(0, 100) });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'ru')).slice(0, 500);
}

/* ---------- установка и удаление ---------- */
// «sudo на 10 минут»: после кода 2FA эта сессия может ставить программы без нового кода
const SUDO_MS = 10 * 60e3;
const sudo = new Map(); // id сессии → до какого времени
function needSudo(ctx, code) {
  const sid = ctx.user.id, until = sudo.get(sid) || 0;
  if (until > Date.now() && !code) return;
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.user.user_id);
  const key = 'apt:' + ctx.ip;
  if (A.throttled(key)) fail(429, 'Слишком много попыток — подожди немного');
  const step = A.checkTotp(u.totp_secret, String(code || ''), u.totp_last);
  if (!step) { A.noteFail(key); fail(403, code ? 'Код не подошёл — нужен свежий код из приложения-аутентификатора' : 'Нужен код 2FA', 'code'); }
  db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(step, u.id);
  sudo.set(sid, Date.now() + SUDO_MS);
}
export const sudoLeft = (ctx) => Math.max(0, (sudo.get(ctx.user.id) || 0) - Date.now());

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let current = null; // { id, action, pkgs, started, by }
export function status(from = 0) {
  const st = readJson(STATUS, {});
  let log = '', size = 0;
  try {
    size = fs.statSync(LOG).size;
    const start = Math.max(0, Math.min(+from || 0, size));
    const n = Math.min(size - start, 256 << 10);
    if (n > 0) { const fd = fs.openSync(LOG, 'r'); const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, size - n > start ? size - n : start); fs.closeSync(fd); log = b.toString('utf8'); }
  } catch { /* журнала ещё нет */ }
  // служба не взяла заявку за 2 минуты (не установлена или сломана) — не держим «очередь» вечно
  if (current && st.id !== current.id && Date.now() - current.started > 120e3) {
    const c = current, err = { id: c.id, action: c.action, pkgs: c.pkgs, state: 'error', code: null, error: 'Служба workspace-apt не ответила — обнови Workspace на сервере (install.sh)', started: c.started, finished: Date.now() };
    finish(err);
    return { job: err, log, size, busy: false };
  }
  const job = current && st.id !== current.id ? { ...current, state: 'queued' } : st.id ? { id: st.id, action: st.action, pkgs: st.pkgs || [], state: st.state, code: st.code ?? null, error: st.error || null, started: st.started, finished: st.finished || null } : null;
  if (current && st.id === current.id && st.state !== 'running') finish(st);
  return { job, log, size, busy: !!current };
}
function finish(st) {
  const c = current; current = null;
  if (!c) return;
  const ok = st.state === 'done';
  const what = (c.action === 'remove' ? 'Удаление' : c.action === 'update' ? 'Обновление списков' : 'Установка') + (c.pkgs.length ? ': ' + c.pkgs.join(', ') : '');
  logEvent('desktop-apt', { ok, detail: what + (ok ? '' : ' — ошибка ' + (st.code ?? '')) });
  notify((ok ? '📦 ' : '⚠️ ') + '<b>' + what + '</b>' + (ok ? '\nГотово.' : '\nНе получилось — журнал в «Магазине» рабочего стола.'), { mod: 'system', level: ok ? 'info' : 'warn', url: '#/desktop', silent: true }).catch(() => {});
}
// служба может закончить, пока никто не смотрит — проверяем сами
setInterval(() => { if (current) status(1e15); }, 2000).unref();

export function start(ctx, { action, pkgs = [], code } = {}) {
  if (!['install', 'remove', 'update'].includes(action)) fail(400, 'Неизвестное действие');
  pkgs = [...new Set((Array.isArray(pkgs) ? pkgs : []).map((x) => String(x).trim()))];
  if (action !== 'update' && !pkgs.length) fail(400, 'Не выбраны пакеты');
  if (pkgs.length > 20) fail(400, 'Не больше 20 пакетов за раз');
  for (const p of pkgs) if (!PKG.test(p)) fail(400, 'Неверное имя пакета: ' + p);
  if (action === 'remove') for (const p of pkgs) if (PROTECTED.test(p)) fail(400, '«' + p + '» нужен серверу или Workspace — его отсюда удалить нельзя');
  if (current) { status(1e15); if (current) fail(409, 'Уже идёт ' + (current.action === 'remove' ? 'удаление' : 'установка') + ' — дождись конца'); }
  needSudo(ctx, code);
  const id = crypto.randomBytes(6).toString('hex');
  current = { id, action, pkgs: action === 'update' ? [] : pkgs, started: Date.now() };
  const req = { id, action, pkgs: current.pkgs, ts: Date.now() };
  fs.writeFileSync(REQ + '.tmp', JSON.stringify(req), { mode: 0o644 });
  fs.renameSync(REQ + '.tmp', REQ);
  logEvent('desktop-apt', { ip: ctx.ip, ua: ctx.ua, detail: 'запуск: ' + action + ' ' + pkgs.join(' ') });
  // в разработке и тестах — сразу свой исполнитель (на сервере заявку подхватит root-служба по изменению файла)
  if (config.aptSync) execFile('/bin/sh', ['-c', config.aptSync + ' "$0" "$1" "$2"', REQ, STATUS, LOG], { timeout: 30 * 60e3 }, () => status(1e15));
  return { id, sudo: sudoLeft(ctx) };
}

/** вход в рабочий стол — в журнал безопасности (без уведомления: это ты сам) */
export function entered(ctx) {
  logEvent('desktop', { ip: ctx.ip, ua: ctx.ua, detail: 'вход в рабочий стол' });
  return { ok: true, sudo: sudoLeft(ctx), apt: !!config.aptSync || fs.existsSync('/etc/systemd/system/workspace-apt.path') };
}
/** разблокировать экран: пароль от аккаунта (защита от случайного взгляда, когда отошёл от компьютера) */
export function unlock(ctx, password) {
  const key = 'desk-unlock:' + ctx.ip;
  if (A.throttled(key)) fail(429, 'Слишком много попыток — подожди немного');
  const u = db.prepare('SELECT pass FROM users WHERE id = ?').get(ctx.user.user_id);
  if (!A.checkPassword(String(password || ''), u.pass)) { A.noteFail(key); logEvent('desktop-unlock', { ok: false, ip: ctx.ip, ua: ctx.ua }); fail(403, 'Пароль не подошёл'); }
  return { ok: true };
}
