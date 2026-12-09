/* Workspace — главная: сервер вживую, безопасность, Telegram, модули */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;

  function greeting() {
    const hr = new Date().getHours();
    return hr < 5 ? 'Доброй ночи' : hr < 12 ? 'Доброе утро' : hr < 18 ? 'Добрый день' : 'Добрый вечер';
  }
  const tone = (x) => (x >= 0.9 ? 'bad' : x >= 0.75 ? 'warn' : '');

  function metricCard(ic, title) {
    const val = h('div.metric-val.num');
    const sub = h('div.metric-sub');
    const badge = h('span.badge');
    const foot = h('div', { style: { marginTop: 'auto' } });
    const el = h('div.metric.glass', h('div.metric-top', icon(ic), title, badge), val, sub, foot);
    return { el, val, sub, badge, foot };
  }

  W.views.home = function () {
    const page = h('div.page');
    const u = W.user;
    const now = new Date();
    page.appendChild(h('div.hero',
      h('div', h('h2', greeting() + ', ', h('span.grad-text', u.username)),
        h('p', now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }))),
      h('div.spacer'),
      h('button.btn.hide-phone', { type: 'button', onclick: () => W.palette() }, icon('search'), 'Найти или выполнить', W.isPhone() ? null : h('kbd', 'Ctrl K'))));

    /* --- ИИ: спросить или поручить прямо с главной --- */
    if (W.ai && !W.isGuest()) {
      const q = h('input.ai-home-in', { placeholder: W.isPhone() ? 'Спроси SpryzenAI…' : 'Спроси или поручи SpryzenAI: «что у меня сегодня?», «создай заметку…»', 'aria-label': 'Вопрос SpryzenAI', enterkeyhint: 'send' });
      const ask = (t) => { t = (t || q.value).trim(); if (!t) { q.focus(); return; } q.value = ''; W.ai.drawer({ fresh: true, send: true, prompt: t, context: null }); };
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); ask(); } });
      const chips = [['☀️ Мой день', 'Что у меня сегодня: задачи, просроченное, карточки на повторение, состояние сервера? Коротко и по пунктам.'], ['🖥 Сервер', 'Как дела у сервера? Нагрузка, диск, инциденты.'], ['📬 Почта', 'Есть ли важные непрочитанные письма?'], ['🧠 Повторить', 'Сколько карточек ждут повторения и что сегодня лучше подучить?']];
      page.appendChild(h('div.ai-home.glass', W.greetEl ? W.greetEl(u.username, 'ai-home-greet') : null, h('div.ai-home-row', icon('sparkles'), q, h('button.ai-send', { type: 'button', 'aria-label': 'Спросить', onclick: () => ask() }, icon('send'))),
        h('div.ai-chips', chips.map(([l, t]) => h('button.ai-chip', { type: 'button', onclick: () => ask(t) }, l)), h('button.ai-chip', { type: 'button', onclick: () => W.go('#/m/ai') }, 'Все чаты →'))));
    }

    /* --- сервер --- */
    const hostLine = h('span.ellipsis');
    const chkBadge = h('a.badge', { href: '#/m/monitor/checks', hidden: true });
    if (W.can('monitor', 'view')) api.get('monitor/status').then((st) => {
      const c = st.checks;
      chkBadge.hidden = false;
      if (!c.total) { chkBadge.textContent = '+ проверка сайта'; chkBadge.href = '#/m/monitor/checks'; return; }
      chkBadge.className = 'badge ' + (c.down ? 'bad' : 'ok');
      chkBadge.textContent = c.down ? 'упало: ' + c.down + ' из ' + c.total : 'проверки: ' + c.up + '/' + (c.total - c.paused) + ' ✓';
    }).catch(() => {});
    page.appendChild(h('div.section-title', 'Сервер'));
    const head = h('div.card-head', h('div.card-title', h('span.dot'), hostLine), h('div.spacer'), chkBadge, W.sees('monitor') ? h('a.btn.ghost.sm.hide-m', { href: '#/m/monitor' }, 'Мониторинг', icon('right')) : null);
    const cpu = metricCard('cpu', 'Процессор');
    const mem = metricCard('memory', 'Память');
    const disk = metricCard('disk', 'Диск');
    const net = metricCard('net', 'Сеть');
    page.appendChild(h('div.glass.card', { style: { padding: '16px 16px 16px' } }, head,
      h('div.grid.g4', cpu.el, mem.el, disk.el, net.el)));
    [cpu, mem, disk, net].forEach((c) => { c.el.classList.remove('glass'); c.el.style.background = 'rgba(10,10,11,.45)'; c.el.style.border = '1px solid var(--line)'; c.el.style.borderRadius = '4px'; });

    function paint(s) {
      hostLine.textContent = s.hostname + ' · ' + s.os + ' · аптайм ' + W.duration(s.uptime);
      const hist = s.history || [];
      cpu.val.replaceChildren(String(W.pct(s.cpu)), h('small', '%'));
      cpu.sub.textContent = s.cores + ' ' + W.plural(s.cores, ['ядро', 'ядра', 'ядер']) + ' · нагрузка ' + s.load.map((x) => x.toFixed(2)).join(' ');
      cpu.badge.textContent = W.pct(s.cpu) >= 90 ? 'высокая' : 'норма'; cpu.badge.className = 'badge ' + (tone(s.cpu) || 'ok');
      cpu.foot.replaceChildren(W.sparkline(hist.map((x) => x[1]), { id: 'cpu' }));
      const mp = s.mem.used / s.mem.total;
      mem.val.replaceChildren(String(W.pct(mp)), h('small', '%'));
      mem.sub.textContent = W.bytes(s.mem.used) + ' из ' + W.bytes(s.mem.total) + (s.mem.swapTotal ? ' · swap ' + W.bytes(s.mem.swapUsed) : '');
      mem.badge.textContent = W.bytes(s.mem.total - s.mem.used) + ' своб.'; mem.badge.className = 'badge ' + (tone(mp) || 'ok');
      mem.foot.replaceChildren(W.sparkline(hist.map((x) => x[2]), { id: 'mem', color: '#a3a3a3' }));
      if (s.disk) {
        const dp = s.disk.used / s.disk.total;
        disk.val.replaceChildren(String(W.pct(dp)), h('small', '%'));
        disk.sub.textContent = W.bytes(s.disk.used) + ' из ' + W.bytes(s.disk.total);
        disk.badge.textContent = W.bytes(s.disk.free) + ' своб.'; disk.badge.className = 'badge ' + (tone(dp) || 'ok');
        disk.foot.replaceChildren(h('div.bar' + (tone(dp) ? '.' + tone(dp) : ''), h('i', { style: { width: W.pct(dp) + '%' } })));
      }
      net.val.replaceChildren(W.bytes(s.net.rx).replace(' ', ' '), h('small', '/с'));
      net.sub.textContent = '↓ ' + W.bytes(s.net.rx) + '/с · ↑ ' + W.bytes(s.net.tx) + '/с';
      net.badge.textContent = 'вход'; net.badge.className = 'badge blue';
      const mx = Math.max(1, ...hist.map((x) => x[3]));
      net.foot.replaceChildren(W.sparkline(hist.map((x) => x[3] / mx), { id: 'net', color: '#a3a3a3' }));
    }
    let timer = null;
    const load = () => api.get('system').then(paint).catch(() => { hostLine.textContent = 'сервер не ответил'; });
    load();
    timer = setInterval(() => { if (!document.hidden) load(); }, 5000);

    /* --- безопасность и Telegram (только владельцу) --- */
    const own = !W.isGuest();
    if (own) page.appendChild(h('div.section-title', 'Безопасность'));
    const secList = h('div.list');
    const sessCount = h('b', '—');
    const tgBody = h('div');
    if (own) page.appendChild(h('div.grid.g3.stack-m',
      h('div.glass.card.span2', h('div.card-head', h('div.card-title', icon('clock'), 'Последние события'), h('div.spacer'), h('a.btn.ghost.sm', { href: '#/settings/security' }, 'Журнал', icon('right'))), secList),
      h('div.grid', { style: { gap: '16px', alignContent: 'start' } },
        h('div.glass.card', h('div.card-head', h('div.card-title', icon('shieldCheck'), 'Вход')),
          h('div.list',
            h('div.li', h('div.li-ic.ok', icon('check')), h('div.li-main', h('b', '2FA включена'), h('span', 'Код из приложения при каждом входе'))),
            h('div.li', h('div.li-ic', icon('monitor')), h('div.li-main', h('b', 'Активные сессии'), h('span', 'Устройства, где ты вошёл')), h('div.li-side.keep', sessCount)))),
        h('div.glass.card', h('div.card-head', h('div.card-title', icon('send'), 'Telegram')), tgBody))));

    const EV = { login: ['Вход', 'logout'], setup: ['Workspace настроен', 'sparkles'], 'password-changed': ['Пароль изменён', 'key'], 'recovery-used': ['Вход по коду восстановления', 'alert'], 'recovery-regenerated': ['Новые коды восстановления', 'refresh'], 'session-revoked': ['Сессия закрыта', 'x'], 'telegram-chats': ['Изменены чаты Telegram', 'send'], 'check-created': ['Добавлена проверка', 'plus'], 'check-deleted': ['Удалена проверка', 'trash'], 'service-restart': ['Перезапуск сервиса', 'zap'], 'monitor-settings': ['Изменены правила мониторинга', 'settings'], 'telegram-stranger': ['Чужой написал боту', 'user'] };
    if (own) api.get('me/events').then((r) => {
      W.clear(secList);
      const list = r.events.slice(0, 6);
      if (!list.length) secList.append(h('p.muted.small', 'Пока пусто'));
      list.forEach((e) => {
        const [title, ic] = EV[e.kind] || [e.kind, 'info'];
        secList.append(h('div.li', h('div.li-ic' + (e.ok ? '' : '.bad'), icon(e.ok ? ic : 'alert')),
          h('div.li-main', h('b', e.ok ? title : title + ' — неудачно'), h('span', [e.device, e.ip, e.detail].filter(Boolean).join(' · '))),
          h('div.li-side', W.ago(e.ts))));
      });
    }).catch(() => {});
    if (own) api.get('me/sessions').then((r) => { sessCount.textContent = r.sessions.length; }).catch(() => {});
    if (own) api.get('settings/telegram').then((r) => {
      const ok = r.ready && r.chats.length;
      tgBody.append(h('div.list',
        h('div.li', h('div.li-ic' + (r.ready ? '.ok' : ''), icon(r.ready ? 'check' : 'info')), h('div.li-main', h('b', r.ready ? (r.bot && r.bot.username ? '@' + r.bot.username : 'Бот подключён') : 'Бот не подключён'), h('span', r.ready ? (r.bot && r.bot.error ? r.bot.error : 'Токен задан в конфиге') : 'Впиши TELEGRAM_BOT_TOKEN в конфиг'))),
        h('div.li', h('div.li-ic', icon('user')), h('div.li-main', h('b', 'Получатели'), h('span', r.chats.length ? r.chats.map((c) => c.name || c.id).join(', ') : 'Нет chat ID')), h('div.li-side.keep', h('a.btn.sm', { href: '#/settings/telegram' }, ok ? 'Изменить' : 'Добавить')))));
    }).catch(() => {});

    /* --- модули --- */
    page.appendChild(h('div.section-title', 'Модули'));
    page.appendChild(h('div.tiles', W.MODULES.filter((m) => m.id !== 'home' && m.id !== 'settings' && W.sees(m.id)).map((m) =>
      h('a.tile.glass', { href: W.modHash(m) },
        h('div.tile-ic', icon(m.icon)),
        m.ready ? h('span.badge.ok', 'готово') : h('span.badge', 'этап ' + m.stage),
        h('div', h('b', m.title), h('p', m.desc))))));

    return { el: page, title: 'Главная', destroy: () => clearInterval(timer) };
  };
})();
