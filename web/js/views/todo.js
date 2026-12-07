// Задачи: «Сегодня», «Предстоящие», «Входящие», проекты; список и канбан-доска (сделать · в работе · готово).
// Быстрый ввод понимает русский («завтра в 18:00 !1 #дом @Проект», «по будням», «25 декабря») — сервер разбирает,
// под полем видно, что распознано. Карточка: чек-лист, описание в markdown со ссылками [[заметка]], повтор, напоминание.
(function () {
  const { h, icon, api } = W;
  const STATUS = [['todo', 'Сделать'], ['doing', 'В работе'], ['done', 'Готово']];
  const PRI = [['0', 'Нет'], ['1', 'Низкий'], ['2', 'Средний'], ['3', 'Высокий']];
  const REPEAT = [['', 'Не повторять'], ['daily', 'Каждый день'], ['weekdays', 'По будням'], ['weekly', 'Каждую неделю'], ['monthly', 'Каждый месяц'], ['yearly', 'Каждый год']];
  const REPEAT_SHORT = { daily: 'каждый день', weekdays: 'по будням', weekly: 'каждую неделю', monthly: 'каждый месяц', yearly: 'каждый год' };
  const COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#64748b'];
  const MODE_KEY = 'ws:tasksMode';

  /* ---------- даты: «сегодня» берём у сервера (его часовой пояс) ---------- */
  const D = (s) => new Date(s + 'T12:00:00Z');
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
  function human(day, today) {
    if (!day) return '';
    if (day === today) return 'Сегодня';
    if (day === addDays(today, 1)) return 'Завтра';
    if (day === addDays(today, -1)) return 'Вчера';
    const d = D(day), near = day > today && day < addDays(today, 7);
    return d.toLocaleDateString('ru-RU', near ? { timeZone: 'UTC', weekday: 'long' } : { timeZone: 'UTC', day: 'numeric', month: 'short', ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) }).replace(/^./, (c) => c.toUpperCase());
  }
  const longDay = (day) => D(day).toLocaleDateString('ru-RU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

  /** кэш для Ctrl+K */
  const C = { open: [] };

  W.modViews.tasks = function (sub) {
    const page = h('div.page.td-page');
    const S = {
      data: null, view: 'today', project: null, tag: null, q: '',
      mode: localStorage.getItem(MODE_KEY) || 'list', older: null,
    };
    {
      const m = /^(today|upcoming|inbox|all|done)$|^p(\d+)$|^t:(.+)$/.exec(decodeURIComponent(sub || ''));
      if (m) { if (m[1]) S.view = m[1]; else if (m[2]) { S.view = 'project'; S.project = +m[2]; } else { S.view = 'tag'; S.tag = m[3]; } }
    }
    const side = h('aside.td-side'), main = h('section.td-main');
    page.append(h('div.td-shell', side, main));
    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    const today = () => (S.data ? S.data.today : iso(new Date()));
    const projectOf = (id) => S.data && S.data.projects.find((p) => p.id === id);
    const tasks = () => (S.data ? S.data.tasks : []);
    const open = () => tasks().filter((t) => t.status !== 'done');
    const setHash = () => {
      const v = S.view === 'project' ? 'p' + S.project : S.view === 'tag' ? 't:' + encodeURIComponent(S.tag) : S.view;
      const hash = '#/m/tasks' + (v === 'today' ? '' : '/' + v);
      // адрес меняем, только если эта вкладка сейчас открыта (фоновая догрузка не должна уводить адрес)
      if (location.hash !== hash && /^#\/m\/tasks(\/|\?|$)/.test(location.hash || '')) history.replaceState(null, '', hash);
      const t = W.tabs && W.tabs.list().find((x) => x.key === 'm:tasks');
      if (t) t.hash = hash;
    };

    /* ---------- загрузка ---------- */
    async function load() {
      try { S.data = await api.get('tasks'); } catch (e) { W.toast(e.message, 'bad'); return; }
      C.open = open();
      if (S.view === 'project' && !projectOf(S.project)) S.view = 'today';
      render();
    }
    /** правка одной задачи на месте — без полной перезагрузки */
    function put(t) {
      const list = S.data.tasks, i = list.findIndex((x) => x.id === t.id);
      if (i >= 0) list[i] = t; else list.unshift(t);
      C.open = open();
    }
    function render() { renderSide(); renderMain(); if (W.paintWorkspaceTabs && W.isActivePane(page)) W.paintWorkspaceTabs(); }
    function setView(v, extra = {}) {
      S.view = v; S.project = extra.project ?? null; S.tag = extra.tag ?? null; S.q = ''; S.older = null;
      setHash(); render();
      if (W.isPhone()) W.closeSheets();
    }

    /* ---------- слева: виды, проекты, теги ---------- */
    function counts() {
      const t = today(), o = open();
      return {
        today: o.filter((x) => x.due && x.due <= t).length,
        overdue: o.filter((x) => x.due && x.due < t).length,
        upcoming: o.filter((x) => x.due && x.due > t && x.due <= addDays(t, 7)).length,
        inbox: o.filter((x) => !x.project).length,
        all: o.length,
      };
    }
    function sideContent() {
      const c = counts(), o = open();
      const item = (on, ic, label, count, onclick, opts = {}) => h('button.wm-f.td-f' + (on ? '.on' : ''), { type: 'button', onclick, ...opts.attrs },
        opts.dot ? h('i.td-dot', { style: { background: opts.dot } }) : icon(ic), h('span', label), count ? (opts.hot ? h('b', String(count)) : h('i', String(count))) : null, opts.more || null);
      const projects = (S.data ? S.data.projects : []).filter((p) => !p.archived);
      const archived = (S.data ? S.data.projects : []).filter((p) => p.archived);
      const tags = new Map();
      for (const t of o) for (const g of t.tags) tags.set(g, (tags.get(g) || 0) + 1);
      return [
        h('button.btn.primary.td-newbtn', { type: 'button', onclick: () => { if (W.isPhone()) W.closeSheets(); focusQuick(); } }, icon('plus'), 'Задача'),
        h('nav.wm-folders',
          item(S.view === 'today', 'clock', 'Сегодня', c.today, () => setView('today'), { hot: c.overdue > 0 }),
          item(S.view === 'upcoming', 'tasks', 'Предстоящие', c.upcoming, () => setView('upcoming')),
          item(S.view === 'inbox', 'mail', 'Входящие', c.inbox, () => setView('inbox')),
          item(S.view === 'all', 'layers', 'Все задачи', c.all, () => setView('all')),
          item(S.view === 'done', 'check', 'Выполненные', 0, () => setView('done'))),
        h('div.nt-sec', h('span', 'Проекты'), h('button.icon-btn.xs', { type: 'button', 'aria-label': 'Новый проект', title: 'Новый проект', onclick: () => projectSheet() }, icon('plus'))),
        h('nav.wm-folders.td-projects', ...projects.map((p) => {
          const more = h('button.icon-btn.xs.nt-fmore', { type: 'button', 'aria-label': 'Проект ' + p.name, onclick: (e) => { e.stopPropagation(); projectMenu(more, p); } }, icon('more'));
          const b = item(S.view === 'project' && S.project === p.id, null, p.name, o.filter((t) => t.project === p.id).length, () => setView('project', { project: p.id }), { dot: p.color, more });
          // перетащить задачу на проект — перенести
          b.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-task')) { e.preventDefault(); b.classList.add('drop'); } });
          b.addEventListener('dragleave', () => b.classList.remove('drop'));
          b.addEventListener('drop', (e) => { e.preventDefault(); b.classList.remove('drop'); patch(+e.dataTransfer.getData('text/x-task'), { project: p.id }, 'Перенесено в «' + p.name + '»'); });
          return b;
        }), !projects.length ? h('p.nt-hint', 'Проектов пока нет — или напиши @Проект в задаче') : null,
        ...archived.map((p) => item(S.view === 'project' && S.project === p.id, 'package', p.name + ' (архив)', 0, () => setView('project', { project: p.id }), { attrs: { class: 'td-arch' } }))),
        tags.size ? h('div.nt-sec', h('span', 'Теги')) : null,
        tags.size ? h('div.nt-tags', [...tags].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([t, n]) => h('button.nt-tag' + (S.view === 'tag' && S.tag === t ? '.on' : ''), { type: 'button', onclick: () => setView('tag', { tag: t }) }, '#' + t, h('i', String(n))))) : null,
        h('div.spacer'),
        h('nav.wm-folders', item(false, 'send', 'Telegram', 0, () => digestSheet())),
      ];
    }
    function renderSide() { side.replaceChildren(...sideContent().filter(Boolean)); }

    function projectSheet(p) {
      const name = h('input.input', { placeholder: 'Например: Работа', maxlength: 60, value: p ? p.name : '' });
      let color = p ? p.color : COLORS[(S.data ? S.data.projects.length : 0) % COLORS.length];
      const sw = h('div.td-colors', COLORS.map((c) => h('button.td-color' + (c === color ? '.on' : ''), { type: 'button', 'aria-label': 'Цвет ' + c, style: { background: c }, onclick: (e) => { color = c; sw.querySelectorAll('.td-color').forEach((x) => x.classList.toggle('on', x === e.currentTarget)); } })));
      const s = W.sheet({ title: p ? 'Проект «' + p.name + '»' : 'Новый проект', body: [h('label.field', h('span', 'Название'), name), h('div.field', h('span', 'Цвет'), sw)],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: p ? 'Сохранить' : 'Создать', kind: 'primary', onClick: async (close) => {
          const r = await act(() => (p ? api.put('tasks/projects/' + p.id, { name: name.value, color }) : api.post('tasks/projects', { name: name.value, color })));
          if (!r) return;
          close(); await load();
          if (!p) setView('project', { project: r.id });
        } }] });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.el.querySelector('.btn.primary').click(); });
    }
    function projectMenu(anchor, p) {
      W.menu(anchor, [
        { icon: 'edit', label: 'Переименовать, цвет', onClick: () => projectSheet(p) },
        { icon: 'package', label: p.archived ? 'Вернуть из архива' : 'В архив', onClick: async () => { if (await act(() => api.put('tasks/projects/' + p.id, { archived: !p.archived }), p.archived ? 'Проект вернулся' : 'Проект в архиве')) load(); } },
        '-',
        { icon: 'trash', label: 'Удалить проект', danger: true, onClick: () => removeProject(p) },
      ]);
    }
    function removeProject(p) {
      const n = tasks().filter((t) => t.project === p.id).length;
      W.sheet({ title: 'Удалить «' + p.name + '»?', body: h('p', n ? 'В проекте ' + n + ' задач(и). Их можно перенести во «Входящие» или удалить вместе с проектом.' : 'Проект пустой.'),
        actions: [{ label: 'Отмена', kind: 'ghost' },
          n ? { label: 'Удалить с задачами', kind: 'danger', onClick: async (close) => { if (await act(() => api.del('tasks/projects/' + p.id + '?tasks=delete'), 'Проект удалён')) { close(); setView('today'); load(); } } } : null,
          { label: n ? 'Задачи — во «Входящие»' : 'Удалить', kind: n ? 'primary' : 'danger', onClick: async (close) => { if (await act(() => api.del('tasks/projects/' + p.id), 'Проект удалён')) { close(); setView('inbox'); load(); } } }].filter(Boolean) });
    }
    function digestSheet() {
      const d = (S.data && S.data.digest) || { on: true, at: '08:30' };
      const on = h('input', { type: 'checkbox', checked: d.on }), at = h('input.input.sm', { type: 'time', value: d.at, style: { width: '120px' } });
      W.sheet({ title: 'Задачи в Telegram', body: [
        S.data && !S.data.telegram ? h('p.td-warn', icon('alert'), 'Telegram-бот ещё не подключён — Настройки → Telegram.') : null,
        h('div.td-set', h('div', h('b', 'Утренний список'), h('span.faint', 'Просроченные и сегодняшние задачи с кнопками «Готово»')), h('label.switch', on, h('i'))),
        h('label.field', h('span', 'Во сколько'), at),
        h('div.td-help',
          h('b', 'Что умеет бот'),
          h('p', h('code', '/task Оплатить интернет в пятницу в 10:00 !1'), ' — новая задача; в срок со временем придёт напоминание с кнопками «Готово», «+15 мин», «+1 час», «Завтра».'),
          h('p', h('code', '/tasks'), ' — задачи на сегодня. Вечером в сводке — сколько сделано и что на завтра.')),
      ].filter(Boolean), actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        const r = await act(() => api.put('tasks/digest', { on: on.checked, at: at.value }), 'Сохранено');
        if (r) { S.data.digest = r; close(); }
      } }] });
    }

    /* ---------- середина: заголовок, быстрый ввод, список или доска ---------- */
    function viewTitle() {
      if (S.view === 'project') { const p = projectOf(S.project); return p ? p.name : 'Проект'; }
      if (S.view === 'tag') return '#' + S.tag;
      return { today: 'Сегодня', upcoming: 'Предстоящие', inbox: 'Входящие', all: 'Все задачи', done: 'Выполненные' }[S.view];
    }
    /** задачи текущего вида (без учёта статуса для доски) */
    function scope() {
      const t = today(), q = S.q.toLowerCase();
      let l = tasks();
      if (S.view === 'done') l = l.filter((x) => x.status === 'done');
      else if (S.mode !== 'board' || S.view === 'today' || S.view === 'upcoming') l = l.filter((x) => x.status !== 'done');
      if (S.view === 'today') l = l.filter((x) => x.due && x.due <= t);
      if (S.view === 'upcoming') l = l.filter((x) => x.due && x.due > t);
      if (S.view === 'inbox') l = l.filter((x) => !x.project);
      if (S.view === 'project') l = l.filter((x) => x.project === S.project);
      if (S.view === 'tag') l = l.filter((x) => x.tags.includes(S.tag));
      if (q) l = l.filter((x) => (x.title + ' ' + x.body + ' ' + x.tags.join(' ')).toLowerCase().includes(q));
      return l;
    }
    const canBoard = () => !['today', 'upcoming', 'done'].includes(S.view);
    function renderMain() {
      const board = S.mode === 'board' && canBoard();
      const search = h('input.input.sm.td-search', { type: 'search', placeholder: 'Найти', value: S.q, 'aria-label': 'Поиск задач' });
      search.addEventListener('input', W.debounce(() => { S.q = search.value.trim(); paintBody(); }, 150));
      const head = h('div.td-head',
        h('button.icon-btn.sm.td-m', { type: 'button', 'aria-label': 'Виды и проекты', onclick: () => W.sheet({ title: 'Задачи', body: h('div.td-side.in-sheet', ...sideContent().filter(Boolean)) }) }, icon('menu')),
        h('div.td-title', S.view === 'project' ? h('i.td-dot', { style: { background: (projectOf(S.project) || {}).color } }) : null, h('h2', viewTitle()),
          S.view === 'today' ? h('span.faint', longDay(today())) : null),
        search, aiHeadBtn(),
        canBoard() ? h('div.seg.td-seg', h('button' + (!board ? '.on' : ''), { type: 'button', 'aria-label': 'Список', title: 'Список', onclick: () => setMode('list') }, icon('menu')),
          h('button' + (board ? '.on' : ''), { type: 'button', 'aria-label': 'Доска', title: 'Доска', onclick: () => setMode('board') }, icon('grid'))) : null);
      main.replaceChildren(head, S.view === 'done' ? null : quickAdd(), h('div.td-body' + (board ? '.board' : '')));
      paintBody();
    }
    function aiHeadBtn() {
      if (!W.ai) return null;
      return W.ai.button({ title: viewTitle(), text: () => listText(), chat: () => tasksCtx(), actions: [
        { label: 'Спланировать день', icon: 'clock', chat: true, prompt: 'Посмотри мои задачи на сегодня и просроченные и составь реалистичный план на день: что первым, что перенести. Ничего не меняй без моего согласия.' },
        { label: 'Разобрать просроченные', icon: 'alert', chat: true, prompt: 'Разбери просроченные задачи: что ещё актуально, что перенести и на когда, что можно удалить. Предложи и после моего ответа сделай.' },
        { label: 'Разложить «Входящие» по проектам', icon: 'folder', chat: true, prompt: 'Разложи задачи без проекта по подходящим проектам (если проекта нет — предложи создать). Сначала покажи план.' },
        { label: 'Итоги недели', icon: 'activity', chat: true, prompt: 'Подведи итоги недели по задачам: что сделано, что зависло, на что обратить внимание. Если хочешь — запиши итог в заметку дня.' },
      ] });
    }
    function listText() { return viewTitle() + ':\n' + scope().slice(0, 300).map((t) => '- [' + (t.status === 'done' ? 'x' : ' ') + '] id=' + t.id + ' ' + t.title + (t.due ? ' (срок ' + t.due + (t.at ? ' ' + t.at : '') + ')' : '') + (t.priority ? ' !' + t.priority : '')).join('\n'); }
    function tasksCtx() {
      return { label: 'Задачи · ' + viewTitle(), text: 'Открыт раздел «Задачи», вид «' + viewTitle() + '».\n' + listText(),
        chips: [{ label: 'План на день', prompt: 'Составь план на сегодня по моим задачам.' }, { label: 'Что горит?', prompt: 'Что из задач самое срочное и важное?' }, { label: 'Разбей большую задачу', prompt: 'Найди в списке самую большую задачу и разбей её на шаги (чек-лист).' }] };
    }
    W.aiCtx.tasks = tasksCtx;
    const onAi = () => load();
    document.addEventListener('ai:changed', onAi);
    function setMode(m) { S.mode = m; localStorage.setItem(MODE_KEY, m); renderMain(); }
    function paintBody() {
      const body = main.querySelector('.td-body');
      if (!body) return;
      if (!S.data) { body.replaceChildren(h('p.wm-none', 'Загружаю…')); return; }
      body.replaceChildren(...(S.mode === 'board' && canBoard() ? boardView() : listView()));
    }

    /* ---------- быстрый ввод ---------- */
    let quickInput = null;
    function focusQuick() { if (quickInput) { quickInput.focus(); quickInput.scrollIntoView({ block: 'nearest' }); } }
    function quickAdd() {
      const input = h('input.input.td-quick-in', { placeholder: W.isPhone() ? 'Задача: «завтра в 18:00 !1 #дом»' : 'Новая задача: «Позвонить маме завтра в 18:00 !1 #дом»', maxlength: 500, 'aria-label': 'Новая задача', enterkeyhint: 'done' });
      const chips = h('div.td-parsed');
      const btn = h('button.btn.primary.sm', { type: 'button', 'aria-label': 'Добавить задачу' }, icon('plus'));
      quickInput = input;
      let seq = 0;
      const preview = W.debounce(async () => {
        const v = input.value.trim(), n = ++seq;
        if (!v) { chips.replaceChildren(); return; }
        let p; try { p = await api.post('tasks/parse', { text: v }); } catch { return; }
        if (n !== seq) return;
        const c = [];
        if (p.due) c.push(h('span.td-chip.date', icon('clock'), human(p.due, today()) + (p.at ? ' ' + p.at : '')));
        else if (S.view === 'today') c.push(h('span.td-chip.faint', icon('clock'), 'Сегодня'));
        if (p.repeat) c.push(h('span.td-chip', icon('refresh'), REPEAT_SHORT[p.repeat]));
        if (p.priority) c.push(h('span.td-chip.p' + p.priority, '! ' + PRI[p.priority][1].toLowerCase()));
        if (p.project) { const ex = S.data.projects.find((x) => x.name.toLowerCase() === p.project.toLowerCase()); c.push(h('span.td-chip', h('i.td-dot', { style: { background: ex ? ex.color : '#64748b' } }), (ex ? ex.name : p.project) + (ex ? '' : ' · новый проект'))); }
        for (const t of p.tags) c.push(h('span.td-chip.tag', '#' + t));
        chips.replaceChildren(...c);
      }, 160);
      async function add() {
        const v = input.value.trim();
        if (!v) { input.focus(); return; }
        const b = { title: v, quick: true };
        if (S.view === 'project') b.project = S.project;
        if (S.view === 'tag') b.tags = [S.tag];
        if (S.view === 'today') {
          // в «Сегодня» без даты — на сегодня (дату из текста сервер всё равно увидит)
          const p = await api.post('tasks/parse', { text: v }).catch(() => null);
          if (p && !p.due) b.due = today();
          if (p && p.tags.length && b.tags) b.tags = [...new Set([...b.tags, ...p.tags])];
        }
        const t = await act(() => api.post('tasks', b));
        if (!t) return;
        input.value = ''; chips.replaceChildren(); seq++;
        if (t.project && !projectOf(t.project)) { await load(); } else { put(t); render(); }
        focusQuick();
        const visible = scope().some((x) => x.id === t.id);
        W.toast(visible ? 'Добавлено' : 'Добавлено' + (t.due ? ' на ' + human(t.due, today()).toLowerCase() : '') + (t.project ? ' в «' + projectOf(t.project).name + '»' : ''), 'ok');
      }
      input.addEventListener('input', preview);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } if (e.key === 'Escape') { input.value = ''; chips.replaceChildren(); input.blur(); } });
      btn.onclick = add;
      const ai = W.ai && W.ai.button({ title: 'Новые задачи', text: () => input.value.trim(), actions: [
        { label: 'Разобрать текст на задачи', icon: 'tasks', chat: true, prompt: (t) => (t ? 'Поставь задачи из этого текста (каждое дело — отдельная задача, сроки и приоритеты — если понятны из текста' + (S.view === 'project' && projectOf(S.project) ? ', проект «' + projectOf(S.project).name + '»' : '') + '):\n\n' + t : 'Помоги набросать задачи: спроси, что мне нужно сделать, и поставь их.') },
        { label: 'Сформулировать лучше', icon: 'edit', prompt: 'Переформулируй это как одну понятную задачу для списка дел: начни с глагола, коротко. Сохрани даты, время, !приоритет, #теги и @проект как есть. Ответь только текстом задачи.', apply: () => [{ label: 'Подставить', icon: 'check', run: (r) => { input.value = r.trim().split('\n')[0]; input.dispatchEvent(new Event('input')); input.focus(); } }] },
      ] });
      if (ai) input.addEventListener('input', () => ai.classList.toggle('lit', input.value.trim().length > 40));
      return h('div.td-quick', h('div.td-quick-row', input, ai, btn), chips);
    }

    /* ---------- список ---------- */
    function group(title, list, opts = {}) {
      if (!list.length && !opts.always) return null;
      return h('section.td-group' + (opts.cls ? '.' + opts.cls : ''), title ? h('div.td-gh', h('b', title), h('span', String(list.length)), opts.extra || null) : null,
        list.length ? h('div.td-rows', list.map(rowEl)) : h('p.td-empty', opts.empty || ''));
    }
    const byDue = (a, b) => (a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : b.priority - a.priority || (a.at || '99') .localeCompare(b.at || '99') || a.sort - b.sort;
    function listView() {
      const t = today(), l = scope();
      const empty = (title, text) => [h('div.empty.td-none', h('div.tile-ic', icon(S.view === 'today' ? 'sparkles' : 'tasks')), h('h3', title), h('p', text))];
      if (S.view === 'today') {
        if (!l.length) return empty(S.q ? 'Ничего не нашлось' : 'На сегодня всё 🎉', S.q ? '' : 'Можно отдохнуть — или добавить задачу на завтра. Подсказка: «завтра в 10:00», «в пятницу», «по будням».');
        const over = l.filter((x) => x.due < t).sort(byDue), now = l.filter((x) => x.due === t).sort(byDue);
        return [group('Просрочено', over, { cls: 'over', extra: over.length > 1 ? h('button.btn.xs.ghost', { type: 'button', onclick: () => moveAll(over, t) }, 'Всё на сегодня') : null }), group('Сегодня', now, { always: true, empty: 'Всё сделано ✨' })].filter(Boolean);
      }
      if (S.view === 'upcoming') {
        if (!l.length) return empty('Впереди пусто', 'Задачи с датой после сегодняшнего дня появятся здесь, по дням.');
        const out = [], end = addDays(t, 14);
        for (let d = addDays(t, 1); d <= end; d = addDays(d, 1)) { const x = l.filter((y) => y.due === d).sort(byDue); if (x.length) out.push(group(longDay(d).replace(/^./, (c) => c.toUpperCase()), x)); }
        out.push(group('Позже', l.filter((y) => y.due > end).sort(byDue)));
        return out.filter(Boolean);
      }
      if (S.view === 'done') {
        const out = [], days = new Map();
        for (const x of l.sort((a, b) => b.done - a.done)) { const d = new Date(x.done).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }); if (!days.has(d)) days.set(d, []); days.get(d).push(x); }
        for (const [d, x] of days) out.push(group(d.replace(/^./, (c) => c.toUpperCase()), x));
        if (!out.length) out.push(...empty('Пока ничего', 'Выполненные задачи за последние две недели будут здесь.'));
        if (S.older) for (const x of S.older) out.push(group(x.title, x.list));
        if (S.data.olderDone && !S.older) out.push(h('button.btn.ghost.td-more', { type: 'button', onclick: loadOlder }, 'Показать раньше (' + S.data.olderDone + ')'));
        return out;
      }
      if (!l.length) return empty(S.q ? 'Ничего не нашлось' : 'Здесь пока пусто', S.q ? '' : 'Напиши задачу в поле выше и нажми Enter.');
      const doing = l.filter((x) => x.status === 'doing').sort(byDue), todo = l.filter((x) => x.status === 'todo');
      const dated = todo.filter((x) => x.due).sort(byDue), undated = todo.filter((x) => !x.due).sort((a, b) => b.priority - a.priority || a.sort - b.sort);
      return [group('В работе', doing), group('Со сроком', dated), group(dated.length || doing.length ? 'Без срока' : '', undated)].filter(Boolean);
    }
    async function loadOlder() {
      const r = await act(() => api.get('tasks?doneBefore=' + (Date.now() - 14 * 864e5) + '&limit=200'));
      if (!r) return;
      const days = new Map();
      for (const x of r.tasks) { const d = x.done ? new Date(x.done).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : 'Раньше'; if (!days.has(d)) days.set(d, []); days.get(d).push(x); }
      S.older = [...days].map(([title, list]) => ({ title, list }));
      paintBody();
    }
    async function moveAll(list, day) {
      for (const t of list) { const r = await act(() => api.put('tasks/' + t.id, { due: day })); if (r) put(r); }
      render(); W.toast('Перенесено на сегодня', 'ok');
    }
    function metaOf(t, { project = true } = {}) {
      const td = today(), p = t.project && projectOf(t.project), out = [];
      if (t.due && S.view !== 'done') out.push(h('span.td-when' + (t.due < td && t.status !== 'done' ? '.over' : t.due === td ? '.now' : ''), icon('clock'), human(t.due, td) + (t.at ? ' ' + t.at : '')));
      if (t.repeat) out.push(h('span.td-rep', { title: REPEAT_SHORT[t.repeat] }, icon('refresh')));
      if (t.checklist.length) { const n = t.checklist.filter((x) => x.done).length; out.push(h('span.td-cl' + (n === t.checklist.length ? '.full' : ''), icon('check'), n + '/' + t.checklist.length)); }
      if (t.links.length) out.push(h('span.td-ln', { title: 'Ссылки на заметки' }, icon('link'), String(t.links.length)));
      if (t.body.trim() && !t.links.length) out.push(h('span.td-ln', { title: 'Есть описание' }, icon('note')));
      for (const g of t.tags.slice(0, 3)) out.push(h('span.td-tg', '#' + g));
      if (project && p && S.view !== 'project') out.push(h('span.td-pr', h('i.td-dot', { style: { background: p.color } }), p.name));
      return out;
    }
    function check(t) {
      const done = t.status === 'done';
      return h('button.td-check.p' + t.priority + (done ? '.on' : ''), { type: 'button', role: 'checkbox', 'aria-checked': String(done), 'aria-label': done ? 'Вернуть в работу' : 'Отметить выполненной',
        onclick: (e) => { e.stopPropagation(); toggle(t, e.currentTarget.closest('.td-row, .td-card')); } }, icon('check'));
    }
    function rowEl(t) {
      const r = h('div.td-row' + (t.status === 'done' ? '.done' : ''), { tabindex: 0, role: 'button', draggable: t.status !== 'done', dataset: { id: t.id }, onclick: () => taskSheet(t.id),
        onkeydown: (e) => { if (e.key === 'Enter' && e.target === r) taskSheet(t.id); } },
        check(t),
        h('div.td-row-main', h('div.td-row-title', t.status === 'doing' && S.view !== 'all' && S.view !== 'inbox' && S.view !== 'project' && S.view !== 'tag' ? h('span.td-doing', 'в работе') : null, h('span', t.title)), h('div.td-meta', ...metaOf(t))));
      r.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-task', String(t.id)); e.dataTransfer.effectAllowed = 'move'; });
      return r;
    }
    async function toggle(t, el) {
      const done = t.status !== 'done';
      if (el && done) el.classList.add('leaving');
      const r = await act(() => api.put('tasks/' + t.id, { status: done ? 'done' : 'todo' }));
      if (!r) { if (el) el.classList.remove('leaving'); return; }
      if (done && r.next) W.toast('Готово! Следующий раз — ' + human(r.next, today()).toLowerCase(), 'ok');
      setTimeout(() => { put(r); render(); }, done ? 260 : 0);
    }
    async function patch(id, b, okMsg) {
      const r = await act(() => api.put('tasks/' + id, b), okMsg);
      if (r) { put(r); render(); }
      return r;
    }

    /* ---------- доска ---------- */
    function boardView() {
      const l = scope();
      return STATUS.map(([st, title]) => {
        const cards = l.filter((x) => x.status === st).sort(st === 'done' ? (a, b) => b.done - a.done : (a, b) => a.sort - b.sort);
        const list = h('div.td-cards', cards.map(cardEl));
        const col = h('section.td-col', { dataset: { status: st } },
          h('div.td-col-head', h('i.td-sdot.' + st), h('b', title), h('span', String(cards.length))),
          list, st === 'todo' ? h('button.td-col-add', { type: 'button', onclick: focusQuick }, icon('plus'), 'Добавить') : null);
        // перетаскивание: место вставки — по положению курсора между карточками
        col.addEventListener('dragover', (e) => {
          if (!e.dataTransfer.types.includes('text/x-task')) return;
          e.preventDefault(); col.classList.add('drop');
          const after = [...list.querySelectorAll('.td-card:not(.dragging)')].find((c) => e.clientY < c.getBoundingClientRect().top + c.offsetHeight / 2);
          let ph = list.querySelector('.td-ph'); if (!ph) ph = h('div.td-ph');
          if (after) list.insertBefore(ph, after); else list.append(ph);
        });
        col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) { col.classList.remove('drop'); const ph = list.querySelector('.td-ph'); if (ph) ph.remove(); } });
        col.addEventListener('drop', (e) => {
          e.preventDefault(); col.classList.remove('drop');
          const id = +e.dataTransfer.getData('text/x-task'), ph = list.querySelector('.td-ph');
          const prev = ph && ph.previousElementSibling, next = ph && ph.nextElementSibling;
          if (ph) ph.remove();
          const sortOf = (el) => { const x = el && el.classList.contains('td-card') && tasks().find((y) => y.id === +el.dataset.id); return x ? x.sort : null; };
          const a = sortOf(prev), b = sortOf(next);
          const sort = a != null && b != null ? (a + b) / 2 : a != null ? a + 1 : b != null ? b - 1 : 0;
          const t = tasks().find((x) => x.id === id);
          if (!t) return;
          const body = { sort };
          if (t.status !== st) body.status = st;
          patch(id, body).then((r) => { if (r && r.next) W.toast('Готово! Следующий раз — ' + human(r.next, today()).toLowerCase(), 'ok'); });
        });
        return col;
      });
    }
    function cardEl(t) {
      const c = h('div.td-card' + (t.status === 'done' ? '.done' : '') + (t.priority ? '.p' + t.priority : ''), { draggable: true, tabindex: 0, role: 'button', dataset: { id: t.id }, onclick: () => taskSheet(t.id) },
        h('div.td-card-top', check(t), h('span.td-card-title', t.title),
          h('button.icon-btn.xs.td-card-more', { type: 'button', 'aria-label': 'Перенести', onclick: (e) => { e.stopPropagation(); moveMenu(e.currentTarget, t); } }, icon('more'))),
        h('div.td-meta', ...metaOf(t)));
      c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-task', String(t.id)); e.dataTransfer.effectAllowed = 'move'; requestAnimationFrame(() => c.classList.add('dragging')); });
      c.addEventListener('dragend', () => c.classList.remove('dragging'));
      return c;
    }
    /** на телефоне перетаскивать неудобно — переносим через меню */
    function moveMenu(anchor, t) {
      W.menu(anchor, STATUS.filter(([st]) => st !== t.status).map(([st, title]) => ({ icon: st === 'done' ? 'check' : st === 'doing' ? 'play' : 'tasks', label: 'В «' + title + '»', onClick: () => patch(t.id, { status: st, sort: -Date.now() / 1e12 }) })));
    }

    /* ---------- карточка задачи ---------- */
    async function taskSheet(id) {
      let t; try { t = await api.get('tasks/' + id); } catch (e) { W.toast(e.message, 'bad'); load(); return; }
      const title = h('textarea.input.td-t-title', { rows: 1, maxlength: 300, 'aria-label': 'Задача' }); title.value = t.title;
      const grow = () => { title.style.height = 'auto'; title.style.height = title.scrollHeight + 'px'; };
      title.addEventListener('input', grow);
      title.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
      const sel = (opts, v) => h('select.input.sm', opts.map(([k, l]) => h('option', { value: k, selected: String(v ?? '') === k }, l)));
      const project = h('select.input.sm', h('option', { value: '' }, 'Входящие'), S.data.projects.map((p) => h('option', { value: String(p.id), selected: t.project === p.id }, p.name + (p.archived ? ' (архив)' : ''))));
      const status = sel(STATUS, t.status), pri = sel(PRI, String(t.priority)), repeat = sel(REPEAT, t.repeat || '');
      const due = h('input.input.sm', { type: 'date', value: t.due || '' }), at = h('input.input.sm', { type: 'time', value: t.at || '' });
      const notify = h('input', { type: 'checkbox', checked: t.notify });
      const quick = h('div.td-qdates', [['Сегодня', 0], ['Завтра', 1], ['Через неделю', 7], ['Без срока', null]].map(([l, n]) => h('button.chip', { type: 'button', onclick: () => { due.value = n == null ? '' : addDays(today(), n); if (n == null) { at.value = ''; repeat.value = ''; } } }, l)));
      const tags = h('input.input.sm', { value: t.tags.map((x) => '#' + x).join(' '), placeholder: '#дом #работа' });
      // чек-лист
      let cl = t.checklist.map((x) => ({ ...x }));
      const clBox = h('div.td-cl-list');
      const clIn = h('input.input.sm', { placeholder: 'Пункт чек-листа и Enter', maxlength: 300 });
      function paintCl() {
        clBox.replaceChildren(...cl.map((x, i) => h('div.td-cl-item' + (x.done ? '.on' : ''),
          h('button.td-check.sm' + (x.done ? '.on' : ''), { type: 'button', role: 'checkbox', 'aria-checked': String(x.done), 'aria-label': x.t, onclick: () => { x.done = !x.done; paintCl(); } }, icon('check')),
          h('span', x.t), h('button.icon-btn.xs', { type: 'button', 'aria-label': 'Убрать пункт', onclick: () => { cl.splice(i, 1); paintCl(); } }, icon('x')))));
      }
      clIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && clIn.value.trim()) { e.preventDefault(); cl.push({ t: clIn.value.trim(), done: false }); clIn.value = ''; paintCl(); } });
      paintCl();
      // описание: markdown; [[заметки]] открываются в «Заметках»
      const desc = h('textarea.input.td-desc', { rows: 5, placeholder: 'Подробности, ссылки, [[заметка]]…' }); desc.value = t.body;
      const prev = h('div.md.td-prev');
      // названия заметок — чтобы [[ссылка]] на несуществующую была видна (и открывалась созданием)
      let titles = [];
      const byTitle = (x) => { const k = String(x).trim().toLowerCase(); return titles.find((n) => n.title.toLowerCase() === k); };
      const exists = (x) => !!byTitle(x);
      api.get('notes/meta').then((m) => { titles = m.titles || []; if (!editing) paintDesc(); }).catch(() => {});
      const descWrap = h('div.td-descw', desc, prev);
      let editing = !t.body.trim();
      function paintDesc() {
        descWrap.classList.toggle('editing', editing);
        if (!editing) prev.innerHTML = W.md(desc.value, { exists });
      }
      prev.addEventListener('click', (e) => {
        const a = e.target.closest('a.wl');
        if (a) {
          e.preventDefault(); s.close();
          const n = byTitle(a.dataset.note);
          if (n) W.go('#/m/notes/' + n.id);
          else { W.go('#/m/notes'); setTimeout(() => W.notesApi && W.notesApi.follow && W.notesApi.follow(a.dataset.note), 300); }
          return;
        }
        if (e.target.closest('a.tag')) { e.preventDefault(); s.close(); setView('tag', { tag: e.target.closest('a.tag').dataset.tag }); return; }
        if (!e.target.closest('a')) { editing = true; paintDesc(); desc.focus(); }
      });
      desc.addEventListener('blur', () => { if (desc.value.trim()) { editing = false; paintDesc(); } });
      paintDesc();
      const aiT = () => 'Задача: ' + title.value + (desc.value.trim() ? '\n\nОписание:\n' + desc.value : '') + (cl.length ? '\n\nЧек-лист:\n' + cl.map((x) => '- ' + x.t).join('\n') : '');
      const aiBtn = W.ai && W.ai.button({ label: 'ИИ', title: 'Задача «' + t.title + '»', text: aiT, actions: [
        { label: 'Разбить на шаги (чек-лист)', icon: 'tasks', prompt: 'Разбей задачу на 3–10 конкретных шагов. Ответь только списком, каждый шаг — отдельной строкой, начиная с «- ».', apply: () => [{ label: 'Добавить в чек-лист', icon: 'plus', run: (r) => { for (const l of r.split('\n')) { const x = l.replace(/^\s*(?:[-*•]|\d+[.)])\s*(\[[ x]\]\s*)?/, '').trim(); if (x) cl.push({ t: x.slice(0, 300), done: false }); } paintCl(); } }] },
        { label: 'Написать описание и план', icon: 'note', prompt: 'Напиши для этой задачи короткое описание: зачем, что получится в итоге и план действий. Markdown, без воды.', apply: () => [{ label: 'В описание', icon: 'check', run: (r) => { desc.value = (desc.value.trim() ? desc.value.trim() + '\n\n' : '') + r.trim(); editing = false; paintDesc(); } }] },
        { label: 'Как это сделать?', icon: 'sparkles', prompt: 'Подскажи, как лучше всего выполнить эту задачу: подход, подводные камни, сколько примерно займёт.' },
        { label: 'Сформулировать лучше', icon: 'edit', prompt: 'Переформулируй название задачи: коротко, начни с глагола, конкретно. Ответь только названием.', apply: () => [{ label: 'Подставить', icon: 'check', run: (r) => { title.value = r.trim().split('\n')[0].slice(0, 300); grow(); } }] },
        { label: 'Заметка по задаче', icon: 'link', chat: true, prompt: () => 'Создай заметку для задачи id=' + t.id + ' «' + t.title + '» с планом и материалами и добавь ссылку [[на неё]] в описание задачи.' },
      ] });
      const info = h('p.td-info.faint', 'Создана ' + new Date(t.created).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) +
        (t.count ? ' · выполнена ' + t.count + ' раз' : '') + (t.done && t.status === 'done' ? ' · готово ' + new Date(t.done).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : ''));

      const s = W.sheet({ title: 'Задача', wide: true, body: [
        h('div.td-t-head', aiBtn, h('button.td-check.p' + t.priority + (t.status === 'done' ? '.on' : ''), { type: 'button', role: 'checkbox', 'aria-checked': String(t.status === 'done'), 'aria-label': t.status === 'done' ? 'Вернуть в работу' : 'Выполнено' }, icon('check')), title),
        h('div.td-grid',
          h('label.field', h('span', 'Проект'), project),
          h('label.field', h('span', 'Статус'), status),
          h('label.field', h('span', 'Приоритет'), pri),
          h('label.field', h('span', 'Повтор'), repeat),
          h('label.field', h('span', 'Срок'), due),
          h('label.field', h('span', 'Время'), at)),
        quick,
        h('div.td-set', h('div', h('b', 'Напомнить в Telegram'), h('span.faint', 'В срок, если указано время')), h('label.switch', notify, h('i'))),
        h('div.field', h('span', 'Чек-лист'), clBox, clIn),
        h('div.field', h('span', 'Описание'), descWrap),
        h('label.field', h('span', 'Теги'), tags),
        info,
      ], actions: [
        { label: 'Удалить', kind: 'ghost.danger', icon: 'trash', onClick: async (close) => {
          if (!(await W.confirm('Удалить задачу?', '«' + t.title + '» удалится насовсем.', 'Удалить', true))) return;
          if (await act(() => api.del('tasks/' + t.id), 'Удалено')) { close(); S.data.tasks = S.data.tasks.filter((x) => x.id !== t.id); C.open = open(); render(); }
        } },
        { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
          const b = {
            title: title.value, body: desc.value, project: project.value ? +project.value : null, status: status.value, priority: +pri.value,
            due: due.value || null, at: at.value || null, repeat: repeat.value || null, notify: notify.checked, checklist: cl,
            tags: tags.value.split(/[\s,]+/).map((x) => x.replace(/^#/, '')).filter(Boolean),
          };
          const r = await act(() => api.put('tasks/' + t.id, b));
          if (!r) return;
          close(); put(r); render();
          if (r.next) W.toast('Готово! Следующий раз — ' + human(r.next, today()).toLowerCase(), 'ok');
        } },
      ] });
      s.el.classList.add('td-sheet');
      // галочка в шапке карточки — сразу выполнить
      s.el.querySelector('.td-t-head .td-check').onclick = async () => { const r = await act(() => api.put('tasks/' + t.id, { status: t.status === 'done' ? 'todo' : 'done' })); if (r) { s.close(); put(r); render(); if (r.next) W.toast('Готово! Следующий раз — ' + human(r.next, today()).toLowerCase(), 'ok'); } };
      requestAnimationFrame(grow);
    }

    /* ---------- клавиши, жизнь вкладки ---------- */
    const onKey = (e) => {
      if (!W.isActivePane(page) || document.querySelector('.overlay')) return;
      if (e.altKey && (e.key === 'n' || e.key === 'т')) { e.preventDefault(); focusQuick(); }
    };
    addEventListener('keydown', onKey);
    // в полночь (по серверу) «Сегодня» меняется — раз в 5 минут сверяемся
    const poll = setInterval(() => { if (W.isActivePane(page) && !document.querySelector('.overlay') && document.activeElement !== quickInput) load(); }, 5 * 60e3);
    W.tasksApi = { focus: () => focusQuick(), open: (id) => taskSheet(id), view: (v) => setView(v) };
    render(); load();
    return {
      el: page, title: 'Задачи',
      tabTitle: () => (S.view === 'today' ? '' : viewTitle()),
      onShow: () => load(),
      destroy: () => { removeEventListener('keydown', onKey); clearInterval(poll); W.tasksApi = null; document.removeEventListener('ai:changed', onAi); if (W.aiCtx.tasks === tasksCtx) delete W.aiCtx.tasks; },
    };
  };

  /* ---------- Ctrl+K ---------- */
  W.tasksCommands = function () {
    const go = (fn) => () => { W.go('#/m/tasks'); setTimeout(() => W.tasksApi && fn(W.tasksApi), 250); };
    return [
      { group: 'Задачи', icon: 'plus', label: 'Новая задача', run: go((a) => a.focus()) },
      { group: 'Задачи', icon: 'clock', label: 'Задачи на сегодня', run: () => W.go('#/m/tasks') },
      { group: 'Задачи', icon: 'tasks', label: 'Предстоящие задачи', run: () => W.go('#/m/tasks/upcoming') },
      ...C.open.slice(0, 200).map((t) => ({ group: 'Задачи', icon: 'tasks', label: t.title, hint: t.due || '', run: go((a) => a.open(t.id)) })),
    ];
  };
})();
