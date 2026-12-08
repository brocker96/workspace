// Раздел «ИИ»: список чатов (поиск, закрепить, переименовать, удалить) + чат на всю ширину,
// настройки: ключи провайдеров (Claude, ChatGPT, Gemini, DeepSeek, Grok, Kimi, Qwen, GLM, GitHub Models и др.),
// модель по умолчанию, глубина размышлений, разделы для агента, свои пожелания, автоподтверждение.
(function () {
  const { h, icon, api } = W;
  const A = W.ai;
  W.modViews = W.modViews || {};
  const C = { chats: [] };

  W.modViews.ai = function (sub) {
    const page = h('div.page.ai-page');
    const search = h('input.input.sm', { placeholder: 'Поиск по чатам…', 'aria-label': 'Поиск по чатам', autocomplete: 'off' });
    const list = h('div.ai-list');
    const side = h('aside.ai-side.glass', h('div.ai-side-top', h('button.btn.primary.sm.grow', { type: 'button', onclick: () => select(null) }, icon('plus'), 'Новый чат'),
      W.isGuest() ? null : h('button.icon-btn.sm', { type: 'button', title: 'Ключи и настройки ИИ', 'aria-label': 'Настройки ИИ', onclick: () => W.aiSettings() }, icon('settings'))), search, list);
    let activeId = sub ? +sub : null;
    const panel = A.panel({ module: '', onChat: (c) => { activeId = c ? c.id : null; setHash(); if (c) { const i = C.chats.findIndex((x) => x.id === c.id); const v = { ...c }; delete v.messages; if (i >= 0) C.chats[i] = { ...C.chats[i], ...v }; else C.chats.unshift(v); } paintList(); } });
    const main = h('section.ai-main.glass', panel.el);
    page.append(h('div.ai-layout', side, main));
    A.pageHead = (p) => [
      h('button.icon-btn.sm.ai-back', { type: 'button', title: 'К списку чатов', onclick: () => page.classList.remove('chat-open') }, icon('left')),
      p.chat ? h('button.icon-btn.sm', { type: 'button', title: 'Чат', 'aria-label': 'Меню чата', onclick: (e) => chatMenu(e.currentTarget, p.chat) }, icon('more')) : null,
    ];

    function setHash() {
      const hash = '#/m/ai' + (activeId ? '/' + activeId : '');
      // адрес меняем, только если эта вкладка сейчас открыта (фоновая догрузка не должна уводить адрес)
      if (location.hash !== hash && /^#\/m\/ai(\/|\?|$)/.test(location.hash || '')) history.replaceState(null, '', hash);
      const t = W.tabs && W.tabs.list().find((x) => x.key === 'm:ai');
      if (t) t.hash = hash;
    }
    async function loadList() {
      try { C.chats = await api.get('ai/chats' + (search.value.trim() ? '?q=' + encodeURIComponent(search.value.trim()) : '')); } catch (e) { W.toast(e.message, 'bad'); }
      paintList();
    }
    function paintList() {
      if (!C.chats.length) { list.replaceChildren(h('p.faint.ai-list-empty', search.value.trim() ? 'Ничего не нашлось' : 'Чатов пока нет — начни новый')); return; }
      list.replaceChildren(...C.chats.map((c) => h('button.ai-li' + (c.id === activeId ? '.on' : ''), { type: 'button', onclick: () => select(c.id), oncontextmenu: (e) => { e.preventDefault(); chatMenu(e.currentTarget, c); } },
        h('span.ai-li-t', c.pinned ? icon('sparkles') : null, h('b.ellipsis', c.title)),
        h('span.ai-li-m.faint', h('span.ellipsis', c.model || '—'), h('span', W.ago(c.updated))),
        c.pending && c.pending.waiting && c.pending.waiting.length ? h('span.badge.warn', 'ждёт') : null)));
    }
    function chatMenu(anchor, c) {
      W.menu(anchor, [
        { icon: 'edit', label: 'Переименовать', onClick: () => rename(c) },
        { icon: 'sparkles', label: c.pinned ? 'Открепить' : 'Закрепить', onClick: async () => { await api.put('ai/chats/' + c.id, { pinned: !c.pinned }).catch((e) => W.toast(e.message, 'bad')); loadList(); } },
        { icon: 'layers', label: 'Сжать контекст сейчас', onClick: async () => { if (c.id !== activeId) await select(c.id); panel.compactNow(); } },
        c.memoryUpto ? { icon: 'note', label: 'Сводка для модели', onClick: () => panel.memSheet() } : null,
        { icon: 'download', label: 'Скачать как markdown', onClick: () => exportMd(c.id) },
        { icon: 'note', label: 'Сохранить в заметки', onClick: () => toNote(c.id) },
        '-',
        { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => {
          if (!(await W.confirm('Удалить чат?', '«' + c.title + '» и вся его история удалятся насовсем.', 'Удалить', true))) return;
          try { await api.del('ai/chats/' + c.id); } catch (e) { W.toast(e.message, 'bad'); return; }
          if (activeId === c.id) select(null);
          loadList();
        } },
      ]);
    }
    function rename(c) {
      const inp = h('input.input', { value: c.title, maxlength: 120 });
      W.sheet({ title: 'Название чата', body: inp, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        try { await api.put('ai/chats/' + c.id, { title: inp.value }); close(); if (c.id === activeId) panel.reload(); loadList(); } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
    }
    async function asMd(id) {
      const c = await api.get('ai/chats/' + id);
      return '# ' + c.title + '\n\n' + c.messages.filter((m) => m.role !== 'tool' && (m.text || (m.tools || []).length)).map((m) => m.role === 'user' ? '**Я:** ' + m.text
        : '**ИИ' + (m.model ? ' (' + m.model + ')' : '') + ':** ' + m.text + ((m.tools || []).length ? '\n\n' + m.tools.map((t) => '- ⚡ `' + t.name + '`').join('\n') : '')).join('\n\n---\n\n');
    }
    async function exportMd(id) { try { const t = await asMd(id); W.download('chat-' + id + '.md', t); } catch (e) { W.toast(e.message, 'bad'); } }
    async function toNote(id) {
      try {
        const t = await asMd(id);
        const n = await api.post('notes', { title: t.split('\n')[0].replace(/^# /, '') + ' (чат ИИ)', body: t.split('\n').slice(2).join('\n'), folder: 'ИИ' });
        W.toast('Сохранено в заметки', 'ok');
        if (n && n.id) W.go('#/m/notes/' + n.id);
      } catch (e) { W.toast(e.message, 'bad'); }
    }
    async function select(id) { activeId = id; page.classList.add('chat-open'); const p = panel.open(id); paintList(); if (!id) setTimeout(() => panel.focus(), 50); await p; }
    search.addEventListener('input', W.debounce(loadList, 250));
    const onCh = () => loadList();
    document.addEventListener('ai:changed', onCh);

    loadList();
    panel.open(activeId);
    if (activeId) page.classList.add('chat-open');
    // первый запуск без ключей — сразу настройки
    A.load().then((s) => { if (!s.providers.some((p) => p.on)) W.aiSettings(); }).catch(() => {});
    return { el: page, title: 'ИИ', tabTitle: () => (panel.chat ? panel.chat.title.slice(0, 24) : ''), tabBusy: () => panel.busy,
      onShow: () => { A.load(true).then(() => panel.refresh()).catch(() => {}); }, destroy: () => { panel.destroy(); document.removeEventListener('ai:changed', onCh); } };
  };

  /* ---------- настройки ---------- */
  const EFFORT = [['', 'По умолчанию'], ['low', 'Быстро'], ['medium', 'Средне'], ['high', 'Глубоко'], ['xhigh', 'Очень глубоко'], ['max', 'Максимум']];
  W.aiSettings = async function () {
    if (W.isGuest()) { W.toast('Ключи и модели ИИ настраивает владелец', 'bad'); return; }
    let S;
    try { S = await A.load(true); } catch (e) { W.toast(e.message, 'bad'); return; }
    const body = h('div.ai-set');
    const save = async (patch) => { try { S = A.set(await api.put('ai/settings', patch)); } catch (e) { W.toast(e.message, 'bad'); } };
    function provRow(p) {
      const key = W.passwordInput({ placeholder: p.hasKey ? 'сохранён ключ …' + p.last4 + ' — введи новый, чтобы заменить' : p.noKey ? 'ключ не нужен' : 'вставь API-ключ', autocomplete: 'off' });
      const base = h('input.input.sm.mono', { value: p.base, placeholder: p.defaultBase, spellcheck: 'false' });
      const models = h('div.ai-models');
      const paintModels = () => models.replaceChildren(...(p.models.length ? [h('div.faint', 'Звёздочка — в избранное (будут сверху в выборе модели):'), h('div.ai-mlist', p.models.slice(0, 300).map((m) => {
        const fav = p.favorites.includes(m);
        return h('button.ai-m' + (fav ? '.on' : ''), { type: 'button', onclick: async () => {
          const favorites = fav ? p.favorites.filter((x) => x !== m) : [...p.favorites, m];
          try { S = A.set(await api.put('ai/providers/' + p.id, { favorites })); p = S.providers.find((x) => x.id === p.id); paintModels(); } catch (e) { W.toast(e.message, 'bad'); }
        } }, icon(fav ? 'sparkles' : 'cube'), m);
      }))] : []));
      const st = () => h('span.badge' + (p.on ? (p.checked ? '.ok' : '.blue') : ''), p.on ? (p.checked ? 'работает' : p.noKey ? 'включён' : 'ключ …' + p.last4) : 'не подключён');
      const status = h('span', st());
      const saveBtn = h('button.btn.primary.sm', { type: 'button', onclick: async () => {
        const b = { base: base.value.trim() };
        if (key.input.value.trim()) b.key = key.input.value.trim();
        if (p.noKey) b.on = true;
        saveBtn.disabled = true;
        try { S = A.set(await api.put('ai/providers/' + p.id, b)); p = S.providers.find((x) => x.id === p.id); key.input.value = ''; key.input.placeholder = p.hasKey ? 'сохранён ключ …' + p.last4 : key.input.placeholder; status.replaceChildren(st()); await check(); }
        catch (e) { W.toast(e.message, 'bad'); }
        finally { saveBtn.disabled = false; }
      } }, icon('check'), 'Сохранить');
      async function check() {
        chk.disabled = true; chk.replaceChildren(h('i.ai-spin'), 'Проверяю…');
        try { const r = await api.post('ai/providers/' + p.id + '/check'); S = A.set(await api.get('ai/settings')); p = S.providers.find((x) => x.id === p.id); status.replaceChildren(st()); paintModels(); W.toast(p.name + ': ' + r.models.length + ' ' + W.plural(r.models.length, ['модель', 'модели', 'моделей']), 'ok'); }
        catch (e) { W.toast(p.name + ': ' + e.message, 'bad'); }
        finally { chk.disabled = false; chk.replaceChildren(icon('refresh'), 'Проверить'); }
      }
      const chk = h('button.btn.sm', { type: 'button', onclick: check }, icon('refresh'), 'Проверить');
      const del = h('button.btn.ghost.sm', { type: 'button', onclick: async () => {
        if (!(await W.confirm('Отключить ' + p.name + '?', 'Ключ удалится с сервера.', 'Отключить', true))) return;
        try { S = A.set(await api.put('ai/providers/' + p.id, { key: '', on: false })); p = S.providers.find((x) => x.id === p.id); status.replaceChildren(st()); } catch (e) { W.toast(e.message, 'bad'); }
      } }, icon('trash'), 'Отключить');
      const more = h('div.ai-prov-b', { hidden: true },
        p.note ? h('p.faint', p.note) : null,
        p.keyUrl ? h('a.ai-keyurl', { href: p.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('link'), 'Где взять ключ') : null,
        p.noKey ? null : h('label.field', h('span', 'API-ключ'), key),
        h('label.field', h('span', 'Адрес API (если пусто — стандартный)'), base),
        h('div.row.wrap', saveBtn, chk, p.on ? del : null), models);
      paintModels();
      const row = h('div.ai-prov' + (p.on ? '.on' : ''), h('button.ai-prov-h', { type: 'button', onclick: () => { more.hidden = !more.hidden; row.classList.toggle('open', !more.hidden); } },
        h('span.ai-prov-n', h('b', p.name), p.local ? h('span.faint', 'на своём компьютере') : null), status, icon('down')), more);
      return row;
    }
    const defBox = h('div.ai-def');
    function paintDef() {
      const on = A.settings.providers.filter((p) => p.on);
      const defProv = h('select.input.sm', { 'aria-label': 'Провайдер по умолчанию' }, h('option', { value: '' }, '—'), on.map((p) => h('option', { value: p.id, selected: p.id === A.settings.provider }, p.name)));
      const defModel = h('input.input.sm.mono', { value: A.settings.model, placeholder: 'например claude-opus-5-5', list: 'ai-models-dl', spellcheck: 'false', 'aria-label': 'Модель по умолчанию' });
      const dl = h('datalist#ai-models-dl', [...new Set(on.flatMap((p) => [...p.favorites, ...(p.suggest ? [p.suggest] : []), ...p.models]))].slice(0, 400).map((m) => h('option', { value: m })));
      defProv.addEventListener('change', () => { const p = on.find((x) => x.id === defProv.value); save({ provider: defProv.value, model: p && p.suggest ? p.suggest : (p && p.models[0]) || defModel.value.trim() }).then(paintDef); });
      defModel.addEventListener('change', () => save({ model: defModel.value.trim() }));
      defBox.replaceChildren(defProv, defModel, dl);
    }
    document.addEventListener('ai:settings', paintDef);
    function draw() {
      const effort = h('div.seg', EFFORT.map(([v, l]) => h('button' + ((S.effort || '') === v ? '.on' : ''), { type: 'button', onclick: async (e) => { await save({ effort: v }); e.currentTarget.parentNode.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', EFFORT[i][0] === v)); } }, l)));
      const sw = (on, fn) => { const i = h('input', { type: 'checkbox', checked: on, onchange: () => fn(i.checked) }); return h('label.switch', i, h('i')); };
      const mods = h('div.ai-mods', Object.entries(S.allModules).map(([id, name]) => h('label.ai-mod', sw(S.modules.includes(id), (v) => save({ modules: v ? [...S.modules, id] : S.modules.filter((x) => x !== id) })), h('span', name),
        h('span.faint', S.tools.filter((t) => t.mod === id).length + ' действий'))));
      const instr = h('textarea.input.ai-instr', { rows: 4, placeholder: 'Например: «Отвечай коротко. Задачи ставь в проект Работа. Я на Ubuntu, сервер Minecraft — «survival».»' }, S.instructions);
      instr.addEventListener('change', () => save({ instructions: instr.value }));
      const memBox = h('div.ai-memlist');
      const paintMem = async () => {
        let list = []; try { list = await api.get('ai/memory'); } catch { /* */ }
        const add = h('input.input.sm', { placeholder: 'Добавить факт сам: «Сервер Minecraft называется survival»', maxlength: 1000 });
        const addIt = async () => { if (!add.value.trim()) return; try { await api.post('ai/memory', { text: add.value }); paintMem(); } catch (e) { W.toast(e.message, 'bad'); } };
        add.addEventListener('keydown', (e) => { if (e.key === 'Enter') addIt(); });
        memBox.replaceChildren(h('div.ai-mem-h', h('b', 'Что ИИ помнит о тебе'), h('span.faint', list.length ? list.length + ' ' + W.plural(list.length, ['факт', 'факта', 'фактов']) + ' — видны всем моделям во всех чатах' : 'пока ничего — ИИ запоминает сам, или добавь')),
          ...list.map((m) => h('div.ai-mem', h('span.grow', m.text), h('span.faint', W.ago(m.updated)),
            h('button.icon-btn.sm', { type: 'button', title: 'Изменить', onclick: () => { const t = h('textarea.input', { rows: 3 }, m.text); W.sheet({ title: 'Факт', body: t, actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (c) => { try { await api.put('ai/memory/' + m.id, { text: t.value }); c(); paintMem(); } catch (e) { W.toast(e.message, 'bad'); } } }] }); } }, icon('edit')),
            h('button.icon-btn.sm', { type: 'button', title: 'Забыть', onclick: async () => { await api.del('ai/memory/' + m.id).catch(() => {}); paintMem(); } }, icon('trash')))),
          h('div.ai-per-add', add, h('button.btn.sm', { type: 'button', onclick: addIt }, icon('plus'), 'Запомнить')));
      };
      paintMem();
      const personas = h('div.ai-pers');
      const paintPers = () => {
        const P = A.settings.personas || {};
        const known = [...new Set(A.settings.providers.filter((p) => p.on).flatMap((p) => [...p.favorites, ...(p.suggest ? [p.suggest] : []), ...p.models]))];
        const add = h('input.input.sm.mono', { placeholder: 'модель, например claude-fable-5-2', list: 'ai-pers-dl', spellcheck: 'false', 'aria-label': 'Модель для характера' });
        const open = async (m) => { await A.personaSheet(m); paintPers(); };
        personas.replaceChildren(
          ...Object.entries(P).map(([m, t]) => h('button.ai-per', { type: 'button', onclick: () => open(m) }, icon('user'), h('span.ai-per-b', h('b', m), h('span.faint.ellipsis', t)), icon('edit'))),
          h('div.ai-per-add', add, h('datalist#ai-pers-dl', known.filter((m) => !P[m]).map((m) => h('option', { value: m }))),
            h('button.btn.sm', { type: 'button', onclick: () => { const m = add.value.trim(); if (m) open(m); else add.focus(); } }, icon('plus'), 'Задать характер')));
      };
      paintPers();
      const tools = h('details.ai-toolsdoc', h('summary', 'Все действия агента (' + S.tools.length + ')'), Object.entries(S.allModules).map(([id, name]) => h('div', h('h5', name),
        h('ul', S.tools.filter((t) => t.mod === id).map((t) => h('li', h('code', t.name), t.danger ? h('span.badge.warn', 'с подтверждением') : null, ' ', t.description))))));
      body.replaceChildren(
        h('h4.ai-set-h', 'Провайдеры'),
        h('p.faint', 'Ключи хранятся на твоём сервере в зашифрованном виде и наружу не отдаются — видны только последние 4 символа. Адрес API можно поменять (прокси, свой сервер, Azure и т. п.) — кнопка «Проверить» загрузит список моделей.'),
        h('div.ai-provs', S.providers.slice().sort((a, b) => (b.on - a.on)).map(provRow)),
        h('h4.ai-set-h', 'Модель по умолчанию'),
        defBox,
        h('p.faint', 'В каждом чате модель можно сменить на любую — история сохранится и перейдёт к новой модели.'),
        h('h4.ai-set-h', 'Глубина размышлений'), effort,
        h('p.faint', 'Для моделей, которые это умеют (Claude и др.). Глубже — умнее, но дольше и дороже.'),
        h('h4.ai-set-h', 'Что агенту можно трогать'), mods,
        h('div.ai-sw', sw(S.autoApprove, (v) => save({ autoApprove: v })), h('div', h('b', 'Не спрашивать разрешения'), h('div.faint', 'Удаление, отправка писем, команды на сервере — сразу, без кнопки «Разрешить». Включай, только если доверяешь модели.'))),
        h('div.ai-sw', sw(S.fallbacks, (v) => save({ fallbacks: v })), h('div', h('b', 'Запасная модель Claude при отказе'), h('div.faint', 'Если новая модель Claude откажется отвечать, Anthropic сам переспросит другой моделью. Стоит как обычный запрос к ней.'))),
        h('h4.ai-set-h', 'Память и контекст'),
        h('p.faint', 'Вся переписка хранится целиком. Когда разговор становится длинным, ИИ сам сжимает раннюю часть в сводку — модели уходят сводка и свежие сообщения. Поэтому модель можно сменить посреди задачи (например, Gemini → Fable 5.2): новая получит историю, сводку и память, а характер и промпт — свои.'),
        h('div.seg', Object.entries(S.contexts).map(([k, v]) => h('button' + ((S.context || 'medium') === k ? '.on' : ''), { type: 'button', title: v.name, onclick: async (e) => { const b = e.currentTarget; await save({ context: k }); b.parentNode.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); } }, v.name.split(' (')[0]))),
        h('p.faint', 'Сколько истории отдавать модели до уборки. «Много» — для моделей с большим контекстом (Claude, Gemini, GPT); чем меньше — тем дешевле.'),
        memBox,
        h('h4.ai-set-h', 'Характер моделей'),
        h('p.faint', 'У каждой модели — своё настроение и манера: например, Opus 5.5 тёплый и дружелюбный, а Fable — холодный и краткий. Работает в чате, кнопках ✨ и Telegram.'),
        personas,
        h('h4.ai-set-h', 'Пожелания для всех моделей'), instr, tools);
    }
    draw(); paintDef();
    W.sheet({ title: 'Настройки ИИ', wide: true, body, onClose: () => { document.removeEventListener('ai:settings', paintDef); document.dispatchEvent(new CustomEvent('ai:settings')); } });
  };

  /* ---------- Ctrl+K ---------- */
  W.aiCommands = function () {
    return [
      { group: 'ИИ', icon: 'sparkles', label: 'Спросить ИИ (Ctrl+J)', run: () => A.drawer() },
      { group: 'ИИ', icon: 'plus', label: 'ИИ: новый чат', run: () => W.go('#/m/ai', true) },
      { group: 'ИИ', icon: 'settings', label: 'ИИ: ключи и модели', run: () => W.aiSettings() },
      ...C.chats.slice(0, 50).map((c) => ({ group: 'ИИ', icon: 'clock', label: c.title, hint: c.model, searchOnly: true, run: () => W.go('#/m/ai/' + c.id, true) })),
    ];
  };
})();
