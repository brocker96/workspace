/* Workspace — «Серверы»: Minecraft (Paper, Velocity), jar, Python, Node, свои команды и базы данных
 * (PostgreSQL, MariaDB, Redis) — как в Pterodactyl.
 * Список с нагрузкой и игроками, мастер создания, консоль, файлы со своим редактором, плагины, настройки игры,
 * порты (ufw открывает сам), автозапуск и автоперезапуск. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};
  const enc = encodeURIComponent;
  const te = new TextEncoder();

  const KIND_IC = { paper: 'cube', velocity: 'layers', jar: 'package', python: 'code', node: 'code', custom: 'terminal', postgres: 'database', mariadb: 'database', redis: 'database' };
  const KIND_CLR = { paper: '#4ade80', velocity: '#60a5fa', jar: '#fbbf24', python: '#38bdf8', node: '#a3e635', custom: '#c084fc', postgres: '#6d9eeb', mariadb: '#f59e0b', redis: '#f87171' };
  const KIND_TEXT = {
    paper: 'Сервер Minecraft на Paper: плагины, быстрый и стабильный',
    velocity: 'Прокси для нескольких серверов Minecraft',
    jar: 'Любая программа на Java: бот, бэкенд, свой сервер',
    python: 'Бот, сайт или скрипт на Python (.venv подхватится)',
    node: 'Бот или сайт на Node.js',
    custom: 'Любая команда bash: ./start.sh, бинарник, docker…',
    postgres: 'База для сайтов и ботов: пользователи, пароли, копии',
    mariadb: 'MySQL-совместимая база: WordPress, Laravel, плагины MC',
    redis: 'Быстрый кэш и очереди в памяти, с паролем',
  };
  const STATE = { running: ['Работает', 'ok'], stopped: ['Остановлен', 'off'], starting: ['Запускается', 'warn'], stopping: ['Останавливается', 'warn'], installing: ['Устанавливается', 'warn'], crashed: ['Падает', 'bad'] };
  const GAME_PROPS = [
    ['motd', 'Описание (MOTD)', 'text'], ['max-players', 'Максимум игроков', 'number'], ['difficulty', 'Сложность', ['peaceful', 'easy', 'normal', 'hard']],
    ['gamemode', 'Режим игры', ['survival', 'creative', 'adventure', 'spectator']], ['online-mode', 'Лицензия (online-mode)', 'bool'], ['white-list', 'Белый список', 'bool'],
    ['pvp', 'PvP', 'bool'], ['allow-flight', 'Разрешить полёт', 'bool'], ['hardcore', 'Хардкор', 'bool'], ['view-distance', 'Дальность прорисовки', 'number'],
    ['simulation-distance', 'Дальность симуляции', 'number'], ['spawn-protection', 'Защита спавна (блоков)', 'number'], ['level-name', 'Папка мира', 'text'], ['level-seed', 'Сид мира', 'text'],
  ];
  const mb = (bytes) => Math.round(bytes / 1048576);
  const fmtMem = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' ГБ' : mb(b) + ' МБ');
  const uptime = (t) => (t ? (Date.now() - t < 60000 ? Math.max(1, Math.round((Date.now() - t) / 1000)) + ' с' : W.duration((Date.now() - t) / 1000)) : '—');
  const host = () => location.hostname;
  const kindIcon = (k, big) => h('span.srv-ic' + (big ? '.big' : ''), { style: { '--c': KIND_CLR[k] || '#94a3b8' } }, icon(KIND_IC[k] || 'server'));
  const badge = (s) => { const [t, c] = STATE[s.state] || [s.state, 'off']; return h('span.srv-state.' + c, h('i'), t); };
  const addr = (s) => (s.ports[0] ? host() + ':' + s.ports[0].port : '');
  /** право на сервере: у владельца access = null — можно всё; гостю — только выданное */
  const has = (s, p) => !s.access || s.access.includes(p);

  /* ============ список ============ */
  W.modViews.servers = function (sub) {
    if (sub && /^\d+$/.test(sub)) return detailView(+sub);
    const page = h('div.page.srv-page');
    const pills = h('div.pills');
    const grid = h('div.srv-grid');
    const guest = W.limited('servers', 'manage');
    page.append(h('div.hero', h('div', h('h2', 'Серверы'), h('p', guest ? 'Серверы, к которым тебе дали доступ' : 'Minecraft, боты и сайты: консоль, порты, файлы и автозапуск'), pills), h('div.spacer'),
      guest ? null : h('button.btn.primary', { type: 'button', onclick: () => createSheet() }, icon('plus'), 'Новый сервер')), grid);
    let timer = null, first = true;
    async function load() {
      let r;
      try { r = await api.get('servers'); } catch (e) { if (first) grid.replaceChildren(h('p.muted', e.message)); return; }
      first = false;
      remember(r.servers);
      const run = r.servers.filter((s) => s.state === 'running');
      const used = run.reduce((a, s) => a + ((s.usage && s.usage.mem) || 0), 0);
      pills.replaceChildren(
        h('span.pill', h('span.dot' + (run.length ? '' : '.off')), run.length ? h('span', 'Работает ', h('b', run.length), ' из ' + r.servers.length) : 'Ничего не запущено'),
        h('span.pill', icon('memory'), 'Память серверов: ', h('b', fmtMem(used)), ' из ' + fmtMem(r.ram)),
        r.guest ? null : fwPill(r.firewall));
      if (!r.servers.length && r.guest) {
        grid.replaceChildren(h('div.empty.srv-empty', h('div.tile-ic', icon('server')), h('h3', 'Пока нет доступа ни к одному серверу'), h('p', 'Попроси владельца выдать права — серверы появятся здесь сами.')));
        return;
      }
      if (!r.servers.length) {
        grid.replaceChildren(h('div.empty.srv-empty', h('div.tile-ic', icon('server')), h('h3', 'Пока ни одного сервера'),
          h('p', 'Подними Minecraft на Paper в пару кликов, запусти бота на Python или любой jar — с консолью, портами и автозапуском.'),
          h('button.btn.primary', { type: 'button', onclick: () => createSheet() }, icon('plus'), 'Создать сервер')));
        return;
      }
      grid.replaceChildren(...r.servers.map(card));
    }
    function card(s) {
      const u = s.usage;
      return h('a.srv-card.glass', { href: '#/m/servers/' + s.id },
        h('div.srv-card-head', kindIcon(s.kind), h('div.grow', h('b.ellipsis', s.name), h('span.faint.ellipsis', s.title + (s.cfg.version ? ' ' + s.cfg.version : ''))), badge(s)),
        h('div.srv-chips',
          s.ports[0] ? h('span.srv-chip.mono', { title: 'Адрес для подключения' }, icon('link'), addr(s)) : null,
          s.players ? h('span.srv-chip', icon('user'), s.players.online + ' / ' + s.players.max) : null,
          u ? h('span.srv-chip', icon('cpu'), (u.cpu == null ? '…' : u.cpu + '%')) : null,
          u ? h('span.srv-chip', icon('memory'), fmtMem(u.mem) + (s.cfg.ram ? ' / ' + (s.cfg.ram >= 1024 ? (s.cfg.ram / 1024) + ' ГБ' : s.cfg.ram + ' МБ') : '')) : null,
          s.state === 'running' ? h('span.srv-chip', icon('clock'), uptime(s.started)) : null,
          s.autostart ? h('span.srv-chip.dim', { title: 'Запускается вместе с сервером' }, icon('zap'), 'автозапуск') : null),
        s.note ? h('p.srv-note.ellipsis', s.note) : null,
        has(s, 'power') ? h('div.srv-card-act', powerBtn(s, load)) : null);
    }
    load();
    timer = setInterval(() => { if (!document.hidden && W.isActivePane(page)) load(); }, 3000);
    return { el: page, title: 'Серверы', destroy: () => clearInterval(timer), onShow: load };
  };
  function fwPill(f) {
    const t = { active: ['ufw включён — порты открываются сами', ''], inactive: ['ufw выключен — все порты и так открыты', '.warn'], absent: ['ufw не установлен', '.warn'], unknown: ['ufw: служба портов не отвечала', '.off'] }[f && f.ufw] || ['ufw: неизвестно', '.off'];
    return h('span.pill', { title: f && f.error ? f.error : '' }, h('span.dot' + t[1]), t[0]);
  }
  function powerBtn(s, after) {
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    if (s.state === 'running' || s.state === 'stopping') return h('button.btn.sm', { type: 'button', disabled: s.state === 'stopping', onclick: async (e) => { stop(e); await act(s, 'stop'); after(); } }, icon('stop'), 'Стоп');
    return h('button.btn.sm.primary', { type: 'button', disabled: s.state === 'installing' || s.state === 'starting', onclick: async (e) => { stop(e); await act(s, 'start'); after(); } }, icon('play'), 'Запустить');
  }
  async function act(s, what) {
    try { await api.post('servers/' + s.id + '/' + what); W.toast({ start: 'Запускаю «' + s.name + '»', stop: 'Останавливаю «' + s.name + '»', restart: 'Перезапускаю «' + s.name + '»', kill: 'Процесс убит' }[what], 'ok'); return true; }
    catch (e) {
      if (e.code === 'eula') eulaSheet(s);
      else W.toast(e.message, 'bad');
      return false;
    }
  }
  function eulaSheet(s, after) {
    W.sheet({ title: 'Лицензия Minecraft (EULA)', body: [h('p', 'Чтобы запустить сервер Minecraft, нужно согласиться с ', h('a', { href: 'https://aka.ms/MinecraftEULA', target: '_blank', rel: 'noopener' }, 'Minecraft EULA'), '. Workspace запишет eula=true в eula.txt.')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Принимаю', kind: 'primary', icon: 'check', onClick: async (close) => { await api.post('servers/' + s.id + '/eula'); close(); if (after) after(); else act(s, 'start'); } }] });
  }

  /* ============ мастер создания ============ */
  async function createSheet() {
    let meta;
    try { meta = await api.get('servers/meta'); } catch (e) { return W.toast(e.message, 'bad'); }
    const f = { kind: 'paper', name: '', version: '', ram: 2048, port: '', eula: false, autostart: true, entry: 'main.py', cmd: '', jar: 'app.jar', sample: true, external: false };
    const totalMb = mb(meta.ram);
    const kinds = h('div.srv-kinds');
    const body = h('div.srv-form');
    let vers = {};
    const dbMissing = (k) => meta.kinds[k].db && meta.dbs && meta.dbs[k] && !meta.dbs[k].ok;
    const paintKinds = () => kinds.replaceChildren(...Object.keys(meta.kinds).map((k) => h('button.srv-kind' + (f.kind === k ? '.on' : '') + (dbMissing(k) ? '.off' : ''), { type: 'button', title: dbMissing(k) ? 'Не установлено: ' + meta.dbs[k].hint : '', onclick: () => { f.kind = k; f.ram = k === 'velocity' ? 512 : k === 'paper' ? 2048 : 0; f.entry = k === 'node' ? 'index.js' : 'main.py'; paintKinds(); paint(); suggest(); } },
      kindIcon(k), h('div', h('b', meta.kinds[k].title), h('span.faint', dbMissing(k) ? 'Не установлено — ' + meta.dbs[k].hint : KIND_TEXT[k])))));
    const portNote = h('span.faint');
    const portInp = h('input.input.mono', { type: 'number', min: 1024, max: 65535, oninput: (e) => { f.port = e.target.value; checkPort(); } });
    const checkPort = W.debounce(async () => {
      if (!f.port) return;
      const r = await api.get('servers/port?port=' + enc(f.port)).catch(() => null);
      portNote.textContent = r ? (r.free ? '✓ свободен' : r.reason) : '';
      portNote.className = r && !r.free ? 'bad-text' : 'faint';
    }, 300);
    async function suggest() { const r = await api.get('servers/port?suggest=' + f.kind).catch(() => null); if (r && r.port) { f.port = r.port; portInp.value = r.port; checkPort(); } }
    const field = (label, inp, hint) => h('label.field', h('span', label), inp, hint || null);
    const inp = (k, ph, extra = {}) => h('input.input', { value: f[k], placeholder: ph, autocapitalize: 'off', spellcheck: 'false', oninput: (e) => { f[k] = e.target.value; }, ...extra });
    const check = (k, label) => h('label.check', h('input', { type: 'checkbox', checked: f[k], onchange: (e) => { f[k] = e.target.checked; } }), h('span', label));
    async function verSelect() {
      const sel = h('select.input', { onchange: (e) => { f.version = e.target.value; } }, h('option', 'Загружаю версии…'));
      try {
        if (!vers[f.kind]) vers[f.kind] = (await api.get('servers/versions?kind=' + f.kind)).versions;
        const list = vers[f.kind];
        f.version = (list.find((v) => !v.pre) || list[0] || {}).v || '';
        sel.replaceChildren(...list.slice(0, 60).map((v) => h('option', { value: v.v, selected: v.v === f.version }, v.v + (v.pre ? ' (тест)' : ''))));
      } catch (e) { sel.replaceChildren(h('option', { value: '' }, 'Не удалось: ' + e.message)); f.version = ''; }
      return sel;
    }
    async function paint() {
      const k = meta.kinds[f.kind];
      const ram = h('input.input', { type: 'number', min: 128, step: 128, max: totalMb, value: f.ram || '', placeholder: 'без ограничения', oninput: (e) => { f.ram = +e.target.value || 0; } });
      const rows = [field('Название', inp('name', f.kind === 'paper' ? 'Выживание' : f.kind === 'python' ? 'Telegram-бот' : k.db ? 'База сайта' : 'Мой сервер', { maxlength: 60 }))];
      if (k.mc) rows.push(field('Версия', await verSelect(), h('span.faint', 'Ядро скачается с PaperMC — последняя стабильная сборка')));
      if (k.java || f.kind === 'node') rows.push(field('Память, МБ', ram, h('span.faint', k.java ? 'Лимит -Xmx для Java. На сервере всего ' + totalMb + ' МБ' : 'Лимит кучи Node (--max-old-space-size)')));
      if (k.db) rows.push(field('Память, МБ', ram, h('span.faint', f.kind === 'redis' ? 'maxmemory — сколько данных Redis держит в памяти' : f.kind === 'postgres' ? 'Ориентир для кэша (shared_buffers = ¼)' : 'Ориентир для кэша InnoDB (½)')));
      if (f.kind === 'python' || f.kind === 'node') rows.push(field('Файл запуска', inp('entry', f.kind === 'node' ? 'index.js' : 'main.py')));
      if (f.kind === 'jar') rows.push(field('jar-файл', inp('jar', 'app.jar'), h('span.faint', 'Загрузишь его во вкладке «Файлы»')));
      if (f.kind === 'custom') rows.push(field('Команда', inp('cmd', './start.sh', { class: 'input mono' }), h('span.faint', 'Выполняется через bash в папке сервера')));
      rows.push(field('Порт', portInp, portNote));
      const checks = [check('autostart', 'Запускать вместе с VPS'), f.kind === 'python' ? check('sample', 'Создать пример main.py') : null,
        k.db ? check('external', 'Доступ снаружи (порт откроется в ufw, вход только по паролю)') : null];
      if (dbMissing(f.kind)) checks.push(h('p.bad-text', 'Не установлено на сервере: ' + meta.dbs[f.kind].hint));
      if (f.kind === 'paper') checks.unshift(h('label.check', h('input', { type: 'checkbox', checked: f.eula, onchange: (e) => { f.eula = e.target.checked; } }), h('span', 'Принимаю ', h('a', { href: 'https://aka.ms/MinecraftEULA', target: '_blank', rel: 'noopener' }, 'Minecraft EULA'))));
      body.replaceChildren(h('div.mc-grid', ...rows), h('div.mc-checks', ...checks.filter(Boolean)));
    }
    paintKinds(); paint(); suggest();
    W.sheet({ title: 'Новый сервер', wide: true, body: [kinds, body],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', icon: 'check', onClick: async (close) => {
        if (!f.name.trim()) return W.toast('Нужно название', 'bad');
        const k = meta.kinds[f.kind];
        if (dbMissing(f.kind)) return W.toast('Сначала установи: ' + meta.dbs[f.kind].hint, 'bad');
        const b = { kind: f.kind, name: f.name, version: f.version, ram: f.ram || 0, eula: f.eula, autostart: f.autostart, ports: f.port ? [{ port: +f.port, proto: 'tcp', name: 'Основной', open: k.db ? f.external : true }] : [] };
        if (f.kind === 'python' || f.kind === 'node') { b.entry = f.entry; b.sample = f.sample; }
        if (f.kind === 'jar') b.jar = f.jar;
        if (f.kind === 'custom') b.cmd = f.cmd;
        if (k.mc && !f.version) return W.toast('Не выбрана версия', 'bad');
        try { const r = await api.post('servers', b); close(); W.toast(k.db ? 'База создана — запусти её' : 'Сервер создан' + (k.mc ? ' — скачиваю ядро' : ''), 'ok'); W.go('#/m/servers/' + r.server.id + (k.db ? '?tab=db' : '')); }
        catch (e) { W.toast(e.message, 'bad'); }
      } }] });
  }

  /* ============ карточка сервера ============ */
  function detailView(id) {
    const page = h('div.page.srv-page.srv-detail');
    const q = W.query();
    let tab = q.get('tab') || 'console';
    let s = null, timer = null, cleanup = [];
    const head = h('div.srv-head'), stats = h('div.srv-stats'), banner = h('div'), segBox = h('div.toolbar'), body = h('div.srv-body');
    page.append(h('a.srv-back', { href: '#/m/servers' }, icon('left'), 'Все серверы'), head, stats, banner, segBox, body);
    const setTab = (t) => { tab = t; history.replaceState(null, '', '#/m/servers/' + id + (t !== 'console' ? '?tab=' + t : '')); paintSeg(); open(); };
    function tabs() {
      const out = [];
      if (has(s, 'console')) out.push(['console', 'Консоль', 'terminal']);
      if (s.db && has(s, 'db')) out.push(['db', s.kind === 'redis' ? 'Данные' : 'Базы', 'database']);
      if (has(s, 'files')) out.push(['files', 'Файлы', 'folder']);
      if (s.mc && has(s, 'files')) out.push(['plugins', 'Плагины', 'package']);
      if (s.kind === 'paper' && has(s, 'files')) out.push(['game', 'Игра', 'cube']);
      if (!s.access) out.push(['settings', 'Настройки', 'settings']);
      return out;
    }
    function paintSeg() { segBox.replaceChildren(h('nav.seg', tabs().map(([t, label, ic]) => h('button' + (t === tab ? '.on' : ''), { type: 'button', onclick: () => setTab(t) }, icon(ic), label)))); }
    function paintHead() {
      const btns = [];
      const run = s.state === 'running' || s.state === 'stopping';
      if (!has(s, 'power')) { /* без права на питание — только смотреть */ }
      else if (!run) btns.push(h('button.btn.primary', { type: 'button', disabled: s.state === 'installing', onclick: async () => { await act(s, 'start'); refresh(); } }, icon('play'), 'Запустить'));
      else {
        btns.push(h('button.btn', { type: 'button', onclick: async () => { await act(s, 'restart'); refresh(); } }, icon('refresh'), h('span.hide-phone', 'Перезапуск')));
        btns.push(h('button.btn.danger', { type: 'button', disabled: s.state === 'stopping', onclick: async () => { await act(s, 'stop'); refresh(); } }, icon('stop'), 'Стоп'));
      }
      btns.push(h('button.icon-btn', { type: 'button', 'aria-label': 'Ещё', title: 'Ещё', onclick: (e) => W.menu(e.currentTarget, [
        run && has(s, 'power') ? { icon: 'x', label: 'Убить процесс (без сохранения)', danger: true, onClick: async () => { if (await W.confirm('Убить «' + s.name + '»?', 'Процесс завершится сразу, несохранённые данные пропадут.', 'Убить', true)) { await act(s, 'kill'); refresh(); } } } : null,
        s.ports[0] ? { icon: 'copy', label: 'Скопировать адрес', onClick: () => W.copy(addr(s)) } : null,
        s.access ? null : { icon: 'folder', label: 'Открыть папку в «Файлах»', onClick: () => W.go('#/m/files/browse?path=' + enc(s.dir)) },
        s.access ? null : { icon: 'code', label: 'Открыть как проект в «Коде»', onClick: () => W.go('#/m/code?dir=' + enc(s.dir)) },
      ].filter(Boolean)) }, icon('more')));
      head.replaceChildren(kindIcon(s.kind, true), h('div.grow', h('h2.ellipsis', s.name), h('div.srv-sub', badge(s), h('span.faint', s.title + (s.cfg.version ? ' ' + s.cfg.version + (s.cfg.build ? ' #' + s.cfg.build : '') : '')),
        s.ports[0] ? h('button.srv-addr.mono', { type: 'button', title: 'Скопировать адрес', onclick: () => W.copy(addr(s)) }, addr(s), icon('copy')) : null)), h('div.srv-btns', ...btns));
      const u = s.usage;
      const stat = (ic, label, val, sub) => h('div.srv-stat.glass', h('span.srv-stat-l', icon(ic), label), h('b', val), sub ? h('span.faint', sub) : null);
      stats.replaceChildren(...[
        stat('cpu', 'Процессор', u && u.cpu != null ? u.cpu + '%' : '—', u ? u.procs + ' ' + W.plural(u.procs, ['процесс', 'процесса', 'процессов']) : null),
        stat('memory', 'Память', u ? fmtMem(u.mem) : '—', s.cfg.ram ? 'лимит ' + s.cfg.ram + ' МБ' : 'без лимита'),
        stat('disk', 'Диск', s.disk != null ? W.bytes(s.disk) : '—', s.dir),
        s.mc ? stat('user', 'Игроки', s.players ? s.players.online + ' / ' + s.players.max : '—', s.players && s.players.sample.length ? s.players.sample.join(', ') : s.state === 'running' ? 'ждём ответа на пинг' : null) : null,
        stat('clock', 'Аптайм', s.state === 'running' ? uptime(s.started) : '—', s.exit && s.state !== 'running' ? (s.exit.code === 0 ? 'завершён нормально' : 'код выхода ' + (s.exit.code ?? s.exit.signal)) : null)].filter(Boolean));
      const bits = [];
      if (s.installing && !s.installing.error) bits.push(h('div.srv-banner', h('span.spin'), h('div.grow', h('b', s.installing.msg || 'Устанавливаю…'), h('div.srv-prog', h('i', { style: { width: (s.installing.pct || 0) + '%' } })))));
      if (s.installing && s.installing.error) bits.push(h('div.srv-banner.bad', icon('alert'), h('div.grow', h('b', 'Не удалось скачать ядро'), h('span', s.installing.error)), h('button.btn.sm', { type: 'button', onclick: async () => { await api.post('servers/' + s.id + '/install', {}); refresh(); } }, icon('refresh'), 'Ещё раз')));
      if (s.access) bits.push(h('div.srv-banner', icon('user'), h('span.grow', 'Гостевой доступ: ' + (s.access.length ? s.access.map((p) => ({ console: 'консоль', power: 'запуск и остановка', files: 'файлы', db: 'базы' }[p])).join(', ') : 'только просмотр'))));
      if (s.kind === 'paper' && s.eula === false && has(s, 'files')) bits.push(h('div.srv-banner.warn', icon('info'), h('div.grow', 'Сервер не запустится без согласия с Minecraft EULA'), h('button.btn.sm', { type: 'button', onclick: () => eulaSheet(s, refresh) }, 'Принять')));
      if (s.note) bits.push(h('div.srv-banner' + (/упал|по кругу|Не запустился/i.test(s.note) ? '.bad' : ''), icon('info'), h('span.grow', s.note)));
      banner.replaceChildren(...bits);
    }
    async function refresh() {
      try { s = (await api.get('servers/' + id)).server; }
      catch (e) { page.replaceChildren(h('a.srv-back', { href: '#/m/servers' }, icon('left'), 'Все серверы'), h('p.muted', e.message)); clearInterval(timer); return; }
      paintHead();
      if (W.paintWorkspaceTabs) W.paintWorkspaceTabs();
      if (cons && cons.state) cons.state(s);
    }
    let cons = null;
    function open() {
      cleanup.forEach((f) => f()); cleanup = []; cons = null;
      body.replaceChildren();
      const ctx = { s: () => s, refresh, body, on: (f) => cleanup.push(f) };
      if (tab === 'none') body.append(h('p.muted', 'Тебе доступен только статус этого сервера.'));
      else if (tab === 'console') cons = consoleTab(ctx);
      else if (tab === 'db') dbTab(ctx);
      else if (tab === 'files') filesTab(ctx, s.dir, q.get('path'));
      else if (tab === 'plugins') pluginsTab(ctx);
      else if (tab === 'game') gameTab(ctx);
      else settingsTab(ctx);
    }
    (async () => {
      await refresh();
      if (!s) return;
      if (!tabs().some((t) => t[0] === tab)) tab = (tabs()[0] || ['none'])[0];
      paintSeg(); open();
    })();
    timer = setInterval(() => { if (!document.hidden && W.isActivePane(page)) refresh(); }, 3000);
    return { el: page, title: 'Серверы', tabTitle: () => (s ? s.name : ''), tabBusy: () => !!(s && s.state === 'running'),
      onShow: () => { if (cons && cons.fit) requestAnimationFrame(cons.fit); },
      destroy: () => { clearInterval(timer); cleanup.forEach((f) => f()); } };
  }

  /* ---------- консоль ---------- */
  const HIST_KEY = (id) => 'ws:srvHist:' + id;
  function consoleTab(ctx) {
    const s0 = ctx.s();
    const termEl = h('div.srv-term');
    const inp = h('input.input.mono.srv-cmd', { placeholder: s0.mc ? 'Команда сервера: say Привет, op ник, list…' : 'Ввод в программу (stdin)', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
    const status = h('span.faint');
    const logText = () => { const sel = String(getSelection() || ''); return 'Сервер «' + s0.name + '» (' + s0.title + (s0.cfg.version ? ' ' + s0.cfg.version : '') + ', id=' + s0.id + '). ' + (sel.trim() ? 'Фрагмент консоли:\n' + sel : 'Последний вывод консоли:\n' + emu.text(true).split('\n').slice(-200).join('\n')); };
    const askCmd = () => {
      const q = h('input.input', { placeholder: s0.mc ? '«выдать игроку креатив», «поставить день и ясную погоду», «телепортировать всех на спавн»' : 'Что ввести в программу?' });
      const go = (close) => { const v = q.value.trim(); if (!v) return; close();
        W.ai.quick({ title: 'Команда сервера', prompt: 'Дай одну команду консоли для этого сервера, чтобы: «' + v + '». Без слэша в начале (это консоль). Ответь только командой.', text: logText().slice(-4000), apply: () => [{ label: 'В строку ввода', icon: 'down', run: (r) => { inp.value = r.trim().split('\n')[0].replace(/^[`/]+|`+$/g, ''); inp.focus(); } }] }); };
      const sh = W.sheet({ title: 'Подсказать команду', body: q, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Подсказать', kind: 'primary', icon: 'sparkles', onClick: go }] });
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(sh.close); });
    };
    const aiB = W.ai && W.can('ai', 'chat') ? W.ai.button({ title: 'Консоль «' + s0.name + '»', text: logText, actions: [
      { label: 'Разобрать лог', icon: 'info', prompt: 'Разбери этот лог сервера: что происходит, есть ли ошибки и предупреждения, на что обратить внимание. Коротко.' },
      { label: 'Почему падает / ошибки', icon: 'alert', prompt: 'Найди в логе причину ошибок или падения и дай пошаговое исправление (конфиги, плагины, память, версия Java).' },
      { label: 'Подсказать команду…', icon: 'terminal', run: () => askCmd() },
      s0.mc ? { label: 'Оптимизировать сервер', icon: 'zap', chat: true, prompt: 'Посмотри настройки сервера id=' + s0.id + ' (servers_get, servers_properties, плагины) и предложи, как снизить лаги и потребление памяти. Ничего не меняй без моего «да».' } : null,
    ].filter(Boolean) }) : null;
    ctx.body.append(h('div.srv-console.glass', termEl, h('div.srv-cmdrow', h('span.srv-prompt', '>'), inp, aiB, h('button.btn.sm.primary', { type: 'button', onclick: () => send() }, icon('send'), h('span.hide-phone', 'Отправить')))), h('div.srv-console-foot', status, h('span.faint', '↑↓ — история команд · Ctrl+L — очистить')));
    const emu = new W.TermEmu(termEl, { fontSize: W.isPhone() ? 11 : 12.5, onData: () => {} });
    emu.fit();
    let hist = []; try { hist = JSON.parse(localStorage.getItem(HIST_KEY(s0.id)) || '[]'); } catch { /* */ }
    let hi = hist.length;
    let ws = null, closed = false, last13 = false;
    // вывод без терминала: \n → \r\n, иначе строки «лесенкой»
    const crlf = (u8) => { const out = []; for (const b of u8) { if (b === 10 && !last13) out.push(13); out.push(b); last13 = b === 13; } return new Uint8Array(out); };
    function connect() {
      if (closed) return;
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/servers/console?id=' + s0.id);
      ws.binaryType = 'arraybuffer';
      const me = ws;
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') { emu.write(crlf(new Uint8Array(e.data))); return; }
        const m = JSON.parse(e.data);
        if (m.t === 'ready') { emu.fullReset(); last13 = false; status.textContent = m.job.running ? 'консоль подключена' : 'последний вывод'; }
        else if (m.t === 'exit') { emu.write('\r\n\x1b[2m— процесс завершён' + (m.code != null ? ', код ' + m.code : '') + ' —\x1b[0m\r\n'); status.textContent = 'сервер остановлен'; }
        else if (m.t === 'error' && m.code === 'gone') { status.textContent = 'сервер ещё не запускался'; emu.fullReset(); emu.write('\x1b[2mСервер ещё не запускался. Нажми «Запустить».\x1b[0m\r\n'); }
      };
      ws.onclose = () => { if (ws === me && !closed) { ws = null; setTimeout(connect, 2500); } };
    }
    function send() {
      const v = inp.value;
      if (!v.trim()) return;
      const cur = ctx.s();
      if (cur.state !== 'running') return W.toast('Сервер не запущен', 'bad');
      if (ws && ws.readyState === 1) ws.send(te.encode(v + '\n'));
      emu.write(crlf(te.encode('\x1b[36m> ' + v + '\x1b[0m\n')));
      if (hist[hist.length - 1] !== v) hist.push(v);
      hist = hist.slice(-100); hi = hist.length;
      localStorage.setItem(HIST_KEY(cur.id), JSON.stringify(hist));
      inp.value = '';
    }
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); send(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (hi > 0) { hi--; inp.value = hist[hi]; } }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (hi < hist.length) { hi++; inp.value = hist[hi] || ''; } }
      else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); emu.fullReset(); }
    });
    termEl.addEventListener('click', () => { if (!getSelection().toString()) inp.focus(); });
    connect();
    if (W.can('ai', 'chat') && W.aiCtx) W.aiCtx.servers = () => ({ label: 'Сервер «' + s0.name + '»', text: logText().slice(-12000), chips: [{ label: 'Что в логе?', prompt: 'Что происходит на сервере по логу?' }, { label: 'Есть ошибки?', prompt: 'Есть ли ошибки в логе сервера и как их исправить?' }] });
    // сервер перезапустился — переподключаемся к новому процессу
    let lastStarted = s0.started;
    const ro = new ResizeObserver(() => emu.fit()); ro.observe(termEl);
    ctx.on(() => { closed = true; ro.disconnect(); if (ws) ws.close(); emu.dispose(); if (W.aiCtx) delete W.aiCtx.servers; });
    if (!W.isPhone()) setTimeout(() => inp.focus(), 50);
    return {
      fit: () => emu.fit(),
      state: (s) => { if (s.started && s.started !== lastStarted) { lastStarted = s.started; if (ws) ws.close(); else connect(); } },
    };
  }

  /* ---------- файлы сервера: свой маленький менеджер и редактор ---------- */
  const TEXT = /\.(txt|md|log|json|ya?ml|toml|properties|conf|cfg|ini|sh|py|js|mjs|cjs|ts|java|kt|xml|html|css|env|sk|lang|csv|sql)$|^(\.env|Dockerfile|Makefile|eula\.txt)$/i;
  function filesTab(ctx, root, start) {
    let cwd = start && (start === root || start.startsWith(root + '/')) ? start : root;
    const crumbs = h('div.srv-crumbs'), list = h('div.srv-files.glass');
    const tools = h('div.srv-ftools',
      h('button.btn.sm', { type: 'button', onclick: () => upload() }, icon('upload'), 'Загрузить'),
      h('button.btn.sm', { type: 'button', onclick: () => newItem(false) }, icon('file'), h('span.hide-phone', 'Файл')),
      h('button.btn.sm', { type: 'button', onclick: () => newItem(true) }, icon('folder'), h('span.hide-phone', 'Папка')),
      h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Обновить', title: 'Обновить', onclick: () => load() }, icon('refresh')));
    ctx.body.append(h('div.srv-fhead', crumbs, h('div.spacer'), tools), list);
    const rel = (p) => p.slice(root.length) || '/';
    async function load() {
      const parts = rel(cwd).split('/').filter(Boolean);
      crumbs.replaceChildren(h('a', { href: '#', onclick: (e) => { e.preventDefault(); go(root); } }, icon('folder'), 'папка сервера'),
        ...parts.map((p, i) => [h('span.faint', '/'), h('a', { href: '#', onclick: (e) => { e.preventDefault(); go(root + '/' + parts.slice(0, i + 1).join('/')); } }, p)]).flat());
      let r;
      try { r = await api.get('files/list?path=' + enc(cwd)); } catch (e) { list.replaceChildren(h('p.muted.pad', e.message)); return; }
      const items = r.items.filter((x) => !x.name.startsWith('.ws-upload-')).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
      list.replaceChildren(...(cwd !== root ? [h('button.srv-frow', { type: 'button', onclick: () => go(cwd.slice(0, cwd.lastIndexOf('/'))) }, icon('up'), h('span.grow', '..'))] : []),
        ...items.map(row), items.length ? null : h('p.muted.pad', 'Пусто. Загрузи файлы или создай новый.'));
    }
    const go = (p) => { cwd = p; load(); };
    function row(it) {
      const p = cwd + '/' + it.name;
      return h('div.srv-frow', { role: 'button', tabindex: 0, onclick: () => (it.dir ? go(p) : openFile(p, it)), onkeydown: (e) => { if (e.key === 'Enter') e.currentTarget.click(); } },
        icon(it.dir ? 'folder' : TEXT.test(it.name) ? 'code' : /\.jar$/.test(it.name) ? 'package' : 'file'),
        h('span.grow.ellipsis', it.name), h('span.faint.hide-phone', it.dir ? '' : W.bytes(it.size)), h('span.faint.hide-phone', it.mtime ? W.ago(it.mtime) : ''),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия', onclick: (e) => { e.stopPropagation(); menu(e.currentTarget, p, it); } }, icon('more')));
    }
    function menu(anchor, p, it) {
      W.menu(anchor, [
        !it.dir ? { icon: 'edit', label: 'Редактировать', onClick: () => editFile(p) } : null,
        !it.dir ? { icon: 'download', label: 'Скачать', onClick: () => { location.href = '/api/files/raw?path=' + enc(p) + '&dl=1'; } } : { icon: 'download', label: 'Скачать ZIP', onClick: () => { location.href = '/api/files/zip?p=' + enc(p); } },
        { icon: 'edit', label: 'Переименовать', onClick: () => rename(p, it) },
        { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => { if (!(await W.confirm('Удалить «' + it.name + '»?', 'Уйдёт в корзину «Файлов» — можно вернуть 30 дней.', 'Удалить', true))) return; try { await api.post('files/delete', { paths: [p] }); load(); } catch (e) { W.toast(e.message, 'bad'); } } },
      ].filter(Boolean));
    }
    function openFile(p, it) { if (TEXT.test(it.name) || it.size < 256 * 1024) editFile(p); else location.href = '/api/files/raw?path=' + enc(p) + '&dl=1'; }
    function rename(p, it) {
      const inp = h('input.input', { value: it.name });
      W.sheet({ title: 'Переименовать', body: [inp], actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => { try { await api.post('files/rename', { path: p, name: inp.value.trim() }); close(); load(); } catch (e) { W.toast(e.message, 'bad'); } } }] });
      setTimeout(() => inp.select(), 50);
    }
    function newItem(dir) {
      const inp = h('input.input', { placeholder: dir ? 'plugins' : 'config.yml' });
      const go2 = async (close) => {
        const name = inp.value.trim(); if (!name) return;
        try {
          if (dir) await api.post('files/mkdir', { path: cwd, name });
          else await fetch('/api/files/upload?path=' + enc(cwd) + '&name=' + enc(name), { method: 'PUT', headers: { 'x-ws': '1' }, body: '' }).then(async (r) => { if (!r.ok) throw new Error((await r.json()).error); });
          close(); await load(); if (!dir) editFile(cwd + '/' + name);
        } catch (e) { W.toast(e.message, 'bad'); }
      };
      const sh = W.sheet({ title: dir ? 'Новая папка' : 'Новый файл', body: [inp], actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: go2 }] });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go2(sh.close); });
      setTimeout(() => inp.focus(), 50);
    }
    function upload() {
      const f = h('input', { type: 'file', multiple: true });
      f.onchange = async () => {
        let n = 0;
        for (const file of f.files) {
          W.toast('Загружаю ' + file.name + '…');
          const r = await fetch('/api/files/upload?path=' + enc(cwd) + '&name=' + enc(file.name) + '&overwrite=1', { method: 'PUT', headers: { 'x-ws': '1' }, body: file });
          if (r.ok) n++; else W.toast(file.name + ': ' + ((await r.json().catch(() => ({}))).error || r.status), 'bad');
        }
        if (n) W.toast('Загружено: ' + n, 'ok');
        load();
      };
      f.click();
    }
    load();
  }
  /** редактор файла в шторке: подсветка, Ctrl+S, защита от затирания чужих правок */
  async function editFile(p, after) {
    let r;
    try { r = await api.get('files/text?path=' + enc(p)); } catch (e) { return W.toast(e.message, 'bad'); }
    let mtime = r.mtime, saved = r.text;
    const name = p.slice(p.lastIndexOf('/') + 1);
    const box = h('div.srv-editor');
    const info = h('span.faint');
    const save = async () => {
      try { mtime = (await api.put('files/text', { path: p, text: ed.value, mtime })).mtime; saved = ed.value; paintInfo(); W.toast('Сохранено', 'ok'); return true; }
      catch (e) { W.toast(e.message, 'bad'); return false; }
    };
    const paintInfo = () => { info.textContent = (ed.value !== saved ? '● не сохранено · ' : '') + 'Ctrl+S — сохранить'; };
    const lang = /\.properties$|^eula\.txt$/.test(name) ? 'ini' : W.hl.langOf(name);
    const ed = new W.CodeEditor(box, { text: r.text, lang, onChange: () => paintInfo(), onSave: () => save() });
    paintInfo();
    const sh = W.sheet({ title: name, wide: true, dismissable: false, body: [box, info],
      onClose: () => { if (after) after(); },
      actions: [{ label: 'Закрыть', kind: 'ghost', onClick: async (close) => { if (ed.value === saved || (await W.confirm('Закрыть без сохранения?', 'Изменения пропадут.', 'Закрыть', true))) close(); } },
        { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => { if (await save()) close(); } }] });
    sh.el.classList.add('srv-edit-sheet');
    setTimeout(() => { ed.focus(); }, 80);
  }

  /* ---------- плагины ---------- */
  function pluginsTab(ctx) {
    const s = ctx.s();
    const list = h('div.srv-files.glass');
    ctx.body.append(h('div.srv-fhead', h('p.faint', 'Включённые плагины загрузятся при следующем запуске сервера.'), h('div.spacer'),
      W.limited('servers', 'manage') || !W.can('code', 'view') ? null : h('button.btn.sm', { type: 'button', onclick: () => fromProject() }, icon('code'), 'Из проекта в «Коде»'),
      h('button.btn.sm', { type: 'button', onclick: () => upload() }, icon('upload'), 'Загрузить jar')), list);
    async function load() {
      let r; try { r = await api.get('servers/' + s.id + '/plugins'); } catch (e) { list.replaceChildren(h('p.muted.pad', e.message)); return; }
      list.replaceChildren(...r.plugins.map((p) => h('div.srv-frow' + (p.on ? '' : '.off'),
        icon('package'), h('span.grow.ellipsis', p.name.replace(/\.disabled$/, '')), h('span.faint.hide-phone', W.bytes(p.size) + ' · ' + W.ago(p.mtime)),
        h('label.switch', { title: p.on ? 'Выключить' : 'Включить' }, h('input', { type: 'checkbox', checked: p.on, onchange: async () => { await api.post('servers/' + s.id + '/plugins/toggle', { name: p.name }); load(); } }), h('i')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить', title: 'Удалить', onclick: async () => { if (!(await W.confirm('Удалить ' + p.name + '?', 'Файл уйдёт в корзину.', 'Удалить', true))) return; await api.post('files/delete', { paths: [r.dir + '/' + p.name] }); load(); } }, icon('trash')))),
      r.plugins.length ? null : h('p.muted.pad', 'Плагинов нет. Собери свой в «Коде» (мастер «Новый плагин Minecraft») и положи сюда одной кнопкой.'));
    }
    function upload() {
      const f = h('input', { type: 'file', accept: '.jar', multiple: true });
      f.onchange = async () => {
        await api.get('servers/' + s.id + '/plugins');
        for (const file of f.files) {
          const r = await fetch('/api/files/upload?path=' + enc(s.dir + '/plugins') + '&name=' + enc(file.name) + '&overwrite=1', { method: 'PUT', headers: { 'x-ws': '1' }, body: file });
          if (!r.ok) W.toast(file.name + ': ' + ((await r.json().catch(() => ({}))).error || r.status), 'bad');
        }
        load(); afterAdd(s);
      };
      f.click();
    }
    function fromProject() { W.srvPickArtifact((path) => deploy(s, path).then(load)); }
    load();
  }
  async function deploy(s, path) {
    try {
      const r = await api.post('servers/' + s.id + '/plugins', { from: path });
      W.toast(r.name + ' → «' + s.name + '»' + (r.replaced.length ? ' (заменил ' + r.replaced.join(', ') + ')' : ''), 'ok');
      afterAdd(s, r.running);
    } catch (e) { W.toast(e.message, 'bad'); }
  }
  async function afterAdd(s, running) {
    if (running === undefined) running = (await api.get('servers/' + s.id).catch(() => ({ server: {} }))).server.state === 'running';
    if (running && (await W.confirm('Перезапустить «' + s.name + '»?', 'Новый плагин загрузится после перезапуска сервера.', 'Перезапустить'))) act(s, 'restart');
  }
  /** выбрать собранный jar из проектов «Кода» */
  W.srvPickArtifact = async function (onPick) {
    let projects = [];
    try { projects = (await api.get('code/projects')).projects.filter((p) => p.src === 'local'); } catch { /* */ }
    const all = [];
    await Promise.all(projects.slice(0, 15).map(async (p) => { try { const a = (await api.get('code/artifacts?path=' + enc(p.path))).artifacts; a.forEach((x) => all.push({ ...x, project: p.name })); } catch { /* */ } }));
    all.sort((a, b) => b.mtime - a.mtime);
    const sh = W.sheet({ title: 'Собранные jar из «Кода»', body: all.length ? h('div.cr-arts', all.map((a) => h('button.cr-arow.srv-pick', { type: 'button', onclick: () => { sh.close(); onPick(a.path); } },
      h('div.tile-ic', icon('package')), h('div.grow', h('b.ellipsis', a.name), h('span.faint', a.project + ' · ' + W.bytes(a.size) + ' · ' + W.ago(a.mtime)))))) : h('p.muted', 'Собранных jar нет. Открой проект плагина в «Коде» и нажми ▶ (mvn package).'),
    actions: [{ label: 'Закрыть', kind: 'ghost' }] });
  };
  /** из «Кода»: положить jar в один из серверов Minecraft */
  W.srvDeployMenu = async function (anchor, path) {
    let list = [];
    try { list = (await api.get('servers')).servers.filter((s) => s.mc); } catch (e) { return W.toast(e.message, 'bad'); }
    if (!list.length) return W.toast('Нет серверов Minecraft — создай в разделе «Серверы»', 'bad');
    W.menu(anchor, list.map((s) => ({ icon: KIND_IC[s.kind], label: s.name + (s.state === 'running' ? ' · работает' : ''), onClick: () => deploy(s, path) })));
  };

  /* ---------- настройки игры (server.properties) ---------- */
  async function gameTab(ctx) {
    const s = ctx.s();
    let r; try { r = await api.get('servers/' + s.id + '/properties'); } catch (e) { ctx.body.append(h('p.muted', e.message)); return; }
    const vals = { ...r.props }, changed = {};
    const set = (k, v) => { vals[k] = v; changed[k] = v; };
    const fields = GAME_PROPS.map(([k, label, type]) => {
      if (type === 'bool') return h('label.check.srv-prop', h('input', { type: 'checkbox', checked: vals[k] === 'true', onchange: (e) => set(k, e.target.checked ? 'true' : 'false') }), h('span', label));
      const inp = Array.isArray(type)
        ? h('select.input', { onchange: (e) => set(k, e.target.value) }, type.map((o) => h('option', { value: o, selected: vals[k] === o }, o)))
        : h('input.input', { type: type === 'number' ? 'number' : 'text', value: vals[k] ?? '', oninput: (e) => set(k, e.target.value) });
      return h('label.field', h('span', label), inp);
    });
    ctx.body.append(h('div.card.glass',
      h('div.mc-grid.srv-props', ...fields.filter((x) => x.classList.contains('field'))),
      h('div.mc-checks', ...fields.filter((x) => !x.classList.contains('field'))),
      h('div.srv-row', h('span.faint.grow', 'Порт берётся из настроек сервера. Изменения применятся после перезапуска.'),
        h('button.btn.sm', { type: 'button', onclick: () => editFile(s.dir + '/server.properties', () => ctx.refresh()) }, icon('code'), 'Все параметры'),
        h('button.btn.sm.primary', { type: 'button', onclick: async () => {
          if (!Object.keys(changed).length) return W.toast('Ничего не изменено');
          try { await api.put('servers/' + s.id + '/properties', { props: changed }); Object.keys(changed).forEach((k) => delete changed[k]); W.toast('Сохранено', 'ok'); afterAdd(s); } catch (e) { W.toast(e.message, 'bad'); }
        } }, icon('check'), 'Сохранить'))));
  }

  /* ---------- настройки сервера ---------- */
  /* ---------- базы данных ---------- */
  function secretSheet(title, r, note) {
    const row = (label, val) => h('div.srv-secret', h('span.faint', label), h('code.mono', val), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать', onclick: () => W.copy(val) }, icon('copy')));
    W.sheet({ title, body: [h('p.srv-once', icon('alert'), h('span', note || 'Пароль показывается один раз — сохрани его (например, в «Паролях»).')),
      r.user ? row('Пользователь', r.user) : null, r.password ? row('Пароль', r.password) : null, r.url ? row('Строка подключения', r.url) : null].filter(Boolean),
    actions: [{ label: 'Готово', kind: 'primary' }] });
  }
  async function dbTab(ctx) {
    const s = ctx.s(), box = h('div.srv-db');
    ctx.body.append(box);
    const call = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); await load(); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    const nameInp = (ph) => h('input.input.mono', { placeholder: ph, maxlength: 48, spellcheck: 'false', autocapitalize: 'off', pattern: '[A-Za-z_][A-Za-z0-9_]*' });
    function newDb() {
      const db = nameInp('app'), user = nameInp('как у базы');
      W.sheet({ title: 'Новая база', body: [h('label.field', h('span', 'Имя базы'), db), h('label.field', h('span', 'Владелец'), user, h('span.faint', 'Если такого пользователя нет — создам с новым паролем'))],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', icon: 'check', onClick: async (close) => {
          const r = await call(() => api.post('servers/' + s.id + '/db/databases', { db: db.value.trim(), user: user.value.trim() || undefined }), 'База ' + db.value.trim() + ' создана');
          if (!r) return;
          close();
          if (r.password) secretSheet('База ' + r.db + ' готова', r);
        } }] });
      setTimeout(() => db.focus(), 50);
    }
    function newUser(dbs) {
      const user = nameInp('reader');
      const picks = dbs.map((d) => ({ name: d.name, cb: h('input', { type: 'checkbox' }) }));
      W.sheet({ title: 'Новый пользователь', body: [h('label.field', h('span', 'Имя'), user), picks.length ? h('div.mc-checks', h('span.faint', 'Доступ к базам'), ...picks.map((p) => h('label.check', p.cb, h('span.mono', p.name)))) : null].filter(Boolean),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', icon: 'check', onClick: async (close) => {
          const r = await call(() => api.post('servers/' + s.id + '/db/users', { user: user.value.trim(), dbs: picks.filter((p) => p.cb.checked).map((p) => p.name) }));
          if (r) { close(); secretSheet('Пользователь ' + r.user, r); }
        } }] });
      setTimeout(() => user.focus(), 50);
    }
    async function resetPass(user) {
      const redis = s.kind === 'redis';
      if (!(await W.confirm(redis ? 'Сменить пароль Redis?' : 'Новый пароль для ' + user + '?', redis ? 'Старый пароль перестанет работать сразу — обнови его в приложениях.' : 'Старый пароль перестанет работать — обнови его в приложениях.', 'Сменить'))) return;
      const r = await call(() => api.post('servers/' + s.id + '/db/password', { user }));
      if (r) secretSheet('Новый пароль', r, redis ? 'Пароль сохранён в настройках сервера — его всегда видно здесь.' : null);
    }
    async function restore(db, b) {
      if (!(await W.confirm('Восстановить ' + db + ' из ' + b.name + '?', 'Текущее содержимое базы будет заменено данными из копии.', 'Восстановить', true))) return;
      await call(() => api.post('servers/' + s.id + '/db/restore', { db, file: b.name }), 'База ' + db + ' восстановлена');
    }
    function backupMenu(anchor, b, dbs) {
      const db = (/^(.+)-\d{4}-\d\d-\d\d-/.exec(b.name) || [])[1];
      const restorable = s.kind !== 'redis' && dbs.length;
      W.menu(anchor, [
        restorable ? { icon: 'refresh', label: 'Восстановить в ' + (dbs.some((d) => d.name === db) ? db : dbs[0].name), onClick: () => restore(dbs.some((d) => d.name === db) ? db : dbs[0].name, b) } : null,
        { icon: 'download', label: 'Скачать', onClick: () => { location.href = '/api/files/raw?path=' + enc(s.dir + '/backups/' + b.name) + '&dl=1'; } },
        { icon: 'trash', label: 'Удалить копию', danger: true, onClick: async () => { if (await W.confirm('Удалить копию ' + b.name + '?', 'Она уйдёт в корзину.', 'Удалить', true)) call(() => api.post('files/delete', { paths: [s.dir + '/backups/' + b.name] }), 'Копия в корзине'); } },
      ].filter(Boolean));
    }
    async function load() {
      let d;
      try { d = await api.get('servers/' + s.id + '/db'); } catch (e) { box.replaceChildren(h('p.muted', e.message)); return; }
      const cur = ctx.s();
      const conn = [['Хост', d.external ? d.host : '127.0.0.1 (только с этого сервера)'], ['Порт', String(d.port)]];
      if (s.kind === 'redis') conn.push(['Пароль', d.password, true], ['URL', d.url.replace(d.host, d.external ? d.host : '127.0.0.1'), true]);
      const connCard = h('div.card.glass', h('div.card-head', h('div.card-title', icon('link'), 'Подключение'), h('div.spacer'), d.live ? h('span.faint.ellipsis.srv-ver', d.version) : null),
        h('div.srv-conn', ...conn.map(([k, v, secret]) => h('div.srv-secret', h('span.faint', k), secret ? h('code.mono.srv-blur', { tabindex: 0, title: 'Наведи, чтобы увидеть' }, v) : h('code.mono', v), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ' + k, onclick: () => W.copy(v) }, icon('copy'))))),
        s.kind === 'redis' ? h('div.srv-row', h('span.faint.grow', 'Один общий пароль. Базы — номера 0–15.'), h('button.btn.sm', { type: 'button', onclick: () => resetPass() }, icon('refresh'), 'Сменить пароль'))
          : h('p.faint', d.external ? 'Открыт наружу: вход только по паролю пользователя. Суперпользователь снаружи не входит.' : 'Доступ только с этого VPS. Открыть наружу — «Настройки» → «Порты» → «наружу».'));
      const cards = [connCard];
      if (!d.live) {
        const run = cur && (cur.state === 'starting' || cur.state === 'running');
        cards.push(h('div.card.glass.srv-db-off', icon('database'), h('div.grow', h('b', run ? 'База запускается…' : 'База остановлена'), h('span.faint', run ? 'Подожди пару секунд' : 'Запусти, чтобы видеть базы, пользователей и делать копии')),
          run ? h('span.spin') : !has(cur || s, 'power') ? null : h('button.btn.primary', { type: 'button', onclick: async () => { await act(cur || s, 'start'); ctx.refresh(); setTimeout(load, 1500); } }, icon('play'), 'Запустить')));
      } else if (s.kind === 'redis') {
        cards.push(h('div.srv-stats', h('div.srv-stat.glass', h('span.srv-stat-l', icon('hash'), 'Ключей'), h('b', String(d.keys))), h('div.srv-stat.glass', h('span.srv-stat-l', icon('memory'), 'Данные в памяти'), h('b', W.bytes(d.memory))),
          h('div.srv-stat.glass', h('span.srv-stat-l', icon('user'), 'Клиентов'), h('b', String(d.clients))), h('div.srv-stat.glass', h('span.srv-stat-l', icon('clock'), 'Сохранено на диск'), h('b', d.lastSave ? W.ago(d.lastSave) : '—'))),
        h('div.srv-row', h('span.faint.grow', 'Снимок dump.rdb ляжет в backups/'), h('button.btn', { type: 'button', onclick: () => call(() => api.post('servers/' + s.id + '/db/backup', {}), 'Снимок сохранён') }, icon('download'), 'Сделать снимок')));
      } else {
        cards.push(h('div.card.glass', h('div.card-head', h('div.card-title', icon('database'), 'Базы'), h('div.spacer'), h('button.btn.sm.primary', { type: 'button', onclick: newDb }, icon('plus'), 'Новая база')),
          d.databases.length ? h('div.srv-list', ...d.databases.map((x) => h('div.srv-frow', icon('database'), h('b.mono.grow.ellipsis', x.name), x.owner ? h('span.faint.hide-phone', x.owner) : null, h('span.faint', W.bytes(x.size)),
            h('button.btn.sm', { type: 'button', title: 'Резервная копия', onclick: () => call(() => api.post('servers/' + s.id + '/db/backup', { db: x.name }), 'Копия ' + x.name + ' готова') }, icon('download'), h('span.hide-phone', 'Копия')),
            h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить базу ' + x.name, onclick: async () => { if (await W.confirm('Удалить базу ' + x.name + '?', 'Все таблицы и данные пропадут. Сделай копию, если сомневаешься.', 'Удалить', true)) call(() => api.del('servers/' + s.id + '/db/databases/' + enc(x.name)), 'База удалена'); } }, icon('trash')))))
            : h('p.faint', 'Пока нет баз. Создай — и получишь пользователя с паролем и строку подключения.')));
        cards.push(h('div.card.glass', h('div.card-head', h('div.card-title', icon('user'), 'Пользователи'), h('div.spacer'), h('button.btn.sm', { type: 'button', onclick: () => newUser(d.databases) }, icon('plus'), 'Пользователь')),
          d.users.length ? h('div.srv-list', ...d.users.map((u) => h('div.srv-frow', icon('user'), h('b.mono.grow.ellipsis', u.name),
            h('button.btn.sm', { type: 'button', onclick: () => resetPass(u.name) }, icon('refresh'), h('span.hide-phone', 'Новый пароль')),
            h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить пользователя ' + u.name, onclick: async () => { if (await W.confirm('Удалить пользователя ' + u.name + '?', 'Приложения с его паролем перестанут подключаться.', 'Удалить', true)) call(() => api.del('servers/' + s.id + '/db/users/' + enc(u.name)), 'Пользователь удалён'); } }, icon('trash')))))
            : h('p.faint', 'Пользователи появятся вместе с базами.')));
      }
      cards.push(h('div.card.glass', h('div.card-head', h('div.card-title', icon('clock'), 'Резервные копии'), h('div.spacer'), h('span.faint.mono', d.backupsDir)),
        d.backups.length ? h('div.srv-list', ...d.backups.map((b) => h('div.srv-frow', icon('file'), h('span.mono.grow.ellipsis', b.name), h('span.faint', W.bytes(b.size)), h('span.faint.hide-phone', W.ago(b.mtime)),
          h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с копией', onclick: (e) => backupMenu(e.currentTarget, b, d.databases || []) }, icon('more')))))
          : h('p.faint', 'Копий ещё нет. ' + (s.kind === 'redis' ? 'Сделай снимок кнопкой выше.' : 'Кнопка «Копия» у базы сохранит её сюда.'))));
      box.replaceChildren(...cards);
    }
    await load();
    // пока база запускается — обновляем сами
    const t = setInterval(() => { const c = ctx.s(); if (!document.hidden && c && c.state === 'starting' || box.querySelector('.srv-db-off .spin')) load(); }, 2000);
    ctx.on(() => clearInterval(t));
  }

  async function settingsTab(ctx) {
    const s = ctx.s();
    let meta; try { meta = await api.get('servers/meta'); } catch (e) { ctx.body.append(h('p.muted', e.message)); return; }
    const k = meta.kinds[s.kind];
    const f = { name: s.name, ram: s.cfg.ram || 0, jvm: s.cfg.jvm || '', args: s.cfg.args || '', entry: s.cfg.entry || '', cmd: s.cfg.cmd || '', jar: s.cfg.jar || '', java: s.cfg.java || 'auto', stopCmd: s.cfg.stopCmd || '',
      env: Object.entries(s.cfg.env || {}).map(([a, b]) => a + '=' + b).join('\n'), autostart: s.autostart, restart: s.restart, ports: s.ports.map((p) => ({ ...p })) };
    const field = (label, inp, hint) => h('label.field', h('span', label), inp, hint ? h('span.faint', hint) : null);
    const inp = (key, ph, cls = '') => h('input.input' + cls, { value: f[key], placeholder: ph || '', spellcheck: 'false', autocapitalize: 'off', oninput: (e) => { f[key] = e.target.value; } });
    const check = (key, label) => h('label.check', h('input', { type: 'checkbox', checked: f[key], onchange: (e) => { f[key] = e.target.checked; } }), h('span', label));
    const rows = [field('Название', inp('name'))];
    if (k.java) {
      rows.push(field('Память, МБ', h('input.input', { type: 'number', min: 128, step: 128, value: f.ram || '', placeholder: 'без ограничения', oninput: (e) => { f.ram = +e.target.value || 0; } }), 'На сервере ' + mb(meta.ram) + ' МБ. Всем серверам вместе доступно до 70%'));
      rows.push(field('Java', h('select.input', { onchange: (e) => { f.java = e.target.value; } }, h('option', { value: 'auto' }, 'Автоматически' + (s.cfg.javaMin ? ' (нужна ' + s.cfg.javaMin + '+)' : '')), ...meta.java.map((j) => h('option', { value: String(j.version), selected: String(j.version) === String(f.java) }, 'Java ' + j.version + ' — ' + j.name))), s.javaPath ? 'Сейчас: ' + s.javaPath : null));
      rows.push(field('Флаги JVM', inp('jvm', '-XX:+UseZGC', '.mono')));
    }
    if (s.kind === 'node' || k.db) rows.push(field('Память, МБ', h('input.input', { type: 'number', value: f.ram || '', placeholder: 'без ограничения', oninput: (e) => { f.ram = +e.target.value || 0; } }), k.db ? (s.kind === 'redis' ? 'maxmemory' : 'Ориентир для кэша базы') : null));
    if (s.kind === 'jar') rows.push(field('jar-файл', inp('jar', 'app.jar', '.mono'), 'Путь внутри папки сервера'));
    if (s.kind === 'python' || s.kind === 'node') rows.push(field('Файл запуска', inp('entry', s.kind === 'node' ? 'index.js' : 'main.py', '.mono')));
    if (s.kind === 'custom') rows.push(field('Команда', inp('cmd', './start.sh', '.mono'), 'bash -c в папке сервера; переменные PORT, PORT_1… уже заданы'));
    if (s.kind !== 'custom' && !k.db) rows.push(field('Аргументы', inp('args', '', '.mono')));
    if (!k.stop && !k.db) rows.push(field('Команда остановки', inp('stopCmd', 'пусто — Ctrl+C', '.mono'), 'Что написать в консоль, чтобы программа завершилась сама'));
    const envTa = h('textarea.input.mono.srv-env', { rows: 4, placeholder: 'TOKEN=...\nDEBUG=1', spellcheck: 'false', oninput: (e) => { f.env = e.target.value; } });
    envTa.value = f.env;

    // порты
    const portsBox = h('div.srv-ports');
    const paintPorts = () => portsBox.replaceChildren(...f.ports.map((p, i) => {
      const note = h('span.faint.srv-pnote');
      const chk = W.debounce(async () => { const r = await api.get('servers/port?port=' + enc(p.port) + '&proto=' + p.proto + '&id=' + s.id).catch(() => null); note.textContent = r ? (r.free ? '✓' : r.reason) : ''; note.className = r && !r.free ? 'bad-text srv-pnote' : 'faint srv-pnote'; }, 300);
      return h('div.srv-port',
        h('input.input.mono', { type: 'number', min: 1024, max: 65535, value: p.port, 'aria-label': 'Порт', oninput: (e) => { p.port = +e.target.value; chk(); } }),
        h('select.input', { 'aria-label': 'Протокол', onchange: (e) => { p.proto = e.target.value; chk(); } }, ['tcp', 'udp', 'both'].map((x) => h('option', { value: x, selected: p.proto === x }, x === 'both' ? 'TCP+UDP' : x.toUpperCase()))),
        h('input.input', { value: p.name, placeholder: i ? 'Назначение' : 'Основной', 'aria-label': 'Назначение', oninput: (e) => { p.name = e.target.value; } }),
        h('label.check', { title: 'Открыть порт наружу в ufw' }, h('input', { type: 'checkbox', checked: p.open, onchange: (e) => { p.open = e.target.checked; } }), h('span', 'наружу')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить порт', onclick: () => { f.ports.splice(i, 1); paintPorts(); } }, icon('trash')), note);
    }), h('button.btn.sm.ghost', { type: 'button', onclick: async () => { const r = await api.get('servers/port?suggest=custom&id=' + s.id).catch(() => ({})); f.ports.push({ port: r.port || '', proto: 'tcp', name: '', open: true }); paintPorts(); } }, icon('plus'), 'Добавить порт'));
    paintPorts();

    const save = async () => {
      const env = {};
      for (const line of f.env.split('\n')) { const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line); if (m) env[m[1]] = m[2]; else if (line.trim()) return W.toast('Строка переменных: «' + line.trim() + '» — нужно ИМЯ=значение', 'bad'); }
      const cfg = { ram: f.ram, jvm: f.jvm, args: f.args, entry: f.entry, cmd: f.cmd, jar: f.jar, java: f.java, stopCmd: f.stopCmd, env };
      try {
        await api.put('servers/' + s.id, { name: f.name, cfg, ports: f.ports.map((p) => ({ ...p, port: +p.port })), autostart: f.autostart, restart: f.restart });
        W.toast('Сохранено' + (s.state === 'running' ? ' — применится после перезапуска' : ''), 'ok'); ctx.refresh();
      } catch (e) { W.toast(e.message, 'bad'); }
    };
    const cards = [
      h('div.card.glass', h('div.card-head', h('div.card-title', icon('settings'), 'Запуск')), h('div.mc-grid', ...rows),
        k.db ? null : h('label.field', h('span', 'Переменные окружения'), envTa, h('span.faint', 'По строке ИМЯ=значение. PORT — основной порт, PORT_0, PORT_1… — все порты'))),
      h('div.card.glass', h('div.card-head', h('div.card-title', icon('link'), 'Порты'), h('div.spacer'), fwPill(meta.firewall)), portsBox,
        h('p.faint', k.db ? 'База слушает только этот сервер (127.0.0.1), пока не отмечено «наружу». Снаружи вход только по паролю.' : 'Отмеченные «наружу» Workspace откроет в ufw сам. Игрокам и клиентам — адрес ' + host() + ':порт.')),
      h('div.card.glass', h('div.card-head', h('div.card-title', icon('zap'), 'Поведение')), h('div.mc-checks', check('autostart', 'Запускать вместе с VPS (после перезагрузки)'), check('restart', 'Перезапускать, если упал (сдаётся после 5 падений за 10 минут)'))),
      h('div.srv-row', h('div.spacer'), h('button.btn.primary', { type: 'button', onclick: save }, icon('check'), 'Сохранить настройки')),
    ];
    if (k.mc) {
      const vsel = h('select.input', {}, h('option', { value: s.cfg.version || '' }, s.cfg.version || '—'));
      api.get('servers/versions?kind=' + s.kind).then((r) => vsel.replaceChildren(...r.versions.slice(0, 60).map((v) => h('option', { value: v.v, selected: v.v === s.cfg.version }, v.v + (v.pre ? ' (тест)' : ''))))).catch(() => {});
      cards.splice(1, 0, h('div.card.glass', h('div.card-head', h('div.card-title', icon('cube'), 'Ядро ' + (s.kind === 'paper' ? 'Paper' : 'Velocity'))),
        h('div.srv-row', vsel, h('button.btn', { type: 'button', onclick: async () => {
          if (s.state === 'running') return W.toast('Сначала останови сервер', 'bad');
          if (vsel.value !== s.cfg.version && !(await W.confirm('Сменить версию на ' + vsel.value + '?', 'Перед сменой версии сделай копию папки мира — откатиться назад Minecraft не даёт.', 'Сменить'))) return;
          try { await api.post('servers/' + s.id + '/install', { version: vsel.value }); W.toast('Скачиваю ядро…', 'ok'); ctx.refresh(); } catch (e) { W.toast(e.message, 'bad'); }
        } }, icon('download'), vsel.value === s.cfg.version ? 'Обновить сборку' : 'Установить')),
        h('p.faint', 'Сейчас: ' + (s.cfg.version || '—') + (s.cfg.build ? ' #' + s.cfg.build : '') + '. «Обновить сборку» скачает свежую сборку той же версии.')));
    }
    if (s.kind === 'python' || s.kind === 'node') {
      cards.splice(1, 0, h('div.card.glass', h('div.card-head', h('div.card-title', icon('package'), 'Зависимости')),
        h('div.srv-row', h('span.faint.grow', s.kind === 'python' ? 'Создаст .venv и поставит пакеты из requirements.txt' : 'npm install по package.json'),
          h('button.btn', { type: 'button', onclick: () => depsSheet(s) }, icon('download'), 'Установить'))));
    }
    cards.push(h('div.card.glass.srv-danger', h('div.card-head', h('div.card-title', icon('trash'), 'Удаление')),
      h('div.srv-row', h('span.faint.grow', 'Сервер пропадёт из списка. Файлы можно оставить или отправить в корзину.'),
        h('button.btn.danger', { type: 'button', onclick: () => removeSheet(s) }, icon('trash'), 'Удалить сервер'))));
    ctx.body.append(...cards);
  }
  function depsSheet(s) {
    const el = h('div.srv-term.srv-deps');
    const st = h('span.faint', 'запускаю…');
    let ws = null, emu = null;
    const sh = W.sheet({ title: 'Установка зависимостей', wide: true, body: [el, st], onClose: () => { if (ws) ws.close(); if (emu) emu.dispose(); }, actions: [{ label: 'Закрыть', kind: 'ghost' }] });
    emu = new W.TermEmu(el, { fontSize: 12 });
    requestAnimationFrame(() => emu.fit());
    api.post('servers/' + s.id + '/deps').then(() => {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/servers/console?deps=1&id=' + s.id);
      ws.binaryType = 'arraybuffer';
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return emu.write(new Uint8Array(e.data));
        const m = JSON.parse(e.data);
        if (m.t === 'ready') st.textContent = 'устанавливаю…';
        if (m.t === 'exit') { st.textContent = m.code === 0 ? '✓ готово' : 'ошибка, код ' + m.code; st.className = m.code === 0 ? 'ok-text' : 'bad-text'; }
      };
    }).catch((e) => { st.textContent = e.message; st.className = 'bad-text'; });
    return sh;
  }
  function removeSheet(s) {
    const cb = h('input', { type: 'checkbox' });
    W.sheet({ title: 'Удалить «' + s.name + '»?', body: [h('p', 'Сервер пропадёт из списка, порты закроются.'), h('label.check', cb, h('span', 'Отправить папку ' + s.dir + ' в корзину (30 дней можно вернуть)'))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Удалить', kind: 'danger', icon: 'trash', onClick: async (close) => {
        try { await api.del('servers/' + s.id + (cb.checked ? '?files=1' : '')); close(); W.toast('Сервер удалён', 'ok'); W.go('#/m/servers'); } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
  }

  // Ctrl+K: новый сервер и переход к каждому (список — из последней загрузки)
  let known = [];
  W.serversCommands = () => [...(W.limited('servers', 'manage') ? [] : [{ group: 'Серверы', icon: 'plus', label: 'Новый сервер', run: () => { W.go('#/m/servers'); setTimeout(createSheet, 150); } }]),
    ...known.map((s) => ({ group: 'Серверы', icon: KIND_IC[s.kind] || 'server', label: 'Сервер: ' + s.name, hint: (STATE[s.state] || [''])[0], run: () => W.go('#/m/servers/' + s.id) }))];
  const remember = (list) => { known = list.map((s) => ({ id: s.id, name: s.name, kind: s.kind, state: s.state })); };
  if (W.user && W.sees('servers')) api.get('servers').then((r) => remember(r.servers), () => {});
})();
