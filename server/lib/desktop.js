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
/** программа Flathub: «flathub:» + её id (обратное доменное имя). Ставит та же root-служба: flatpak install --system */
export const FLAT = /^flathub:[A-Za-z0-9_-]{1,60}(\.[A-Za-z0-9_-]{1,60}){2,6}$/;
const validPkg = (p) => PKG.test(p) || (FLAT.test(p) && p.length <= 160);
const fp = (id, name, cat, d) => ({ pkg: 'flathub:' + id, src: 'flathub', name, run: 'flatpak run ' + id, gui: true, cat, d });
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
  { pkg: 'tigervnc-standalone-server', pkgs: ['tigervnc-standalone-server', 'matchbox-window-manager', 'fonts-dejavu-core', 'pulseaudio', 'pulseaudio-utils'], name: 'Графика: основа', cat: 'Графика', base: true, d: 'Нужна для программ с окнами: экран в памяти сервера (Xvnc), оконный менеджер и звук (PulseAudio). Ставится один раз' },
  { pkg: 'mousepad', name: 'Mousepad', run: 'mousepad', gui: true, cat: 'Графика', d: 'Простой текстовый редактор с окнами и вкладками' },
  { pkg: 'galculator', name: 'Калькулятор', run: 'galculator', gui: true, cat: 'Графика', d: 'Обычный и инженерный калькулятор' },
  { pkg: 'thunar', name: 'Thunar', run: 'thunar', gui: true, cat: 'Графика', d: 'Файловый менеджер с окнами: мышкой, перетаскиванием' },
  { pkg: 'ristretto', name: 'Ristretto', run: 'ristretto', gui: true, cat: 'Графика', d: 'Просмотр картинок' },
  { pkg: 'gimp', name: 'GIMP', run: 'gimp', gui: true, cat: 'Графика', d: 'Редактор фотографий и рисунков (тяжёлый — нужен 1 ГБ свободной памяти)' },
  { pkg: 'inkscape', name: 'Inkscape', run: 'inkscape', gui: true, cat: 'Графика', d: 'Векторная графика: логотипы, схемы, SVG' },
  { pkg: 'libreoffice-writer', name: 'LibreOffice Writer', run: 'libreoffice --writer', gui: true, cat: 'Графика', d: 'Документы Word: открыть, поправить, сохранить' },
  { pkg: 'libreoffice-calc', name: 'LibreOffice Calc', run: 'libreoffice --calc', gui: true, cat: 'Графика', d: 'Таблицы Excel' },
  { pkg: 'x11-apps', name: 'xclock и xeyes', run: 'xclock', gui: true, cat: 'Графика', d: 'Крошечные программы, чтобы проверить, что графика работает' },
  // сторонние: ставит root-служба из своего списка источников (ключи сверяет по отпечатку)
  { pkg: 'firefox', src: 'Mozilla', name: 'Firefox', run: 'firefox', gui: true, cat: 'Интернет', d: 'Браузер — настоящий пакет от Mozilla (не snap), обновляется через «Обновить всё»' },
  { pkg: 'google-chrome-stable', src: 'Google', name: 'Google Chrome', run: 'google-chrome-stable --no-first-run --no-default-browser-check', gui: true, cat: 'Интернет', d: 'Браузер Google из его собственного репозитория' },
  { pkg: 'discord', src: 'Discord', name: 'Discord', run: 'discord', gui: true, cat: 'Общение', d: 'Чаты и серверы. Официальный .deb с discord.com; «Установить» ещё раз — обновит' },
  fp('org.telegram.desktop', 'Telegram', 'Общение', 'Telegram для компьютера'),
  fp('com.slack.Slack', 'Slack', 'Общение', 'Рабочие чаты'),
  fp('us.zoom.Zoom', 'Zoom', 'Общение', 'Видеозвонки (без камеры и звука — это сервер)'),
  fp('org.mozilla.Thunderbird', 'Thunderbird', 'Общение', 'Почтовый клиент'),
  fp('org.chromium.Chromium', 'Chromium', 'Интернет', 'Открытый браузер, на котором построен Chrome'),
  fp('org.qbittorrent.qBittorrent', 'qBittorrent', 'Интернет', 'Торренты качает сервер — быстро и без твоего трафика'),
  fp('com.visualstudio.code', 'Visual Studio Code', 'IDE и разработка', 'Редактор кода от Microsoft с расширениями'),
  fp('com.vscodium.codium', 'VSCodium', 'IDE и разработка', 'VS Code без телеметрии Microsoft'),
  fp('com.jetbrains.IntelliJ-IDEA-Community', 'IntelliJ IDEA', 'IDE и разработка', 'IDE для Java и Kotlin от JetBrains (бесплатная)'),
  fp('com.jetbrains.PyCharm-Community', 'PyCharm', 'IDE и разработка', 'IDE для Python от JetBrains (бесплатная)'),
  fp('com.jetbrains.WebStorm', 'WebStorm', 'IDE и разработка', 'IDE для JavaScript и TypeScript (нужна лицензия JetBrains)'),
  fp('com.jetbrains.CLion', 'CLion', 'IDE и разработка', 'IDE для C и C++ (нужна лицензия JetBrains)'),
  fp('com.google.AndroidStudio', 'Android Studio', 'IDE и разработка', 'Приложения для Android (тяжёлая: от 4 ГБ памяти)'),
  fp('com.sublimetext.three', 'Sublime Text', 'IDE и разработка', 'Быстрый редактор кода'),
  fp('io.dbeaver.DBeaverCommunity', 'DBeaver', 'IDE и разработка', 'Клиент для любых баз данных'),
  fp('com.getpostman.Postman', 'Postman', 'IDE и разработка', 'Проверять HTTP API'),
  fp('com.valvesoftware.Steam', 'Steam', 'Игры', 'Магазин и библиотека игр. Без видеокарты сервера играть можно разве что в лёгкие 2D-игры, и без звука'),
  fp('org.prismlauncher.PrismLauncher', 'Prism Launcher', 'Игры', 'Лаунчер Minecraft'),
  fp('com.heroicgameslauncher.hgl', 'Heroic', 'Игры', 'Игры из Epic Games и GOG'),
  fp('net.supertuxkart.SuperTuxKart', 'SuperTuxKart', 'Игры', 'Гонки на картах'),
  fp('org.videolan.VLC', 'VLC', 'Медиа', 'Видеоплеер, который открывает всё'),
  fp('com.spotify.Client', 'Spotify', 'Медиа', 'Музыка (звук из окна в браузер пока не передаётся)'),
  fp('com.obsproject.Studio', 'OBS Studio', 'Медиа', 'Запись и стримы'),
  fp('org.blender.Blender', 'Blender', 'Медиа', '3D-моделирование и рендер на процессоре сервера'),
  fp('org.kde.krita', 'Krita', 'Медиа', 'Рисование'),
  fp('org.kde.kdenlive', 'Kdenlive', 'Медиа', 'Монтаж видео'),
  fp('org.audacityteam.Audacity', 'Audacity', 'Медиа', 'Редактор звука'),
  fp('md.obsidian.Obsidian', 'Obsidian', 'Офис', 'Заметки в Markdown'),
  fp('org.libreoffice.LibreOffice', 'LibreOffice', 'Офис', 'Весь офисный пакет: документы, таблицы, презентации'),
  fp('org.onlyoffice.desktopeditors', 'ONLYOFFICE', 'Офис', 'Офис, похожий на Microsoft Office'),
];
const runOf = new Map(FEATURED.map((f) => [f.pkg, f]));

