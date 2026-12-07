/* Workspace — настройки: безопасность, Telegram, о системе */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  const TABS = [
    ['security', 'Безопасность', 'shieldCheck'],
    ['sessions', 'Сессии', 'monitor'],
    ['guests', 'Гости', 'user'],
    ['telegram', 'Telegram', 'send'],
    ['log', 'Журнал', 'clock'],
    ['about', 'О системе', 'info'],
  ];
  const EV = { login: 'Вход', setup: 'Workspace настроен', 'password-changed': 'Пароль изменён', 'recovery-used': 'Вход по коду восстановления', 'recovery-regenerated': 'Новые коды восстановления', 'session-revoked': 'Сессия закрыта', 'telegram-chats': 'Изменены чаты Telegram', 'login-fail': 'Неудачный вход', 'check-created': 'Добавлена проверка', 'check-deleted': 'Удалена проверка', 'service-restart': 'Перезапуск сервиса', 'monitor-settings': 'Изменены правила мониторинга', 'telegram-stranger': 'Чужой написал боту', 'guest-create': 'Приглашён гость', 'guest-joined': 'Гость принял приглашение', 'guest-invite': 'Новое приглашение гостю', 'guest-access': 'Изменены права гостя', 'guest-disable': 'Гость отключён', 'guest-enable': 'Гость включён', 'guest-delete': 'Гость удалён', 'guest-vpn': 'Изменён VPN гостя', 'vpn-device-limit': 'VPN: лимит или срок устройства', 'server-command': 'Команда в консоли' };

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

  /* ---------- гости ---------- */
  const PERM_LABEL = { console: ['Консоль', 'вывод и команды'], power: ['Питание', 'запуск, стоп, перезапуск'], files: ['Файлы', 'файлы, плагины, настройки игры'], db: ['Базы', 'базы, пользователи, копии'] };
  const STATE_LABEL = { active: ['активен', 'ok'], invited: ['ждём принятия', 'warn'], expired: ['приглашение истекло', 'bad'], disabled: ['отключён', 'bad'] };
  function accessEditor(servers, access) {
    const cur = {}; for (const [k, v] of Object.entries(access || {})) cur[k] = new Set(v);
    const box = h('div.g-access');
    const paint = () => box.replaceChildren(...(servers.length ? servers.map((s) => {
      const on = !!cur[s.id];
      const perms = Object.keys(PERM_LABEL).filter((p) => p !== 'db' || s.db);
      return h('div.g-srv' + (on ? '.on' : ''),
        h('label.check.g-srv-name', h('input', { type: 'checkbox', checked: on, onchange: (e) => { if (e.target.checked) cur[s.id] = new Set(['console']); else delete cur[s.id]; paint(); } }), h('b', s.name), h('span.faint', s.title)),
        on ? h('div.g-perms', perms.map((p) => h('label.check', { title: PERM_LABEL[p][1] }, h('input', { type: 'checkbox', checked: cur[s.id].has(p), onchange: (e) => { if (e.target.checked) cur[s.id].add(p); else cur[s.id].delete(p); } }), h('span', PERM_LABEL[p][0])))) : null);
    }) : [h('p.muted.small', 'Серверов пока нет — создай их в разделе «Серверы».')]));
    paint();
    box.value = () => Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, [...v]]));
    return box;
  }
  /** VPN гостя: включён ли, сколько устройств, лимит в месяц для каждого нового устройства */
  function vpnEditor(v) {
    v = v || { max: 0, limit: 0 };
    const on = h('input', { type: 'checkbox', checked: v.max > 0 });
    const max = h('input.input', { type: 'number', min: 1, max: 20, value: v.max || 2 });
    const lim = h('input.input', { type: 'number', min: 0, step: 1, placeholder: 'без лимита', value: v.limit ? Math.round(v.limit / 1024 ** 3) : '' });
    const fields = h('div.vpn-guest-vpn', h('label.field', h('span', 'Устройств'), max), h('label.field', h('span', 'Лимит, ГБ в месяц на устройство'), lim));
    const paint = () => { fields.hidden = !on.checked; };
    on.addEventListener('change', paint); paint();
    const box = h('div.g-vpn', h('label.check', on, h('span', 'Дать VPN — гость сам заведёт свои устройства и получит ссылки')), fields,
      v.devices ? h('p.faint.small', 'Устройств у гостя сейчас: ' + v.devices + '. Без VPN их ключи сразу перестанут работать.') : null);
    box.value = () => ({ max: on.checked ? Math.max(1, Math.min(20, +max.value || 1)) : 0, limit: on.checked && +lim.value > 0 ? Math.round(+lim.value * 1024 ** 3) : 0 });
    return box;
  }
  function linkSheet(r, title) {
    const exp = new Date(r.expires).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
    W.sheet({ title: title || 'Ссылка-приглашение', body: [
      h('p', 'Отправь ссылку гостю. По ней он сам задаст пароль и включит 2FA. Ссылка одноразовая и действует до ' + exp + '.'),
      h('div.g-link', h('code.mono', r.link), h('button.btn.primary', { type: 'button', onclick: () => W.copy(r.link, 'Ссылка скопирована') }, icon('copy'), 'Скопировать')),
      h('p.muted.small', 'Ссылку видишь только ты и только сейчас — в базе хранится лишь её отпечаток.')],
    actions: [{ label: 'Готово', kind: 'ghost' }] });
  }
  function guests() {
    const list = h('div.list');
    let servers = [];
    const add = h('button.btn.primary', { type: 'button', onclick: () => {
      const user = h('input.input', { placeholder: 'например, vasya', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', maxlength: 32 });
      const note = h('input.input', { placeholder: 'кто это — видишь только ты', maxlength: 100 });
      const acc = accessEditor(servers, {});
      const vpn = vpnEditor(null);
      W.sheet({ title: 'Пригласить гостя', wide: true, body: [h('div.mc-grid', h('label.field', h('span', 'Логин гостя'), user), h('label.field', h('span', 'Заметка'), note)), h('h4.g-h', 'Доступ к серверам'), acc, h('h4.g-h', 'VPN'), vpn],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать ссылку', kind: 'primary', icon: 'link', onClick: async (close) => {
          try { const r = await api.post('guests', { username: user.value.trim(), note: note.value, access: acc.value(), vpn: vpn.value() }); close(); load(); linkSheet(r); }
          catch (e) { W.toast(e.message, 'bad'); }
        } }] });
      setTimeout(() => user.focus(), 50);
    } }, icon('plus'), 'Пригласить');
    function edit(g) {
      const acc = accessEditor(servers, g.access);
      const vpn = vpnEditor(g.vpn);
      W.sheet({ title: 'Доступ: ' + g.username, wide: true, body: [acc, h('p.muted.small', 'Права действуют сразу. «Файлы» дают менять код сервера — по сути запускать свои программы от имени серверов (не от твоего аккаунта и без доступа к остальному Workspace).'), h('h4.g-h', 'VPN'), vpn],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (close) => {
          try { await api.put('guests/' + g.id, { access: acc.value(), vpn: vpn.value() }); close(); W.toast('Права сохранены', 'ok'); load(); } catch (e) { W.toast(e.message, 'bad'); }
        } }] });
    }
    function menu(anchor, g) {
      W.menu(anchor, [
        { icon: 'server', label: 'Доступ к серверам', onClick: () => edit(g) },
        { icon: 'link', label: g.state === 'active' ? 'Сбросить вход (новая ссылка)' : 'Новая ссылка-приглашение', onClick: async () => {
          if (g.state === 'active' && !(await W.confirm('Сбросить вход для ' + g.username + '?', 'Пароль и 2FA гостя перестанут работать, все его сессии закроются. Он задаст новые по ссылке.', 'Сбросить', true))) return;
          try { const r = await api.post('guests/' + g.id + '/invite'); load(); linkSheet(r); } catch (e) { W.toast(e.message, 'bad'); }
        } },
        g.sessions ? { icon: 'logout', label: 'Закрыть его сессии (' + g.sessions + ')', onClick: async () => { await api.post('guests/' + g.id + '/logout'); W.toast('Сессии закрыты', 'ok'); load(); } } : null,
        { icon: g.disabled ? 'check' : 'x', label: g.disabled ? 'Включить' : 'Отключить', onClick: async () => { await api.put('guests/' + g.id, { disabled: !g.disabled }); load(); } },
        '-',
        { icon: 'trash', label: 'Удалить гостя', danger: true, onClick: async () => { if (await W.confirm('Удалить ' + g.username + '?', 'Аккаунт и все его права пропадут. Серверы не тронутся.', 'Удалить', true)) { await api.del('guests/' + g.id); W.toast('Гость удалён', 'ok'); load(); } } },
      ].filter(Boolean));
    }
    async function load() {
      try {
        const [gr, sr] = await Promise.all([api.get('guests'), api.get('servers')]);
        servers = sr.servers;
        const names = Object.fromEntries(servers.map((s) => [s.id, s.name]));
        W.clear(list);
        if (!gr.guests.length) list.append(h('p.muted.small', 'Гостей нет. Пригласи друга — он увидит только выданные серверы.'));
        gr.guests.forEach((g) => {
          const [st, cls] = STATE_LABEL[g.state] || [g.state, ''];
          const acc = Object.entries(g.access).map(([sid, p]) => (names[sid] || '#' + sid) + (p.length ? ' — ' + p.map((x) => PERM_LABEL[x][0].toLowerCase()).join(', ') : ' — только смотреть'));
          list.append(h('div.li.g-li',
            h('div.li-ic' + (cls === 'ok' ? '.ok' : cls === 'bad' ? '.bad' : ''), icon('user')),
            h('div.li-main', h('b', g.username, g.note ? h('span.faint', ' · ' + g.note) : null, h('span.badge.' + cls, { style: { marginLeft: '8px', display: 'inline-flex' } }, st)),
              h('span', (acc.length ? acc.join(' · ') : 'Нет доступа ни к одному серверу') + (g.vpn && g.vpn.max ? ' · VPN: ' + g.vpn.devices + ' из ' + g.vpn.max + ' устройств' : '')),
              h('span.faint', g.seen ? 'был ' + W.ago(g.seen) : g.inviteExp ? 'ссылка до ' + new Date(g.inviteExp).toLocaleDateString('ru-RU') : 'ещё не входил')),
            h('div.li-side.keep', h('button.btn.sm', { type: 'button', onclick: () => edit(g) }, icon('server'), h('span.hide-phone', 'Доступ')),
              h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + g.username, onclick: (e) => menu(e.currentTarget, g) }, icon('more')))));
        });
      } catch (e) { W.toast(e.message, 'bad'); }
    }
    load();
    return [
      card('Гости', 'user', 'Отдельные аккаунты для друзей: свой пароль и 2FA, видят только выданные серверы. Терминал, файлы, пароли, мониторинг и настройки им закрыты.', list, h('div.row', { style: { marginTop: '12px' } }, add)),
      card('Права на сервер', 'shieldCheck', null, h('div.list', Object.entries(PERM_LABEL).map(([k, [t, d]]) => h('div.li', h('div.li-ic', icon({ console: 'terminal', power: 'play', files: 'folder', db: 'database' }[k])), h('div.li-main', h('b', t), h('span', d)))))),
    ];
  }

  const BUILD = { security, sessions, guests, telegram, log, about };

  W.views.settings = function (tab) {
    const guest = W.isGuest();
    const tabs = guest ? TABS.filter(([id]) => id === 'security' || id === 'sessions') : TABS;
    tab = BUILD[tab] && tabs.some(([id]) => id === tab) ? tab : 'security';
    const page = h('div.page');
    page.appendChild(h('div.hero', h('div', h('h2', guest ? 'Аккаунт' : 'Настройки'), h('p', guest ? 'Пароль, 2FA и сессии твоего гостевого аккаунта' : 'Безопасность аккаунта, гости, Telegram и сведения о сервере'))));
    page.appendChild(h('div.settings',
      h('nav.s-nav.glass', tabs.map(([id, t, ic]) => h('a' + (id === tab ? '.on' : ''), { href: '#/settings/' + id }, icon(ic), t))),
      h('div.s-body', BUILD[tab]())));
    return { el: page, title: 'Настройки' };
  };
})();
