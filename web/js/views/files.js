/* Workspace — Файлы: хранилище на сервере и папки на других серверах по SFTP.
 * Загрузка с прогрессом и перетаскиванием, превью, правка текста, перемещение и копирование между серверами,
 * ZIP, ссылки для скачивания, корзина. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const TABS = [['browse', 'Файлы', 'folder'], ['shares', 'Ссылки', 'link'], ['trash', 'Корзина', 'trash']];
  const enc = encodeURIComponent;
  // текущий источник: local — этот сервер, иначе id SFTP-сервера
  let SRC = 'local', HOSTS = [];
  let refreshHosts = async () => {};
  const sq = (s = SRC) => (s && s !== 'local' ? '&src=' + enc(s) : '');
  const withSrc = (o, s = SRC) => (s && s !== 'local' ? { ...o, src: s } : o);
  const hostOf = (id) => HOSTS.find((x) => x.id === id);
  const srcName = (s = SRC) => (s === 'local' ? 'Хранилище' : (hostOf(s) || {}).name || 'Сервер');
  const rawUrl = (p, dl, s) => '/api/files/raw?path=' + enc(p) + (dl ? '&dl=1' : '') + sq(s);
  const zipUrl = (paths) => '/api/files/zip?' + paths.map((p) => 'p=' + enc(p)).join('&') + sq();
  const hrefOf = (p, s = SRC) => { const u = new URLSearchParams(); if (p && p !== '/') u.set('path', p); if (s !== 'local') u.set('src', s); const q = u.toString(); return '#/m/files/browse' + (q ? '?' + q : ''); };
  const join = (dir, name) => (dir === '/' ? '' : dir) + '/' + name;
  const parentOf = (p) => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
  const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
  const KIND_IC = { dir: 'folder', image: 'image', video: 'video', audio: 'music', pdf: 'note', text: 'code', archive: 'layers', doc: 'note', file: 'file' };
  const KIND_CLR = { dir: '#60a5fa', image: '#f472b6', video: '#a78bfa', audio: '#34d399', pdf: '#f87171', text: '#22d3ee', archive: '#fbbf24', doc: '#38bdf8', file: '#94a3b8' };
  const fdate = (ms) => { const d = new Date(ms); const today = new Date().toDateString() === d.toDateString(); return today ? d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
  function kindIcon(kind, big) {
    return h('span.f-ic' + (big ? '.big' : ''), { style: { '--c': KIND_CLR[kind] || KIND_CLR.file } }, icon(KIND_IC[kind] || 'file'));
  }

  /* ============ загрузки: очередь живёт между экранами ============ */
  const U = { list: [], active: 0, panel: null, listeners: new Set() };
  const MAX_PARALLEL = 3;
  function enqueue(dir, files) {
    files.forEach(({ file, rel }) => U.list.push({ file, dir, src: SRC, name: rel || file.name, loaded: 0, total: file.size, state: 'wait', xhr: null, error: '' }));
    pump(); paintPanel();
  }
  function pump() {
    while (U.active < MAX_PARALLEL) {
      const it = U.list.find((x) => x.state === 'wait');
      if (!it) break;
      U.active++; it.state = 'run';
      const x = new XMLHttpRequest();
      it.xhr = x;
      x.open('PUT', '/api/files/upload?path=' + enc(it.dir) + '&name=' + enc(it.name) + sq(it.src));
      x.setRequestHeader('x-ws', '1');
      x.upload.onprogress = (e) => { it.loaded = e.loaded; paintPanel(); };
      x.onload = () => {
        let j = {}; try { j = JSON.parse(x.responseText); } catch { /* */ }
        if (x.status >= 200 && x.status < 300) { it.state = 'done'; it.loaded = it.total; it.result = j; }
        else { it.state = 'error'; it.error = j.error || 'Ошибка ' + x.status; }
        finish(it);
      };
      x.onerror = () => { it.state = 'error'; it.error = 'Нет связи'; finish(it); };
      x.onabort = () => { it.state = 'cancel'; finish(it); };
      x.send(it.file);
    }
  }
  function finish(it) {
    U.active--; it.xhr = null;
    paintPanel(); pump();
    U.listeners.forEach((f) => f(it));
    if (!U.list.some((x) => x.state === 'wait' || x.state === 'run')) {
      const err = U.list.filter((x) => x.state === 'error').length, done = U.list.filter((x) => x.state === 'done').length;
      if (done || err) W.toast(err ? 'Загружено ' + done + ', с ошибкой ' + err : 'Загружено: ' + done + ' ' + W.plural(done, ['файл', 'файла', 'файлов']), err ? 'bad' : 'ok');
    }
  }
  function paintPanel() {
    if (!U.list.length) { if (U.panel) { U.panel.remove(); U.panel = null; } return; }
    if (!U.panel) { U.panel = h('div.f-up.glass'); document.body.append(U.panel); }
    const running = U.list.filter((x) => x.state === 'run' || x.state === 'wait');
    const total = U.list.reduce((a, x) => a + (x.state === 'cancel' ? 0 : x.total), 0) || 1;
    const loaded = U.list.reduce((a, x) => a + (x.state === 'cancel' ? 0 : x.state === 'done' ? x.total : x.loaded), 0);
    const pct = Math.round((loaded / total) * 100);
    const collapsed = U.panel.classList.contains('min');
    U.panel.replaceChildren(
      h('div.f-up-head',
        running.length ? h('span.spin') : icon('check'),
        h('b.grow', running.length ? 'Загружаю ' + running.length + ' · ' + pct + '%' : 'Загрузка завершена'),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': collapsed ? 'Развернуть' : 'Свернуть', onclick: () => { U.panel.classList.toggle('min'); paintPanel(); } }, icon(collapsed ? 'left' : 'right')),
        running.length ? null : h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Закрыть', onclick: () => { U.list = []; paintPanel(); } }, icon('x'))),
      h('div.f-up-bar', h('i', { style: { width: pct + '%' } })),
      collapsed ? null : h('div.f-up-list', U.list.slice(-60).reverse().map((it) => h('div.f-up-row' + (it.state === 'error' ? '.bad' : ''),
        h('div.grow', h('span.ellipsis', it.name), h('small', it.state === 'error' ? it.error : it.state === 'cancel' ? 'отменено' : it.state === 'done' ? W.bytes(it.total) : it.state === 'wait' ? 'в очереди · ' + W.bytes(it.total) : W.bytes(it.loaded) + ' из ' + W.bytes(it.total)),
          it.state === 'run' ? h('div.f-up-mini', h('i', { style: { width: Math.round((it.loaded / (it.total || 1)) * 100) + '%' } })) : null),
        it.state === 'run' || it.state === 'wait' ? h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Отменить', onclick: () => { if (it.xhr) it.xhr.abort(); else { it.state = 'cancel'; paintPanel(); } } }, icon('x'))
          : it.state === 'done' ? h('span.f-ok', icon('check')) : null))));
  }
  /** файлы из перетаскивания, включая папки целиком */
  async function filesFromDrop(dt) {
    const out = [];
    const items = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!items.length) return [...dt.files].map((file) => ({ file }));
    const readAll = (reader) => new Promise((res) => { const acc = []; const next = () => reader.readEntries((ents) => { if (!ents.length) res(acc); else { acc.push(...ents); next(); } }, () => res(acc)); next(); });
    async function walk(entry, prefix) {
      if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null); if (file) out.push({ file, rel: prefix + file.name }); }
      else if (entry.isDirectory) for (const e of await readAll(entry.createReader())) await walk(e, prefix + entry.name + '/');
    }
    for (const e of items) await walk(e, '');
    return out;
  }
  function pickFiles(dir, folder) {
    const inp = h('input', { type: 'file', multiple: true, hidden: true });
    if (folder) inp.webkitdirectory = true;
    inp.addEventListener('change', () => { const list = [...inp.files].map((file) => ({ file, rel: file.webkitRelativePath || '' })); if (list.length) enqueue(dir, list); inp.remove(); });
    document.body.append(inp); inp.click();
  }
  W.filesUpload = (folder) => { const here = /^#\/m\/files\/browse/.test(location.hash); if (!here) SRC = 'local'; pickFiles(here ? W.query().get('path') || '/' : '/', folder); };

  /* ============ вид ============ */
  W.modViews.files = function (tab) {
    tab = TABS.some((t) => t[0] === tab) ? tab : 'browse';
    SRC = (tab === 'browse' && W.query().get('src')) || 'local';
    const page = h('div.page.f-page');
    const cleanups = [];
    const usageEl = h('p', 'Хранилище на этом сервере');
    const dir = W.query().get('path') || '/';
    page.append(h('div.hero',
      h('div', h('h2', 'Файлы'), usageEl),
      h('div.spacer'),
      tab === 'browse' ? h('div.row',
        h('button.btn', { type: 'button', onclick: () => newFolder(dir) }, icon('plus'), h('span', 'Папка')),
        h('button.btn.primary', { type: 'button', onclick: (e) => W.isPhone() ? pickFiles(dir) : W.menu(e.currentTarget, [{ icon: 'file', label: 'Файлы', onClick: () => pickFiles(dir) }, { icon: 'folder', label: 'Папку целиком', onClick: () => pickFiles(dir, true) }]) }, icon('upload'), 'Загрузить')) : null));
    page.append(h('div.toolbar', h('nav.seg', { 'aria-label': 'Разделы файлов' }, TABS.map(([id, t, ic]) => h('a' + (id === tab ? '.on' : ''), { href: '#/m/files/' + id }, icon(ic), t)))));
    if (SRC !== 'local') usageEl.textContent = 'Папка на другом сервере по SFTP';
    else api.get('files/usage').then((u) => {
      const pct = u.total ? (u.total - u.free) / u.total : 0;
      usageEl.replaceChildren(h('span', 'Здесь ', h('b', u.used == null ? '—' : W.bytes(u.used)), ' · на диске свободно ', h('b', W.bytes(u.free)), ' из ' + W.bytes(u.total)),
        h('span.f-disk', h('i', { style: { width: Math.round(pct * 100) + '%', background: pct > 0.9 ? 'var(--bad)' : pct > 0.8 ? 'var(--warn)' : null } })));
    }).catch(() => {});
    const body = h('div');
    page.append(body);
    if (tab === 'browse') {
      const srcs = h('div.chips.f-srcs', { role: 'tablist', 'aria-label': 'Где файлы' });
      body.before(srcs);
      const paintSrcs = () => {
        const host = hostOf(SRC);
        if (SRC !== 'local' && host) usageEl.replaceChildren(h('span', h('b', host.user + '@' + host.host + (host.port !== 22 ? ':' + host.port : '')), ' · ' + (host.root || 'домашняя папка') + ' · ' + (host.connected ? 'подключено' : 'не подключено')));
        srcs.replaceChildren(
          h('a.chip' + (SRC === 'local' ? '.on' : ''), { href: hrefOf('/', 'local'), role: 'tab' }, icon('disk'), 'Этот сервер'),
          ...HOSTS.map((x) => h('a.chip' + (x.id === SRC ? '.on' : ''), { href: hrefOf('/', x.id), role: 'tab', title: x.user + '@' + x.host,
            onclick: (e) => { if (x.id === SRC) { e.preventDefault(); hostMenu(e.currentTarget, x); } } },
          h('i.f-dot' + (x.connected ? '.on' : '')), x.name, x.id === SRC ? icon('more') : null)),
          h('button.chip.f-add', { type: 'button', onclick: () => hostSheet(null) }, icon('plus'), HOSTS.length ? 'Сервер' : 'Подключить сервер по SFTP'));
      };
      refreshHosts = async () => { try { HOSTS = (await api.get('files/hosts')).hosts; } catch { /* */ } paintSrcs(); };
      refreshHosts();
      browse(body, dir, cleanups);
    }
    else if (tab === 'shares') sharesTab(body);
    else trashTab(body);
    return { el: page, title: 'Файлы', destroy: () => cleanups.forEach((f) => f()) };
  };

  /* ---------- просмотр папки ---------- */
  function browse(body, dir, cleanups) {
    let items = [], sel = new Set(), view = localStorage.getItem('ws:filesView') || 'list', sort = localStorage.getItem('ws:filesSort') || 'name', found = null;
    const go = (p) => W.go(hrefOf(p));
    const remote = SRC !== 'local';
    const crumbs = h('nav.f-crumbs', { 'aria-label': 'Путь' });
    const segs = dir.split('/').filter(Boolean);
    crumbs.append(h('a', { href: hrefOf('/'), class: segs.length ? '' : 'on' }, icon(remote ? 'server' : 'disk'), h('span', srcName())));
    segs.forEach((s, i) => { const p = '/' + segs.slice(0, i + 1).join('/'); crumbs.append(icon('right'), h('a', { href: hrefOf(p), class: i === segs.length - 1 ? 'on' : '' }, s)); });
    const search = h('input.input.sm.f-search', { type: 'search', placeholder: W.isPhone() ? 'Поиск по имени' : 'Поиск по имени во всех подпапках', 'aria-label': 'Поиск файлов' });
    const sortSel = h('select.input.sm', { 'aria-label': 'Сортировка', style: { width: 'auto' }, onchange: (e) => { sort = e.target.value; localStorage.setItem('ws:filesSort', sort); draw(); } },
      [['name', 'По имени'], ['mtime', 'Новые сверху'], ['size', 'Крупные сверху'], ['kind', 'По типу']].map(([v, t]) => h('option', { value: v }, t)));
    sortSel.value = sort;
    const viewBtn = h('button.icon-btn', { type: 'button', 'aria-label': 'Вид', title: 'Список / плитка', onclick: () => { view = view === 'list' ? 'grid' : 'list'; localStorage.setItem('ws:filesView', view); viewBtn.replaceChildren(icon(view === 'list' ? 'grid' : 'menu')); draw(); } }, icon(view === 'list' ? 'grid' : 'menu'));
    const box = h('div.f-box.glass');
    const selBar = h('div.f-selbar');
    const drop = h('div.f-drop', h('div', icon('upload'), h('b', 'Отпусти, чтобы загрузить'), h('span', 'в «' + (baseName(dir) || srcName()) + '» — можно целыми папками')));
    body.append(h('div.f-top', crumbs, h('div.f-tools', search, sortSel, viewBtn)), box, selBar, drop);

    async function load() {
      try { items = (await api.get('files/list?path=' + enc(dir) + sq())).items; }
      catch (e) {
        if (e.code === 'sftp-connect') return connectPanel(e.data);
        box.replaceChildren(h('div.empty', h('div.tile-ic', icon('alert')), h('h3', 'Не открывается'), h('p', e.message), h('a.btn', { href: hrefOf('/') }, 'В корень'))); return;
      }
      draw();
    }
    function connectPanel(d) {
      const ho = hostOf(d.id) || { id: d.id, name: d.name, vault: d.vault };
      box.className = 'f-box glass list-v';
      box.replaceChildren(h('div.empty', h('div.tile-ic', icon('server')), h('h3', 'Подключиться к «' + ho.name + '»'),
        h('p', ho.vault ? 'Пароль или ключ возьмётся из хранилища паролей — сервер получит его только на время сессии.' : 'Пароль или ключ спрошу при подключении — он нигде не сохраняется.'),
        h('div.row', { style: { justifyContent: 'center' } },
          h('button.btn.primary', { type: 'button', onclick: () => connectHost(ho, () => { refreshHosts(); load(); }) }, icon('unlock'), 'Подключиться'),
          h('button.btn', { type: 'button', onclick: () => hostSheet(hostOf(d.id)) }, icon('settings'), 'Настройки'))));
      // хранилище уже открыто — подключаемся сразу
      if (ho.vault && W.vault && W.vault.key) connectHost(ho, () => { refreshHosts(); load(); });
    }
    function sorted(list) {
      const cmpName = (a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' });
      const by = { name: cmpName, mtime: (a, b) => b.mtime - a.mtime, size: (a, b) => (b.size || 0) - (a.size || 0), kind: (a, b) => a.kind.localeCompare(b.kind) || cmpName(a, b) }[sort];
      return list.slice().sort((a, b) => (b.dir ? 1 : 0) - (a.dir ? 1 : 0) || by(a, b));
    }
    const pathOf = (it) => it.path || join(dir, it.name);
    function open(it) {
      if (it.dir) return go(pathOf(it));
      const files = (found || sorted(items)).filter((x) => !x.dir);
      preview(files.map((x) => ({ ...x, path: pathOf(x) })), files.findIndex((x) => pathOf(x) === pathOf(it)), load);
    }
    function rowMenu(anchor, it) {
      const p = pathOf(it);
      W.menu(anchor, [
        it.dir ? { icon: 'folder', label: 'Открыть', onClick: () => open(it) } : { icon: 'eye', label: 'Открыть', onClick: () => open(it) },
        it.dir ? { icon: 'download', label: 'Скачать ZIP', onClick: () => dl(zipUrl([p])) } : { icon: 'download', label: 'Скачать', onClick: () => dl(rawUrl(p, true)) },
        it.kind === 'text' ? { icon: 'edit', label: 'Редактировать', onClick: () => editText(p, load) } : null,
        remote ? null : { icon: 'link', label: 'Ссылка для скачивания', onClick: () => shareSheet(p) },
        '-',
        { icon: 'edit', label: 'Переименовать', onClick: () => renameSheet(p, load) },
        { icon: 'right', label: 'Переместить…', onClick: () => moveSheet([p], false, load) },
        { icon: 'copy', label: 'Копировать в…', onClick: () => moveSheet([p], true, load) },
        found ? { icon: 'folder', label: 'Показать в папке', onClick: () => go(it.parent) } : null,
        '-',
        { icon: 'trash', label: remote ? 'Удалить' : 'В корзину', danger: true, onClick: () => del([p], load) },
      ]);
    }
    function draw() {
      const list = found || sorted(items);
      box.className = 'f-box glass ' + (view === 'grid' ? 'grid-v' : 'list-v');
      W.clear(box);
      if (found && !list.length) { box.append(h('div.f-none', 'Ничего не нашлось')); paintSel(); return; }
      if (!list.length) {
        box.append(h('div.empty', h('div.tile-ic', icon('folder')), h('h3', dir === '/' ? 'Здесь пока пусто' : 'Пустая папка'), h('p', 'Перетащи сюда файлы или папки — или нажми «Загрузить».'),
          h('button.btn.primary', { type: 'button', onclick: () => pickFiles(dir) }, icon('upload'), 'Загрузить файлы')));
        paintSel(); return;
      }
      if (view === 'list') box.append(h('div.f-row.f-head', h('span'), h('span'), h('span', 'Имя'), h('span.f-c-size', 'Размер'), h('span.f-c-date', found ? 'Папка' : 'Изменён'), h('span')));
      list.forEach((it) => {
        const p = pathOf(it);
        const cb = h('input.f-cb', { type: 'checkbox', 'aria-label': 'Выбрать ' + it.name, checked: sel.has(p), onclick: (e) => e.stopPropagation(), onchange: () => { if (cb.checked) sel.add(p); else sel.delete(p); row.classList.toggle('sel', cb.checked); paintSel(); } });
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия', onclick: (e) => { e.stopPropagation(); rowMenu(e.currentTarget, it); } }, icon('more'));
        let row;
        if (view === 'grid') {
          const thumb = it.kind === 'image' ? h('img.f-thumb', { src: rawUrl(p), alt: '', loading: 'lazy', decoding: 'async' }) : kindIcon(it.kind, true);
          row = h('div.f-tile' + (sel.has(p) ? '.sel' : ''), { tabindex: '0', role: 'button', title: it.name, onclick: () => open(it), onkeydown: (e) => { if (e.key === 'Enter') open(it); } },
            h('div.f-tile-img', thumb), h('div.f-tile-name', h('span.ellipsis', it.name), more), h('small', it.dir ? 'папка' : W.bytes(it.size)), cb);
        } else {
          row = h('div.f-row' + (sel.has(p) ? '.sel' : ''), { tabindex: '0', role: 'button', onclick: () => open(it), onkeydown: (e) => { if (e.key === 'Enter') open(it); }, oncontextmenu: (e) => { e.preventDefault(); rowMenu(more, it); } },
            cb, kindIcon(it.kind), h('span.f-name', h('span.ellipsis', it.name), h('small.f-sub', it.dir ? 'папка' : W.bytes(it.size) + ' · ' + fdate(it.mtime))),
            h('span.f-c-size', it.dir ? '—' : W.bytes(it.size)), h('span.f-c-date', found ? it.parent : fdate(it.mtime)), more);
        }
        box.append(row);
      });
      paintSel();
    }
    function paintSel() {
      const all = (found || items).map(pathOf);
      sel = new Set([...sel].filter((p) => all.includes(p)));
      if (!sel.size) { selBar.classList.remove('on'); W.clear(selBar); return; }
      const paths = [...sel];
      selBar.classList.add('on');
      selBar.replaceChildren(h('div.f-selbar-in.glass',
        h('b', sel.size + ' ' + W.plural(sel.size, ['выбран', 'выбрано', 'выбрано'])),
        h('button.btn.sm.ghost', { type: 'button', onclick: () => { all.forEach((p) => sel.add(p)); draw(); } }, 'Все'),
        h('div.spacer'),
        h('button.btn.sm', { type: 'button', onclick: () => dl(zipUrl(paths)) }, icon('download'), h('span.hide-phone', 'ZIP')),
        h('button.btn.sm', { type: 'button', onclick: () => moveSheet(paths, false, () => { sel.clear(); load(); }) }, icon('right'), h('span.hide-phone', 'Переместить')),
        h('button.btn.sm', { type: 'button', onclick: () => moveSheet(paths, true, () => { sel.clear(); load(); }) }, icon('copy'), h('span.hide-phone', 'Копировать')),
        h('button.btn.sm.danger', { type: 'button', onclick: () => del(paths, () => { sel.clear(); load(); }) }, icon('trash'), h('span.hide-phone', 'Удалить')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Снять выделение', onclick: () => { sel.clear(); draw(); } }, icon('x'))));
    }
    search.addEventListener('input', W.debounce(async () => {
      const qv = search.value.trim();
      if (qv.length < 2) { found = null; draw(); return; }
      try { const r = await api.get('files/search?path=' + enc(dir) + '&q=' + enc(qv) + sq()); found = r.results; } catch (e) { W.toast(e.message, 'bad'); }
      draw();
    }, 250));

    // перетаскивание
    let depth = 0;
    const hasFiles = (e) => [...(e.dataTransfer.types || [])].includes('Files');
    const onEnter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.classList.add('on'); };
    const onOver = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const onLeave = () => { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('on'); };
    const onDrop = async (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; drop.classList.remove('on'); const list = await filesFromDrop(e.dataTransfer); if (list.length) enqueue(dir, list); };
    const onKey = (e) => {
      if (document.querySelector('.overlay, .pal-wrap') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); (found || items).forEach((it) => sel.add(pathOf(it))); draw(); }
      else if (e.key === 'Delete' && sel.size) del([...sel], () => { sel.clear(); load(); });
      else if (e.key === 'Escape' && sel.size) { sel.clear(); draw(); }
      else if (e.key === 'Backspace' && dir !== '/') go(parentOf(dir));
    };
    addEventListener('dragenter', onEnter); addEventListener('dragover', onOver); addEventListener('dragleave', onLeave); addEventListener('drop', onDrop); addEventListener('keydown', onKey);
    const onUp = (it) => { if (it.state === 'done' && it.dir === dir && it.src === SRC) refresh(); };
    const refresh = W.debounce(load, 300);
    U.listeners.add(onUp);
    cleanups.push(() => { removeEventListener('dragenter', onEnter); removeEventListener('dragover', onOver); removeEventListener('dragleave', onLeave); removeEventListener('drop', onDrop); removeEventListener('keydown', onKey); U.listeners.delete(onUp); });
    box.append(h('div.v-loading', h('span.spin'), 'Загружаю…'));
    load();
  }

  function dl(url) { const a = h('a', { href: url, download: '' }); document.body.append(a); a.click(); a.remove(); }
  async function del(paths, done) {
    const n = paths.length;
    const remote = SRC !== 'local';
    if (!(await W.confirm('Удалить ' + (n === 1 ? '«' + baseName(paths[0]) + '»' : n + ' ' + W.plural(n, ['объект', 'объекта', 'объектов'])) + '?',
      remote ? 'Удалится с «' + srcName() + '» насовсем — корзины на другом сервере нет.' : 'Всё попадёт в корзину и будет там 30 дней.', remote ? 'Удалить насовсем' : 'В корзину', true))) return;
    try { await api.post('files/delete', withSrc({ paths })); W.toast(remote ? 'Удалено' : 'Перенесено в корзину', 'ok'); done(); } catch (e) { W.toast(e.message, 'bad'); }
  }
  function newFolder(dir) {
    const inp = h('input.input', { placeholder: 'Новая папка', maxlength: '255' });
    W.sheet({ title: 'Новая папка', body: h('label.field', h('span', 'Название'), inp), actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
      try { await api.post('files/mkdir', withSrc({ path: dir, name: inp.value.trim() || 'Новая папка' })); close(); W.go(location.hash); } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.closest('.sheet').querySelector('.btn.primary').click(); });
  }
  function renameSheet(p, done) {
    const old = baseName(p);
    const inp = h('input.input', { value: old, maxlength: '255' });
    W.sheet({ title: 'Переименовать', body: h('label.field', h('span', 'Новое имя'), inp), actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
      try { await api.post('files/rename', withSrc({ path: p, name: inp.value.trim() })); close(); done(); } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
    setTimeout(() => { const dot = old.lastIndexOf('.'); inp.setSelectionRange(0, dot > 0 ? dot : old.length); }, 80);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.closest('.sheet').querySelector('.btn.primary').click(); });
  }
  /* выбор папки назначения — на этом же или на другом сервере */
  function moveSheet(paths, copy, done) {
    const from = SRC;
    let to = SRC, cur = parentOf(paths[0]);
    const listEl = h('div.f-pick');
    const crumbs = h('div.f-crumbs.sm');
    const targets = () => [{ id: 'local', name: 'Этот сервер', connected: true }].concat(HOSTS.filter((x) => x.connected));
    const srcSeg = h('div.chips.f-srcs.sm');
    const paintSeg = () => {
      const t = targets();
      srcSeg.hidden = t.length < 2;
      srcSeg.replaceChildren(...t.map((x) => h('button.chip' + (x.id === to ? '.on' : ''), { type: 'button', onclick: () => { to = x.id; cur = to === from ? parentOf(paths[0]) : '/'; paintSeg(); load(); } },
        icon(x.id === 'local' ? 'disk' : 'server'), x.name)));
    };
    async function load() {
      crumbs.replaceChildren(h('a', { href: '#', onclick: (e) => { e.preventDefault(); cur = '/'; load(); } }, icon(to === 'local' ? 'disk' : 'server'), srcName(to)),
        ...cur.split('/').filter(Boolean).flatMap((s, i, a) => [icon('right'), h('a', { href: '#', onclick: (e) => { e.preventDefault(); cur = '/' + a.slice(0, i + 1).join('/'); load(); } }, s)]));
      listEl.replaceChildren(h('div.v-loading', h('span.spin')));
      try {
        const dirs = (await api.get('files/list?path=' + enc(cur) + sq(to))).items.filter((x) => x.dir).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
        listEl.replaceChildren(...(dirs.length ? dirs.map((d) => {
          const p = join(cur, d.name);
          const blocked = to === from && paths.some((x) => p === x || p.startsWith(x + '/'));
          return h('button.f-pick-row', { type: 'button', disabled: blocked, onclick: () => { cur = p; load(); } }, kindIcon('dir'), h('span.grow.ellipsis', d.name), icon('right'));
        }) : [h('div.f-none', 'Подпапок нет')]));
      } catch (e) { listEl.replaceChildren(h('div.error-box', e.message)); }
    }
    paintSeg();
    load();
    const n = paths.length;
    W.sheet({ title: (copy ? 'Копировать ' : 'Переместить ') + (n === 1 ? '«' + baseName(paths[0]) + '»' : n + ' ' + W.plural(n, ['объект', 'объекта', 'объектов'])), body: [srcSeg, crumbs, listEl],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: copy ? 'Копировать сюда' : 'Переместить сюда', kind: 'primary', icon: copy ? 'copy' : 'right', onClick: async (close) => {
        const far = to !== from;
        const t0 = Date.now();
        if (far) W.toast((copy ? 'Копирую' : 'Переношу') + ' на «' + srcName(to) + '»… большие файлы могут идти долго', 'ok');
        try {
          await api.post('files/move', withSrc({ paths, dest: cur, copy, to: far ? to : undefined }, from));
          close();
          W.toast((copy ? 'Скопировано' : 'Перемещено') + (far ? ' на «' + srcName(to) + '» за ' + Math.max(1, Math.round((Date.now() - t0) / 1000)) + ' с' : ''), 'ok');
          done();
        } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
  }

  /* ---------- SFTP-серверы ---------- */
  function hostMenu(anchor, ho) {
    W.menu(anchor, [
      ho.connected ? { icon: 'x', label: 'Отключиться', onClick: async () => { await api.post('files/hosts/' + ho.id + '/disconnect'); await refreshHosts(); W.go(location.hash); } }
        : { icon: 'unlock', label: 'Подключиться', onClick: () => connectHost(ho, async () => { await refreshHosts(); W.go(location.hash); }) },
      { icon: 'settings', label: 'Настройки сервера', onClick: () => hostSheet(ho) },
      ho.hostkey ? { icon: 'fingerprint', label: 'Сбросить ключ сервера', onClick: () => forgetKey(ho) } : null,
      '-',
      { icon: 'trash', label: 'Убрать из списка', danger: true, onClick: async () => {
        if (!(await W.confirm('Убрать «' + ho.name + '»?', 'Файлы на сервере останутся как есть — пропадёт только подключение отсюда.', 'Убрать', true))) return;
        await api.del('files/hosts/' + ho.id); await refreshHosts(); W.go(hrefOf('/', 'local'));
      } },
    ]);
  }
  async function forgetKey(ho) {
    if (!(await W.confirm('Сбросить ключ «' + ho.name + '»?', 'При следующем подключении снова покажу отпечаток — сверь его с сервером. Делай это, только если сервер переустанавливали.', 'Сбросить', true))) return;
    await api.post('files/hosts/' + ho.id + '/forget-key'); await refreshHosts(); W.toast('Ключ сброшен', 'ok');
  }
  const VAULT_KIND = { ssh: 'SSH-ключ', login: 'логин и пароль' };
  function hostSheet(ho) {
    const f = (ph, v, extra) => h('input.input', { placeholder: ph, value: v == null ? '' : v, autocapitalize: 'off', spellcheck: 'false', ...extra });
    const name = f('Мой VPS', ho && ho.name, { maxlength: '60' });
    const host = f('1.2.3.4 или example.com', ho && ho.host);
    const port = f('22', ho ? ho.port : 22, { inputmode: 'numeric' });
    const user = f('root', ho && ho.user);
    const root = f('домашняя папка', ho && ho.root);
    const vaultSel = h('select.input');
    const vaultBox = h('div.field', h('span', 'Пароль или ключ'), vaultSel);
    const fillVault = () => {
      const list = W.vaultEntries ? W.vaultEntries(['ssh', 'login']) : [];
      const open = W.vault && W.vault.key;
      vaultSel.replaceChildren(h('option', { value: '' }, 'Спрашивать при подключении (не сохраняется)'),
        ...list.sort((a, b) => (a.d.type === 'ssh' ? 0 : 1) - (b.d.type === 'ssh' ? 0 : 1) || String(a.d.name).localeCompare(String(b.d.name), 'ru'))
          .map((it) => h('option', { value: it.id }, (it.d.name || 'Без названия') + ' — ' + VAULT_KIND[it.d.type])),
        ho && ho.vault && !list.some((x) => x.id === ho.vault) ? h('option', { value: ho.vault }, open ? 'Запись не найдена в хранилище' : 'Запись из хранилища (оно закрыто)') : null);
      vaultSel.value = (ho && ho.vault) || '';
      vaultBox.querySelector('.f-vault-open')?.remove();
      if (!open) vaultBox.append(h('button.btn.ghost.sm.f-vault-open', { type: 'button', style: { justifySelf: 'start' }, onclick: async () => { if (await W.vaultEnsure()) fillVault(); } }, icon('unlock'), 'Выбрать из хранилища паролей'));
    };
    fillVault();
    // запись SSH вида root@1.2.3.4:22 — подставим адрес, пользователя и порт
    vaultSel.addEventListener('change', () => {
      const it = W.vaultEntries().find((x) => x.id === vaultSel.value);
      if (!it) return;
      const m = /^(?:([^@\s]+)@)?([^:\s]+)(?::(\d+))?$/.exec(String(it.d.host || '').trim());
      if (m) { if (!host.value) host.value = m[2]; if (!user.value && m[1]) user.value = m[1]; if (m[3] && (!port.value || port.value === '22')) port.value = m[3]; }
      if (!user.value && it.d.user) user.value = it.d.user;
      if (!name.value) name.value = it.d.name || '';
    });
    W.sheet({ title: ho ? 'Сервер «' + ho.name + '»' : 'Подключить сервер по SFTP', body: [
      h('p.muted', 'Подойдёт любой сервер с SSH. Пароли и ключи сюда не сохраняются: их берём из хранилища паролей (оно шифруется в браузере) и держим в памяти только пока открыто подключение.'),
      h('label.field', h('span', 'Название'), name),
      h('div.form-2', h('label.field', h('span', 'Адрес'), host), h('label.field', h('span', 'Порт'), port)),
      h('div.form-2', h('label.field', h('span', 'Пользователь'), user), h('label.field', h('span', 'Папка'), root)),
      vaultBox,
      ho && ho.hostkey ? h('p.hint', icon('fingerprint'), ' Ключ сервера запомнен: ', h('code', ho.hostkey)) : null],
    actions: [{ label: 'Отмена', kind: 'ghost' }, { label: ho ? 'Сохранить' : 'Добавить', kind: 'primary', icon: 'check', onClick: async (close) => {
      const b = { name: name.value.trim(), host: host.value.trim(), port: +port.value || 22, user: user.value.trim(), root: root.value.trim(), vault: vaultSel.value || null };
      try {
        const r = ho ? await api.put('files/hosts/' + ho.id, b) : await api.post('files/hosts', b);
        close(); await refreshHosts();
        W.go(hrefOf('/', r.host.id));
      } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
  }
  /** спросить пароль или ключ один раз — нигде не сохраняется */
  function askCreds(ho) {
    return new Promise((resolve) => {
      let mode = 'pass', res = null;
      const pw = W.passwordInput({ placeholder: 'пароль ' + ho.user + '@' + ho.host, autocomplete: 'off' });
      const key = h('textarea.input.f-key', { placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----', spellcheck: 'false', autocapitalize: 'off', rows: '5' });
      const phrase = W.passwordInput({ placeholder: 'пароль ключа, если есть', autocomplete: 'off' });
      const passBox = h('label.field', h('span', 'Пароль'), pw);
      const keyBox = h('div', h('label.field', h('span', 'Закрытый ключ'), key), h('label.field', h('span', 'Пароль ключа'), phrase));
      keyBox.hidden = true;
      const seg = h('div.seg', [['pass', 'Пароль'], ['key', 'SSH-ключ']].map(([k, t]) => h('button' + (k === mode ? '.on' : ''), { type: 'button', onclick: () => {
        mode = k; seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', (i === 0) === (k === 'pass'))); passBox.hidden = k !== 'pass'; keyBox.hidden = k === 'pass';
      } }, t)));
      const s = W.sheet({ title: 'Вход на «' + ho.name + '»', body: [seg, passBox, keyBox, h('p.hint', 'Не сохраняется. Чтобы не вводить каждый раз — положи пароль или ключ в «Пароли» и выбери запись в настройках сервера.')],
        onClose: () => resolve(res),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Подключиться', kind: 'primary', icon: 'unlock', onClick: (close) => {
          res = mode === 'pass' ? (pw.input.value ? { password: pw.input.value } : null) : (key.value.trim() ? { privateKey: key.value.trim() + '\n', passphrase: phrase.input.value || undefined } : null);
          if (!res) return W.toast(mode === 'pass' ? 'Введи пароль' : 'Вставь ключ', 'bad');
          close();
        } }] });
      pw.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
    });
  }
  function trustSheet(ho, k) {
    return new Promise((resolve) => {
      let yes = false;
      W.sheet({ title: 'Первое подключение к «' + ho.name + '»', body: [
        h('p', 'Сервер представился ключом. Убедись, что это действительно твой сервер, а не подмена по дороге:'),
        h('div.code-box.f-fp', h('small', k.type || 'ключ'), h('b', k.fingerprint)),
        h('p.hint', 'На самом сервере выполни ', h('code', 'ssh-keygen -lf /etc/ssh/ssh_host_' + (/rsa/.test(k.type) ? 'rsa' : /ecdsa/.test(k.type) ? 'ecdsa' : 'ed25519') + '_key.pub'), ' — отпечатки должны совпасть. Дальше ключ запомнится, и о подмене я предупрежу.')],
      onClose: () => resolve(yes),
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Совпадает, подключиться', kind: 'primary', icon: 'check', onClick: (close) => { yes = true; close(); } }] });
    });
  }
  function changedSheet(ho, k) {
    W.sheet({ title: '⚠️ Ключ сервера изменился', body: [
      h('p', 'Подключение к «' + ho.name + '» отклонено: сервер показал не тот ключ, что раньше. Так бывает после переустановки системы — или если кто-то подменяет соединение.'),
      h('div.code-box.f-fp', h('small', 'было'), h('b', k.known)), h('div.code-box.f-fp.bad', h('small', 'сейчас · ' + (k.type || '')), h('b', k.fingerprint)),
      h('p.hint', 'Если сервер не переустанавливали — не подключайся и проверь его. Бот уже написал об этом в Telegram.')],
    actions: [{ label: 'Закрыть', kind: 'ghost' }, { label: 'Сбросить запомненный ключ', kind: 'danger', onClick: async (close) => { close(); await forgetKey(ho); } }] });
  }
  /** креды: из записи хранилища (если привязана) или спросить; затем подключение с проверкой ключа хоста */
  async function connectHost(ho, after) {
    let creds = null;
    if (ho.vault) {
      if (!(await W.vaultEnsure())) return false;
      const it = W.vaultEntries().find((x) => x.id === ho.vault);
      if (it) creds = it.d.type === 'ssh' ? (it.d.privkey ? { privateKey: it.d.privkey, passphrase: it.d.passphrase || undefined } : null) : (it.d.pass ? { password: it.d.pass } : null);
      if (!creds) W.toast(it ? 'В записи «' + (it.d.name || '') + '» нет пароля или ключа' : 'Запись в хранилище не найдена', 'bad');
    }
    if (!creds) creds = await askCreds(ho);
    if (!creds) return false;
    let trust;
    for (let i = 0; i < 2; i++) {
      try {
        await api.post('files/hosts/' + ho.id + '/connect', { ...creds, trust });
        W.toast('Подключено к «' + ho.name + '»', 'ok');
        if (after) after();
        return true;
      } catch (e) {
        if (e.code === 'hostkey-new' && !trust) { if (!(await trustSheet(ho, e.data))) return false; trust = e.data.fingerprint; continue; }
        if (e.code === 'hostkey-changed') { changedSheet(ho, e.data); return false; }
        W.toast(e.message, 'bad');
        return false;
      }
    }
    return false;
  }

  /* ---------- просмотр ---------- */
  function preview(files, idx, onChange) {
    let i = idx;
    const stage = h('div.f-pv');
    const title = h('b.ellipsis');
    const meta = h('small');
    const nav = h('div.row', { style: { gap: '4px' } });
    let s;
    function paint() {
      const f = files[i];
      title.textContent = f.name;
      meta.textContent = W.bytes(f.size) + ' · ' + fdate(f.mtime) + (files.length > 1 ? ' · ' + (i + 1) + ' из ' + files.length : '');
      const url = rawUrl(f.path);
      let el;
      if (f.kind === 'image') el = h('img.f-pv-img', { src: url, alt: f.name });
      else if (f.kind === 'video') el = h('video.f-pv-media', { src: url, controls: true, autoplay: true, playsinline: true, preload: 'metadata' });
      else if (f.kind === 'audio') el = h('div.f-pv-audio', kindIcon('audio', true), h('audio', { src: url, controls: true, autoplay: true }));
      else if (f.kind === 'pdf') el = h('iframe.f-pv-pdf', { src: url, title: f.name });
      else if (f.kind === 'text') { el = h('div.f-pv-text', h('div.v-loading', h('span.spin'))); api.get('files/text?path=' + enc(f.path) + sq()).then((t) => el.replaceChildren(h('pre.f-code', t.text || ' ')), (e) => el.replaceChildren(h('div.f-none', e.message))); }
      else el = h('div.f-pv-none', kindIcon(f.kind, true), h('p', 'Предпросмотра для этого типа нет'), h('button.btn.primary', { type: 'button', onclick: () => dl(rawUrl(f.path, true)) }, icon('download'), 'Скачать'));
      stage.replaceChildren(el);
      nav.replaceChildren(
        f.kind === 'text' ? h('button.btn.sm', { type: 'button', onclick: () => { s.close(); editText(f.path, onChange); } }, icon('edit'), h('span.hide-phone', 'Править')) : null,
        SRC === 'local' ? h('button.icon-btn', { type: 'button', 'aria-label': 'Ссылка', title: 'Ссылка для скачивания', onclick: () => shareSheet(f.path) }, icon('link')) : null,
        h('button.icon-btn', { type: 'button', 'aria-label': 'Скачать', title: 'Скачать', onclick: () => dl(rawUrl(f.path, true)) }, icon('download')),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Закрыть', title: 'Закрыть', onclick: () => s.close() }, icon('x')));
    }
    const step = (d) => { if (files.length < 2) return; i = (i + d + files.length) % files.length; paint(); };
    const onKey = (e) => { if (e.target.tagName === 'VIDEO') return; if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); };
    s = W.sheet({ title: '', wide: true, body: [
      h('div.f-pv-head', h('div.grow', title, meta), nav),
      h('div.f-pv-wrap', files.length > 1 ? h('button.f-pv-arrow.l', { type: 'button', 'aria-label': 'Предыдущий', onclick: () => step(-1) }, icon('left')) : null, stage,
        files.length > 1 ? h('button.f-pv-arrow.r', { type: 'button', 'aria-label': 'Следующий', onclick: () => step(1) }, icon('right')) : null)],
    onClose: () => removeEventListener('keydown', onKey) });
    s.el.classList.add('f-pv-sheet');
    addEventListener('keydown', onKey);
    // свайп на телефоне
    let x0 = null;
    stage.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    stage.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); x0 = null; }, { passive: true });
    paint();
  }

  /* ---------- редактор текста ---------- */
  async function editText(p, done) {
    let t;
    const src = SRC;
    try { t = await api.get('files/text?path=' + enc(p) + sq(src)); } catch (e) { return W.toast(e.message, 'bad'); }
    let mtime = t.mtime, dirty = false;
    const ta = h('textarea.f-editor', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Текст файла' });
    ta.value = t.text;
    const info = h('span.hint');
    const paintInfo = () => { const lines = ta.value.split('\n').length; info.textContent = (dirty ? '● не сохранено · ' : '') + lines + ' ' + W.plural(lines, ['строка', 'строки', 'строк']) + ' · Ctrl+S — сохранить'; };
    paintInfo();
    async function save() {
      try { mtime = (await api.put('files/text', withSrc({ path: p, text: ta.value, mtime }, src))).mtime; dirty = false; paintInfo(); W.toast('Сохранено', 'ok'); return true; }
      catch (e) { W.toast(e.message, 'bad'); return false; }
    }
    ta.addEventListener('input', () => { if (!dirty) { dirty = true; } paintInfo(); });
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); const a = ta.selectionStart; ta.setRangeText('  ', a, ta.selectionEnd, 'end'); dirty = true; paintInfo(); }
    });
    W.sheet({ title: baseName(p), wide: true, dismissable: true, body: [ta, info], onClose: () => { if (done) done(); },
      actions: [{ label: 'Закрыть', kind: 'ghost', onClick: async (close) => { if (!dirty || (await W.confirm('Закрыть без сохранения?', 'Изменения пропадут.', 'Закрыть', true))) close(); } },
        { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => { if (await save()) close(); } }] }).el.classList.add('f-edit-sheet');
    setTimeout(() => ta.focus(), 80);
  }

  /* ---------- ссылки ---------- */
  const absUrl = (u) => (u.startsWith('/') ? location.origin + u : u);
  function qrNode(text) {
    const box = h('div.qr.f-qr');
    if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(text); q.make(); box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }
    return box;
  }
  function shareSheet(p) {
    const days = h('select.input', [[1, '1 день'], [7, '7 дней'], [30, '30 дней'], [0, 'Бессрочно']].map(([v, t]) => h('option', { value: v, selected: v === 7 }, t)));
    const max = h('select.input', [[0, 'Без ограничений'], [1, '1 раз'], [5, '5 раз'], [20, '20 раз']].map(([v, t]) => h('option', { value: v }, t)));
    const out = h('div');
    const s = W.sheet({ title: 'Ссылка на «' + baseName(p) + '»', body: [h('p.muted', 'Скачать сможет любой, у кого есть ссылка, — без входа. Папка скачивается ZIP-архивом. О каждом скачивании напишет бот.'),
      h('div.form-2', h('label.field', h('span', 'Действует'), days), h('label.field', h('span', 'Скачиваний'), max)), out],
    actions: [{ label: 'Закрыть', kind: 'ghost' }, { label: 'Создать ссылку', kind: 'primary', icon: 'link', onClick: async () => {
      try {
        const sh = (await api.post('files/shares', { path: p, days: +days.value, max: +max.value })).share;
        const url = absUrl(sh.url);
        out.replaceChildren(h('div.f-share-out', qrNode(url), h('div.grow', h('div.code-box.f-url', url), h('button.btn.primary.block', { type: 'button', onclick: () => W.copy(url, 'Ссылка скопирована') }, icon('copy'), 'Скопировать'))));
        W.copy(url, 'Ссылка создана и скопирована');
        s.el.querySelector('.sheet-actions .btn.primary').remove();
      } catch (e) { W.toast(e.message, 'bad'); }
    } }] });
  }
  async function sharesTab(body) {
    const box = h('div.glass.v-pad');
    body.append(box);
    let list;
    try { list = (await api.get('files/shares')).shares; } catch (e) { box.append(h('div.error-box', e.message)); return; }
    if (!list.length) { box.classList.add('empty'); box.append(h('div.tile-ic', icon('link')), h('h3', 'Ссылок нет'), h('p', 'В меню файла выбери «Ссылка для скачивания» — получишь адрес и QR-код, по которому файл скачают без входа.')); return; }
    const now = Date.now();
    box.append(h('div.list', list.map((s) => {
      const dead = (s.expires && s.expires < now) || (s.max && s.count >= s.max);
      return h('div.li' + (dead ? '.f-dead' : ''), kindIcon(s.path.includes('.') ? 'file' : 'dir'),
        h('div.li-main', h('b', s.name), h('span', s.path + ' · скачали ' + s.count + (s.max ? ' из ' + s.max : '') + ' · ' + (dead ? 'не действует' : s.expires ? 'до ' + new Date(s.expires).toLocaleDateString('ru-RU') : 'бессрочно'))),
        dead ? null : h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ссылку', title: 'Скопировать', onclick: () => W.copy(absUrl(s.url), 'Ссылка скопирована') }, icon('copy')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Отозвать', title: 'Отозвать', onclick: async () => { await api.del('files/shares/' + s.token); W.toast('Ссылка отозвана', 'ok'); W.go(location.hash); } }, icon('x')));
    })));
  }

  /* ---------- корзина ---------- */
  async function trashTab(body) {
    const box = h('div.glass.v-pad');
    body.append(box);
    let r;
    try { r = await api.get('files/trash'); } catch (e) { box.append(h('div.error-box', e.message)); return; }
    if (!r.items.length) { box.classList.add('empty'); box.append(h('div.tile-ic', icon('trash')), h('h3', 'Корзина пуста'), h('p', 'Удалённые файлы лежат здесь ' + r.days + ' дней, потом исчезают насовсем.')); return; }
    const size = r.items.reduce((a, x) => a + (x.size || 0), 0);
    box.append(h('div.v-hg-head', h('div.grow', h('b', r.items.length + ' ' + W.plural(r.items.length, ['объект', 'объекта', 'объектов']) + ' · ' + W.bytes(size)), h('span.muted', 'Удаляются насовсем через ' + r.days + ' дней')),
      h('button.btn.danger.sm', { type: 'button', onclick: async () => { if (!(await W.confirm('Очистить корзину?', 'Файлы удалятся с диска насовсем.', 'Очистить', true))) return; await api.del('files/trash'); W.go(location.hash); } }, icon('trash'), 'Очистить')));
    box.append(h('div.list', r.items.map((it) => {
      const left = Math.max(0, Math.ceil((it.ts + r.days * 864e5 - Date.now()) / 864e5));
      return h('div.li', kindIcon(it.dir ? 'dir' : 'file'),
        h('div.li-main', h('b', it.name), h('span', 'из ' + it.orig + (it.size != null ? ' · ' + W.bytes(it.size) : '') + ' · удалено ' + W.ago(it.ts) + ' · осталось ' + left + ' ' + W.plural(left, ['день', 'дня', 'дней']))),
        h('button.btn.sm', { type: 'button', onclick: async () => { try { const p = (await api.post('files/trash/' + it.id + '/restore')).path; W.toast('Восстановлено: ' + p, 'ok'); W.go(location.hash); } catch (e) { W.toast(e.message, 'bad'); } } }, icon('refresh'), h('span.hide-phone', 'Вернуть')),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить насовсем', title: 'Удалить насовсем', onclick: async () => { if (!(await W.confirm('Удалить насовсем?', '«' + it.name + '» исчезнет с диска.', 'Удалить', true))) return; await api.del('files/trash/' + it.id); W.go(location.hash); } }, icon('x')));
    })));
  }

  W.filesCommands = () => [
    { group: 'Файлы', icon: 'upload', label: 'Загрузить файлы', run: () => W.filesUpload(false) },
    { group: 'Файлы', icon: 'folder', label: 'Загрузить папку', run: () => W.filesUpload(true) },
    { group: 'Файлы', icon: 'link', label: 'Файлы: ссылки для скачивания', run: () => W.go('#/m/files/shares') },
    { group: 'Файлы', icon: 'trash', label: 'Файлы: корзина', run: () => W.go('#/m/files/trash') },
    { group: 'Файлы', icon: 'server', label: 'Подключить сервер по SFTP', run: () => { W.go('#/m/files/browse'); setTimeout(() => hostSheet(null), 150); } },
    ...HOSTS.map((x) => ({ group: 'Файлы', icon: 'server', label: 'Файлы на «' + x.name + '»', run: () => W.go(hrefOf('/', x.id)) })),
  ];
})();
