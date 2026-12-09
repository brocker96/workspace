/* Workspace — оболочка, роутер, палитра Ctrl+K */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  W.state = {};
  W.user = null;
  /* окно рабочего стола: тот же Workspace в iframe, без меню и своих вкладок (см. desktop.js) */
  W.embed = window.parent !== window && /(^|[?&])embed=1(&|$)/.test(location.search);
  if (W.embed) {
    document.documentElement.classList.add('embed');
    // горячие клавиши рабочего стола (Alt+…) работают и когда фокус внутри окна — отдаём их родителю первыми
    addEventListener('keydown', (e) => { try { if (parent.W.desktop) parent.W.desktop.hotkey(e); } catch { /* */ } }, true);
  }
  /** сказать рабочему столу (окну-родителю): заголовок, сессия терминала… */
  W.embedSend = (type, data) => { if (!W.embed) return; try { frameElement.dispatchEvent(new CustomEvent('desk', { detail: { type, ...data } })); } catch { /* окно закрыли */ } };
  W.isGuest = () => !!(W.user && W.user.role === 'guest');
  /* права гостя из конструктора аккаунтов: { раздел: [действия] }; владельцу можно всё */
  W.can = (mod, act) => !W.isGuest() || !!(W.user.perms && (W.user.perms[mod] || []).includes(act));
  /** гостю без этого права — только «своё» (свои устройства, ящики, серверы) */
  W.limited = (mod, act) => W.isGuest() && !W.can(mod, act);
  /** виден ли раздел в меню */
  W.sees = (id) => {
    if (!W.isGuest()) return true;
    const p = W.user.perms || {};
    if (id === 'settings') return true;
    if (id === 'servers') return !!p.servers || !!W.user.servers;
    if (id === 'vpn') return !!p.vpn || !!W.user.vpn;
    if (id === 'mail') return !!p.mail || !!W.user.mail;
    return !!p[id];
  };
  /** куда вести гостя по умолчанию: первый открытый раздел */
  W.startHash = () => {
    if (!W.isGuest()) return '#/';
    const m = W.MODULES.find((x) => x.group && W.sees(x.id));
    return m ? W.modHash(m) : '#/settings/security';
  };
  const root = document.getElementById('app');

  /* подсветка карточек за курсором */
  document.addEventListener('pointermove', (e) => {
    const t = e.target.closest && e.target.closest('.tile');
    if (!t || e.pointerType === 'touch') return;
    const r = t.getBoundingClientRect();
    t.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    t.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });
  let current = null;   // { destroy }
  let shell = null;     // { main, title, nav, tabs }

  /* ---------- маршруты ---------- */
  function resolve() {
    const raw = location.hash.replace(/^#\/?/, '').split('?')[0];
    const parts = raw.split('/').filter(Boolean);
    if (parts[0] === 'invite' && (!W.user || W.isGuest())) return ['invite'];
    if (!W.user) return W.state.setup ? ['setup'] : ['login'];
    // гость: только разделы, которые ему включил владелец, и свои настройки безопасности
    if (W.isGuest()) {
      if (parts[0] === 'settings' && (!parts[1] || ['security', 'sessions', 'notify'].includes(parts[1]))) return ['settings', parts[1]];
      if (!parts.length && W.sees('home')) return ['home'];
      if (parts[0] === 'm' && parts[1] && parts[1] !== 'home' && W.sees(parts[1])) return ['module', parts[1], parts[2]];
      const start = W.startHash().replace(/^#\/?/, '').split('/').filter(Boolean);
      if (!start.length) return ['home'];
      return start[0] === 'settings' ? ['settings', start[1]] : ['module', start[1], start[2]];
    }
    if (!parts.length) return ['home'];
    if (parts[0] === 'desktop') return W.embed ? ['home'] : ['desktop'];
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
    return h('a.nav-item' + (on ? '.on' : ''), { href: W.modHash(m), dataset: { id: m.id }, title: m.title + ' · Ctrl+клик — в новой вкладке' }, icon(m.icon), h('span', m.title),
      !m.ready ? h('span.soon', 'скоро') : null);
  }
  function buildShell() {
    const groups = [];
    W.MODULES.forEach((m) => {
      if (!m.group) return;
      if (!W.sees(m.id)) return;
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
      h('div.side-top', h('a', { href: W.startHash() }, W.logo(false, 'Workspace'))),
      h('button.side-search', { type: 'button', onclick: () => W.palette() }, icon('search'), 'Поиск и команды', h('kbd', 'Ctrl K')),
      W.isGuest() ? null : h('a.nav-item.desk-entry', { href: '#/desktop', title: 'Рабочий стол: разделы и терминалы в окнах, магазин программ' }, icon('monitor'), h('span', 'Рабочий стол')),
      nav,
      h('a.nav-item', { href: '#/settings', dataset: { id: 'settings' } }, icon('settings'), h('span', 'Настройки')),
      h('div.side-foot',
        h('div.avatar', W.user.username.slice(0, 1)),
        h('div.who', h('b.ellipsis', W.user.username), h('span', h('span.dot'), W.isGuest() ? 'гость · 2FA' : '2FA · онлайн')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Меню аккаунта', onclick: userMenu }, icon('more'))));

    const title = h('h1');
    const mTitle = h('h1');
    const aiBtn = (cls) => !W.can('ai', 'chat') ? null : h('button.icon-btn.ai-top' + (cls || ''), { type: 'button', 'aria-label': 'SpryzenAI', title: 'SpryzenAI — спросить или поручить (Ctrl+J)', onclick: () => W.ai.drawerToggle() }, icon('sparkles'));
    const topbar = h('header.topbar', title, h('div.spacer'), aiBtn(), W.bellButton ? W.bellButton() : null,
      h('button.icon-btn', { type: 'button', 'aria-label': 'Поиск', onclick: () => W.palette() }, icon('search')),
      h('a.icon-btn', { href: '#/settings', 'aria-label': 'Настройки' }, icon('settings')));
    const mTop = h('header.m-top', h('a', { href: W.startHash(), 'aria-label': 'Главная' }, W.logo(false, '')), mTitle, aiBtn('.m'), W.bellButton ? W.bellButton('.m') : null,
      h('button.icon-btn', { type: 'button', 'aria-label': 'Аккаунт', onclick: userMenu }, h('div.avatar', { style: { width: '30px', height: '30px', fontSize: '13px' } }, W.user.username.slice(0, 1))));

    const tab = (id, ic, label, href, extra) => h('a.tab' + (extra || ''), { href, dataset: { id } }, extra ? h('span.bubble', icon(ic)) : icon(ic), h('span', label));
    // гость: первые два открытых раздела, «Команды», ещё один и «Ещё»/«Аккаунт»
    const gmods = W.MODULES.filter((m) => m.group && W.sees(m.id));
    const gtab = (m) => tab(m.id, m.icon, m.title, W.modHash(m));
    const tabs = W.isGuest() ? h('nav.tabbar', { 'aria-label': 'Быстрые разделы' },
      gmods.slice(0, 2).map(gtab),
      h('button.tab.center', { type: 'button', 'aria-label': 'Поиск и команды', onclick: () => W.palette() }, h('span.bubble', icon('command')), h('span', 'Команды')),
      gmods.length > 4 ? [gtab(gmods[2]), h('button.tab', { type: 'button', dataset: { id: 'more' }, onclick: moreSheet }, icon('grid'), h('span', 'Ещё'))]
        : [gmods.slice(2, 4).map(gtab), gmods.length < 4 ? tab('settings', 'settings', 'Аккаунт', '#/settings/security') : null])
      : h('nav.tabbar', { 'aria-label': 'Быстрые разделы' },
      tab('home', 'home', 'Главная', '#/'),
      tab('monitor', 'activity', 'Сервер', '#/m/monitor'),
      h('button.tab.center', { type: 'button', 'aria-label': 'Поиск и команды', onclick: () => W.palette() }, h('span.bubble', icon('command')), h('span', 'Команды')),
      tab('vault', 'key', 'Пароли', '#/m/vault'),
      h('button.tab', { type: 'button', dataset: { id: 'more' }, onclick: moreSheet }, icon('grid'), h('span', 'Ещё')));

    const wtabs = h('div.wtabs', { role: 'tablist', 'aria-label': 'Открытые разделы', hidden: true });
    const main = h('main.main', topbar, mTop, wtabs, h('div.view'));
    W.clear(root).append(h('div.shell', side, main), tabs);
    const onScroll = () => topbar.classList.toggle('scrolled', scrollY > 4);
    addEventListener('scroll', onScroll, { passive: true });
    shell = { main, view: main.querySelector('.view'), title, mTitle, side, tabs, wtabs };
    if (W.refreshMonitorBadge) W.refreshMonitorBadge();
    if (W.notifyStart && !W.embed) W.notifyStart();
  }
  function moreSheet() {
    const body = h('div.tiles', { style: { gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: '10px' } },
      W.MODULES.filter((m) => m.id !== 'home' && W.sees(m.id)).map((m) => h('a.tile.glass', { href: W.modHash(m), style: { minHeight: '96px', padding: '14px', gap: '8px' }, onclick: () => W.closeSheets() },
        h('div.tile-ic', { style: { width: '36px', height: '36px' } }, icon(m.icon)), h('b', { style: { fontSize: '13px' } }, m.title))));
    W.sheet({ title: 'Все разделы', body: [body, h('button.btn.danger.block', { type: 'button', onclick: () => { W.closeSheets(); logout(); } }, icon('logout'), 'Выйти')] });
  }
  function markActive(id) {
    if (!shell) return;
    shell.side.querySelectorAll('[data-id]').forEach((a) => a.classList.toggle('on', a.dataset.id === id));
    const tabIds = W.isGuest() ? [...shell.tabs.querySelectorAll('.tab[data-id]')].map((a) => a.dataset.id).filter((x) => x !== 'more') : ['home', 'monitor', 'vault'];
    shell.tabs.querySelectorAll('.tab[data-id]').forEach((a) => a.classList.toggle('on', a.dataset.id === id || (a.dataset.id === 'more' && id && !tabIds.includes(id))));
  }

  /* ---------- вкладки: несколько живых экранов ----------
   * Вкладки создаёт сам пользователь: «+», Ctrl/⌘+клик или клик колёсиком по разделу в меню.
   * Обычный переход открывает раздел в текущей вкладке (как в браузере). Если раздел уже открыт в другой
   * вкладке — переключаемся на неё. Вкладку с несохранённым или запущенным не заменяем — раздел откроется рядом.
   * Переключение не пересоздаёт экран (редактор, терминал, консоль остаются как были). */
  const TABS_MAX = 10;
  const T = { list: [], active: null };
  const keyOf = (route) => (route[0] === 'module' ? 'm:' + route[1] : route[0]);
  const validKey = (k) => (k === 'home' && W.sees('home')) || k === 'settings' || (k.startsWith('m:') && !!W.mod(k.slice(2)) && W.sees(k.slice(2)));
  function metaOf(key) {
    if (key === 'home') return { title: 'Главная', icon: 'home' };
    if (key === 'settings') return { title: 'Настройки', icon: 'settings' };
    const m = key.startsWith('m:') && W.mod(key.slice(2));
    return m ? { title: m.title, icon: m.icon } : { title: 'Страница', icon: 'file' };
  }
  const saveTabs = () => { if (W.embed) return; try { localStorage.setItem('ws:tabs2', JSON.stringify({ list: T.list.map((t) => ({ key: t.key, hash: t.hash })), active: T.active && T.active.key })); } catch { /* */ } };
  function loadTabs() {
    T.list = []; T.active = null;
    let saved = null; try { saved = JSON.parse(localStorage.getItem('ws:tabs2') || 'null'); } catch { /* */ }
    if (saved && Array.isArray(saved.list)) for (const x of saved.list.slice(0, TABS_MAX)) if (typeof x.key === 'string' && typeof x.hash === 'string' && validKey(x.key)) T.list.push({ key: x.key, hash: x.hash, view: null, pane: null, used: 0 });
  }
  function destroyTab(t) { if (t.view && t.view.destroy) t.view.destroy(); if (t.pane) t.pane.remove(); t.view = null; t.pane = null; }
  function destroyAll() { T.list.forEach(destroyTab); T.list = []; T.active = null; }
  W.isActivePane = (el) => !el || !el.isConnected ? false : !el.closest('.pane[hidden]');
  function titleOf(t) { const base = metaOf(t.key); const extra = t.view && t.view.tabTitle ? t.view.tabTitle() : ''; return extra ? base.title + ' · ' + extra : base.title; }
  function paintTabs() {
    if (!shell) return;
    const show = T.list.length > 1;
    shell.wtabs.hidden = !show;
    shell.main.classList.toggle('has-tabs', show);
    if (!show) return;
    W.append(W.clear(shell.wtabs), ...T.list.map((t, i) => h('div.wtab' + (t === T.active ? '.on' : ''), {
      role: 'tab', 'aria-selected': String(t === T.active), title: titleOf(t) + (i < 9 ? ' · Alt+' + (i + 1) : ''),
      onclick: () => activateTab(t), onauxclick: (e) => { if (e.button === 1) closeTab(t); },
    }, icon(metaOf(t.key).icon), h('span.ellipsis', titleOf(t)), t.view && t.view.tabBusy && t.view.tabBusy() ? h('i.wtab-dot') : null,
    h('button.wtab-x', { type: 'button', 'aria-label': 'Закрыть вкладку', onclick: (e) => { e.stopPropagation(); closeTab(t); } }, icon('x')))),
    h('button.wtab-add', { type: 'button', title: 'Открыть раздел в новой вкладке', 'aria-label': 'Новая вкладка', onclick: () => { T.forceNew = true; W.palette(); } }, icon('plus')));
    const on = shell.wtabs.querySelector('.wtab.on');
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  W.paintWorkspaceTabs = paintTabs;
  function activateTab(t) { if (t !== T.active) { if (T.active) T.active.scroll = scrollY; location.hash = t.hash; } }
  function closeTab(t) {
    if (t.view && t.view.canClose && !t.view.canClose()) return;
    const i = T.list.indexOf(t);
    T.list.splice(i, 1);
    destroyTab(t);
    if (T.active === t) {
      T.active = null;
      const next = T.list[i] || T.list[i - 1];
      saveTabs();
      const target = next ? next.hash : '#/';
      if ((location.hash || '#/') === target) render(); else location.hash = target;
      return;
    }
    saveTabs(); paintTabs();
  }

  /* ---------- рендер ---------- */
  function render() {
    W.closeSheets();
    document.querySelectorAll('.menu, .pal-wrap').forEach((m) => m.remove());
    const route = resolve();
    if (!W.user || route[0] === 'login' || route[0] === 'setup' || route[0] === 'invite') {
      destroyAll();
      const view = (W.views[route[0]] || W.views.notFound)(route[1], route[2]);
      shell = null;
      W.clear(root).append(view.el);
      document.title = 'Workspace';
      return;
    }
    // рабочий стол — поверх всего, вкладки и экраны под ним остаются как были
    if (route[0] === 'desktop') { if (W.desktop) { W.desktop.open(); document.title = 'Рабочий стол · Workspace'; } else location.hash = '#/'; return; }
    if (W.desktop) W.desktop.close();
    if (!shell) { buildShell(); if (!T.list.length && !T.loaded && !W.embed) { loadTabs(); T.loaded = true; } }
    const key = keyOf(route), hash = location.hash || '#/';
    W.lastHash = hash; // куда вернуться из рабочего стола
    if (T.active && T.active.key !== key) T.active.scroll = scrollY;
    let t = T.list.find((x) => x.key === key);
    const forceNew = T.forceNew; T.forceNew = false;
    const fresh = W.goFresh; W.goFresh = false;
    if (!t) {
      // новый раздел: в текущей вкладке; рядом — только по просьбе (+, Ctrl+клик) или если в текущей что-то не сохранено / запущено
      const cur = T.active;
      const keep = cur && cur.view && cur.view.tabBusy && cur.view.tabBusy();
      if (cur && !forceNew && !keep) { destroyTab(cur); T.list.splice(T.list.indexOf(cur), 1, (t = { key, hash, view: null, pane: null })); }
      else { t = { key, hash, view: null, pane: null }; const i = cur ? T.list.indexOf(cur) + 1 : T.list.length; T.list.splice(i, 0, t); }
      // лишние вкладки — закрываем самую давнюю
      while (T.list.length > TABS_MAX) { const old = T.list.filter((x) => x !== t).sort((a, b) => (a.used || 0) - (b.used || 0))[0]; T.list.splice(T.list.indexOf(old), 1); destroyTab(old); }
    } else if (t.view && (fresh || (t.hash !== hash && !(t !== T.active && hash.indexOf('?') < 0 && t.hash.startsWith(hash + '?'))))) { destroyTab(t); }
    // тот же раздел, другая страница или параметры — пересобираем; переход из другой вкладки на «корень» раздела
    // (меню, Ctrl+K) просто показывает уже открытую вкладку
    t.hash = hash; t.used = Date.now();
    if (!t.view) {
      t.view = (W.views[route[0]] || W.views.notFound)(route[1], route[2]);
      t.pane = h('div.pane', t.view.el);
      shell.view.append(t.pane);
    }
    T.active = t;
    for (const x of T.list) if (x.pane) x.pane.hidden = x !== t;
    if (t.view.onShow) t.view.onShow();
    shell.title.textContent = t.view.title || '';
    shell.mTitle.textContent = t.view.title || '';
    document.title = titleOf(t) + ' · Workspace';
    W.embedSend('title', { title: titleOf(t), icon: metaOf(t.key).icon, hash });
    markActive(activeId(route));
    saveTabs(); paintTabs();
    scrollTo(0, t.scroll || 0);
  }
  W.tabs = { list: () => T.list, close: (key) => { const t = T.list.find((x) => x.key === key); if (t) closeTab(t); } };
  addEventListener('hashchange', render);
  // Ctrl/⌘+клик или колёсико по ссылке на раздел — открыть в новой вкладке Workspace (а не браузера)
  const newTabClick = (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#/"]');
    if (!a || !shell || !(e.ctrlKey || e.metaKey || e.button === 1)) return;
    e.preventDefault();
    if (e.type === 'auxclick' || e.type === 'click') { T.forceNew = true; W.go(a.getAttribute('href')); }
  };
  document.addEventListener('click', newTabClick);
  document.addEventListener('auxclick', (e) => { if (e.button === 1) newTabClick(e); });
  document.addEventListener('mousedown', (e) => { if (e.button === 1 && e.target.closest && e.target.closest('a[href^="#/"]')) e.preventDefault(); });

  async function logout() {
    if (W.embed && parent.W && parent.W.logout) return parent.W.logout();
    if (W.desktop) W.desktop.reset();
    if (W.vaultLock) W.vaultLock(true);
    if (W.termReset) W.termReset();
    if (W.codeReset) W.codeReset();
    if (W.ai && W.ai.closeDrawer) W.ai.closeDrawer();
    if (W.notifyStop) W.notifyStop();
    try { await api.post('logout'); } catch { /* всё равно выходим */ }
    W.user = null; shell = null; destroyAll(); T.loaded = false;
    try { localStorage.removeItem('ws:tabs2'); } catch { /* */ }
    location.hash = '#/';
    render();
  }
  W.logout = logout;
  W.onAuthLost = () => {
    if (W.embed && parent.W && parent.W.onAuthLost) return parent.W.onAuthLost();
    if (!W.user) return;
    if (W.desktop) W.desktop.reset();
    if (W.vaultLock) W.vaultLock(true);
    if (W.termReset) W.termReset();
    if (W.codeReset) W.codeReset();
    if (W.notifyStop) W.notifyStop();
    W.user = null; shell = null; destroyAll(); T.loaded = false;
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
    shell = null; destroyAll(); T.loaded = false;
    render();
  };

  /* ---------- палитра Ctrl+K ---------- */
  function commands() {
    const list = [];
    if (W.isGuest()) {
      W.MODULES.filter((m) => m.group && W.sees(m.id)).forEach((m) => list.push({ group: 'Разделы', icon: m.icon, label: m.title, run: () => W.go(W.modHash(m)) }));
      [['security', 'Сменить пароль', 'key'], ['access', 'Доступ: шлюз и пропуска WireGuard', 'shield'], ['security', 'Новые коды восстановления', 'fingerprint'], ['sessions', 'Активные сессии', 'monitor']]
        .forEach(([t, l, ic]) => list.push({ group: 'Аккаунт', icon: ic, label: l, run: () => W.go('#/settings/' + t) }));
      if (W.serversCommands && W.sees('servers')) list.push(...W.serversCommands());
      if (W.filesCommands && W.sees('files')) list.push(...W.filesCommands());
      if (W.termCommands && W.sees('terminal')) list.push(...W.termCommands());
      if (W.financeCommands && W.sees('finance')) list.push(...W.financeCommands());
      list.push({ group: 'Действия', icon: 'logout', label: 'Выйти', run: logout });
      return list;
    }
    if (!W.embed) list.push({ group: 'Разделы', icon: 'monitor', label: 'Рабочий стол', hint: 'окна', run: () => W.go('#/desktop') });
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
    if (W.financeCommands) list.push(...W.financeCommands());
    if (W.codeCommands) list.push(...W.codeCommands());
    if (W.vaultCommands) list.push(...W.vaultCommands());
    if (W.notesCommands) list.push(...W.notesCommands());
    if (W.tasksCommands) list.push(...W.tasksCommands());
    if (W.learnCommands) list.push(...W.learnCommands());
    if (W.serversCommands) list.push(...W.serversCommands());
    if (W.aiCommands) list.push(...W.aiCommands());
    list.push({ group: 'Действия', icon: 'send', label: 'Отправить тест в Telegram', run: () => api.post('settings/telegram/test').then(() => W.toast('Отправлено', 'ok'), (e) => W.toast(e.message, 'bad')) });
    list.push({ group: 'Действия', icon: 'plus', label: 'Новая вкладка… (или Ctrl+клик по разделу)', run: () => { T.forceNew = true; setTimeout(() => W.palette(), 0); } });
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
    if (document.querySelector('.pal-wrap, .desk-lock')) return;
    const all = commands();
    const input = h('input.pal-in', { placeholder: 'Раздел, настройка или команда…', 'aria-label': 'Поиск', autocomplete: 'off', spellcheck: 'false' });
    const list = h('div.pal-list', { role: 'listbox' });
    let items = [], sel = 0;
    const wrap = h('div.pal-wrap', { onmousedown: (e) => { if (e.target === wrap) close(); } },
      h('div.pal', { role: 'dialog', 'aria-label': 'Палитра команд' }, h('div.pal-top', icon('search'), input, h('kbd', 'Esc')), list));
    const prevFocus = document.activeElement;
    function close(ran) { if (!ran) T.forceNew = false; wrap.remove(); document.removeEventListener('keydown', key, true); if (prevFocus && prevFocus.focus) prevFocus.focus(); }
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
    function run(i) { const c = items[i]; if (!c) return; close(true); c.run(); setTimeout(() => { T.forceNew = false; }, 800); }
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
  addEventListener('keydown', (e) => {
    // вкладки: Alt+1…9 — перейти, Alt+0 — последняя (Ctrl+цифры браузер не отдаёт)
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[0-9]$/.test(e.code) && shell && !W.embed && !document.body.classList.contains('desk-on') && !document.querySelector('.overlay')) {
      const n = +e.code.slice(5);
      const t = n === 0 ? T.list[T.list.length - 1] : T.list[n - 1];
      if (t) { e.preventDefault(); e.stopPropagation(); activateTab(t); }
    }
  }, true); // раньше редактора и терминала

  W.boot();
})();