/* ---------- Flathub: поиск, сведения, что установлено ---------- */
const FH = config.flathubApi;
const fhCache = new Map(); // ключ → { at, v }
async function fhGet(key, url, opts) {
  const c = fhCache.get(key);
  if (c && Date.now() - c.at < 10 * 60e3) return c.v;
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Workspace/1.0', 'content-type': 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Flathub ответил ' + r.status);
  const v = await r.json();
  if (fhCache.size > 300) fhCache.clear();
  fhCache.set(key, { at: Date.now(), v });
  return v;
}
const ICON = /^https:\/\/dl\.flathub\.org\/media\/(?!.*\.\.)[A-Za-z0-9/._-]{1,300}\.png$/;
const iconUrl = (u) => (typeof u === 'string' && ICON.test(u) ? '/api/desktop/icon?u=' + encodeURIComponent(u) : null);
async function flathubSearch(q) {
  const r = await fhGet('s:' + q, FH + '/search', { method: 'POST', body: JSON.stringify({ query: q, hits_per_page: 40 }) });
  return (r.hits || []).filter((h) => typeof h.app_id === 'string' && FLAT.test('flathub:' + h.app_id) && h.type !== 'addon' && h.type !== 'runtime').map((h) => ({
    pkg: 'flathub:' + h.app_id, src: 'flathub', gui: true, run: 'flatpak run ' + h.app_id, name: String(h.name || h.app_id).slice(0, 80), d: String(h.summary || '').slice(0, 200),
    icon: iconUrl(h.icon), dev: String(h.developer_name || '').slice(0, 80), installs: h.installs_last_month | 0, verified: !!h.verification_verified }));
}
/** установленные из Flathub: Map(id → версия) */
async function flatInstalled() {
  const r = await exec(config.flatpak, ['list', '--app', '--columns=application,version']);
  const m = new Map();
  for (const l of r.out.split('\n')) { const [id, v] = l.split('\t'); if (id && id.includes('.')) m.set('flathub:' + id.trim(), (v || '').trim() || 'есть'); }
  return m;
}
const stripHtml = (s) => String(s || '').replace(/<li>/g, '• ').replace(/<\/(p|li|ul|ol)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();
async function flathubShow(pkg) {
  const id = pkg.slice(8);
  let a; try { a = await fhGet('a:' + id, FH + '/appstream/' + encodeURIComponent(id)); } catch (e) { fail(502, 'Flathub не ответил: ' + e.message); }
  if (!a || !a.name) fail(404, 'В Flathub нет «' + id + '»');
  const inst = await flatInstalled();
  const rel = Array.isArray(a.releases) && a.releases[0] ? a.releases[0].version : '';
  return { pkg, src: 'flathub', version: rel || '', section: (a.categories || []).slice(0, 3).join(', '), size: 0, homepage: (a.urls && a.urls.homepage) || 'https://flathub.org/apps/' + id,
    summary: a.summary || '', description: stripHtml(a.description).slice(0, 4000), depends: [], dev: a.developer_name || '', license: a.project_license || '',
    icon: iconUrl(a.icon), installed: inst.get(pkg) || null, protected: false, run: 'flatpak run ' + id, gui: true };
}
/** иконки Flathub через свой сервер (CSP не пускает картинки с чужих сайтов) — с кэшем на диске */
const ICONS = path.join(config.dataDir, 'icons');
export async function icon(ctx) {
  const u = String(ctx.query.get('u') || '');
  if (!ICON.test(u)) fail(400, 'Не та картинка');
  const f = path.join(ICONS, crypto.createHash('sha256').update(u).digest('hex').slice(0, 32) + '.png');
  let b; try { b = fs.readFileSync(f); } catch {
    const r = await fetch(u, { signal: AbortSignal.timeout(10000), headers: { 'user-agent': 'Workspace/1.0' } }).catch(() => null);
    if (!r || !r.ok) fail(404, 'Нет картинки');
    b = Buffer.from(await r.arrayBuffer());
    if (b.length > 512 << 10 || b.subarray(1, 4).toString() !== 'PNG') fail(415, 'Не PNG');
    fs.mkdirSync(ICONS, { recursive: true, mode: 0o700 }); fs.writeFileSync(f, b, { mode: 0o600 });
  }
  ctx.res.writeHead(200, { 'content-type': 'image/png', 'content-length': b.length, 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff' });
  ctx.res.end(b);
}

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
  if (r.err && r.err.code === 'ENOENT') r.out = ''; // нет apt — ищем только во Flathub
  const words = q.split(/\s+/);
  let items = r.out.split('\n').map((l) => { const i = l.indexOf(' - '); return i > 0 ? { pkg: l.slice(0, i).trim(), d: l.slice(i + 3).trim() } : null; })
    .filter((x) => x && PKG.test(x.pkg));
  // сначала точное имя, потом начинающиеся с запроса, потом короткие
  const rank = (x) => (x.pkg === q ? 0 : x.pkg.startsWith(words[0]) ? 1 : 2) * 1000 + x.pkg.length;
  items = items.sort((a, b) => rank(a) - rank(b)).slice(0, 60);
  const [inst, fh, finst] = await Promise.all([installed(items.map((x) => x.pkg)), flathubSearch(q).catch(() => null), flatInstalled()]);
  const apt = items.map((x) => ({ ...x, src: 'apt', ...(runOf.has(x.pkg) ? { name: runOf.get(x.pkg).name, run: runOf.get(x.pkg).run, gui: !!runOf.get(x.pkg).gui, src: runOf.get(x.pkg).src || 'apt' } : {}),
    installed: inst.get(x.pkg) || null, featured: runOf.has(x.pkg), protected: PROTECTED.test(x.pkg) }));
  const flat = (fh || []).map((x) => ({ ...x, installed: finst.get(x.pkg) || null, featured: runOf.has(x.pkg) }));
  return { items: [...flat, ...apt], flathub: fh !== null };
}
export async function show(pkg) {
  if (FLAT.test(pkg) && pkg.length <= 160) return flathubShow(pkg);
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
    depends: (f.Depends || '').split(',').map((x) => x.trim().split(' ')[0]).filter(Boolean).slice(0, 40), installed: inst.get(pkg) || null, protected: PROTECTED.test(pkg), run: runOf.has(pkg) ? runOf.get(pkg).run || null : null, gui: !!(runOf.get(pkg) || {}).gui, src: (runOf.get(pkg) || {}).src || 'apt' };
}
export async function featured() {
  const [inst, finst] = await Promise.all([installed([...new Set(FEATURED.filter((f) => !f.pkg.startsWith('flathub:')).flatMap((f) => f.pkgs || [f.pkg]))]), flatInstalled()]);
  // «основа» считается установленной, только когда есть всё (на старых серверах — без звука: предложим доставить)
  return { items: FEATURED.map((f) => ({ ...f, installed: (f.pkgs && !f.pkgs.every((p) => inst.has(p))) ? null : (f.src === 'flathub' ? finst : inst).get(f.pkg) || null })) };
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
  const what = (c.action === 'remove' ? 'Удаление' : c.action === 'update' ? 'Обновление списков' : c.action === 'upgrade' ? 'Обновление всех программ' : 'Установка') + (c.pkgs.length ? ': ' + c.pkgs.map((p) => p.replace(/^flathub:/, '')).join(', ') : '');
  logEvent('desktop-apt', { ok, detail: what + (ok ? '' : ' — ошибка ' + (st.code ?? '')) });
  notify((ok ? '📦 ' : '⚠️ ') + '<b>' + what + '</b>' + (ok ? '\nГотово.' : '\nНе получилось — журнал в «Магазине» рабочего стола.'), { mod: 'system', level: ok ? 'info' : 'warn', url: '#/desktop', silent: true }).catch(() => {});
}
// служба может закончить, пока никто не смотрит — проверяем сами
setInterval(() => { if (current) status(1e15); }, 2000).unref();

export function start(ctx, { action, pkgs = [], code } = {}) {
  if (!['install', 'remove', 'update', 'upgrade'].includes(action)) fail(400, 'Неизвестное действие');
  pkgs = [...new Set((Array.isArray(pkgs) ? pkgs : []).map((x) => String(x).trim()))];
  if (action === 'update' || action === 'upgrade') pkgs = [];
  else if (!pkgs.length) fail(400, 'Не выбраны пакеты');
  if (pkgs.length > 20) fail(400, 'Не больше 20 пакетов за раз');
  for (const p of pkgs) if (!validPkg(p)) fail(400, 'Неверное имя пакета: ' + p);
  if (action === 'remove') for (const p of pkgs) if (PROTECTED.test(p)) fail(400, '«' + p + '» нужен серверу или Workspace — его отсюда удалить нельзя');
  if (current) { status(1e15); if (current) fail(409, 'Уже идёт ' + (current.action === 'remove' ? 'удаление' : 'установка') + ' — дождись конца'); }
  needSudo(ctx, code);
  const id = crypto.randomBytes(6).toString('hex');
  current = { id, action, pkgs, started: Date.now() };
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
