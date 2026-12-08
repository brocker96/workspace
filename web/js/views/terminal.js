/* Workspace — Терминал: SSH во вкладках. Сессии живут на сервере: обновил страницу или пропала сеть —
 * вкладка переподключается и восстанавливает экран. Панель клавиш для телефона, сохранённые команды. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const T = { tabs: [], active: null, snippets: null, synced: false };
  const enc = new TextEncoder();
  const wsUrl = (q) => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/term/ws' + (q || '');
  const fontSize = () => +localStorage.getItem('ws:termFont') || (W.isPhone() ? 12 : 14);
  let ui = null; // текущий экран (если открыт)

  /* ---------- вкладка ---------- */
  function makeTab(host, name) {
    const el = h('div.t-box');
    const tab = { id: null, host, name, title: name, el, ws: null, status: 'connecting', tries: 0, timer: null };
    tab.emu = new W.TermEmu(el, {
      fontSize: fontSize(),
      onData: (s) => { if (tab.ws && tab.ws.readyState === 1 && tab.status === 'live') tab.ws.send(enc.encode(s)); },
      onResize: (cols, rows) => { if (tab.ws && tab.ws.readyState === 1 && tab.status === 'live') tab.ws.send(JSON.stringify({ t: 'resize', cols, rows })); },
      onTitle: (t) => { tab.title = t || tab.name; paintTabs(); if (W.embed && tab === T.active) W.embedSend('title', { title: tab.title, icon: 'terminal' }); },
      onMods: () => paintKeys(),
    });
    T.tabs.push(tab);
    return tab;
  }
  function setStatus(tab, st) { tab.status = st; paintTabs(); paintStatus(); }
  function wire(tab, ws, onFirst) {
    ws.binaryType = 'arraybuffer';
    tab.ws = ws;
    let first = true;
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') { tab.emu.write(new Uint8Array(e.data)); return; }
      const m = JSON.parse(e.data);
      if (m.t === 'ready') {
        if (first && onFirst) onFirst(null, m);
        first = false;
        tab.id = m.id; tab.tries = 0;
        if (W.embed) W.embedSend('term', { sid: m.id, host: tab.host });
        if (m.exited) { setStatus(tab, 'exited'); return; }
        setStatus(tab, 'live');
        ws.send(JSON.stringify({ t: 'resize', cols: tab.emu.cols, rows: tab.emu.rows }));
      } else if (m.t === 'exit') {
        if (tab.status !== 'exited') tab.emu.write('\r\n\x1b[2m— сессия завершена' + (m.code != null ? ' (код ' + m.code + ')' : '') + ' —\x1b[0m\r\n');
        setStatus(tab, 'exited');
      } else if (m.t === 'taken') {
        setStatus(tab, 'taken');
      } else if (m.t === 'error') {
        if (first && onFirst) { onFirst(Object.assign(new Error(m.msg), { code: m.code, data: m.data })); first = false; return; }
        if (m.code === 'gone') setStatus(tab, 'exited');
      }
    };
    ws.onclose = () => {
      if (tab.ws !== ws) return;
      if (first && onFirst) { onFirst(Object.assign(new Error('Соединение прервалось'), { code: 'net' })); first = false; return; }
      if (tab.status === 'live' || tab.status === 'reconnecting') reconnect(tab);
    };
  }
  /** вернуться к сессии после обрыва: 1, 2, 4… до 15 с */
  function reconnect(tab) {
    if (!tab.id || tab.status === 'exited' || tab.status === 'closed') return;
    setStatus(tab, 'reconnecting');
    clearTimeout(tab.timer);
    const wait = Math.min(15000, 1000 * 2 ** Math.min(tab.tries++, 4));
    tab.timer = setTimeout(() => attach(tab), document.hidden ? Math.max(wait, 5000) : wait);
  }
  function attach(tab) {
    clearTimeout(tab.timer);
    if (tab.ws) { tab.ws.onclose = null; try { tab.ws.close(); } catch { /* */ } }
    // экран пришлёт сервер заново — начинаем с чистого
    tab.emu.fullReset();
    wire(tab, new WebSocket(wsUrl('?id=' + encodeURIComponent(tab.id))));
  }
  async function openTab(ho, run) {
    const tab = makeTab(ho.id, ho.name);
    T.active = tab;
    paint();
    const ok = await W.hosts.withTrust(ho, (creds, trust) => new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl());
      ws.onopen = () => ws.send(JSON.stringify({ t: 'open', host: ho.id, ...creds, trust, cols: tab.emu.cols, rows: tab.emu.rows }));
      wire(tab, ws, (err) => (err ? reject(err) : resolve()));
    }));
    if (!ok) { closeTab(tab, true); return; }
    W.hosts.refresh();
    tab.emu.focus();
    // окно рабочего стола с программой: запустить её, когда оболочка готова
    if (run) setTimeout(() => { if (tab.ws && tab.status === 'live') tab.ws.send(enc.encode(run + '\r')); }, 350);
  }
  /* окно рабочего стола: одна сессия на окно. sid — вернуться к своей (после перезагрузки), host — новая на этом
   * сервере, run — программа из «Магазина». Без сервера — свой VPS (127.0.0.1), иначе первый из списка. */
  async function embedStart() {
    const q = new URLSearchParams(location.search);
    const sid = q.get('sid'), run = q.get('run') || '';
    await W.hosts.refresh().catch(() => {});
    if (sid) {
      let s = null;
      try { s = (await api.get('term/sessions')).sessions.find((x) => x.id === sid); } catch { /* */ }
      if (s) { const tab = makeTab(s.host, s.name); tab.id = s.id; tab.title = s.title || s.name; T.active = tab; attach(tab); paint(); return; }
    }
    const list = W.hosts.list;
    const ho = list.find((x) => x.id === q.get('host')) || list.find((x) => /^(127\.0\.0\.1|localhost|::1)$/.test(x.host)) || list[0];
    if (ho) openTab(ho, run); else paint();
  }
  async function closeTab(tab, silent) {
    if (!silent && tab.status === 'live' && !(await W.confirm('Закрыть «' + tab.title + '»?', 'Сессия на сервере завершится, запущенные в ней программы остановятся.', 'Закрыть', true))) return;
    tab.status = 'closed';
    clearTimeout(tab.timer);
    if (tab.ws) { tab.ws.onclose = null; try { tab.ws.close(); } catch { /* */ } }
    if (tab.id) api.del('term/sessions/' + tab.id).catch(() => {});
    tab.emu.dispose();
    const i = T.tabs.indexOf(tab);
    T.tabs.splice(i, 1);
    if (T.active === tab) T.active = T.tabs[Math.min(i, T.tabs.length - 1)] || null;
    paint();
  }
  /** после перезагрузки страницы: подхватить сессии, которые ждут на сервере */
  async function sync() {
    let list;
    try { list = (await api.get('term/sessions')).sessions; } catch { return; }
    for (const s of list) {
      if (T.tabs.some((t) => t.id === s.id)) continue;
      const tab = makeTab(s.host, s.name);
      tab.id = s.id; tab.title = s.title || s.name;
      if (s.attached) { tab.status = 'taken'; continue; } // открыта в другой вкладке — не отбираем молча
      attach(tab);
    }
    if (!T.active && T.tabs.length) T.active = T.tabs[T.tabs.length - 1];
    T.synced = true;
    paint();
  }
  W.termReset = () => { T.tabs.slice().forEach((t) => { t.status = 'closed'; if (t.ws) { t.ws.onclose = null; t.ws.close(); } t.emu.dispose(); }); T.tabs = []; T.active = null; T.synced = false; };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    T.tabs.forEach((t) => { if (t.status === 'reconnecting') attach(t); });
  });

  /* ---------- экран ---------- */
  W.modViews.terminal = function () {
    const page = h('div.page.t-page');
    const tabsEl = h('div.t-tabs', { role: 'tablist', 'aria-label': 'Сессии' });
    const stage = h('div.t-stage');
    const statusEl = h('div.t-status');
    const keys = h('div.t-keys', { 'aria-label': 'Специальные клавиши' });
    const tools = h('div.t-tools',
      termAi(),
      h('button.icon-btn', { type: 'button', title: 'Сохранённые команды', 'aria-label': 'Сохранённые команды', onclick: (e) => snippetsMenu(e.currentTarget) }, icon('zap')),
      h('button.icon-btn.hide-phone', { type: 'button', title: 'Шрифт меньше', 'aria-label': 'Шрифт меньше', onclick: () => zoom(-1) }, h('b.t-a', 'A−')),
      h('button.icon-btn.hide-phone', { type: 'button', title: 'Шрифт больше', 'aria-label': 'Шрифт больше', onclick: () => zoom(1) }, h('b.t-a', 'A+')),
      h('button.icon-btn', { type: 'button', title: 'Во весь экран', 'aria-label': 'Во весь экран', onclick: () => { page.classList.toggle('t-full'); document.body.classList.toggle('t-fullscreen', page.classList.contains('t-full')); setTimeout(() => T.active && T.active.emu.fit(), 50); } }, icon('monitor')));
    page.append(h('div.t-bar', tabsEl, tools), h('div.t-wrap.glass', stage, statusEl), keys);
    ui = { page, tabsEl, stage, statusEl, keys };
    // высота под видимую область (на телефоне клавиатура её уменьшает)
    const vv = window.visualViewport;
    const fitVh = () => {
      if (page.isConnected && !W.isActivePane(page)) return;
      const hgt = vv ? vv.height : innerHeight;
      document.documentElement.style.setProperty('--vvh', hgt + 'px');
      // открыта экранная клавиатура — прячем нижнюю панель разделов, отдаём место терминалу
      document.body.classList.toggle('t-kb', W.isPhone() && hgt < screen.height * 0.7);
      if (vv && W.isPhone()) scrollTo(0, 0);
      if (T.active) T.active.emu.fit();
    };
    fitVh();
    if (vv) vv.addEventListener('resize', fitVh);
    const onKey = (e) => {
      if (!W.isActivePane(page)) return;
      if (e.altKey && e.shiftKey && /^Digit[1-9]$/.test(e.code) && T.tabs[+e.code.slice(5) - 1]) { e.preventDefault(); T.active = T.tabs[+e.code.slice(5) - 1]; paint(); }
    };
    addEventListener('keydown', onKey);
    if (W.embed) page.classList.add('t-embed');
    paint();
    if (W.embed) { if (!T.embedded) { T.embedded = true; embedStart(); } } else if (!T.synced) sync();
    W.hosts.refresh().then(() => { if (!T.tabs.length) paint(); });
    return { el: page, title: 'Терминал', onShow: () => requestAnimationFrame(fitVh), tabTitle: () => (T.tabs.length > 1 ? String(T.tabs.length) : T.active ? T.active.title || T.active.name : ''), destroy: () => { ui = null; if (vv) vv.removeEventListener('resize', fitVh); removeEventListener('keydown', onKey); document.body.classList.remove('t-fullscreen', 't-kb'); } };
  };

  /* ---------- ИИ: объяснить вывод, подсказать команду ---------- */
  function screenText() {
    const sel = String(getSelection() || '');
    if (sel.trim()) return sel;
    if (!T.active) return '';
    return T.active.emu.text(true).split('\n').slice(-150).join('\n').trim();
  }
  const where = () => T.active ? 'Терминал: ' + (T.active.title || T.active.name) : 'Терминал';
  function askCmd() {
    const inp = h('input.input', { placeholder: 'Что сделать: «найти файлы больше 1 ГБ», «кто занял порт 25565», «логи nginx за час»…' });
    const go = (close) => {
      const v = inp.value.trim(); if (!v) return; close();
      W.ai.quick({ title: 'Команда', prompt: 'Дай одну команду bash (Ubuntu) для задачи: «' + v + '». Ответь только командой в одну строку, без пояснений и без ```.', system: 'Ты опытный администратор Linux. Отвечай только командой.',
        text: screenText().slice(-3000), apply: () => [{ label: 'Вставить в терминал', icon: 'terminal', run: (r) => { const cmd = r.replace(/^```\w*\n?|```$/g, '').trim().split('\n')[0]; if (!T.active) throw new Error('Нет открытой сессии'); T.active.emu.paste(cmd); T.active.emu.focus && T.active.emu.focus(); } }] });
    };
    const sh = W.sheet({ title: 'Подсказать команду', body: inp, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Подсказать', kind: 'primary', icon: 'sparkles', onClick: go }] });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(sh.close); });
  }
  function termAi() {
    if (!W.ai) return null;
    return W.ai.button({ title: where(), text: screenText, actions: [
      { label: 'Подсказать команду…', icon: 'terminal', run: () => askCmd() },
      { label: 'Объяснить, что на экране', icon: 'info', prompt: 'Объясни простыми словами, что происходит в этом выводе терминала. Если есть ошибка — в чём причина и как исправить (команды — в блоках кода).' },
      { label: 'Почему ошибка и как починить', icon: 'alert', prompt: 'Найди ошибку в этом выводе, объясни причину и дай пошаговое исправление командами.' },
      { label: 'Объяснить команду', icon: 'code', prompt: 'Разбери последнюю введённую команду по частям: что делает каждый флаг. Есть ли риски?' },
      { label: 'Сохранить как заметку', icon: 'note', chat: true, prompt: 'Сохрани из этого вывода терминала полезное (команды и что они делают) в заметку в папку «Сервер».' },
    ] });
  }
  W.aiCtx.terminal = () => ({ label: where(), text: 'Открыт SSH-терминал ' + where() + '. Последний вывод:\n' + screenText().slice(-6000),
    chips: [{ label: 'Что на экране?', prompt: 'Что происходит в терминале? Объясни.' }, { label: 'Как починить?', prompt: 'Видишь ошибку в терминале? Как починить?' }] });

  function zoom(d) {
    const n = Math.max(9, Math.min(28, fontSize() + d));
    localStorage.setItem('ws:termFont', n);
    T.tabs.forEach((t) => t.emu.setFontSize(n));
  }
  const STATUS = { connecting: ['Подключаюсь…', 'warn'], live: ['', ''], reconnecting: ['Связь пропала — переподключаюсь…', 'warn'], exited: ['Сессия завершена', ''], taken: ['Сессия открыта в другой вкладке', 'warn'] };
  function paint() {
    if (!ui) return;
    paintTabs();
    W.clear(ui.stage);
    if (!T.active) { ui.stage.append(emptyState()); paintStatus(); paintKeys(); return; }
    T.tabs.forEach((t) => { t.el.hidden = t !== T.active; ui.stage.append(t.el); });
    paintStatus(); paintKeys();
    requestAnimationFrame(() => { if (T.active) { T.active.emu.fit(); if (!W.isPhone()) T.active.emu.focus(); } });
  }
  function paintTabs() {
    if (!ui) return;
    ui.tabsEl.replaceChildren(...T.tabs.map((t, i) => h('div.t-tab' + (t === T.active ? '.on' : ''), { role: 'tab', 'aria-selected': String(t === T.active), title: t.title + (i < 9 ? ' · Alt+Shift+' + (i + 1) : ''),
      onclick: () => { T.active = t; paint(); } },
    h('i.t-st.' + t.status), h('span.ellipsis', t.title),
    h('button.t-x', { type: 'button', 'aria-label': 'Закрыть вкладку', onclick: (e) => { e.stopPropagation(); closeTab(t); } }, icon('x')))),
    h('button.t-new', { type: 'button', 'aria-label': 'Новая сессия', title: 'Новая сессия', onclick: (e) => newMenu(e.currentTarget) }, icon('plus')));
  }
  function paintStatus() {
    if (!ui) return;
    const t = T.active;
    const [text, kind] = t ? STATUS[t.status] || ['', ''] : ['', ''];
    ui.statusEl.className = 't-status' + (text ? ' on ' + kind : '');
    ui.statusEl.replaceChildren(...(text ? [t.status === 'connecting' || t.status === 'reconnecting' ? h('span.spin') : icon(t.status === 'exited' ? 'info' : 'alert'), h('span', text),
      t.status === 'reconnecting' ? h('button.btn.sm', { type: 'button', onclick: () => attach(t) }, 'Сейчас') : null,
      t.status === 'taken' ? h('button.btn.sm', { type: 'button', onclick: () => attach(t) }, 'Забрать сюда') : null,
      t.status === 'exited' ? h('button.btn.sm', { type: 'button', onclick: () => { const ho = W.hosts.list.find((x) => x.id === t.host); closeTab(t, true); if (ho) openTab(ho); } }, icon('refresh'), 'Заново') : null] : []));
  }
  /* панель клавиш (телефон и для удобства): Ctrl/Alt залипают до следующей клавиши */
  const KEYS = [['Esc', '\x1b'], ['Tab', '\t'], ['Ctrl', 'ctrl'], ['Alt', 'alt'], ['←', 'ArrowLeft'], ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['→', 'ArrowRight'],
    ['|', '|'], ['~', '~'], ['/', '/'], ['-', '-'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown'], ['^C', '\x03'], ['^D', '\x04'], ['^Z', '\x1a'], ['^L', '\x0c']];
  function paintKeys() {
    if (!ui) return;
    const t = T.active;
    ui.keys.hidden = !t;
    if (!t) return;
    ui.keys.replaceChildren(...KEYS.map(([label, v]) => h('button.t-key' + ((v === 'ctrl' && t.emu.mods.ctrl) || (v === 'alt' && t.emu.mods.alt) ? '.on' : ''), { type: 'button', tabindex: '-1',
      // не забираем фокус у поля ввода — клавиатура телефона не прячется
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => {
        const emu = t.emu;
        if (v === 'ctrl' || v === 'alt') emu.setMods({ [v]: !emu.mods[v] });
        else if (v.length > 1 && !v.startsWith('\x1b') && v !== '\t') emu.send(emu.key({ key: v, ctrlKey: emu.mods.ctrl, altKey: emu.mods.alt, shiftKey: false, metaKey: false }) || '');
        else emu.typed(v);
        if (v !== 'ctrl' && v !== 'alt' && (emu.mods.ctrl || emu.mods.alt)) emu.setMods({ ctrl: false, alt: false });
        emu.focus();
      } }, label)),
    h('button.t-key', { type: 'button', tabindex: '-1', title: 'Вставить', onpointerdown: (e) => e.preventDefault(), onclick: async () => {
      try { const s = await navigator.clipboard.readText(); if (s) t.emu.paste(s); } catch { W.toast('Браузер не дал прочитать буфер — вставь долгим нажатием', 'bad'); }
    } }, icon('copy')));
  }
  function emptyState() {
    const hosts = W.hosts.list;
    return h('div.empty.t-empty', h('div.tile-ic', icon('terminal')), h('h3', 'Терминал'),
      h('p', hosts.length ? 'Выбери сервер — откроется SSH-сессия. Она не оборвётся, если закрыть вкладку или пропадёт сеть: вернёшься к тому же экрану.' : 'Добавь сервер с SSH — свой VPS (адрес 127.0.0.1) или любой другой. Пароль или ключ можно взять из хранилища паролей.'),
      hosts.length ? h('div.t-hosts', hosts.map((x) => h('button.t-host.glass', { type: 'button', onclick: () => openTab(x) }, icon('server'), h('div.grow', h('b', x.name), h('span', x.user + '@' + x.host + (x.port !== 22 ? ':' + x.port : ''))), icon('right')))) : null,
      h('button.btn' + (hosts.length ? '' : '.primary'), { type: 'button', onclick: () => W.hosts.sheet(null, (ho) => openTab(ho)) }, icon('plus'), 'Добавить сервер'));
  }
  function newMenu(anchor) {
    W.menu(anchor, [...W.hosts.list.map((x) => ({ icon: 'server', label: x.name, onClick: () => openTab(x) })), W.hosts.list.length ? '-' : null,
      { icon: 'plus', label: 'Добавить сервер', onClick: () => W.hosts.sheet(null, (ho) => openTab(ho)) }]);
  }

  /* ---------- сохранённые команды ---------- */
  async function loadSnippets() { if (!T.snippets) { try { T.snippets = (await api.get('term/snippets')).snippets; } catch { T.snippets = []; } } return T.snippets; }
  async function snippetsMenu(anchor) {
    const list = await loadSnippets();
    const t = T.active;
    W.menu(anchor, [...list.map((s) => ({ icon: s.run ? 'zap' : 'code', label: s.name || s.cmd.slice(0, 40), onClick: () => { if (!t || t.status !== 'live') return W.toast('Нет открытой сессии', 'bad'); t.emu.paste(s.cmd); if (s.run) t.emu.send('\r'); t.emu.focus(); } })),
      list.length ? '-' : null, { icon: 'edit', label: 'Настроить команды…', onClick: snippetsSheet }]);
  }
  async function snippetsSheet() {
    const list = (await loadSnippets()).map((x) => ({ ...x }));
    const box = h('div.t-snips');
    const paintList = () => box.replaceChildren(...list.map((s, i) => h('div.t-snip',
      h('input.input.sm', { placeholder: 'Название', value: s.name, oninput: (e) => { s.name = e.target.value; } }),
      h('textarea.input.sm.mono', { placeholder: 'команда', rows: '1', oninput: (e) => { s.cmd = e.target.value; } }, s.cmd),
      h('label.v-check.sm', { title: 'Сразу выполнить (Enter)' }, h('input', { type: 'checkbox', checked: s.run, onchange: (e) => { s.run = e.target.checked; } }), h('span', 'Enter')),
      h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить', onclick: () => { list.splice(i, 1); paintList(); } }, icon('x')))),
    h('button.btn.ghost.sm', { type: 'button', style: { justifySelf: 'start' }, onclick: () => { list.push({ name: '', cmd: '', run: true }); paintList(); } }, icon('plus'), 'Добавить команду'));
    if (!list.length) list.push({ name: 'Логи Workspace', cmd: 'journalctl -fu workspace', run: true }, { name: 'Место на диске', cmd: 'df -h /', run: true }, { name: 'Обновить систему', cmd: 'sudo apt update && sudo apt upgrade', run: false });
    paintList();
    W.sheet({ title: 'Сохранённые команды', wide: true, body: [h('p.muted', 'Вставляются в активную сессию. С галочкой «Enter» — сразу выполняются.'), box],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => {
        try { T.snippets = (await api.put('term/snippets', { snippets: list })).snippets; close(); W.toast('Сохранено', 'ok'); } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
  }

  W.termCommands = () => [
    ...W.hosts.list.map((x) => ({ group: 'Терминал', icon: 'terminal', label: 'Терминал: ' + x.name, run: () => { W.go('#/m/terminal'); setTimeout(() => openTab(x), 50); } })),
    ...T.tabs.map((t) => ({ group: 'Терминал', icon: 'terminal', label: 'Вкладка: ' + t.title, run: () => { T.active = t; W.go('#/m/terminal'); } })),
  ];
})();
