/* Workspace — веб-почта: папки, список, чтение, ответ, пересылка, черновики, вложения, поиск.
 * HTML писем показывается в песочнице (iframe со своей CSP с сервера): без скриптов, внешние картинки — по кнопке. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const FICON = { '\\Inbox': 'mail', '\\Drafts': 'edit', '\\Sent': 'send', '\\Archive': 'package', '\\Junk': 'alert', '\\Trash': 'trash' };
  const who = (a) => (a ? a.name || a.address : '');
  const fullAddr = (a) => (a.name ? a.name + ' <' + a.address + '>' : a.address);
  const short = (ts) => {
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('ru-RU', d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const long = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  /** текст письма: ссылки кликабельны, цитаты приглушены — без innerHTML */
  function textBody(t) {
    const pre = h('div.wm-text');
    for (const line of String(t || '').split('\n')) {
      const el = h('div' + (/^\s*>/.test(line) ? '.q' : ''));
      let last = 0;
      line.replace(/https?:\/\/[^\s<>"')]+/g, (m, i) => { el.append(line.slice(last, i), h('a', { href: m, target: '_blank', rel: 'noopener noreferrer' }, m)); last = i + m.length; return m; });
      el.append(line.slice(last) || (last ? '' : ' '));
      pre.append(el);
    }
    return pre;
  }
  const b64 = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(file); });

  // гостю «Управление» не показываем — у него только свои ящики
  W.mailTabs = (cur) => W.limited('mail', 'admin') ? null : h('div.seg.wm-tabs', h('button' + (cur === 'web' ? '.on' : ''), { type: 'button', onclick: () => W.go('#/m/mail') }, icon('mail'), 'Письма'),
    h('button' + (cur === 'admin' ? '.on' : ''), { type: 'button', onclick: () => W.go('#/m/mail/admin') }, icon('settings'), 'Управление'));

  W.modViews.mail = function (sub) {
    const guest = W.limited('mail', 'admin');
    if (sub === 'admin' && !guest) return W.mailAdmin();
    const page = h('div.page.wm-page');
    const S = { boxes: [], box: null, folders: [], folder: 'INBOX', list: null, page: 1, q: '', unread: false, open: null, msg: null, images: false };
    let timer = null;
    const side = h('aside.wm-side'), mid = h('section.wm-list'), read = h('section.wm-read');
    const shell = h('div.wm-shell', side, mid, read);
    page.append(shell);
    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    const enc = encodeURIComponent;
    const q = (extra = '') => '?folder=' + enc(S.folder) + extra;
    const base = () => 'mail/web/' + S.box.id;
    const folderOf = (use) => (S.folders.find((f) => f.special === use) || {}).path;

    async function start() {
      let r;
      try { r = await api.get('mail/web'); } catch (e) { page.replaceChildren(h('p.muted', e.message)); return; }
      S.boxes = r.boxes.filter((b) => b.active);
      S.client = r.client;
      if (guest && (!r.enabled || !S.boxes.length)) {
        page.replaceChildren(h('div.glass.card.empty', h('div.tile-ic', icon('mail')), h('h3', 'Ящика пока нет'),
          h('p', r.boxes.length ? 'Твой ящик сейчас выключен — спроси владельца.' : 'Владелец ещё не выдал тебе почтовый ящик.')));
        return;
      }
      if (!r.enabled || !S.boxes.length) {
        // почты ещё нет — отправляем в «Управление»
        page.replaceChildren(W.mailTabs('web'), h('div.glass.card.empty', h('div.tile-ic', icon('mail')), h('h3', r.enabled ? 'Ящиков пока нет' : 'Почтовый сервер ещё не поставлен'),
          h('p', r.enabled ? 'Создай ящик в «Управлении» — и письма появятся здесь.' : 'Как поставить — в «Управлении».'),
          h('button.btn.primary', { type: 'button', onclick: () => W.go('#/m/mail/admin') }, icon('settings'), 'Открыть «Управление»')));
        return;
      }
      // из уведомления: #/m/mail?box=3&uid=42 — нужный ящик и сразу письмо
      const qp = new URLSearchParams(location.hash.split('?')[1] || '');
      const saved = +qp.get('box') || +localStorage.getItem('ws:mailBox');
      S.box = S.boxes.find((b) => b.id === saved) || S.boxes[0];
      if (+qp.get('box') === S.box.id) localStorage.setItem('ws:mailBox', S.box.id);
      await openFolder('INBOX');
      if (+qp.get('uid') && +qp.get('box') === S.box.id) openMsg(+qp.get('uid'));
    }
    async function loadFolders() {
      try { S.folders = (await api.get(base() + '/folders')).folders; } catch (e) { W.toast(e.message, 'bad'); }
      renderSide();
    }
    async function openFolder(path) {
      S.folder = path; S.page = 1; S.open = null; S.msg = null; S.q = ''; S.unread = false;
      page.classList.remove('reading');
      await loadFolders();
      await loadList();
      renderRead();
    }
    async function loadList(more = false) {
      if (more) S.page++;
      try {
        const r = await api.get(base() + '/messages' + q('&page=' + S.page + (S.q ? '&q=' + enc(S.q) : '') + (S.unread ? '&unread=1' : '')));
        S.list = more && S.list ? { ...r, messages: [...S.list.messages, ...r.messages] } : r;
      } catch (e) { W.toast(e.message, 'bad'); S.list = { messages: [], total: 0 }; }
      renderList();
    }
    async function refresh() {
      if (!S.box || document.hidden || document.querySelector('.overlay')) return;
      const keep = S.page; S.page = 1;
      // пока ждали ответа, могли уйти в другую папку/ящик или поменять поиск — тогда старый ответ выбрасываем
      const was = [S.box && S.box.id, S.folder, S.q, S.unread].join('\u0000'), same = () => [S.box && S.box.id, S.folder, S.q, S.unread].join('\u0000') === was;
      const url = base() + '/messages' + q('&page=1' + (S.q ? '&q=' + enc(S.q) : '') + (S.unread ? '&unread=1' : ''));
      S.page = keep;
      await loadFolders();
      try { const r = await api.get(url); if (keep === 1 && S.page === 1 && same()) { S.list = r; renderList(); } } catch { /* следующая попытка */ }
    }

    /* ---------- слева: ящик, «Написать», папки ---------- */
    function renderSide() {
      const pick = S.boxes.length > 1 ? h('select.input.wm-box', { 'aria-label': 'Ящик', onchange: (e) => { S.box = S.boxes.find((b) => b.id === +e.target.value); localStorage.setItem('ws:mailBox', S.box.id); openFolder('INBOX'); } },
        S.boxes.map((b) => h('option', { value: b.id, selected: b.id === S.box.id }, b.display))) : h('div.wm-box1', icon('at'), h('span', S.box.display));
      const bell = guest ? null : h('button.icon-btn.sm' + (S.box.notify ? '.on' : ''), { type: 'button', 'aria-label': S.box.notify ? 'Уведомления в Telegram включены' : 'Уведомлять в Telegram', title: 'Уведомления о новых письмах в Telegram',
        onclick: async () => { const on = !S.box.notify; if (await act(() => api.put(base() + '/notify', { on }), on ? 'Новые письма — в Telegram' : 'Уведомления выключены')) { S.box.notify = on; renderSide(); } } }, icon('bell'));
      side.replaceChildren(
        h('div.wm-boxrow', pick, bell),
        h('button.btn.primary.wm-compose', { type: 'button', onclick: () => compose() }, icon('edit'), 'Написать'),
        h('nav.wm-folders', S.folders.map((f) => h('button.wm-f' + (f.path === S.folder ? '.on' : ''), { type: 'button', onclick: () => openFolder(f.path) },
          icon(FICON[f.special] || 'folder'), h('span', f.name), f.unseen && f.special !== '\\Sent' && f.special !== '\\Drafts' ? h('b', String(f.unseen)) : f.special === '\\Drafts' && f.total ? h('i', String(f.total)) : null))),
        h('div.spacer'),
        h('button.wm-f.wm-phone', { type: 'button', onclick: () => phoneSheet() }, icon('phone'), h('span', 'Почта на телефоне')),
        ...(guest ? [] : [h('button.wm-f.wm-admin', { type: 'button', onclick: () => W.go('#/m/mail/admin') }, icon('settings'), h('span', 'Управление почтой'))]));
    }

    /* ---------- середина: поиск и список ---------- */
    function renderList() {
      const cur = S.folders.find((f) => f.path === S.folder) || { name: S.folder };
      const search = h('input.input.wm-search', { type: 'search', placeholder: 'Поиск: тема, отправитель, текст', value: S.q, 'aria-label': 'Поиск писем' });
      search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { S.q = search.value.trim(); S.page = 1; loadList(); } });
      search.addEventListener('search', () => { if (!search.value && S.q) { S.q = ''; S.page = 1; loadList(); } });
      const fsel = h('select.input.wm-fsel', { 'aria-label': 'Папка', onchange: (e) => openFolder(e.target.value) }, S.folders.map((f) => h('option', { value: f.path, selected: f.path === S.folder }, f.name + (f.unseen ? ' (' + f.unseen + ')' : ''))));
      const l = S.list || { messages: [], total: 0 };
      const isDrafts = cur.special === '\\Drafts', isSent = cur.special === '\\Sent' || isDrafts;
      const rows = l.messages.map((m) => {
        const peer = isSent ? (m.to.length ? 'Кому: ' + m.to.map(who).join(', ') : '(без адресата)') : who(m.from[0]) || '(без отправителя)';
        return h('button.wm-row' + (m.seen ? '' : '.unread') + (S.open === m.uid ? '.on' : ''), { type: 'button', dataset: { uid: m.uid }, onclick: () => (isDrafts ? editDraft(m.uid) : openMsg(m.uid)) },
          h('div.wm-row-top', h('b', peer), h('span.wm-date', short(m.date))),
          h('div.wm-row-sub', h('span', m.subject || '(без темы)'), m.attach ? icon('file') : null, m.answered ? icon('left') : null, m.flagged ? h('i.wm-star', '★') : null));
      });
      mid.replaceChildren(
        h('div.wm-list-head', h('div.wm-list-title', h('b', cur.name), h('span.faint', S.q ? 'найдено ' + l.total : l.total ? String(l.total) : '')), fsel,
          h('button.icon-btn.sm' + (S.unread ? '.on' : ''), { type: 'button', 'aria-label': 'Только непрочитанные', title: 'Только непрочитанные', onclick: () => { S.unread = !S.unread; S.page = 1; loadList(); } }, icon('eye')),
          h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Обновить', onclick: () => refresh() }, icon('refresh')),
          guest ? h('button.icon-btn.sm.wm-m', { type: 'button', 'aria-label': 'Почта на телефоне', onclick: () => phoneSheet() }, icon('phone'))
            : h('button.icon-btn.sm.wm-m', { type: 'button', 'aria-label': 'Управление почтой', onclick: () => W.go('#/m/mail/admin') }, icon('settings')),
          h('button.icon-btn.sm.wm-m', { type: 'button', 'aria-label': 'Написать', onclick: () => compose() }, icon('edit'))),
        search,
        h('div.wm-rows', rows.length ? rows : h('p.wm-none', S.q ? 'Ничего не нашлось' : S.unread ? 'Непрочитанных нет' : 'Здесь пусто'),
          l.messages.length < l.total ? h('button.btn.sm.ghost.wm-more', { type: 'button', onclick: () => loadList(true) }, 'Ещё письма') : null));
    }

    /* ---------- справа: письмо ---------- */
    async function openMsg(uid) {
      S.open = uid; S.images = false;
      mid.querySelectorAll('.wm-row').forEach((r) => r.classList.toggle('on', +r.dataset.uid === uid));
      page.classList.add('reading');
      read.replaceChildren(h('p.wm-none', 'Открываю…'));
      try { S.msg = await api.get(base() + '/message/' + uid + q()); } catch (e) { read.replaceChildren(h('p.wm-none', e.message)); return; }
      const row = S.list && S.list.messages.find((m) => m.uid === uid);
      if (row && !row.seen) { row.seen = true; renderList(); loadFolders(); }
      renderRead();
    }
    function renderRead() {
      const m = S.msg;
      if (!m) { read.replaceChildren(h('div.wm-empty', icon('mail'), h('span', 'Выбери письмо слева'))); return; }
      const curF = S.folders.find((f) => f.path === S.folder) || {};
      const inJunk = curF.special === '\\Junk', mine = curF.special === '\\Sent' || curF.special === '\\Drafts';
      // в «Спам» и обратно — только через «Это спам / Не спам»: так фильтр учится на каждом таком письме
      const moveTo = S.folders.filter((f) => f.path !== S.folder && !['\\Drafts', '\\Sent', '\\Junk'].includes(f.special) && !(inJunk && f.special === '\\Inbox'));
      const spamBtn = inJunk ? h('button.btn.sm.wm-ham', { type: 'button', onclick: () => markSpam(false) }, icon('check'), h('span', 'Не спам'))
        : mine ? null : h('button.icon-btn.sm.wm-spam', { type: 'button', 'aria-label': 'Это спам', title: 'Это спам — в «Спам», фильтр запомнит', onclick: () => markSpam(true) }, icon('alert'));
      const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Ещё действия', onclick: () => W.menu(more, [
        { icon: 'eye', label: 'Отметить непрочитанным', onClick: () => flag({ seen: false }, 'Отмечено непрочитанным') },
        ...moveTo.map((f) => ({ icon: FICON[f.special] || 'folder', label: 'В «' + f.name + '»', onClick: () => moveMsg(f.path, f.name) })),
        '-',
        { icon: 'download', label: 'Скачать .eml', onClick: () => { location.href = '/api/' + base() + '/raw/' + m.uid + q(); } },
      ]) }, icon('more'));
      const star = h('button.icon-btn.sm' + (m.flagged ? '.on' : ''), { type: 'button', 'aria-label': m.flagged ? 'Снять звёздочку' : 'Звёздочка', onclick: () => flag({ flagged: !m.flagged }) }, h('span.wm-star-ic', m.flagged ? '★' : '☆'));
      const body = h('div.wm-body');
      if (m.html) {
        if (m.remoteImages && !S.images) body.append(h('div.wm-imgs', icon('image'), h('span', 'Картинки из интернета скрыты — по ним отправитель узнаёт, что письмо открыли.'), h('button.btn.sm', { type: 'button', onclick: () => { S.images = true; renderRead(); } }, 'Показать')));
        body.append(h('iframe.wm-frame', { title: 'Письмо', sandbox: 'allow-popups allow-popups-to-escape-sandbox', referrerpolicy: 'no-referrer', src: '/api/' + base() + '/html/' + m.uid + q(S.images ? '&images=1' : '') }));
      } else body.append(textBody(m.text));
      const atts = m.attachments.length ? h('div.wm-atts', m.attachments.map((a) => h('a.wm-att', { href: '/api/' + base() + '/att/' + m.uid + '/' + a.i + q(), download: a.name }, icon('file'), h('span', a.name), h('i', W.bytes(a.size))))) : null;
      const line = (k, list) => (list && list.length ? h('div.wm-hl', h('span', k), h('span', list.map(fullAddr).join(', '))) : null);
      read.replaceChildren(
        h('div.wm-read-bar',
          h('button.icon-btn.sm.wm-back', { type: 'button', 'aria-label': 'Назад к списку', onclick: () => { page.classList.remove('reading'); S.open = null; renderList(); } }, icon('left')),
          h('button.btn.sm', { type: 'button', onclick: () => compose(replyOf(m, false)) }, h('span', 'Ответить')),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => compose(replyOf(m, true)) }, h('span', 'Всем')),
          h('button.btn.sm.ghost', { type: 'button', 'aria-label': 'Переслать', onclick: () => compose(forwardOf(m)) }, icon('right'), h('span.wm-hide-s', 'Переслать')),
          h('div.spacer'), aiRead(m), star, spamBtn,
          h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить', onclick: () => delMsg() }, icon('trash')), more),
        h('div.wm-head', h('h2', m.subject || '(без темы)', m.spam ? h('span.badge.warn', 'похоже на спам') : null),
          h('div.wm-from', h('div.wm-av', (who(m.from[0]) || '?').trim()[0].toUpperCase()),
            h('div', h('b', who(m.from[0]) || '(без отправителя)'), h('span.faint', m.from[0] ? m.from[0].address : '')), h('div.spacer'), h('span.faint.wm-when', long(m.date))),
          line('Кому', m.to), line('Копия', m.cc)),
        ...(atts ? [atts] : []), body);
    }
    /* ---------- ИИ: пересказ, ответ, задачи из письма ---------- */
    const aiOn = () => W.ai && W.can('ai', 'chat');
    const msgText = (m) => 'От: ' + (m.from[0] ? fullAddr(m.from[0]) : '') + '\nКому: ' + m.to.map(fullAddr).join(', ') + '\nДата: ' + long(m.date) + '\nТема: ' + (m.subject || '') + '\n\n' + (m.text || '(письмо только в HTML)').slice(0, 40000);
    function aiRead(m) {
      if (!aiOn()) return null;
      return W.ai.button({ label: 'ИИ', title: 'Письмо «' + (m.subject || '') + '»', text: () => msgText(m), actions: [
        { label: 'Кратко: о чём письмо', icon: 'note', prompt: 'Перескажи письмо в 2–4 пунктах: суть, что от меня хотят, сроки.' },
        { label: 'Ответить с ИИ', icon: 'send', prompt: 'Напиши ответ на это письмо от моего имени: вежливо, по делу, на языке письма. Только текст ответа, без темы и без цитаты.', apply: () => [{ label: 'Открыть ответ', icon: 'send', run: (r) => { const p = replyOf(m, false); compose({ ...p, text: r.trim() + '\n' + p.text }); } }] },
        { label: 'Перевести на русский', icon: 'globe', prompt: 'Переведи письмо на русский. Сохрани структуру.' },
        { label: 'Задачи из письма', icon: 'tasks', chat: true, prompt: 'Найди в этом письме дела и сроки для меня и поставь задачи (в описании укажи, от кого письмо и тему).' },
        { label: 'Сохранить в заметки', icon: 'note', chat: true, prompt: 'Сохрани суть этого письма в заметку в папку «Почта» (кратко, с отправителем, датой и важными деталями).' },
        { label: 'Это спам или фишинг?', icon: 'shieldCheck', prompt: 'Оцени, похоже ли письмо на фишинг или мошенничество. Перечисли признаки за и против, вывод — одной строкой.' },
      ] });
    }
    W.aiCtx.mail = () => {
      if (!S.box) return null;
      const m = S.msg;
      return { label: m ? 'Письмо «' + (m.subject || '(без темы)').slice(0, 40) + '»' : 'Почта · ' + S.box.addr,
        text: 'Открыта почта, ящик id=' + S.box.id + ' ' + S.box.addr + ', папка «' + S.folder + '».' + (m ? '\nОткрыто письмо:\n' + msgText(m) : '\nПисьма в списке:\n' + ((S.list && S.list.messages) || []).slice(0, 40).map((x) => '- ' + (x.from && x.from[0] ? who(x.from[0]) : '') + ': ' + (x.subject || '') + (x.seen ? '' : ' (новое)')).join('\n')),
        chips: m ? [{ label: 'О чём письмо?', prompt: 'Кратко: о чём это письмо и что от меня хотят?' }, { label: 'Набросай ответ', prompt: 'Набросай ответ на это письмо (черновиком, не отправляй).' }]
          : [{ label: 'Что важного?', prompt: 'Посмотри непрочитанные письма и скажи, что из них важно.' }] };
    };
    async function flag(b, okMsg) {
      if (!(await act(() => api.post(base() + '/flags' + q(), { uids: [S.msg.uid], ...b }), okMsg))) return;
      if (b.flagged !== undefined) S.msg.flagged = b.flagged;
      const row = S.list.messages.find((x) => x.uid === S.msg.uid);
      if (row) Object.assign(row, b);
      if (b.seen === false) { S.msg = null; S.open = null; page.classList.remove('reading'); loadFolders(); }
      renderRead(); renderList();
    }
    async function moveMsg(path, name) {
      if (!(await act(() => api.post(base() + '/move' + q(), { uids: [S.msg.uid], to: path }), 'Перемещено в «' + name + '»'))) return;
      afterGone();
    }
    /** «Это спам» / «Не спам»: Rspamd учится на письме, письмо уезжает в «Спам» или во «Входящие» */
    async function markSpam(spam) {
      const r = await act(() => api.post(base() + '/spam' + q(), { uids: [S.msg.uid], spam }));
      if (!r) return;
      const why = r.failed ? ' — но фильтр не научился: Rspamd не ответил' : r.learned ? ' — фильтр запомнил' : r.short ? ' — письмо слишком короткое, фильтру не на чем учиться' : '';
      W.toast((spam ? 'В «Спаме»' : 'Во «Входящих»') + why, r.failed ? 'bad' : 'ok');
      afterGone();
    }
    /** настройки для почтовой программы на телефоне + новый пароль ящика (показывается один раз) */
    function phoneSheet() {
      const c = S.client || { imap: {}, smtp: { alt: {} } };
      const cp = (v, what) => h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Копировать ' + what, onclick: () => W.copy(String(v), 'Скопировано: ' + what) }, icon('copy'));
      const line = (k, v, what) => h('div.mail-kv', h('span', k), h('b.mono', String(v)), what ? cp(v, what) : null);
      const pw = h('div.wm-pw',
        h('p.faint.small', 'Пароль ящика хранится только в виде хеша — показать старый нельзя. Можно выдать новый: программы со старым паролем перестанут получать почту, пока его не заменишь.'),
        h('button.btn', { type: 'button', onclick: async (e) => {
          const btn = e.currentTarget;
          if (!(await W.confirm('Выдать новый пароль?', 'Старый пароль ящика ' + S.box.display + ' перестанет работать сразу.', 'Новый пароль'))) return;
          btn.disabled = true;
          const r = await act(() => api.post(base() + '/password', {}));
          if (!r) { btn.disabled = false; return; }
          pw.replaceChildren(h('div.mail-pw', h('span', 'Новый пароль — сохрани его сейчас, второй раз не покажем:'), h('div.secret', h('span.mono', r.password), cp(r.password, 'пароль'))));
        } }, icon('key'), 'Выдать новый пароль'));
      W.sheet({ title: 'Почта на телефоне', body: [
        h('p.muted.small', 'iPhone, Android (Gmail, FairEmail), Thunderbird, Outlook — выбери «другой» или «IMAP» и впиши:'),
        h('div.mail-kvs',
          h('div.section-title', 'Входящая почта (IMAP)'), line('Сервер', c.imap.host || '—', 'сервер'), line('Порт', c.imap.port || 993), h('div.mail-kv', h('span', 'Защита'), h('b', c.imap.security || 'SSL/TLS')),
          h('div.section-title', 'Исходящая (SMTP)'), line('Сервер', c.smtp.host || '—', 'сервер'), line('Порт', c.smtp.port || 465),
          h('div.mail-kv', h('span', 'Защита'), h('b', (c.smtp.security || 'SSL/TLS') + ' (или ' + (c.smtp.alt?.port || 587) + ' + ' + (c.smtp.alt?.security || 'STARTTLS') + ')')),
          h('div.section-title', 'Вход'), line('Логин', S.box.addr, 'логин')),
        pw],
      actions: [{ label: 'Готово', kind: 'primary' }] });
    }
    async function delMsg() {
      const f = S.folders.find((x) => x.path === S.folder) || {};
      const forever = f.special === '\\Trash' || f.special === '\\Junk';
      if (forever && !(await W.confirm('Удалить насовсем?', 'Письмо исчезнет с сервера, вернуть его не выйдет.', 'Удалить', true))) return;
      if (!(await act(() => api.post(base() + '/delete' + q(), { uids: [S.msg.uid] }), forever ? 'Удалено' : 'В корзине'))) return;
      afterGone();
    }
    function afterGone() {
      const i = S.list.messages.findIndex((x) => x.uid === S.msg.uid);
      S.list.messages.splice(i, 1); S.list.total--;
      const next = S.list.messages[i] || S.list.messages[i - 1];
      S.msg = null; S.open = null;
      renderList(); loadFolders();
      if (next && !W.isPhone()) openMsg(next.uid); else { page.classList.remove('reading'); renderRead(); }
    }

    /* ---------- написать, ответить, переслать ---------- */
    const quote = (m) => '\n\n' + long(m.date) + ', ' + fullAddr(m.from[0] || { address: '' }) + ' написал(а):\n' + String(m.text || '').trim().split('\n').map((l) => '> ' + l).join('\n');
    const re = (s, p) => (new RegExp('^' + p + ':', 'i').test(s || '') ? s : p + ': ' + (s || ''));
    function replyOf(m, all) {
      const me = S.box.addr;
      const to = (m.replyTo.length ? m.replyTo : m.from).filter((a) => a.address !== me);
      const cc = all ? [...m.to, ...m.cc].filter((a) => a.address !== me && !to.some((t) => t.address === a.address)) : [];
      return { to: (to.length ? to : m.to).map(fullAddr).join(', '), cc: cc.map(fullAddr).join(', '), subject: re(m.subject, 'Re'), text: quote(m),
        inReplyTo: m.messageId, references: [...m.references, m.messageId].filter(Boolean), reply: { folder: S.folder, uid: m.uid } };
    }
    function forwardOf(m) {
      const head = '\n\n---------- Пересланное сообщение ----------\nОт: ' + fullAddr(m.from[0] || { address: '' }) + '\nДата: ' + long(m.date) + '\nТема: ' + (m.subject || '') + '\nКому: ' + m.to.map(fullAddr).join(', ') + '\n\n';
      return { subject: re(m.subject, 'Fwd'), text: head + (m.text || ''), forward: { folder: S.folder, uid: m.uid }, fwdAtts: m.attachments };
    }
    async function editDraft(uid) {
      const d = await act(() => api.get(base() + '/draft/' + uid));
      if (d) compose({ ...d, draftUid: uid });
    }
    function compose(pre = {}) {
      const f = (ph, v, props = {}) => h('input.input', { placeholder: ph, value: v || '', spellcheck: 'false', autocapitalize: 'off', ...props });
      const to = f('кому: адрес или «Имя <адрес>», через запятую', pre.to, { 'aria-label': 'Кому' });
      const cc = f('копия', pre.cc, { 'aria-label': 'Копия' }), bcc = f('скрытая копия — другие получатели её не увидят', pre.bcc, { 'aria-label': 'Скрытая копия' });
      const ccRow = h('div.wm-cc', { hidden: !(pre.cc || pre.bcc) }, cc, bcc);
      const subj = h('input.input', { placeholder: 'Тема', value: pre.subject || '', 'aria-label': 'Тема' });
      const text = h('textarea.input.wm-ta', { placeholder: 'Текст письма', 'aria-label': 'Текст письма' });
      text.value = pre.text || '';
      const files = [];
      const chips = h('div.wm-chips');
      const drawChips = () => chips.replaceChildren(...(pre.fwdAtts || []).map((a) => h('span.wm-chip.fwd', icon('file'), a.name, h('i', W.bytes(a.size)))),
        ...files.map((x, i) => h('span.wm-chip', icon('file'), x.name, h('i', W.bytes(x.size)), h('button', { type: 'button', 'aria-label': 'Убрать ' + x.name, onclick: () => { files.splice(i, 1); drawChips(); } }, icon('x')))));
      const pick = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { for (const x of pick.files) files.push(x); pick.value = ''; drawChips(); } });
      drawChips();
      let draftUid = pre.draftUid || null;
      const payload = async () => {
        const atts = [];
        let total = 0;
        for (const x of files) { total += x.size; if (total > 25 * 1024 * 1024) throw new Error('Вложения больше 25 МБ'); atts.push({ name: x.name, type: x.type, data: await b64(x) }); }
        return { to: to.value, cc: cc.value, bcc: bcc.value, subject: subj.value, text: text.value, attachments: atts,
          inReplyTo: pre.inReplyTo, references: pre.references, reply: pre.reply, forward: pre.forward, draftUid };
      };
      W.sheet({ title: pre.reply ? 'Ответ' : pre.forward ? 'Переслать' : draftUid ? 'Черновик' : 'Новое письмо', wide: true, body: [
        h('div.wm-fromline', h('span.faint', 'От'), h('b', (S.box.name ? S.box.name + ' <' + S.box.addr + '>' : S.box.addr))),
        h('div.wm-torow', to, h('button.btn.sm.ghost', { type: 'button', onclick: (e) => { ccRow.hidden = false; e.currentTarget.remove(); cc.focus(); }, hidden: !ccRow.hidden }, 'Копия')),
        ccRow, subj, text, chips,
        h('div.row', h('button.btn.sm.ghost', { type: 'button', onclick: () => pick.click() }, icon('file'), 'Прикрепить'), pick,
          aiOn() ? W.ai.button({ label: 'ИИ', title: 'Письмо', text: () => (subj.value ? 'Тема: ' + subj.value + '\n\n' : '') + W.ai.taText(text), actions: [
            { label: 'Написать по теме', icon: 'edit', prompt: () => 'Напиши письмо' + (to.value ? ' для ' + to.value : '') + (subj.value ? ' на тему «' + subj.value + '»' : '') + '. Учти мои заметки в тексте, если они есть. Только текст письма, без темы.', apply: () => [{ label: 'Вставить', icon: 'check', run: (r) => W.ai.put(text, r, text.value.trim() ? 'replace' : 'after') }] },
            { label: 'Вежливее и формальнее', icon: 'sparkles', prompt: 'Перепиши письмо вежливее и в деловом стиле. Только текст.', apply: () => [{ label: 'Заменить', icon: 'check', run: (r) => W.ai.put(text, r, 'replace') }] },
            ...W.ai.writeActions(text),
            { label: 'Придумать тему', icon: 'hash', prompt: 'Придумай короткую тему для этого письма. Ответь только темой.', apply: () => [{ label: 'Поставить тему', icon: 'check', run: (r) => { subj.value = r.trim().split('\n')[0]; } }] },
          ] }) : null)],
      actions: [
        { label: 'В черновики', kind: 'ghost', onClick: async (close) => {
          try { const r = await api.post(base() + '/draft', await payload()); draftUid = r.uid; close(); W.toast('Черновик сохранён', 'ok'); loadFolders(); if (S.folders.find((x) => x.path === S.folder)?.special === '\\Drafts') loadList(); } catch (e) { W.toast(e.message, 'bad'); }
        } },
        { label: 'Отправить', kind: 'primary', onClick: async (close) => {
          try { await api.post(base() + '/send', await payload()); close(); W.toast('Отправлено', 'ok'); await loadFolders(); loadList(); if (pre.reply && S.msg) { S.msg.answered = true; } }
          catch (e) { W.toast(e.message, 'bad'); }
        } }] });
      setTimeout(() => (pre.to ? text : to).focus(), 60);
      if (pre.reply || pre.forward) { text.setSelectionRange(0, 0); text.scrollTop = 0; }
    }

    start();
    timer = setInterval(refresh, 30000);
    // новое письмо — список обновляется сразу, без ожидания
    const onNote = (e) => { if (e.detail && e.detail.type === 'n' && e.detail.n.mod === 'mail') { S.dirty = true; if (W.isActivePane(page)) refresh(); } };
    addEventListener('ws:notify', onNote);
    return { el: page, title: 'Почта', destroy: () => { clearInterval(timer); removeEventListener('ws:notify', onNote); if (W.aiCtx) delete W.aiCtx.mail; }, onShow: () => { if (S.box) refresh(); } };
  };
})();
