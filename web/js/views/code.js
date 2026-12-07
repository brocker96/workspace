/* Workspace — Код: проекты (папка на этом сервере или на SFTP), дерево файлов, вкладки, быстрый переход (Ctrl+P),
 * поиск по проекту (Ctrl+Shift+F) и Git для проектов на этом сервере. Сам редактор — W.CodeEditor (code-editor.js). */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};
  const enc = encodeURIComponent;
  /** как replaceChildren, но пропускает null и раскрывает вложенные массивы */
  const put = (el, ...kids) => W.append(W.clear(el), ...kids);
  const posix = { join: (...p) => ('/' + p.join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1'), base: (p) => p.split('/').filter(Boolean).pop() || '', dir: (p) => { const a = p.split('/').filter(Boolean); a.pop(); return '/' + a.join('/'); } };
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const MOD = mac ? '⌘' : 'Ctrl+';

  const C = { project: null, tabs: [], active: null, tree: new Map(), open: new Set(['']), side: 'tree', files: null, git: null, search: null, sideOpen: false, run: null, lsp: null };
  let ui = null;
  W.codeReset = () => { C.tabs.forEach((t) => t.ed && t.ed.destroy()); if (C.run) C.run.reset(); if (C.lsp) C.lsp.close(); C.run = null; C.lsp = null; Object.assign(C, { project: null, tabs: [], active: null, tree: new Map(), open: new Set(['']), files: null, git: null, search: null }); };
  W.codeDirty = () => C.tabs.some((t) => t.dirty);
  addEventListener('beforeunload', (e) => { if (W.codeDirty()) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- источник и вызовы ---------- */
  const srcQ = (src = C.project && C.project.src) => (src && src !== 'local' ? '&src=' + enc(src) : '');
  const full = (rel) => posix.join(C.project.path, rel);
  const srcName = (src) => (src === 'local' ? 'Этот сервер' : ((W.hosts.list.find((x) => x.id === src) || {}).name || 'SFTP'));
  /** вызов API; если SFTP-сервер не подключён — подключаемся (пароль/ключ из хранилища) и повторяем */
  async function call(fn, src = C.project && C.project.src) {
    try { return await fn(); } catch (e) {
      if (e.code !== 'sftp-connect' || !src || src === 'local') throw e;
      await W.hosts.refresh();
      const ho = W.hosts.list.find((x) => x.id === src);
      if (!ho) throw e;
      const ok = await W.hosts.withTrust(ho, (creds, trust) => api.post('files/hosts/' + ho.id + '/connect', { ...creds, trust }));
      if (!ok) throw Object.assign(new Error('Нет подключения к «' + ho.name + '»'), { quiet: true });
      return fn();
    }
  }
  const bad = (e) => { if (!e.quiet) W.toast(e.message, 'bad'); };

  /* ---------- проект ---------- */
  async function openProject(src, path, name) {
    if (C.project && C.project.src === src && C.project.path === path) return paint();
    if (W.codeDirty() && !(await W.confirm('Закрыть проект?', 'Есть несохранённые файлы — правки пропадут.', 'Закрыть', true))) return;
    W.codeReset();
    let saved = null;
    try { saved = (await api.post('code/projects', { src, path, name })).projects[0]; } catch (e) { bad(e); return; }
    C.project = saved;
    C.side = 'tree';
    initRun();
    paint();
  }
  async function closeProject() {
    if (W.codeDirty() && !(await W.confirm('Закрыть проект?', 'Есть несохранённые файлы — правки пропадут.', 'Закрыть', true))) return;
    W.codeReset();
    paint();
  }

  /* ---------- вкладки ---------- */
  function tabOf(rel) { return C.tabs.find((t) => t.kind === 'file' && t.rel === rel); }
  async function openFile(rel, at) {
    let t = tabOf(rel);
    if (!t) {
      let r;
      try { r = await call(() => api.get('files/text?path=' + enc(full(rel)) + srcQ())); } catch (e) { return bad(e); }
      t = { kind: 'file', rel, name: posix.base(rel), lang: W.hl.langOf(rel), mtime: r.mtime, saved: r.text.replace(/\r\n?/g, '\n'), crlf: /\r\n/.test(r.text), dirty: false };
      t.el = h('div.c-ed');
      t.ed = new W.CodeEditor(t.el, { text: r.text, lang: t.lang, label: rel,
        onChange: () => { const d = t.ed.value !== t.saved; if (d !== t.dirty) { t.dirty = d; paintTabs(); } paintStatus(); if (t.java && C.lsp) C.lsp.change(t.rel, t.ed.value); },
        onSave: () => save(t), onCursor: (c) => { t.cur = c; paintStatus(); },
        ...(t.lang === 'java' ? javaOpts(t) : {}) });
      C.tabs.push(t);
      if (t.lang === 'java') attachJava(t);
      if (t.name === 'plugin.yml') checkYml(t);
    }
    activate(t);
    if (at) requestAnimationFrame(() => t.ed.goTo(at.line, at.col || 0, at.len || 0));
    if (W.isPhone()) setSide(false);
  }
  function openDiff(title, text, key) {
    let t = C.tabs.find((x) => x.kind === 'diff' && x.key === key);
    if (!t) { t = { kind: 'diff', key, name: title, el: h('div.c-diff') }; C.tabs.push(t); }
    put(t.el, diffView(text));
    activate(t);
    if (W.isPhone()) setSide(false);
  }
  function activate(t) {
    C.active = t;
    paintTabs(); paintStage(); paintStatus();
    if (t.ed) requestAnimationFrame(() => { t.ed.refresh(); if (!W.isPhone()) t.ed.focus(); });
  }
  async function closeTab(t) {
    if (t.dirty && !(await W.confirm('Закрыть «' + t.name + '»?', 'Изменения не сохранены.', 'Закрыть без сохранения', true))) return;
    const i = C.tabs.indexOf(t);
    C.tabs.splice(i, 1);
    if (t.ed) t.ed.destroy();
    if (t.java && C.lsp) C.lsp.closeDoc(t.rel);
    if (C.active === t) C.active = C.tabs[i] || C.tabs[i - 1] || null;
    if (C.active) activate(C.active); else { paintTabs(); paintStage(); paintStatus(); }
  }
  async function save(t = C.active, force, quiet) {
    if (!t || t.kind !== 'file') return;
    const text = t.crlf ? t.ed.value.replace(/\n/g, '\r\n') : t.ed.value;
    const snapshot = t.ed.value;
    try {
      const r = await call(() => api.put('files/text', { path: full(t.rel), text, mtime: force ? null : t.mtime, ...(C.project.src !== 'local' ? { src: C.project.src } : {}) }));
      t.mtime = r.mtime; t.saved = snapshot; t.dirty = t.ed.value !== snapshot;
      paintTabs(); paintStatus();
      if (!quiet) W.toast('Сохранено', 'ok');
      if (t.java && C.lsp) C.lsp.saved(t.rel);
      if (t.name === 'plugin.yml') checkYml(t);
      if (C.git) loadGit();
    } catch (e) {
      if (e.code === 'conflict') {
        W.sheet({ title: 'Файл изменился', body: h('p', '«' + t.name + '» поменяли с тех пор, как ты его открыл (на сервере или в другой вкладке).'),
          actions: [{ label: 'Отмена', kind: 'ghost' },
            { label: 'Загрузить с диска', onClick: async (close) => { close(); await reload(t); } },
            { label: 'Перезаписать', kind: 'danger', onClick: (close) => { close(); save(t, true); } }] });
      } else bad(e);
    }
  }
  async function reload(t) {
    try {
      const r = await call(() => api.get('files/text?path=' + enc(full(t.rel)) + srcQ()));
      const st = t.ed.getState();
      t.ed.setValue(r.text, true); t.ed.setState(st);
      t.saved = t.ed.value; t.mtime = r.mtime; t.dirty = false;
      paintTabs(); paintStatus();
    } catch (e) { bad(e); }
  }

  /* ---------- сборка и запуск ---------- */
  function initRun() {
    C.run = W.codeRunner({
      project: () => C.project, fullPath: full, openFile: (rel, at) => openFile(rel, at),
      activeRel: () => (C.active && C.active.kind === 'file' ? C.active.rel : null),
      saveAll: async () => { for (const t of C.tabs.filter((x) => x.dirty)) await save(t, false, true); },
      onChange: () => { paintStatus(); paintRunBtn(); if (W.paintWorkspaceTabs) W.paintWorkspaceTabs(); },
    });
    if (C.project.src === 'local') C.run.load();
  }
  function paintRunBtn() {
    if (!ui || !ui.runBtn || !C.run) return;
    const t = C.run.mainLabel() + ' (F5)';
    ui.runBtn.title = t; ui.runBtn.setAttribute('aria-label', t);
    const n = C.run.running();
    ui.runBtn.classList.toggle('busy', n > 0);
  }

  /* ---------- Java: языковой сервер ---------- */
  function javaOpts(t) {
    return {
      complete: (off) => (C.lsp && C.lsp.ready() && t.java ? C.lsp.complete(t.rel, t.ed.pos(off)) : Promise.resolve(null)),
      onDefinition: async (off) => {
        if (!C.lsp || !C.lsp.ready()) return W.toast(C.lsp ? 'Языковой сервер ещё запускается…' : 'Подсказки Java работают в проектах Maven/Gradle на этом сервере');
        const r = await C.lsp.definition(t.rel, t.ed.pos(off));
        if (!r) return W.toast('Определение не найдено');
        if (r.rel != null) return openFile(r.rel, { line: r.line + 1, col: r.col });
        const cls = decodeURIComponent((/([\w$]+)\.class/.exec(r.uri) || [, ''])[1]);
        W.toast('Это из библиотеки' + (cls ? ': ' + cls : '') + ' — исходников нет в проекте');
      },
      onFormat: async () => {
        if (!C.lsp || !C.lsp.ready()) return W.toast('Форматирование — через языковой сервер, он ещё не готов');
        const edits = await C.lsp.format(t.rel, 4);
        if (edits && edits.length) t.ed.applyEdits(edits); else W.toast('Уже красиво ✨');
      },
      onDiag: (d) => W.toast(d.message, d.severity === 1 ? 'bad' : ''),
    };
  }
  async function attachJava(t) {
    const info = C.run && await C.run.load();
    if (!info || !info.lsp || !info.kinds.some((k) => k === 'maven' || k === 'gradle')) return;
    if (!C.lsp) C.lsp = new W.CodeLsp(C.project.path, {
      onState: () => paintStatus(),
      onDiag: (rel) => { const x = tabOf(rel); if (x && x.ed) x.ed.setDiagnostics(C.lsp.diags.get(rel)); paintStatus(); },
    });
    if (!C.tabs.includes(t)) return;
    t.java = true;
    C.lsp.open(t.rel, t.ed.value);
    if (C.lsp.diags.has(t.rel)) t.ed.setDiagnostics(C.lsp.diags.get(t.rel));
  }
  async function checkYml(t) {
    if (!C.files) { try { C.files = (await call(() => api.get('code/files?path=' + enc(C.project.path) + srcQ()))).files; } catch { C.files = null; } }
    t.ed.setDiagnostics(W.mcCheckYml(t.ed.value, C.files));
    t.ymlCount = t.ed.diags.length;
    paintStatus();
  }

  /* ---------- дерево файлов ---------- */
  async function loadDir(rel) {
    const r = await call(() => api.get('files/list?path=' + enc(full(rel)) + srcQ()));
    const items = r.items.filter((x) => !x.name.startsWith('.ws-')).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'ru', { numeric: true }));
    C.tree.set(rel, items);
    return items;
  }
  async function refreshTree() { const dirs = [...C.open]; C.tree.clear(); C.files = null; for (const d of dirs) { try { await loadDir(d); } catch { C.open.delete(d); } } paintSide(); }
  function treeView() {
    const box = h('div.c-tree', { role: 'tree' });
    const row = (it, rel, depth) => {
      const isOpen = C.open.has(rel);
      const on = C.active && C.active.kind === 'file' && C.active.rel === rel;
      const lang = it.dir ? null : W.hl.langOf(it.name);
      const el = h('div.c-node' + (on ? '.on' : '') + (it.dir ? '.dir' : ''), { role: 'treeitem', tabindex: '0', style: { paddingLeft: (8 + depth * 14) + 'px' }, title: rel,
        onclick: () => it.dir ? toggle(rel) : openFile(rel),
        onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); el.click(); } },
        oncontextmenu: (e) => { e.preventDefault(); nodeMenu(el, it, rel); } },
      it.dir ? h('span.c-caret' + (isOpen ? '.open' : ''), icon('right')) : h('span.c-caret'),
      it.dir ? icon('folder', 'c-fic dir') : h('span.c-fic.lang-' + lang, extBadge(it.name)),
      h('span.ellipsis', it.name),
      h('button.c-more', { type: 'button', 'aria-label': 'Действия', onclick: (e) => { e.stopPropagation(); nodeMenu(e.currentTarget, it, rel); } }, icon('more')));
      box.append(el);
      if (it.dir && isOpen) {
        const kids = C.tree.get(rel);
        if (!kids) box.append(h('div.c-node.muted', { style: { paddingLeft: (26 + depth * 14) + 'px' } }, h('span.spin')));
        else if (!kids.length) box.append(h('div.c-node.muted', { style: { paddingLeft: (26 + depth * 14) + 'px' } }, 'пусто'));
        else kids.forEach((k) => row(k, rel ? rel + '/' + k.name : k.name, depth + 1));
      }
    };
    const root = C.tree.get('');
    if (!root) { box.append(h('div.c-empty', h('span.spin'))); loadDir('').then(paintSide, (e) => { bad(e); put(box, h('div.c-empty', e.message)); }); }
    else if (!root.length) box.append(h('div.c-empty', 'Папка пуста — создай первый файл'));
    else root.forEach((it) => row(it, it.name, 0));
    return box;
  }
  function extBadge(name) {
    const e = (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name).toLowerCase();
    const map = { js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JSX', ts: 'TS', tsx: 'TSX', json: '{}', py: 'PY', go: 'GO', rs: 'RS', md: 'MD', html: '<>', htm: '<>', css: '#', scss: '#', sh: '$', yml: 'YML', yaml: 'YML', sql: 'SQL', php: 'PHP', rb: 'RB', java: 'J', kt: 'KT', c: 'C', h: 'H', cpp: 'C++', cs: 'C#', lua: 'LUA', toml: 'TML', xml: 'XML', svg: 'SVG', txt: 'TXT', env: 'ENV', dockerfile: '🐳', vue: 'VUE' };
    return map[e] || (e.length <= 3 && e ? e.toUpperCase() : '·');
  }
  async function toggle(rel) {
    if (C.open.has(rel)) { C.open.delete(rel); paintSide(); return; }
    C.open.add(rel); paintSide();
    if (!C.tree.has(rel)) { try { await loadDir(rel); } catch (e) { bad(e); C.open.delete(rel); } paintSide(); }
  }
  function nodeMenu(anchor, it, rel) {
    const dir = it.dir ? rel : posix.dir('/' + rel).slice(1);
    W.menu(anchor, [
      !it.dir ? { icon: 'edit', label: 'Открыть', onClick: () => openFile(rel) } : null,
      !it.dir && C.run && C.project.src === 'local' && /\.(py|js|mjs|cjs|ts|sh|java|rb|php|lua|pl|go|jar)$/i.test(rel) ? { icon: 'play', label: 'Запустить', onClick: () => C.run.runFile(rel) } : null,
      it.dir && C.run ? { icon: 'upload', label: 'Загрузить сюда файлы / zip', onClick: () => C.run.upload(rel, refreshTree) } : null,
      { icon: 'file', label: 'Новый файл здесь', onClick: () => createSheet(dir, false) },
      { icon: 'folder', label: 'Новая папка здесь', onClick: () => createSheet(dir, true) },
      '-',
      { icon: 'copy', label: 'Копировать путь', onClick: () => W.copy(rel, 'Путь скопирован') },
      { icon: 'edit', label: 'Переименовать', onClick: () => renameSheet(it, rel) },
      { icon: 'trash', label: 'Удалить', danger: true, onClick: () => removeNode(it, rel) },
    ]);
  }
  function createSheet(dir, folder) {
    const inp = h('input.input', { placeholder: folder ? 'имя папки' : 'имя файла, например app.py или src/main.go', autocapitalize: 'off', spellcheck: 'false' });
    const go = async (close) => {
      const v = inp.value.trim().replace(/^\/+/, '');
      if (!v) return;
      const parts = v.split('/').filter(Boolean);
      const name = parts.pop();
      try {
        let d = dir;
        for (const p of folder ? [...parts, name] : parts) { await call(() => api.post('files/mkdir', { path: full(d), name: p, ...(C.project.src !== 'local' ? { src: C.project.src } : {}) })).catch((e) => { if (e.status !== 409) throw e; }); d = d ? d + '/' + p : p; C.open.add(d); }
        if (!folder) {
          await call(async () => {
            const r = await fetch('/api/files/upload?path=' + enc(full(d)) + '&name=' + enc(name) + srcQ(), { method: 'PUT', headers: { 'x-ws': '1' }, body: '' });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new W.ApiError(j.error || 'Ошибка', r.status, j.code, j.data);
          });
        }
        close();
        if (dir) C.open.add(dir);
        await refreshTree();
        if (!folder) openFile(d ? d + '/' + name : name);
      } catch (e) { bad(e); }
    };
    const s = W.sheet({ title: folder ? 'Новая папка' : 'Новый файл', body: [h('p.muted', 'В ' + (dir ? '«' + dir + '»' : 'корне проекта') + '. Можно сразу с папками: src/utils/helpers.js'), inp],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', icon: 'check', onClick: go }] });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(s.close); } });
  }
  function renameSheet(it, rel) {
    const inp = h('input.input', { value: it.name, autocapitalize: 'off', spellcheck: 'false' });
    const go = async (close) => {
      const name = inp.value.trim();
      if (!name || name === it.name) return close();
      try {
        await call(() => api.post('files/rename', { path: full(rel), name, ...(C.project.src !== 'local' ? { src: C.project.src } : {}) }));
        close();
        const nrel = (posix.dir('/' + rel).slice(1) ? posix.dir('/' + rel).slice(1) + '/' : '') + name;
        for (const t of C.tabs) if (t.kind === 'file' && (t.rel === rel || t.rel.startsWith(rel + '/'))) { t.rel = nrel + t.rel.slice(rel.length); t.name = posix.base(t.rel); }
        await refreshTree(); paintTabs();
      } catch (e) { bad(e); }
    };
    const s = W.sheet({ title: 'Переименовать', body: inp, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: go }] });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(s.close); } });
    setTimeout(() => { inp.focus(); const dot = it.name.lastIndexOf('.'); inp.setSelectionRange(0, dot > 0 && !it.dir ? dot : it.name.length); }, 70);
  }
  async function removeNode(it, rel) {
    const remote = C.project.src !== 'local';
    if (!(await W.confirm('Удалить «' + it.name + '»?', remote ? 'Файлы на другом сервере удаляются насовсем.' : 'Попадёт в корзину «Файлов» — восстановишь за 30 дней.', 'Удалить', true))) return;
    try {
      await call(() => api.post('files/delete', { paths: [full(rel)], ...(remote ? { src: C.project.src } : {}) }));
      for (const t of [...C.tabs]) if (t.kind === 'file' && (t.rel === rel || t.rel.startsWith(rel + '/'))) { t.dirty = false; closeTab(t); }
      await refreshTree();
    } catch (e) { bad(e); }
  }

  /* ---------- быстрый переход (Ctrl+P) ---------- */
  function fuzzy(q, s) {
    q = q.toLowerCase(); const t = s.toLowerCase();
    const base = t.slice(t.lastIndexOf('/') + 1);
    if (base.startsWith(q)) return 1000 - s.length;
    if (base.includes(q)) return 800 - s.length;
    if (t.includes(q)) return 600 - s.length;
    let i = 0, score = 0, last = -1;
    for (const c of q) { const j = t.indexOf(c, i); if (j < 0) return -1; score += j === last + 1 ? 5 : 1; last = j; i = j + 1; }
    return score - s.length / 100;
  }
  async function quickOpen() {
    if (!C.project) return;
    const inp = h('input.input.c-qi', { placeholder: 'Имя файла…', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Быстрый переход к файлу' });
    const list = h('div.c-qlist', { role: 'listbox' }, h('div.c-empty', h('span.spin')));
    let items = [], sel = 0, pending = false;
    const s = W.sheet({ title: 'Перейти к файлу', wide: true, body: [inp, list] });
    s.el.classList.add('c-qs');
    const paintQ = () => {
      const q = inp.value.trim();
      items = (q ? C.files.files.map((f) => [fuzzy(q, f), f]).filter((x) => x[0] >= 0).sort((a, b) => b[0] - a[0]).map((x) => x[1]) : [...C.tabs.filter((t) => t.kind === 'file').map((t) => t.rel), ...C.files.files.filter((f) => !tabOf(f))]).slice(0, 60);
      sel = Math.min(sel, Math.max(0, items.length - 1));
      put(list, ...(items.length ? items.map((f, i) => h('button.c-qo' + (i === sel ? '.on' : ''), { type: 'button', role: 'option', onclick: () => { s.close(); openFile(f); } },
        h('span.c-fic.lang-' + W.hl.langOf(f), extBadge(posix.base(f))), h('b', posix.base(f)), h('span.muted.ellipsis', posix.dir('/' + f).slice(1)))) : [h('div.c-empty', 'Ничего не нашлось')]),
      C.files.truncated ? h('p.hint', 'Показаны не все файлы — проект очень большой') : null);
    };
    inp.addEventListener('input', () => { sel = 0; if (C.files) paintQ(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, Math.min(items.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1))); paintQ(); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }
      if (e.key === 'Enter') { e.preventDefault(); if (!C.files) pending = true; else if (items[sel]) { s.close(); openFile(items[sel]); } }
    });
    setTimeout(() => inp.focus(), 50);
    try { if (!C.files) C.files = await call(() => api.get('code/files?path=' + enc(C.project.path) + srcQ())); paintQ(); if (pending && items[sel]) { s.close(); openFile(items[sel]); } } catch (e) { bad(e); s.close(); }
  }

  /* ---------- поиск по проекту ---------- */
  function searchView() {
    const S = C.search || (C.search = { q: '', cs: false, word: false, re: false, res: null, busy: false });
    const inp = h('input.input.sm', { placeholder: 'Искать в файлах проекта', value: S.q, autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Поиск по проекту' });
    const tog = (k, label, title) => h('button.ce-ftog', { type: 'button', title, 'aria-pressed': String(S[k]), onclick: (e) => { S[k] = !S[k]; e.currentTarget.setAttribute('aria-pressed', S[k]); run(); } }, label);
    const out = h('div.c-sres');
    const run = async () => {
      S.q = inp.value;
      if (S.q.trim().length < 2) { S.res = null; paintRes(); return; }
      S.busy = true; paintRes();
      try { S.res = await call(() => api.get('code/grep?path=' + enc(C.project.path) + '&q=' + enc(S.q) + (S.cs ? '&case=1' : '') + (S.word ? '&word=1' : '') + (S.re ? '&regex=1' : '') + srcQ())); }
      catch (e) { S.res = { error: e.message }; }
      S.busy = false; paintRes();
    };
    const paintRes = () => {
      if (S.busy) return put(out, h('div.c-empty', h('span.spin'), ' Ищу…'));
      const r = S.res;
      if (!r) return put(out, h('div.c-empty', 'Enter — искать. Работает и по SFTP, но там медленнее.'));
      if (r.error) return put(out, h('div.c-empty.bad', r.error));
      if (!r.results.length) return put(out, h('div.c-empty', 'Ничего не нашлось'));
      put(out, h('div.c-scount', r.matches + ' ' + W.plural(r.matches, ['совпадение', 'совпадения', 'совпадений']) + ' в ' + r.results.length + ' ' + W.plural(r.results.length, ['файле', 'файлах', 'файлах']) + (r.truncated ? ' (показаны не все)' : '')),
        ...r.results.map((f) => h('div.c-sfile', h('div.c-sname', h('span.c-fic.lang-' + W.hl.langOf(f.path), extBadge(posix.base(f.path))), h('b', posix.base(f.path)), h('span.muted.ellipsis', posix.dir('/' + f.path).slice(1))),
          ...f.hits.map((x) => {
            const a = x.col - x.off;
            return h('button.c-shit', { type: 'button', onclick: () => openFile(f.path, { line: x.line, col: x.col, len: x.len }) }, h('span.c-sln', x.line),
              h('span.ellipsis', x.text.slice(0, a).replace(/^\s+/, ''), h('mark', x.text.slice(a, a + x.len)), x.text.slice(a + x.len)));
          }))));
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    paintRes();
    setTimeout(() => { if (!W.isPhone()) inp.focus(); }, 30);
    return h('div.c-search', h('div.c-sbar', inp, tog('cs', 'Aa', 'С учётом регистра'), tog('word', 'ab', 'Слово целиком'), tog('re', '.*', 'Регулярное выражение')), out);
  }

  /* ---------- Git ---------- */
  const ST = { M: ['изменён', 'm'], A: ['добавлен', 'a'], D: ['удалён', 'd'], R: ['переименован', 'r'], C: ['скопирован', 'r'], U: ['конфликт', 'd'], '?': ['новый', 'a'] };
  const letter = (f) => (f.x === '?' ? 'U' : f.x === 'U' || f.y === 'U' ? '!' : (f.y !== ' ' ? f.y : f.x));
  const kindOf = (f) => ST[f.x === '?' ? '?' : (f.y !== ' ' ? f.y : f.x)] || ['изменён', 'm'];
  async function loadGit() {
    if (!C.project || C.project.src !== 'local') return;
    try { C.git = { ...(await api.get('code/git/status?path=' + enc(C.project.path))), sel: C.git && C.git.sel, log: C.git && C.git.log }; }
    catch (e) { C.git = { error: e.message, code: e.code }; }
    if (C.side === 'git') paintSide();
    paintStatus();
  }
  function gitView() {
    const box = h('div.c-git');
    if (C.project.src !== 'local') return h('div.c-empty', icon('git'), h('p', 'Git работает для проектов на этом сервере. Для папки по SFTP используй терминал — или скопируй проект сюда.'));
    const G = C.git;
    if (!G) { loadGit(); return h('div.c-empty', h('span.spin')); }
    if (G.error) return h('div.c-empty', h('p', G.error), h('button.btn.sm', { type: 'button', onclick: loadGit }, icon('refresh'), 'Ещё раз'));
    if (!G.repo) {
      return h('div.c-empty', icon('git'), h('p', G.git === false ? 'На сервере не установлен git. Выполни: sudo apt install git' : 'Эта папка — не Git-репозиторий.'),
        G.git === false ? null : h('button.btn.sm', { type: 'button', onclick: async () => { try { await api.post('code/git/init', { path: C.project.path }); await loadGit(); W.toast('Репозиторий создан', 'ok'); } catch (e) { bad(e); } } }, icon('plus'), 'Создать репозиторий'));
    }
    if (!G.sel) G.sel = new Set(G.files.map((f) => f.path));
    else for (const f of G.files) if (!G.known || !G.known.has(f.path)) G.sel.add(f.path);
    G.known = new Set(G.files.map((f) => f.path));
    const branchBtn = h('button.c-branch', { type: 'button', title: 'Ветки', onclick: (e) => branchMenu(e.currentTarget) }, icon('git'), h('span.ellipsis', G.branch || '—'),
      G.ahead ? h('span.c-ab', '↑' + G.ahead) : null, G.behind ? h('span.c-ab', '↓' + G.behind) : null);
    const net = (op, ic, title) => h('button.icon-btn.sm', { type: 'button', title, 'aria-label': title, disabled: !G.remote, onclick: (e) => netOp(op, e.currentTarget) }, icon(ic));
    box.append(h('div.c-gbar', branchBtn, net('fetch', 'refresh', 'Проверить обновления (fetch)'), net('pull', 'download', 'Забрать (pull)'), net('push', 'upload', 'Отправить (push)'),
      h('button.icon-btn.sm', { type: 'button', title: 'Обновить статус', 'aria-label': 'Обновить статус', onclick: loadGit }, icon('refresh', 'c-ic-sm'))));
    if (!G.remote) box.append(h('p.hint.c-ghint', 'Нет удалённого репозитория (origin) — pull и push недоступны. Добавь его в терминале: git remote add origin https://…'));
    const msg = h('textarea.input.c-gmsg', { placeholder: 'Сообщение коммита (' + MOD + 'Enter — закоммитить)', rows: '2', value: G.msg || '', oninput: (e) => { G.msg = e.target.value; } });
    msg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (mac ? e.metaKey : e.ctrlKey)) { e.preventDefault(); commit(); } });
    const n = G.files.filter((f) => G.sel.has(f.path)).length;
    box.append(msg, h('button.btn.primary.sm.c-gcommit', { type: 'button', disabled: !n, onclick: commit }, icon('check'), 'Коммит' + (n && n !== G.files.length ? ' (' + n + ')' : '')));
    if (!G.files.length) box.append(h('div.c-empty.sm', icon('check'), 'Нет изменений'));
    else {
      const all = G.files.every((f) => G.sel.has(f.path));
      box.append(h('div.c-ghead', h('label.c-chk', h('input', { type: 'checkbox', checked: all, onchange: (e) => { G.files.forEach((f) => e.target.checked ? G.sel.add(f.path) : G.sel.delete(f.path)); paintSide(); } }), h('span', 'Изменения · ' + G.files.length)),
        h('button.c-link', { type: 'button', onclick: () => discard(G.files.filter((f) => G.sel.has(f.path))) }, 'Отменить выбранные')));
      for (const f of G.files) {
        const [label, cls] = kindOf(f);
        box.append(h('div.c-gfile', { title: f.path + ' — ' + label },
          h('input', { type: 'checkbox', checked: G.sel.has(f.path), 'aria-label': 'Включить в коммит', onchange: (e) => { if (e.target.checked) G.sel.add(f.path); else G.sel.delete(f.path); paintSide(); } }),
          h('button.c-gname', { type: 'button', onclick: () => showDiff(f) }, h('b', posix.base(f.path)), h('span.muted.ellipsis', posix.dir('/' + f.path).slice(1))),
          h('span.c-gst.' + cls, letter(f)),
          h('button.c-more', { type: 'button', 'aria-label': 'Действия', onclick: (e) => W.menu(e.currentTarget, [
            { icon: 'layers', label: 'Показать изменения', onClick: () => showDiff(f) },
            f.y !== 'D' ? { icon: 'edit', label: 'Открыть файл', onClick: () => openFile(gitRel(f.path)) } : null,
            { icon: 'refresh', label: 'Отменить изменения', danger: true, onClick: () => discard([f]) }]) }, icon('more'))));
      }
    }
    const logBox = h('div.c-glog');
    box.append(h('button.c-ghead.c-gtoggle', { type: 'button', onclick: async () => { G.showLog = !G.showLog; if (G.showLog && !G.log) { try { G.log = (await api.get('code/git/log?path=' + enc(C.project.path))).commits; } catch (e) { bad(e); } } paintSide(); } },
      h('span', icon(G.showLog ? 'down' : 'right', 'c-ic-sm'), ' История')), logBox);
    if (G.showLog && G.log) logBox.append(...(G.log.length ? G.log.map((c) => h('button.c-commit', { type: 'button', onclick: () => showCommit(c) }, h('b.ellipsis', c.subject), h('span.muted', c.short + ' · ' + c.author + ' · ' + W.ago(c.ts)))) : [h('div.c-empty.sm', 'Коммитов пока нет')]));
    return box;
  }
  /** путь из git (от корня репозитория) → путь от корня проекта */
  const gitRel = (p) => { const root = C.git.root || '/'; const abs = posix.join(root, p); const pp = C.project.path.replace(/\/$/, ''); return abs.startsWith(pp + '/') ? abs.slice(pp.length + 1) : abs.slice(1); };
  async function showDiff(f) {
    try { const r = await api.get('code/git/diff?path=' + enc(C.project.path) + '&file=' + enc(f.path) + (f.x === '?' ? '&untracked=1' : '')); openDiff('Δ ' + posix.base(f.path), r.diff || '(нет текстовых изменений)', 'diff:' + f.path); } catch (e) { bad(e); }
  }
  async function showCommit(c) {
    try { const r = await api.get('code/git/show?path=' + enc(C.project.path) + '&hash=' + c.hash); openDiff(c.short + ' ' + c.subject.slice(0, 24), r.diff, 'show:' + c.hash); } catch (e) { bad(e); }
  }
  async function commit() {
    const G = C.git;
    const files = G.files.filter((f) => G.sel.has(f.path)).flatMap((f) => (f.from ? [f.path, f.from] : [f.path]));
    if (!files.length) return W.toast('Отметь файлы для коммита', 'bad');
    if (!(G.msg || '').trim()) return W.toast('Напиши сообщение коммита', 'bad');
    if (C.tabs.some((t) => t.dirty) && !(await W.confirm('Есть несохранённые файлы', 'В коммит попадёт то, что сохранено на диске. Продолжить?', 'Коммит'))) return;
    try {
      const r = await api.post('code/git/commit', { path: C.project.path, message: G.msg, files: files.length === G.files.length ? null : files });
      G.msg = ''; G.sel = null; G.log = null;
      W.toast('Коммит ' + r.hash, 'ok');
      loadGit();
    } catch (e) {
      if (e.code === 'git-identity') { if (await identitySheet()) commit(); } else bad(e);
    }
  }
  async function discard(list) {
    if (!list.length) return;
    if (!(await W.confirm('Отменить изменения?', list.length === 1 ? '«' + list[0].path + '» вернётся к последнему коммиту. Новый файл уйдёт в корзину.' : list.length + ' ' + W.plural(list.length, ['файл вернётся', 'файла вернутся', 'файлов вернутся']) + ' к последнему коммиту. Новые файлы уйдут в корзину.', 'Отменить изменения', true))) return;
    try {
      await api.post('code/git/discard', { path: C.project.path, files: list.map((f) => f.path) });
      for (const f of list) { const t = tabOf(gitRel(f.path)); if (t) { if (f.x === '?' || f.x === 'A') { t.dirty = false; closeTab(t); } else reload(t); } }
      await loadGit(); refreshTree();
    } catch (e) { bad(e); }
  }
  async function branchMenu(anchor) {
    let list = [];
    try { list = (await api.get('code/git/branches?path=' + enc(C.project.path))).branches; } catch (e) { return bad(e); }
    const local = list.filter((b) => !b.remote), remote = list.filter((b) => b.remote && !local.some((l) => 'origin/' + l.name === b.name));
    const sw = async (name, create) => {
      if (W.codeDirty()) return W.toast('Сначала сохрани файлы', 'bad');
      try { await api.post('code/git/checkout', { path: C.project.path, name, create }); C.git.log = null; await loadGit(); await refreshTree(); for (const t of C.tabs) if (t.kind === 'file') reload(t); W.toast('Ветка ' + name, 'ok'); } catch (e) { bad(e); }
    };
    W.menu(anchor, [...local.map((b) => ({ icon: b.current ? 'check' : 'git', label: b.name, onClick: () => { if (!b.current) sw(b.name); } })),
      ...remote.map((b) => ({ icon: 'globe', label: b.name, onClick: () => sw(b.name) })), '-',
      { icon: 'plus', label: 'Новая ветка…', onClick: () => {
        const inp = h('input.input', { placeholder: 'feature/новое', autocapitalize: 'off', spellcheck: 'false' });
        W.sheet({ title: 'Новая ветка', body: [h('p.muted', 'От текущего коммита. Несохранённые изменения переедут вместе с тобой.'), inp], actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: (close) => { close(); sw(inp.value.trim(), true); } }] });
      } }]);
  }
  /** токен для pull/push/clone — из записи хранилища паролей (логин+пароль/токен или секрет) */
  function authFromEntry(it) {
    if (!it) return null;
    if (it.d.type === 'secret') return it.d.value ? { user: 'x-access-token', pass: it.d.value } : null;
    return it.d.pass ? { user: it.d.user || 'x-access-token', pass: it.d.pass } : null;
  }
  async function pickAuth(title) {
    if (!(await W.vaultEnsure())) return null;
    const list = W.vaultEntries(['login', 'secret']);
    return new Promise((resolve) => {
      let res = null;
      const q = h('input.input.sm', { placeholder: 'Найти запись…', autocapitalize: 'off' });
      const box = h('div.c-auths');
      const paintA = () => {
        const s = q.value.trim().toLowerCase();
        const items = list.filter((x) => !s || String(x.d.name || '').toLowerCase().includes(s) || String((x.d.urls || []).join(' ')).toLowerCase().includes(s))
          .sort((a, b) => (/git/i.test(b.d.name + (b.d.urls || '')) - /git/i.test(a.d.name + (a.d.urls || ''))) || String(a.d.name).localeCompare(String(b.d.name), 'ru'));
        put(box, ...(items.length ? items.slice(0, 50).map((x) => h('button.c-qo', { type: 'button', onclick: () => { res = x; s1.close(); } }, icon(x.d.type === 'secret' ? 'key' : 'user'), h('b', x.d.name || 'Без названия'), h('span.muted.ellipsis', x.d.type === 'secret' ? 'секрет' : (x.d.user || '')))) : [h('div.c-empty', 'Нет подходящих записей. Добавь в «Пароли» логин GitHub с токеном вместо пароля или секрет с токеном.')]));
      };
      q.addEventListener('input', paintA);
      const s1 = W.sheet({ title: title || 'Доступ к репозиторию', body: [h('p.muted', 'Выбери запись из хранилища: логин и токен (Personal Access Token) — для GitHub, GitLab, Gitea. Токен уйдёт на сервер только на время операции и нигде не сохранится.'), q, box], onClose: () => resolve(res) });
      paintA();
    });
  }
  async function netOp(op, btn) {
    const names = { fetch: 'Проверяю обновления…', pull: 'Забираю изменения…', push: 'Отправляю…' };
    let auth = null;
    if (C.project.auth) { if (await W.vaultEnsure()) auth = authFromEntry(W.vaultEntries().find((x) => x.id === C.project.auth)); }
    if (btn) btn.disabled = true;
    W.toast(names[op]);
    for (let i = 0; i < 2; i++) {
      try {
        if (W.codeDirty() && op === 'pull') { W.toast('Сначала сохрани файлы', 'bad'); break; }
        await api.post('code/git/' + op, { path: C.project.path, auth: auth || undefined });
        W.toast(op === 'fetch' ? 'Проверено' : op === 'pull' ? 'Изменения получены' : 'Отправлено', 'ok');
        if (op === 'pull') { await refreshTree(); for (const t of C.tabs) if (t.kind === 'file') reload(t); }
        C.git.log = null;
        break;
      } catch (e) {
        if (e.code === 'git-auth' && i === 0) {
          const it = await pickAuth();
          if (!it) break;
          auth = authFromEntry(it);
          if (!auth) { W.toast('В записи нет пароля или токена', 'bad'); break; }
          try { C.project = (await api.post('code/projects', { src: C.project.src, path: C.project.path, name: C.project.name, auth: it.id })).projects[0]; } catch { /* */ }
          continue;
        }
        bad(e); break;
      }
    }
    if (btn) btn.disabled = false;
    loadGit();
  }
  async function identitySheet() {
    let cur = {};
    try { cur = (await api.get('code/git/config')).identity || {}; } catch { /* */ }
    return new Promise((resolve) => {
      let ok = false;
      const name = h('input.input', { placeholder: 'Имя Фамилия', value: cur.name || '' });
      const email = h('input.input', { placeholder: 'почта, как на GitHub', value: cur.email || '', type: 'email', autocapitalize: 'off' });
      W.sheet({ title: 'Автор коммитов', body: [h('p.muted', 'Подпишутся все коммиты из Workspace. Для GitHub подойдёт адрес вида id+login@users.noreply.github.com.'), h('label.field', h('span', 'Имя'), name), h('label.field', h('span', 'Почта'), email)],
        onClose: () => resolve(ok),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => {
          try { await api.put('code/git/config', { name: name.value, email: email.value }); ok = true; close(); } catch (e) { bad(e); }
        } }] });
    });
  }
  function cloneSheet(after) {
    const url = h('input.input', { placeholder: 'https://github.com/user/repo.git', autocapitalize: 'off', spellcheck: 'false', inputmode: 'url' });
    const dest = h('input.input', { value: '/', autocapitalize: 'off', spellcheck: 'false' });
    let chosen = null;
    const authLbl = h('span', 'Публичный — без токена');
    const authBtn = h('button.btn.ghost.sm', { type: 'button', style: { justifySelf: 'start' }, onclick: async () => { const it = await pickAuth('Токен для клонирования'); if (it) { chosen = it; authLbl.textContent = 'Токен: ' + (it.d.name || 'запись'); } } }, icon('key'), authLbl);
    W.sheet({ title: 'Клонировать репозиторий', body: [
      h('label.field', h('span', 'Ссылка (https)'), url),
      h('label.field', h('span', 'Куда (папка в хранилище на этом сервере)'), dest),
      h('div.field', h('span', 'Приватный репозиторий'), authBtn),
      h('p.hint', 'По SSH-ссылкам (git@…) не клонирую: используй https и токен из хранилища паролей.')],
    actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Клонировать', kind: 'primary', icon: 'download', onClick: async (close) => {
      W.toast('Клонирую…');
      try {
        const r = await api.post('code/git/clone', { path: dest.value.trim() || '/', url: url.value.trim(), auth: chosen ? authFromEntry(chosen) || undefined : undefined });
        close();
        W.toast('Готово', 'ok');
        await openProject('local', r.path);
        if (chosen) api.post('code/projects', { src: 'local', path: r.path, auth: chosen.id }).then((x) => { if (C.project && C.project.path === r.path) C.project = x.projects[0]; }).catch(() => {});
        if (after) after();
      } catch (e) {
        if (e.code === 'git-auth') W.toast('Репозиторий приватный — выбери токен из хранилища', 'bad'); else bad(e);
      }
    } }] });
  }

  /* ---------- diff ---------- */
  function diffView(text) {
    const lines = text.split('\n');
    const box = h('div.c-diff-in');
    const max = 20000;
    let html = '';
    let oldN = 0, newN = 0;
    const esc = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
    for (const l of lines.slice(0, max)) {
      let cls = '', a = '', b = '';
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
      if (m) { oldN = +m[1]; newN = +m[2]; cls = 'hunk'; }
      else if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename |commit |Автор:|Дата:|old mode|new mode)/.test(l)) cls = 'meta';
      else if (l[0] === '+') { cls = 'add'; b = newN++; }
      else if (l[0] === '-') { cls = 'del'; a = oldN++; }
      else if (l[0] === ' ') { a = oldN++; b = newN++; }
      html += '<div class="dl ' + cls + '"><span class="dn">' + a + '</span><span class="dn">' + b + '</span><span class="dt">' + (esc(l) || ' ') + '</span></div>';
    }
    if (lines.length > max) html += '<div class="dl meta"><span class="dt">… ещё ' + (lines.length - max) + ' строк</span></div>';
    box.innerHTML = html;
    return box;
  }

  /* ---------- экран ---------- */
  W.modViews.code = function () {
    const q = W.query();
    const page = h('div.page.c-page');
    ui = { page };
    const vv = window.visualViewport;
    const fitVh = () => {
      if (!W.isActivePane(page) && page.isConnected) return;
      const hgt = vv ? vv.height : innerHeight;
      document.documentElement.style.setProperty('--vvh', hgt + 'px');
      document.body.classList.toggle('t-kb', W.isPhone() && hgt < screen.height * 0.7);
      if (vv && W.isPhone()) scrollTo(0, 0);
      if (C.active && C.active.ed) C.active.ed.refresh();
    };
    fitVh();
    if (vv) vv.addEventListener('resize', fitVh);
    const onKey = (e) => {
      if (!C.project || !ui || !W.isActivePane(page)) return;
      const mod = mac ? e.metaKey : e.ctrlKey;
      if (document.querySelector('.overlay')) return;
      if (mod && !e.shiftKey && (e.key === 'p' || e.key === 'з')) { e.preventDefault(); quickOpen(); }
      else if (mod && e.shiftKey && (e.code === 'KeyF')) { e.preventDefault(); setSide(true, 'search'); }
      else if (mod && e.shiftKey && (e.code === 'KeyG')) { e.preventDefault(); setSide(true, 'git'); }
      else if (mod && (e.key === 's' || e.key === 'ы')) { e.preventDefault(); if (!e.target.closest || !e.target.closest('.ce')) save(); }
      else if (e.key === 'F5' && C.run && C.project.src === 'local') { e.preventDefault(); C.run.runMain(); }
      else if (mod && e.code === 'Backquote' && C.run) { e.preventDefault(); C.run.openPanel(!C.run.isOpen()); }
      else if (e.altKey && (e.code === 'KeyW')) { e.preventDefault(); if (C.active) closeTab(C.active); }
      else if (e.altKey && e.shiftKey && /^Digit[1-9]$/.test(e.code)) { const t = C.tabs[+e.code.slice(5) - 1]; if (t) { e.preventDefault(); activate(t); } }
    };
    addEventListener('keydown', onKey, true);
    // переход из «Файлов»: #/m/code?src=…&file=… или &dir=…
    const file = q.get('file'), dir = q.get('dir'), src = q.get('src') || 'local';
    (async () => {
      await W.hosts.refresh();
      if (file) {
        const inProject = C.project && C.project.src === src && (file + '/').startsWith(C.project.path.replace(/\/$/, '') + '/');
        if (!inProject) await openProject(src, posix.dir(file));
        if (C.project) { const rel = file.slice(C.project.path.replace(/\/$/, '').length + 1); const parts = rel.split('/'); for (let i = 1; i < parts.length; i++) C.open.add(parts.slice(0, i).join('/')); openFile(rel); }
        history.replaceState(null, '', '#/m/code');
      } else if (dir) { await openProject(src, dir); history.replaceState(null, '', '#/m/code'); }
      else paint();
    })();
    return { el: page, title: 'Код', tabTitle: () => (C.project ? C.project.name : ''), tabBusy: () => !!(C.run && C.run.running()) || W.codeDirty(),
      onShow: () => { fitVh(); if (C.active && C.active.ed) requestAnimationFrame(() => C.active.ed.refresh()); if (C.run) requestAnimationFrame(() => C.run.fit()); },
      destroy: () => { ui = null; if (vv) vv.removeEventListener('resize', fitVh); removeEventListener('keydown', onKey, true); document.body.classList.remove('t-kb'); } };
  };

  function paint() {
    if (!ui) return;
    if (W.paintWorkspaceTabs) W.paintWorkspaceTabs();
    const page = ui.page;
    W.clear(page);
    if (!C.project) { page.classList.remove('c-on'); page.append(homeView()); return; }
    page.classList.add('c-on');
    ui.side = h('aside.c-side' + (C.sideOpen ? '.open' : ''));
    ui.tabs = h('div.c-tabs', { role: 'tablist', 'aria-label': 'Открытые файлы' });
    ui.stage = h('div.c-stage');
    ui.status = h('div.c-status');
    ui.keys = h('div.c-keys', { 'aria-label': 'Клавиши редактора' });
    const head = h('div.c-head',
      h('button.icon-btn.sm.c-sidebtn', { type: 'button', 'aria-label': 'Панель проекта', onclick: () => setSide(!C.sideOpen) }, icon('menu')),
      h('button.c-proj', { type: 'button', title: C.project.path, onclick: (e) => projectMenu(e.currentTarget) }, icon(C.project.src === 'local' ? 'folder' : 'server'), h('b.ellipsis', C.project.name), icon('down', 'c-ic-sm')),
      ui.tabs,
      C.project.src === 'local' ? [
        ui.runBtn = h('button.icon-btn.sm.c-run', { type: 'button', onclick: () => C.run.runMain() }, icon('play')),
        h('button.icon-btn.sm', { type: 'button', title: 'Задачи: сборка, запуск, тесты', 'aria-label': 'Задачи', onclick: (e) => C.run.menu(e.currentTarget) }, icon('zap'))] : null,
      codeAi(),
      h('button.icon-btn.sm', { type: 'button', title: 'Перейти к файлу (' + MOD + 'P)', 'aria-label': 'Перейти к файлу', onclick: quickOpen }, icon('search')),
      h('button.icon-btn.sm', { type: 'button', title: 'Сохранить (' + MOD + 'S)', 'aria-label': 'Сохранить', onclick: () => save() }, icon('check')));
    page.append(head, h('div.c-body', ui.side, h('div.c-scrim', { onclick: () => setSide(false) }), h('div.c-main.glass', ui.stage, C.run ? C.run.panel() : null, ui.status), ), ui.keys);
    paintSide(); paintTabs(); paintStage(); paintStatus(); paintKeys(); paintRunBtn();
    if (C.project.src === 'local' && !C.git) loadGit();
  }
  /* ---------- ИИ: объяснить, починить, дописать код ---------- */
  const unfence = (r) => { const m = /```[\w+-]*\n([\s\S]*?)```/.exec(r); return (m ? m[1] : r).replace(/\n$/, ''); };
  function edSel() {
    const t = C.active; if (!t || !t.ed) return null;
    const ta = t.ed.ta, a = ta.selectionStart, b = ta.selectionEnd;
    return { t, a, b, sel: a !== b, text: a !== b ? ta.value.slice(a, b) : ta.value };
  }
  function codeText() {
    const x = edSel(); if (!x) return '';
    return 'Файл: ' + x.t.rel + ' (' + (x.t.lang || 'text') + ')' + (x.sel ? ', выделенный фрагмент' : '') + ':\n```' + (x.t.lang || '') + '\n' + x.text.slice(0, 120000) + '\n```';
  }
  function putCode(mode) {
    const x = edSel(); if (!x) throw new Error('Нет открытого файла');
    return (r) => { const code = unfence(r); if (mode === 'replace') x.t.ed.insert(code, x.sel ? x.a : 0, x.sel ? x.b : x.t.ed.ta.value.length); else x.t.ed.insert(code + '\n', x.b, x.b); };
  }
  function genSheet() {
    const x = edSel();
    const inp = h('textarea.input', { rows: 3, placeholder: 'Что написать: «функция, которая парсит дату из строки», «обработчик команды /home для плагина»…' });
    const go = (close) => {
      const v = inp.value.trim(); if (!v) return; close();
      W.ai.quick({ title: 'Код', prompt: 'Напиши код: ' + v + '. Учитывай язык, стиль и окружение файла. Ответь только кодом в одном блоке.', text: codeText().slice(0, 60000), apply: () => [{ label: 'Вставить в курсор', icon: 'down', run: (r) => { if (!x) throw new Error('Нет открытого файла'); x.t.ed.insert(unfence(r) + '\n', x.b, x.b); } }] });
    };
    const sh = W.sheet({ title: 'Написать код', body: inp, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Написать', kind: 'primary', icon: 'sparkles', onClick: go }] });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go(sh.close); });
  }
  function codeAi() {
    if (!W.ai) return null;
    const R = (label = 'Заменить') => () => [{ label, icon: 'check', run: (r) => putCode('replace')(r) }];
    return W.ai.button({ title: C.active ? C.active.rel : 'Код', text: codeText, actions: [
      { label: 'Объяснить код', icon: 'info', prompt: 'Объясни, что делает этот код: общая идея, затем важные места. Коротко.' },
      { label: 'Найти ошибки', icon: 'alert', prompt: 'Найди ошибки, уязвимости и опасные места в этом коде. Для каждой — строка, в чём проблема и как исправить.' },
      { label: 'Исправить и улучшить', icon: 'check', prompt: 'Исправь ошибки и улучши этот код, не меняя поведение без необходимости. Ответь только итоговым кодом фрагмента в одном блоке.', apply: R() },
      { label: 'Добавить комментарии', icon: 'edit', prompt: 'Добавь понятные комментарии к этому коду (на русском), сам код не меняй. Ответь только кодом в одном блоке.', apply: R() },
      { label: 'Упростить', icon: 'layers', prompt: 'Упрости и сделай код читаемее, поведение сохрани. Ответь только кодом в одном блоке.', apply: R() },
      { label: 'Написать код…', icon: 'plus', run: () => genSheet() },
      { label: 'Написать тесты', icon: 'play', prompt: 'Напиши тесты для этого кода на подходящем для языка фреймворке. Только код.' },
      { label: 'Ревью изменений (git)', icon: 'git', chat: true, prompt: () => 'Сделай ревью: вот что я поменял. Найди ошибки и что улучшить.\n\n' + (C.git && C.git.files ? 'Изменённые файлы: ' + C.git.files.map((f) => f.path || f.file || f).join(', ') : '') },
    ] });
  }
  W.aiCtx.code = () => C.project ? { label: C.active ? C.active.rel : C.project.name, text: 'Открыт проект «' + C.project.name + '» (' + C.project.path + ')' + (C.active && C.active.ed ? '.\n' + codeText().slice(0, 50000) : '.'),
    chips: [{ label: 'Объясни файл', prompt: 'Объясни, что делает открытый файл.' }, { label: 'Найди баги', prompt: 'Найди ошибки в открытом файле.' }, { label: 'Что улучшить?', prompt: 'Что улучшить в открытом коде?' }] } : null;
  function setSide(open, panel) {
    if (panel) C.side = panel;
    if (W.isPhone()) C.sideOpen = open;
    else if (panel) C.sideOpen = true;
    if (ui && ui.side) { ui.side.classList.toggle('open', C.sideOpen); paintSide(); }
  }
  function paintSide() {
    if (!ui || !ui.side) return;
    const seg = h('div.c-seg', { role: 'tablist' }, [['tree', 'folder', 'Файлы'], ['search', 'search', 'Поиск'], ['git', 'git', 'Git']].map(([k, ic, t]) =>
      h('button' + (C.side === k ? '.on' : ''), { type: 'button', role: 'tab', 'aria-selected': String(C.side === k), title: t, onclick: () => { C.side = k; paintSide(); if (k === 'git') loadGit(); } }, icon(ic), h('span', t),
        k === 'git' && C.git && C.git.files && C.git.files.length ? h('i.c-badge', C.git.files.length) : null)));
    let body;
    if (C.side === 'tree') {
      body = h('div.c-pane',
        h('div.c-ptools', h('span.muted.ellipsis', srcName(C.project.src) + ' · ' + C.project.path),
          h('button.icon-btn.sm', { type: 'button', title: 'Новый файл', 'aria-label': 'Новый файл', onclick: () => createSheet('', false) }, icon('file')),
          h('button.icon-btn.sm', { type: 'button', title: 'Новая папка', 'aria-label': 'Новая папка', onclick: () => createSheet('', true) }, icon('folder')),
          h('button.icon-btn.sm', { type: 'button', title: 'Обновить', 'aria-label': 'Обновить', onclick: refreshTree }, icon('refresh'))),
        treeView());
    } else if (C.side === 'search') body = h('div.c-pane', searchView());
    else body = h('div.c-pane', gitView());
    const st = ui.side.querySelector('.c-pane');
    const keep = st ? st.scrollTop : 0;
    put(ui.side, seg, body);
    if (C.side !== 'search') body.scrollTop = keep;
  }
  function paintTabs() {
    if (!ui || !ui.tabs) return;
    put(ui.tabs, ...C.tabs.map((t, i) => h('div.c-tab' + (t === C.active ? '.on' : '') + (t.kind === 'diff' ? '.diff' : ''), { role: 'tab', 'aria-selected': String(t === C.active), title: (t.rel || t.name) + (i < 9 ? ' · Alt+Shift+' + (i + 1) : ''), onclick: () => activate(t),
      onauxclick: (e) => { if (e.button === 1) closeTab(t); } },
    t.kind === 'diff' ? icon('layers', 'c-ic-sm') : h('span.c-fic.sm.lang-' + t.lang, extBadge(t.name)), h('span.ellipsis', t.name),
    h('button.c-x' + (t.dirty ? '.dirty' : ''), { type: 'button', 'aria-label': 'Закрыть', onclick: (e) => { e.stopPropagation(); closeTab(t); } }, icon('x')))));
    const on = ui.tabs.querySelector('.on');
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (C.side === 'tree') { ui.side.querySelectorAll('.c-node.on').forEach((n) => n.classList.remove('on')); }
  }
  function paintStage() {
    if (!ui || !ui.stage) return;
    put(ui.stage, ...C.tabs.map((t) => { t.el.hidden = t !== C.active; return t.el; }));
    if (!C.active) ui.stage.append(h('div.c-welcome', h('div.tile-ic', icon('code')), h('h3', C.project.name),
      h('p.muted', 'Открой файл слева или найди его по имени.'),
      h('div.c-hk', [[MOD + 'P', 'перейти к файлу'], [MOD + 'Shift+F', 'поиск по проекту'], [MOD + 'S', 'сохранить'], [MOD + 'F / ' + MOD + 'H', 'найти / заменить'], [MOD + '/', 'закомментировать'], ['Alt+↑↓', 'двигать строки'], [MOD + 'G', 'к строке'], [MOD + 'Space', 'подсказки']].map(([k, t]) => h('div', h('kbd', k), h('span', t)))),
      h('button.btn.sm', { type: 'button', onclick: quickOpen }, icon('search'), 'Перейти к файлу')));
    if (C.side === 'tree') paintSide();
  }
  function paintStatus() {
    if (!ui || !ui.status) return;
    const t = C.active;
    const G = C.git && C.git.repo ? C.git : null;
    const parts = [];
    if (G) parts.push(h('button.c-sb', { type: 'button', onclick: () => setSide(true, 'git') }, icon('git', 'c-ic-sm'), G.branch + (G.files.length ? ' · ' + G.files.length : '')));
    if (C.run && C.project.src === 'local') {
      const n = C.run.running();
      parts.push(h('button.c-sb' + (n ? '.c-busy' : ''), { type: 'button', title: 'Панель «Вывод» (' + MOD + '`)', onclick: () => C.run.openPanel(!C.run.isOpen()) }, icon(n ? 'play' : 'terminal', 'c-ic-sm'), n ? 'идёт ' + n : 'Вывод'));
    }
    if (C.lsp) {
      const L = C.lsp, pr = L.problems();
      const st = L.state === 'ready' ? (L.status && /import|build|init|search/i.test(L.status) ? 'Java · ' + L.status.slice(0, 40) : 'Java') : L.state === 'starting' ? 'Java · запускаю…' : L.state === 'error' ? 'Java · недоступно' : 'Java · нет связи';
      parts.push(h('button.c-sb.c-lsp.' + L.state, { type: 'button', title: L.state === 'error' ? L.status : 'Языковой сервер Java (Eclipse JDT LS). Нажми, чтобы перезапустить', onclick: async () => { if (L.state !== 'ready' || await W.confirm('Перезапустить языковой сервер Java?', 'Подсказки пропадут на минуту, пока он заново прочитает проект.', 'Перезапустить')) L.restart(); } }, h('i.c-ldot'), st));
      if (pr.e || pr.w) parts.push(h('button.c-sb', { type: 'button', title: 'К следующей проблеме (F8)', onclick: () => { const e2 = ed(); if (e2) { e2.focus(); e2.nextDiag(1); } } }, pr.e ? h('span.c-perr', '⨯ ' + pr.e) : null, pr.w ? h('span.c-pwarn', '⚠ ' + pr.w) : null));
    }
    if (t && t.ymlCount) parts.push(h('button.c-sb', { type: 'button', onclick: () => t.ed.nextDiag(1) }, h('span.c-perr', '⨯ ' + t.ymlCount + ' в plugin.yml')));
    if (t && t.kind === 'file') {
      const sel = h('select.c-lang', { 'aria-label': 'Язык подсветки', onchange: (e) => { t.lang = e.target.value; t.ed.setLang(t.lang); paintTabs(); } },
        Object.entries(W.hl.names).map(([k, n]) => h('option', { value: k, selected: k === t.lang }, n)));
      const c = t.cur || { line: 1, col: 1, sel: 0, lines: t.ed.lines.length };
      if (t.lang === 'java' && C.run && C.run.info() && C.run.info().minecraft) parts.push(h('button.c-sb', { type: 'button', title: 'Шаблоны кода Bukkit/Velocity', onclick: (e) => W.mcSnippets(e.currentTarget, t.ed, /velocity/.test(t.ed.value)) }, icon('cube', 'c-ic-sm'), 'Шаблоны'));
      parts.push(h('span.c-grow'), t.dirty ? h('span.c-dirty', '● не сохранено') : h('span.muted.hide-phone', 'сохранено'),
        h('button.c-sb', { type: 'button', title: 'Перейти к строке (' + MOD + 'G)', onclick: () => t.ed.askLine() }, 'Стр ' + c.line + ', кол ' + c.col + (c.sel ? ' (' + c.sel + ')' : '')),
        h('span.muted.hide-phone', (W.hl.conf(t.lang).tabs ? 'Tab' : (W.hl.conf(t.lang).indent || 2) + ' пробела') + ' · ' + (t.crlf ? 'CRLF' : 'LF')), sel);
    } else parts.push(h('span.c-grow'));
    put(ui.status, ...parts);
  }
  /** панель клавиш для телефона */
  const KEYS = [['Tab', () => ed() && ed().onKey(new KeyboardEvent('keydown', { key: 'Tab' }))], ['{', '{'], ['}', '}'], ['(', '('], [')', ')'], ['[', '['], [']', ']'], ['<', '<'], ['>', '>'], ['=', '='], [';', ';'], [':', ':'], ['"', '"'], ["'", "'"], ['/', '/'], ['$', '$'], ['_', '_'],
    ['↶', () => ed() && ed().exec('undo')], ['↷', () => ed() && ed().exec('redo')], ['🔍', () => ed() && ed().openFind(false)]];
  const ed = () => (C.active && C.active.ed) || null;
  function paintKeys() {
    if (!ui || !ui.keys) return;
    put(ui.keys, ...KEYS.map(([label, act]) => h('button', { type: 'button', tabindex: '-1', onpointerdown: (e) => e.preventDefault(),
      onclick: () => { const e2 = ed(); if (!e2) return; if (typeof act === 'function') act(); else { e2.focus(); if (!e2.typedChar(act)) e2.insert(act); } } }, label)));
  }
  function projectMenu(anchor) {
    W.menu(anchor, [
      { icon: 'search', label: 'Перейти к файлу (' + MOD + 'P)', onClick: quickOpen },
      { icon: 'folder', label: 'Открыть в «Файлах»', onClick: () => W.go('#/m/files/browse?path=' + enc(C.project.path) + (C.project.src !== 'local' ? '&src=' + enc(C.project.src) : '')) },
      C.project.src === 'local' ? { icon: 'git', label: 'Автор коммитов…', onClick: identitySheet } : null,
      '-',
      C.project.src === 'local' ? { icon: 'zap', label: 'Свои команды запуска…', onClick: () => C.run.customSheet() } : null,
      C.project.src === 'local' ? { icon: 'package', label: 'Собранные файлы (jar)…', onClick: () => C.run.artifactsSheet() } : null,
      { icon: 'download', label: 'Скачать проект (zip)', onClick: () => C.run.downloadZip() },
      { icon: 'upload', label: 'Загрузить файлы или zip…', onClick: () => C.run.upload('', refreshTree) },
      '-',
      { icon: 'layers', label: 'Другой проект…', onClick: closeProject },
    ]);
  }

  /* ---------- стартовый экран: проекты ---------- */
  function homeView() {
    const box = h('div.c-home');
    const listEl = h('div.c-projects', h('div.c-empty', h('span.spin')));
    box.append(h('div.page-head', h('div', h('h1', 'Код'), h('p.muted', 'Редактор прямо в браузере: подсветка ~25 языков, подсказки (для Java — как в IDE), поиск по проекту, Git, сборка и запуск. Файлы — на этом сервере или на любом SFTP.'))),
      h('div.c-actions',
        h('button.btn.primary', { type: 'button', onclick: () => folderPicker() }, icon('folder'), 'Открыть папку'),
        h('button.btn', { type: 'button', onclick: () => cloneSheet() }, icon('git'), 'Клонировать репозиторий'),
        h('button.btn', { type: 'button', onclick: () => W.mcWizard(async (r) => { await openProject('local', r.path); if (C.project) { const rel = r.main.slice(r.path.length + 1); const parts = rel.split('/'); for (let i = 1; i < parts.length; i++) C.open.add(parts.slice(0, i).join('/')); for (const d of [...C.open]) { try { await loadDir(d); } catch { /* */ } } paintSide(); openFile(rel); } }) }, icon('cube'), 'Новый плагин Minecraft')),
      h('h3.c-sub', 'Недавние проекты'), listEl);
    api.get('code/projects').then(({ projects }) => {
      if (!projects.length) return put(listEl, h('div.c-empty', 'Пока пусто. Открой папку из хранилища или с SFTP-сервера — она появится здесь.'));
      put(listEl, ...projects.map((p) => h('div.c-pcard.glass', { role: 'button', tabindex: '0', onclick: () => openProject(p.src, p.path, p.name), onkeydown: (e) => { if (e.key === 'Enter') openProject(p.src, p.path, p.name); } },
        h('div.tile-ic', icon(p.src === 'local' ? 'folder' : 'server')),
        h('div.grow', h('b', p.name), h('span.muted', srcName(p.src) + ' · ' + p.path), h('span.faint', W.ago(p.opened))),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Убрать из списка', title: 'Убрать из списка (файлы не трогаю)', onclick: async (e) => { e.stopPropagation(); await api.del('code/projects?src=' + enc(p.src) + '&path=' + enc(p.path)); paint(); } }, icon('x')))));
    }, (e) => put(listEl, h('div.c-empty', e.message)));
    return box;
  }
  /** выбор папки: источник (этот сервер или SFTP) и навигация по папкам */
  function folderPicker() {
    let src = 'local', path = '/';
    const srcs = h('div.c-srcs');
    const crumbs = h('div.c-crumbs');
    const list = h('div.c-dirs');
    const paintSrcs = () => put(srcs, ...[{ id: 'local', name: 'Этот сервер' }, ...W.hosts.list].map((x) => h('button.chip' + (x.id === src ? '.on' : ''), { type: 'button', onclick: () => { src = x.id; path = '/'; paintSrcs(); load(); } }, icon(x.id === 'local' ? 'disk' : 'server'), x.name)));
    const load = async () => {
      const parts = path.split('/').filter(Boolean);
      put(crumbs, h('button', { type: 'button', onclick: () => { path = '/'; load(); } }, src === 'local' ? 'хранилище' : 'корень'), ...parts.map((p, i) => [h('span', '/'), h('button', { type: 'button', onclick: () => { path = '/' + parts.slice(0, i + 1).join('/'); load(); } }, p)]));
      put(list, h('div.c-empty', h('span.spin')));
      try {
        const r = await call(() => api.get('files/list?path=' + enc(path) + srcQ(src)), src);
        const dirs = r.items.filter((x) => x.dir).sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
        const nFiles = r.items.length - dirs.length;
        put(list, ...dirs.map((d) => h('button.c-dir', { type: 'button', onclick: () => { path = posix.join(path, d.name); load(); } }, icon('folder'), h('span.ellipsis', d.name), icon('right'))),
          !dirs.length ? h('div.c-empty.sm', 'Вложенных папок нет') : null, nFiles ? h('div.faint.c-nf', 'и ' + nFiles + ' ' + W.plural(nFiles, ['файл', 'файла', 'файлов'])) : null);
      } catch (e) { put(list, h('div.c-empty', e.message)); }
    };
    paintSrcs(); load();
    W.sheet({ title: 'Открыть папку как проект', wide: true, body: [srcs, crumbs, list],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Открыть эту папку', kind: 'primary', icon: 'check', onClick: (close) => { close(); openProject(src, path); } }] });
  }

  W.codeCommands = () => [
    ...(C.project ? [{ group: 'Код', icon: 'search', label: 'Код: перейти к файлу', run: () => { W.go('#/m/code'); setTimeout(quickOpen, 80); } }] : []),
    ...C.tabs.filter((t) => t.kind === 'file').map((t) => ({ group: 'Код', icon: 'code', label: 'Файл: ' + t.rel, run: () => { W.go('#/m/code'); setTimeout(() => activate(t), 60); } })),
  ];
})();
