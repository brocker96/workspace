/* Workspace — оболочка, роутер, палитра Ctrl+K */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  W.state = {};
  W.user = null;
  const root = document.getElementById('app');
  let current = null;   // { destroy }
  let shell = null;     // { main, title, nav, tabs }

  /* ---------- маршруты ---------- */
  function resolve() {
    const raw = location.hash.replace(/^#\/?/, '').split('?')[0];
    const parts = raw.split('/').filter(Boolean);
    if (!W.user) return W.state.setup ? ['setup'] : ['login'];
    if (!parts.length) return ['home'];
    if (parts[0] === 'settings') return ['settings', parts[1]];
    if (parts[0] === 'm' && parts[1]) return ['module', parts[1], parts[2]];
    if (parts[0] === 'setup' || parts[0] === 'login') return ['home'];
    return ['notFound'];
  }
  function activeId(route) {
    if (route[0] === 'home') return 'home';
    if (route[0] === 'settings') return 'settings';
    if (route[0] === 'module') return route[1];
    return null;
  }

  /* ---------- оболочка ---------- */
  function navItem(m, on) {
    return h('a.nav-item' + (on ? '.on' : ''), { href: W.modHash(m), dataset: { id: m.id } }, icon(m.icon), h('span', m.title),
      !m.ready ? h('span.soon', 'скоро') : null);
  }
  function buildShell() {
    const groups = [];
    W.MODULES.forEach((m) => {
      if (!m.group) return;
      let g = groups.find((x) => x.name === m.group);
      if (!g) groups.push((g = { name: m.group, items: [] }));
      g.items.push(m);
    });
    const nav = h('nav.side-nav', { 'aria-label': 'Разделы' }, groups.map((g) =>
      h('div.nav-group', h('div.nav-label', g.name), g.items.map((m) => navItem(m, false)))));
    const userMenu = (e) => W.menu(e.currentTarget, [
      { icon: 'settings', label: 'Настройки', onClick: () => W.go('#/settings') },
      { icon: 'monitor', label: 'Сессии', onClick: () => W.go('#/settings/sessions') },
      '-',
      { icon: 'logout', label: 'Выйти', danger: true, onClick: logout },
    ]);
    const side = h('aside.side',
      h('div.side-top', h('a', { href: '#/' }, W.logo(false, 'Workspace'))),
      h('button.side-search', { type: 'button', onclick: () => W.palette() }, icon('search'), 'Поиск и команды', h('kbd', 'Ctrl K')),
      nav,
      h('a.nav-item', { href: '#/settings', dataset: { id: 'settings' } }, icon('settings'), h('span', 'Настройки')),
      h('div.side-foot',
        h('div.avatar', W.user.username.slice(0, 1)),
        h('div.who', h('b.ellipsis', W.user.username), h('span', h('span.dot'), '2FA · онлайн')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Меню аккаунта', onclick: userMenu }, icon('more'))));

    const title = h('h1');
    const mTitle = h('h1');
    const topbar = h('header.topbar', title, h('div.spacer'),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Поиск', onclick: () => W.palette() }, icon('search')),
      h('a.icon-btn', { href: '#/settings', 'aria-label': 'Настройки' }, icon('settings')));
    const mTop = h('header.m-top', h('a', { href: '#/', 'aria-label': 'Главная' }, W.logo(false, '')), mTitle,
      h('button.icon-btn', { type: 'button', 'aria-label': 'Аккаунт', onclick: userMenu }, h('div.avatar', { style: { width: '30px', height: '30px', fontSize: '13px' } }, W.user.username.slice(0, 1))));

    const tab = (id, ic, label, href, extra) => h('a.tab' + (extra || ''), { href, dataset: { id } }, extra ? h('span.bubble', icon(ic)) : icon(ic), h('span', label));
    const tabs = h('nav.tabbar', { 'aria-label': 'Быстрые разделы' },
      tab('home', 'home', 'Главная', '#/'),
      tab('monitor', 'activity', 'Сервер', '#/m/monitor'),
      h('button.tab.center', { type: 'button', 'aria-label': 'Поиск и команды', onclick: () => W.palette() }, h('span.bubble', icon('command')), h('span', 'Команды')),
      tab('vault', 'key', 'Пароли', '#/m/vault'),
      h('button.tab', { type: 'button', dataset: { id: 'more' }, onclick: moreSheet }, icon('grid'), h('span', 'Ещё')));

    const main = h('main.main', topbar, mTop, h('div.view'));
    W.clear(root).append(h('div.shell', side, main), tabs);
    const onScroll = () => topbar.classList.toggle('scrolled', scrollY > 4);
    addEventListener('scroll', onScroll, { passive: true });
    shell = { main, view: main.querySelector('.view'), title, mTitle, side, tabs };
    if (W.refreshMonitorBadge) W.refreshMonitorBadge();
  }
  function moreSheet() {
    const body = h('div.tiles', { style: { gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: '10px' } },
      W.MODULES.filter((m) => m.id !== 'home').map((m) => h('a.tile.glass', { href: W.modHash(m), style: { minHeight: '96px', padding: '14px', gap: '8px' }, onclick: () => W.closeSheets() },
        h('div.tile-ic', { style: { width: '36px', height: '36px' } }, icon(m.icon)), h('b', { style: { fontSize: '13px' } }, m.title))));
    W.sheet({ title: 'Все разделы', body: [body, h('button.btn.danger.block', { type: 'button', onclick: () => { W.closeSheets(); logout(); } }, icon('logout'), 'Выйти')] });
  }
  function markActive(id) {
    if (!shell) return;
    shell.side.querySelectorAll('[data-id]').forEach((a) => a.classList.toggle('on', a.dataset.id === id));
    const tabIds = ['home', 'monitor', 'vault'];
    shell.tabs.querySelectorAll('.tab[data-id]').forEach((a) => a.classList.toggle('on', a.dataset.id === id || (a.dataset.id === 'more' && id && !tabIds.includes(id))));
  }

  /* ---------- рендер ---------- */
  function render() {
    W.closeSheets();
    document.querySelectorAll('.menu, .pal-wrap').forEach((m) => m.remove());
    if (current && current.destroy) current.destroy();
    const route = resolve();
    const view = (W.views[route[0]] || W.views.notFound)(route[1], route[2]);
    current = view;
    if (view.chrome === false) {
      shell = null;
      W.clear(root).append(view.el);
      document.title = 'Workspace';
      return;
    }
    if (!shell) buildShell();
    W.clear(shell.view).append(view.el);
    shell.title.textContent = view.title || '';
    shell.mTitle.textContent = view.title || '';
    document.title = (view.title ? view.title + ' · ' : '') + 'Workspace';
    markActive(activeId(route));
    scrollTo(0, 0);
  }
  addEventListener('hashchange', render);

  async function logout() {
    if (W.vaultLock) W.vaultLock(true);
    if (W.termReset) W.termReset();
    if (W.codeReset) W.codeReset();
    try { await api.post('logout'); } catch { /* всё равно выходим */ }
    W.user = null; shell = null;
    location.hash = '#/';
    render();
  }
  W.logout = logout;
  W.onAuthLost = () => {
    if (!W.user) return;
    if (W.vaultLock) W.vaultLock(true);
    if (W.termReset) W.termReset();
    if (W.codeReset) W.codeReset();
    W.user = null; shell = null;
    W.toast('Сессия закончилась — войди снова', 'bad');
    render();
  };

  W.boot = async function () {
    try {
      const s = await api.get('state');
      W.state = s; W.user = s.user;
    } catch (e) {
      W.clear(root).append(h('div.auth', h('div.auth-card.glass', h('div.auth-head', W.logo(true, ''), h('h1', 'Сервер не отвечает'), h('p', e.message)),
        h('button.btn.primary.block', { type: 'button', onclick: () => W.boot() }, icon('refresh'), 'Повторить'))));
      return;
    }
    shell = null;
    render();
  };

  /* ---------- палитра Ctrl+K ---------- */
  function commands() {
    const list = [];
    W.MODULES.forEach((m) => list.push({ group: 'Разделы', icon: m.icon, label: m.title, hint: m.ready ? '' : 'этап ' + m.stage, run: () => W.go(W.modHash(m)) }));
    [['security', 'Сменить пароль', 'key'], ['security', 'Новые коды восстановления', 'fingerprint'], ['sessions', 'Активные сессии', 'monitor'], ['telegram', 'Telegram: chat ID и проверка', 'send'], ['log', 'Журнал безопасности', 'clock'], ['about', 'О системе', 'info']]
      .forEach(([t, l, ic]) => list.push({ group: 'Настройки', icon: ic, label: l, run: () => W.go('#/settings/' + t) }));
    [['overview', 'Мониторинг: графики сервера', 'activity'], ['checks', 'Мониторинг: проверки', 'globe'], ['alerts', 'Мониторинг: инциденты', 'bell'], ['rules', 'Мониторинг: правила и тихие часы', 'settings']]
      .forEach(([t, l, ic]) => list.push({ group: 'Мониторинг', icon: ic, label: l, run: () => W.go('#/m/monitor/' + t) }));
    [['http', 'Добавить сайт'], ['tcp', 'Добавить порт'], ['service', 'Добавить сервис'], ['heartbeat', 'Добавить heartbeat для cron']]
      .forEach(([k, l]) => list.push({ group: 'Мониторинг', icon: 'plus', label: l, run: () => W.addCheck(k) }));
    list.push({ group: 'Мониторинг', icon: 'send', label: 'Отправить сводку в Telegram', run: () => api.post('monitor/summary/send').then(() => W.toast('Сводка отправлена', 'ok'), (e) => W.toast(e.message, 'bad')) });
    if (W.filesCommands) list.push(...W.filesCommands());
    if (W.termCommands) list.push(...W.termCommands());
    if (W.codeCommands) list.push(...W.codeCommands());
    if (W.vaultCommands) list.push(...W.vaultCommands());
    list.push({ group: 'Действия', icon: 'send', label: 'Отправить тест в Telegram', run: () => api.post('settings/telegram/test').then(() => W.toast('Отправлено', 'ok'), (e) => W.toast(e.message, 'bad')) });
    list.push({ group: 'Действия', icon: 'refresh', label: 'Обновить страницу', run: () => location.reload() });
    list.push({ group: 'Действия', icon: 'logout', label: 'Выйти', run: logout });
    return list;
  }
  function score(q, s) {
    s = s.toLowerCase();
    if (!q) return 1;
    const i = s.indexOf(q);
    if (i >= 0) return 100 - i;
    let j = 0, sc = 0;
    for (const ch of s) { if (ch === q[j]) { j++; sc++; } if (j === q.length) return sc; }
    return 0;
  }
  W.palette = function () {
    if (!W.user) return;
    if (document.querySelector('.pal-wrap')) return;
    const all = commands();
    const input = h('input.pal-in', { placeholder: 'Раздел, настройка или команда…', 'aria-label': 'Поиск', autocomplete: 'off', spellcheck: 'false' });
    const list = h('div.pal-list', { role: 'listbox' });
    let items = [], sel = 0;
    const wrap = h('div.pal-wrap', { onmousedown: (e) => { if (e.target === wrap) close(); } },
      h('div.pal', { role: 'dialog', 'aria-label': 'Палитра команд' }, h('div.pal-top', icon('search'), input, h('kbd', 'Esc')), list));
    const prevFocus = document.activeElement;
    function close() { wrap.remove(); document.removeEventListener('keydown', key, true); if (prevFocus && prevFocus.focus) prevFocus.focus(); }
    function draw() {
      const q = input.value.trim().toLowerCase();
      items = all.filter((c) => q || !c.searchOnly).map((c) => ({ c, s: score(q, c.label + ' ' + c.group + (c.searchOnly && c.hint ? ' ' + c.hint : '')) })).filter((x) => x.s > 0).sort((a, b) => (q ? b.s - a.s : 0)).map((x) => x.c);
      sel = Math.min(sel, Math.max(0, items.length - 1));
      W.clear(list);
      if (!items.length) { list.append(h('div.pal-empty', 'Ничего не нашлось')); return; }
      let g = null;
      items.forEach((c, i) => {
        if (!q && c.group !== g) { g = c.group; list.append(h('div.pal-group', g)); }
        list.append(h('div.pal-item' + (i === sel ? '.on' : ''), { role: 'option', onmousemove: () => { if (sel !== i) { sel = i; draw(); } }, onclick: () => run(i) },
          icon(c.icon), h('span.grow', c.label), c.hint ? h('span.badge' + (c.searchOnly ? '.pal-hint' : ''), c.hint) : null));
      });
      const on = list.querySelector('.pal-item.on');
      if (on) on.scrollIntoView({ block: 'nearest' });
    }
    function run(i) { const c = items[i]; if (!c) return; close(); c.run(); }
    function key(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
    }
    input.addEventListener('input', () => { sel = 0; draw(); });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(wrap);
    draw();
    input.focus();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); W.palette(); }
  });

  W.boot();
})();
