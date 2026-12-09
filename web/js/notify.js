/* Workspace — уведомления: колокольчик с лентой, живой поток с сервера, всплывающие карточки, звук,
 * счётчики на разделах в меню, «(3)» в заголовке вкладки и точка на иконке, системные уведомления и пуш
 * (service worker /sw.js), настройки по разделам. Сервер — server/lib/notify.js. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  const MODS = {
    mail: ['Почта', 'mail', 'Новые письма во всех твоих ящиках'],
    tasks: ['Задачи', 'tasks', 'Напоминания и список на день'],
    monitor: ['Мониторинг', 'activity', 'Тревоги: сайт лежит, диск, память'],
    servers: ['Серверы', 'server', 'Сервер упал или перезапускается'],
    security: ['Безопасность', 'shieldCheck', 'Входы, пароли, хранилище паролей, шлюз'],
    files: ['Файлы', 'folder', 'Скачивания по ссылке, ключи SFTP'],
    vpn: ['VPN', 'vpn', 'Лимиты и сроки устройств'],
    ai: ['SpryzenAI', 'sparkles', 'SpryzenAI ответил, пока ты был в другой вкладке'],
    system: ['Система', 'bell', 'Всё остальное'],
  };
  const LV = { crit: 'bad', warn: 'warn', ok: 'ok', info: '' };
  const S = { items: [], unread: 0, badges: {}, prefs: null, push: null, es: null, loaded: false, retry: 0, panel: null };
  const modIcon = (m) => (MODS[m] || MODS.system)[1];
  const ago = (ts) => {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'только что';
    if (s < 3600) return Math.round(s / 60) + ' мин';
    if (s < 86400) return Math.round(s / 3600) + ' ч';
    return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  };
  const fire = (detail) => dispatchEvent(new CustomEvent('ws:notify', { detail }));

  /* ---------- поток с сервера ---------- */
  function connect() {
    if (S.es || !W.user || !window.EventSource) return;
    const es = new EventSource('/api/notify/events');
    S.es = es;
    es.addEventListener('hello', (e) => { S.retry = 0; const d = JSON.parse(e.data); S.unread = d.unread; S.badges = d.badges || {}; S.prefs = d.prefs; paint(); if (S.loaded) load(); });
    es.addEventListener('n', (e) => { const n = JSON.parse(e.data); arrive(n); });
    es.addEventListener('read', (e) => { const d = JSON.parse(e.data); S.unread = d.unread; if (d.cleared) S.items = []; else S.items.forEach((x) => { if (d.ids === 'all' || (Array.isArray(d.ids) && d.ids.includes(x.id))) x.read = true; }); paint(); });
    es.addEventListener('badges', (e) => { S.badges = JSON.parse(e.data) || {}; paintBadges(); fire({ type: 'badges', badges: S.badges }); });
    es.onerror = () => {
      // сессия кончилась или сервер перезапускается: браузер переподключится сам; если поток закрыт — через паузу
      if (es.readyState === 2) { S.es = null; setTimeout(connect, Math.min(30000, 2000 * ++S.retry)); }
    };
  }
  function disconnect() { if (S.es) { S.es.close(); S.es = null; } }
  async function load() {
    try {
      const r = await api.get('notify');
      S.items = r.items; S.unread = r.unread; S.badges = r.badges || {}; S.prefs = r.prefs; S.push = r.push; S.loaded = true;
      paint();
    } catch { /* без уведомлений жить можно */ }
  }

  /* ---------- пришло новое ---------- */
  function arrive(n) {
    if (n.id) { S.items.unshift(n); S.items = S.items.slice(0, 200); }
    if (n.unread != null) S.unread = n.unread;
    paint();
    fire({ type: 'n', n });
    const visible = !document.hidden;
    if (visible) { if (!S.panel) toast(n); if (!n.silent) chime(n.level); }
    else if (!pushOn()) systemNote(n);
  }
  /** уведомление, которое рождается в браузере (ИИ ответил, пока вкладка была скрыта) */
  W.notifyLocal = (n) => {
    const p = S.prefs && S.prefs.mods[n.mod || 'system'];
    if (p && !p.app) return;
    if (document.hidden) systemNote(n); else toast(n);
  };
  const pushOn = () => !!(S.push && S.push.here);
  async function systemNote(n) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      const opts = { body: n.body || '', icon: '/icons/icon-192.png', tag: n.tag || (n.mod + ':' + (n.id || Date.now())), silent: !!n.silent, data: { url: n.url || '#/', id: n.id || 0 } };
      if (reg) await reg.showNotification(n.title, opts);
      else { const x = new Notification(n.title, opts); x.onclick = () => { focus(); open(n); x.close(); }; }
    } catch { /* */ }
  }
  function open(n) {
    if (n.id && !n.read) markRead([n.id]);
    if (n.url) W.go(n.url);
  }
  function markRead(ids) {
    S.items.forEach((x) => { if (!ids || ids.includes(x.id)) x.read = true; });
    S.unread = ids ? Math.max(0, S.unread - ids.length) : 0;
    paint();
    api.post('notify/read', ids ? { ids } : {}).then((r) => { S.unread = r.unread; paint(); }).catch(() => {});
  }

  /* ---------- всплывающие карточки ---------- */
  let stack = null;
  function toast(n) {
    if (!stack || !stack.isConnected) { stack = h('div.nf-stack', { 'aria-live': 'polite' }); document.body.append(stack); }
    const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 250); };
    const el = h('div.nf-card' + (LV[n.level] ? '.' + LV[n.level] : ''), { role: 'status', onclick: (e) => { if (e.target.closest('.nf-x')) return; open(n); close(); } },
      h('div.nf-ic', icon(modIcon(n.mod))),
      h('div.nf-main', h('div.nf-top', h('span.nf-src', (MODS[n.mod] || MODS.system)[0]), h('span.nf-time', 'сейчас')), h('b.nf-title', n.title), n.body ? h('span.nf-body', n.body) : null),
      h('button.nf-x', { type: 'button', 'aria-label': 'Закрыть', onclick: close }, icon('x')),
      h('i.nf-life'));
    stack.prepend(el);
    while (stack.children.length > 4) stack.lastChild.remove();
    let t = setTimeout(close, n.level === 'crit' ? 15000 : 7000);
    el.onmouseenter = () => { clearTimeout(t); el.classList.add('hold'); };
    el.onmouseleave = () => { el.classList.remove('hold'); t = setTimeout(close, 3000); };
  }
  /** тихий двойной «дзынь»; тревога — чуть ниже и настойчивее */
  let actx = null;
  function chime(level) {
    if (S.prefs && S.prefs.sound === false) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const notes = level === 'crit' ? [[660, 0], [520, 0.14], [660, 0.28]] : [[880, 0], [1320, 0.11]];
      for (const [f, at] of notes) {
        const o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + at;
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.07, t0 + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
        o.connect(g).connect(actx.destination); o.start(t0); o.stop(t0 + 0.4);
      }
    } catch { /* звук не обязателен */ }
  }

  /* ---------- колокольчик и лента ---------- */
  const bells = new Set();
  W.bellButton = (cls = '') => {
    const b = h('button.icon-btn.nf-bell' + cls, { type: 'button', 'aria-label': 'Уведомления', title: 'Уведомления', onclick: () => togglePanel(b) }, icon('bell'), h('span.nf-dot'));
    bells.add(b); paintBell(b);
    return b;
  };
  function paintBell(b) {
    const d = b.querySelector('.nf-dot');
    d.textContent = S.unread > 99 ? '99+' : S.unread || '';
    b.classList.toggle('has', S.unread > 0);
    b.setAttribute('aria-label', S.unread ? 'Уведомления: непрочитанных ' + S.unread : 'Уведомления');
  }
  let filter = 'all';
  function togglePanel(anchor) {
    if (S.panel) { closePanel(); return; }
    const list = h('div.nf-list');
    const tabs = h('div.seg.nf-seg', [['all', 'Все'], ['unread', 'Непрочитанные']].map(([k, l]) => h('button' + (filter === k ? '.on' : ''), { type: 'button', onclick: () => { filter = k; tabs.querySelectorAll('button').forEach((x, i) => x.classList.toggle('on', i === (k === 'all' ? 0 : 1))); paintList(); } }, l)));
    const panel = h('div.nf-panel.glass', { role: 'dialog', 'aria-label': 'Уведомления' },
      h('div.nf-head', h('b', 'Уведомления'), h('div.spacer'),
        h('button.btn.sm.ghost', { type: 'button', title: 'Прочитать всё', onclick: () => markRead(null) }, icon('check'), h('span.nf-hide-s', 'Прочитать всё')),
        h('a.icon-btn.sm', { href: '#/settings/notify', 'aria-label': 'Настройки уведомлений', onclick: () => closePanel() }, icon('settings'))),
      tabs, list);
    S.panel = { el: panel, list, anchor };
    if (stack) stack.replaceChildren(); // карточки не должны лежать поверх ленты
    document.body.append(panel);
    place();
    paintList();
    if (!S.loaded) load().then(paintList);
    // открывают по click — его pointerdown уже прошёл, так что слушаем сразу
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', esc, true);
    addEventListener('resize', place);
  }
  function place() {
    if (!S.panel) return;
    const p = S.panel.el, r = S.panel.anchor.getBoundingClientRect();
    if (innerWidth < 640) { p.classList.add('m'); p.style.top = ''; p.style.right = ''; return; }
    p.classList.remove('m');
    // колокольчик внизу (панель задач рабочего стола) — ленту открываем вверх
    if (r.top > innerHeight / 2) { p.style.top = ''; p.style.bottom = Math.round(innerHeight - r.top + 8) + 'px'; } else { p.style.bottom = ''; p.style.top = Math.round(r.bottom + 8) + 'px'; }
    p.style.right = Math.max(12, Math.round(innerWidth - r.right - 6)) + 'px';
  }
  const outside = (e) => { if (S.panel && !S.panel.el.contains(e.target) && !S.panel.anchor.contains(e.target)) closePanel(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePanel(); } };
  function closePanel() {
    if (!S.panel) return;
    S.panel.el.remove(); S.panel = null;
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc, true); removeEventListener('resize', place);
  }
  function dayOf(ts) {
    const d = new Date(ts), t = new Date(); t.setHours(0, 0, 0, 0);
    const diff = Math.round((t - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    return diff <= 0 ? 'Сегодня' : diff === 1 ? 'Вчера' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }
  function paintList() {
    if (!S.panel) return;
    const items = S.items.filter((x) => filter === 'all' || !x.read);
    if (!items.length) {
      S.panel.list.replaceChildren(h('div.nf-empty', h('div.nf-empty-ic', icon('bell')), h('b', filter === 'all' ? 'Пока тихо' : 'Всё прочитано'),
        h('span', 'Здесь появятся новые письма, напоминания, тревоги сервера и входы в аккаунт.')));
      return;
    }
    const out = []; let day = '';
    for (const n of items) {
      const d = dayOf(n.created);
      if (d !== day) { out.push(h('div.nf-day', d)); day = d; }
      out.push(h('button.nf-item' + (n.read ? '' : '.new') + (LV[n.level] ? '.' + LV[n.level] : ''), { type: 'button', onclick: () => { closePanel(); open(n); } },
        h('div.nf-ic', icon(modIcon(n.mod))),
        h('div.nf-main', h('div.nf-top', h('b.nf-title', n.title), h('span.nf-time', ago(n.created))), n.body ? h('span.nf-body', n.body) : null),
        n.read ? null : h('i.nf-unread')));
    }
    S.panel.list.replaceChildren(...out);
  }

  /* ---------- счётчики: колокольчик, разделы, заголовок, иконка ---------- */
  function paint() { bells.forEach((b) => (b.isConnected ? paintBell(b) : bells.delete(b))); paintBadges(); paintList(); paintTitle(); }
  function paintBadges() {
    for (const [mod, n] of Object.entries(MODS).map(([m]) => [m, S.badges[m] || 0]).concat(Object.entries(S.badges).filter(([m]) => !MODS[m]))) {
      if (mod === 'monitor' && W.refreshMonitorBadge) continue; // у мониторинга свой счётчик
      document.querySelectorAll('.nav-item[data-id="' + mod + '"], .tab[data-id="' + mod + '"]').forEach((a) => {
        let c = a.querySelector('.cnt');
        if (!n) { if (c) c.remove(); return; }
        if (!c) { c = h('span.cnt'); a.appendChild(c); }
        c.textContent = n > 99 ? '99+' : n;
      });
    }
    // «Ещё» на телефоне: есть что-то в спрятанных разделах — точка
    const hidden = Object.entries(S.badges).some(([m, n]) => n && !document.querySelector('.tabbar .tab[data-id="' + m + '"]'));
    document.querySelectorAll('.tabbar .tab[data-id="more"]').forEach((a) => a.classList.toggle('has-dot', hidden || S.unread > 0));
  }
  let baseIcon = null, lastIcon = -1;
  function paintTitle() {
    const n = S.unread;
    const t = document.title.replace(/^\(\d+\+?\)\s/, '');
    const want = n ? '(' + (n > 99 ? '99+' : n) + ') ' + t : t;
    if (document.title !== want) document.title = want;
    if (navigator.setAppBadge) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
    if (n === lastIcon) return;
    lastIcon = n;
    const link = document.querySelector('link[rel="icon"]');
    if (!link) return;
    if (!baseIcon) baseIcon = link.getAttribute('href');
    if (!n) { link.setAttribute('href', baseIcon); link.setAttribute('type', 'image/svg+xml'); return; }
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, 64, 64);
      x.beginPath(); x.arc(46, 18, 17, 0, Math.PI * 2); x.fillStyle = '#ef4444'; x.fill();
      x.lineWidth = 4; x.strokeStyle = '#0a0a0a'; x.stroke();
      x.fillStyle = '#fff'; x.font = 'bold 22px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillText(n > 9 ? '9+' : String(n), 46, 19);
      link.setAttribute('type', 'image/png'); link.setAttribute('href', c.toDataURL('image/png'));
    };
    img.src = baseIcon;
  }
  // приложение меняет заголовок при каждом переходе — возвращаем «(3)» спереди
  new MutationObserver(() => { if (S.unread && !/^\(\d+\+?\)\s/.test(document.title)) paintTitle(); })
    .observe(document.querySelector('title') || document.head, { childList: true, subtree: true, characterData: true });

  /* ---------- пуш на это устройство ---------- */
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  async function swReg() {
    if (!('serviceWorker' in navigator)) return null;
    try { return await navigator.serviceWorker.register('/sw.js'); } catch { return null; }
  }
  async function pushState() {
    const st = { supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, permission: window.Notification ? Notification.permission : 'unsupported', here: false, endpoint: null };
    if (!st.supported) return st;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub && S.push && S.push.devices.some((d) => d.endpoint === sub.endpoint)) { st.here = true; st.endpoint = sub.endpoint; }
    S.push = { ...(S.push || {}), here: st.here };
    return st;
  }
  async function enablePush() {
    if (!('Notification' in window)) throw new Error('Этот браузер не умеет уведомления');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Уведомления запрещены в настройках браузера для этого сайта — разреши их там (значок замка в адресной строке)' : 'Разрешение не дано');
    const reg = await swReg();
    if (!reg || !('PushManager' in window)) return { local: true }; // пуша нет — будут хотя бы системные уведомления, пока вкладка открыта
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(S.push.key) });
    const r = await api.post('notify/push', { subscription: sub.toJSON() });
    S.push.devices = r.devices; S.push.here = true;
    return { local: false };
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) { const r = await api.post('notify/push/remove', { endpoint: sub.endpoint }); S.push.devices = r.devices; await sub.unsubscribe().catch(() => {}); }
    S.push.here = false;
  }

  /* ---------- настройки → «Уведомления» ---------- */
  W.notifySettings = function () {
    const wrap = h('div.nf-set', h('p.muted.small', 'Загружаю…'));
    async function paintSet() {
      await load();
      const st = await pushState();
      const p = S.prefs;
      const save = async (b) => { try { S.prefs = (await api.put('notify/prefs', b)).prefs; } catch (e) { W.toast(e.message, 'bad'); } };
      // это устройство
      const iOS = /iPhone|iPad/.test(navigator.userAgent) && !window.navigator.standalone && !matchMedia('(display-mode: standalone)').matches;
      const here = h('div.s-card.glass',
        h('h3', icon('bell'), 'Это устройство'),
        h('div.nf-dev-state', h('div.li-ic' + (st.here ? '.ok' : ''), icon(st.here ? 'check' : 'bell')),
          h('div.grow', h('b', st.here ? 'Пуш включён' : st.permission === 'denied' ? 'Уведомления запрещены в браузере' : 'Пуш выключен'),
            h('span', st.here ? 'Уведомления придут, даже когда Workspace закрыт.' : !st.supported ? (iOS ? 'На iPhone пуш работает, если добавить Workspace на экран «Домой»: «Поделиться» → «На экран Домой», и открыть оттуда.' : 'Этот браузер не умеет пуш — уведомления будут, пока вкладка открыта.')
              : st.permission === 'denied' ? 'Разреши уведомления для этого сайта: значок замка в адресной строке → Уведомления → Разрешить.' : 'Включи — и новые письма, напоминания и тревоги придут даже при закрытой вкладке.')),
          st.supported ? h('button.btn' + (st.here ? '' : '.primary'), { type: 'button', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try { if (st.here) { await disablePush(); W.toast('Пуш на этом устройстве выключен'); } else { const r = await enablePush(); W.toast(r.local ? 'Системные уведомления включены' : 'Пуш включён 🔔', 'ok'); } }
            catch (er) { W.toast(er.message, 'bad'); }
            paintSet();
          } }, icon(st.here ? 'x' : 'bell'), st.here ? 'Выключить' : 'Включить') : null),
        h('div.row.nf-row', h('button.btn.sm', { type: 'button', onclick: async () => { try { await api.post('notify/test'); } catch (e) { W.toast(e.message, 'bad'); } } }, icon('send'), 'Прислать тестовое'),
          h('label.nf-sound', h('span.switch', h('input', { type: 'checkbox', checked: p.sound !== false, onchange: (e) => save({ sound: e.target.checked }) }), h('i')), h('span', 'Звук, когда вкладка открыта'))));
      // разделы
      const rows = Object.entries(MODS).map(([m, [label, , hint]]) => {
        const sw = (kind) => h('span.switch', h('input', { type: 'checkbox', 'aria-label': label + ': ' + (kind === 'app' ? 'в Workspace' : 'пуш'), checked: p.mods[m] ? p.mods[m][kind] : true, onchange: (e) => save({ mods: { [m]: { [kind]: e.target.checked } } }) }), h('i'));
        return h('div.nf-kind', h('div.li-ic', icon(modIcon(m))), h('div.grow', h('b', label), h('span', hint)), h('div.nf-mod-sw', h('label', sw('app'), h('span', 'Здесь')), h('label', sw('push'), h('span', 'Пуш'))));
      });
      const mods = h('div.s-card.glass', h('h3', icon('grid'), 'Что присылать'), h('p', '«Здесь» — колокольчик и всплывающие карточки в Workspace. «Пуш» — системные уведомления на устройствах. Telegram настраивается отдельно.'), h('div.nf-mods', rows));
      // устройства
      const devs = (S.push && S.push.devices) || [];
      const devCard = h('div.s-card.glass', h('h3', icon('phone'), 'Устройства с пушем'),
        devs.length ? h('div.nf-devs', devs.map((d) => h('div.li', h('div.li-ic', icon(/iPhone|Android/.test(d.name) ? 'phone' : 'monitor')),
          h('div.li-main', h('b', d.name + (st.endpoint === d.endpoint ? ' · это устройство' : '')), h('span', 'с ' + new Date(d.created).toLocaleDateString('ru-RU') + (d.lastOk ? ' · последний пуш ' + ago(d.lastOk) : ''))),
          h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Отключить ' + d.name, onclick: async () => { try { S.push.devices = (await api.post('notify/push/remove', { id: d.id })).devices; paintSet(); } catch (e) { W.toast(e.message, 'bad'); } } }, icon('trash')))))
          : h('p.muted.small', 'Пока ни одного. Открой Workspace на телефоне и нажми «Включить» выше.'));
      wrap.replaceChildren(here, mods, devCard);
    }
    paintSet();
    return [wrap];
  };

  /* ---------- запуск ---------- */
  W.notifyStart = () => {
    connect(); load(); swReg();
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'ws:open') { if (e.data.id) markRead([e.data.id]); W.go(e.data.url); } });
  };
  W.notifyStop = () => { disconnect(); S.items = []; S.unread = 0; S.badges = {}; S.loaded = false; paint(); closePanel(); };
  W.notifyState = S;
})();
