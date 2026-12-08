// Заметки: три колонки (папки и теги · список · редактор), markdown с предпросмотром, связи [[…]] с подсказкой,
// обратные ссылки и упоминания, ежедневная заметка, шаблоны, история версий, шифрование ключом хранилища паролей,
// граф связей, картинки из буфера, импорт .md (Obsidian) и экспорт в ZIP. Сохраняется само.
(function () {
  const { h, icon, api } = W;
  const enc = encodeURIComponent;
  const ago = (ts) => {
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('ru-RU', d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const full = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  /** сниппет поиска: \u0001…\u0002 → <mark> (после экранирования) */
  const snip = (s) => { const el = h('span'); el.innerHTML = W.md.esc(s || '').replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>'); return el; };
  const hue = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % 360; };
  const MODE_KEY = 'ws:notesMode';

  /** общий кэш для Ctrl+K: названия заметок */
  const C = { titles: [] };

  W.modViews.notes = function (sub) {
    const page = h('div.page.nt-page');
    const S = {
      meta: null, list: [], filter: { kind: 'all' }, q: '', note: null, plain: null, locked: false,
      mode: localStorage.getItem(MODE_KEY) || 'edit', dirty: false, saving: null, timer: null, err: null,
    };
    const side = h('aside.nt-side'), mid = h('section.nt-list'), ed = h('section.nt-ed');
    page.append(h('div.nt-shell', side, mid, ed));
    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    const exists = (t) => !!S.meta && S.meta.titles.some((x) => x.title.toLowerCase() === String(t).trim().toLowerCase());
    const byTitle = (t) => S.meta && S.meta.titles.find((x) => x.title.toLowerCase() === String(t).trim().toLowerCase());
    const setHash = (id) => {
      const hash = '#/m/notes' + (id ? '/' + id : '');
      // адрес меняем, только если эта вкладка сейчас открыта (фоновая догрузка не должна уводить адрес)
      if (location.hash !== hash && /^#\/m\/notes(\/|\?|$)/.test(location.hash || '')) history.replaceState(null, '', hash);
      const t = W.tabs && W.tabs.list().find((x) => x.key === 'm:notes');
      if (t) t.hash = hash;
    };

    /* ---------- загрузка ---------- */
    async function loadMeta() {
      try { S.meta = await api.get('notes/meta'); C.titles = S.meta.titles; } catch (e) { W.toast(e.message, 'bad'); return; }
      renderSide();
    }
    async function loadList() {
      const f = S.filter, p = new URLSearchParams();
      if (S.q) p.set('q', S.q);
      if (f.kind === 'folder') p.set('folder', f.path);
      if (f.kind === 'root') p.set('folder', '');
      if (f.kind === 'tag') p.set('tag', f.tag);
      if (f.kind === 'pinned') p.set('pinned', '1');
      if (f.kind === 'trash') p.set('trash', '1');
      try { S.list = (await api.get('notes?' + p)).notes; } catch (e) { W.toast(e.message, 'bad'); S.list = []; }
      if (f.kind === 'root') S.list = S.list.filter((n) => !n.folder);
      renderList();
    }
    function setFilter(f) { S.filter = f; S.q = ''; renderSide(); loadList(); if (W.isPhone()) W.closeSheets(); }

    /* ---------- слева: новая, сегодня, папки, теги ---------- */
    function sideContent() {
      const m = S.meta || { folders: [], tags: [], total: 0, pinned: 0, trash: 0 };
      const f = S.filter;
      const item = (on, ic, label, count, onclick, extra = {}) => h('button.wm-f.nt-f' + (on ? '.on' : ''), { type: 'button', onclick, ...extra }, icon(ic), h('span', label), count ? h('i', String(count)) : null);
      const folders = m.folders.map((x) => {
        const depth = x.path.split('/').length - 1, name = x.path.split('/').pop();
        const more = h('button.icon-btn.xs.nt-fmore', { type: 'button', 'aria-label': 'Папка ' + x.path, onclick: (e) => { e.stopPropagation(); folderMenu(more, x.path); } }, icon('more'));
        const b = item(f.kind === 'folder' && f.path === x.path, 'folder', name, x.total, () => setFilter({ kind: 'folder', path: x.path }), { style: { paddingLeft: 10 + depth * 14 + 'px' }, title: x.path });
        b.append(more);
        // перетащить заметку на папку — перенести
        b.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-note')) { e.preventDefault(); b.classList.add('drop'); } });
        b.addEventListener('dragleave', () => b.classList.remove('drop'));
        b.addEventListener('drop', (e) => { e.preventDefault(); b.classList.remove('drop'); moveNote(+e.dataTransfer.getData('text/x-note'), x.path); });
        return b;
      });
      return [
        h('div.nt-new',
          h('button.btn.primary.nt-newbtn', { type: 'button', onclick: () => newNote() }, icon('plus'), 'Заметка'),
          h('button.btn.nt-today', { type: 'button', title: 'Заметка дня (' + (m.today || '') + ')', onclick: () => openDaily() }, icon('clock'), 'Сегодня')),
        h('nav.wm-folders',
          item(f.kind === 'all', 'note', 'Все заметки', m.total, () => setFilter({ kind: 'all' })),
          m.pinned ? item(f.kind === 'pinned', 'sparkles', 'Закреплённые', m.pinned, () => setFilter({ kind: 'pinned' })) : null,
          item(false, 'link', 'Граф связей', 0, () => graphSheet())),
        h('div.nt-sec', h('span', 'Папки'), h('button.icon-btn.xs', { type: 'button', 'aria-label': 'Новая папка', title: 'Новая папка', onclick: () => folderSheet('') }, icon('plus'))),
        h('nav.wm-folders.nt-folders', m.root ? item(f.kind === 'root', 'note', 'Без папки', m.root, () => setFilter({ kind: 'root' })) : null, ...folders,
          !folders.length ? h('p.nt-hint', 'Папок пока нет') : null),
        m.tags.length ? h('div.nt-sec', h('span', 'Теги')) : null,
        m.tags.length ? h('div.nt-tags', m.tags.slice(0, 40).map((t) => h('button.nt-tag' + (f.kind === 'tag' && f.tag === t.tag ? '.on' : ''), { type: 'button', onclick: () => setFilter({ kind: 'tag', tag: t.tag }), title: '#' + t.tag }, h('span', '#' + t.tag), h('i', String(t.n))))) : null,
        h('div.spacer'),
        h('nav.wm-folders',
          item(f.kind === 'trash', 'trash', 'Корзина', m.trash, () => setFilter({ kind: 'trash' })),
          item(false, 'upload', 'Импорт .md', 0, () => importSheet()),
          item(false, 'download', 'Скачать всё (ZIP)', 0, () => { location.href = '/api/notes/export'; })),
      ];
    }
    function renderSide() { side.replaceChildren(...sideContent().filter(Boolean)); }
    function folderMenu(anchor, path) {
      W.menu(anchor, [
        { icon: 'plus', label: 'Заметка в этой папке', onClick: () => newNote({ folder: path }) },
        { icon: 'folder', label: 'Вложенная папка', onClick: () => folderSheet(path) },
        { icon: 'edit', label: 'Переименовать или перенести', onClick: () => renameFolder(path) },
        '-',
        { icon: 'trash', label: 'Удалить папку', danger: true, onClick: async () => {
          if (!(await W.confirm('Удалить папку «' + path + '»?', 'Заметки не удалятся — переедут на уровень выше.', 'Удалить папку', true))) return;
          const m = await act(() => api.del('notes/folders?path=' + enc(path)), 'Папка удалена');
          if (m) { S.meta = m; if (S.filter.path === path) S.filter = { kind: 'all' }; renderSide(); loadList(); if (S.note) refreshNote(); }
        } },
      ]);
    }
    function folderSheet(parent) {
      const name = h('input.input', { placeholder: 'Название папки', maxlength: 80 });
      const s = W.sheet({ title: parent ? 'Папка в «' + parent + '»' : 'Новая папка', body: [name],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
          const m = await act(() => api.post('notes/folders', { path: (parent ? parent + '/' : '') + name.value }));
          if (m) { close(); S.meta = m; renderSide(); }
        } }] });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
      setTimeout(() => name.focus(), 50);
    }
    function renameFolder(path) {
      const name = h('input.input', { value: path, maxlength: 200 });
      W.sheet({ title: 'Папка «' + path.split('/').pop() + '»', body: [h('label.field', h('span', 'Путь'), name, h('span.faint', 'Через «/» — вложенность: «Работа/Проекты». Всё содержимое переедет вместе с папкой.'))],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
          const m = await act(() => api.put('notes/folders', { from: path, to: name.value }), 'Готово');
          if (m) { close(); S.meta = m; if (S.filter.path === path) S.filter = { kind: 'folder', path: name.value.trim() }; renderSide(); loadList(); if (S.note) refreshNote(); }
        } }] });
    }

    /* ---------- середина: поиск и список ---------- */
    function filterName() {
      const f = S.filter;
      return { all: 'Все заметки', pinned: 'Закреплённые', root: 'Без папки', trash: 'Корзина', folder: (f.path || '').split('/').pop(), tag: '#' + f.tag }[f.kind];
    }
    function renderList() {
      const search = h('input.input.wm-search', { type: 'search', placeholder: 'Поиск по заметкам', value: S.q, 'aria-label': 'Поиск заметок' });
      const go = W.debounce(() => { S.q = search.value.trim(); loadList(); }, 250);
      search.addEventListener('input', go);
      const trash = S.filter.kind === 'trash';
      const rows = S.list.map((n) => {
        const row = h('button.nt-row' + (S.note && S.note.id === n.id ? '.on' : ''), { type: 'button', dataset: { id: n.id }, draggable: !trash, onclick: () => (trash ? trashSheet(n) : openNote(n.id)) },
          h('div.nt-row-top', n.pinned ? h('span.nt-pin', '📌') : null, n.enc ? icon('lock') : null, h('b', n.title), h('span.wm-date', ago(trash ? n.deleted : n.updated))),
          n.snippet ? h('div.nt-row-sub', snip(n.snippet)) : n.enc ? h('div.nt-row-sub.faint', 'зашифрована') : null,
          (n.folder && S.filter.kind !== 'folder') || n.tags.length ? h('div.nt-row-meta', n.folder && S.filter.kind !== 'folder' ? h('span', icon('folder'), n.folder) : null, ...n.tags.slice(0, 3).map((t) => h('i', '#' + t))) : null);
        row.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-note', String(n.id)); e.dataTransfer.effectAllowed = 'move'; });
        return row;
      });
      mid.replaceChildren(
        h('div.wm-list-head',
          h('button.icon-btn.sm.nt-m', { type: 'button', 'aria-label': 'Папки и теги', onclick: () => W.sheet({ title: 'Заметки', body: h('div.nt-side.in-sheet', ...sideContent().filter(Boolean)) }) }, icon('menu')),
          h('div.wm-list-title', h('b', filterName()), h('span.faint', S.list.length ? String(S.list.length) : '')),
          trash && S.list.length ? h('button.btn.sm.ghost', { type: 'button', onclick: emptyTrash }, 'Очистить') : null,
          h('button.icon-btn.sm.nt-m', { type: 'button', 'aria-label': 'Сегодня', onclick: () => openDaily() }, icon('clock')),
          !trash ? h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Новая заметка', title: 'Новая заметка (Alt+N)', onclick: () => newNote() }, icon('plus')) : null),
        search,
        h('div.wm-rows', rows.length ? rows : h('p.wm-none', S.q ? 'Ничего не нашлось' : trash ? 'Корзина пуста' : 'Здесь пока пусто')));
      if (S.q) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
    }
    function trashSheet(n) {
      W.sheet({ title: n.title, body: [h('p.muted', 'В корзине с ' + full(n.deleted) + '. Через 30 дней удалится сама.')],
        actions: [{ label: 'Удалить насовсем', kind: 'danger', onClick: async (close) => { if (await act(() => api.del('notes/' + n.id + '?forever=1'), 'Удалено')) { close(); loadMeta(); loadList(); } } },
          { label: 'Восстановить', kind: 'primary', onClick: async (close) => { const r = await act(() => api.post('notes/' + n.id + '/restore'), 'Восстановлено'); if (r) { close(); await loadMeta(); S.filter = { kind: 'all' }; renderSide(); await loadList(); openNote(r.id); } } }] });
    }
    async function emptyTrash() {
      if (!(await W.confirm('Очистить корзину?', 'Заметки из корзины удалятся насовсем.', 'Очистить', true))) return;
      if (await act(() => api.post('notes/trash/empty'), 'Корзина пуста')) { loadMeta(); loadList(); }
    }

    /* ---------- открыть, создать ---------- */
    async function openNote(id, { head } = {}) {
      if (!(await flush())) return;
      let n;
      try { n = await api.get('notes/' + id); } catch (e) { W.toast(e.message, 'bad'); return; }
      if (n.deleted) { W.toast('Заметка в корзине', 'bad'); return; }
      S.note = n; S.plain = n.enc ? null : n.body; S.title = n.title; S.locked = n.enc; S.dirty = false; S.err = null;
      if (n.enc) await unlockNote(true);
      setHash(n.id);
      page.classList.add('reading');
      mid.querySelectorAll('.nt-row').forEach((r) => r.classList.toggle('on', +r.dataset.id === n.id));
      renderEditor();
      if (head) setTimeout(() => { const el = ed.querySelector('.nt-prev #' + CSS.escape(head.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-'))); if (el) el.scrollIntoView({ block: 'start' }); }, 50);
    }
    async function refreshNote() { if (S.note && !S.dirty) { try { const n = await api.get('notes/' + S.note.id); S.note = n; S.title = n.title; if (!n.enc) S.plain = n.body; renderEditor(); } catch { /* */ } } }
    async function newNote(o = {}) {
      if (!(await flush())) return;
      const folder = o.folder ?? (S.filter.kind === 'folder' ? S.filter.path : '');
      const n = await act(() => api.post('notes', { title: o.title || '', body: o.body || '', folder, template: o.template }));
      if (!n) return;
      await loadMeta(); await loadList();
      await openNote(n.id);
      if (!o.title) { const t = ed.querySelector('.nt-title'); if (t) { t.focus(); t.select(); } }
      else focusBody();
    }
    async function openDaily() {
      if (!(await flush())) return;
      const n = await act(() => api.post('notes/daily', {}));
      if (!n) return;
      await loadMeta(); loadList();
      await openNote(n.id);
      if (S.mode !== 'view') focusBody(true);
    }
    /** [[ссылка]]: есть — открыть, нет — создать (как в Obsidian) */
    async function follow(title, head) {
      const t = byTitle(title);
      if (t) return openNote(t.id, { head });
      if (!(await flush())) return;
      const n = await act(() => api.post('notes', { title, folder: S.note ? S.note.folder : '' }));
      if (!n) return;
      W.toast('Создана заметка «' + n.title + '»', 'ok');
      await loadMeta(); loadList(); openNote(n.id);
    }
    async function moveNote(id, folder) {
      const ok = await act(() => api.put('notes/' + id, { folder }), folder ? 'В папке «' + folder + '»' : 'Без папки');
      if (!ok) return;
      if (S.note && S.note.id === id) { S.note.folder = ok.folder; S.note.rev = ok.rev; renderEditor(); }
      loadMeta(); loadList();
    }

    /* ---------- шифрование ключом хранилища паролей ---------- */
    const aad = () => 'note:' + S.note.id;
    async function unlockNote(quiet) {
      if (!W.vault || !W.vault.key) {
        if (quiet) return false;
        if (!(await W.vaultEnsure())) return false;
      }
      try { S.plain = (await W.vc.dec(W.vault.key, aad(), JSON.parse(S.note.body))).body; S.locked = false; return true; }
      catch { W.toast('Не расшифровать: заметка зашифрована другим ключом хранилища', 'bad'); return false; }
    }
    async function setEncrypted(on) {
      if (!(await flush())) return;
      if (!(await W.vaultEnsure())) return;
      const body = on ? JSON.stringify(await W.vc.enc(W.vault.key, aad(), { body: S.plain })) : S.plain;
      if (on && !(await W.confirm('Зашифровать заметку?', 'Текст зашифруется ключом хранилища паролей прямо в браузере. Без мастер-пароля его не прочитать никому — даже серверу. Поиск, теги и ссылки из неё работать перестанут; название останется видно.', 'Зашифровать'))) return;
      const r = await act(() => api.put('notes/' + S.note.id, { enc: on, body, rev: S.note.rev }), on ? 'Заметка зашифрована 🔒' : 'Шифрование снято');
      if (!r) return;
      S.note = r; loadList(); renderEditor();
    }

    /* ---------- сохранение ---------- */
    function changed() {
      S.dirty = true; status('Не сохранено');
      clearTimeout(S.timer); S.timer = setTimeout(() => save(), 700);
    }
    async function bodyForSave() {
      if (!S.note.enc) return S.plain;
      if (!W.vault || !W.vault.key) { if (!(await W.vaultEnsure())) throw new Error('Хранилище закрыто — заметка не сохранена'); }
      return JSON.stringify(await W.vc.enc(W.vault.key, aad(), { body: S.plain }));
    }
    /** сохранить сейчас; вернёт false, если не вышло (тогда не уходим с заметки) */
    async function save() {
      clearTimeout(S.timer);
      if (!S.note || !S.dirty) return true;
      if (S.saving) { await S.saving; return S.dirty ? save() : true; }
      const n = S.note;
      const t = String(S.title ?? n.title).trim();
      S.saving = (async () => {
        status('Сохраняю…');
        try {
          const sentPlain = S.plain, sentTitle = S.title;
          const r = await api.put('notes/' + n.id, { body: await bodyForSave(), title: t || 'Без названия', rev: n.rev });
          if (S.note !== n) return true;
          const titleChanged = r.title !== n.title;
          Object.assign(n, { rev: r.rev, title: r.title, tags: r.tags, links: r.links, backlinks: r.backlinks, mentions: r.mentions, tasks: r.tasks, updated: r.updated, body: r.body });
          S.dirty = S.plain !== sentPlain || S.title !== sentTitle; S.err = null;
          if (S.title === sentTitle && r.title !== sentTitle) { S.title = r.title; const ti = ed.querySelector('input.nt-title'); if (ti && document.activeElement !== ti) ti.value = r.title; }
          status(S.dirty ? 'Не сохранено' : 'Сохранено');
          if (r.relinked) W.toast('Ссылки обновлены в ' + r.relinked + ' ' + W.plural(r.relinked, ['заметке', 'заметках', 'заметках']), 'ok');
          updateListRow(r);
          if (titleChanged || (r.tags || []).join() !== (S.lastTags || '')) { S.lastTags = (r.tags || []).join(); loadMeta(); }
          paintLinks(); paintTags();
          if (S.dirty) changed();
          return true;
        } catch (e) {
          if (e.code === 'conflict') { conflict(e.data && e.data.note); return false; }
          S.err = e.message; status('Ошибка: ' + e.message, true);
          if (e.code === 'title' || /название/i.test(e.message)) W.toast(e.message, 'bad');
          return false;
        } finally { S.saving = null; }
      })();
      return S.saving;
    }
    const flush = () => (S.note && S.dirty ? save() : Promise.resolve(true));
    function status(t, bad) { const el = ed.querySelector('.nt-status'); if (el) { el.textContent = t; el.classList.toggle('bad', !!bad); } }
    function updateListRow(r) {
      const it = S.list.find((x) => x.id === r.id);
      if (it) { Object.assign(it, { title: r.title, tags: r.tags, updated: r.updated, snippet: r.enc ? '' : (S.plain || '').replace(/[#*_>`[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160) }); }
      const row = mid.querySelector('.nt-row[data-id="' + r.id + '"]');
      if (row) { const b = row.querySelector('b'); if (b) b.textContent = r.title; const d = row.querySelector('.wm-date'); if (d) d.textContent = ago(r.updated); }
    }
    function conflict(theirs) {
      W.sheet({ title: 'Заметку изменили в другом окне', body: [h('p.muted', 'Пока ты печатал, эту заметку сохранили где-то ещё (другая вкладка, телефон или переименование связанной заметки). Что оставить?')],
        actions: [
          { label: 'Взять ту версию', kind: 'ghost', onClick: async (close) => { close(); S.dirty = false; S.note = theirs; S.title = theirs.title; S.plain = theirs.enc ? null : theirs.body; if (theirs.enc) await unlockNote(); renderEditor(); } },
          { label: 'Оставить мою', kind: 'primary', onClick: async (close) => { close(); S.note.rev = theirs.rev; S.dirty = true; save(); } }] });
    }

    /* ---------- справа: редактор ---------- */
    function renderEditor() {
      const n = S.note;
      if (!n) { ed.replaceChildren(h('div.wm-empty', icon('note'), h('span', 'Выбери заметку или создай новую'), h('div.row', h('button.btn.sm', { type: 'button', onclick: () => openDaily() }, icon('clock'), 'Заметка дня'), h('button.btn.sm.primary', { type: 'button', onclick: () => newNote() }, icon('plus'), 'Новая')))); return; }
      const title = h('input.nt-title', { value: S.title ?? n.title, maxlength: 200, 'aria-label': 'Название', spellcheck: 'true', placeholder: 'Название' });
      title.addEventListener('input', () => { S.title = title.value; changed(); });
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); focusBody(); } });
      const seg = h('div.seg.nt-mode', [['edit', 'Правка'], ['split', 'Рядом'], ['view', 'Просмотр']].map(([k, l]) => h('button' + (S.mode === k ? '.on' : '') + (k === 'split' ? '.nt-hide-s' : ''), { type: 'button', onclick: () => { S.mode = k; localStorage.setItem(MODE_KEY, k); renderEditor(); } }, l)));
      const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Ещё действия', onclick: () => W.menu(more, [
        { icon: 'sparkles', label: n.pinned ? 'Открепить' : 'Закрепить сверху', onClick: () => setPinned(!n.pinned) },
        { icon: 'folder', label: 'Переместить в папку…', onClick: () => pickFolder() },
        ...(S.meta && S.meta.templates.length && !n.enc ? [{ icon: 'layers', label: 'Вставить шаблон…', onClick: () => pickTemplate() }] : []),
        { icon: 'tasks', label: 'Задача по заметке…', onClick: () => taskSheet() },
        { icon: 'clock', label: 'История версий', onClick: () => historySheet() },
        { icon: n.enc ? 'unlock' : 'lock', label: n.enc ? 'Снять шифрование' : 'Зашифровать', onClick: () => setEncrypted(!n.enc) },
        { icon: 'download', label: 'Скачать .md', onClick: () => { if (S.plain != null) W.download(n.title + '.md', S.plain); } },
        '-',
        { icon: 'trash', label: 'В корзину', danger: true, onClick: () => trashNote() },
      ]) }, icon('more'));
      const bar = h('div.nt-bar',
        h('button.icon-btn.sm.wm-back', { type: 'button', 'aria-label': 'Назад к списку', onclick: async () => { if (await flush()) { page.classList.remove('reading'); S.note = null; setHash(null); renderEditor(); renderList(); } } }, icon('left')),
        h('button.nt-crumb', { type: 'button', title: 'Переместить в папку', onclick: () => pickFolder() }, icon('folder'), h('span', n.folder || 'Без папки')),
        n.enc ? h('span.badge.nt-encb', icon('lock'), 'зашифрована') : null,
        h('div.spacer'),
        h('span.nt-status.faint', S.err ? 'Ошибка' : S.dirty ? 'Не сохранено' : ''),
        S.locked ? null : aiBtn(), seg, more);
      if (S.locked) {
        ed.replaceChildren(bar, h('div.nt-head', h('h1.nt-title.ro', n.title)), h('div.wm-empty.nt-locked', icon('lock'), h('b', 'Заметка зашифрована'), h('span', 'Откроется мастер-паролем хранилища паролей — расшифровка идёт прямо в браузере.'),
          h('button.btn.primary', { type: 'button', onclick: async () => { if (await unlockNote(false)) renderEditor(); } }, icon('unlock'), 'Открыть')));
        return;
      }
      const tags = h('div.nt-tagrow');
      const ta = h('textarea.nt-ta', { spellcheck: 'true', 'aria-label': 'Текст заметки', placeholder: 'Пиши в markdown: # заголовок, **жирный**, - [ ] задача, [[ссылка на заметку]], #тег. Картинку можно вставить из буфера.' });
      ta.value = S.plain || '';
      const prev = h('div.nt-prev.md');
      const tools = toolbar(ta);
      const work = h('div.nt-work.mode-' + S.mode, h('div.nt-edwrap', tools, ta), prev);
      ed.replaceChildren(bar, h('div.nt-head', title, tags), work, h('div.nt-links'));
      ta.addEventListener('input', () => { S.plain = ta.value; changed(); if (S.mode === 'split') paintPreview(prev); suggest(ta); grow(ta); });
      ta.addEventListener('keydown', (e) => keys(e, ta));
      ta.addEventListener('paste', (e) => pasteImage(e, ta));
      ta.addEventListener('drop', (e) => { const f = [...(e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); uploadImage(f, ta); } });
      ta.addEventListener('blur', () => setTimeout(() => hideSuggest(), 150));
      ta.addEventListener('click', () => suggest(ta));
      prev.addEventListener('click', (e) => previewClick(e, ta));
      if (S.mode !== 'edit') paintPreview(prev);
      paintLinks(); paintTags();
      requestAnimationFrame(() => grow(ta));
    }
    /* ---------- ИИ: ✨ над заметкой и контекст для Ctrl+J ---------- */
    function aiBtn() {
      if (!W.ai || !W.ai.button) return null;
      const ta = () => ed.querySelector('.nt-ta');
      const title = () => S.title ?? (S.note && S.note.title) ?? '';
      return W.ai.button({ label: 'ИИ', title: 'Заметка «' + title() + '»', text: () => { if (S.mode === 'view') { S.mode = 'edit'; renderEditor(); } const x = ta(); return x ? W.ai.taText(x) : S.plain || ''; },
        chat: () => noteCtx(),
        actions: [
          ...W.ai.writeActions(ta),
          { label: 'Карточки для повторения', icon: 'cap', prompt: 'Сделай из текста 6–15 карточек для запоминания. Формат — только строки markdown-списка «- вопрос :: ответ», коротко и по делу. Первой строкой — заголовок «## Карточки».', apply: () => [{ label: 'Добавить в заметку', icon: 'plus', run: (r) => W.ai.put(ta(), r, 'after') }] },
          { label: 'Придумать название', icon: 'hash', prompt: 'Придумай короткое точное название для этой заметки (2–6 слов). Ответь только названием, без кавычек.', apply: () => [{ label: 'Поставить название', icon: 'check', run: (r) => { const el = ed.querySelector('input.nt-title'); if (el) { el.value = r.trim().replace(/^["«]|["»]$/g, '').slice(0, 200); el.dispatchEvent(new Event('input')); } } }] },
          { label: 'Задачи из заметки', icon: 'tasks', chat: true, prompt: () => 'Найди в заметке [[' + title() + ']] все дела и поставь их задачами (со сроками, если они есть). Перед созданием проверь, нет ли уже таких задач.' },
          { label: 'Тест по заметке в «Учёбу»', icon: 'layers', chat: true, prompt: () => 'Сделай по заметке [[' + title() + ']] тест в «Учёбе» (learn_import): 10–15 вопросов разных типов с объяснениями.' },
          { label: 'Связать с другими заметками', icon: 'link', chat: true, prompt: () => 'Найди заметки, связанные с [[' + title() + ']], и предложи, какие [[ссылки]] добавить. Добавь их в конец заметки разделом «## Связано», если я соглашусь.' },
        ] });
    }
    function noteCtx() {
      if (!S.note) return { label: 'Заметки', text: 'Открыт список заметок.', chips: [{ label: 'Заметка дня', prompt: 'Что у меня в заметке дня? Если её нет — создай.' }, { label: 'Разобрать «Входящие»', prompt: 'Посмотри заметки во «Входящих» и предложи, по каким папкам их разложить.' }] };
      const title = S.title ?? S.note.title;
      return { label: 'Заметка «' + title + '»', text: 'Открыта заметка id=' + S.note.id + ' «' + title + '»' + (S.note.folder ? ' (папка «' + S.note.folder + '»)' : '') + (S.locked ? ' — зашифрована, текст не виден.' : ':\n\n' + (S.plain || '').slice(0, 60000)),
        chips: S.locked ? [] : [{ label: 'Кратко о заметке', prompt: 'Перескажи эту заметку в 3–5 пунктах.' }, { label: 'Чего не хватает?', prompt: 'Чего не хватает в этой заметке? Предложи, что дописать.' }, { label: 'Задачи из неё', prompt: 'Поставь задачи из этой заметки.' }, { label: 'Карточки', prompt: 'Добавь в конец этой заметки карточки «вопрос :: ответ» для повторения.' }] };
    }
    W.aiCtx.notes = noteCtx;
    const onAi = () => { if (!W.isActivePane(page) && !page.isConnected) return; if (!S.dirty) { loadList(); if (S.note && !S.note.enc) openNote(S.note.id); } };
    document.addEventListener('ai:changed', onAi);
    const grow = (ta) => { if (!ta.isConnected || S.mode !== 'edit') return; ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight + 4, 320) + 'px'; };
    function focusBody(end) {
      if (S.mode === 'view') { S.mode = 'edit'; localStorage.setItem(MODE_KEY, 'edit'); renderEditor(); }
      const ta = ed.querySelector('.nt-ta'); if (!ta) return;
      ta.focus(); if (end) ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    function paintPreview(prev = ed.querySelector('.nt-prev')) {
      if (!prev) return;
      prev.innerHTML = W.md(S.plain || '', { exists }) || '<p class="faint">Пусто. Нажми «Правка», чтобы писать.</p>';
    }
    function paintTags() {
      const row = ed.querySelector('.nt-tagrow');
      if (row && S.note) row.replaceChildren(...(S.note.tags || []).map((t) => h('button.nt-tag', { type: 'button', onclick: () => setFilter({ kind: 'tag', tag: t }) }, '#' + t)));
    }
    /** обратные ссылки, упоминания без ссылки, исходящие связи */
    function paintLinks() {
      const box = ed.querySelector('.nt-links'), n = S.note;
      if (!box || !n) return;
      const sec = (ic, t, list, row) => (list.length ? h('div.nt-lsec', h('div.nt-ltitle', icon(ic), t, h('i', String(list.length))), list.map(row)) : null);
      const back = sec('link', 'Ссылаются сюда', n.backlinks || [], (b) => h('button.nt-bl', { type: 'button', onclick: () => openNote(b.id) }, h('b', b.title), b.context ? h('span', b.context) : null));
      const ment = sec('search', 'Упоминают без ссылки', n.mentions || [], (b) => h('div.nt-bl.nt-ment', h('button', { type: 'button', onclick: () => openNote(b.id) }, h('b', b.title), h('span', b.context)),
        h('button.btn.xs', { type: 'button', title: 'Превратить упоминание в [[ссылку]]', onclick: () => linkMention(b.id) }, 'Связать')));
      const out = (n.links || []).filter((l) => !l.id);
      const miss = out.length ? h('div.nt-lsec', h('div.nt-ltitle', icon('plus'), 'Ещё не созданы', h('i', String(out.length))),
        h('div.nt-tags', out.map((l) => h('button.nt-tag.missing', { type: 'button', title: 'Создать заметку', onclick: () => follow(l.title) }, l.title)))) : null;
      // задачи, в описании которых есть [[эта заметка]]
      const tasks = sec('tasks', 'Задачи', n.tasks || [], (t) => h('div.nt-bl.nt-task' + (t.status === 'done' ? '.done' : ''),
        h('button.td-check.sm' + (t.status === 'done' ? '.on' : ''), { type: 'button', role: 'checkbox', 'aria-checked': String(t.status === 'done'), 'aria-label': t.title, onclick: () => toggleTask(t) }, icon('check')),
        h('button', { type: 'button', onclick: () => W.go('#/m/tasks/inbox') }, h('b', t.title), t.due ? h('span', t.due.split('-').reverse().join('.') + (t.at ? ' ' + t.at : '')) : null)));
      box.replaceChildren(...[tasks, back, ment, miss].filter(Boolean));
      box.hidden = !box.children.length;
    }
    async function toggleTask(t) {
      try { await api.put('tasks/' + t.id, { status: t.status === 'done' ? 'todo' : 'done' }); } catch (e) { W.toast(e.message, 'bad'); return; }
      refreshTasks();
    }
    async function refreshTasks() { if (!S.note) return; try { const n = await api.get('notes/' + S.note.id); S.note.tasks = n.tasks; paintLinks(); } catch { /* */ } }
    /** новая задача со ссылкой на эту заметку */
    function taskSheet() {
      const n = S.note;
      const input = h('input.input', { placeholder: 'Что сделать — можно «завтра в 18:00 !1 #тег»', maxlength: 300 });
      const s = W.sheet({ title: 'Задача по «' + n.title + '»', body: [input, h('p.faint', 'В описании задачи будет ссылка [[' + n.title + ']], а здесь — сама задача.')],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
          try { await api.post('tasks', { title: input.value, quick: true, body: '[[' + n.title + ']]' }); } catch (e) { W.toast(e.message, 'bad'); return; }
          close(); W.toast('Задача создана', 'ok'); refreshTasks();
        } }] });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
    }
    async function linkMention(id) {
      try {
        const o = await api.get('notes/' + id);
        const t = S.note.title, re = new RegExp('(^|[^\\p{L}\\p{N}\\[])(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')(?![\\p{L}\\p{N}\\]])', 'iu');
        if (!re.test(o.body)) { W.toast('Упоминание уже поменялось', 'bad'); return; }
        await api.put('notes/' + id, { body: o.body.replace(re, (_, a, b) => a + (b === t ? '[[' + t + ']]' : '[[' + t + '|' + b + ']]')), rev: o.rev });
        W.toast('Связал «' + o.title + '» с этой заметкой', 'ok');
        refreshNote();
      } catch (e) { W.toast(e.message, 'bad'); }
    }
    function previewClick(e, ta) {
      const a = e.target.closest('a');
      const cb = e.target.closest('input[type=checkbox][data-line]');
      if (cb) {
        // галочка в просмотре — правим строку в тексте
        const lines = S.plain.split('\n'), i = +cb.dataset.line;
        if (lines[i] != null) {
          lines[i] = lines[i].replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/, (_, p, x) => p + (x === ' ' ? '[x]' : '[ ]'));
          S.plain = lines.join('\n'); if (ta) ta.value = S.plain; changed(); paintPreview();
        }
        return;
      }
      if (!a) return;
      if (a.classList.contains('wl')) { e.preventDefault(); follow(a.dataset.note, a.dataset.head); return; }
      if (a.classList.contains('tag')) { e.preventDefault(); setFilter({ kind: 'tag', tag: a.dataset.tag }); return; }
      if (a.getAttribute('href') && a.getAttribute('href').startsWith('#') && !a.classList.contains('wl')) {
        e.preventDefault();
        const el = ed.querySelector('.nt-prev ' + CSS.escape(a.getAttribute('href')).replace(/^\\#/, '#'));
        if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    }

    /* ---------- панель кнопок над текстом (особенно для телефона) ---------- */
    function toolbar(ta) {
      const wrap = (a, b = a, ph = '') => () => {
        const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || ph;
        ta.setRangeText(a + sel + b, s, e, 'end');
        if (!ta.value.slice(s, e).length) ta.setSelectionRange(s + a.length, s + a.length + sel.length);
        ta.focus(); ta.dispatchEvent(new Event('input'));
      };
      const line = (prefix) => () => {
        const s = ta.selectionStart, start = ta.value.lastIndexOf('\n', s - 1) + 1;
        const cur = ta.value.slice(start).split('\n')[0];
        if (cur.startsWith(prefix)) ta.setRangeText('', start, start + prefix.length, 'end'); else ta.setRangeText(prefix, start, start, 'end');
        ta.focus(); ta.dispatchEvent(new Event('input'));
      };
      const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true, onchange: () => { if (file.files[0]) uploadImage(file.files[0], ta); file.value = ''; } });
      const b = (label, title, fn, cls = '') => h('button.nt-tb' + cls, { type: 'button', title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick: fn }, label);
      return h('div.nt-tools',
        b('H', 'Заголовок', line('## ')), b(h('b', 'Ж'), 'Жирный (Ctrl+B)', wrap('**', '**', 'текст')), b(h('i', 'К'), 'Курсив (Ctrl+I)', wrap('*', '*', 'текст')),
        b('☐', 'Задача', line('- [ ] ')), b('•', 'Список', line('- ')),
        b('[[ ]]', 'Ссылка на заметку', () => { wrap('[[', ']]')(); suggest(ta); }, '.wide'), b('#', 'Тег', wrap('#', '', '')),
        b('</>', 'Код', wrap('`', '`', 'код'), '.wide'), b(icon('image'), 'Картинка', () => file.click()), file);
    }
    function keys(e, ta) {
      if (sug && sug.el.isConnected && sugKeys(e, ta)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
      if (mod && (e.key.toLowerCase() === 'b' || e.key === 'и')) { e.preventDefault(); ed.querySelector('.nt-tb[title^="Жирный"]').click(); return; }
      if (mod && (e.key.toLowerCase() === 'i' || e.key === 'ш')) { e.preventDefault(); ed.querySelector('.nt-tb[title^="Курсив"]').click(); return; }
      if (e.key === 'Tab' && !mod) {
        // Tab / Shift+Tab — отступ строки (вложенные списки)
        e.preventDefault();
        const s = ta.selectionStart, start = ta.value.lastIndexOf('\n', s - 1) + 1;
        if (e.shiftKey) { const m = /^( {1,2}|\t)/.exec(ta.value.slice(start)); if (m) ta.setRangeText('', start, start + m[1].length, 'end'); }
        else ta.setRangeText('  ', start, start, 'end');
        ta.dispatchEvent(new Event('input')); return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !mod && !e.isComposing) {
        // продолжаем список: «- », «1. », «- [ ] »; пустой пункт — выходим из списка
        const s = ta.selectionStart, start = ta.value.lastIndexOf('\n', s - 1) + 1;
        const cur = ta.value.slice(start, s);
        const m = /^(\s*)([-*+]|(\d+)([.)]))\s+(\[[ xX]\]\s+)?(.*)$/.exec(cur);
        if (!m || s !== ta.selectionEnd) return;
        e.preventDefault();
        if (!m[6].trim()) { ta.setRangeText('', start, s, 'end'); ta.dispatchEvent(new Event('input')); return; }
        const marker = m[3] ? (+m[3] + 1) + m[4] : m[2];
        ta.setRangeText('\n' + m[1] + marker + ' ' + (m[5] ? '[ ] ' : ''), s, s, 'end');
        ta.dispatchEvent(new Event('input'));
      }
    }

    /* ---------- подсказка [[… ---------- */
    let sug = null;
    function hideSuggest() { if (sug) { sug.el.remove(); sug = null; } }
    function suggest(ta) {
      const s = ta.selectionStart;
      const before = ta.value.slice(Math.max(0, s - 120), s);
      const m = /\[\[([^[\]|#\n]*)$/.exec(before);
      if (!m || s !== ta.selectionEnd) { hideSuggest(); return; }
      const q = m[1].trim().toLowerCase();
      const all = (S.meta ? S.meta.titles : []).filter((t) => t.id !== S.note.id);
      const starts = all.filter((t) => t.title.toLowerCase().startsWith(q));
      const has = all.filter((t) => !t.title.toLowerCase().startsWith(q) && t.title.toLowerCase().includes(q));
      const items = [...starts, ...has].slice(0, 8).map((t) => ({ title: t.title, folder: t.folder }));
      if (q && !all.some((t) => t.title.toLowerCase() === q)) items.push({ title: m[1].trim(), create: true });
      if (!items.length) { hideSuggest(); return; }
      const from = s - m[1].length;
      if (!sug) { sug = { el: h('div.nt-sug', { role: 'listbox', 'aria-label': 'Заметки для ссылки' }), i: 0 }; document.body.append(sug.el); }
      sug.items = items; sug.from = from; sug.i = Math.min(sug.i, items.length - 1);
      const paint = () => sug.el.replaceChildren(...items.map((it, k) => h('button.nt-sug-i' + (k === sug.i ? '.on' : ''), { type: 'button', role: 'option', onmousedown: (e) => { e.preventDefault(); pick(ta, k); } },
        icon(it.create ? 'plus' : 'note'), h('span', it.create ? 'Создать «' + it.title + '»' : it.title), it.folder ? h('i', it.folder) : null)));
      sug.paint = paint; paint();
      const c = caret(ta, from - 2);
      const top = Math.min(c.top + 24, innerHeight - sug.el.offsetHeight - 8);
      Object.assign(sug.el.style, { left: Math.max(8, Math.min(c.left, innerWidth - 300)) + 'px', top: (top < c.top ? c.top - sug.el.offsetHeight - 4 : top) + 'px' });
    }
    function sugKeys(e, ta) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sug.i = (sug.i + (e.key === 'ArrowDown' ? 1 : -1) + sug.items.length) % sug.items.length; sug.paint(); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(ta, sug.i); return true; }
      if (e.key === 'Escape') { e.preventDefault(); hideSuggest(); return true; }
      return false;
    }
    function pick(ta, k) {
      const it = sug.items[k], s = ta.selectionStart;
      const closeAt = ta.value.slice(s, s + 2) === ']]' ? s + 2 : s;
      ta.setRangeText(it.title + ']]', sug.from, closeAt, 'end');
      hideSuggest(); ta.focus(); ta.dispatchEvent(new Event('input'));
    }
    /** координаты символа в textarea: зеркальный div с теми же стилями */
    function caret(ta, pos) {
      const cs = getComputedStyle(ta), r = ta.getBoundingClientRect();
      const div = h('div'), st = div.style;
      for (const p of ['font', 'letterSpacing', 'lineHeight', 'padding', 'border', 'boxSizing', 'whiteSpace', 'wordWrap', 'overflowWrap', 'tabSize', 'textIndent']) st[p] = cs[p];
      Object.assign(st, { position: 'fixed', visibility: 'hidden', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
      div.textContent = ta.value.slice(0, Math.max(0, pos));
      const mark = h('span', '​'); div.append(mark);
      document.body.append(div);
      const m = mark.getBoundingClientRect();
      div.remove();
      return { left: m.left, top: m.top - ta.scrollTop };
    }

    /* ---------- картинки ---------- */
    function pasteImage(e, ta) {
      const f = [...(e.clipboardData && e.clipboardData.files || [])].find((x) => x.type.startsWith('image/'));
      if (!f) return;
      e.preventDefault(); uploadImage(f, ta);
    }
    async function uploadImage(file, ta) {
      if (file.size > 20 << 20) { W.toast('Картинка больше 20 МБ', 'bad'); return; }
      const mark = '![загружаю…]()';
      const s = ta.selectionStart; ta.setRangeText(mark, s, ta.selectionEnd, 'end');
      try {
        const r = await fetch('/api/notes/files', { method: 'PUT', headers: { 'x-ws': '1', 'content-type': 'application/octet-stream' }, body: file });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'Не загрузилось');
        ta.value = ta.value.replace(mark, '![' + (file.name || 'картинка').replace(/\.\w+$/, '').replace(/[[\]]/g, '') + '](' + j.url + ')');
      } catch (err) { ta.value = ta.value.replace(mark, ''); W.toast(err.message, 'bad'); }
      ta.dispatchEvent(new Event('input'));
    }

    /* ---------- действия с заметкой ---------- */
    async function setPinned(on) {
      if (!(await flush())) return;
      const r = await act(() => api.put('notes/' + S.note.id, { pinned: on }), on ? 'Закреплена сверху' : 'Откреплена');
      if (r) { S.note.pinned = r.pinned; S.note.rev = r.rev; loadMeta(); loadList(); }
    }
    function pickFolder() {
      const list = ['', ...(S.meta ? S.meta.folders.map((f) => f.path) : [])];
      const inp = h('input.input', { placeholder: 'Новая папка, например «Работа/Проекты»', maxlength: 200 });
      const s = W.sheet({ title: 'Переместить «' + S.note.title + '»', body: [
        h('div.nt-pick', list.map((p) => h('button.wm-f' + (p === S.note.folder ? '.on' : ''), { type: 'button', style: { paddingLeft: 10 + (p ? p.split('/').length - 1 : 0) * 14 + 'px' }, onclick: () => { s.close(); moveNote(S.note.id, p); } }, icon(p ? 'folder' : 'note'), h('span', p ? p.split('/').pop() : 'Без папки')))),
        h('label.field', h('span', 'Или в новую'), inp)],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Переместить', kind: 'primary', onClick: (close) => { if (inp.value.trim()) { close(); moveNote(S.note.id, inp.value.trim()); } else inp.focus(); } }] });
    }
    function pickTemplate() {
      W.sheet({ title: 'Вставить шаблон', body: [h('p.muted.small', 'Шаблоны — это заметки из папки «Шаблоны». В них работают {{date}}, {{time}}, {{title}}.'),
        h('div.nt-pick', S.meta.templates.map((t) => h('button.wm-f', { type: 'button', onclick: async () => {
          W.closeSheets();
          try {
            const tpl = await api.get('notes/' + t.id);
            const now = new Date();
            const text = tpl.body.replace(/\{\{\s*date\s*\}\}/g, now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
              .replace(/\{\{\s*time\s*\}\}/g, now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })).replace(/\{\{\s*title\s*\}\}/g, S.note.title).replace(/\{\{\s*day\s*\}\}/g, now.toISOString().slice(0, 10));
            focusBody();
            const ta = ed.querySelector('.nt-ta');
            ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input'));
          } catch (e) { W.toast(e.message, 'bad'); }
        } }, icon('layers'), h('span', t.title))))] });
    }
    async function historySheet() {
      if (!(await flush())) return;
      let vs;
      try { vs = (await api.get('notes/' + S.note.id + '/versions')).versions; } catch (e) { W.toast(e.message, 'bad'); return; }
      const view = h('div.nt-ver-view.md', h('p.faint', vs.length ? 'Выбери версию слева' : 'Версий пока нет: они сохраняются, когда заметку правят спустя 10 минут после прошлой версии.'));
      let cur = null;
      const restore = h('button.btn.primary.sm', { type: 'button', disabled: true, onclick: async () => {
        if (!cur) return;
        W.closeSheets();
        S.plain = cur.body; S.title = cur.title; renderEditor();
        changed();
        if (await save()) W.toast('Версия восстановлена — прежний текст тоже остался в истории', 'ok');
      } }, icon('refresh'), 'Восстановить эту');
      const rows = vs.map((v) => h('button.wm-f', { type: 'button', onclick: async (e) => {
        e.currentTarget.parentNode.querySelectorAll('.wm-f').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on');
        try {
          const x = await api.get('notes/' + S.note.id + '/versions/' + v.id);
          if (x.enc) { if (!(await W.vaultEnsure())) return; x.body = (await W.vc.dec(W.vault.key, aad(), JSON.parse(x.body))).body; }
          cur = x; restore.disabled = false;
          view.innerHTML = '<h2>' + W.md.esc(x.title) + '</h2>' + W.md(x.body, { exists });
        } catch (err) { W.toast(err.message, 'bad'); }
      } }, icon('clock'), h('span', full(v.ts)), h('i', W.bytes(v.size))));
      W.sheet({ title: 'История · ' + S.note.title, wide: true, body: [h('div.nt-ver', h('div.nt-ver-list', rows), h('div.nt-ver-r', h('div.row', h('span.faint.small', 'Сейчас: ' + full(S.note.updated)), h('div.spacer'), restore), view))] });
    }
    async function trashNote() {
      if (!(await flush())) return;
      const id = S.note.id;
      if (!(await act(() => api.del('notes/' + id), 'В корзине'))) return;
      S.note = null; setHash(null); page.classList.remove('reading');
      await loadMeta(); await loadList(); renderEditor();
    }

    /* ---------- импорт ---------- */
    function importSheet() {
      const files = h('input', { type: 'file', multiple: true, accept: '.md,.markdown,.txt', hidden: true });
      const dir = h('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true });
      const info = h('p.muted.small');
      async function run(list) {
        const md = [...list].filter((f) => /\.(md|markdown|txt)$/i.test(f.name) && !/(^|\/)\.(obsidian|trash|git)\//.test(f.webkitRelativePath || ''));
        if (!md.length) { W.toast('Нет файлов .md', 'bad'); return; }
        info.textContent = 'Читаю ' + md.length + '…';
        const notes = [];
        for (const f of md) {
          // «Хранилище/Работа/Заметка.md» → папка «Работа» (корневую папку хранилища отбрасываем)
          const folder = f.webkitRelativePath ? f.webkitRelativePath.split('/').slice(1, -1).join('/') : '';
          notes.push({ title: f.name.replace(/\.(md|markdown|txt)$/i, ''), body: await f.text(), folder });
        }
        let done = 0;
        try { for (let i = 0; i < notes.length; i += 300) { done += (await api.post('notes/import', { notes: notes.slice(i, i + 300) })).imported; info.textContent = 'Загружено ' + done + ' из ' + notes.length; } }
        catch (e) { W.toast(e.message, 'bad'); }
        W.toast('Импортировано: ' + done, 'ok'); W.closeSheets(); loadMeta(); loadList();
      }
      files.onchange = () => run(files.files); dir.onchange = () => run(dir.files);
      W.sheet({ title: 'Импорт заметок', body: [
        h('p.muted', 'Markdown-файлы (.md), например хранилище Obsidian: папки сохранятся, ссылки [[…]] и #теги заработают сразу. Одинаковые названия получат номер.'),
        h('div.row', h('button.btn', { type: 'button', onclick: () => dir.click() }, icon('folder'), 'Выбрать папку'), h('button.btn', { type: 'button', onclick: () => files.click() }, icon('file'), 'Выбрать файлы')),
        info, files, dir] });
    }

    /* ---------- граф ---------- */
    async function graphSheet() {
      let g;
      try { g = await api.get('notes/graph'); } catch (e) { W.toast(e.message, 'bad'); return; }
      const canvas = h('canvas.nt-graph');
      const local = h('input', { type: 'checkbox', checked: false });
      const orphans = h('input', { type: 'checkbox', checked: true });
      const s = W.sheet({ title: 'Граф связей', wide: true, body: [
        h('div.row.nt-gopts', h('label.check', orphans, h('span', 'Заметки без связей')), S.note ? h('label.check', local, h('span', 'Только вокруг «' + S.note.title + '»')) : null,
          h('div.spacer'), h('span.faint.small', g.nodes.length + ' ' + W.plural(g.nodes.length, ['заметка', 'заметки', 'заметок']) + ' · ' + g.edges.length + ' ' + W.plural(g.edges.length, ['связь', 'связи', 'связей']))),
        canvas] });
      const stop = W.notesGraph(canvas, g, { current: S.note && S.note.id, open: (id) => { s.close(); openNote(id); }, local, orphans });
      const obs = new MutationObserver(() => { if (!canvas.isConnected) { stop(); obs.disconnect(); } });
      obs.observe(document.body, { childList: true, subtree: true });
    }

    /* ---------- старт ---------- */
    async function start() {
      await loadMeta();
      await loadList();
      const id = +sub;
      if (id) await openNote(id); else renderEditor();
    }
    // хранилище заблокировалось — расшифрованный текст убираем с экрана
    const lockWatch = setInterval(() => { if (S.note && S.note.enc && !S.locked && !(W.vault && W.vault.key) && !S.dirty) { S.plain = null; S.locked = true; renderEditor(); } }, 2000);
    const onKey = (e) => {
      if (!W.isActivePane(page)) return;
      if (e.altKey && (e.key === 'n' || e.key === 'т')) { e.preventDefault(); newNote(); }
    };
    addEventListener('keydown', onKey);
    const beforeUnload = (e) => { if (S.dirty) { save(); e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', beforeUnload);
    start();
    W.notesApi = { open: (id) => openNote(id), daily: () => openDaily(), create: (o) => newNote(o), graph: () => graphSheet(), follow: (t) => follow(t) };
    return {
      el: page, title: 'Заметки',
      tabTitle: () => (S.note ? S.note.title : ''),
      tabBusy: () => S.dirty,
      onShow: () => { if (!S.dirty) { loadMeta(); loadList(); } },
      canClose: () => { if (S.dirty) save(); return true; },
      destroy: () => { if (S.dirty) save(); document.removeEventListener('ai:changed', onAi); if (W.aiCtx.notes === noteCtx) delete W.aiCtx.notes; clearInterval(lockWatch); removeEventListener('keydown', onKey); removeEventListener('beforeunload', beforeUnload); hideSuggest(); if (W.notesApi && W.notesApi.open) W.notesApi = null; },
    };
  };

  /* ---------- граф: силовая раскладка на canvas ---------- */
  W.notesGraph = function (canvas, g, { current, open, local, orphans }) {
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, devicePixelRatio || 1);
    let W0 = 0, H0 = 0;
    const all = g.nodes.map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * (40 + i * 3), y: Math.sin(i * 2.4) * (40 + i * 3), vx: 0, vy: 0 }));
    const byId = new Map(all.map((n) => [n.id, n]));
    const edges = g.edges.map(([a, b]) => [byId.get(a), byId.get(b)]).filter(([a, b]) => a && b);
    let nodes = all, links = edges;
    function filter() {
      let set = new Set(all);
      if (local && local.checked && current && byId.get(current)) {
        const near = new Set([current]);
        for (let k = 0; k < 2; k++) for (const [a, b] of edges) { if (near.has(a.id)) near.add(b.id); else if (near.has(b.id)) near.add(a.id); }
        set = new Set(all.filter((n) => near.has(n.id)));
      }
      if (orphans && !orphans.checked) set = new Set([...set].filter((n) => n.links));
      nodes = [...set]; links = edges.filter(([a, b]) => set.has(a) && set.has(b));
      heat = 1;
    }
    let heat = 1, view = { x: 0, y: 0, k: 1 }, hover = null, drag = null, raf = 0, moved = false;
    const color = (n) => (n.id === current ? '#f8fafc' : n.enc ? '#fbbf24' : 'hsl(' + hue(n.folder.split('/')[0] || '·') + ' 75% 64%)');
    const R = (n) => 4 + Math.min(10, Math.sqrt(n.links) * 2.2);
    function resize() { const r = canvas.getBoundingClientRect(); W0 = r.width; H0 = r.height; canvas.width = W0 * dpr; canvas.height = H0 * dpr; }
    function step() {
      const n = nodes.length;
      if (heat > 0.02) {
        for (let i = 0; i < n; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < n; j++) {
            const b = nodes[j]; let dx = a.x - b.x, dy = a.y - b.y; let d2 = dx * dx + dy * dy || 0.01;
            if (d2 > 90000) continue;
            const f = 900 / d2; const d = Math.sqrt(d2); dx /= d; dy /= d;
            a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
          }
        }
        for (const [a, b] of links) {
          const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1, f = (d - 70) * 0.02;
          a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
        }
        for (const p of nodes) {
          if (p === drag) { p.vx = p.vy = 0; continue; }
          p.vx -= p.x * 0.004; p.vy -= p.y * 0.004;
          p.vx *= 0.82; p.vy *= 0.82;
          p.x += Math.max(-20, Math.min(20, p.vx * heat)); p.y += Math.max(-20, Math.min(20, p.vy * heat));
        }
        heat *= 0.992;
      }
      draw();
      raf = requestAnimationFrame(step);
    }
    const toScreen = (p) => [(p.x - view.x) * view.k + W0 / 2, (p.y - view.y) * view.k + H0 / 2];
    const toWorld = (x, y) => [(x - W0 / 2) / view.k + view.x, (y - H0 / 2) / view.k + view.y];
    function draw() {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W0, H0);
      const focus = hover || null;
      const near = focus ? new Set(links.filter(([a, b]) => a === focus || b === focus).flatMap(([a, b]) => [a, b])) : null;
      ctx.lineWidth = 1;
      for (const [a, b] of links) {
        const [x1, y1] = toScreen(a), [x2, y2] = toScreen(b);
        ctx.strokeStyle = near && (a === focus || b === focus) ? 'rgba(147,197,253,.85)' : 'rgba(140,170,255,' + (near ? 0.07 : 0.22) + ')';
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      ctx.font = '12px Inter, system-ui, sans-serif'; ctx.textAlign = 'center';
      for (const p of nodes) {
        const [x, y] = toScreen(p), r = R(p) * Math.sqrt(view.k);
        ctx.globalAlpha = near && !near.has(p) ? 0.25 : 1;
        ctx.fillStyle = color(p);
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        if (p.id === current) { ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 3; ctx.stroke(); ctx.lineWidth = 1; }
        if (view.k > 0.7 || p === hover || p.id === current || (near && near.has(p)) || p.links > 4) {
          ctx.fillStyle = p === hover ? '#fff' : 'rgba(226,232,240,.85)';
          ctx.fillText(p.title.length > 28 ? p.title.slice(0, 27) + '…' : p.title, x, y + r + 13);
        }
      }
      ctx.globalAlpha = 1;
    }
    function at(e) {
      const r = canvas.getBoundingClientRect(), [wx, wy] = toWorld(e.clientX - r.left, e.clientY - r.top);
      let best = null, bd = Infinity;
      for (const p of nodes) { const d = Math.hypot(p.x - wx, p.y - wy); if (d < (R(p) + 6) / Math.sqrt(view.k) && d < bd) { bd = d; best = p; } }
      return best;
    }
    let pan = null;
    canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); moved = false; drag = at(e); if (!drag) pan = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; });
    canvas.addEventListener('pointermove', (e) => {
      if (drag) { const r = canvas.getBoundingClientRect(); [drag.x, drag.y] = toWorld(e.clientX - r.left, e.clientY - r.top); heat = Math.max(heat, 0.3); moved = true; return; }
      if (pan) { view.x = pan.vx - (e.clientX - pan.x) / view.k; view.y = pan.vy - (e.clientY - pan.y) / view.k; moved = moved || Math.abs(e.clientX - pan.x) + Math.abs(e.clientY - pan.y) > 4; return; }
      const p = at(e); if (p !== hover) { hover = p; canvas.style.cursor = p ? 'pointer' : 'grab'; }
    });
    canvas.addEventListener('pointerup', (e) => { const p = drag; drag = null; pan = null; if (p && !moved) open(p.id); else if (!p && !moved) { const q = at(e); if (q) open(q.id); } });
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.k = Math.max(0.2, Math.min(4, view.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12))); }, { passive: false });
    if (local) local.onchange = filter;
    if (orphans) orphans.onchange = filter;
    const ro = new ResizeObserver(resize); ro.observe(canvas);
    resize(); filter();
    // центр — на текущей заметке
    for (let k = 0; k < 200; k++) { heat = 1; step.call(null); cancelAnimationFrame(raf); }
    const c = current && byId.get(current); if (c) { view.x = c.x; view.y = c.y; }
    heat = 0.4; raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  };

  /* ---------- Ctrl+K ---------- */
  W.notesCommands = function () {
    const go = (fn) => () => { W.go('#/m/notes'); setTimeout(() => W.notesApi && fn(W.notesApi), 200); };
    return [
      { group: 'Заметки', icon: 'plus', label: 'Новая заметка', run: go((a) => a.create()) },
      { group: 'Заметки', icon: 'clock', label: 'Заметка дня', run: go((a) => a.daily()) },
      { group: 'Заметки', icon: 'link', label: 'Граф связей', run: go((a) => a.graph()) },
      ...C.titles.slice(0, 300).map((t) => ({ group: 'Заметки', icon: 'note', label: t.title, hint: t.folder, run: () => { W.go('#/m/notes/' + t.id); } })),
    ];
  };
})();
