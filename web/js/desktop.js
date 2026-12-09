/* Workspace — Рабочий стол: свой оконный менеджер поверх Workspace.
 * Окна — наши разделы и терминалы (каждое окно — тот же Workspace в iframe без меню, ?embed=1), «Магазин» программ
 * (apt через root-службу, установка — с кодом 2FA) и «Оформление». Окна двигаются, тянутся за края и углы,
 * прилипают к половинам и на весь экран, сворачиваются; четыре рабочих стола; всё раскладывается как было
 * после перезагрузки. Панель задач: меню с поиском, рабочие столы, окна, колокольчик, часы. Блокировка — паролем.
 * Горячие клавиши (работают и внутри окон): Alt+` — следующее окно, Alt+W — закрыть, Alt+M — свернуть,
 * Alt+↑ — развернуть, Alt+← / → — половина экрана, Alt+1…4 — рабочий стол (с Shift — перенести окно),
 * Alt+Enter — терминал, Alt+D — меню, Alt+L — заблокировать. */
(function () {
  'use strict';
  const W = window.W;
  if (W.embed) return;
  const { h, icon, api } = W;

  const KEY = 'ws:desk', LOCK = 'ws:desk-locked';
  const BAR = 48, MIN_W = 320, MIN_H = 200;
  const WALLS = [
    ['graphite', 'Графит'], ['dusk', 'Сумерки'], ['aurora', 'Сияние'], ['grid', 'Сетка'], ['steel', 'Сталь'], ['ember', 'Угли'], ['black', 'Чёрный'],
  ];
  const D = { el: null, area: null, open: false, wins: [], ws: 1, z: 10, focus: null, wall: 'graphite', entered: null, sudo: 0, sudoAt: 0, apt: true, job: null, launcher: null, store: null, apps: null, appsAt: 0, locked: false };
  const small = () => innerWidth < 700;
  const uid = () => Math.random().toString(36).slice(2, 10);

  /* ---------- приложения ---------- */
  function appMeta(app, params = {}) {
    if (app === 'term') return { title: params.title || 'Терминал', icon: 'terminal' };
    if (app === 'store') return { title: 'Магазин', icon: 'package' };
    if (app === 'gui') return { title: params.title || 'Программа', icon: 'monitor' };
    if (app === 'look') return { title: 'Оформление', icon: 'image' };
    const m = W.mod(app.slice(2));
    return m ? { title: m.title, icon: m.icon } : { title: 'Окно', icon: 'grid' };
  }
  function frameSrc(win) {
    if (win.app === 'term') {
      const q = new URLSearchParams({ embed: '1' });
      for (const k of ['sid', 'host', 'run']) if (win.params[k]) q.set(k, win.params[k]);
      return '/?' + q + '#/m/terminal';
    }
    const m = W.mod(win.app.slice(2));
    return '/?embed=1' + (win.hash || (m ? W.modHash(m) : '#/'));
  }

  /* ---------- сохранение раскладки ---------- */
  let saveT = 0;
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify({ wall: D.wall, ws: D.ws, wins: D.wins.map((w) => ({ id: w.id, app: w.app, params: w.params, hash: w.hash, title: w.title, x: w.x, y: w.y, w: w.w, h: w.h, max: w.max, snap: w.snap, min: w.min, ws: w.ws, z: w.z })) }));
      } catch { /* переполнено — не страшно */ }
    }, 150);
  }
  function load() {
    let s = null; try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* */ }
    return s && typeof s === 'object' ? s : {};
  }

  /* ---------- окна ---------- */
  const areaSize = () => ({ w: D.area.clientWidth, h: D.area.clientHeight });
  function place(win) {
    const A = areaSize();
    let x = win.x, y = win.y, w = win.w, hh = win.h;
    if (win.max || small()) { x = 0; y = 0; w = A.w; hh = A.h; }
    else if (win.snap === 'l' || win.snap === 'r') { w = Math.floor(A.w / 2); hh = A.h; y = 0; x = win.snap === 'l' ? 0 : A.w - w; }
    else {
      w = Math.max(MIN_W, Math.min(w, A.w)); hh = Math.max(MIN_H, Math.min(hh, A.h));
      x = Math.max(-w + 80, Math.min(x, A.w - 80)); y = Math.max(0, Math.min(y, A.h - 34));
      win.x = x; win.y = y; win.w = w; win.h = hh;
    }
    Object.assign(win.el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: hh + 'px', zIndex: win.z });
    win.el.classList.toggle('max', !!win.max || small());
    win.el.classList.toggle('snap', !!win.snap && !win.max);
    win.el.hidden = !!win.min || win.ws !== D.ws;
  }
  function openWin(app, params = {}, saved) {
    const meta = appMeta(app, params);
    const A = areaSize(), n = D.wins.filter((x) => x.ws === D.ws).length;
    const w0 = Math.min(1100, Math.round(A.w * 0.68)), h0 = Math.min(760, Math.round(A.h * 0.78));
    const win = Object.assign({ id: uid(), app, params: { ...params }, hash: null, title: meta.title, ws: D.ws, min: false, max: false, snap: null,
      x: Math.max(8, Math.round((A.w - w0) / 2) + (n % 6) * 28 - 70), y: Math.max(8, Math.round((A.h - h0) / 2) + (n % 6) * 28 - 60), w: w0, h: h0, z: ++D.z }, saved || {});
    if (saved) D.z = Math.max(D.z, win.z || 0);
    const titleEl = h('span.dw-title.ellipsis', win.title);
    const icEl = h('span.dw-ic', icon(meta.icon));
    const btn = (ic, label, fn, cls = '') => h('button.dw-btn' + cls, { type: 'button', 'aria-label': label, title: label, onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); fn(); } }, icon(ic));
    const sndBtn = app === 'gui' ? btn(params.mute === '1' ? 'volumeX' : 'volume', 'Звук', () => guiMute(win), '.dw-snd') : null;
    const bar = h('div.dw-bar', icEl, titleEl, sndBtn,
      btn('down', 'Свернуть (Alt+M)', () => minimize(win)),
      btn('square', 'Развернуть (Alt+↑)', () => toggleMax(win)),
      btn('x', 'Закрыть (Alt+W)', () => closeWin(win), '.dw-close'));
    const body = h('div.dw-body');
    const el = h('section.dw', { role: 'dialog', 'aria-label': win.title, dataset: { id: win.id, app } }, bar, body,
      ...['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h('i.dw-rs.dw-' + d, { dataset: { d } })));
    Object.assign(win, { el, body, titleEl, icEl, sndBtn });
    D.wins.push(win);
    D.area.append(el);
    // содержимое
    if (app === 'store') body.append(storeView(win));
    else if (app === 'look') body.append(lookView());
    else if (app === 'gui') body.append(guiView(win));
    else {
      const fr = h('iframe.dw-frame', { src: frameSrc(win), title: win.title, allow: 'clipboard-read; clipboard-write; fullscreen' });
      win.frame = fr;
      fr.addEventListener('desk', (e) => onFrameMsg(win, e.detail || {}));
      fr.addEventListener('load', () => hookFrame(win));
      body.append(fr);
    }
    // перетаскивание и размеры
    bar.addEventListener('pointerdown', (e) => startMove(win, e));
    bar.addEventListener('dblclick', () => toggleMax(win));
    el.querySelectorAll('.dw-rs').forEach((r) => r.addEventListener('pointerdown', (e) => startResize(win, e, r.dataset.d)));
    el.addEventListener('pointerdown', () => focusWin(win), true);
    place(win);
    if (!saved || !win.min) focusWin(win);
    paintBar(); save();
    return win;
  }
  function hookFrame(win) {
    // клик и горячие клавиши внутри окна (тот же сайт — можем слушать его документ)
    try {
      const cw = win.frame.contentWindow;
      cw.addEventListener('pointerdown', () => focusWin(win), true);
      cw.addEventListener('focus', () => focusWin(win));
    } catch { /* окно с другого адреса — не наше */ }
  }
  function onFrameMsg(win, m) {
    if (m.type === 'title' && m.title) {
      win.title = m.title; win.titleEl.textContent = m.title; win.el.setAttribute('aria-label', m.title);
      if (m.icon) win.icEl.replaceChildren(icon(m.icon));
      if (m.hash && win.app !== 'term') win.hash = m.hash;
      paintBar(); save();
    } else if (m.type === 'term' && m.sid) {
      win.params.sid = m.sid; if (m.host) win.params.host = m.host;
      save();
    }
  }
  function focusWin(win) {
    if (!win || D.locked) return;
    if (D.focus !== win) {
      D.focus = win;
      if (win.z < D.z) { win.z = ++D.z; win.el.style.zIndex = win.z; }
      D.wins.forEach((x) => x.el.classList.toggle('on', x === win));
      paintBar(); save();
    }
    if (win.frame) { try { if (!win.frame.contentDocument.hasFocus()) win.frame.contentWindow.focus(); } catch { /* */ } }
    if (win.gui && win.gui.rfb) { try { win.gui.rfb.focus(); } catch { /* */ } guiPaste(win); }
  }
  function topWin() { return D.wins.filter((x) => x.ws === D.ws && !x.min).sort((a, b) => b.z - a.z)[0] || null; }
  function minimize(win) {
    win.min = true; place(win);
    if (D.focus === win) { D.focus = null; win.el.classList.remove('on'); const t = topWin(); if (t) focusWin(t); }
    paintBar(); save();
  }
  function restore(win) {
    if (win.ws !== D.ws) switchWs(win.ws);
    win.min = false; place(win); focusWin(win); paintBar(); save();
  }
  function toggleMax(win) { win.max = !win.max; if (win.max) win.snap = null; place(win); save(); }
  function snapTo(win, side) {
    if (win.snap === side && !win.max) win.snap = null; else { win.snap = side; win.max = false; }
    place(win); save();
  }
  /** закрыть: терминал — завершить сессию (спросим, если она живая); несохранённое в разделе — спросим */
  async function closeWin(win, force) {
    if (!force) {
      let busy = false;
      try { const cw = win.frame && win.frame.contentWindow; busy = !!(cw && cw.W && cw.W.tabs && cw.W.tabs.list().some((t) => t.view && t.view.tabBusy && t.view.tabBusy())); } catch { /* */ }
      if (win.app === 'gui' && win.gui && win.gui.live) busy = true; // программа запущена — несохранённое в ней пропадёт
      if (busy && !(await W.confirm('Закрыть «' + win.title + '»?', 'В окне есть несохранённое или запущенное — оно пропадёт.', 'Закрыть', true))) return;
    }
    if (win.app === 'term' && win.params.sid) api.del('term/sessions/' + win.params.sid).catch(() => {});
    if (win.app === 'gui') guiStop(win);
    if (win.app === 'store' && D.store && D.store.win === win) D.store = null;
    win.el.remove();
    D.wins.splice(D.wins.indexOf(win), 1);
    if (D.focus === win) { D.focus = null; const t = topWin(); if (t) focusWin(t); }
    paintBar(); save();
  }
  function cycle(dir) {
    const list = D.wins.filter((x) => x.ws === D.ws).sort((a, b) => a.z - b.z);
    if (!list.length) return;
    const i = list.indexOf(D.focus);
    const next = i < 0 ? list[list.length - 1] : dir > 0 ? list[(i - 1 + list.length) % list.length] : list[0];
    // вперёд — то, что лежит под текущим; назад — самое нижнее наверх
    if (next.min) next.min = false;
    place(next); focusWin(next); paintBar();
  }
  function switchWs(n) {
    if (n === D.ws) return;
    D.ws = n; D.focus = null;
    D.wins.forEach(place);
    const t = topWin(); if (t) focusWin(t);
    paintBar(); save();
  }
  function moveToWs(win, n) {
    win.ws = n; place(win);
    if (D.focus === win) { D.focus = null; const t = topWin(); if (t) focusWin(t); }
    paintBar(); save();
    W.toast('Окно перенесено на рабочий стол ' + n, 'ok');
  }

  /* перетаскивание: к левому или правому краю — половина экрана, к верхнему — во весь экран */
  function startMove(win, e) {
    if (e.button !== 0 || small()) return;
    e.preventDefault();
    focusWin(win);
    const A = D.area.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    let ox = win.x, oy = win.y, moved = false, snap = null;
    const bar = e.currentTarget; bar.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!moved) {
        moved = true; D.el.classList.add('dragging');
        if (win.max || win.snap) {
          // отрываем от края: окно прежнего размера под курсором
          const ratio = (sx - A.left - win.el.offsetLeft) / win.el.offsetWidth;
          win.max = false; win.snap = null;
          ox = Math.round(sx - A.left - win.w * ratio); oy = 0; place(win);
        }
      }
      win.x = ox + dx; win.y = oy + dy; place(win);
      const px = ev.clientX - A.left, py = ev.clientY - A.top;
      snap = px <= 6 ? 'l' : px >= A.width - 6 ? 'r' : py <= 4 ? 'max' : null;
      showSnap(snap);
    };
    const up = () => {
      bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up);
      D.el.classList.remove('dragging'); showSnap(null);
      if (snap === 'max') { win.max = true; win.snap = null; } else if (snap) { win.snap = snap; win.max = false; }
      place(win); save();
    };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  }
  function showSnap(s) {
    const p = D.snapEl;
    if (!s) { p.hidden = true; return; }
    const A = areaSize();
    p.hidden = false;
    Object.assign(p.style, s === 'max' ? { left: '6px', top: '6px', width: (A.w - 12) + 'px', height: (A.h - 12) + 'px' }
      : { left: (s === 'l' ? 6 : A.w / 2 + 3) + 'px', top: '6px', width: (A.w / 2 - 9) + 'px', height: (A.h - 12) + 'px' });
  }
  function startResize(win, e, d) {
    if (e.button !== 0 || small()) return;
    e.preventDefault(); e.stopPropagation();
    focusWin(win);
    if (win.max || win.snap) { const r = win.el; win.x = r.offsetLeft; win.y = r.offsetTop; win.w = r.offsetWidth; win.h = r.offsetHeight; win.max = false; win.snap = null; }
    const s = { x: e.clientX, y: e.clientY, l: win.x, t: win.y, w: win.w, h: win.h };
    const t = e.currentTarget; t.setPointerCapture(e.pointerId);
    D.el.classList.add('dragging');
    const move = (ev) => {
      const dx = ev.clientX - s.x, dy = ev.clientY - s.y;
      if (d.includes('e')) win.w = Math.max(MIN_W, s.w + dx);
      if (d.includes('s')) win.h = Math.max(MIN_H, s.h + dy);
      if (d.includes('w')) { const nw = Math.max(MIN_W, s.w - dx); win.x = s.l + s.w - nw; win.w = nw; }
      if (d.includes('n')) { const nh = Math.max(MIN_H, s.h - dy); win.y = Math.max(0, s.t + s.h - nh); win.h = s.t + s.h - win.y; }
      place(win);
    };
    const up = () => { t.removeEventListener('pointermove', move); t.removeEventListener('pointerup', up); t.removeEventListener('pointercancel', up); D.el.classList.remove('dragging'); save(); };
    t.addEventListener('pointermove', move); t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up);
  }

  /* ---------- горячие клавиши ---------- */
  function hotkey(e) {
    if (!D.open || !e.altKey || e.ctrlKey || e.metaKey) return;
    if (D.locked) return;
    const f = D.focus, k = e.code;
    let done = true;
    if (k === 'Backquote') cycle(e.shiftKey ? -1 : 1);
    else if (/^Digit[1-4]$/.test(k)) { const n = +k.slice(5); if (e.shiftKey) { if (f) moveToWs(f, n); } else switchWs(n); }
    else if (e.shiftKey) done = false;
    else if (k === 'KeyW') { if (f) closeWin(f); }
    else if (k === 'KeyM') { if (f) minimize(f); }
    else if (k === 'ArrowUp') { if (f) toggleMax(f); }
    else if (k === 'ArrowDown') { if (f) { if (f.max || f.snap) { f.max = false; f.snap = null; place(f); save(); } else minimize(f); } }
    else if (k === 'ArrowLeft') { if (f) snapTo(f, 'l'); }
    else if (k === 'ArrowRight') { if (f) snapTo(f, 'r'); }
    else if (k === 'Enter') openWin('term');
    else if (k === 'KeyD') toggleLauncher();
    else if (k === 'KeyL') lock();
    else done = false;
    if (done) { e.preventDefault(); e.stopImmediatePropagation(); }
  }
  addEventListener('keydown', hotkey, true);

  /* ---------- панель задач ---------- */
  function paintBar() {
    if (!D.el) return;
    const list = D.wins.filter((x) => x.ws === D.ws);
    D.winsEl.replaceChildren(...list.map((w) => h('button.db-win' + (w === D.focus && !w.min ? '.on' : '') + (w.min ? '.min' : ''), { type: 'button', title: w.title,
      onclick: () => { if (w.min) restore(w); else if (w === D.focus) minimize(w); else focusWin(w); },
      onauxclick: (e) => { if (e.button === 1) closeWin(w); } },
    h('span.db-ic', icon(appMeta(w.app, w.params).icon)), h('span.ellipsis', w.title))));
    D.wsEl.querySelectorAll('button').forEach((b, i) => {
      b.classList.toggle('on', i + 1 === D.ws);
      b.classList.toggle('has', D.wins.some((x) => x.ws === i + 1));
    });
  }
  function paintTray() {
    if (!D.el) return;
    const left = Math.max(0, D.sudo - (Date.now() - D.sudoAt));
    D.sudoEl.hidden = left <= 0;
    D.sudoEl.querySelector('span:last-child').textContent = Math.ceil(left / 60e3) + ' мин';
    D.jobEl.hidden = !(D.job && D.job.busy);
    const d = new Date();
    D.clockEl.replaceChildren(h('b', d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })), h('span', d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' })));
    if (D.lockClock) D.lockClock.replaceChildren(h('b', d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })), h('span', d.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })));
  }

  /* ---------- меню (Alt+D) ---------- */
  async function programs() {
    if (D.apps && Date.now() - D.appsAt < 60e3) return D.apps;
    const [a, f] = await Promise.all([api.get('desktop/apps').catch(() => ({ items: [] })), api.get('desktop/apt/featured').catch(() => ({ items: [] }))]);
    const seen = new Set(), out = [];
    for (const x of f.items) if (x.installed && x.run) { seen.add(x.pkg); out.push({ name: x.name, d: x.d, run: x.run, term: !x.gui }); }
    for (const x of a.items) if (!seen.has(x.id)) out.push({ name: x.name, d: x.comment, run: x.exec, term: x.terminal });
    D.apps = out; D.appsAt = Date.now();
    return out;
  }
  function toggleLauncher() {
    if (D.launcher) { closeLauncher(); return; }
    const inp = h('input.dl-in', { placeholder: 'Раздел, программа или команда…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Поиск' });
    const list = h('div.dl-list');
    const pop = h('div.dl.glass', { role: 'dialog', 'aria-label': 'Меню' }, h('div.dl-top', icon('search'), inp, h('kbd', 'Alt D')), list,
      h('div.dl-foot', h('div.avatar', W.user.username.slice(0, 1)), h('b.grow.ellipsis', W.user.username),
        h('button.icon-btn.sm', { type: 'button', title: 'Заблокировать (Alt+L)', 'aria-label': 'Заблокировать', onclick: () => { closeLauncher(); lock(); } }, icon('lock')),
        h('button.icon-btn.sm', { type: 'button', title: 'Выйти из рабочего стола', 'aria-label': 'Выйти из рабочего стола', onclick: () => { closeLauncher(); exit(); } }, icon('logout'))));
    D.launcher = { el: pop };
    D.el.querySelector('.db-start').classList.add('on');
    D.el.append(pop);
    let items = [], sel = 0, progs = [];
    const base = () => [
      ...W.MODULES.filter((m) => m.group && m.id !== 'terminal').map((m) => ({ g: 'Разделы', ic: m.icon, label: m.title, run: () => openWin('m:' + m.id) })),
      { g: 'Система', ic: 'terminal', label: 'Терминал', hint: 'Alt+Enter', run: () => openWin('term') },
      { g: 'Система', ic: 'package', label: 'Магазин программ', run: () => openSingle('store') },
      { g: 'Система', ic: 'image', label: 'Оформление и обои', run: () => openSingle('look') },
      { g: 'Система', ic: 'settings', label: 'Настройки Workspace', run: () => openWin('m:settings') },
      ...progs.map((p) => ({ g: 'Программы', ic: p.term ? 'terminal' : 'monitor', label: p.name, sub: p.d, run: () => openWin(p.term ? 'term' : 'gui', { run: p.run, title: p.name }) })),
    ];
    const draw = () => {
      const q = inp.value.trim().toLowerCase();
      items = base().filter((x) => !q || (x.label + ' ' + (x.sub || '')).toLowerCase().includes(q));
      if (q && /^[\w./~-]/.test(q) && q.length > 1) items.push({ g: 'Команда', ic: 'zap', label: 'Выполнить в терминале: ' + inp.value.trim(), run: () => openWin('term', { run: inp.value.trim(), title: inp.value.trim() }) });
      sel = Math.min(sel, Math.max(0, items.length - 1));
      let g = null;
      list.replaceChildren(...items.flatMap((x, i) => {
        const out = [];
        if (x.g !== g) { g = x.g; out.push(h('div.dl-g', g)); }
        out.push(h('button.dl-item' + (i === sel ? '.on' : '') + (x.dis ? '.dis' : ''), { type: 'button', onmousemove: () => { if (sel !== i) { sel = i; draw(); } }, onclick: () => run(i) },
          icon(x.ic), h('span.grow', h('b.ellipsis', x.label), x.sub ? h('span.ellipsis', x.sub) : null), x.hint ? h('kbd', x.hint) : null));
        return out;
      }));
      if (!items.length) list.append(h('div.dl-empty', 'Ничего не нашлось. Новые программы — в «Магазине».'));
      const on = list.querySelector('.dl-item.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const run = (i) => { const x = items[i]; if (!x) return; if (x.dis) { W.toast('Графические программы появятся на следующем этапе — пока открываются консольные', ''); return; } closeLauncher(); x.run(); };
    inp.addEventListener('input', () => { sel = 0; draw(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeLauncher(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); draw(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
    });
    draw(); inp.focus();
    programs().then((p) => { progs = p; if (D.launcher && D.launcher.el === pop) draw(); });
    setTimeout(() => document.addEventListener('pointerdown', outsideLauncher, true), 0);
  }
  const outsideLauncher = (e) => { if (D.launcher && !D.launcher.el.contains(e.target) && !e.target.closest('.db-start')) closeLauncher(); };
  function closeLauncher() { if (!D.launcher) return; D.launcher.el.remove(); D.launcher = null; if (D.el) D.el.querySelector('.db-start').classList.remove('on'); document.removeEventListener('pointerdown', outsideLauncher, true); }
  /** окно, которое бывает одно (Магазин, Оформление): уже открыто — показать */
  function openSingle(app) {
    const w = D.wins.find((x) => x.app === app);
    if (w) { restore(w); return w; }
    return openWin(app);
  }


  /* ---------- графические программы ----------
   * Программа работает на сервере в своём X-сервере (Xvnc), картинку рисует noVNC. Подключение — по SSH
   * к тому же серверу, что и терминал (свой VPS по умолчанию). Сессия переживает перезагрузку страницы. */
  let RFB = null;
  const guiUrl = (q) => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/desktop/gui/ws' + (q || '');
  /** канал для noVNC: двоичные кадры — ему, служебные текстовые (выход программы) — нам */
  class Chan {
    constructor(ws, onText) {
      this.ws = ws; ws.binaryType = 'arraybuffer'; this.protocol = ''; this.onopen = null; this.onmessage = null; this.onclose = null; this.onerror = null;
      ws.onmessage = (e) => { if (typeof e.data === 'string') { try { onText(JSON.parse(e.data)); } catch { /* */ } return; } if (this.onmessage) this.onmessage(e); };
      ws.onclose = (e) => { if (this.onclose) this.onclose(e); };
      ws.onerror = (e) => { if (this.onerror) this.onerror(e); };
    }
    get readyState() { return this.ws.readyState; }
    get binaryType() { return this.ws.binaryType; }
    set binaryType(v) { this.ws.binaryType = v; }
    send(d) { this.ws.send(d); }
    close() { this.ws.close(); }
  }
  function guiView(win) {
    const screen = h('div.gv-screen');
    const st = h('div.gv-st');
    win.gui = { screen, st, rfb: null, ws: null, live: false, tries: 0 };
    requestAnimationFrame(() => guiStart(win));
    return h('div.gv', screen, st);
  }
  function guiStatus(win, text, kind, buttons) {
    const g = win.gui; if (!g) return;
    g.st.hidden = !text;
    if (!text) return;
    g.st.className = 'gv-st ' + (kind || '');
    g.st.replaceChildren(h('div.gv-card', kind === 'wait' ? h('span.spin') : icon(kind === 'bad' ? 'alert' : 'monitor'), h('p', text), buttons && buttons.length ? h('div.row', buttons) : null));
  }
  const gBtn = (label, ic, fn, cls = '') => h('button.btn.sm' + cls, { type: 'button', onclick: fn }, icon(ic), label);
  async function guiStart(win) {
    const g = win.gui; if (!g || !win.el.isConnected) return;
    guiStatus(win, 'Запускаю «' + win.title + '»…', 'wait');
    if (!RFB) {
      try { RFB = (await import('/novnc/core/rfb.js')).default; }
      catch { guiStatus(win, 'На сервере Workspace нет noVNC — он рисует программы в окне. Обнови Workspace (install.sh ставит пакет novnc).', 'bad', [gBtn('Ещё раз', 'refresh', () => guiStart(win))]); return; }
    }
    if (win.params.gid) {
      const ws = new WebSocket(guiUrl('?id=' + encodeURIComponent(win.params.gid)));
      g.ws = ws;
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        const m = JSON.parse(e.data);
        if (m.t === 'ready') guiConnect(win, ws);
        else if (m.t === 'exit' || (m.t === 'error' && m.code === 'gone')) guiEnded(win, m);
        else if (m.t === 'error') guiStatus(win, m.msg, 'bad', [gBtn('Ещё раз', 'refresh', () => guiStart(win))]);
      };
      ws.onclose = () => { if (g.ws === ws && !g.rfb && !g.ended) guiRetry(win); };
      return;
    }
    if (!win.params.run) { guiStatus(win, 'Не знаю, какую программу запустить', 'bad'); return; }
    const list = await W.hosts.refresh().catch(() => []);
    const ho = list.find((x) => x.id === win.params.host) || list.find((x) => /^(127\.0\.0\.1|localhost|::1)$/.test(x.host)) || list[0];
    if (!ho) { guiStatus(win, 'Программы запускаются на сервере по SSH. Добавь свой сервер (адрес 127.0.0.1 — этот же VPS).', '', [gBtn('Добавить сервер', 'plus', () => W.hosts.sheet(null, (x) => { win.params.host = x.id; guiStart(win); }), '.primary')]); return; }
    let lastErr = null, readyMsg = null, ws = null;
    const okk = await W.hosts.withTrust(ho, (creds, trust) => new Promise((resolve, reject) => {
      ws = new WebSocket(guiUrl());
      g.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ t: 'open', host: ho.id, ...creds, trust, cmd: win.params.run, w: Math.round(g.screen.clientWidth), h: Math.round(g.screen.clientHeight) }));
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        const m = JSON.parse(e.data);
        if (m.t === 'ready') { readyMsg = m; resolve(); }
        else if (m.t === 'error') { lastErr = Object.assign(new Error(m.msg), { code: m.code, data: m.data }); reject(lastErr); }
        else if (m.t === 'exit') { readyMsg = m; resolve(); }
      };
      ws.onclose = () => { if (!readyMsg) reject(lastErr || Object.assign(new Error('Соединение прервалось'), { code: 'net' })); };
    })).catch(() => false);
    if (!win.gui) { if (ws) ws.close(); return; }
    if (!okk || !readyMsg) {
      const missing = lastErr && lastErr.code === 'gui-missing';
      guiStatus(win, lastErr ? lastErr.message : 'Не запустилось', 'bad', [missing ? gBtn('Открыть «Магазин»', 'package', () => openSingle('store'), '.primary') : null, gBtn('Ещё раз', 'refresh', () => guiStart(win))].filter(Boolean));
      return;
    }
    if (readyMsg.t === 'exit') { guiEnded(win, readyMsg); return; }
    win.params.gid = readyMsg.id; win.params.host = readyMsg.host; save();
    guiConnect(win, ws);
  }
  function guiConnect(win, ws) {
    const g = win.gui; if (!g) { ws.close(); return; }
    g.screen.replaceChildren();
    const chan = new Chan(ws, (m) => { if (m.t === 'exit') guiEnded(win, m); });
    let rfb;
    try { rfb = new RFB(g.screen, chan, { shared: true }); } catch (e) { guiStatus(win, 'noVNC: ' + e.message, 'bad'); return; }
    ws.send(JSON.stringify({ t: 'go' }));
    g.rfb = rfb;
    rfb.scaleViewport = false; rfb.resizeSession = true; rfb.clipViewport = false; rfb.background = '#0a0a0b';
    rfb.addEventListener('connect', () => { g.live = true; g.tries = 0; guiStatus(win, ''); if (D.focus === win) rfb.focus(); guiAudio(win); });
    rfb.addEventListener('disconnect', () => { g.rfb = null; g.live = false; guiAudioStop(win); if (!g.ended && win.gui) guiRetry(win); });
    // буфер обмена: скопировал в программе — лежит и в твоём буфере
    rfb.addEventListener('clipboard', (e) => { g.clip = e.detail.text; if (navigator.clipboard) navigator.clipboard.writeText(e.detail.text).catch(() => {}); });
  }
  /* ---------- звук программы ----------
   * Сервер присылает PCM (48 кГц, 16 бит, стерео) отдельным WebSocket; играет AudioWorklet (web/js/gui-audio.js).
   * Один AudioContext на все окна; браузер включает звук только после действия человека — первый клик или клавиша. */
  const SND = { ctx: null, ready: null };
  function audioCtx() {
    if (SND.ready) return SND.ready;
    SND.ready = (async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !window.AudioWorkletNode) throw new Error('Браузер не умеет играть звук отсюда');
      const ctx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('/js/gui-audio.js?v=45');
      SND.ctx = ctx;
      const wake = () => { if (ctx.state !== 'running') ctx.resume().then(paintSnd).catch(() => {}); };
      for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, wake, true);
      ctx.addEventListener('statechange', paintSnd);
      return ctx;
    })();
    SND.ready.catch(() => { SND.ready = null; });
    return SND.ready;
  }
  /** значок звука: выключен, ждёт клика (браузер не дал играть), играет, нет звука на сервере */
  function paintSnd() {
    for (const win of D.wins) {
      const b = win.sndBtn, g = win.gui; if (!b) continue;
      const muted = win.params.mute === '1', a = g && g.audio;
      const why = g && g.noaudio;
      b.replaceChildren(icon(muted || why ? 'volumeX' : 'volume'));
      const wait = !muted && !why && a && SND.ctx && SND.ctx.state !== 'running';
      b.classList.toggle('wait', !!wait);
      b.classList.toggle('off', !!(muted || why));
      b.title = muted ? 'Звук выключен — включить' : why ? (why === 'root' ? 'Без звука: программа работает от root. Обнови Workspace (install.sh заведёт пользователя wsdesk)' : why === 'missing' ? 'Без звука: на сервере нет PulseAudio — в «Магазине» нажми «Включить графику»' : 'Без звука: PulseAudio не запустился')
        : wait ? 'Нажми в окно — браузер включит звук' : 'Звук включён — выключить';
      b.setAttribute('aria-label', b.title);
    }
  }
  function guiMute(win) {
    if (win.params.mute === '1') { delete win.params.mute; save(); if (win.gui && win.gui.live) guiAudio(win); else paintSnd(); audioCtx().then((c) => c.resume()).catch(() => {}); }
    else { win.params.mute = '1'; save(); guiAudioStop(win); paintSnd(); }
  }
  async function guiAudio(win) {
    const g = win.gui; if (!g || !win.params.gid || win.params.mute === '1' || g.audio) { paintSnd(); return; }
    const a = g.audio = { ws: null, node: null, stats: null, stop: false };
    let ctx;
    try { ctx = await audioCtx(); } catch (e) { g.audio = null; g.noaudio = 'browser'; paintSnd(); return; }
    if (a.stop) return;
    const ws = a.ws = new WebSocket(guiUrl('').replace('/gui/ws', '/gui/audio') + '?id=' + encodeURIComponent(win.params.gid));
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') { if (a.node) a.node.port.postMessage(e.data, [e.data]); return; }
      const m = JSON.parse(e.data);
      if (m.t === 'audio') {
        g.noaudio = null;
        a.node = new AudioWorkletNode(ctx, 'ws-pcm', { numberOfInputs: 0, outputChannelCount: [2] });
        a.node.port.onmessage = (ev) => { a.stats = ev.data; };
        a.node.connect(ctx.destination);
        paintSnd();
      } else if (m.t === 'noaudio') { g.noaudio = m.why || 'missing'; paintSnd(); }
    };
    ws.onclose = () => {
      if (a.node) { try { a.node.disconnect(); } catch { /* */ } a.node = null; }
      if (g.audio === a) g.audio = null;
      // оборвалось само, программа жива — через пару секунд снова
      if (!a.stop && !g.noaudio && win.gui === g && g.live) setTimeout(() => { if (win.gui === g && g.live && !g.audio) guiAudio(win); }, 2000);
      paintSnd();
    };
    paintSnd();
  }
  function guiAudioStop(win) {
    const g = win.gui; const a = g && g.audio; if (!a) return;
    a.stop = true; g.audio = null;
    try { a.ws && a.ws.close(); } catch { /* */ }
    if (a.node) { try { a.node.disconnect(); } catch { /* */ } a.node = null; }
  }
  /** вставить в программу то, что сейчас в буфере компьютера (если браузер разрешит прочитать) */
  async function guiPaste(win) {
    const g = win.gui; if (!g || !g.rfb || !navigator.clipboard || !navigator.clipboard.readText) return;
    try { const t = await navigator.clipboard.readText(); if (t && t !== g.clip && g.rfb) { g.clip = t; g.rfb.clipboardPasteFrom(t); } } catch { /* браузер не дал — не страшно */ }
  }
  /** связь пропала — возвращаемся к той же программе (1, 2, 4… до 15 с) */
  function guiRetry(win) {
    const g = win.gui; if (!g || !win.el.isConnected) return;
    const wait = Math.min(15000, 1000 * 2 ** Math.min(g.tries++, 4));
    guiStatus(win, 'Связь с программой пропала — переподключаюсь…', 'wait', [gBtn('Сейчас', 'refresh', () => { clearTimeout(g.timer); guiStart(win); })]);
    clearTimeout(g.timer); g.timer = setTimeout(() => guiStart(win), wait);
  }
  function guiEnded(win, m) {
    const g = win.gui; if (!g) return;
    g.ended = true; g.live = false; clearTimeout(g.timer); guiAudioStop(win);
    if (g.rfb) { try { g.rfb.disconnect(); } catch { /* */ } g.rfb = null; }
    delete win.params.gid; save();
    const out = m && m.out ? m.out.trim() : '';
    guiStatus(win, m && m.t === 'error' ? 'Программа уже закрыта' : 'Программа закрылась' + (m && m.code ? ' (код ' + m.code + ')' : ''), '',
      [gBtn('Запустить снова', 'play', () => { g.ended = false; guiStart(win); }, '.primary'), gBtn('Закрыть окно', 'x', () => closeWin(win, true))]);
    if (out) { const card = g.st.querySelector('.gv-card'); card.insertBefore(h('pre.gv-out', out), card.querySelector('.row')); }
  }
  function guiStop(win) {
    const g = win.gui; if (!g) return;
    g.ended = true; clearTimeout(g.timer); guiAudioStop(win);
    if (g.rfb) { try { g.rfb.disconnect(); } catch { /* */ } }
    if (g.ws) { try { g.ws.close(); } catch { /* */ } }
    if (win.params.gid) api.del('desktop/gui/' + win.params.gid).catch(() => {});
    win.gui = null;
  }

  /* ---------- Магазин ---------- */
  function storeView(win) {
    const S = { win, q: '', view: 'featured', featured: null, results: null, busyPkg: null };
    D.store = S;
    const inp = h('input.input.ds-in', { placeholder: 'Что угодно: steam, intellij, obs, htop…', autocomplete: 'off', spellcheck: 'false' });
    const list = h('div.ds-list');
    const jobBox = h('div.ds-job', { hidden: true });
    const note = h('div.ds-note', { hidden: D.apt }, icon('info'), h('span', 'Установка заработает на сервере после обновления Workspace (install.sh ставит службу workspace-apt). Искать можно уже сейчас.'));
    const el = h('div.ds',
      h('div.ds-head', h('div.ds-hero', icon('package'), h('div', h('b', 'Магазин программ'), h('span', 'Flathub и apt твоего сервера — тысячи программ. Установка — с кодом 2FA, дальше 10 минут без кода.'))),
        h('form.ds-search', { onsubmit: (e) => { e.preventDefault(); search(); } }, inp, h('button.btn', { type: 'submit' }, icon('search'), 'Найти')),
        h('div.row.ds-tabs', h('div.seg', h('button.on', { type: 'button', onclick: (e) => { setView('featured', e.currentTarget); } }, 'Витрина'), h('button', { type: 'button', onclick: (e) => setView('installed', e.currentTarget) }, 'Установленные')),
          h('div.spacer'), h('button.btn.sm.ghost', { type: 'button', title: 'apt-get upgrade и flatpak update', onclick: () => doApt('upgrade', []) }, icon('refresh'), 'Обновить всё'))),
      note, jobBox, list);
    S.el = el; S.list = list; S.jobBox = jobBox; S.inp = inp;
    function setView(v, btn) { S.view = v; S.results = null; inp.value = ''; btn.parentNode.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === btn)); paint(); }
    async function search() {
      const q = inp.value.trim();
      if (!q) { S.results = null; paint(); return; }
      list.replaceChildren(h('div.ds-empty', h('span.spin'), 'Ищу…'));
      try { const r = await api.get('desktop/apt/search?q=' + encodeURIComponent(q)); S.results = r.items; S.noFlathub = r.flathub === false; } catch (e) { list.replaceChildren(h('div.ds-empty', icon('alert'), e.message)); return; }
      paint();
    }
    S.refresh = async () => {
      try { S.featured = (await api.get('desktop/apt/featured')).items; } catch { S.featured = S.featured || []; }
      if (S.results && inp.value.trim()) { try { S.results = (await api.get('desktop/apt/search?q=' + encodeURIComponent(inp.value.trim()))).items; } catch { /* */ } }
      paint();
    };
    function item(x) {
      const f = S.featured && S.featured.find((y) => y.pkg === x.pkg);
      const run = x.run || (f && f.run);
      const busy = D.job && D.job.busy;
      const gui = x.gui || (f && f.gui), src = x.src || (f && f.src) || 'apt', id = x.pkg.replace(/^flathub:/, '');
      const shown = x.name || id;
      return h('div.ds-item', { onclick: (e) => { if (!e.target.closest('button')) details(x.pkg); } },
        x.icon ? h('img.ds-ic.img', { src: x.icon, alt: '', loading: 'lazy' }) : h('div.ds-ic', shown.slice(0, 1).toUpperCase()),
        h('div.grow', h('div.row', h('b', shown), shown !== id ? h('code.faint', id) : null, src !== 'apt' ? h('span.badge.ds-src', src === 'flathub' ? 'Flathub' : src) : null,
          x.installed ? h('span.badge.ok', '✓ ' + String(x.installed).split(/[-+~]/)[0]) : null),
          h('span.ds-d', x.d || '')),
        x.installed ? [run ? h('button.btn.sm', { type: 'button', onclick: () => openWin(gui ? 'gui' : 'term', { run, title: shown }) }, icon('play'), 'Открыть') : null,
          src === 'Discord' ? h('button.btn.sm.ghost', { type: 'button', disabled: busy, title: 'Скачать свежий Discord', 'aria-label': 'Обновить ' + shown, onclick: () => doApt('install', [x.pkg]) }, icon('refresh')) : null,
          x.protected ? null : h('button.btn.sm.ghost', { type: 'button', disabled: busy, title: 'Удалить', 'aria-label': 'Удалить ' + shown, onclick: () => doApt('remove', [x.pkg]) }, icon('trash'))]
          : h('button.btn.sm.primary', { type: 'button', disabled: busy, onclick: () => doApt('install', withBase((f && f.pkgs) || [x.pkg], gui && !x.base)) }, icon('download'), x.base ? 'Включить графику' : 'Установить'));
    }
    /** программе с окнами нужна «Графика: основа» — если её ещё нет, ставим вместе */
    function withBase(pkgs, gui) {
      const base = S.featured && S.featured.find((y) => y.base);
      return gui && base && !base.installed ? [...base.pkgs, ...pkgs] : pkgs;
    }
    function paint() {
      if (S.results) {
        const fl = S.results.filter((x) => x.src === 'flathub'), ap = S.results.filter((x) => x.src !== 'flathub');
        list.replaceChildren(...(S.results.length ? [
          fl.length ? h('div.ds-cat', 'Flathub — программы с окнами') : null, ...fl.map(item),
          ap.length ? h('div.ds-cat', 'apt — пакеты Ubuntu') : null, ...ap.map(item)].filter(Boolean) : [h('div.ds-empty', 'Ничего не нашлось ни во Flathub, ни в apt')]),
          S.noFlathub ? h('p.ds-gnote', 'Flathub сейчас не ответил — показаны только пакеты apt.') : null);
        return;
      }
      if (!S.featured) { list.replaceChildren(h('div.ds-empty', h('span.spin'), 'Загружаю витрину…')); return; }
      const src = S.view === 'installed' ? S.featured.filter((x) => x.installed) : S.featured;
      if (!src.length) { list.replaceChildren(h('div.ds-empty', 'Из витрины пока ничего не установлено. Найди что угодно в apt через поиск.')); return; }
      const cats = [...new Set(src.map((x) => x.cat))];
      const base = S.featured.find((x) => x.base);
      list.replaceChildren(...cats.flatMap((c) => [h('div.ds-cat', c),
        c === 'Графика' && base && !base.installed && S.view !== 'installed' ? h('p.ds-gnote', 'Сначала «Включить графику» — один раз. Программы работают на процессоре сервера, а окно показывается здесь.') : null,
        ...src.filter((x) => x.cat === c).map(item)].filter(Boolean)));
    }
    S.paint = paint;
    async function details(pkg) {
      let x; try { x = await api.get('desktop/apt/show?pkg=' + encodeURIComponent(pkg)); } catch (e) { W.toast(e.message, 'bad'); return; }
      const f = S.featured && S.featured.find((y) => y.pkg === pkg);
      const size = !x.size ? null : x.size > 1 << 20 ? (x.size / (1 << 20)).toFixed(1) + ' МБ' : Math.round(x.size / 1024) + ' КБ';
      const title = (f && f.name) || pkg.replace(/^flathub:/, '');
      x.gui = x.gui || (f && f.gui);
      W.sheet({ title, wide: true, body: [
        h('div.row', x.icon ? h('img.ds-ic.img', { src: x.icon, alt: '' }) : null, h('p', h('b', x.summary))),
        h('div.ds-meta', x.version ? h('span', 'Версия ', h('b', x.version)) : null, size ? h('span', 'Размер ', h('b', size)) : null, x.section ? h('span', 'Раздел ', h('b', x.section)) : null,
          x.dev ? h('span', 'Автор ', h('b', x.dev)) : null, h('span', 'Источник ', h('b', x.src === 'flathub' ? 'Flathub' : x.src || 'apt')), x.installed ? h('span.badge.ok', 'установлено') : null),
        x.description ? h('pre.ds-desc', x.description) : null,
        x.depends.length ? h('p.muted.small', 'Зависит от: ' + x.depends.join(', ')) : null,
        x.homepage ? h('p.small', h('a', { href: x.homepage, target: '_blank', rel: 'noopener noreferrer' }, x.homepage)) : null,
        x.protected ? h('p.muted.small', icon('shield'), ' Нужен серверу — удалить отсюда нельзя.') : null],
      actions: [{ label: 'Закрыть', kind: 'ghost' },
        x.installed ? (x.protected ? null : { label: 'Удалить', kind: 'danger', icon: 'trash', onClick: (c) => { c(); doApt('remove', [x.pkg]); } }) : { label: 'Установить', kind: 'primary', icon: 'download', onClick: (c) => { c(); doApt('install', withBase([x.pkg], x.gui)); } },
        x.installed && x.run ? { label: 'Открыть', icon: 'play', onClick: (c) => { c(); openWin(x.gui ? 'gui' : 'term', { run: x.run, title }); } } : null].filter(Boolean) });
    }
    S.refresh();
    if (D.job && D.job.busy) paintJob();
    return el;
  }
  function askCode(what) {
    return new Promise((resolve) => {
      const inp = h('input.input.mono', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', style: { fontSize: '22px', letterSpacing: '6px', textAlign: 'center' } });
      let done = false;
      const ok = (close) => { const v = inp.value.replace(/\D/g, ''); if (v.length !== 6) { inp.focus(); return; } done = true; close(); resolve(v); };
      const sh = W.sheet({ title: 'Код 2FA', body: [h('p', what), h('p.muted.small', 'Код из приложения-аутентификатора. После него 10 минут устанавливать можно без кода.'), inp],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Подтвердить', kind: 'primary', icon: 'shieldCheck', onClick: ok }], onClose: () => { if (!done) resolve(null); } });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(sh.close); });
      setTimeout(() => inp.focus(), 80);
    });
  }
  /** имя для людей: из витрины или id без «flathub:» */
  function pkgName(p) { const f = D.store && D.store.featured && D.store.featured.find((y) => y.pkg === p); return f ? f.name : String(p).replace(/^flathub:/, ''); }
  async function doApt(action, pkgs) {
    const names = pkgs.map(pkgName).join(', ');
    const what = action === 'update' ? 'Обновить списки пакетов (apt-get update)' : action === 'upgrade' ? 'Обновить все программы (apt и Flathub)' : (action === 'remove' ? 'Удалить: ' : 'Установить: ') + names;
    if (action === 'remove' && !(await W.confirm('Удалить ' + names + '?', 'Настройки программы останутся.', 'Удалить', true))) return;
    let code;
    if (D.sudo - (Date.now() - D.sudoAt) <= 5000) { code = await askCode(what); if (!code) return; }
    let r;
    try { r = await api.post('desktop/apt', { action, pkgs, code }); }
    catch (e) {
      if (e.code === 'code' && !code) { code = await askCode(what); if (!code) return; try { r = await api.post('desktop/apt', { action, pkgs, code }); } catch (e2) { W.toast(e2.message, 'bad'); return; } }
      else { W.toast(e.message, 'bad'); return; }
    }
    D.sudo = r.sudo; D.sudoAt = Date.now();
    D.job = { busy: true, id: r.id, action, pkgs, log: '', size: 0, state: 'queued' };
    paintTray(); paintJob(); pollJob();
  }
  let pollT = 0;
  async function pollJob() {
    clearTimeout(pollT);
    if (!D.job) return;
    try {
      const r = await api.get('desktop/apt/job?from=' + (D.job.size || 0));
      if (r.log) D.job.log = (D.job.log + r.log).slice(-200000);
      D.job.size = r.size; D.job.busy = r.busy; if (r.job) { D.job.state = r.job.state; D.job.code = r.job.code; D.job.error = r.job.error; }
      if (r.sudo != null) { D.sudo = r.sudo; D.sudoAt = Date.now(); }
    } catch { /* сеть — попробуем ещё */ }
    paintJob(); paintTray();
    if (D.job.busy) pollT = setTimeout(pollJob, 700);
    else {
      const ok = D.job.state === 'done';
      W.toast(ok ? 'Готово: ' + (D.job.pkgs.join(', ') || 'списки обновлены') : 'Не получилось — смотри журнал', ok ? 'ok' : 'bad');
      D.apps = null;
      if (D.store) D.store.refresh();
    }
  }
  function paintJob() {
    const S = D.store; if (!S || !D.job) return;
    const j = D.job, st = j.busy ? (j.state === 'queued' ? 'Ждёт службу…' : 'Идёт…') : j.state === 'done' ? 'Готово' : 'Ошибка' + (j.code != null ? ' (код ' + j.code + ')' : '');
    S.jobBox.hidden = false;
    S.jobBox.className = 'ds-job ' + (j.busy ? 'run' : j.state === 'done' ? 'ok' : 'bad');
    let pre = S.jobBox.querySelector('pre');
    if (!pre || S.jobBox.dataset.id !== j.id) {
      S.jobBox.dataset.id = j.id;
      pre = h('pre.ds-log');
      S.jobBox.replaceChildren(h('div.row', j.busy ? h('span.spin') : icon(j.state === 'done' ? 'check' : 'alert'), h('b.grow.ellipsis', (j.action === 'remove' ? 'Удаление ' : j.action === 'update' ? 'Обновление списков ' : j.action === 'upgrade' ? 'Обновление всех программ' : 'Установка ') + j.pkgs.map(pkgName).join(', ')), h('span.ds-st'),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скрыть журнал', onclick: () => { S.jobBox.hidden = true; } }, icon('x'))), pre);
    }
    S.jobBox.querySelector('.ds-st').textContent = st;
    const head = S.jobBox.querySelector('.row > :first-child');
    if (!j.busy && head.classList.contains('spin')) head.replaceWith(icon(j.state === 'done' ? 'check' : 'alert'));
    if (S.lastBusy !== j.busy) { S.lastBusy = j.busy; S.paint(); } // кнопки «Установить» — заняты, пока идёт работа
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = (j.error ? j.error + '\n' : '') + j.log;
    if (atEnd) pre.scrollTop = pre.scrollHeight;
  }

  /* ---------- Оформление ---------- */
  function lookView() {
    const grid = h('div.lk-grid');
    const paint = () => grid.replaceChildren(...WALLS.map(([id, name]) => h('button.lk-wall' + (D.wall === id ? '.on' : ''), { type: 'button', onclick: () => { setWall(id); paint(); } },
      h('span.lk-pv.desk-wall', { dataset: { wall: id } }), h('span', name))));
    paint();
    const hk = [['Alt + `', 'следующее окно (с Shift — назад)'], ['Alt + W', 'закрыть окно'], ['Alt + M', 'свернуть'], ['Alt + ↑', 'развернуть / вернуть'], ['Alt + ← →', 'половина экрана'],
      ['Alt + 1…4', 'рабочий стол'], ['Alt + Shift + 1…4', 'перенести окно на стол'], ['Alt + Enter', 'терминал'], ['Alt + D', 'меню'], ['Alt + L', 'заблокировать'], ['Ctrl + K', 'команды Workspace'], ['Ctrl + J', 'SpryzenAI']];
    return h('div.lk', h('h3', 'Обои'), grid, h('h3', 'Горячие клавиши'), h('div.lk-keys', hk.map(([k, d]) => h('div', h('kbd', k), h('span', d)))),
      h('p.muted.small', 'Окна, их места и рабочие столы запоминаются в этом браузере. Терминалы в окнах — настоящие SSH-сессии: переживают перезагрузку страницы.'));
  }
  function setWall(id) { D.wall = id; if (D.el) D.el.dataset.wall = id; save(); }

  /** выйти из рабочего стола туда, где был (или на открытую вкладку Workspace) */
  function exit() {
    let to = W.lastHash;
    if (!to) { try { const t = JSON.parse(localStorage.getItem('ws:tabs2')); const a = t && t.list.find((x) => x.key === t.active); to = a && a.hash; } catch { /* */ } }
    W.go(to && !/^#\/desktop/.test(to) ? to : '#/');
  }

  /* ---------- блокировка ---------- */
  function lock() {
    if (D.locked) return;
    D.locked = true;
    try { localStorage.setItem(LOCK, '1'); } catch { /* */ }
    closeLauncher(); W.closeSheets();
    const inp = h('input.input', { type: 'password', placeholder: 'Пароль от Workspace', autocomplete: 'current-password', 'aria-label': 'Пароль' });
    const err = h('div.lock-err');
    D.lockClock = h('div.lock-clock');
    const form = h('form.lock-form', { onsubmit: async (e) => {
      e.preventDefault();
      const b = form.querySelector('button'); b.disabled = true; err.textContent = '';
      try { await api.post('desktop/unlock', { password: inp.value }); unlock(); }
      catch (x) { err.textContent = x.message; inp.select(); b.disabled = false; }
    } }, h('div.avatar', W.user.username.slice(0, 1)), h('b', W.user.username), h('div.row', inp, h('button.btn.primary', { type: 'submit', 'aria-label': 'Разблокировать' }, icon('right'))), err);
    D.lockEl = h('div.desk-lock.desk-wall', { dataset: { wall: D.wall }, role: 'dialog', 'aria-label': 'Экран заблокирован' }, D.lockClock, form,
      h('div.lock-foot', h('button.btn.ghost.sm', { type: 'button', onclick: () => W.logout() }, icon('logout'), 'Выйти из аккаунта')));
    document.body.append(D.lockEl);
    D.wins.forEach((w) => { if (w.frame) w.frame.setAttribute('inert', ''); });
    paintTray();
    setTimeout(() => inp.focus(), 50);
  }
  function unlock() {
    D.locked = false;
    try { localStorage.removeItem(LOCK); } catch { /* */ }
    if (D.lockEl) D.lockEl.remove();
    D.lockEl = null; D.lockClock = null;
    D.wins.forEach((w) => { if (w.frame) w.frame.removeAttribute('inert'); });
    const t = topWin(); if (t) { D.focus = null; focusWin(t); }
  }

  /* ---------- сборка ---------- */
  function build() {
    const st = load();
    D.wall = WALLS.some((x) => x[0] === st.wall) ? st.wall : 'graphite';
    D.ws = [1, 2, 3, 4].includes(st.ws) ? st.ws : 1;
    D.area = h('div.desk-area');
    D.snapEl = h('div.desk-snap', { hidden: true });
    const shortcut = (ic, label, fn) => h('button.desk-sc', { type: 'button', ondblclick: fn, onkeydown: (e) => { if (e.key === 'Enter') fn(); }, title: 'Двойной клик — открыть' }, h('span.desk-sc-ic', icon(ic)), h('span', label));
    D.area.append(h('div.desk-icons',
      shortcut('terminal', 'Терминал', () => openWin('term')),
      shortcut('folder', 'Файлы', () => openWin('m:files')),
      shortcut('code', 'Код', () => openWin('m:code')),
      shortcut('activity', 'Мониторинг', () => openWin('m:monitor')),
      shortcut('sparkles', 'SpryzenAI', () => openWin('m:ai')),
      shortcut('package', 'Магазин', () => openSingle('store'))), D.snapEl);
    D.winsEl = h('div.db-wins');
    D.wsEl = h('div.db-ws', { role: 'group', 'aria-label': 'Рабочие столы' }, [1, 2, 3, 4].map((n) => h('button', { type: 'button', title: 'Рабочий стол ' + n + ' (Alt+' + n + ')', onclick: () => switchWs(n) }, String(n))));
    D.sudoEl = h('button.db-sudo', { type: 'button', title: 'Код 2FA введён: программы ставятся без кода ещё столько', hidden: true, onclick: () => openSingle('store') }, icon('unlock'), h('span', ''));
    D.jobEl = h('button.db-job', { type: 'button', title: 'Идёт установка — открыть журнал', hidden: true, onclick: () => openSingle('store') }, h('span.spin'));
    D.clockEl = h('div.db-clock', { title: 'Заблокировать — Alt+L', onclick: () => lock() });
    const bar = h('footer.desk-bar',
      h('button.db-start', { type: 'button', title: 'Меню (Alt+D)', 'aria-label': 'Меню', onclick: toggleLauncher }, W.logo(false, '')),
      D.wsEl, D.winsEl,
      h('div.db-tray', D.jobEl, D.sudoEl,
        h('button.icon-btn.sm', { type: 'button', title: 'Терминал (Alt+Enter)', 'aria-label': 'Новый терминал', onclick: () => openWin('term') }, icon('terminal')),
        W.can('ai', 'chat') ? h('button.icon-btn.sm', { type: 'button', title: 'SpryzenAI (Ctrl+J)', 'aria-label': 'SpryzenAI', onclick: () => W.ai.drawerToggle() }, icon('sparkles')) : null,
        W.bellButton ? W.bellButton('.sm') : null,
        D.clockEl,
        h('button.icon-btn.sm', { type: 'button', title: 'Выйти из рабочего стола', 'aria-label': 'Выйти из рабочего стола', onclick: exit }, icon('logout'))));
    D.el = h('div.desk.desk-wall', { dataset: { wall: D.wall } }, D.area, bar);
    document.body.append(D.el);
    // окна как были
    for (const s of Array.isArray(st.wins) ? st.wins.slice(0, 30) : []) {
      if (!s || typeof s.app !== 'string' || !(s.app === 'term' || s.app === 'gui' || s.app === 'store' || s.app === 'look' || (s.app.startsWith('m:') && W.mod(s.app.slice(2))))) continue;
      const p = s.params && typeof s.params === 'object' ? s.params : {};
      const params = {}; for (const k of ['sid', 'gid', 'host', 'run', 'title', 'mute']) if (typeof p[k] === 'string') params[k] = p[k].slice(0, 500);
      const pick = { id: String(s.id || uid()), hash: typeof s.hash === 'string' && s.hash.startsWith('#/') && !s.hash.startsWith('#/desktop') ? s.hash : null, title: String(s.title || '').slice(0, 200) || appMeta(s.app, params).title,
        ws: [1, 2, 3, 4].includes(s.ws) ? s.ws : 1, min: !!s.min, max: !!s.max, snap: s.snap === 'l' || s.snap === 'r' ? s.snap : null, z: +s.z || 0 };
      for (const k of ['x', 'y', 'w', 'h']) if (Number.isFinite(s[k])) pick[k] = s[k];
      openWin(s.app, params, pick);
    }
    D.focus = null;
    const t = topWin(); if (t) focusWin(t);
    paintBar(); paintTray();
    setInterval(paintTray, 15000);
    addEventListener('resize', () => { if (D.open) D.wins.forEach(place); });
  }

  W.desktop = {
    /** звук окон-программ: как играет (для проверки и отладки) */
    audio: () => D.wins.filter((w) => w.app === 'gui').map((w) => ({ id: w.id, title: w.title, mute: w.params.mute === '1', noaudio: (w.gui && w.gui.noaudio) || null, ctx: SND.ctx ? SND.ctx.state : null, stats: (w.gui && w.gui.audio && w.gui.audio.stats) || null })),
    open() {
      if (!W.user || W.isGuest()) { location.hash = '#/'; return; }
      if (!D.el) build();
      D.open = true; D.el.hidden = false;
      document.body.classList.add('desk-on');
      D.wins.forEach(place);
      if (W.notifyStart && !W.notifyState.es) W.notifyStart();
      if (!D.entered) {
        D.entered = api.post('desktop/enter').then((r) => { D.apt = r.apt; D.sudo = r.sudo; D.sudoAt = Date.now(); paintTray(); }).catch(() => {});
        api.get('desktop/apt/job').then((r) => { if (r.busy && r.job) { D.job = { busy: true, id: r.job.id, action: r.job.action, pkgs: r.job.pkgs, log: '', size: 0, state: r.job.state }; pollJob(); } }).catch(() => {});
      }
      if (localStorage.getItem(LOCK) === '1') lock();
      else { const f = D.focus || topWin(); if (f) { D.focus = null; focusWin(f); } }
    },
    close() {
      if (!D.open) return;
      D.open = false; closeLauncher();
      if (D.el) D.el.hidden = true;
      document.body.classList.remove('desk-on');
    },
    /** выход из аккаунта: окна закрываем без вопросов, сессии терминалов закончит сам сервер */
    reset() {
      clearTimeout(pollT);
      try { localStorage.removeItem(LOCK); } catch { /* */ }
      if (D.lockEl) D.lockEl.remove();
      if (D.el) D.el.remove();
      document.body.classList.remove('desk-on');
      Object.assign(D, { el: null, area: null, open: false, wins: [], focus: null, entered: null, job: null, store: null, apps: null, locked: false, lockEl: null, lockClock: null, launcher: null });
    },
    state: D,
    openWin, closeWin, switchWs, lock, hotkey,
  };
})();
