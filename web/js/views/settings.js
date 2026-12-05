/* Workspace — настройки: безопасность, Telegram, о системе */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  const TABS = [
    ['security', 'Безопасность', 'shieldCheck'],
    ['sessions', 'Сессии', 'monitor'],
    ['telegram', 'Telegram', 'send'],
    ['log', 'Журнал', 'clock'],
    ['about', 'О системе', 'info'],
  ];
  const EV = { login: 'Вход', setup: 'Workspace настроен', 'password-changed': 'Пароль изменён', 'recovery-used': 'Вход по коду восстановления', 'recovery-regenerated': 'Новые коды восстановления', 'session-revoked': 'Сессия закрыта', 'telegram-chats': 'Изменены чаты Telegram', 'login-fail': 'Неудачный вход', 'check-created': 'Добавлена проверка', 'check-deleted': 'Удалена проверка', 'service-restart': 'Перезапуск сервиса', 'monitor-settings': 'Изменены правила мониторинга', 'telegram-stranger': 'Чужой написал боту' };

  function card(title, ic, text, ...body) {
    return h('div.s-card.glass', h('h3', icon(ic), title), text ? h('p', text) : null, body);
  }
  function errBox() { return h('div.error-box', { role: 'alert' }); }

  /* ---------- безопасность ---------- */
  function security() {
    const err = errBox();
    const cur = W.passwordInput({ placeholder: 'текущий пароль' });
    const next = W.passwordInput({ autocomplete: 'new-password', placeholder: 'минимум 12 символов' });
    const code = W.codeInput();
    const btn = h('button.btn.primary', { type: 'submit' }, icon('check'), 'Сменить пароль');
    const form = h('form.form', { onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        const r = await api.post('me/password', { current: cur.input.value, next: next.input.value, code: code.value });
        W.toast('Пароль изменён' + (r.closed ? ', закрыто сессий: ' + r.closed : ''), 'ok');
        form.reset();
      } catch (e2) { err.textContent = e2.message; }
      btn.disabled = false;
    } },
      h('label.field', h('span', 'Текущий пароль'), cur),
      h('label.field', h('span', 'Новый пароль'), next),
      h('label.field', h('span', 'Код 2FA'), code),
      err, h('div', btn));

    const recErr = errBox();
    const recCode = W.codeInput();
    const recBtn = h('button.btn', { type: 'submit' }, icon('refresh'), 'Выпустить новые');
    const recForm = h('form.form', { onsubmit: async (e) => {
      e.preventDefault(); recErr.textContent = ''; recBtn.disabled = true;
      try {
        const r = await api.post('me/recovery', { code: recCode.value });
        recCode.value = '';
        const s = W.sheet({ title: 'Новые коды восстановления', dismissable: false, body: W.recoveryView(r.recovery, () => s.close(), 'Я сохранил коды').slice(1) });
      } catch (e2) { recErr.textContent = e2.message; }
      recBtn.disabled = false;
    } }, h('label.field', h('span', 'Код 2FA'), recCode), recErr, h('div', recBtn));

    return [
      card('Двухфакторная защита', 'shieldCheck', null,
        h('div.s-row', h('div.li-ic.ok', icon('check')), h('div.grow', h('b', '2FA включена всегда'), h('span', 'Для входа нужен пароль и код из приложения. Выключить нельзя — так задумано.')))),
      card('Пароль', 'key', 'После смены все остальные устройства выйдут из аккаунта.', form),
      card('Коды восстановления', 'fingerprint', 'Старые коды перестанут работать. Новые покажем один раз — сохрани их.', recForm),
    ];
  }

  /* ---------- сессии ---------- */
  function sessions() {
    const list = h('div.list');
    const others = h('button.btn.danger.sm', { type: 'button', onclick: async () => {
      if (!(await W.confirm('Закрыть остальные сессии?', 'Все устройства, кроме этого, выйдут из Workspace.', 'Закрыть', true))) return;
      const r = await api.post('me/sessions/others');
      W.toast('Закрыто: ' + r.closed, 'ok'); load();
    } }, icon('logout'), 'Закрыть остальные');
    function load() {
      api.get('me/sessions').then((r) => {
        W.clear(list);
        others.hidden = r.sessions.length < 2;
        r.sessions.forEach((s) => list.append(h('div.li',
          h('div.li-ic' + (s.current ? '.ok' : ''), icon(/Android|iOS|iPhone/.test(s.device) ? 'phone' : 'monitor')),
          h('div.li-main', h('b', s.device, s.current ? h('span.badge.ok', { style: { marginLeft: '8px', display: 'inline-flex' } }, 'это устройство') : null), h('span', s.ip + ' · вход ' + W.ago(s.created) + ' · активность ' + W.ago(s.seen))),
          s.current ? null : h('div.li-side.keep', h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Закрыть сессию', onclick: async () => { await api.del('me/sessions/' + s.id); W.toast('Сессия закрыта', 'ok'); load(); } }, icon('x'))))));
      }).catch((e) => W.toast(e.message, 'bad'));
    }
    load();
    return [card('Активные сессии', 'monitor', 'Где ты сейчас вошёл. Сессия живёт 7 дней без активности и не дольше 30.', list, h('div.row', { style: { marginTop: '12px' } }, others))];
  }

  /* ---------- Telegram ---------- */
  function telegram() {
    const status = h('div');
    const rows = h('div', { style: { display: 'grid', gap: '10px' } });
    const err = errBox();
    let chats = [];
    function row(c) {
      const id = h('input.input.mono', { value: c.id || '', placeholder: '123456789', inputmode: 'numeric', 'aria-label': 'Chat ID' });
      const name = h('input.input', { value: c.name || '', placeholder: 'подпись, например «я»', 'aria-label': 'Подпись' });
      const el = h('div.row', { style: { gap: '8px' } }, h('div', { style: { flex: '1.2', minWidth: 0 } }, id), h('div', { style: { flex: '1', minWidth: 0 } }, name),
        h('button.icon-btn', { type: 'button', 'aria-label': 'Убрать', onclick: () => { el.remove(); } }, icon('trash')));
      el.read = () => ({ id: id.value.trim(), name: name.value.trim() });
      return el;
    }
    function fill() { W.clear(rows); (chats.length ? chats : [{}]).forEach((c) => rows.append(row(c))); }
    const save = h('button.btn.primary', { type: 'button', onclick: async () => {
      err.textContent = '';
      const list = [...rows.children].map((r) => r.read()).filter((c) => c.id);
      try { const r = await api.put('settings/telegram', { chats: list }); chats = r.chats; fill(); W.toast('Сохранено', 'ok'); }
      catch (e) { err.textContent = e.message; }
    } }, icon('check'), 'Сохранить');
    const test = h('button.btn', { type: 'button', onclick: async () => {
      err.textContent = ''; test.disabled = true;
      try { await api.post('settings/telegram/test'); W.toast('Сообщение отправлено — проверь Telegram', 'ok'); }
      catch (e) { err.textContent = e.message; }
      test.disabled = false;
    } }, icon('send'), 'Проверить');

    api.get('settings/telegram').then((r) => {
      chats = r.chats; fill();
      W.clear(status).append(h('div.s-row',
        h('div.li-ic' + (r.ready && !(r.bot && r.bot.error) ? '.ok' : '.bad'), icon(r.ready ? 'check' : 'alert')),
        h('div.grow',
          h('b', r.ready ? (r.bot && r.bot.username ? 'Бот @' + r.bot.username : 'Токен бота задан') : 'Токен бота не задан'),
          h('span', r.ready ? (r.bot && r.bot.error ? r.bot.error : 'Бот готов отправлять оповещения') : 'Создай бота у @BotFather и впиши токен в /etc/workspace/config.env'))));
    }).catch((e) => W.toast(e.message, 'bad'));

    return [
      card('Бот', 'send', null, status,
        h('div.code-box', { style: { marginTop: '6px' } }, '# /etc/workspace/config.env\nTELEGRAM_BOT_TOKEN=123456:ABC…\n\nsudo systemctl restart workspace'),
        h('p.muted.small', { style: { margin: '10px 0 0' } }, 'Токен хранится только на сервере. Не отправляй его никому, в том числе в чаты.')),
      card('Кому писать', 'user', 'Бот отвечает и шлёт оповещения только этим chat ID. Как узнать свой: напиши своему боту /start — он пришлёт твой chat ID.',
        rows,
        h('div.row', { style: { marginTop: '12px', flexWrap: 'wrap' } },
          h('button.btn.ghost', { type: 'button', onclick: () => rows.append(row({})) }, icon('plus'), 'Добавить'),
          h('div.spacer'), test, save),
        err),
      card('Что приходит уже сейчас', 'bell', null, h('div.list',
        [['logout', 'Каждый вход', 'Устройство, IP и время'], ['alert', 'Неудачные попытки', 'Неверный пароль или код'], ['key', 'Смена пароля', 'И сколько сессий закрыто'], ['activity', 'Мониторинг', 'Сервер, сайты, сервисы, SSH — с кнопками и вечерней сводкой']]
          .map(([ic, b, s]) => h('div.li', h('div.li-ic', icon(ic)), h('div.li-main', h('b', b), h('span', s)))))),
    ];
  }

  /* ---------- журнал ---------- */
  function log() {
    const list = h('div.list');
    api.get('me/events').then((r) => {
      if (!r.events.length) list.append(h('p.muted.small', 'Пока пусто'));
      r.events.forEach((e) => list.append(h('div.li',
        h('div.li-ic' + (e.ok ? '' : '.bad'), icon(e.ok ? 'check' : 'alert')),
        h('div.li-main', h('b', (EV[e.kind] || e.kind) + (e.ok ? '' : ' — неудачно')), h('span', [e.device, e.ip, e.detail].filter(Boolean).join(' · '))),
        h('div.li-side.keep', W.ago(e.ts)))));
    }).catch((e) => W.toast(e.message, 'bad'));
    return [card('Журнал безопасности', 'clock', 'Последние 100 событий. Хранятся 180 дней.', list)];
  }

  /* ---------- о системе ---------- */
  function about() {
    const box = h('div.list');
    api.get('system').then((s) => {
      [['server', 'Сервер', s.hostname], ['layers', 'Система', s.os + ' · ' + s.kernel + ' · ' + s.arch], ['cpu', 'Процессор', s.cores + ' ' + W.plural(s.cores, ['ядро', 'ядра', 'ядер'])],
        ['memory', 'Память', W.bytes(s.mem.total)], ['disk', 'Диск', s.disk ? W.bytes(s.disk.total) : '—'], ['zap', 'Node.js', s.node], ['clock', 'Workspace работает', W.duration(s.appUptime)]]
        .forEach(([ic, b, v]) => box.append(h('div.li', h('div.li-ic', icon(ic)), h('div.li-main', h('b', b)), h('div.li-side.keep', v))));
    }).catch(() => {});
    return [
      card('Workspace ' + (W.state.version || ''), 'info', 'Личное рабочее пространство с открытым кодом. Лицензия MIT.', box),
      card('Дорожная карта', 'layers', null, h('div.roadmap', W.STAGES.map((s) =>
        h('div.rm' + (s.n < W.CURRENT_STAGE ? '.done' : s.n === W.CURRENT_STAGE ? '.now' : ''), h('div.rm-n', s.n < W.CURRENT_STAGE ? '✓' : String(s.n)), h('div', h('b', s.title), h('span', s.text)), h('span'))))),
    ];
  }

  const BUILD = { security, sessions, telegram, log, about };

  W.views.settings = function (tab) {
    tab = BUILD[tab] ? tab : 'security';
    const page = h('div.page');
    page.appendChild(h('div.hero', h('div', h('h2', 'Настройки'), h('p', 'Безопасность аккаунта, Telegram и сведения о сервере'))));
    page.appendChild(h('div.settings',
      h('nav.s-nav.glass', TABS.map(([id, t, ic]) => h('a' + (id === tab ? '.on' : ''), { href: '#/settings/' + id }, icon(ic), t))),
      h('div.s-body', BUILD[tab]())));
    return { el: page, title: 'Настройки' };
  };
})();
