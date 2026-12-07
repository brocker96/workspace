// Учёба: тесты и колоды из Quizer-формата (JSON от ИИ вставляется как есть), лекции становятся заметками,
// строки «вопрос :: ответ» из любых заметок — карточками. Повторение по SM-2 (клавиши 1–4 и пробел),
// тренировка с проверкой каждого ответа, экзамен на время, работа над ошибками. Опыт, уровни, серия дней.
(function () {
  const { h, icon, api } = W;
  const QT = { single: 'Один ответ', multiple: 'Несколько ответов', truefalse: 'Верно / неверно', input: 'Ввод ответа', order: 'Порядок', match: 'Сопоставление', fill: 'Пропуски' };
  const GRADES = [[1, 'Снова', 'bad'], [2, 'Трудно', 'warn'], [3, 'Хорошо', 'ok'], [4, 'Легко', 'sky']];
  const pct = (x) => Math.round((x || 0) * 100) + '%';
  const plural = (n, f) => n + ' ' + W.plural(n, f);
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const md = (text, cls = '') => { const el = h('div.md' + cls); el.innerHTML = W.md(text || ''); return el; };
  const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  const PROMPT = `Сделай учебный материал по теме «ТЕМА» и ответь ТОЛЬКО JSON (можно в блоке \`\`\`json).
Форматы (можно несколько объектов в массиве):
1) Тест: {"type":"test","title":"…","subject":"Предмет","timeLimit":15,"questions":[ … ]}
   Вопросы (у каждого "explanation" — почему так):
   {"type":"single","q":"…","options":["…","…","…","…"],"answer":1}
   {"type":"multiple","q":"…","options":["…","…","…"],"answer":[0,2]}
   {"type":"truefalse","q":"…","answer":true}
   {"type":"input","q":"…","answer":["ответ","синоним"]}
   {"type":"order","q":"Расположи по порядку","items":["первый","второй","третий"]}
   {"type":"match","q":"Сопоставь","pairs":[["термин","определение"],["…","…"]],"extra":["лишний вариант"]}
   {"type":"fill","q":"Столица Франции — {{Париж}}, Италии — {{Рим|Roma}}"}
2) Карточки: {"type":"cards","title":"…","subject":"…","reverse":false,"cards":[{"front":"…","back":"…","example":"…"}]}
3) Лекция: {"type":"lecture","title":"…","subject":"…","blocks":[{"kind":"heading","text":"…"},{"kind":"text","text":"markdown"},
   {"kind":"list","items":["…"]},{"kind":"callout","style":"tip","text":"…"},{"kind":"term","term":"…","definition":"…"},
   {"kind":"vocab","items":[["word","перевод"]]},{"kind":"table","headers":["…"],"rows":[["…"]]},{"kind":"summary","points":["…"]}]}
Сделай 15–25 вопросов разных типов, от простого к сложному.`;

  /** кэш для Ctrl+K */
  const C = { items: [], due: 0 };

  W.modViews.learn = function (sub) {
    const page = h('div.page.ln-page');
    const S = { data: null, screen: 'home', item: null, run: null, review: null };
    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    let timer = null;
    const stopTimer = () => { if (timer) clearInterval(timer); timer = null; };
    const setHash = (v) => {
      const hash = '#/m/learn' + (v ? '/' + v : '');
      // адрес меняем, только если эта вкладка сейчас открыта (фоновая догрузка не должна уводить адрес)
      if (location.hash !== hash && /^#\/m\/learn(\/|\?|$)/.test(location.hash || '')) history.replaceState(null, '', hash);
      const t = W.tabs && W.tabs.list().find((x) => x.key === 'm:learn');
      if (t) t.hash = hash;
      if (W.paintWorkspaceTabs) W.paintWorkspaceTabs();
    };
    const show = (...kids) => { stopTimer(); page.replaceChildren(...kids.filter(Boolean)); page.scrollTop = 0; window.scrollTo(0, 0); };

    /* ---------- главная ---------- */
    async function loadHome() {
      const d = await act(() => api.get('learn'));
      if (!d) return;
      S.data = d; C.items = d.items; C.due = d.srs.today;
      if (S.screen === 'home') home();
    }
    function hero(g, srs) {
      const span = Math.max(1, g.to - g.from), into = g.xp - g.from;
      const goalPct = Math.min(1, g.today / Math.max(1, g.goal));
      const max = Math.max(1, ...g.heat.map((x) => x.xp));
      const heat = h('div.ln-heat', { title: 'Опыт за 12 недель' }, g.heat.map((x) => h('i', { style: 'opacity:' + (x.xp ? 0.25 + 0.75 * (x.xp / max) : 1), class: x.xp ? 'on' : '', title: x.day + ': +' + x.xp + ' опыта, повторено ' + x.reviews })));
      const ring = h('div.ln-ring', { style: '--p:' + goalPct, title: 'Цель дня: ' + g.goal + ' опыта' }, h('b', String(g.today)), h('span', 'из ' + g.goal));
      const btn = h('button.btn.primary.ln-go', { type: 'button', disabled: !srs.today, onclick: () => startReview(null) }, icon('layers'), srs.today ? 'Повторить · ' + srs.today : 'На сегодня всё');
      return h('section.glass.ln-hero',
        h('div.ln-lvl', h('div.ln-badge', String(g.level)), h('div.ln-lvl-t', h('b', g.title), h('span.faint', 'Уровень ' + g.level + ' · ' + g.xp + ' опыта')),
          h('div.ln-bar', h('i', { style: 'width:' + Math.round((into / span) * 100) + '%' })), h('div.faint.ln-bar-t', 'до уровня ' + (g.level + 1) + ' — ' + (g.to - g.xp))),
        h('div.ln-today', ring, h('div.ln-streak', h('b', (g.streak ? '🔥 ' : '') + plural(g.streak, ['день', 'дня', 'дней'])), h('span.faint', 'серия · рекорд ' + g.best),
          h('span.faint', srs.due ? 'ждут повторения ' + srs.due : srs.tomorrow ? 'завтра — ' + srs.tomorrow : 'всё повторено'))),
        h('div.ln-heat-w', heat, h('div.ln-actions', btn)));
    }
    function itemTile(it) {
      const meta = it.kind === 'test'
        ? [plural(it.questions, ['вопрос', 'вопроса', 'вопросов']), it.best != null ? 'лучший ' + pct(it.best) : 'не пройден', it.timeLimit ? it.timeLimit + ' мин' : null]
        : [plural(it.cards.total, ['карточка', 'карточки', 'карточек']), it.cards.total ? 'выучено ' + pct(it.cards.mastery) : null];
      return h('button.ln-tile', { type: 'button', onclick: () => openItem(it.id) },
        h('span.ln-tile-ic.' + it.kind, icon(it.kind === 'test' ? 'cap' : 'layers')),
        h('span.ln-tile-b', h('b', it.title), h('span.faint', meta.filter(Boolean).join(' · '))),
        it.cards.due ? h('span.badge.ln-due', String(it.cards.due)) : null);
    }
    function home() {
      S.screen = 'home'; setHash('');
      const d = S.data;
      if (!d) { show(h('div.ln-loading.faint', 'Загрузка…')); return; }
      const head = h('div.page-head.ln-head', h('div', h('h1', 'Учёба'), h('p.muted', 'Тесты и карточки с интервальным повторением. Вставь JSON от ИИ — получишь тест, колоду или лекцию.')),
        h('div.ln-head-b',
          W.ai ? h('button.btn.ai-gen', { type: 'button', onclick: () => genSheet() }, icon('sparkles'), 'Сгенерировать') : null,
          h('button.btn', { type: 'button', onclick: importSheet }, icon('upload'), 'Импорт'),
          h('button.btn', { type: 'button', onclick: newDeck }, icon('plus'), 'Колода'),
          h('button.icon-btn', { type: 'button', 'aria-label': 'Настройки учёбы', title: 'Настройки', onclick: settingsSheet }, icon('settings'))));
      const subjects = new Map();
      for (const it of d.items) { if (!subjects.has(it.subject)) subjects.set(it.subject, []); subjects.get(it.subject).push(it); }
      const blocks = [...subjects].map(([sub, list]) => h('section.ln-sub', h('h3', sub, h('span.faint', ' · ' + list.length)), h('div.ln-grid', list.map(itemTile))));
      const notes = d.notes.length ? h('section.ln-sub', h('h3', 'Карточки из заметок', h('span.faint', ' · строки «вопрос :: ответ»')),
        h('div.ln-grid', d.notes.map((n) => h('div.ln-tile.ln-ntile',
          h('button.ln-tile-main', { type: 'button', onclick: () => startReview('n' + n.id, n.title), title: 'Повторить карточки этой заметки' },
            h('span.ln-tile-ic.note', icon('note')), h('span.ln-tile-b', h('b', n.title), h('span.faint', plural(n.cards.total, ['карточка', 'карточки', 'карточек']) + (n.folder ? ' · ' + n.folder : '')))),
          n.cards.due ? h('span.badge.ln-due', String(n.cards.due)) : null,
          h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Открыть заметку', title: 'Открыть заметку', onclick: () => W.go('#/m/notes/' + n.id) }, icon('right')))))) : null;
      const empty = !d.items.length && !d.notes.length ? h('div.glass.empty.ln-empty',
        h('div.tile-ic', icon('cap')), h('h3', 'Начнём?'),
        h('p', 'Попроси ИИ сделать тест, карточки или лекцию по нужной теме (промпт — в «Импорте»), вставь ответ — и учись. Или напиши в любой заметке строку «термин :: определение» — она станет карточкой.'),
        h('button.btn.primary', { type: 'button', onclick: importSheet }, icon('upload'), 'Импорт')) : null;
      show(head, hero(d.game, d.srs), empty, ...blocks, notes);
    }

    /* ---------- импорт ---------- */
    function importSheet() {
      const ta = h('textarea.input.ln-ta', { placeholder: 'Вставь сюда ответ ИИ целиком — JSON найдётся сам, типичные ошибки починятся', spellcheck: 'false' });
      const file = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', hidden: true, multiple: true,
        onchange: async () => { const texts = await Promise.all([...file.files].map((f) => f.text())); ta.value = texts.length > 1 ? '[' + texts.join(',') + ']' : texts[0] || ''; } });
      const out = h('div.ln-imp-out');
      const prompt = h('details.ln-prompt', h('summary', icon('sparkles'), 'Промпт для ИИ'),
        h('pre', PROMPT), h('button.btn.sm', { type: 'button', onclick: () => { navigator.clipboard.writeText(PROMPT).then(() => W.toast('Промпт скопирован — замени «ТЕМА»', 'ok')); } }, icon('copy'), 'Скопировать'));
      const s = W.sheet({ title: 'Импорт материалов', wide: true,
        body: h('div.ln-imp', prompt, ta, h('div.ln-imp-row', W.ai ? h('button.ai-btn', { type: 'button', onclick: () => genSheet((t) => { ta.value = t; }) }, icon('sparkles'), h('span', 'Сгенерировать здесь')) : null,
          h('button.btn.ghost.sm', { type: 'button', onclick: () => file.click() }, icon('file'), 'Из файла…'), file,
          h('span.faint', 'Тест, карточки (Quizer, Anki-подобные списки) или лекция — она станет заметкой в папке «Учёба»')), out),
        actions: [{ label: 'Закрыть', kind: 'ghost' }, { label: 'Импортировать', kind: 'primary', icon: 'upload', onClick: async () => {
          let r;
          try { r = await api.post('learn/import', { text: ta.value }); } catch (e) { out.replaceChildren(h('div.ln-imp-err', icon('alert'), e.message)); return; }
          out.replaceChildren(
            r.fixes.length ? h('div.faint.ln-fixes', icon('sparkles'), 'Починил: ' + r.fixes.join(', ')) : null,
            ...r.results.map((x) => h('div.ln-imp-r' + (x.errors.length ? '.bad' : ''),
              icon(x.errors.length ? 'alert' : 'check'),
              h('div', h('b', x.title || '—'), h('span.faint', x.errors.length ? ' — ' + x.errors.join('; ')
                : ' — ' + (x.type === 'test' ? plural(x.count, ['вопрос', 'вопроса', 'вопросов']) : x.type === 'cards' ? plural(x.count, ['карточка', 'карточки', 'карточек']) : 'заметка' + (x.cards ? ', ' + plural(x.cards, ['карточка', 'карточки', 'карточек']) : ''))),
                x.warnings.length ? h('ul.ln-warn', x.warnings.slice(0, 8).map((w) => h('li', w)), x.warnings.length > 8 ? h('li', '…и ещё ' + (x.warnings.length - 8)) : null) : null),
              !x.errors.length ? h('button.btn.sm', { type: 'button', onclick: () => { s.close(); if (x.note) W.go('#/m/notes/' + x.note); else openItem(x.id); } }, 'Открыть') : null)));
          if (r.imported) { W.toast('Импортировано: ' + r.imported, 'ok'); ta.value = ''; loadHome(); }
        } }] });
      s.el.classList.add('ln-sheet');
    }
    /* ---------- ИИ: материалы по теме, объяснения, контекст ---------- */
    const KINDS = [['test', 'Тест'], ['cards', 'Карточки'], ['lecture', 'Лекция'], ['all', 'Всё сразу']];
    function genSheet(fill) {
      const topic = h('input.input', { placeholder: 'Тема: «Present Perfect», «Клетка», «SQL JOIN», «Столицы Европы»…', maxlength: 300 });
      const level = h('input.input.sm', { placeholder: 'Уровень, пожелания (необязательно): «для новичка», «как к экзамену», «с примерами из жизни»', maxlength: 300 });
      let kind = 'test';
      const seg = h('div.seg', KINDS.map(([k, l]) => h('button' + (k === kind ? '.on' : ''), { type: 'button', onclick: (e) => { kind = k; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } }, l)));
      const go = (close) => {
        const t = topic.value.trim(); if (!t) { topic.focus(); return; }
        close();
        const what = { test: 'Сделай только тест (вариант 1).', cards: 'Сделай только колоду карточек (вариант 2), 20–40 карточек.', lecture: 'Сделай только лекцию (вариант 3).', all: 'Сделай массив из трёх объектов: лекция, тест и карточки.' }[kind];
        W.ai.quick({ title: 'Учёба: ' + t, prompt: PROMPT.replace('ТЕМА', t) + '\n' + what + (level.value.trim() ? '\nПожелания: ' + level.value.trim() : ''),
          system: 'Ты методист и автор учебных материалов. Отвечай только JSON в указанном формате, без пояснений. Факты — проверенные, объяснения — понятные.',
          apply: () => [fill ? { label: 'Вставить в импорт', icon: 'down', run: (r) => fill(r) } : { label: 'Импортировать', icon: 'upload', run: async (r) => {
            const x = await api.post('learn/import', { text: r });
            if (!x.imported) throw new Error((x.results[0] && x.results[0].errors.join('; ')) || 'Не получилось разобрать ответ');
            W.toast('Готово: ' + x.results.filter((y) => !y.errors.length).map((y) => y.title).join(', '), 'ok');
            await loadHome();
            const first = x.results.find((y) => !y.errors.length);
            if (first) { if (first.note) W.go('#/m/notes/' + first.note); else openItem(first.id); }
          } }] });
      };
      const sh = W.sheet({ title: 'Сгенерировать материалы', body: h('div.ln-form', topic, seg, level), actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сгенерировать', kind: 'primary', icon: 'sparkles', onClick: (c) => go(c) }] });
      topic.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(sh.close); } });
    }
    const explain = (text) => W.ai && W.ai.quick({ title: 'Объяснение', prompt: 'Объясни просто и понятно, почему правильный ответ именно такой, и как это запомнить. Коротко, с примером.', text });
    function learnCtx() {
      const d = S.data;
      const base = d ? 'Учёба: уровень ' + d.game.level + ', ' + d.game.xp + ' опыта, серия ' + d.game.streak + ' дн., к повторению ' + d.srs.today + '.\nМатериалы:\n' + d.items.slice(0, 100).map((it) => '- id=' + it.id + ' ' + (it.kind === 'test' ? 'тест' : 'колода') + ' «' + it.title + '» (' + it.subject + ')').join('\n') : 'Учёба';
      const cur = S.screen === 'item' && S.item ? '\nОткрыт ' + (S.item.kind === 'test' ? 'тест' : 'колода') + ' id=' + S.item.id + ' «' + S.item.title + '».' : '';
      return { label: S.item && S.screen === 'item' ? '«' + S.item.title + '»' : 'Учёба', text: base + cur,
        chips: [{ label: 'Сделай тест по теме…', prompt: 'Сделай тест в «Учёбе» по теме: ' }, { label: 'Где у меня пробелы?', prompt: 'Посмотри мои ошибки в «Учёбе» и скажи, какие темы подтянуть и как.' }, { label: 'Карточки из ошибок', prompt: 'Сделай колоду карточек по темам, где я чаще всего ошибаюсь.' }] };
    }
    W.aiCtx.learn = learnCtx;
    const onAi = () => { if (S.screen === 'home') loadHome(); };
    document.addEventListener('ai:changed', onAi);
    function newDeck() {
      const title = h('input.input', { placeholder: 'Например: Английский — глаголы', maxlength: 200 });
      const subject = h('input.input', { placeholder: 'Предмет', maxlength: 80, list: 'ln-subjects' });
      const dl = h('datalist#ln-subjects', [...new Set((S.data ? S.data.items : []).map((x) => x.subject))].map((x) => h('option', { value: x })));
      W.sheet({ title: 'Новая колода', body: h('div.ln-form', h('label', 'Название', title), h('label', 'Предмет', subject, dl)),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
          const r = await act(() => api.post('learn/items', { kind: 'cards', title: title.value, subject: subject.value }));
          if (r) { close(); S.item = r; itemScreen(); loadHome(); }
        } }] });
    }
    function settingsSheet() {
      const st = S.data ? S.data.settings : { newPerDay: 20, goal: 50 };
      const np = h('input.input', { type: 'number', min: 0, max: 500, value: st.newPerDay });
      const goal = h('input.input', { type: 'number', min: 10, max: 5000, step: 10, value: st.goal });
      W.sheet({ title: 'Настройки учёбы', body: h('div.ln-form',
        h('label', 'Новых карточек в день', np, h('span.hint', 'Остальные новые подождут до завтра. В колоде можно взять «ещё»')),
        h('label', 'Цель дня, опыта', goal, h('span.hint', 'Повторение карточки — 2 опыта, вопрос теста — до 10, идеальный тест — +20')),
        h('p.hint', 'Учебный день начинается в 4 утра. В Telegram — /cards: повторять прямо в чате.')),
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        const r = await act(() => api.put('learn/settings', { newPerDay: +np.value, goal: +goal.value }), 'Сохранено');
        if (r) { close(); loadHome(); }
      } }] });
    }

    /* ---------- материал ---------- */
    async function openItem(id) {
      const it = await act(() => api.get('learn/items/' + id));
      if (!it) { home(); return; }
      S.item = it; itemScreen();
    }
    const back = (label, fn) => h('button.btn.ghost.sm.ln-back', { type: 'button', onclick: fn }, icon('left'), label);
    function itemMenu(btn, it) {
      W.menu(btn, [
        { icon: 'edit', label: 'Переименовать…', onClick: () => editItem(it) },
        { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => {
          if (!await W.confirm('Удалить «' + it.title + '»?', it.kind === 'test' ? 'Тест, история попыток и карточки ошибок удалятся.' : 'Колода и прогресс по её карточкам удалятся.', 'Удалить', true)) return;
          if (await act(() => api.del('learn/items/' + it.id), 'Удалено')) { S.item = null; S.screen = 'home'; loadHome(); }
        } },
      ]);
    }
    function editItem(it) {
      const title = h('input.input', { value: it.title, maxlength: 200 }), subject = h('input.input', { value: it.subject, maxlength: 80 });
      const desc = h('textarea.input', { rows: 3 }, it.description || '');
      const tl = it.kind === 'test' ? h('input.input', { type: 'number', min: 0, max: 600, value: it.timeLimit || '' , placeholder: 'без ограничения' }) : null;
      W.sheet({ title: 'Материал', body: h('div.ln-form', h('label', 'Название', title), h('label', 'Предмет', subject), h('label', 'Описание', desc), tl ? h('label', 'Время экзамена, минут', tl) : null),
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
          const r = await act(() => api.put('learn/items/' + it.id, { title: title.value, subject: subject.value, description: desc.value, ...(tl ? { timeLimit: +tl.value || null } : {}) }), 'Сохранено');
          if (r) { close(); S.item = r; itemScreen(); loadHome(); }
        } }] });
    }
    function itemScreen() {
      const it = S.item;
      S.screen = 'item'; setHash('i' + it.id);
      const more = h('button.icon-btn', { type: 'button', 'aria-label': 'Ещё', onclick: () => itemMenu(more, it) }, icon('more'));
      const head = h('div.ln-ihead', back('Учёба', () => { S.screen = 'home'; home(); loadHome(); }),
        h('div.ln-ititle', h('span.ln-tile-ic.' + it.kind, icon(it.kind === 'test' ? 'cap' : 'layers')), h('div', h('h2', it.title), h('span.faint', it.subject + (it.description ? ' · ' + it.description : '')))), more);
      show(head, it.kind === 'test' ? testHome(it) : deckHome(it));
    }
    function testHome(it) {
      const mk = it.deck.filter((c) => c.kind === 'mistake');
      const mkDue = mk.filter((c) => c.status === 'new' || c.due <= Date.now()).length;
      const kinds = {}; it.list.forEach((q) => { kinds[q.type] = (kinds[q.type] || 0) + 1; });
      return h('div.ln-test',
        h('div.ln-stats',
          h('div.glass', h('b', String(it.questions)), h('span', 'вопросов')),
          h('div.glass', h('b', it.best != null ? pct(it.best) : '—'), h('span', 'лучший результат')),
          h('div.glass', h('b', String(it.attempts)), h('span', 'попыток')),
          h('div.glass' + (it.mistakes ? '.warn' : ''), h('b', String(it.mistakes)), h('span', 'ошибок'))),
        h('div.ln-modes',
          h('button.glass.ln-mode', { type: 'button', onclick: () => startRun(it, 'practice') }, icon('cap'), h('b', 'Тренировка'), h('span.faint', 'Проверка после каждого ответа, с объяснением')),
          h('button.glass.ln-mode', { type: 'button', onclick: () => startRun(it, 'exam') }, icon('clock'), h('b', 'Экзамен'), h('span.faint', (it.timeLimit ? it.timeLimit + ' минут, ' : 'Без подсказок, ') + 'результат в конце')),
          h('button.glass.ln-mode', { type: 'button', disabled: !it.mistakes, onclick: () => startRun(it, 'mistakes') }, icon('refresh'), h('b', 'Работа над ошибками'), h('span.faint', it.mistakes ? plural(it.mistakes, ['вопрос', 'вопроса', 'вопросов']) + ', где ошибся в последний раз' : 'Ошибок нет — так держать')),
          h('button.glass.ln-mode', { type: 'button', disabled: !mk.length, onclick: () => startReview('i' + it.id, it.title) }, icon('layers'), h('b', 'Карточки ошибок'), h('span.faint', mk.length ? mk.length + ' в повторении' + (mkDue ? ', сейчас — ' + mkDue : '') : 'Сюда попадут вопросы, где ошибся'))),
        h('div.ln-kinds', Object.entries(kinds).map(([k, n]) => h('span.badge', QT[k] + ' · ' + n))),
        it.history.length ? h('section.ln-hist', h('h3', 'История'), it.history.map((a) => h('div.ln-hrow',
          h('span.ln-score.' + (a.score >= 0.85 ? 'ok' : a.score >= 0.5 ? 'warn' : 'bad'), pct(a.score)),
          h('span', { practice: 'Тренировка', exam: 'Экзамен', mistakes: 'Ошибки' }[a.mode] + ' · ' + a.correct + ' из ' + a.total),
          h('span.faint', (a.seconds ? mmss(a.seconds) + ' · ' : '') + '+' + a.xp + ' опыта · ' + new Date(a.finished).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))))) : null);
    }
    function deckHome(it) {
      const st = it.cards, q = h('input.input.ln-dsearch', { type: 'search', placeholder: 'Поиск по карточкам' });
      const list = h('div.ln-cards');
      const STATUS = { new: 'новая', learning: 'учу', mature: 'выучена' };
      const paint = () => {
        const s = q.value.trim().toLowerCase();
        const rows = it.deck.filter((c) => !s || (c.front + ' ' + c.back).toLowerCase().includes(s));
        list.replaceChildren(...rows.slice(0, 500).map((c) => {
          const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия', onclick: () => W.menu(more, [
            { icon: 'edit', label: 'Изменить', onClick: () => cardSheet(it, c) },
            { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => { const r = await act(() => api.del('learn/cards/' + c.id)); if (r) openItem(it.id); } }]) }, icon('more'));
          return h('div.ln-card', h('div.ln-card-f', c.front), h('div.ln-card-b', c.back, c.example ? h('i.faint', c.example) : null),
            h('span.badge.ln-st.' + c.status, c.kind === 'mistake' ? 'ошибка' : STATUS[c.status]), more);
        }), rows.length ? null : h('p.faint.ln-none', it.deck.length ? 'Ничего не найдено' : 'Пока пусто — добавь первую карточку'));
      };
      q.oninput = W.debounce(paint, 120);
      const rev = h('input', { type: 'checkbox', checked: it.reverse, onchange: async () => { const r = await act(() => api.put('learn/items/' + it.id, { reverse: rev.checked }), rev.checked ? 'Добавлены обратные карточки' : 'Обратные карточки убраны'); if (r) { S.item = r; itemScreen(); } else rev.checked = !rev.checked; } });
      paint();
      return h('div.ln-deck',
        h('div.ln-stats',
          h('div.glass', h('b', String(st.total)), h('span', 'карточек')),
          h('div.glass', h('b', String(st.due + Math.min(st.new, S.data ? S.data.srs.newLeft : st.new))), h('span', 'сейчас')),
          h('div.glass', h('b', String(st.mature)), h('span', 'выучено')),
          h('div.glass', h('b', pct(st.mastery)), h('span', 'освоено'))),
        h('div.ln-deck-bar',
          h('button.btn.primary', { type: 'button', disabled: !st.total, onclick: () => startReview('i' + it.id, it.title) }, icon('layers'), 'Учить'),
          h('button.btn', { type: 'button', onclick: () => cardSheet(it, null) }, icon('plus'), 'Карточка'),
          W.ai ? W.ai.button({ label: 'Ещё карточки', title: 'Колода «' + it.title + '»', text: () => 'Колода «' + it.title + '» (' + it.subject + '). Уже есть:\n' + it.deck.slice(0, 200).map((c) => '- ' + c.front + ' :: ' + c.back).join('\n'), actions: [
            { label: 'Добавить 10 новых карточек', icon: 'plus', prompt: 'Придумай 10 новых карточек для этой колоды по той же теме и в том же стиле, не повторяя существующие. Ответь только строками «- лицо :: оборот».', apply: () => [{ label: 'Добавить в колоду', icon: 'plus', run: (r) => addLines(it, r) }] },
            { label: 'Примеры к карточкам', icon: 'edit', chat: true, prompt: () => 'Добавь примеры использования к карточкам колоды id=' + it.id + ' «' + it.title + '», где их нет (learn_card_update).' },
            { label: 'Проверить на ошибки', icon: 'check', prompt: 'Проверь карточки на фактические ошибки и опечатки. Перечисли только проблемные с исправлением.' },
          ] }) : null,
          h('label.ln-rev', h('span', 'Обе стороны'), h('label.switch', rev, h('i'))), q),
        list);
    }
    async function addLines(it, text) {
      let n = 0;
      for (const l of String(text).split('\n')) {
        const m = /^\s*(?:[-*•]|\d+[.)])?\s*(.+?)\s+::\s+(.+)$/.exec(l);
        if (m) { await api.post('learn/items/' + it.id + '/cards', { front: m[1].trim(), back: m[2].trim() }); n++; }
      }
      if (!n) throw new Error('В ответе нет строк «лицо :: оборот»');
      W.toast('Добавлено карточек: ' + n, 'ok'); openItem(it.id);
    }
    function cardSheet(it, c) {
      const f = h('textarea.input', { rows: 2, placeholder: 'Вопрос, слово, термин' }, c ? c.front : '');
      const b = h('textarea.input', { rows: 3, placeholder: 'Ответ, перевод, определение' }, c ? c.back : '');
      const ex = h('input.input', { placeholder: 'Пример (необязательно)', value: c ? c.example || '' : '' });
      const hint = h('input.input', { placeholder: 'Подсказка (необязательно)', value: c ? c.hint || '' : '' });
      const save = async (close, again) => {
        const body = { front: f.value, back: b.value, example: ex.value, hint: hint.value };
        const r = await act(() => (c ? api.put('learn/cards/' + c.id, body) : api.post('learn/items/' + it.id + '/cards', body)), c ? 'Сохранено' : 'Добавлено');
        if (!r) return;
        if (again) { f.value = b.value = ex.value = hint.value = ''; f.focus(); S.item = await api.get('learn/items/' + it.id); return; }
        close(); openItem(it.id);
      };
      const s = W.sheet({ title: c ? 'Карточка' : 'Новая карточка', body: h('div.ln-form', h('label', 'Лицо', f), h('label', 'Оборот', b), ex, hint),
        onClose: () => { if (!c) openItem(it.id); },
        actions: c ? [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: (cl) => save(cl) }]
          : [{ label: 'Готово', kind: 'ghost' }, { label: 'Добавить ещё', kind: 'primary', icon: 'plus', onClick: (cl) => save(cl, true) }] });
      s.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(s.close, !c); } });
    }

    /* ---------- вопросы: отрисовка и ответ ---------- */
    // каждый рендер: { el, get() → ответ в формате сервера или null, lock(result) — показать верно/неверно }
    function render(q) {
      const wrap = h('div.ln-q');
      let get = () => null, lock = () => {};
      const pick = (multi, opts) => {
        const sel = new Set();
        const btns = opts.map(([label, val], i) => h('button.ln-opt', { type: 'button', onclick: () => {
          if (wrap.classList.contains('locked')) return;
          if (multi) { sel.has(val) ? sel.delete(val) : sel.add(val); } else { sel.clear(); sel.add(val); }
          btns.forEach((b, j) => b.classList.toggle('on', sel.has(opts[j][1])));
          wrap.dispatchEvent(new Event('answer'));
        } }, h('kbd', String(i + 1)), h('span', label)));
        wrap.append(h('div.ln-opts' + (multi ? '.multi' : ''), btns));
        wrap.pick = (i) => btns[i] && btns[i].click();
        return { btns, sel };
      };
      switch (q.type) {
        case 'single': case 'truefalse': {
          const opts = q.type === 'single' ? q.options.map((o, i) => [o, i]) : [['Верно', true], ['Неверно', false]];
          const p = pick(false, opts);
          get = () => (p.sel.size ? [...p.sel][0] : null);
          lock = () => p.btns.forEach((b, j) => { b.classList.toggle('right', opts[j][1] === q.answer); b.classList.toggle('wrong', p.sel.has(opts[j][1]) && opts[j][1] !== q.answer); });
          break;
        }
        case 'multiple': {
          wrap.append(h('div.hint', 'Отметь все верные'));
          const p = pick(true, q.options.map((o, i) => [o, i]));
          get = () => (p.sel.size ? [...p.sel] : null);
          lock = () => p.btns.forEach((b, j) => { b.classList.toggle('right', q.answer.includes(j)); b.classList.toggle('wrong', p.sel.has(j) && !q.answer.includes(j)); });
          break;
        }
        case 'input': {
          const inp = h('input.input.ln-in', { placeholder: 'Ответ', autocomplete: 'off', spellcheck: 'false', oninput: () => wrap.dispatchEvent(new Event('answer')) });
          wrap.append(inp); wrap.focusEl = inp;
          get = () => (inp.value.trim() ? inp.value : null);
          lock = (r) => { inp.readOnly = true; inp.classList.add(r ? r.status : ''); };
          break;
        }
        case 'order': {
          let cur = shuffle(q.items.map((_, i) => i));
          if (cur.every((v, i) => v === i) && cur.length > 1) cur = cur.slice(1).concat(cur[0]);
          const box = h('div.ln-order');
          const paintO = (res) => box.replaceChildren(...cur.map((v, i) => h('div.ln-orow' + (res ? (v === i ? '.right' : '.wrong') : ''),
            h('span.ln-onum', String(i + 1)), h('span.ln-otext', q.items[v]),
            res ? null : h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Выше', disabled: !i, onclick: () => { [cur[i - 1], cur[i]] = [cur[i], cur[i - 1]]; paintO(); } }, icon('up')),
            res ? null : h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Ниже', disabled: i === cur.length - 1, onclick: () => { [cur[i + 1], cur[i]] = [cur[i], cur[i + 1]]; paintO(); } }, icon('down')))));
          paintO();
          wrap.append(h('div.hint', 'Расставь стрелками по порядку'), box);
          get = () => cur.slice();
          lock = () => paintO(true);
          break;
        }
        case 'match': {
          const rights = q.pairs.map((p) => p[1]).concat(q.extra || []);
          const order = shuffle(rights.map((_, i) => i));
          const sels = q.pairs.map(() => h('select.input.ln-msel', { onchange: () => wrap.dispatchEvent(new Event('answer')) }, h('option', { value: '' }, '— выбери —'), order.map((i) => h('option', { value: i }, rights[i]))));
          wrap.append(h('div.ln-match', q.pairs.map((p, i) => h('div.ln-mrow', h('span.ln-mleft', p[0]), sels[i]))));
          get = () => (sels.some((s) => s.value !== '') ? sels.map((s) => (s.value === '' ? -1 : +s.value)) : null);
          lock = () => sels.forEach((s, i) => { s.disabled = true; s.classList.add(+s.value === i ? 'correct' : 'wrong'); });
          break;
        }
        case 'fill': {
          const ins = [];
          const line = h('div.ln-fill', q.parts.map((p, i) => {
            if (i % 2 === 0) return p;
            const inp = h('input.input.ln-fin', { autocomplete: 'off', spellcheck: 'false', size: Math.max(4, (q.blanks[(i - 1) / 2][0] || '').length + 1), oninput: () => wrap.dispatchEvent(new Event('answer')) });
            ins.push(inp); return inp;
          }));
          if (q.prompt) wrap.append(h('div.hint', q.prompt));
          wrap.append(line); wrap.focusEl = ins[0];
          get = () => (ins.some((x) => x.value.trim()) ? ins.map((x) => x.value) : null);
          lock = (r) => ins.forEach((x, i) => { x.readOnly = true; x.classList.add(r && r.per ? r.per[i] : ''); });
          break;
        }
      }
      return { el: wrap, get, lock: (r) => { wrap.classList.add('locked'); lock(r); } };
    }

    /* ---------- прохождение теста ---------- */
    async function startRun(it, mode) {
      let qs = it.list;
      if (mode === 'mistakes') { const m = await act(() => api.get('learn/items/' + it.id + '/mistakes')); if (!m || !m.questions.length) return; qs = m.questions; }
      S.run = { it, mode, qs, i: 0, answers: {}, checked: {}, started: Date.now(), deadline: mode === 'exam' && it.timeLimit ? Date.now() + it.timeLimit * 60e3 : null, views: {} };
      S.screen = 'run'; setHash('i' + it.id + '/' + mode);
      runScreen();
    }
    function runScreen() {
      const R = S.run, q = R.qs[R.i], exam = R.mode === 'exam';
      const v = R.views[q.id] || (R.views[q.id] = render(q));
      const fb = h('div.ln-fb');
      const timeEl = h('span.ln-time');
      const nav = exam ? h('div.ln-dots', R.qs.map((x, i) => h('button' + (i === R.i ? '.cur' : '') + (R.answers[x.id] != null ? '.done' : ''), { type: 'button', 'aria-label': 'Вопрос ' + (i + 1), onclick: () => { save(); R.i = i; runScreen(); } }))) : null;
      const save = () => { const a = v.get(); if (a == null) delete R.answers[q.id]; else R.answers[q.id] = a; };
      const last = R.i === R.qs.length - 1;
      const btn = h('button.btn.primary.ln-next', { type: 'button' });
      const prev = exam ? h('button.btn.ghost', { type: 'button', disabled: !R.i, onclick: () => { save(); R.i--; runScreen(); } }, icon('left'), 'Назад') : null;
      const skip = !exam ? h('button.btn.ghost', { type: 'button', onclick: () => { R.checked[q.id] = { status: 'skipped' }; next(); } }, 'Пропустить') : null;
      const next = () => { if (last) finishRun(); else { R.i++; runScreen(); } };
      const showFb = (r) => {
        v.lock(r);
        fb.replaceChildren(h('div.ln-fb-in.' + r.status,
          h('b', { correct: '✅ Верно!', partial: '🟡 Частично', wrong: '❌ Неверно', skipped: '⏭ Пропущено' }[r.status]),
          r.note ? h('div', r.note) : null,
          r.status !== 'correct' ? h('div', h('span.faint', 'Правильно: '), r.correct) : null,
          r.explanation ? md(r.explanation, '.ln-expl') : null));
        btn.replaceChildren(last ? 'Результат' : 'Дальше', icon('right'));
        if (skip) skip.hidden = true;
        btn.onclick = next;
      };
      if (exam) {
        btn.replaceChildren(last ? 'Завершить' : 'Дальше', icon(last ? 'check' : 'right'));
        btn.onclick = () => { save(); if (last) confirmFinish(); else { R.i++; runScreen(); } };
      } else if (R.checked[q.id]) showFb(R.checked[q.id]);
      else {
        btn.replaceChildren('Проверить', icon('check'));
        btn.disabled = v.get() == null;
        v.el.addEventListener('answer', () => { if (!R.checked[q.id]) btn.disabled = v.get() == null; });
        btn.onclick = async () => {
          if (R.checked[q.id]) return;
          save(); btn.disabled = true;
          const r = await act(() => api.post('learn/items/' + R.it.id + '/check', { question: q.id, response: R.answers[q.id] }));
          btn.disabled = false;
          if (!r) return;
          R.checked[q.id] = r; showFb(r);
        };
      }
      const prog = h('div.ln-prog', h('i', { style: 'width:' + Math.round((R.i / R.qs.length) * 100) + '%' }));
      const top = h('div.ln-rhead',
        h('button.icon-btn', { type: 'button', 'aria-label': 'Выйти', title: 'Выйти', onclick: async () => {
          if (Object.keys(R.answers).length && !await W.confirm('Выйти из теста?', 'Ответы не сохранятся.', 'Выйти', true)) return;
          S.run = null; itemScreen();
        } }, icon('x')),
        h('span.ln-rtitle', R.it.title), h('span.faint', (R.i + 1) + ' / ' + R.qs.length), timeEl);
      show(h('div.ln-run', top, prog, nav,
        h('div.glass.ln-qcard', h('div.ln-qmeta', h('span.badge', QT[q.type]), q.topic ? h('span.faint', q.topic) : null),
          q.type !== 'fill' ? md(q.text, '.ln-qtext') : null,
          q.code ? h('pre.ln-code', q.code.text || q.code) : null,
          v.el, q.hint && !exam ? h('details.ln-hint', h('summary', '💡 Подсказка'), q.hint) : null, fb),
        h('div.ln-rbar', prev, skip, h('span.spacer'), btn)));
      if (R.deadline) {
        const tick = () => { const left = Math.max(0, (R.deadline - Date.now()) / 1000); timeEl.textContent = '⏱ ' + mmss(left); timeEl.classList.toggle('low', left < 60); if (!left) { save(); stopTimer(); W.toast('Время вышло', 'bad'); finishRun(); } };
        tick(); timer = setInterval(tick, 500);
      }
      if (v.el.focusEl && !W.isPhone()) setTimeout(() => v.el.focusEl.focus(), 30);
      R.key = (e) => {
        if (e.target.matches('input, textarea, select') && e.key !== 'Enter') return;
        if (/^[1-9]$/.test(e.key) && v.el.pick && !v.el.classList.contains('locked')) { e.preventDefault(); v.el.pick(+e.key - 1); }
        else if (e.key === 'Enter' && !btn.disabled) { e.preventDefault(); btn.click(); }
      };
    }
    async function confirmFinish() {
      const R = S.run, left = R.qs.filter((q) => R.answers[q.id] == null).length;
      if (left && !await W.confirm('Завершить экзамен?', 'Без ответа: ' + left + '. Они засчитаются как пропущенные.', 'Завершить')) return;
      finishRun();
    }
    async function finishRun() {
      const R = S.run;
      if (!R || R.finishing) return;
      R.finishing = true; stopTimer();
      for (const q of R.qs) { const v = R.views[q.id]; if (v && R.answers[q.id] == null) { const a = v.get(); if (a != null && (R.mode === 'exam' || R.checked[q.id])) R.answers[q.id] = a; } }
      const before = S.data ? S.data.game.level : 1;
      const r = await act(() => api.post('learn/items/' + R.it.id + '/finish', { mode: R.mode, answers: R.answers, questions: R.qs.map((q) => q.id), seconds: (Date.now() - R.started) / 1000 }));
      R.finishing = false;
      if (!r) return;
      S.run = null; S.screen = 'result';
      if (S.data) S.data.game = r.game;
      resultScreen(r, R, r.game.level > before);
      loadHome();
    }
    function resultScreen(r, R, levelUp) {
      const qmap = Object.fromEntries(R.qs.map((q) => [q.id, q]));
      const mood = r.score >= 0.999 ? '🏆 Идеально!' : r.score >= 0.85 ? '🔥 Отлично!' : r.score >= 0.6 ? '👍 Неплохо' : '💪 Есть над чем поработать';
      const fmt = (q, resp) => {
        if (resp == null) return '—';
        switch (q.type) {
          case 'single': return q.options[resp] ?? '—';
          case 'multiple': return resp.map((i) => q.options[i]).join('; ');
          case 'truefalse': return resp ? 'Верно' : 'Неверно';
          case 'order': return resp.map((i) => q.items[i]).join(' → ');
          case 'match': { const rights = q.pairs.map((p) => p[1]).concat(q.extra || []); return q.pairs.map((p, i) => p[0] + ' — ' + (rights[resp[i]] ?? '?')).join('; '); }
          case 'fill': return resp.join(' | ');
          default: return String(resp);
        }
      };
      const wrong = r.details.filter((d) => d.status !== 'correct');
      show(h('div.ln-result',
        h('div.glass.ln-rhero', h('div.ln-big.' + (r.score >= 0.85 ? 'ok' : r.score >= 0.5 ? 'warn' : 'bad'), pct(r.score)),
          h('h2', mood), h('p.muted', r.correct + ' из ' + r.total + ' верно · +' + r.xp + ' опыта' + (R.mode === 'mistakes' ? ' (ошибки — вполовину)' : '')),
          levelUp ? h('div.ln-lvlup', '🎉 Новый уровень: ' + r.game.level + ' — ' + r.game.title) : null,
          wrong.length ? h('p.faint', 'Ошибки попали в карточки — вернутся на повторении.') : null,
          h('div.ln-rbtns',
            h('button.btn', { type: 'button', onclick: () => { S.screen = 'item'; openItem(R.it.id); } }, icon('left'), 'К тесту'),
            wrong.length ? h('button.btn', { type: 'button', onclick: async () => { const it = await act(() => api.get('learn/items/' + R.it.id)); if (it) { S.item = it; startRun(it, 'mistakes'); } } }, icon('refresh'), 'Работа над ошибками') : null,
            wrong.length && W.ai ? h('button.btn.ai-gen', { type: 'button', onclick: () => W.ai.drawer({ fresh: true, send: true, prompt: 'Разбери мои ошибки в этом тесте: что я не понял, объясни каждую тему простыми словами и дай совет, как запомнить.', context: { label: 'Тест «' + R.it.title + '»', text: wrong.map((d) => { const q = qmap[d.id]; return '- ' + (q.type === 'fill' ? q.parts.join('___') : q.text) + ' | мой ответ: ' + fmt(q, d.response) + ' | правильно: ' + d.correct; }).join('\n') } }) }, icon('sparkles'), 'Разобрать с ИИ') : null,
            h('button.btn.primary', { type: 'button', onclick: () => startRun(R.it, R.mode === 'mistakes' ? 'practice' : R.mode) }, icon('play'), 'Ещё раз'))),
        h('section.ln-details', h('h3', 'Разбор'), r.details.map((d, i) => {
          const q = qmap[d.id];
          return h('details.ln-det.' + d.status, { open: d.status !== 'correct' && i < 30 },
            h('summary', h('span.ln-det-ic', { correct: '✅', partial: '🟡', wrong: '❌', skipped: '⏭' }[d.status]), h('span', q.type === 'fill' ? q.parts.join('___') : q.text)),
            h('div.ln-det-b', h('div', h('span.faint', 'Твой ответ: '), fmt(q, d.response)), d.status !== 'correct' ? h('div', h('span.faint', 'Правильно: '), d.correct) : null,
              d.note ? h('div.faint', d.note) : null, d.explanation ? md(d.explanation, '.ln-expl') : null,
              d.status !== 'correct' && W.ai ? h('button.ai-btn', { type: 'button', onclick: () => explain('Вопрос: ' + (q.type === 'fill' ? q.parts.join('___') : q.text) + '\nМой ответ: ' + fmt(q, d.response) + '\nПравильно: ' + d.correct + (d.explanation ? '\nПояснение из теста: ' + d.explanation : '')) }, icon('sparkles'), h('span', 'Объясни')) : null));
        }))));
    }

    /* ---------- повторение карточек ---------- */
    async function startReview(src, title, extraNew) {
      const q = await act(() => api.get('learn/queue' + (src || extraNew ? '?' + new URLSearchParams({ ...(src ? { src } : {}), ...(extraNew ? { extraNew } : {}) }) : '')));
      if (!q) return;
      S.review = { src, title, cards: q.cards, i: 0, done: 0, again: 0, flipped: false, stats: q.stats };
      S.screen = 'review'; setHash('review' + (src ? '/' + src : ''));
      reviewScreen();
    }
    function reviewScreen() {
      const V = S.review, c = V.cards[V.i];
      const top = h('div.ln-rhead', h('button.icon-btn', { type: 'button', 'aria-label': 'Закончить', title: 'Закончить', onclick: leaveReview }, icon('x')),
        h('span.ln-rtitle', V.title || 'Повторение'), h('span.faint', c ? (V.done + 1) + ' / ' + (V.done + V.cards.length - V.i) : ''));
      const prog = h('div.ln-prog', h('i', { style: 'width:' + (V.cards.length ? Math.round((V.done / (V.done + V.cards.length - V.i)) * 100) : 100) + '%' }));
      if (!c) {
        V.key = null;
        const g = S.data ? S.data.game : null;
        show(h('div.ln-run', top, prog, h('div.glass.ln-donecard', h('div.ln-big.ok', '🎉'), h('h2', V.done ? 'Готово! Повторено ' + V.done : 'Здесь сейчас нечего повторять'),
          h('p.muted', (V.done ? '+' + V.done * 2 + ' опыта' : '') + (g && g.streak ? ' · 🔥 серия ' + g.streak : '') + (V.stats.tomorrow ? ' · завтра ждут ' + V.stats.tomorrow : '')),
          h('div.ln-rbtns', h('button.btn', { type: 'button', onclick: leaveReview }, icon('left'), 'Готово'),
            V.stats.new > 0 ? h('button.btn.primary', { type: 'button', onclick: () => startReview(V.src, V.title, 10) }, icon('plus'), 'Ещё 10 новых') : null))));
        return;
      }
      const flip = () => { if (!V.flipped) { V.flipped = true; reviewScreen(); } };
      const rate = async (g) => {
        if (V.busy) return; V.busy = true;
        const r = await act(() => api.post('learn/cards/' + c.id + '/review', { grade: g }));
        V.busy = false;
        if (!r) return;
        V.done++; V.flipped = false;
        if (g === 1) { V.cards.push({ ...c, status: 'learning', preview: { 1: '10 мин', 2: '10 мин', 3: 'завтра', 4: c.preview[4] } }); V.again++; }
        V.i++;
        if (S.data) { S.data.game.today += 2; }
        reviewScreen();
      };
      const card = h('div.glass.ln-flash' + (V.flipped ? '.flipped' : ''), { onclick: flip },
        h('div.ln-fmeta', h('span.badge.ln-st.' + c.status, { new: 'новая', learning: 'учу', mature: 'выучена' }[c.status]), h('span.faint', c.title)),
        md(c.front, '.ln-front'),
        c.hint && !V.flipped ? h('div.faint.ln-fhint', '💡 ' + c.hint) : null,
        V.flipped ? h('div.ln-backw', h('hr'), md(c.back, '.ln-back'), c.example ? md(c.example, '.ln-ex') : null,
          W.ai ? h('button.ai-btn.ln-explain', { type: 'button', onclick: (e) => { e.stopPropagation(); explain('Карточка: ' + c.front + '\nОтвет: ' + c.back + (c.example ? '\nПример: ' + c.example : '')); } }, icon('sparkles'), h('span', 'Объясни подробнее')) : null) : h('div.faint.ln-tap', W.isPhone() ? 'Нажми, чтобы увидеть ответ' : 'Пробел — показать ответ'));
      const bar = V.flipped
        ? h('div.ln-grades', GRADES.map(([g, label, cls]) => h('button.ln-grade.' + cls, { type: 'button', onclick: () => rate(g) }, h('b', label), h('span', c.preview[g]), W.isPhone() ? null : h('kbd', String(g)))))
        : h('div.ln-grades', h('button.btn.primary.ln-show', { type: 'button', onclick: flip }, icon('eye'), 'Показать ответ'));
      show(h('div.ln-run', top, prog, card, bar));
      V.key = (e) => {
        if (e.target.matches('input, textarea, select')) return;
        if ((e.key === ' ' || e.key === 'Enter') && !V.flipped) { e.preventDefault(); flip(); }
        else if (V.flipped && /^[1-4]$/.test(e.key)) { e.preventDefault(); rate(+e.key); }
        else if (V.flipped && e.key === ' ') { e.preventDefault(); rate(3); }
      };
    }
    function leaveReview() {
      const V = S.review; S.review = null;
      if (V && V.src && V.src[0] === 'i') { openItem(+V.src.slice(1)); loadHome(); return; }
      S.screen = 'home'; home(); loadHome();
    }

    /* ---------- клавиши, адрес, жизнь вкладки ---------- */
    const onKey = (e) => {
      if (!W.isActivePane(page) || document.querySelector('.overlay') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (S.screen === 'review' && S.review && S.review.key) S.review.key(e);
      else if (S.screen === 'run' && S.run && S.run.key) S.run.key(e);
    };
    addEventListener('keydown', onKey);
    W.learnApi = { review: (src, title) => startReview(src, title), import: () => importSheet(), open: (id) => openItem(id), home: () => { S.screen = 'home'; home(); loadHome(); } };
    (async () => {
      const m = /^i(\d+)|^review(?:\/([in]\d+))?$/.exec(decodeURIComponent(sub || ''));
      home(); await loadHome();
      if (m && m[1]) openItem(+m[1]);
      else if (m) startReview(m[2] || null);
    })();
    return {
      el: page, title: 'Учёба',
      tabTitle: () => (S.screen === 'review' ? 'Повторение' : S.screen === 'run' && S.run ? S.run.it.title : S.screen === 'item' && S.item ? S.item.title : ''),
      onShow: () => { if (S.screen === 'home') loadHome(); },
      destroy: () => { removeEventListener('keydown', onKey); stopTimer(); W.learnApi = null; document.removeEventListener('ai:changed', onAi); if (W.aiCtx.learn === learnCtx) delete W.aiCtx.learn; },
    };
  };

  /* ---------- Ctrl+K ---------- */
  W.learnCommands = function () {
    const go = (fn) => () => { W.go('#/m/learn'); setTimeout(() => W.learnApi && fn(W.learnApi), 300); };
    return [
      { group: 'Учёба', icon: 'layers', label: 'Повторить карточки', hint: C.due ? String(C.due) : '', run: () => W.go('#/m/learn/review') },
      { group: 'Учёба', icon: 'upload', label: 'Импорт теста или карточек', run: go((a) => a.import()) },
      ...C.items.slice(0, 200).map((it) => ({ group: 'Учёба', icon: it.kind === 'test' ? 'cap' : 'layers', label: it.title, hint: it.subject, run: go((a) => a.open(it.id)) })),
    ];
  };
})();
