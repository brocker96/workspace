// SpryzenAI в интерфейсе: поток ответа (SSE), чат-панель (на странице и в шторке Ctrl+J), выбор подмодели (Flash/Spark/Omen),
// карточки действий агента и «Разрешить / Отклонить», разовые ✨-действия над текстом в любом разделе.
// Разделы сообщают, что сейчас на экране: W.aiCtx[модуль] = () => ({ label, text, chips: [{ label, prompt }] }).
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  const MOD_IC = { notes: 'note', tasks: 'tasks', learn: 'cap', files: 'folder', monitor: 'activity', servers: 'server', mail: 'mail', vpn: 'vpn' };
  W.aiCtx = W.aiCtx || {};
  // подсказка, которая ждёт продолжения («…по теме: ») — не отправляем сразу, а ставим в поле
  const OPEN_END = /[:…]\s*$/;

  /* ---------- настройки (кэш) ---------- */
  const A = (W.ai = { settings: null });
  A.load = async (force) => { if (!A.settings || force) A.settings = await api.get('ai/settings'); return A.settings; };
  A.set = (s) => { A.settings = s; document.dispatchEvent(new CustomEvent('ai:settings')); return s; };
  A.enabled = () => (A.settings ? A.settings.providers.filter((p) => p.on) : []);
  A.provName = (id) => { const p = A.settings && A.settings.providers.find((x) => x.id === id); return p ? p.name : id; };
  A.BRAND = 'SpryzenAI';
  A.TIERS = { flash: { name: 'Flash', icon: 'zap' }, omen: { name: 'Omen', icon: 'eye' }, spark: { name: 'Spark', icon: 'sparkles' } };
  A.tiers = () => (A.settings && A.settings.brand && A.settings.brand.tiers) || Object.entries(A.TIERS).map(([id, t]) => ({ id, ...t, blurb: '', ready: false }));
  A.defTier = () => (A.settings && A.settings.brand && A.settings.brand.tier) || 'spark';
  A.tierName = (id) => (A.TIERS[id] ? A.TIERS[id].name : '');
  A.ready = () => A.tiers().some((t) => t.ready);
  const toolInfo = (name) => (A.settings && A.settings.tools.find((t) => t.name === name)) || { name, mod: '', description: '' };

  /* ---------- поток ---------- */
  A.stream = async function (path, body, on, signal) {
    let r;
    try {
      r = await fetch('/api/' + path, { method: 'POST', credentials: 'same-origin', headers: { 'x-ws': '1', 'content-type': 'application/json' }, body: JSON.stringify(body || {}), signal });
    } catch (e) { if (signal && signal.aborted) return; throw new W.ApiError('Нет связи с сервером', 0, 'network'); }
    if (!/event-stream/.test(r.headers.get('content-type') || '')) {
      const d = await r.json().catch(() => ({}));
      if (r.status === 401 && d.code === 'auth' && W.onAuthLost) W.onAuthLost();
      throw new W.ApiError(d.error || 'Ошибка ' + r.status, r.status, d.code);
    }
    const rd = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const blk = buf.slice(0, i); buf = buf.slice(i + 2);
          const e = /^event: (.+)$/m.exec(blk), d = /^data: (.*)$/m.exec(blk);
          if (e && d) { let x; try { x = JSON.parse(d[1]); } catch { continue; } on(e[1], x); }
        }
      }
    } catch (e) { if (!(signal && signal.aborted)) throw e; }
  };

  /* ---------- markdown с [[ссылками]] на заметки ---------- */
  function mdInto(el, text) { el.innerHTML = W.md(text || ''); }
  async function followNote(title) {
    try { const r = await api.get('notes?q=' + encodeURIComponent(title)); const n = (r.notes || []).find((x) => x.title === title) || (r.notes || [])[0]; if (n) { W.closeSheets(); W.go('#/m/notes/' + n.id); } else W.toast('Заметка «' + title + '» не найдена', 'bad'); }
    catch (e) { W.toast(e.message, 'bad'); }
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('.ai-md a.wl');
    if (a) { e.preventDefault(); followNote(a.dataset.note); }
  });

  /* ---------- выбор подмодели ---------- */
  A.pickTier = function (cur) {
    return new Promise(async (resolve) => {
      await A.load().catch(() => null);
      let done = false;
      const choose = (id) => { done = true; sh.close(); resolve(id); };
      const cards = h('div.sz-tiers', A.tiers().map((t) => h('button.sz-tier' + (t.id === cur ? '.on' : '') + (t.ready ? '' : '.off'), { type: 'button', onclick: () => choose(t.id) },
        h('span.sz-tier-ic.sz-' + t.id, icon(t.icon || A.TIERS[t.id].icon)),
        h('span.sz-tier-t', h('b', A.BRAND + ' ', h('span.grad-text', t.name)), t.id === A.defTier() ? h('span.badge', 'основная') : null, h('span.faint', t.blurb || '')),
        t.id === cur ? icon('check') : null)));
      const sh = W.sheet({ title: 'Подмодель', body: [cards, W.isGuest() ? null : h('button.btn.ghost.sm', { type: 'button', onclick: () => { sh.close(); if (W.aiSettings) W.aiSettings(); } }, icon('settings'), 'Мощности и подмодели')], onClose: () => { if (!done) resolve(null); } });
    });
  };

  /* ---------- чат-панель ---------- */
  A.panel = function ({ compact = false, module = '', onChat = () => {}, context = null } = {}) {
    const S = { chat: null, busy: false, ac: null, tier: '', tools: !W.isGuest(), ctxOn: !!context, live: null };
    const head = h('div.ai-head');
    const msgs = h('div.ai-msgs', { role: 'log', 'aria-live': 'polite' });
    const input = h('textarea.ai-in', { rows: 1, placeholder: compact ? 'Спроси или поручи что-нибудь…' : 'Напиши, что сделать: создать, найти, починить, объяснить…', 'aria-label': 'Сообщение' });
    const modelBtn = h('button.ai-model', { type: 'button', title: 'Подмодель SpryzenAI для этого чата', onclick: async () => { const r = await A.pickTier(S.tier); if (r) await setTier(r); } });
    const toolsBtn = h('button.icon-btn.sm.ai-tools-tg', { type: 'button', onclick: () => { S.tools = !S.tools; paintBar(); W.toast(S.tools ? 'Агент может действовать в разделах' : 'Только разговор — без действий'); } }, icon('zap'));
    // гостю: только разговор — без действий агента
    if (W.isGuest()) toolsBtn.hidden = true;
    const ctxChip = h('button.ai-ctx', { type: 'button', hidden: true, onclick: () => { S.ctxOn = !S.ctxOn; paintBar(); } });
    const sendBtn = h('button.ai-send', { type: 'button', 'aria-label': 'Отправить', onclick: () => submit() }, icon('send'));
    const chipsRow = h('div.ai-chips');
    const bar = h('div.ai-bar', chipsRow, h('div.ai-box', input, h('div.ai-box-row', modelBtn, toolsBtn, ctxChip, h('div.grow'), sendBtn)));
    const el = h('div.ai-panel' + (compact ? '.compact' : ''), head, msgs, bar);
    const ctxNow = () => (typeof context === 'function' ? context() : context) || null;

    function paintBar() {
      const t = S.tier || A.defTier();
      modelBtn.replaceChildren(icon(A.TIERS[t].icon), h('span.ellipsis', A.tierName(t)), icon('down'));
      modelBtn.dataset.tier = t;
      toolsBtn.classList.toggle('on', S.tools);
      toolsBtn.title = S.tools ? 'Действия в разделах включены' : 'Действия выключены — только разговор';
      const c = ctxNow();
      ctxChip.hidden = !c || !c.label;
      if (c && c.label) { ctxChip.classList.toggle('on', S.ctxOn); ctxChip.replaceChildren(icon(S.ctxOn ? 'link' : 'x'), h('span.ellipsis', c.label)); ctxChip.title = S.ctxOn ? 'SpryzenAI увидит это (нажми, чтобы не отправлять)' : 'Не отправляется — нажми, чтобы приложить'; }
      chipsRow.replaceChildren(...(c && c.chips && !S.busy ? c.chips.slice(0, 8).map((x) => h('button.ai-chip', { type: 'button', onclick: () => (OPEN_END.test(x.prompt) ? api_.fill(x.prompt) : submit(x.prompt)) }, x.label)) : []));
      sendBtn.replaceChildren(icon(S.busy ? 'stop' : 'send'));
      sendBtn.classList.toggle('stop', S.busy);
      sendBtn.setAttribute('aria-label', S.busy ? 'Остановить' : 'Отправить');
    }
    async function setTier(t) {
      S.tier = t; paintBar();
      if (S.chat) { try { await api.put('ai/chats/' + S.chat.id, { model: t }); S.chat.model = t; paintHead(); } catch (e) { W.toast(e.message, 'bad'); } }
    }
    const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(compact ? 160 : 260, input.scrollHeight) + 'px'; };
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });

    /* --- шапка --- */
    function paintHead() {
      const c = S.chat;
      head.replaceChildren(
        h('div.ai-head-t', h('b.ellipsis', c ? c.title : 'Новый чат'), c && (c.tokensIn || c.tokensOut) ? h('span.faint', '↑' + fmtTok(c.tokensIn) + ' ↓' + fmtTok(c.tokensOut) + ' токенов') : h('span.faint', A.BRAND + ' ' + A.tierName(S.tier || A.defTier()))),
        h('div.ai-head-a', ...(A.headExtra ? A.headExtra(api_, compact) : [])));
    }
    const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));

    /* --- сообщения --- */
    const atBottom = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
    const scroll = (force) => { if (force || atBottom()) msgs.scrollTop = msgs.scrollHeight; };
    function empty() {
      const c = ctxNow();
      const ideas = (c && c.chips && c.chips.length ? c.chips : [
        { label: 'Что с сервером?', prompt: 'Как дела у сервера? Проверь нагрузку, диск и инциденты.' },
        { label: 'Задачи на сегодня', prompt: 'Какие у меня задачи на сегодня и что просрочено?' },
        { label: 'Заметка из мыслей', prompt: 'Создай заметку «Идеи» и запиши туда: ' },
        { label: 'Что повторить', prompt: 'Сколько карточек ждут повторения и по каким темам у меня больше всего ошибок?' },
      ]).slice(0, 6);
      return h('div.ai-empty', h('div.ai-orb', icon('sparkles')), W.greetEl && W.user ? W.greetEl(W.user.username) : h('h3', 'Чем помочь?'),
        S.tools ? null : h('p.faint', 'Действия выключены — просто разговор.'),
        h('div.ai-ideas', ideas.map((x) => h('button.ai-idea', { type: 'button', onclick: () => { if (OPEN_END.test(x.prompt)) { input.value = x.prompt; autosize(); input.focus(); } else submit(x.prompt); } }, x.label))));
    }
    function userEl(m) {
      const actions = h('div.ai-acts',
        h('button.icon-btn.sm', { type: 'button', title: 'Изменить и отправить заново', onclick: () => editFrom(m) }, icon('edit')),
        h('button.icon-btn.sm', { type: 'button', title: 'Копировать', onclick: () => W.copy(m.text) }, icon('copy')));
      return h('div.ai-msg.me', { dataset: { id: m.id } }, h('div.ai-bubble', h('div.ai-text', m.text), m.ctx ? h('div.ai-attached', icon('link'), 'с контекстом раздела') : null), actions);
    }
    function toolCard(c) {
      const t = toolInfo(c.name);
      const res = h('pre.ai-tool-res', { hidden: true });
      const args = h('pre.ai-tool-args', { hidden: true }, JSON.stringify(c.args || {}, null, 2));
      const st = h('span.ai-tool-st', c.bad ? icon('alert') : h('i.ai-spin'));
      const card = h('div.ai-tool' + (c.bad ? '.bad' : ''), { dataset: { id: c.id } },
        h('button.ai-tool-h', { type: 'button', onclick: () => { const open = args.hidden; args.hidden = !open; res.hidden = !open || !res.textContent; card.classList.toggle('open', open); } },
          icon(MOD_IC[t.mod] || 'zap'), h('span.ai-tool-n', c.name), h('span.ai-tool-d.ellipsis', summarize(c)), st), args, res);
      card.setResult = (r) => {
        st.replaceChildren(icon(r.ok ? 'check' : 'alert'));
        card.classList.toggle('bad', !r.ok); card.classList.add('done');
        res.textContent = pretty(r.result);
        if (!args.hidden) res.hidden = false;
      };
      card.setRunning = () => st.replaceChildren(h('i.ai-spin'));
      return card;
    }
    const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return String(s ?? ''); } };
    function summarize(c) {
      const a = c.args || {};
      const v = a.title || a.command || a.cmd || a.query || a.q || a.path || a.name || a.to || a.subject || a.text || a.id || '';
      return String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 90);
    }
    function botEl(m, results) {
      const md = h('div.md.ai-md');
      mdInto(md, m.text);
      const tools = h('div.ai-tools', (m.tools || []).map((c) => { const k = toolCard(c); const r = results && results.get(c.id); if (r) k.setResult(r); return k; }));
      const sec = (x) => (x / 1000).toFixed(1).replace('.', ',') + ' с';
      const ms = m.ms && m.ms.total ? h('span.ai-ms', { title: 'Ожидание первого слова / весь шаг' + (m.ms.in ? ' · из кеша прочитано ' + Math.round(100 * (m.ms.cached || 0) / m.ms.in) + '% запроса' : '') },
        icon('clock'), sec(m.ms.first) + ' / ' + sec(m.ms.total) + (m.ms.in && m.ms.cached ? ' · кеш ' + Math.round(100 * m.ms.cached / m.ms.in) + '%' : '')) : null;
      const meta = h('div.ai-meta', m.model && A.TIERS[m.model] ? h('span.ai-meta-tier', icon(A.TIERS[m.model].icon), A.tierName(m.model)) : null, ms, m.stop === 'stopped' ? h('span.badge.warn', 'остановлено') : null, m.stop === 'refusal' ? h('span.badge.warn', 'не стал отвечать') : null);
      const err = m.error ? h('div.ai-err', icon('alert'), h('span', m.error), h('button.btn.sm', { type: 'button', onclick: () => retry() }, icon('refresh'), 'Повторить')) : null;
      const acts = h('div.ai-acts', m.text ? h('button.icon-btn.sm', { type: 'button', title: 'Копировать', onclick: () => W.copy(m.text) }, icon('copy')) : null,
        h('button.icon-btn.sm.ai-regen', { type: 'button', title: 'Ответить заново', onclick: () => retry() }, icon('refresh')));
      const el = h('div.ai-msg.bot', h('div.ai-av', icon('sparkles')), h('div.ai-body', m.text ? md : null, tools, err, meta, acts));
      el.md = md; el.tools = tools;
      return el;
    }
    function confirmEl(pending) {
      const calls = pending.waiting;
      const marks = new Map(calls.map((c) => [c.id, true]));
      const rows = calls.map((c) => {
        const cb = h('input', { type: 'checkbox', checked: true, onchange: () => marks.set(c.id, cb.checked) });
        return h('div.ai-cf-row', calls.length > 1 ? h('label.ai-cf-cb', cb) : null, h('div.grow',
          h('div.ai-cf-n', icon(MOD_IC[c.mod] || 'zap'), h('b', c.name), h('span.faint.ellipsis', (c.description || '').split(/[.;]/)[0])),
          detailOf(c)));
      });
      const decide = async (yes) => {
        const d = {}; for (const c of calls) d[c.id] = yes && marks.get(c.id);
        box.remove();
        await run({ decisions: d });
      };
      const box = h('div.ai-confirm', h('div.ai-cf-t', icon('shieldCheck'), h('b', calls.length > 1 ? 'Нужно твоё разрешение на ' + calls.length + ' ' + W.plural(calls.length, ['действие', 'действия', 'действий']) : 'Нужно твоё разрешение')),
        rows, h('div.ai-cf-a', h('button.btn.primary.sm', { type: 'button', onclick: () => decide(true) }, icon('check'), 'Разрешить'), h('button.btn.sm', { type: 'button', onclick: () => decide(false) }, icon('x'), 'Отклонить')));
      return box;
    }
    function detailOf(c) {
      const a = c.args || {};
      if (c.name === 'shell') return h('pre.ai-cf-code', (a.cwd ? '# ' + a.cwd + '\n' : '') + '$ ' + (a.command || a.cmd || ''));
      if (c.name === 'servers_command') return h('pre.ai-cf-code', '> ' + (a.line || ''));
      if (c.name === 'mail_send') return h('div.ai-cf-mail', h('div', h('span.faint', 'Кому: '), String(a.to || '')), h('div', h('span.faint', 'Тема: '), String(a.subject || '')), h('div.ai-cf-body', String(a.text || a.body || '').slice(0, 600)));
      if (c.name === 'files_write') return h('div', h('div.faint', String(a.path || '')), h('pre.ai-cf-code', String(a.text || a.content || '').slice(0, 1200)));
      return h('pre.ai-cf-code', JSON.stringify(a, null, 2).slice(0, 1500));
    }
    // граница умной уборки: выше — переписка целиком у тебя, модели уходит сводка
    function memDivider(c) {
      return h('div.ai-memdiv', h('span'), h('button', { type: 'button', title: 'Что SpryzenAI помнит о начале разговора', onclick: () => memSheet() }, icon('layers'), 'Выше — в сводке для SpryzenAI · вся переписка сохранена'), h('span'));
    }
    function memSheet() {
      const c = S.chat; if (!c) return;
      const ta = h('textarea.input.ai-instr', { rows: 12 }, c.memory || '');
      W.sheet({ title: 'Сводка начала разговора', wide: true, body: [h('p.faint', 'Так SpryzenAI видит раннюю часть чата: вместо старых сообщений — эта сводка (её пишет он сам). Можно поправить. Сами сообщения остаются в истории.'), ta],
        actions: [
          { label: 'Вернуть всё целиком', kind: 'ghost', onClick: async (close) => { try { await api.put('ai/chats/' + c.id, { memory: '' }); close(); reload(); W.toast('SpryzenAI снова видит всю переписку', 'ok'); } catch (e) { W.toast(e.message, 'bad'); } } },
          { label: 'Сохранить', kind: 'primary', onClick: async (close) => { try { await api.put('ai/chats/' + c.id, { memory: ta.value }); close(); reload(); } catch (e) { W.toast(e.message, 'bad'); } } }] });
    }
    async function compactNow() {
      if (!S.chat || S.busy) return;
      W.toast('Сжимаю раннюю часть разговора…');
      try { S.chat = await api.post('ai/chats/' + S.chat.id + '/compact'); paint(); W.toast('Готово — SpryzenAI помнит суть, переписка цела', 'ok'); } catch (e) { W.toast(e.message, 'bad'); }
    }
    function paint() {
      const c = S.chat;
      paintHead(); paintBar();
      if (!c || !c.messages.length) { msgs.replaceChildren(empty()); return; }
      const results = new Map();
      for (const m of c.messages) if (m.role === 'tool') for (const r of m.results) results.set(r.id, r);
      const out = [];
      let divDone = !c.memoryUpto;
      for (const m of c.messages) {
        if (!divDone && m.id >= c.memoryUpto) { divDone = true; out.push(memDivider(c)); }
        if (m.role === 'user') out.push(userEl(m));
        else if (m.role === 'assistant') out.push(botEl(m, results));
      }
      if (c.pending && c.pending.waiting && c.pending.waiting.length) {
        for (const r of c.pending.results || []) results.set(r.id, r);
        out.push(confirmEl(c.pending));
      }
      msgs.replaceChildren(...out);
      const bots = msgs.querySelectorAll('.ai-msg.bot');
      bots.forEach((b, i) => { const r = b.querySelector('.ai-regen'); if (r) r.hidden = i !== bots.length - 1 || S.busy; });
      scroll(true);
    }

    /* --- загрузка --- */
    async function open(id) {
      if (S.busy) stop();
      await A.load().catch(() => null);
      if (!id) { S.chat = null; S.tier = A.defTier(); paint(); onChat(null); return; }
      try {
        S.chat = await api.get('ai/chats/' + id);
        S.tier = A.TIERS[S.chat.model] ? S.chat.model : A.defTier();
      } catch (e) { W.toast(e.message, 'bad'); S.chat = null; }
      paint(); onChat(S.chat);
    }
    const reload = async () => { if (!S.chat) return; try { S.chat = await api.get('ai/chats/' + S.chat.id); } catch { /* */ } paint(); onChat(S.chat); };

    /* --- отправка и поток --- */
    async function submit(text) {
      if (S.busy) { stop(); return; }
      const t = (text != null ? text : input.value).trim();
      if (!t) return;
      if (A.settings && !A.ready()) { if (W.isGuest()) W.toast('SpryzenAI пока не настроен', 'bad'); else if (W.aiSettings) W.aiSettings(); return; }
      if (!S.tier) S.tier = A.defTier();
      if (!S.chat) {
        try { S.chat = { ...(await api.post('ai/chats', { module, model: S.tier })), messages: [] }; onChat(S.chat); }
        catch (e) { W.toast(e.message, 'bad'); return; }
      }
      if (text == null) { input.value = ''; autosize(); }
      const c = ctxNow();
      const context = S.ctxOn && c && c.text ? String(c.text) : undefined;
      if (S.chat.pending) { S.chat.pending = null; msgs.querySelectorAll('.ai-confirm').forEach((x) => x.remove()); }
      if (!S.chat.messages.length) msgs.replaceChildren();
      msgs.append(userEl({ id: 0, text: t, ctx: context }));
      scroll(true);
      await run({ text: t, context });
    }
    async function run(body) {
      S.busy = true; paintBar();
      msgs.querySelectorAll('.ai-regen').forEach((b) => { b.hidden = true; });
      S.ac = new AbortController();
      const cards = new Map();
      let cur = null, pend = false, raf = 0;
      const block = () => {
        const el = botEl({ text: '', tools: [] }); el.classList.add('live');
        el.querySelector('.ai-acts').hidden = true;
        const typing = h('div.ai-typing', h('i'), h('i'), h('i'));
        el.querySelector('.ai-body').prepend(el.md, typing);
        msgs.append(el); scroll();
        return (cur = { el, text: '', typing });
      };
      const flush = () => { raf = 0; if (cur) { mdInto(cur.el.md, cur.text); scroll(); } };
      block();
      try {
        await A.stream('ai/chats/' + S.chat.id + '/send', { ...body, model: S.tier || A.defTier(), tools: S.tools }, (ev, d) => {
          if (ev === 'title') { S.chat.title = d.title; paintHead(); onChat(S.chat); }
          else if (ev === 'step') { if (cur && (cur.text || cur.el.tools.children.length)) { cur.typing.remove(); block(); } }
          else if (ev === 'text') { if (!cur) block(); cur.typing.remove(); cur.text += d.d; if (!raf) raf = requestAnimationFrame(flush); }
          else if (ev === 'tool') { if (!cur) block(); cur.typing.replaceChildren(h('span.faint', 'готовлю действие ' + d.name + '…')); }
          else if (ev === 'calls') { cur.typing.remove(); for (const c of d.calls) { const k = toolCard(c); cards.set(c.id, k); cur.el.tools.append(k); } scroll(); }
          else if (ev === 'run') { const k = cards.get(d.id); if (k) k.setRunning(); }
          else if (ev === 'result') { const k = cards.get(d.id); if (k) k.setResult(d); }
          else if (ev === 'confirm') { pend = true; }
          else if (ev === 'error') { W.toast(d.message, 'bad'); }
          else if (ev === 'notice') { W.toast(d.message); }
          else if (ev === 'compact') { W.toast('Ранняя часть разговора сжата в сводку — переписка сохранена', 'ok'); }
        }, S.ac.signal);
      } catch (e) {
        W.toast(e.message, 'bad');
        if (e.code === 'nokey' && W.aiSettings) W.aiSettings();
      } finally {
        if (raf) cancelAnimationFrame(raf);
        S.busy = false; S.ac = null;
        // ответ пришёл, пока смотрел в другую вкладку или окно — системное уведомление
        if (document.hidden && W.notifyLocal) W.notifyLocal({ mod: 'ai', title: pend ? '✨ SpryzenAI ждёт подтверждения' : '✨ SpryzenAI ответил', body: ((cur && cur.text) || '').replace(/[#*_`>]/g, '').trim().slice(0, 160), url: location.hash, tag: 'ai:' + (S.chat && S.chat.id) });
        await reload();
        if (pend) scroll(true);
        dispatchChanged();
      }
    }
    // после действий агента — разделы обновляют свои данные
    const dispatchChanged = () => document.dispatchEvent(new CustomEvent('ai:changed'));
    function stop() { if (S.ac) { S.ac.abort(); if (S.chat) api.post('ai/chats/' + S.chat.id + '/stop').catch(() => {}); } }
    async function retry() {
      const c = S.chat; if (!c || S.busy) return;
      const lastUser = [...c.messages].reverse().find((m) => m.role === 'user');
      if (!lastUser) return;
      try { S.chat = await api.post('ai/chats/' + c.id + '/truncate', { from: lastUser.id }); } catch (e) { W.toast(e.message, 'bad'); return; }
      paint();
      msgs.querySelector('.ai-empty')?.remove();
      msgs.append(userEl(lastUser));
      await run({ text: lastUser.text, context: lastUser.ctx || undefined });
    }
    async function editFrom(m) {
      if (S.busy || !S.chat || !m.id) return;
      const later = S.chat.messages.filter((x) => x.id > m.id && x.role === 'user').length;
      if (later && !(await W.confirm('Изменить сообщение?', 'Ещё ' + later + ' ' + W.plural(later, ['сообщение', 'сообщения', 'сообщений']) + ' после него уберутся из чата — и ответ будет заново.', 'Изменить'))) return;
      try { S.chat = await api.post('ai/chats/' + S.chat.id + '/truncate', { from: m.id }); } catch (e) { W.toast(e.message, 'bad'); return; }
      paint(); input.value = m.text; autosize(); input.focus();
    }

    const api_ = {
      el, open, reload, submit, stop, input, compactNow, memSheet,
      get chat() { return S.chat; }, get busy() { return S.busy; },
      setContext(c) { context = c; S.ctxOn = !!c; paintBar(); },
      fill(text) { input.value = text; autosize(); input.focus(); },
      focus() { input.focus(); },
      refresh() { paintBar(); },
      destroy() { stop(); document.removeEventListener('ai:settings', onSettings); },
    };
    const onSettings = () => { if (!S.tier && A.settings) S.tier = A.defTier(); paintBar(); paintHead(); };
    document.addEventListener('ai:settings', onSettings);
    paint();
    return api_;
  };

  /* ---------- шторка Ctrl+J: ИИ поверх любого раздела ---------- */
  let drawer = null;
  const curMod = () => { const p = location.hash.replace(/^#\/?/, '').split('?')[0].split('/'); return p[0] === 'm' ? p[1] : p[0] || 'home'; };
  const ctxOfScreen = () => { const f = W.aiCtx[curMod()]; try { return f ? f() : null; } catch { return null; } };
  A.drawer = function ({ prompt, send, context, fresh } = {}) {
    if (!W.user || !W.can('ai', 'chat')) return;
    if (!drawer) {
      const panel = A.panel({ compact: true, module: curMod(), context: () => drawer && drawer.ctx, onChat: (c) => { try { localStorage.setItem('ws:ai-drawer', c ? String(c.id) : ''); } catch { /* */ } } });
      const close = () => { drawer.el.classList.remove('open'); setTimeout(() => { if (drawer && !drawer.el.classList.contains('open')) drawer.el.hidden = true; }, 250); };
      const el = h('aside.ai-drawer', { hidden: true, 'aria-label': 'SpryzenAI' }, panel.el);
      document.body.appendChild(el);
      drawer = { el, panel, close, ctx: null };
      el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('.overlay')) { e.stopPropagation(); close(); } });
      let saved = ''; try { saved = localStorage.getItem('ws:ai-drawer') || ''; } catch { /* */ }
      panel.open(saved ? +saved : null);
    }
    drawer.ctx = context !== undefined ? context : ctxOfScreen();
    drawer.panel.setContext(drawer.ctx);
    if (fresh) drawer.panel.open(null);
    drawer.el.hidden = false;
    requestAnimationFrame(() => drawer.el.classList.add('open'));
    if (prompt && send) setTimeout(() => drawer.panel.submit(prompt), fresh ? 150 : 0);
    else if (prompt) drawer.panel.fill(prompt);
    else setTimeout(() => drawer.panel.focus(), 60);
  };
  A.drawerToggle = () => { if (drawer && drawer.el.classList.contains('open')) drawer.close(); else A.drawer(); };
  A.closeDrawer = () => { if (drawer) drawer.close(); };
  A.headExtra = function (p, compact) {
    if (!compact) return A.pageHead ? A.pageHead(p) : [];
    const recent = async (e) => {
      const anchor = e.currentTarget;
      let list = []; try { list = await api.get('ai/chats'); } catch { /* */ }
      W.menu(anchor, [{ icon: 'plus', label: 'Новый чат', onClick: () => p.open(null) }, '-',
        ...list.slice(0, 10).map((c) => ({ icon: c.pinned ? 'sparkles' : 'clock', label: c.title.slice(0, 44), onClick: () => p.open(c.id) }))]);
    };
    return [
      h('button.icon-btn.sm', { type: 'button', title: 'Новый чат', onclick: () => p.open(null) }, icon('plus')),
      h('button.icon-btn.sm', { type: 'button', title: 'Недавние чаты', onclick: recent }, icon('clock')),
      p.chat ? h('button.icon-btn.sm', { type: 'button', title: 'Сжать контекст (переписка сохранится)', onclick: () => p.compactNow() }, icon('layers')) : null,
      h('button.icon-btn.sm', { type: 'button', title: 'Открыть на всю страницу', onclick: () => { A.closeDrawer(); W.go('#/m/ai' + (p.chat ? '/' + p.chat.id : ''), true); } }, icon('right')),
      h('button.icon-btn.sm', { type: 'button', title: 'Закрыть (Esc)', onclick: () => A.closeDrawer() }, icon('x')),
    ];
  };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'j') { if (!W.user || !W.can('ai', 'chat')) return; e.preventDefault(); A.drawerToggle(); }
  });
  addEventListener('hashchange', () => { if (drawer && !drawer.el.hidden) { drawer.ctx = ctxOfScreen(); drawer.panel.setContext(drawer.ctx); } });

  /* ---------- готовые действия над текстовым полем ---------- */
  // A.taActions(textarea, { extra }) → действия для A.button: работают с выделением, а если его нет — со всем текстом
  A.taText = (ta) => { const s = ta.selectionStart, e = ta.selectionEnd; return s !== e ? ta.value.slice(s, e) : ta.value; };
  function putIn(ta, text, mode) {
    const s = ta.selectionStart, e = ta.selectionEnd, has = s !== e;
    if (mode === 'replace') { if (has) ta.setRangeText(text, s, e, 'select'); else { ta.select(); ta.setRangeText(text, 0, ta.value.length, 'end'); } }
    else if (mode === 'after') { const at = has ? e : ta.value.length; const pre = at && ta.value[at - 1] !== '\n' ? '\n\n' : at ? '\n' : ''; ta.setRangeText(pre + text, at, at, 'end'); }
    else if (mode === 'before') { const at = has ? s : 0; ta.setRangeText(text + '\n\n', at, at, 'end'); }
    ta.dispatchEvent(new Event('input')); ta.focus();
  }
  A.put = putIn;
  // ta — поле или функция, которая его вернёт (редактор мог перерисоваться)
  const el_ = (ta) => (typeof ta === 'function' ? ta() : ta);
  const R = (ta) => [{ label: 'Заменить', icon: 'check', run: (r) => putIn(el_(ta), r, 'replace') }, { label: 'Вставить ниже', icon: 'down', run: (r) => putIn(el_(ta), r, 'after') }];
  const AF = (ta) => [{ label: 'Вставить', icon: 'down', run: (r) => putIn(el_(ta), r, 'after') }];
  const TOP = (ta) => [{ label: 'Вставить сверху', icon: 'up', run: (r) => putIn(el_(ta), r, 'before') }, { label: 'Вставить ниже', icon: 'down', run: (r) => putIn(el_(ta), r, 'after') }];
  A.writeActions = (ta) => [
    { label: 'Исправить ошибки', icon: 'check', prompt: 'Исправь орфографию, пунктуацию и грамматику. Ничего не добавляй и не меняй смысл.', apply: () => R(ta) },
    { label: 'Улучшить текст', icon: 'edit', prompt: 'Сделай текст яснее, живее и лучше структурированным. Сохрани смысл, язык и разметку.', apply: () => R(ta) },
    { label: 'Короче', icon: 'layers', prompt: 'Сократи текст примерно вдвое, оставь главное.', apply: () => R(ta) },
    { label: 'Продолжить', icon: 'right', prompt: 'Продолжи этот текст в том же стиле — 1–3 абзаца. Верни только продолжение, без повтора исходного текста.', apply: () => AF(ta) },
    { label: 'Пересказать кратко', icon: 'note', prompt: 'Перескажи кратко: 3–7 пунктов markdown-списком, самое важное.', apply: () => TOP(ta) },
    { label: 'Перевести на английский', icon: 'globe', prompt: 'Переведи на английский. Сохрани разметку.', apply: () => R(ta) },
    { label: 'Перевести на русский', icon: 'globe', prompt: 'Переведи на русский. Сохрани разметку.', apply: () => R(ta) },
  ];

  /* ---------- ✨ разовые действия над текстом ---------- */
  // W.ai.quick({ title, prompt, text, apply: [{ label, icon, run(result) }] }) — шторка с потоковым ответом
  A.quick = function ({ title = 'SpryzenAI', prompt, text = '', apply = [], system } = {}) {
    const out = h('div.md.ai-md.ai-q-out');
    const status = h('div.ai-q-st', h('div.ai-typing', h('i'), h('i'), h('i')));
    let result = '', ac = null, raf = 0;
    const btns = h('div.ai-q-a');
    const sh = W.sheet({ title, wide: true, body: [h('div.ai-q-p', icon('sparkles'), h('span', prompt.length > 160 ? prompt.slice(0, 160) + '…' : prompt)), out, status, btns], onClose: () => { if (ac) ac.abort(); } });
    function buttons(done) {
      btns.replaceChildren(...(done ? [
        ...(typeof apply === 'function' ? apply() : apply || []).map((a) => h('button.btn.primary.sm', { type: 'button', onclick: async () => { try { await a.run(result); sh.close(); } catch (e) { W.toast(e.message, 'bad'); } } }, icon(a.icon || 'check'), a.label)),
        h('button.btn.sm', { type: 'button', onclick: () => W.copy(result) }, icon('copy'), 'Копировать'),
        h('button.btn.sm', { type: 'button', onclick: go }, icon('refresh'), 'Ещё раз'),
        h('button.btn.ghost.sm', { type: 'button', onclick: () => { sh.close(); A.drawer({ prompt: prompt + '\n\n', context: text ? { label: title, text } : null }); } }, icon('sparkles'), 'Обсудить в чате'),
      ] : [h('button.btn.sm', { type: 'button', onclick: () => ac && ac.abort() }, icon('stop'), 'Остановить')]));
    }
    async function go() {
      result = ''; out.replaceChildren(); status.hidden = false; buttons(false);
      ac = new AbortController();
      try {
        await A.stream('ai/quick', { prompt, text, system }, (ev, d) => {
          if (ev === 'text') { result += d.d; if (!raf) raf = requestAnimationFrame(() => { raf = 0; mdInto(out, result); }); }
          if (ev === 'error') W.toast(d.message, 'bad');
        }, ac.signal);
      } catch (e) {
        status.hidden = true; btns.replaceChildren(h('button.btn.primary.sm', { type: 'button', onclick: () => { sh.close(); if (W.aiSettings) W.aiSettings(); } }, icon('settings'), 'Настроить SpryzenAI'));
        out.replaceChildren(h('div.ai-err', icon('alert'), h('span', e.message)));
        return;
      }
      if (raf) cancelAnimationFrame(raf);
      mdInto(out, result); status.hidden = true; ac = null; buttons(true);
    }
    go();
    return sh;
  };
  /** ✨-кнопка: меню разовых действий + «Спросить в чате»; text() — над чем работать, actions — [{ label, icon, prompt, apply? , chat? }] */
  A.button = function ({ text = () => '', actions = [], label = '', title = 'ИИ', chat = null, cls = '' } = {}) {
    const b = h('button.ai-btn' + (label ? '' : '.icon-only') + (cls ? '.' + cls : ''), { type: 'button', title: 'SpryzenAI: ' + title, 'aria-label': 'SpryzenAI' }, icon('sparkles'), label ? h('span', label) : null);
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); A.menu(b, { text, actions, title, chat }); });
    return b;
  };
  A.menu = function (anchor, { text = () => '', actions = [], title = 'ИИ', chat = null } = {}) {
    W.menu(anchor, [
      ...actions.map((a) => ({ icon: a.icon || 'sparkles', label: a.label, onClick: async () => {
        const t = typeof text === 'function' ? await text() : text;
        if (a.chat) { const pr = typeof a.prompt === 'function' ? a.prompt(t) : a.prompt; return A.drawer({ prompt: pr, send: !OPEN_END.test(pr), context: t ? { label: title, text: t } : null, fresh: true }); }
        if (a.run) return a.run(t);
        A.quick({ title: a.label, prompt: typeof a.prompt === 'function' ? a.prompt(t) : a.prompt, text: t, apply: a.apply ? a.apply(t) : [] });
      } })),
      actions.length ? '-' : null,
      { icon: 'sparkles', label: 'Спросить в чате…', onClick: async () => { const t = typeof text === 'function' ? await text() : text; A.drawer({ context: chat ? chat() : t ? { label: title, text: t } : undefined }); } },
    ]);
  };
})();
