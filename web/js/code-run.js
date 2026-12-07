/* Workspace — сборка и запуск в «Коде»: задачи проекта (Maven, Gradle, Python, Node…), панель «Вывод» с настоящим
 * терминалом на каждую задачу, артефакты (jar) со скачиванием, свои команды, загрузка/выгрузка проекта.
 *   const run = W.codeRunner(ctx)  // ctx: {project(), saveAll(), activeRel(), openFile(rel, at), onChange()} */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  const enc = encodeURIComponent;
  const te = new TextEncoder();
  const GROUPS = { custom: 'Свои команды', build: 'Сборка', run: 'Запуск', test: 'Тесты' };
  const RUNNABLE = /\.(py|js|mjs|cjs|ts|mts|sh|bash|java|rb|php|lua|pl|go|jar)$/i;

  const took = (sec) => (sec < 60 ? sec.toFixed(sec < 10 ? 1 : 0).replace('.', ',') + ' с' : W.duration(sec));

  W.codeRunner = function (ctx) {
    const S = { info: null, views: new Map(), active: null, open: false, h: +localStorage.getItem('ws:outH') || 260 };
    let panelEl = null, bodyEl = null, headEl = null;
    const P = () => ctx.project();
    const local = () => P() && P().src === 'local';

    /* ---------- задачи ---------- */
    async function load(force) {
      if (!local()) return null;
      if (S.info && !force) return S.info;
      try { S.info = await api.get('code/tasks?path=' + enc(P().path)); } catch (e) { W.toast(e.message, 'bad'); return null; }
      for (const j of S.info.jobs) if (!S.views.has(j.id)) attachView(j, false);
      ctx.onChange();
      paint();
      return S.info;
    }
    const mainTask = () => S.info && (S.info.tasks.find((t) => t.main) || null);

    /** главная кнопка ▶: текущий файл, если его можно запустить и он не часть сборки, иначе главная задача */
    async function runMain() {
      if (!local()) return W.toast('Запуск работает для проектов на этом сервере', 'bad');
      await load();
      const rel = ctx.activeRel();
      const m = mainTask();
      if (fileFirst(rel)) return runFile(rel);
      if (m) return start({ task: m.id });
      customSheet(true);
    }
    /** ▶ запускает текущий файл, если он запускаемый и не часть сборки Maven/Gradle (там ▶ — главная задача) */
    function fileFirst(rel) {
      if (!rel || !RUNNABLE.test(rel)) return false;
      const k = S.info ? S.info.kinds : [];
      return !(/\.(java|kt)$/.test(rel) && (k.includes('maven') || k.includes('gradle')));
    }
    function mainLabel() {
      const rel = ctx.activeRel();
      if (fileFirst(rel)) return 'Запустить ' + rel.split('/').pop();
      const m = mainTask();
      return m ? m.name : 'Запустить…';
    }
    const runFile = (rel) => start({ file: ctx.fullPath(rel) });
    const runTask = (id) => start({ task: id });

    async function start(body) {
      await ctx.saveAll();
      openPanel(true);
      // окно вывода готовим заранее, чтобы задача стартовала под его размер
      const tmp = makeView({ id: null, name: '…', running: true });
      try {
        const r = await api.post('code/run', { path: P().path, ...body, cols: tmp.emu.cols, rows: tmp.emu.rows });
        dropView(tmp);
        const v = attachView({ id: r.id, running: true, name: '' }, true);
        activate(v);
      } catch (e) {
        dropView(tmp);
        if (e.code === 'running' && e.data && S.views.has(e.data.id)) { activate(S.views.get(e.data.id)); W.toast('Уже запущено — вот его вывод'); return; }
        W.toast(e.message, 'bad');
      }
    }

    /* ---------- окна вывода ---------- */
    function makeView(job) {
      const el = h('div.cr-term');
      const v = { job, el, ws: null, status: job.running ? 'live' : 'done' };
      if (bodyEl) bodyEl.append(el);
      v.emu = new W.TermEmu(el, { fontSize: W.isPhone() ? 11.5 : 12.5, onData: (s) => { if (v.ws && v.ws.readyState === 1 && v.job.running) v.ws.send(te.encode(s)); } });
      v.emu.fit();
      el.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey || e.detail === 2) openLink(e); });
      return v;
    }
    function dropView(v) { if (v.ws) { v.closing = true; v.ws.close(); } v.emu.dispose(); v.el.remove(); }
    function attachView(job, focus) {
      const v = makeView(job);
      S.views.set(job.id, v);
      connect(v);
      if (focus || !S.active) S.active = v;
      paint();
      return v;
    }
    function connect(v) {
      const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/code/job?id=' + enc(v.job.id));
      ws.binaryType = 'arraybuffer';
      v.ws = ws; v.got = false;
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') { v.emu.write(new Uint8Array(e.data)); return; }
        const m = JSON.parse(e.data);
        if (m.t === 'ready') {
          if (v.got) return;
          v.got = true;
          v.emu.fullReset();
          v.job = { ...v.job, ...m.job };
          v.status = m.job.running ? 'live' : 'done';
          paint();
        } else if (m.t === 'exit') {
          const was = v.job.running;
          v.job.running = false; v.job.code = m.code; v.status = 'done';
          if (was) {
            v.emu.write('\r\n\x1b[2m— ' + (m.code === 0 ? '\x1b[32mготово' : m.signal ? 'остановлено' : '\x1b[31mошибка, код ' + m.code) + '\x1b[0;2m · ' + took((Date.now() - (v.job.started || Date.now())) / 1000) + ' —\x1b[0m\r\n');
            finished(v, m);
          }
          paint();
        } else if (m.t === 'error' && m.code === 'gone') { v.status = 'gone'; paint(); }
      };
      ws.onclose = () => {
        if (v.ws !== ws || v.closing) return;
        v.ws = null;
        if (v.status === 'live') { v.status = 'lost'; paint(); setTimeout(() => { if (!v.closing && S.views.get(v.job.id) === v) connect(v); }, 2000); }
      };
    }
    async function finished(v, m) {
      ctx.onChange();
      if (m.code === 0 && /^task:(mvn|gradle)/.test(v.job.key || '')) {
        try { const { artifacts } = await api.get('code/artifacts?path=' + enc(P().path)); v.arts = artifacts.filter((a) => a.mtime >= (v.job.started || 0) - 2000); } catch { /* */ }
        if (v.arts && v.arts.length) W.toast('Собрано: ' + v.arts.map((a) => a.name).join(', '), 'ok');
        paint();
      } else if (m.code !== 0 && !m.signal && !S.open) W.toast('«' + v.job.name + '» — ошибка (код ' + m.code + ')', 'bad');
    }
    function activate(v) { S.active = v; openPanel(true); paint(); requestAnimationFrame(() => { v.emu.fit(); if (v.job.running && !W.isPhone()) v.emu.focus(); }); }
    async function closeView(v) {
      if (v.job.running) {
        if (!(await W.confirm('Остановить «' + v.job.name + '»?', 'Задача ещё идёт.', 'Остановить', true))) return;
        try { await api.post('code/jobs/' + v.job.id + '/stop', { force: true }); } catch { /* */ }
      }
      dropView(v);
      S.views.delete(v.job.id);
      api.del('code/jobs/' + v.job.id).catch(() => {});
      if (S.active === v) S.active = [...S.views.values()].pop() || null;
      paint();
    }
    const stop = (v, force) => api.post('code/jobs/' + v.job.id + '/stop', { force: !!force }).catch((e) => W.toast(e.message, 'bad'));
    function rerun(v) {
      const k = v.job.key || '';
      if (k.startsWith('task:')) return runTask(k.slice(5));
      if (k.startsWith('file:')) return start({ file: k.slice(5) });
      if (k.startsWith('cmd:')) return start({ cmd: (v.job.argv || '').replace(/^bash -c /, '') });
    }
    /** путь:строка в выводе (javac, Maven, Python, Node) — открыть в редакторе */
    function openLink(e) {
      const row = e.target.closest('.t-rows > div');
      if (!row || !S.info) return;
      const t = row.textContent;
      const re = /(?:File "([^"]+)", line (\d+))|((?:\/|[\w.-]+\/)[^\s:"'()[\]]+\.\w+)(?::\[?(\d+)(?:[,:](\d+))?)?/g;
      let m, best = null;
      while ((m = re.exec(t))) best = m;
      if (!best) return;
      const file = best[1] || best[3], line = +(best[2] || best[4] || 1), col = +(best[5] || 1);
      const root = S.info.root.replace(/\/$/, '');
      let rel = file.startsWith(root + '/') ? file.slice(root.length + 1) : !file.startsWith('/') ? file : null;
      if (rel == null) return;
      rel = rel.replace(/^\.\//, '');
      ctx.openFile(rel, { line, col: Math.max(0, col - 1) });
    }

    /* ---------- панель ---------- */
    function openPanel(on) { S.open = on; if (panelEl) { panelEl.hidden = !on; paint(); } ctx.onChange(); }
    function panel() {
      panelEl = h('div.cr-panel', { hidden: !S.open });
      panelEl.style.setProperty('--cr-h', S.h + 'px');
      const grip = h('div.cr-grip', { title: 'Потяни, чтобы изменить высоту' });
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault(); grip.setPointerCapture(e.pointerId);
        const y0 = e.clientY, h0 = panelEl.offsetHeight;
        const mv = (ev) => { S.h = Math.max(120, Math.min(innerHeight * 0.8, h0 + y0 - ev.clientY)); panelEl.style.setProperty('--cr-h', S.h + 'px'); };
        const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); localStorage.setItem('ws:outH', Math.round(S.h)); if (S.active) S.active.emu.fit(); };
        grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up);
      });
      headEl = h('div.cr-head');
      bodyEl = h('div.cr-body');
      for (const v of S.views.values()) bodyEl.append(v.el);
      panelEl.append(grip, headEl, bodyEl);
      paint();
      return panelEl;
    }
    const dot = (v) => h('i.cr-dot.' + (v.status === 'live' ? 'run' : v.status === 'lost' ? 'lost' : v.job.code === 0 ? 'ok' : v.job.code == null ? 'idle' : 'bad'));
    function paint() {
      if (!headEl) return;
      const views = [...S.views.values()];
      const a = S.active;
      W.append(W.clear(headEl),
        h('div.cr-tabs', views.length ? views.map((v) => h('div.cr-tab' + (v === a ? '.on' : ''), { role: 'tab', title: v.job.argv || '', onclick: () => activate(v), onauxclick: (e) => { if (e.button === 1) closeView(v); } },
          dot(v), h('span.ellipsis', v.job.name || '…'), h('button.c-x', { type: 'button', 'aria-label': 'Закрыть', onclick: (e) => { e.stopPropagation(); closeView(v); } }, icon('x'))))
          : h('span.muted.cr-none', 'Вывод · запусти задачу кнопкой ▶')),
        a && a.arts && a.arts.length ? a.arts.map((x) => h('a.chip.cr-art', { href: '/api/files/raw?path=' + enc(x.path) + '&dl=1', download: x.name, title: 'Скачать ' + x.name + ' · ' + W.bytes(x.size) }, icon('download'), x.name)) : null,
        a && a.job.running ? [h('button.icon-btn.sm', { type: 'button', title: 'Остановить (Ctrl+C)', 'aria-label': 'Остановить', onclick: () => stop(a) }, icon('stop')),
          h('button.icon-btn.sm', { type: 'button', title: 'Убить процесс', 'aria-label': 'Убить процесс', onclick: () => stop(a, true) }, icon('x'))] : null,
        a && !a.job.running && a.job.key ? h('button.icon-btn.sm', { type: 'button', title: 'Запустить снова', 'aria-label': 'Запустить снова', onclick: () => rerun(a) }, icon('refresh')) : null,
        h('button.icon-btn.sm', { type: 'button', title: 'Свернуть панель', 'aria-label': 'Свернуть панель', onclick: () => openPanel(false) }, icon('down')));
      for (const v of views) v.el.hidden = v !== a;
    }

    /* ---------- меню задач ---------- */
    async function menu(anchor) {
      const info = await load(true);
      if (!info) return;
      const rel = ctx.activeRel();
      const items = [];
      if (rel && RUNNABLE.test(rel)) items.push({ icon: 'play', label: 'Запустить ' + rel.split('/').pop(), onClick: () => runFile(rel) });
      for (const g of Object.keys(GROUPS)) {
        const ts = info.tasks.filter((t) => t.group === g);
        if (!ts.length) continue;
        if (items.length) items.push('-');
        for (const t of ts) items.push({ icon: g === 'build' ? 'package' : g === 'test' ? 'check' : g === 'custom' ? 'terminal' : 'play', label: t.name, onClick: () => runTask(t.id) });
      }
      if (items.length) items.push('-');
      items.push({ icon: 'terminal', label: 'Выполнить команду…', onClick: () => cmdSheet() });
      items.push({ icon: 'edit', label: 'Свои команды…', onClick: () => customSheet() });
      if (info.kinds.some((k) => k === 'maven' || k === 'gradle')) items.push({ icon: 'package', label: 'Артефакты (jar)…', onClick: artifactsSheet });
      if (!S.open) items.push({ icon: 'layers', label: 'Показать вывод', onClick: () => openPanel(true) });
      W.menu(anchor, items);
    }
    function cmdSheet() {
      const inp = h('input.input.mono', { placeholder: 'например: mvn -q dependency:tree   или   python3 -m pip list', autocomplete: 'off', spellcheck: 'false' });
      const go = (close) => { const c = inp.value.trim(); if (!c) return; close(); start({ cmd: c }); };
      const sh = W.sheet({ title: 'Выполнить в папке проекта', body: [inp, h('p.faint', 'Запустится в терминале панели «Вывод» от пользователя раннера; .venv проекта подключается сам.')],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Выполнить', kind: 'primary', icon: 'play', onClick: go }] });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(sh.close); });
    }
    function customSheet(empty) {
      const list = (S.info ? S.info.custom : []).map((x) => ({ ...x }));
      const box = h('div.cr-custom');
      const row = (x) => h('div.cr-crow',
        h('input.input', { value: x.name, placeholder: 'Название', oninput: (e) => { x.name = e.target.value; } }),
        h('input.input.mono', { value: x.cmd, placeholder: 'Команда', spellcheck: 'false', oninput: (e) => { x.cmd = e.target.value; } }),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить', onclick: () => { list.splice(list.indexOf(x), 1); draw(); } }, icon('trash')));
      const draw = () => W.append(W.clear(box), ...list.map(row), h('button.btn.sm.ghost', { type: 'button', onclick: () => { list.push({ name: '', cmd: '' }); draw(); } }, icon('plus'), 'Добавить команду'));
      if (!list.length) list.push({ name: '', cmd: '' });
      draw();
      W.sheet({ title: 'Свои команды проекта', wide: true,
        body: [empty ? h('p.muted', 'Не нашёл, как запускать этот проект. Добавь свою команду — она появится в меню ▶.') : null, box,
          h('p.faint', 'Команды выполняются через bash в папке проекта. Примеры: «java -jar target/app.jar», «python3 bot.py --debug», «./start.sh».')],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => {
          try { await api.put('code/tasks', { path: P().path, custom: list }); close(); await load(true); W.toast('Сохранено', 'ok'); } catch (e) { W.toast(e.message, 'bad'); }
        } }] });
    }
    async function artifactsSheet() {
      let arts = [];
      try { arts = (await api.get('code/artifacts?path=' + enc(P().path))).artifacts; } catch (e) { return W.toast(e.message, 'bad'); }
      const m = mainTask();
      W.sheet({ title: 'Собранные файлы', body: arts.length ? h('div.cr-arts', arts.map((a) => h('div.cr-arow',
        h('div.tile-ic', icon('package')), h('div.grow', h('b.ellipsis', a.name), h('span.faint', W.bytes(a.size) + ' · ' + W.ago(a.mtime) + ' · ' + a.path.slice(P().path.length + 1))),
        S.info && S.info.minecraft && W.srvDeployMenu ? h('button.btn.sm', { type: 'button', title: 'Положить в plugins/ сервера Minecraft', onclick: (e) => W.srvDeployMenu(e.currentTarget, a.path) }, icon('server'), h('span.hide-phone', 'В сервер')) : null,
        h('a.btn.sm', { href: '/api/files/raw?path=' + enc(a.path) + '&dl=1', download: a.name }, icon('download'), h('span.hide-phone', 'Скачать')))))
        : h('p.muted', 'Пока ничего не собрано.'),
      actions: [{ label: 'Закрыть', kind: 'ghost' }, m ? { label: m.name, icon: 'play', kind: 'primary', onClick: (close) => { close(); runTask(m.id); } } : null].filter(Boolean) });
    }

    /* ---------- проект целиком: скачать zip, загрузить файлы или zip ---------- */
    function downloadZip() { location.href = '/api/files/zip?p=' + enc(P().path) + (P().src !== 'local' ? '&src=' + enc(P().src) : ''); }
    function upload(dirRel, onDone) {
      const inp = h('input', { type: 'file', multiple: true });
      inp.onchange = async () => {
        const files = [...inp.files];
        if (!files.length) return;
        const dir = ctx.fullPath(dirRel || '');
        const zips = files.filter((f) => /\.zip$/i.test(f.name));
        let unzip = false;
        if (zips.length && local()) unzip = await W.confirm('Распаковать архив?', zips.map((z) => z.name).join(', ') + ' — распаковать в «' + (dirRel || P().name) + '» (zip потом удалю)?', 'Распаковать');
        W.toast('Загружаю ' + files.length + ' ' + W.plural(files.length, ['файл', 'файла', 'файлов']) + '…');
        for (const f of files) {
          try {
            const r = await fetch('/api/files/upload?path=' + enc(dir) + '&name=' + enc(f.name) + (P().src !== 'local' ? '&src=' + enc(P().src) : ''), { method: 'PUT', headers: { 'x-ws': '1' }, body: f });
            const j = await r.json();
            if (!r.ok) throw new Error(j.error || 'Ошибка ' + r.status);
            if (unzip && /\.zip$/i.test(f.name)) {
              await api.post('code/unzip', { zip: j.path, dest: dir });
              await api.post('files/delete', { paths: [j.path] }).catch(() => {});
            }
          } catch (e) { W.toast(f.name + ': ' + e.message, 'bad'); }
        }
        W.toast('Готово', 'ok');
        S.info = null;
        if (onDone) onDone();
      };
      inp.click();
    }

    function reset() { for (const v of S.views.values()) dropView(v); S.views.clear(); S.active = null; S.info = null; panelEl = headEl = bodyEl = null; }
    const running = () => [...S.views.values()].filter((v) => v.job.running).length;
    return { load, runMain, mainLabel, runFile, runTask, menu, panel, openPanel, isOpen: () => S.open, info: () => S.info, artifactsSheet, customSheet, downloadZip, upload, reset, running, fit: () => S.active && S.active.emu.fit() };
  };
})();
