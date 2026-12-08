/* Workspace — Пароли: хранилище с шифрованием в браузере, 2FA-коды, генератор, здоровье паролей */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  const vc = W.vc;
  W.modViews = W.modViews || {};

  /* ---------- типы записей ---------- */
  const TYPES = {
    login: { title: 'Логин', many: 'Логины', icon: 'globe', text: 'Сайт или приложение: логин, пароль, 2FA',
      fields: [['user', 'Логин или почта', 'text', 'me@example.com'], ['pass', 'Пароль', 'secret'], ['urls', 'Сайт', 'urls', 'https://…'], ['totp', 'Ключ 2FA (TOTP)', 'totp', 'секрет или otpauth://…']] },
    card: { title: 'Карта', many: 'Карты', icon: 'layers', text: 'Банковская карта: номер, срок, CVV, PIN',
      fields: [['holder', 'Владелец', 'text', 'IVAN IVANOV'], ['number', 'Номер карты', 'card', '0000 0000 0000 0000'], ['exp', 'Срок', 'text', 'ММ/ГГ'], ['cvv', 'CVV', 'secret'], ['pin', 'PIN', 'secret']] },
    note: { title: 'Заметка', many: 'Заметки', icon: 'note', text: 'Защищённый текст: коды восстановления, ответы…', fields: [] },
    ssh: { title: 'SSH-ключ', many: 'SSH', icon: 'terminal', text: 'Ключи и доступы к серверам',
      fields: [['host', 'Сервер', 'text', 'root@1.2.3.4:22'], ['privkey', 'Закрытый ключ', 'multisecret', '-----BEGIN OPENSSH PRIVATE KEY-----'], ['pubkey', 'Открытый ключ', 'multi', 'ssh-ed25519 AAAA…'], ['passphrase', 'Пароль ключа', 'secret']] },
    secret: { title: 'Секрет', many: 'Секреты', icon: 'code', text: 'API-ключи, токены, .env проекта',
      fields: [['value', 'Секрет или .env', 'multisecret', 'API_KEY=…']] },
  };
  const TABS = [['all', 'Все', 'key'], ['fav', 'Избранное', 'sparkles'], ['health', 'Здоровье', 'shieldCheck'], ['gen', 'Генератор', 'zap'], ['trash', 'Корзина', 'trash']];
  const LOCK_OPTS = [[5, '5 минут'], [15, '15 минут'], [30, '30 минут'], [60, '1 час'], [240, '4 часа'], [0, 'Только при перезагрузке']];

  /* ---------- состояние: ключ и расшифрованные записи живут только в памяти вкладки ---------- */
  const V = { loaded: false, meta: null, key: null, items: new Map(), trashDays: 30, lastActive: Date.now(), pwned: new Map() };
  W.vault = V;
  const isOpen = () => !!V.key;
  const lockMinutes = () => { const v = localStorage.getItem('ws:vaultLock'); return v == null ? 15 : +v; };
  const alive = () => [...V.items.values()].filter((it) => !it.deleted && it.d);

  function lock(quiet) {
    if (!V.key) return;
    V.key = null; V.items.clear(); V.pwned.clear();
    if (!quiet) W.toast('Хранилище заблокировано', 'ok');
    if (!quiet && /^#\/m\/vault/.test(location.hash)) W.go(location.hash.split('?')[0], true);
  }
  W.vaultLock = lock;
  ['pointerdown', 'keydown'].forEach((e) => addEventListener(e, () => { V.lastActive = Date.now(); }, { passive: true, capture: true }));
  setInterval(() => { const m = lockMinutes(); if (V.key && m && Date.now() - V.lastActive > m * 60e3) lock(); }, 10e3);

  async function decryptRow(r) {
    let d = null;
    try { d = await vc.dec(V.key, r.id, r.data); } catch { d = null; }
    return { id: r.id, rev: r.rev, created: r.created, updated: r.updated, deleted: r.deleted, d };
  }
  async function loadAll() {
    const res = await api.get('vault');
    V.meta = res.meta; V.trashDays = res.trashDays; V.loaded = true;
    if (!V.meta) { V.key = null; V.items.clear(); return res; }
    if (V.key) {
      const list = await Promise.all(res.items.map(decryptRow));
      V.items = new Map(list.map((x) => [x.id, x]));
    }
    return res;
  }
  async function saveItem(it, d) {
    d.updatedAt = Date.now();
    let res;
    try {
      if (!it) { const id = vc.newId(); d.createdAt = d.updatedAt; res = await api.post('vault/items', { id, data: await vc.enc(V.key, id, d) }); }
      else res = await api.put('vault/items/' + it.id, { rev: it.rev, data: await vc.enc(V.key, it.id, d) });
    } catch (e) {
      if (e.code === 'conflict') { await loadAll(); }
      throw e;
    }
    const x = { ...res.item, d };
    delete x.data;
    V.items.set(x.id, x);
    return x;
  }

  /* ---------- буфер обмена: очищаем через 30 с ---------- */
  let clipTimer = null;
  async function copySecret(text, what) {
    try { await navigator.clipboard.writeText(text); } catch { W.toast('Не получилось скопировать', 'bad'); return; }
    W.toast((what || 'Скопировано') + ' · буфер очистится через 30\u00a0с', 'ok');
    clearTimeout(clipTimer);
    clipTimer = setTimeout(() => { if (document.hasFocus()) navigator.clipboard.writeText('').catch(() => {}); }, 30e3);
  }
  W.vaultCopy = copySecret;

  /* ---------- для других разделов (SFTP): открыть хранилище и взять запись ---------- */
  W.vaultEnsure = async function () {
    if (!V.loaded || (V.key && !V.items.size)) { try { await loadAll(); } catch (e) { W.toast(e.message, 'bad'); return false; } }
    if (!V.meta) { W.toast('Хранилище паролей ещё не создано — открой раздел «Пароли»', 'bad'); return false; }
    if (V.key) { V.lastActive = Date.now(); return true; }
    return new Promise((resolve) => {
      let ok = false;
      const pw = W.passwordInput({ placeholder: 'мастер-пароль', autocomplete: 'current-password' });
      const s = W.sheet({ title: 'Открыть хранилище паролей', body: [h('p.muted', 'Пароль или ключ возьмётся из хранилища. Мастер-пароль проверяется у тебя в браузере.'), pw], onClose: () => resolve(ok),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Открыть', kind: 'primary', icon: 'unlock', onClick: async (close) => {
          const res = await vc.unlock(V.meta, pw.input.value);
          if (!res) { W.toast('Мастер-пароль не подходит', 'bad'); api.post('vault/event', { kind: 'unlock-fail' }).catch(() => {}); pw.input.select(); return; }
          V.key = res.key; V.lastActive = Date.now();
          try { await loadAll(); } catch (e) { W.toast(e.message, 'bad'); }
          ok = true; close();
        } }] });
      pw.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
    });
  };
  /** расшифрованные записи (только пока хранилище открыто) */
  W.vaultEntries = (types) => (V.key ? alive().filter((it) => !types || types.includes(it.d.type)).map((it) => ({ id: it.id, d: it.d })) : []);

  /* ---------- мелочи ---------- */
  function hostOf(u) { try { return new URL(/^[a-z][\w+.-]*:\/\//i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, ''); } catch { return ''; } }
  const safeUrl = (u) => { try { const x = new URL(/^[a-z][\w+.-]*:\/\//i.test(u) ? u : 'https://' + u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
  function hue(s) { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 360; }
  function avatar(d, big) {
    const t = TYPES[d.type] || TYPES.login;
    const name = (d.type === 'login' && d.urls && d.urls[0] ? hostOf(d.urls[0]) : '') || d.name || '?';
    const hh = hue(name);
    const el = h('span.v-av' + (big ? '.big' : ''), { style: { '--h': hh } });
    if (d.type === 'login') el.textContent = name.replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 1).toUpperCase() || '?';
    else el.append(icon(t.icon));
    return el;
  }
  const cardMask = (n) => { const s = String(n || '').replace(/\D/g, ''); return s.length > 4 ? '•••• ' + s.slice(-4) : s; };
  function subtitle(d) {
    if (d.type === 'login') return d.user || (d.urls && d.urls[0] ? hostOf(d.urls[0]) : '');
    if (d.type === 'card') return [cardMask(d.number), d.exp].filter(Boolean).join(' · ');
    if (d.type === 'ssh') return d.host || (d.pubkey ? d.pubkey.split(/\s+/)[0] : '');
    if (d.type === 'secret') return (d.value || '').split('\n').length + ' ' + W.plural((d.value || '').split('\n').length, ['строка', 'строки', 'строк']);
    return (d.notes || '').split('\n')[0].slice(0, 80);
  }
  const haystack = (d) => [d.name, d.user, d.host, d.holder, (d.urls || []).join(' '), (d.tags || []).join(' '), d.type === 'note' ? d.notes : ''].join(' ').toLowerCase();
  function strengthBar(pw) {
    const s = vc.strength(pw);
    const colors = ['var(--bad)', 'var(--bad)', 'var(--warn)', 'var(--ok)', 'var(--ok)'];
    return h('div.v-str', h('div.v-str-bar', [0, 1, 2, 3].map((i) => h('i', { style: { background: i < Math.max(1, s.score) ? colors[s.score] : null } }))),
      h('span', { style: { color: colors[s.score] } }, s.label), h('span.faint', '≈ ' + s.bits + ' бит'), s.warn ? h('span.faint', '· ' + s.warn) : null);
  }
  const ringSvg = (left, period) => {
    const p = left / period, r = 9, c = 2 * Math.PI * r;
    const el = h('span.v-ring' + (left <= 5 ? '.soon' : ''));
    el.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="' + r + '" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="2.5"/><circle cx="12" cy="12" r="' + r + '" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="' + (c * p).toFixed(2) + ' ' + c.toFixed(2) + '" transform="rotate(-90 12 12)"/></svg><b>' + left + '</b>';
    return el;
  };
  const fmtCode = (c) => (c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c.length === 8 ? c.slice(0, 4) + ' ' + c.slice(4) : c);

  /* ============================================================
   * Вид
   * ============================================================ */
  W.modViews.vault = function (tab) {
    tab = TABS.some((t) => t[0] === tab) ? tab : 'all';
    const page = h('div.page.v-page');
    const timers = [];
    const view = { el: page, title: 'Пароли', destroy: () => timers.forEach(clearInterval) };
    const body = h('div');
    page.append(body);
    body.append(h('div.v-loading', h('span.spin'), 'Загружаю хранилище…'));
    (V.loaded && V.key ? Promise.resolve() : loadAll()).then(() => {
      W.clear(body);
      if (!V.meta) return body.append(createScreen());
      if (!V.key) return body.append(unlockScreen());
      body.append(openView(tab, timers));
    }).catch((e) => { W.clear(body).append(h('div.error-box', e.message)); });
    return view;
  };

  /* ---------- создание хранилища ---------- */
  function createScreen() {
    const pw = W.passwordInput({ placeholder: 'минимум 10 символов', autocomplete: 'new-password' });
    const pw2 = W.passwordInput({ placeholder: 'ещё раз', autocomplete: 'new-password' });
    const meter = h('div');
    const agree = h('input', { type: 'checkbox' });
    const btn = h('button.btn.primary.block.lg', { type: 'submit' }, icon('lock'), 'Создать хранилище');
    pw.input.addEventListener('input', () => meter.replaceChildren(pw.input.value ? strengthBar(pw.input.value) : ''));
    const gen = () => { const p = vc.genPhrase({ words: 5 }).value; pw.input.value = pw2.input.value = p; pw.input.type = pw2.input.type = 'text'; pw.input.dispatchEvent(new Event('input')); };
    const form = h('form.v-lock-card.glass', {
      onsubmit: async (e) => {
        e.preventDefault();
        const p = pw.input.value;
        if (p.length < 10) return W.toast('Мастер-пароль — минимум 10 символов', 'bad');
        if (vc.strength(p).score < 2) return W.toast('Слишком простой — добавь слов или возьми фразу', 'bad');
        if (p !== pw2.input.value) return W.toast('Пароли не совпадают', 'bad');
        if (!agree.checked) return W.toast('Подтверди, что запомнил мастер-пароль', 'bad');
        btn.disabled = true; btn.lastChild.textContent = 'Шифрую…';
        try {
          const made = await vc.create(p);
          const res = await api.post('vault/setup', made.setup);
          V.meta = res.meta; V.key = made.key; V.items.clear(); V.lastActive = Date.now();
          W.toast('Хранилище создано 🔐', 'ok');
          W.go('#/m/vault');
        } catch (err) { W.toast(err.message, 'bad'); btn.disabled = false; btn.lastChild.textContent = 'Создать хранилище'; }
      },
    },
    h('div.v-lock-ic', icon('key')),
    h('h2', 'Новое хранилище паролей'),
    h('p.muted', 'Придумай мастер-пароль. Им шифруется всё прямо в браузере — на сервер уходит только шифротекст.'),
    h('label.field', h('span', 'Мастер-пароль'), pw), meter,
    h('label.field', h('span', 'Повтори'), pw2),
    h('button.btn.ghost.sm', { type: 'button', onclick: gen, style: { justifySelf: 'start' } }, icon('sparkles'), 'Придумай за меня фразу'),
    h('div.v-warn', icon('alert'), h('div', h('b', 'Восстановить мастер-пароль нельзя.'), ' Ни сервер, ни бот, ни я его не знаем. Если забудешь — останется только сбросить хранилище со всеми записями.')),
    h('label.v-check', agree, h('span', 'Я запомнил мастер-пароль (или записал в надёжное место)')),
    btn);
    return h('div.v-center', form);
  }

  /* ---------- разблокировка ---------- */
  function unlockScreen() {
    const pw = W.passwordInput({ placeholder: 'мастер-пароль', autocomplete: 'current-password' });
    const btn = h('button.btn.primary.block.lg', { type: 'submit' }, icon('unlock'), 'Открыть');
    const card = h('form.v-lock-card.glass', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!pw.input.value) return;
        btn.disabled = true; btn.lastChild.textContent = 'Проверяю…';
        const res = await vc.unlock(V.meta, pw.input.value);
        if (!res) {
          btn.disabled = false; btn.lastChild.textContent = 'Открыть';
          card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
          W.toast('Мастер-пароль не подходит', 'bad');
          api.post('vault/event', { kind: 'unlock-fail' }).catch(() => {});
          pw.input.select();
          return;
        }
        V.key = res.key; V.lastActive = Date.now();
        try { await loadAll(); } catch (err) { W.toast(err.message, 'bad'); }
        W.go(location.hash);
      },
    },
    h('div.v-lock-ic', icon('lock')),
    h('h2', 'Хранилище заблокировано'),
    h('p.muted', 'Ключ проверяется у тебя в браузере — сервер мастер-пароль не видит.'),
    pw, btn,
    h('button.btn.ghost.sm', { type: 'button', onclick: resetSheet, style: { justifySelf: 'center' } }, 'Забыл мастер-пароль?'));
    setTimeout(() => pw.input.focus(), 80);
    return h('div.v-center', card);
  }

  /* ---------- открытое хранилище ---------- */
  function openView(tab, timers) {
    const wrap = h('div');
    const n = alive().length;
    const addBtn = h('button.btn.primary', { type: 'button', onclick: (e) => W.isPhone() ? editItem(null, 'login') : W.menu(e.currentTarget, Object.entries(TYPES).map(([k, t]) => ({ icon: t.icon, label: t.title, onClick: () => editItem(null, k) }))) }, icon('plus'), 'Добавить');
    wrap.append(h('div.hero',
      h('div', h('h2', 'Пароли'), h('p', n ? n + ' ' + W.plural(n, ['запись', 'записи', 'записей']) + ' · шифруются в браузере' : 'Шифруются в браузере, сервер видит только шифротекст')),
      h('div.spacer'),
      h('div.row',
        h('button.icon-btn', { type: 'button', 'aria-label': 'Настройки хранилища', title: 'Настройки хранилища', onclick: (e) => settingsMenu(e.currentTarget) }, icon('settings')),
        h('button.btn', { type: 'button', onclick: () => lock() }, icon('lock'), h('span.hide-phone', 'Заблокировать')),
        addBtn)));
    const trashN = [...V.items.values()].filter((it) => it.deleted).length;
    wrap.append(h('div.toolbar', h('nav.seg', { 'aria-label': 'Разделы паролей' }, TABS.map(([id, t, ic]) =>
      h('a' + (id === tab ? '.on' : ''), { href: '#/m/vault/' + id }, icon(ic), t, id === 'trash' && trashN ? h('span.count.soft', trashN) : null)))));
    const content = h('div');
    wrap.append(content);
    const tick = []; // функции раз в секунду (TOTP)
    timers.push(setInterval(() => tick.forEach((f) => f()), 1000));
    if (tab === 'gen') content.append(generatorPanel());
    else if (tab === 'health') content.append(healthPanel(tick));
    else if (tab === 'trash') content.append(trashPanel());
    else content.append(listPanel(tab, tick));
    return wrap;
  }

  /* ---------- список + карточка ---------- */
  function listPanel(tab, tick) {
    const wide = () => matchMedia('(min-width: 1100px)').matches;
    let q = '', type = localStorage.getItem('ws:vaultType') || '', sort = localStorage.getItem('ws:vaultSort') || 'name';
    let selected = W.query().get('id');
    const search = h('input.input.v-search', { type: 'search', placeholder: W.isPhone() ? 'Поиск по записям' : 'Поиск: название, логин, сайт, тег…', 'aria-label': 'Поиск', autocomplete: 'off', spellcheck: 'false' });
    const types = h('div.chips.v-types', [['', 'Все типы']].concat(Object.entries(TYPES).map(([k, t]) => [k, t.many])).map(([k, t]) =>
      h('button.chip' + (k === type ? '.on' : ''), { type: 'button', dataset: { k }, onclick: () => { type = k; localStorage.setItem('ws:vaultType', k); types.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.k === k)); draw(); } }, t)));
    const sortSel = h('select.input.sm.v-sort', { 'aria-label': 'Сортировка', onchange: (e) => { sort = e.target.value; localStorage.setItem('ws:vaultSort', sort); draw(); } },
      h('option', { value: 'name' }, 'А → Я'), h('option', { value: 'recent' }, 'Недавние'));
    sortSel.value = sort;
    const list = h('div.v-list.glass');
    const detail = h('div.v-detail.glass');
    const split = h('div.v-split', list, detail);
    search.addEventListener('input', W.debounce(() => { q = search.value.trim().toLowerCase(); draw(); }, 80));
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const first = list.querySelector('.v-row'); if (first) first.click(); }
      if (e.key === 'Escape') { search.value = ''; q = ''; draw(); }
    });

    function items() {
      let l = alive();
      if (tab === 'fav') l = l.filter((it) => it.d.fav);
      if (type) l = l.filter((it) => it.d.type === type);
      if (q) l = l.filter((it) => haystack(it.d).includes(q));
      l.sort(sort === 'recent' ? (a, b) => b.updated - a.updated : (a, b) => (b.d.fav ? 1 : 0) - (a.d.fav ? 1 : 0) || String(a.d.name).localeCompare(String(b.d.name), 'ru'));
      return l;
    }
    function select(id, open) {
      selected = id;
      history.replaceState(null, '', '#/m/vault/' + tab + (id ? '?id=' + id : ''));
      list.querySelectorAll('.v-row').forEach((r) => r.classList.toggle('on', r.dataset.id === id));
      const it = V.items.get(id);
      if (wide()) { detail.replaceChildren(it ? itemDetail(it, tick, redraw) : detailEmpty()); }
      else if (it && open) {
        const s = W.sheet({ title: (TYPES[it.d.type] || TYPES.login).title, body: itemDetail(it, tick, () => { s.close(); redraw(); }), wide: true, onClose: () => { selected = null; if (location.hash.includes('?id=' + id)) history.replaceState(null, '', '#/m/vault/' + tab); } });
      }
    }
    function detailEmpty() {
      return h('div.v-detail-empty', h('div.tile-ic', icon('key')), h('p', 'Выбери запись слева'), h('span.hint', h('kbd', 'Ctrl K'), ' — быстрый поиск и копирование отовсюду'));
    }
    function redraw() { draw(); if (wide()) select(V.items.has(selected) && !V.items.get(selected).deleted ? selected : null); }
    function draw() {
      const l = items();
      W.clear(list);
      if (!alive().length) {
        list.append(h('div.empty', h('div.tile-ic', icon('key')), h('h3', 'Пока пусто'), h('p', 'Добавь первую запись или перенеси пароли из браузера / Bitwarden.'),
          h('div.kinds.v-kinds', Object.entries(TYPES).map(([k, t]) => h('button.kind', { type: 'button', onclick: () => editItem(null, k) }, h('div.tile-ic', icon(t.icon)), h('b', t.title), h('span', t.text))),
            h('button.kind', { type: 'button', onclick: importSheet }, h('div.tile-ic', icon('upload')), h('b', 'Импорт'), h('span', 'CSV из Chrome/Firefox, Bitwarden JSON')))));
        return;
      }
      if (!l.length) { list.append(h('div.v-none', q ? 'Ничего не нашлось по «' + q + '»' : tab === 'fav' ? 'В избранном пусто — отметь записи звёздочкой' : 'Нет записей этого типа')); return; }
      l.forEach((it) => {
        const d = it.d;
        const quick = h('div.v-quick');
        if (d.type === 'login') {
          if (d.user) quick.append(h('button.icon-btn.sm', { type: 'button', title: 'Скопировать логин', 'aria-label': 'Скопировать логин', onclick: (e) => { e.stopPropagation(); W.copy(d.user, 'Логин скопирован'); } }, icon('user')));
          if (d.pass) quick.append(h('button.icon-btn.sm', { type: 'button', title: 'Скопировать пароль', 'aria-label': 'Скопировать пароль', onclick: (e) => { e.stopPropagation(); copySecret(d.pass, 'Пароль скопирован'); } }, icon('key')));
        }
        let otp = null;
        if (d.totp) {
          otp = h('button.v-otp-mini', { type: 'button', title: 'Скопировать код 2FA', onclick: async (e) => { e.stopPropagation(); const r = await vc.totp(d.totp); if (r) W.copy(r.code, 'Код 2FA скопирован'); } });
          const upd = async () => { const r = await vc.totp(d.totp); if (r) otp.replaceChildren(h('span', fmtCode(r.code)), ringSvg(r.left, r.period)); };
          upd(); tick.push(() => { if (otp.isConnected) upd(); });
        }
        list.append(h('div.v-row' + (it.id === selected ? '.on' : ''), { dataset: { id: it.id }, role: 'button', tabindex: '0', onclick: () => select(it.id, true), onkeydown: (e) => { if (e.key === 'Enter') select(it.id, true); } },
          avatar(d),
          h('div.v-row-main', h('b', d.fav ? h('span.v-star', '★') : null, d.name || 'Без названия'), h('span', subtitle(d) || TYPES[d.type].title)),
          otp, quick));
      });
    }
    draw();
    const bar = h('div.v-bar', search, sortSel);
    const el = h('div', bar, types, split);
    if (wide()) select(selected && V.items.has(selected) ? selected : null);
    else if (selected && V.items.has(selected)) setTimeout(() => select(selected, true), 0);
    if (!W.isPhone()) setTimeout(() => search.focus(), 60);
    return el;
  }

  /* ---------- карточка записи ---------- */
  function itemDetail(it, tick, onChange) {
    const d = it.d;
    const t = TYPES[d.type] || TYPES.login;
    const box = h('div.v-card');
    const fav = h('button.icon-btn' + (d.fav ? '.v-fav-on' : ''), { type: 'button', 'aria-label': 'Избранное', title: d.fav ? 'Убрать из избранного' : 'В избранное',
      onclick: async () => { try { await saveItem(it, { ...d, fav: !d.fav }); onChange(); } catch (e) { W.toast(e.message, 'bad'); } } }, h('span.v-star-ic', d.fav ? '★' : '☆'));
    box.append(h('div.v-card-head', avatar(d, true),
      h('div.grow', h('h3', d.name || 'Без названия'), h('div.row', { style: { gap: '6px', flexWrap: 'wrap' } }, h('span.badge', t.title), (d.tags || []).map((x) => h('span.badge.blue', '#' + x)))),
      fav,
      h('button.icon-btn', { type: 'button', 'aria-label': 'Изменить', title: 'Изменить', onclick: () => editItem(it, null, onChange) }, icon('edit')),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Ещё', onclick: (e) => W.menu(e.currentTarget, [
        { icon: 'copy', label: 'Сделать копию', onClick: async () => { try { await saveItem(null, { ...structuredClone(d), name: (d.name || '') + ' (копия)', history: [] }); W.toast('Копия создана', 'ok'); onChange(); } catch (e2) { W.toast(e2.message, 'bad'); } } },
        '-',
        { icon: 'trash', label: 'В корзину', danger: true, onClick: async () => { try { await api.del('vault/items/' + it.id); it.deleted = Date.now(); W.toast('Перенесено в корзину на ' + V.trashDays + ' дней', 'ok'); onChange(); } catch (e2) { W.toast(e2.message, 'bad'); } } },
      ]) }, icon('more'))));

    const rows = h('div.v-fields');
    box.append(rows);
    const row = (label, valueEl, actions, extra) => rows.append(h('div.v-field', h('div.v-field-l', label), h('div.v-field-v', valueEl, extra || null), h('div.v-field-a', actions)));
    const copyBtn = (v, what, secret) => h('button.icon-btn.sm', { type: 'button', title: 'Скопировать', 'aria-label': 'Скопировать ' + what, onclick: () => (secret ? copySecret(v, what + ' скопирован') : W.copy(v, what + ' скопирован')) }, icon('copy'));
    function secretRow(label, v, multi) {
      const shown = h('span.v-val.mono' + (multi ? '.multi' : ''));
      let on = false;
      const paint = () => { shown.textContent = on ? v : '•'.repeat(Math.min(16, Math.max(8, v.length))); shown.classList.toggle('masked', !on); };
      paint();
      const eye = h('button.icon-btn.sm', { type: 'button', title: 'Показать', 'aria-label': 'Показать', onclick: () => { on = !on; paint(); eye.replaceChildren(icon(on ? 'eyeOff' : 'eye')); } }, icon('eye'));
      row(label, shown, [eye, copyBtn(v, label, true)]);
      return shown;
    }
    t.fields.forEach(([k, label, kind]) => {
      const v = d[k];
      if (!v || (Array.isArray(v) && !v.length)) return;
      if (kind === 'text') row(label, h('span.v-val', v), copyBtn(v, label));
      else if (kind === 'multi') row(label, h('span.v-val.mono.multi', v), copyBtn(v, label));
      else if (kind === 'card') row(label, h('span.v-val.mono', String(v).replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 ')), copyBtn(String(v).replace(/\D/g, ''), 'Номер', true));
      else if (kind === 'secret' || kind === 'multisecret') {
        secretRow(label, v, kind === 'multisecret');
        if (k === 'pass') rows.lastChild.querySelector('.v-field-v').append(strengthBar(v), pwnedLine(v));
      } else if (kind === 'urls') v.forEach((u) => { const s = safeUrl(u); row(label, s ? h('a.v-val.v-link', { href: s, target: '_blank', rel: 'noopener noreferrer' }, hostOf(u) || u) : h('span.v-val', u), copyBtn(u, 'Адрес')); });
      else if (kind === 'totp') {
        const o = vc.parseTotp(v);
        if (!o) { row(label, h('span.v-val.faint', 'ключ не распознан')); return; }
        const code = h('span.v-otp');
        const ring = h('span');
        let cur = '';
        const upd = async () => { const r = await vc.totp(o); if (!r) return; cur = r.code; code.textContent = fmtCode(r.code); ring.replaceChildren(ringSvg(r.left, r.period)); };
        upd(); tick.push(() => { if (code.isConnected) upd(); });
        row('Код 2FA', h('div.row', { style: { gap: '10px' } }, code, ring), h('button.icon-btn.sm', { type: 'button', title: 'Скопировать код', 'aria-label': 'Скопировать код', onclick: () => W.copy(cur, 'Код 2FA скопирован') }, icon('copy')),
          o.issuer || o.account ? h('span.hint', [o.issuer, o.account].filter(Boolean).join(' · ')) : null);
      }
    });
    (d.fields || []).forEach((f) => { if (!f.v) return; if (f.secret) secretRow(f.k || 'Поле', f.v); else row(f.k || 'Поле', h('span.v-val', f.v), copyBtn(f.v, f.k || 'Значение')); });
    if (d.notes) row('Заметки', h('span.v-val.multi', d.notes), copyBtn(d.notes, 'Текст'));
    if (!rows.children.length) rows.append(h('div.v-none', 'Пустая запись — нажми «Изменить»'));

    if (d.history && d.history.length) {
      const hist = h('details.more.v-hist', h('summary', 'Прошлые пароли (' + d.history.length + ')'),
        h('div', d.history.slice().reverse().map((x) => h('div.v-hist-row', h('span.mono', '•'.repeat(10)), h('span.faint', 'до ' + new Date(x.ts).toLocaleDateString('ru-RU')),
          h('button.icon-btn.sm', { type: 'button', title: 'Скопировать', 'aria-label': 'Скопировать старый пароль', onclick: () => copySecret(x.v, 'Старый пароль скопирован') }, icon('copy'))))));
      box.append(hist);
    }
    box.append(h('div.v-meta', 'Изменено ' + W.ago(it.updated) + (d.passChanged && d.type === 'login' ? ' · пароль менялся ' + W.ago(d.passChanged) : '') + ' · создано ' + new Date(it.created).toLocaleDateString('ru-RU')));
    return box;
  }

  /* утечки по одной записи — по кнопке */
  function pwnedLine(pw) {
    const el = h('div.v-pwned');
    const known = V.pwned.get(pw);
    const paint = (n) => el.replaceChildren(n > 0 ? h('span.badge.bad', icon('alert'), 'Встречался в утечках ' + n.toLocaleString('ru-RU') + ' раз — смени') : h('span.badge.ok', icon('check'), 'В известных утечках не найден'));
    if (known != null) paint(known);
    else el.append(h('button.btn.ghost.sm', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; try { paint(await pwnedCount(pw)); } catch (err) { W.toast(err.message, 'bad'); e.currentTarget.disabled = false; } } }, icon('shield'), 'Проверить по базе утечек'));
    return el;
  }
  async function pwnedCount(pw) {
    if (V.pwned.has(pw)) return V.pwned.get(pw);
    const hash = await vc.sha1hex(pw);
    const { list } = await api.get('vault/pwned/' + hash.slice(0, 5));
    const line = list.split('\n').find((l) => l.startsWith(hash.slice(5) + ':'));
    const n = line ? +line.split(':')[1] : 0;
    V.pwned.set(pw, n);
    return n;
  }

  /* ---------- редактор ---------- */
  function editItem(it, type, onDone) {
    const d0 = it ? structuredClone(it.d) : { type, name: '', fav: false, tags: [], fields: [] };
    let cur = d0.type || 'login';
    const vals = {}; // ключ → элемент
    const formBox = h('div.v-form');
    const name = h('input.input', { value: d0.name || '', placeholder: 'например, GitHub', maxlength: '200' });
    const tags = h('input.input', { value: (d0.tags || []).join(', '), placeholder: 'работа, сервер…' });
    const notes = h('textarea.input.v-ta', { placeholder: 'Что угодно: ответы на секретные вопросы, коды восстановления…', rows: '4' });
    notes.value = d0.notes || '';
    const custom = h('div.v-custom');
    const addCustom = (f = { k: '', v: '', secret: false }) => {
      const k = h('input.input.sm', { value: f.k, placeholder: 'Название' });
      const v = h('input.input.sm', { value: f.v, placeholder: 'Значение', type: f.secret ? 'password' : 'text', autocomplete: 'off' });
      const sec = h('input', { type: 'checkbox', checked: !!f.secret, onchange: () => { v.type = sec.checked ? 'password' : 'text'; } });
      const r = h('div.v-custom-row', k, v, h('label.v-check.sm', { title: 'Скрывать значение' }, sec, h('span', 'скрыто')), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Убрать поле', onclick: () => r.remove() }, icon('x')));
      r.get = () => ({ k: k.value.trim(), v: v.value, secret: sec.checked });
      custom.append(r);
    };
    (d0.fields || []).forEach(addCustom);

    function fieldEl(k, label, kind, ph) {
      const v = d0[k];
      if (kind === 'secret') {
        const w = W.passwordInput({ value: v || '', placeholder: ph || '', autocomplete: 'new-password' });
        const extra = h('div');
        const paint = () => extra.replaceChildren(k === 'pass' && w.input.value ? strengthBar(w.input.value) : '');
        w.input.addEventListener('input', paint); paint();
        if (k === 'pass') w.append(h('button.icon-btn.sm', { type: 'button', title: 'Сгенерировать', 'aria-label': 'Сгенерировать пароль', tabindex: '-1', onclick: () => genSheet((p) => { w.input.value = p; w.input.type = 'text'; paint(); }) }, icon('sparkles')));
        vals[k] = () => w.input.value;
        return h('label.field', h('span', label), w, extra);
      }
      if (kind === 'multi' || kind === 'multisecret') {
        const ta = h('textarea.input.v-ta.mono' + (kind === 'multisecret' ? '.v-blur' : ''), { placeholder: ph || '', rows: '5', spellcheck: 'false', autocapitalize: 'off' });
        ta.value = v || '';
        vals[k] = () => ta.value;
        return h('label.field', h('span', label), ta);
      }
      if (kind === 'urls') {
        const inp = h('input.input', { value: (v || []).join(' '), placeholder: ph, inputmode: 'url', autocapitalize: 'off', spellcheck: 'false' });
        vals[k] = () => inp.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
        return h('label.field', h('span', label), inp, h('span.hint', 'Можно несколько через пробел'));
      }
      if (kind === 'totp') {
        const inp = h('input.input.mono', { value: v || '', placeholder: ph, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
        const hint = h('span.hint');
        const paint = async () => {
          const s = inp.value.trim();
          if (!s) return hint.replaceChildren('Ключ из QR-кода сайта: «не могу отсканировать» → покажут текстом');
          const o = vc.parseTotp(s);
          if (!o) return hint.replaceChildren(h('span', { style: { color: 'var(--bad)' } }, 'Не похоже на ключ TOTP'));
          const r = await vc.totp(o);
          hint.replaceChildren(h('span', { style: { color: 'var(--ok)' } }, '✓ Сейчас код: ' + fmtCode(r.code)), o.issuer ? ' · ' + o.issuer : '');
        };
        inp.addEventListener('input', paint); paint();
        vals[k] = () => inp.value.trim();
        return h('label.field', h('span', label), inp, hint);
      }
      const inp = h('input.input' + (kind === 'card' ? '.mono' : ''), { value: v || '', placeholder: ph || '', autocomplete: 'off', inputmode: kind === 'card' ? 'numeric' : null, spellcheck: 'false' });
      vals[k] = () => inp.value.trim();
      return h('label.field', h('span', label), inp);
    }
    function build() {
      for (const k in vals) delete vals[k];
      const t = TYPES[cur];
      W.clear(formBox);
      W.append(formBox,
        h('label.field', h('span', 'Название'), name),
        t.fields.map((f) => fieldEl(...f)),
        h('label.field', h('span', cur === 'note' ? 'Текст' : 'Заметки'), notes),
        h('details.more', h('summary', 'Теги и свои поля'),
          h('div.v-form', h('label.field', h('span', 'Теги'), tags, h('span.hint', 'Через запятую — по ним работает поиск')),
            h('div.field', h('span', 'Свои поля'), custom, h('button.btn.ghost.sm', { type: 'button', style: { justifySelf: 'start' }, onclick: () => addCustom() }, icon('plus'), 'Добавить поле')))));
      if ((d0.fields || []).length || (d0.tags || []).length) formBox.querySelector('details').open = true;
      if (cur === 'note') notes.rows = 10;
    }
    const typeSeg = it ? null : h('div.seg.v-type-seg', Object.entries(TYPES).map(([k, t]) => h('button' + (k === cur ? '.on' : ''), { type: 'button', onclick: (e) => {
      // сохраняем введённое при смене типа
      for (const kk in vals) d0[kk] = vals[kk]();
      cur = k; typeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); build();
    } }, icon(t.icon), t.title)));
    build();
    W.sheet({
      title: it ? 'Изменить запись' : 'Новая запись',
      wide: true,
      body: [typeSeg, formBox],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => {
        const d = { ...d0, type: cur, name: name.value.trim(), notes: notes.value, tags: tags.value.split(',').map((x) => x.trim().replace(/^#/, '')).filter(Boolean).slice(0, 20), fields: [...custom.children].map((r) => r.get()).filter((f) => f.k || f.v) };
        for (const k in vals) d[k] = vals[k]();
        // поля других типов не тащим
        Object.keys(TYPES).forEach((tk) => { if (tk !== cur) TYPES[tk].fields.forEach(([k]) => { if (!TYPES[cur].fields.some((f) => f[0] === k)) delete d[k]; }); });
        if (!d.name) d.name = (d.urls && d.urls[0] && hostOf(d.urls[0])) || d.user || TYPES[cur].title;
        if (d.totp && !vc.parseTotp(d.totp)) { W.toast('Ключ 2FA не распознан — проверь или очисти поле', 'bad'); return; }
        if (d.type === 'login') {
          const old = it && it.d.pass;
          if (old && old !== d.pass) { d.history = (d.history || []).concat({ v: old, ts: Date.now() }).slice(-10); d.passChanged = Date.now(); }
          if (!it && d.pass) d.passChanged = Date.now();
        }
        try {
          const x = await saveItem(it, d);
          close();
          W.toast(it ? 'Сохранено' : 'Запись добавлена', 'ok');
          if (onDone) onDone(); else W.go('#/m/vault/all?id=' + x.id);
        } catch (e) { W.toast(e.message, 'bad'); }
      } }],
    });
  }

  /* ---------- генератор ---------- */
  function genState() {
    try { return Object.assign({ mode: 'pass', length: 20, lower: true, upper: true, digits: true, symbols: true, ambiguous: false, words: 4, sep: '-', capitalize: true, number: true }, JSON.parse(localStorage.getItem('ws:gen') || '{}')); } catch { return {}; }
  }
  function generatorUi(onUse) {
    const st = genState();
    const out = h('div.v-gen-out.mono');
    const meter = h('div');
    const opts = h('div.v-gen-opts');
    let value = '';
    const save = () => localStorage.setItem('ws:gen', JSON.stringify(st));
    function gen() {
      const r = st.mode === 'pass' ? vc.genPassword(st) : vc.genPhrase(st);
      value = r.value;
      out.replaceChildren(...[...value].map((c) => h('span' + (/\d/.test(c) ? '.d' : /[^\p{L}\d]/u.test(c) ? '.s' : ''), c)));
      meter.replaceChildren(h('div.v-gen-bits', h('b', r.bits + ' бит'), ' · ', r.bits >= 100 ? 'не подобрать никогда' : r.bits >= 75 ? 'очень надёжно' : r.bits >= 55 ? 'нормально' : 'слабовато'));
    }
    const sw = (k, label) => { const inp = h('input', { type: 'checkbox', checked: !!st[k], onchange: () => { st[k] = inp.checked; save(); gen(); } }); return h('label.v-opt', h('span', label), h('label.switch', inp, h('i'))); };
    const range = (k, min, max, label) => {
      const val = h('b', st[k]);
      const inp = h('input.v-range', { type: 'range', min, max, value: st[k], oninput: () => { st[k] = +inp.value; val.textContent = inp.value; save(); gen(); } });
      return h('div.v-opt.v-opt-range', h('span', label, ' ', val), inp);
    };
    function buildOpts() {
      opts.replaceChildren(...(st.mode === 'pass'
        ? [range('length', 8, 64, 'Длина'), sw('upper', 'Заглавные A–Z'), sw('lower', 'Строчные a–z'), sw('digits', 'Цифры 0–9'), sw('symbols', 'Символы !@#…'), sw('ambiguous', 'Похожие символы (l, I, O, 0, 1)')]
        : [range('words', 3, 8, 'Слов'), sw('capitalize', 'С заглавной'), sw('number', 'Добавить цифру'),
          h('label.v-opt', h('span', 'Разделитель'), h('select.input.sm', { style: { width: '120px' }, onchange: (e) => { st.sep = e.target.value; save(); gen(); } }, [['-', 'дефис -'], ['.', 'точка .'], ['_', 'подчёркивание _'], [' ', 'пробел']].map(([v, t]) => h('option', { value: v, selected: st.sep === v }, t))))]));
    }
    const modeSeg = h('div.seg', [['pass', 'Пароль'], ['phrase', 'Фраза']].map(([m, t]) => h('button' + (st.mode === m ? '.on' : ''), { type: 'button', onclick: (e) => { st.mode = m; save(); modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); buildOpts(); gen(); } }, t)));
    buildOpts(); gen();
    const el = h('div.v-gen',
      modeSeg,
      h('div.v-gen-box', out, h('div.row', { style: { gap: '6px' } },
        h('button.icon-btn', { type: 'button', title: 'Ещё вариант', 'aria-label': 'Ещё вариант', onclick: gen }, icon('refresh')),
        h('button.icon-btn', { type: 'button', title: 'Скопировать', 'aria-label': 'Скопировать', onclick: () => copySecret(value, 'Пароль скопирован') }, icon('copy')))),
      meter, opts,
      onUse ? h('button.btn.primary.block', { type: 'button', onclick: () => onUse(value) }, icon('check'), 'Использовать') : null);
    return el;
  }
  function genSheet(onUse) {
    const s = W.sheet({ title: 'Генератор', body: generatorUi((v) => { onUse(v); s.close(); }) });
  }
  function generatorPanel() {
    return h('div.grid.g2.stack-m', h('div.glass.v-pad', h('div.card-title', icon('zap'), 'Генератор паролей'), generatorUi()),
      h('div.glass.v-pad', h('div.card-title', icon('info'), 'Что выбрать'),
        h('div.v-tips',
          h('p', h('b', 'Пароль'), ' — для сайтов и сервисов. 20 символов из всех наборов — около 130 бит, перебором не взять никогда.'),
          h('p', h('b', 'Фраза'), ' — для того, что вводишь руками: мастер-пароль, вход в ноутбук. Из произносимых слов, легко запомнить, 4–5 слов — 70–110 бит.'),
          h('p', 'Генерация идёт в браузере через криптографически стойкий ', h('code', 'crypto.getRandomValues'), ' — без перекоса и без отправки куда-либо.'))));
  }

  /* ---------- здоровье паролей ---------- */
  function healthPanel() {
    const box = h('div');
    const logins = alive().filter((it) => it.d.type === 'login' && it.d.pass);
    if (!logins.length) { box.append(h('div.glass.empty', h('div.tile-ic', icon('shieldCheck')), h('h3', 'Пока нечего проверять'), h('p', 'Здесь появятся слабые, повторяющиеся и старые пароли, а также пароли из утечек.'))); return box; }
    const byPass = new Map();
    logins.forEach((it) => { const l = byPass.get(it.d.pass) || []; l.push(it); byPass.set(it.d.pass, l); });
    const weak = logins.filter((it) => vc.strength(it.d.pass).score <= 1);
    const reused = logins.filter((it) => byPass.get(it.d.pass).length > 1);
    const YEAR = 365 * 864e5;
    const old = logins.filter((it) => Date.now() - (it.d.passChanged || it.created) > YEAR);
    const no2fa = logins.filter((it) => !it.d.totp);
    const pwned = () => logins.filter((it) => V.pwned.get(it.d.pass) > 0);
    const checked = () => logins.filter((it) => V.pwned.has(it.d.pass)).length;
    const scoreOf = () => {
      const bad = new Set([...weak, ...reused, ...pwned()].map((it) => it.id));
      return Math.round(100 * (1 - bad.size / logins.length) - Math.min(10, old.length));
    };
    const scoreEl = h('div.v-score');
    const leakBox = h('div');
    const paintScore = () => {
      const s = Math.max(0, scoreOf());
      const color = s >= 85 ? 'var(--ok)' : s >= 60 ? 'var(--warn)' : 'var(--bad)';
      scoreEl.replaceChildren(h('div.v-score-n', { style: { color } }, s), h('div', h('b', s >= 85 ? 'Всё отлично' : s >= 60 ? 'Есть что улучшить' : 'Пора навести порядок'), h('span.muted', logins.length + ' ' + W.plural(logins.length, ['пароль', 'пароля', 'паролей']) + ' проверено · утечки: ' + (checked() === logins.length ? 'проверены' : 'не проверены'))));
    };
    paintScore();
    const group = (ic, title, text, list, kind, extra) => h('div.glass.v-pad.v-hgroup',
      h('div.v-hg-head', h('div.li-ic' + (list.length ? '.' + kind : '.ok'), icon(list.length ? ic : 'check')), h('div.grow', h('b', title), h('span.muted', text)), h('span.badge' + (list.length ? '.' + (kind === 'bad' ? 'bad' : 'warn') : '.ok'), list.length)),
      list.length ? h('div.list', list.slice(0, 50).map((it) => h('a.li', { href: '#/m/vault/all?id=' + it.id }, avatar(it.d), h('div.li-main', h('b', it.d.name), h('span', extra ? extra(it) : it.d.user || '')), icon('right')))) : null);
    async function checkLeaks(btn) {
      btn.disabled = true;
      const uniq = [...byPass.keys()];
      let i = 0;
      try {
        for (const p of uniq) { i++; btn.lastChild.textContent = 'Проверяю ' + i + ' из ' + uniq.length + '…'; await pwnedCount(p); }
        W.toast('Готово: найдено в утечках — ' + pwned().length, pwned().length ? 'bad' : 'ok');
      } catch (e) { W.toast(e.message, 'bad'); }
      paintLeaks(); paintScore();
    }
    function paintLeaks() {
      const l = pwned();
      leakBox.replaceChildren(checked() < logins.length
        ? h('div.glass.v-pad.v-hgroup', h('div.v-hg-head', h('div.li-ic', icon('shield')), h('div.grow', h('b', 'Утечки'), h('span.muted', 'Сверим с базой Have I Been Pwned. Наружу уходят только первые 5 символов SHA-1 хэша — сам пароль не покидает браузер.')),
          h('button.btn.sm', { type: 'button', onclick: (e) => checkLeaks(e.currentTarget) }, icon('shield'), h('span', 'Проверить'))))
        : group('alert', 'Найдены в утечках', 'Эти пароли есть в базах взломанных сайтов — смени их в первую очередь', l, 'bad', (it) => 'встречался ' + V.pwned.get(it.d.pass).toLocaleString('ru-RU') + ' раз'));
    }
    paintLeaks();
    box.append(h('div.glass.v-pad', scoreEl), h('div.v-hgrid', leakBox,
      group('alert', 'Слабые', 'Подбираются за минуты–дни', weak, 'bad', (it) => vc.strength(it.d.pass).label),
      group('copy', 'Повторяются', 'Утечёт один сайт — откроются все остальные', reused, 'bad', (it) => 'ещё на ' + (byPass.get(it.d.pass).length - 1) + ' ' + W.plural(byPass.get(it.d.pass).length - 1, ['сайте', 'сайтах', 'сайтах'])),
      group('clock', 'Старые', 'Не менялись больше года', old, 'warn', (it) => 'с ' + new Date(it.d.passChanged || it.created).toLocaleDateString('ru-RU')),
      group('fingerprint', 'Без 2FA-ключа', 'Если сайт умеет 2FA — включи и добавь ключ сюда', no2fa, 'warn', (it) => it.d.urls && it.d.urls[0] ? hostOf(it.d.urls[0]) : it.d.user || '')));
    return box;
  }

  /* ---------- корзина ---------- */
  function trashPanel() {
    const list = [...V.items.values()].filter((it) => it.deleted).sort((a, b) => b.deleted - a.deleted);
    const box = h('div.glass.v-pad');
    if (!list.length) { box.classList.add('empty'); box.append(h('div.tile-ic', icon('trash')), h('h3', 'Корзина пуста'), h('p', 'Удалённые записи лежат здесь ' + V.trashDays + ' дней, потом исчезают насовсем.')); return box; }
    box.append(h('div.v-hg-head', h('div.grow', h('b', list.length + ' ' + W.plural(list.length, ['запись', 'записи', 'записей'])), h('span.muted', 'Удаляются насовсем через ' + V.trashDays + ' дней после удаления')),
      h('button.btn.danger.sm', { type: 'button', onclick: async () => { if (!(await W.confirm('Очистить корзину?', 'Записи удалятся насовсем, вернуть их будет нельзя.', 'Очистить', true))) return; await api.del('vault/trash'); await loadAll(); W.go('#/m/vault/trash'); } }, icon('trash'), 'Очистить')));
    box.append(h('div.list', list.map((it) => {
      const d = it.d || { name: 'Не расшифровывается', type: 'note' };
      const left = Math.max(0, Math.ceil((it.deleted + V.trashDays * 864e5 - Date.now()) / 864e5));
      return h('div.li', avatar(d), h('div.li-main', h('b', d.name), h('span', 'удалено ' + W.ago(it.deleted) + ' · исчезнет через ' + left + ' ' + W.plural(left, ['день', 'дня', 'дней']))),
        h('button.btn.sm', { type: 'button', onclick: async () => { try { await api.post('vault/items/' + it.id + '/restore'); it.deleted = null; W.toast('Восстановлено', 'ok'); W.go('#/m/vault/trash'); } catch (e) { W.toast(e.message, 'bad'); } } }, icon('refresh'), h('span.hide-phone', 'Вернуть')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить насовсем', title: 'Удалить насовсем', onclick: async () => { if (!(await W.confirm('Удалить насовсем?', '«' + d.name + '» исчезнет без возможности вернуть.', 'Удалить', true))) return; await api.del('vault/items/' + it.id); V.items.delete(it.id); W.go('#/m/vault/trash'); } }, icon('x')));
    })));
    return box;
  }

  /* ---------- настройки: мастер-пароль, автоблокировка, импорт/экспорт, сброс ---------- */
  function settingsMenu(anchor) {
    W.menu(anchor, [
      { icon: 'key', label: 'Сменить мастер-пароль', onClick: rekeySheet },
      { icon: 'clock', label: 'Автоблокировка: ' + (LOCK_OPTS.find((o) => o[0] === lockMinutes()) || LOCK_OPTS[1])[1].toLowerCase(), onClick: lockSheet },
      '-',
      { icon: 'upload', label: 'Импорт', onClick: importSheet },
      { icon: 'download', label: 'Экспорт', onClick: exportSheet },
      '-',
      { icon: 'trash', label: 'Сбросить хранилище', danger: true, onClick: resetSheet },
    ]);
  }
  function lockSheet() {
    const cur = lockMinutes();
    const s = W.sheet({ title: 'Автоблокировка', body: [h('p.muted', 'Через сколько минут без действий закрывать хранилище. Перезагрузка страницы и выход блокируют всегда.'),
      h('div.list', LOCK_OPTS.map(([m, t]) => h('button.li.v-pick' + (m === cur ? '.on' : ''), { type: 'button', onclick: () => { localStorage.setItem('ws:vaultLock', m); W.toast('Автоблокировка: ' + t.toLowerCase(), 'ok'); s.close(); } }, h('div.li-main', h('b', t)), m === cur ? icon('check') : null)))] });
  }
  function rekeySheet() {
    const old = W.passwordInput({ placeholder: 'текущий мастер-пароль' });
    const pw = W.passwordInput({ placeholder: 'новый, минимум 10 символов', autocomplete: 'new-password' });
    const pw2 = W.passwordInput({ placeholder: 'ещё раз', autocomplete: 'new-password' });
    const meter = h('div');
    pw.input.addEventListener('input', () => meter.replaceChildren(pw.input.value ? strengthBar(pw.input.value) : ''));
    W.sheet({ title: 'Сменить мастер-пароль', body: [h('p.muted', 'Записи не перешифровываются — меняется только обёртка ключа. Это быстро и безопасно.'),
      h('label.field', h('span', 'Текущий'), old), h('label.field', h('span', 'Новый'), pw), meter, h('label.field', h('span', 'Повтори новый'), pw2)],
    actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сменить', kind: 'primary', onClick: async (close) => {
      if (pw.input.value.length < 10 || vc.strength(pw.input.value).score < 2) return W.toast('Новый слишком простой: минимум 10 символов, лучше фраза', 'bad');
      if (pw.input.value !== pw2.input.value) return W.toast('Новые пароли не совпадают', 'bad');
      const r = await vc.rekey(V.meta, old.input.value, pw.input.value);
      if (!r) return W.toast('Текущий мастер-пароль неверный', 'bad');
      try { const res = await api.put('vault/key', r.body); V.meta = res.meta; close(); W.toast('Мастер-пароль изменён', 'ok'); } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
  }
  function resetSheet() {
    const pass = W.passwordInput({ placeholder: 'пароль от входа в Workspace' });
    const code = h('input.input.code', { inputmode: 'numeric', maxlength: '6', placeholder: '000000', autocomplete: 'one-time-code' });
    const word = h('input.input', { placeholder: 'СБРОСИТЬ' });
    W.sheet({ title: 'Сбросить хранилище', body: [
      h('div.v-warn.bad', icon('alert'), h('div', h('b', 'Все записи удалятся навсегда.'), ' Без мастер-пароля расшифровать их невозможно никому — поэтому вернуть их не получится.')),
      h('p.muted', 'Подтверди паролем от входа и кодом 2FA. Потом можно создать новое хранилище.'),
      h('label.field', h('span', 'Пароль от аккаунта'), pass), h('label.field', h('span', 'Код 2FA'), code), h('label.field', h('span', 'Напиши СБРОСИТЬ'), word)],
    actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сбросить всё', kind: 'danger', icon: 'trash', onClick: async (close) => {
      if (word.value.trim().toUpperCase() !== 'СБРОСИТЬ') return W.toast('Напиши СБРОСИТЬ для подтверждения', 'bad');
      try { await api.post('vault/reset', { password: pass.input.value, code: code.value.trim() }); } catch (e) { return W.toast(e.message, 'bad'); }
      V.key = null; V.items.clear(); V.meta = null; V.loaded = false;
      close(); W.toast('Хранилище сброшено', 'ok'); W.go('#/m/vault');
    } }] });
  }

  /* экспорт */
  function exportSheet() {
    W.sheet({ title: 'Экспорт', body: [
      h('button.kind', { type: 'button', onclick: async () => {
        const res = await api.get('vault');
        const out = { format: 'workspace-vault', v: 1, exported: new Date().toISOString(), meta: { kdf: res.meta.kdf, wrapped: res.meta.wrapped }, items: res.items.filter((x) => !x.deleted).map((x) => ({ id: x.id, data: x.data })) };
        W.download('workspace-vault-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(out));
        api.post('vault/event', { kind: 'export' }).catch(() => {});
        W.closeSheets(); W.toast('Зашифрованная копия скачана', 'ok');
      } }, h('div.tile-ic', icon('lock')), h('b', 'Зашифрованная копия (рекомендую)'), h('span', 'JSON, открывается только мастер-паролем, действующим на момент выгрузки. Можно хранить где угодно.')),
      h('button.kind', { type: 'button', onclick: async () => {
        if (!(await W.confirm('Выгрузить пароли открытым текстом?', 'CSV не зашифрован: любой, у кого окажется файл, увидит все пароли. Удали его сразу после переноса. Бот пришлёт уведомление о выгрузке.', 'Выгрузить', true))) return;
        const rows = [['type', 'name', 'url', 'username', 'password', 'totp', 'notes', 'tags']];
        alive().forEach(({ d }) => rows.push([d.type, d.name, (d.urls || []).join(' '), d.user || d.holder || d.host || '', d.pass || d.number || d.value || d.privkey || '', d.totp || '', d.notes || '', (d.tags || []).join(',')]));
        W.download('workspace-passwords-' + new Date().toISOString().slice(0, 10) + '.csv', vc.toCsv(rows));
        api.post('vault/event', { kind: 'export-plain' }).catch(() => {});
        W.closeSheets(); W.toast('CSV скачан — не забудь удалить файл', 'ok');
      } }, h('div.tile-ic', icon('download')), h('b', 'Открытый CSV'), h('span', 'Для переноса в другой менеджер. Не шифруется!')),
    ] });
  }

  /* импорт: CSV (Chrome, Firefox, Bitwarden, KeePass…), Bitwarden JSON, своя зашифрованная копия */
  const pick = (row, idx, ...names) => { for (const n of names) { const i = idx[n]; if (i != null && row[i]) return row[i]; } return ''; };
  function fromCsv(text) {
    const rows = vc.parseCsv(text);
    if (rows.length < 2) throw new Error('В файле нет строк с данными');
    const idx = {};
    rows[0].forEach((c, i) => { idx[c.trim().toLowerCase().replace(/\s+/g, '_')] = i; });
    if (idx.password == null && idx.login_password == null && idx.pass == null) throw new Error('Не нашёл столбец password — это точно экспорт паролей?');
    return rows.slice(1).map((r) => {
      const url = pick(r, idx, 'url', 'login_uri', 'website', 'web_site', 'origin', 'uri', 'hostname');
      const totp = pick(r, idx, 'totp', 'login_totp', 'otpauth', 'otp');
      const d = { type: 'login', name: pick(r, idx, 'name', 'title', 'account') || hostOf(url) || 'Без названия', user: pick(r, idx, 'username', 'login_username', 'login', 'user', 'email'),
        pass: pick(r, idx, 'password', 'login_password', 'pass'), urls: url ? url.split(/\s+/).filter(Boolean) : [], totp: vc.parseTotp(totp) ? totp : '', notes: pick(r, idx, 'notes', 'note', 'extra', 'comments'), tags: [], fields: [] };
      const folder = pick(r, idx, 'folder', 'group', 'grouping'); if (folder) d.tags.push(folder);
      const ty = pick(r, idx, 'type');
      if (ty === 'note' || ty === 'securenote') { d.type = 'note'; }
      return d;
    }).filter((d) => d.pass || d.user || d.notes);
  }
  function fromBitwarden(j) {
    const folders = Object.fromEntries((j.folders || []).map((f) => [f.id, f.name]));
    return (j.items || []).map((it) => {
      const base = { name: it.name || 'Без названия', notes: it.notes || '', fav: !!it.favorite, tags: it.folderId && folders[it.folderId] ? [folders[it.folderId]] : [],
        fields: (it.fields || []).map((f) => ({ k: f.name || '', v: f.value || '', secret: f.type === 1 })) };
      if (it.type === 1 && it.login) return { ...base, type: 'login', user: it.login.username || '', pass: it.login.password || '', urls: (it.login.uris || []).map((u) => u.uri).filter(Boolean), totp: it.login.totp && vc.parseTotp(it.login.totp) ? it.login.totp : '' };
      if (it.type === 3 && it.card) return { ...base, type: 'card', holder: it.card.cardholderName || '', number: it.card.number || '', exp: it.card.expMonth ? String(it.card.expMonth).padStart(2, '0') + '/' + String(it.card.expYear || '').slice(-2) : '', cvv: it.card.code || '' };
      if (it.type === 5 && it.sshKey) return { ...base, type: 'ssh', privkey: it.sshKey.privateKey || '', pubkey: it.sshKey.publicKey || '' };
      return { ...base, type: 'note' };
    });
  }
  function importSheet() {
    const file = h('input', { type: 'file', accept: '.csv,.json,text/csv,application/json', hidden: true });
    const status = h('div');
    let parsed = null;
    const drop = h('button.v-drop', { type: 'button', onclick: () => file.click() }, icon('upload'), h('b', 'Выбрать файл'), h('span', 'CSV из Chrome / Firefox / Edge / Safari / KeePass, Bitwarden JSON (без шифрования) или зашифрованная копия Workspace'));
    async function read(f) {
      parsed = null;
      const text = await f.text();
      try {
        if (/^\s*\{/.test(text)) {
          const j = JSON.parse(text);
          if (j.format === 'workspace-vault') {
            const pw = W.passwordInput({ placeholder: 'мастер-пароль на момент выгрузки' });
            status.replaceChildren(h('div.v-form', h('p.muted', 'Зашифрованная копия Workspace: ' + j.items.length + ' записей от ' + new Date(j.exported).toLocaleDateString('ru-RU') + '.'),
              h('label.field', h('span', 'Мастер-пароль этой копии'), pw),
              h('button.btn.sm', { type: 'button', onclick: async () => {
                const un = await vc.unlock(j.meta, pw.input.value);
                if (!un) return W.toast('Пароль не подходит к этой копии', 'bad');
                const list = [];
                for (const x of j.items) { try { list.push({ id: x.id, d: await vc.dec(un.key, x.id, x.data) }); } catch { /* битая запись */ } }
                parsed = list; preview();
              } }, icon('unlock'), 'Расшифровать')));
            return;
          }
          if (j.encrypted) throw new Error('Это зашифрованный экспорт Bitwarden — выгрузи «.json» без шифрования');
          parsed = fromBitwarden(j).map((d) => ({ d }));
        } else parsed = fromCsv(text).map((d) => ({ d }));
        preview();
      } catch (e) { status.replaceChildren(h('div.error-box', e.message)); }
    }
    function preview() {
      const have = new Set(alive().map((it) => [it.d.type, it.d.name, it.d.user || '', it.d.pass || ''].join('\u0000')));
      const fresh = parsed.filter((x) => !have.has([x.d.type, x.d.name, x.d.user || '', x.d.pass || ''].join('\u0000')));
      const counts = {};
      fresh.forEach((x) => { counts[x.d.type] = (counts[x.d.type] || 0) + 1; });
      status.replaceChildren(h('div.v-form',
        h('div.preview', 'Найдено записей: ' + parsed.length + (parsed.length - fresh.length ? '\nУже есть в хранилище (пропущу): ' + (parsed.length - fresh.length) : '') + '\n' + Object.entries(counts).map(([k, n]) => TYPES[k].many + ': ' + n).join(' · ')),
        fresh.length ? h('button.btn.primary.block', { type: 'button', onclick: async (e) => {
          const b = e.currentTarget; b.disabled = true;
          try {
            let added = 0;
            for (let i = 0; i < fresh.length; i += 200) {
              b.lastChild.textContent = 'Шифрую и загружаю ' + Math.min(fresh.length, i + 200) + ' из ' + fresh.length + '…';
              const chunk = await Promise.all(fresh.slice(i, i + 200).map(async (x) => {
                const id = x.id && !V.items.has(x.id) ? x.id : vc.newId();
                const d = { ...x.d, updatedAt: Date.now(), createdAt: x.d.createdAt || Date.now(), passChanged: x.d.passChanged || (x.d.pass ? Date.now() : undefined) };
                return { id, data: await vc.enc(V.key, id, d) };
              }));
              added += (await api.post('vault/import', { items: chunk })).added;
            }
            await loadAll();
            W.closeSheets(); W.toast('Импортировано: ' + added + ' — удали исходный файл, он не зашифрован', 'ok');
            W.go('#/m/vault/all');
          } catch (err) { W.toast(err.message, 'bad'); b.disabled = false; b.lastChild.textContent = 'Импортировать'; }
        } }, icon('upload'), h('span', 'Импортировать ' + fresh.length)) : h('p.muted', 'Новых записей нет.')));
    }
    file.addEventListener('change', () => { if (file.files[0]) read(file.files[0]); });
    W.sheet({ title: 'Импорт паролей', body: [file, drop, status, h('p.hint', 'Файл читается и шифруется у тебя в браузере, на сервер уходит только шифротекст.')] });
  }

  /* ---------- Ctrl+K ---------- */
  W.vaultCommands = function () {
    const out = [];
    if (!V.key) {
      out.push({ group: 'Пароли', icon: 'unlock', label: V.meta === null && V.loaded ? 'Создать хранилище паролей' : 'Открыть хранилище паролей', run: () => W.go('#/m/vault') });
      return out;
    }
    out.push({ group: 'Пароли', icon: 'plus', label: 'Добавить пароль', run: () => editItem(null, 'login') });
    out.push({ group: 'Пароли', icon: 'zap', label: 'Сгенерировать пароль', run: () => genSheet((v) => copySecret(v, 'Пароль скопирован')) });
    out.push({ group: 'Пароли', icon: 'shieldCheck', label: 'Здоровье паролей', run: () => W.go('#/m/vault/health') });
    out.push({ group: 'Пароли', icon: 'lock', label: 'Заблокировать хранилище', run: () => lock() });
    alive().forEach((it) => {
      const d = it.d;
      const hint = subtitle(d);
      out.push({ group: 'Записи', icon: 'key', label: d.name, hint, searchOnly: true, run: () => W.go('#/m/vault/all?id=' + it.id) });
      if (d.pass) out.push({ group: 'Записи', icon: 'copy', label: 'Пароль: ' + d.name, hint, searchOnly: true, run: () => copySecret(d.pass, 'Пароль «' + d.name + '» скопирован') });
      if (d.user) out.push({ group: 'Записи', icon: 'user', label: 'Логин: ' + d.name, hint: d.user, searchOnly: true, run: () => W.copy(d.user, 'Логин скопирован') });
      if (d.totp) out.push({ group: 'Записи', icon: 'clock', label: 'Код 2FA: ' + d.name, hint, searchOnly: true, run: async () => { const r = await vc.totp(d.totp); if (r) W.copy(r.code, 'Код 2FA скопирован · ещё ' + r.left + ' с'); } });
    });
    return out;
  };
})();
