/* Workspace — Мониторинг: обзор сервера, проверки, инциденты, правила оповещений */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const TABS = [['overview', 'Обзор', 'activity'], ['checks', 'Проверки', 'globe'], ['alerts', 'Инциденты', 'bell'], ['rules', 'Правила', 'settings']];
  const KINDS = {
    http: { title: 'Сайт', icon: 'globe', text: 'HTTP(S): код ответа, время, слово на странице, SSL' },
    tcp: { title: 'Порт', icon: 'link', text: 'TCP: база данных, почта, игровой сервер…' },
    service: { title: 'Сервис', icon: 'layers', text: 'systemd-юнит на этом сервере: nginx, docker…' },
    heartbeat: { title: 'Heartbeat', icon: 'clock', text: 'cron и бэкапы сами стучатся по ссылке' },
  };
  const LVL = { crit: 'alert', warn: 'alert', info: 'info' };
  const pctS = (x) => (x == null ? '—' : (x * 100).toFixed(x >= 0.9995 || x === 0 ? 0 : x >= 0.99 ? 2 : 1) + '%');
  const fmtMs = (ms) => (ms == null ? '—' : ms >= 1000 ? (ms / 1000).toFixed(1) + ' с' : ms + ' мс');
  const every_ = (s) => ({ 30: 'каждые 30 с', 60: 'каждую минуту', 3600: 'каждый час' }[s] || 'каждые ' + (s < 3600 ? s / 60 + ' мин' : s / 3600 + ' ч'));
  const period = (s) => ({ 300: 'раз в 5 минут', 900: 'раз в 15 минут', 3600: 'раз в час', 21600: 'раз в 6 часов', 86400: 'раз в сутки', 604800: 'раз в неделю' }[s] || 'раз в ' + Math.round(s / 60) + ' мин');
  const since = (ts) => (Date.now() - ts < 60000 ? 'только что' : W.duration((Date.now() - ts) / 1000));

  let badgeTimer = null;
  /** счётчик упавших проверок в меню */
  W.refreshMonitorBadge = function () {
    if (!W.user || !W.can('monitor', 'view')) return;
    api.get('monitor/status').then((s) => {
      const n = s.checks.down + s.alerts.crit;
      document.querySelectorAll('.nav-item[data-id="monitor"]').forEach((a) => {
        let c = a.querySelector('.cnt');
        const soon = a.querySelector('.soon'); if (soon) soon.remove();
        if (!n) { if (c) c.remove(); return; }
        if (!c) { c = h('span.cnt'); a.appendChild(c); }
        c.textContent = n;
      });
      W.monitorStatus = s;
    }).catch(() => {});
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(W.refreshMonitorBadge, 30000);
  };

  W.modViews.monitor = function (tab) {
    tab = TABS.some((t) => t[0] === tab) ? tab : 'overview';
    const page = h('div.page');
    const timers = [];
    const every = (ms, fn) => timers.push(setInterval(() => { if (!document.hidden) fn(); }, ms));
    const pills = h('div.pills');
    page.appendChild(h('div.hero',
      h('div', h('h2', 'Мониторинг'), h('p', 'Сервер, сайты и сервисы — тревоги прилетают в Telegram'), pills),
      h('div.spacer'),
      W.ai ? W.ai.button({ label: 'Спросить ИИ', title: 'Сервер', text: '', actions: [
        { label: 'Как дела у сервера?', icon: 'activity', chat: true, prompt: 'Проверь сервер: нагрузка, память, диск (и прогноз), процессы-обжоры, открытые инциденты, обновления безопасности. Коротко: всё ли в порядке и что сделать.' },
        { label: 'Почему тормозит?', icon: 'cpu', chat: true, prompt: 'Сервер тормозит. Найди причину: посмотри процессы, нагрузку, память, диск и логи сервисов. Предложи решение.' },
        { label: 'Чем забит диск?', icon: 'disk', chat: true, prompt: 'Разберись, чем занят диск на сервере (команды du/df через shell), и предложи, что можно безопасно почистить. Ничего не удаляй без моего разрешения.' },
        { label: 'Проверка безопасности', icon: 'shieldCheck', chat: true, prompt: 'Проверь безопасность сервера: открытые порты, попытки входа по SSH, обновления безопасности, firewall. Что исправить в первую очередь?' },
        { label: 'Настроить мониторинг', icon: 'plus', chat: true, prompt: 'Посмотри, какие сервисы и порты работают на сервере, и предложи, какие проверки мониторинга добавить. После моего «да» — добавь.' },
      ] }) : null,
      h('button.btn.primary', { type: 'button', onclick: () => editCheck(null, () => W.go('#/m/monitor/checks')) }, icon('plus'), 'Добавить проверку')));
    W.aiCtx.monitor = () => { const s = W.monitorStatus; return { label: 'Мониторинг', text: 'Открыт мониторинг, вкладка «' + tab + '».' + (s ? ' Проверок: ' + s.checks.total + ', упало: ' + s.checks.down + '; инцидентов: критических ' + s.alerts.crit + ', предупреждений ' + s.alerts.warn + '.' : ''),
      chips: [{ label: 'Что с сервером?', prompt: 'Как сейчас сервер? Кратко.' }, { label: 'Разбери инциденты', prompt: 'Разбери открытые инциденты: причины и что сделать.' }, { label: 'Что почистить?', prompt: 'Чем забит диск и что можно почистить?' }] }; };
    const counts = {};
    page.appendChild(h('div.toolbar', h('nav.seg', { 'aria-label': 'Разделы мониторинга' }, TABS.map(([id, t, ic]) =>
      h('a' + (id === tab ? '.on' : ''), { href: '#/m/monitor/' + id }, icon(ic), t, (counts[id] = h('span.count', { hidden: true })))))));
    const body = h('div');
    page.appendChild(body);

    function status() {
      api.get('monitor/status').then((s) => {
        const c = s.checks, open = s.alerts.crit + s.alerts.warn + s.alerts.info;
        pills.replaceChildren(
          h('span.pill', h('span.dot' + (c.down ? '.bad' : c.total ? '' : '.off')), c.total ? h('span', h('b', c.up), ' из ' + (c.total - c.paused) + ' проверок в норме') : 'Проверок пока нет'),
          h('span.pill', h('span.dot' + (open ? (s.alerts.crit ? '.bad' : '.warn') : '')), open ? h('span', 'Открыто инцидентов: ', h('b', open)) : 'Инцидентов нет'),
          h('a.pill', { href: '#/settings/telegram' }, h('span.dot' + (s.telegram ? '' : '.off')), s.telegram ? 'Telegram подключён' : 'Telegram не подключён'));
        counts.checks.hidden = !c.down; counts.checks.textContent = c.down;
        counts.alerts.hidden = !open; counts.alerts.textContent = open;
      }).catch(() => {});
    }
    status();
    every(15000, status);

    ({ overview, checks, alerts, rules })[tab](body, every, status);
    return { el: page, title: 'Мониторинг', destroy: () => { timers.forEach(clearInterval); delete W.aiCtx.monitor; } };
  };

  /* ================= обзор ================= */
  function overview(body, every) {
    let range = localStorage.getItem('ws:monRange') || '24h';
    const seg = h('div.seg', [['1h', '1 ч'], ['24h', '24 ч'], ['7d', '7 дн'], ['30d', '30 дн']].map(([r, t]) =>
      h('button' + (r === range ? '.on' : ''), { type: 'button', onclick: (e) => { range = r; localStorage.setItem('ws:monRange', r); seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); load(); } }, t)));
    const grid = h('div.grid.g2.stack-m');
    const lower = h('div.grid.g3.stack-m', { style: { marginTop: '16px' } });
    body.append(h('div.section-title', 'История'), h('div.row', { style: { marginBottom: '14px' } }, seg), grid, lower);

    const card = (ic, title) => {
      const val = h('div.chart-val'), legend = h('div.chart-legend'), box = h('div'), foot = h('div.chart-foot');
      const el = h('div.glass.chart-card', h('div.chart-head', h('div.card-title', icon(ic), title), legend, val), box, foot);
      return { el, val, legend, box, foot };
    };
    const cpu = card('cpu', 'Процессор'), mem = card('memory', 'Память'), net = card('net', 'Сеть'), disk = card('disk', 'Диск');
    grid.append(cpu.el, mem.el, net.el, disk.el);
    const leg = (items) => items.map(([c, t]) => h('span', h('i', { style: { background: c } }), t));
    cpu.legend.append(...leg([['#ececec', 'среднее'], ['#a78bfa', 'пик']]));
    mem.legend.append(...leg([['#22d3ee', 'RAM'], ['#f472b6', 'swap']]));
    net.legend.append(...leg([['#ececec', 'вход'], ['#34d399', 'выход']]));

    let liveMode = false;
    async function load() {
      let o;
      try { o = await api.get('monitor/overview?range=' + range); } catch (e) { W.toast(e.message, 'bad'); return; }
      let s = o.series;
      liveMode = s.length < 5;
      if (liveMode) {
        // свежая установка: истории ещё нет — показываем живые 5-секундные замеры за 15 минут
        const live = await api.get('system');
        s = live.history.map((x) => [x[0], x[1], x[1], x[2], 0, live.load[0], live.disk && live.disk.used, live.disk && live.disk.total, x[3], x[4]]);
      }
      const t = s.map((x) => x[0]);
      const pctF = (v) => Math.round(v * 100) + '%';
      cpu.box.replaceChildren(W.chart({ times: t, max: 1, yFmt: pctF, lines: [{ values: s.map((x) => x[2]), color: '#a78bfa', label: 'пик', fill: false, width: 1.2, opacity: 0.7 }, { values: s.map((x) => x[1]), color: '#ececec', label: 'CPU' }] }));
      mem.box.replaceChildren(W.chart({ times: t, max: 1, yFmt: pctF, lines: [{ values: s.map((x) => x[3]), color: '#22d3ee', label: 'RAM' }, { values: s.map((x) => x[4]), color: '#f472b6', label: 'swap', fill: false, width: 1.3 }] }));
      const bps = (v) => W.bytes(v) + '/с';
      net.box.replaceChildren(W.chart({ times: t, yFmt: bps, lines: [{ values: s.map((x) => x[8]), color: '#ececec', label: 'вход' }, { values: s.map((x) => x[9]), color: '#34d399', label: 'выход', fill: false }] }));
      const total = s.reduce((a, x) => Math.max(a, x[7] || 0), 0);
      disk.box.replaceChildren(W.chart({ times: t, max: total || undefined, yFmt: (v) => W.bytes(v, 0), lines: [{ values: s.map((x) => x[6]), color: '#ececec', label: 'занято' }] }));
      const last = s[s.length - 1];
      if (last) {
        cpu.val.replaceChildren(String(Math.round(last[1] * 100)), h('small', '%'));
        mem.val.replaceChildren(String(Math.round(last[3] * 100)), h('small', '%'));
        net.val.replaceChildren(W.bytes(last[8]), h('small', '/с'));
        if (last[7]) disk.val.replaceChildren(String(Math.round((last[6] / last[7]) * 100)), h('small', '%'));
      }
      const avgCpu = s.length ? s.reduce((a, x) => a + x[1], 0) / s.length : 0;
      cpu.foot.textContent = s.length ? 'В среднем ' + Math.round(avgCpu * 100) + '%, пик ' + Math.round(Math.max(...s.map((x) => x[2])) * 100) + '% · нагрузка ' + (last ? last[5] : '—') : '';
      mem.foot.textContent = s.length ? 'Пик ' + Math.round(Math.max(...s.map((x) => x[3])) * 100) + '%' : '';
      const rxSum = s.length > 1 ? s.reduce((a, x, i) => (i ? a + x[8] * (x[0] - s[i - 1][0]) / 1000 : a), 0) : 0;
      const txSum = s.length > 1 ? s.reduce((a, x, i) => (i ? a + x[9] * (x[0] - s[i - 1][0]) / 1000 : a), 0) : 0;
      net.foot.textContent = 'За период ≈ ↓ ' + W.bytes(rxSum) + ' · ↑ ' + W.bytes(txSum);
      const f = o.forecast;
      disk.foot.replaceChildren(!f.ready ? 'Прогноз появится, когда накопится ~6 часов истории'
        : f.daysLeft == null ? h('span', '✓ Диск не растёт' + (f.perDay < 0 ? ' — даже освобождается' : ''))
          : h('span', 'Растёт на ' + W.bytes(f.perDay) + ' в день · ', h('b', { style: { color: f.daysLeft < 14 ? 'var(--warn)' : 'var(--text)' } }, 'хватит на ~' + Math.round(f.daysLeft) + ' ' + W.plural(Math.round(f.daysLeft), ['день', 'дня', 'дней']))));
      paintLower(o);
    }

    /* процессы, порты, безопасность */
    const procBox = h('div'), portsBox = h('div'), secBox = h('div');
    let procBy = 'byCpu';
    const procSeg = h('div.seg', { style: { padding: '3px' } }, [['byCpu', 'CPU'], ['byMem', 'Память']].map(([k, t]) => h('button' + (k === procBy ? '.on' : ''), { type: 'button', style: { height: '28px', padding: '0 10px', fontSize: '12.5px' }, onclick: (e) => { procBy = k; procSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); procs(); } }, t)));
    lower.append(
      h('div.glass.card.span2', h('div.card-head', h('div.card-title', icon('zap'), 'Процессы'), h('div.spacer'), procSeg), procBox),
      h('div.grid', { style: { gap: '16px', alignContent: 'start' } },
        h('div.glass.card', h('div.card-head', h('div.card-title', icon('shieldCheck'), 'Безопасность сервера')), secBox),
        h('div.glass.card', h('div.card-head', h('div.card-title', icon('link'), 'Открытые порты')), portsBox)));
    async function procs() {
      try {
        const p = await api.get('monitor/processes');
        const list = p[procBy].slice(0, 8);
        procBox.replaceChildren(h('table.ptable', h('thead', h('tr', h('th', 'Процесс'), h('th.r', 'CPU'), h('th.r', 'Память'))),
          h('tbody', list.map((x) => h('tr',
            h('td.name', { title: x.cmd || x.name }, h('b', x.name), h('span', String(x.pid))),
            h('td.r', Math.round(x.cpu * 100) + '%', h('span.mini-bar', h('i', { style: { width: Math.min(100, x.cpu * 100) + '%' } }))),
            h('td.r', W.bytes(x.rss)))))),
          h('p.hint', { style: { margin: '10px 0 0' } }, 'Всего процессов: ' + p.count + '. CPU — доля одного ядра.'));
      } catch { /* нет доступа к /proc */ }
    }
    function paintLower(o) {
      portsBox.replaceChildren(o.ports.length ? h('div.ports', o.ports.map((p) => h('span.port' + (p.public ? '.pub' : ''), { title: p.ip }, p.port, h('span', p.public ? 'наружу' : 'локально')))) : h('p.hint', 'Не удалось прочитать порты'),
        h('p.hint', { style: { margin: '10px 0 0' } }, '«Наружу» — слушает все адреса. Закрывай лишнее фаерволом.'));
      const sh = o.ssh, u = o.updates;
      const rows = [];
      if (sh.ok === false) rows.push(h('div.li', h('div.li-ic.bad', icon('alert')), h('div.li-main', h('b', 'SSH-журнал недоступен'), h('span', sh.error || ''))));
      else if (sh.ok) {
        rows.push(h('div.li', h('div.li-ic.ok', icon('terminal')), h('div.li-main', h('b', 'SSH-входов сегодня: ' + sh.today.logins), h('span', sh.today.recent.length ? sh.today.recent.slice(0, 2).map((x) => x[1] + ' с ' + x[2]).join(', ') : 'Сообщаю в Telegram о каждом входе'))));
        rows.push(h('div.li', h('div.li-ic' + (sh.today.fails > 100 ? '.bad' : ''), icon('lock')), h('div.li-main', h('b', 'Неудачных попыток: ' + sh.today.fails), h('span', sh.today.top.length ? sh.today.top.slice(0, 3).map(([ip, n]) => ip + ' ×' + n).join(', ') : 'Никто не ломится'))));
      } else rows.push(h('div.li', h('div.li-ic', icon('clock')), h('div.li-main', h('b', 'SSH-журнал'), h('span', 'Первая проверка — через минуту после запуска'))));
      if (u.known) rows.push(h('div.li', h('div.li-ic' + (u.security ? '.bad' : '.ok'), icon(u.security ? 'download' : 'check')), h('div.li-main', h('b', u.security ? 'Обновлений безопасности: ' + u.security : 'Система обновлена'), h('span', u.total ? 'Всего доступно: ' + u.total + ' · sudo apt upgrade' : 'Ubuntu проверяет обновления сама'))));
      if (u.reboot) rows.push(h('div.li', h('div.li-ic.bad', icon('refresh')), h('div.li-main', h('b', 'Нужна перезагрузка'), h('span', u.rebootPkgs.slice(0, 3).join(', ') || 'после обновления ядра'))));
      secBox.replaceChildren(h('div.list', rows));
    }
    load(); procs();
    every(60000, load);
    every(5000, () => { if (liveMode) load(); }); // пока истории нет — живые замеры раз в 5 с
    every(5000, procs);
  }

  /* ================= проверки ================= */
  function checks(body, every, status) {
    const list = h('div.checks');
    body.append(list);
    async function load() {
      let r;
      try { r = await api.get('monitor/checks'); } catch (e) { W.toast(e.message, 'bad'); return; }
      W.clear(list);
      if (!r.checks.length) {
        list.append(h('div.glass.card.empty',
          h('div.tile-ic', icon('activity')), h('h3', 'Что будем сторожить?'),
          h('p', 'Добавь сайт, порт, сервис или cron-задачу — как только что-то упадёт, бот напишет в Telegram с кнопками «заглушить» и «проверить».'),
          h('div.kinds', Object.entries(KINDS).map(([k, v]) => h('button.kind', { type: 'button', onclick: () => editCheck(null, load, k) }, h('div.tile-ic', icon(v.icon)), h('b', v.title), h('span', v.text))))));
        return;
      }
      r.checks.forEach((c) => list.append(row(c)));
    }
    function row(c) {
      const k = KINDS[c.kind];
      const stateText = c.state === 'down' ? (Date.now() - c.since < 60000 ? 'упал только что' : 'лежит ' + since(c.since))
        : c.state === 'up' ? (c.kind === 'heartbeat' ? 'сигнал ' + W.ago(c.lastTs) : Date.now() - c.since < 60000 ? 'в строю' : 'работает ' + since(c.since))
          : c.state === 'paused' ? 'на паузе' : c.kind === 'heartbeat' ? 'ждёт сигнала' : 'проверяю…';
      const bars = Array.from({ length: 45 - c.recent.length }, () => h('i.na')).concat(c.recent.map(([ts, ok, ms]) => h('i' + (ok ? '' : '.no'), { title: new Date(ts).toLocaleString('ru-RU') + (ms != null ? ' · ' + ms + ' мс' : '') })));
      const more = h('button.icon-btn', { type: 'button', 'aria-label': 'Действия', onclick: (e) => W.menu(e.currentTarget, [
        c.kind !== 'heartbeat' && { icon: 'refresh', label: 'Проверить сейчас', onClick: () => act('run', c) },
        { icon: 'settings', label: 'Изменить', onClick: () => editCheck(c, load) },
        c.hbUrl && { icon: 'copy', label: 'Скопировать ссылку', onClick: () => W.copy(c.hbUrl, 'Ссылка скопирована') },
        c.kind === 'service' && { icon: 'note', label: 'Логи сервиса', onClick: () => logs(c) },
        c.kind === 'service' && { icon: 'zap', label: 'Перезапустить', onClick: () => restart(c) },
        W.ai && { icon: 'sparkles', label: c.state === 'down' ? 'ИИ: почему упало и как поднять' : 'ИИ: разобрать проверку', onClick: () => W.ai.drawer({ fresh: true, send: true, prompt: (c.state === 'down' ? 'Проверка «' + c.name + '» упала. Выясни причину (логи, статус сервиса, порты) и предложи, как поднять.' : 'Разбери проверку «' + c.name + '»: стабильно ли работает, нормальное ли время ответа.'), context: { label: 'Проверка «' + c.name + '»', text: JSON.stringify({ id: c.id, name: c.name, kind: c.kind, target: c.target, state: c.state, lastError: c.lastError, lastMs: c.lastMs, up24: c.up24 }) } }) },
        '-',
        c.mutedUntil ? { icon: 'bell', label: 'Включить оповещения', onClick: () => mute(c, 0) } : { icon: 'bell', label: 'Заглушить на 1 час', onClick: () => mute(c, 60) },
        !c.mutedUntil && { icon: 'bell', label: 'Заглушить на сутки', onClick: () => mute(c, 1440) },
        { icon: c.enabled ? 'clock' : 'check', label: c.enabled ? 'Поставить на паузу' : 'Возобновить', onClick: () => api.put('monitor/checks/' + c.id, { ...c, enabled: !c.enabled }).then(load) },
        { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => { if (await W.confirm('Удалить «' + c.name + '»?', 'История и инциденты этой проверки исчезнут.', 'Удалить', true)) { await api.del('monitor/checks/' + c.id); W.toast('Удалено', 'ok'); load(); status(); } } },
      ]) }, icon('more'));
      return h('div.chk.glass', { dataset: { id: c.id } },
        h('span.chk-dot.' + c.state, { title: stateText }),
        h('div.chk-main',
          h('b', icon(k.icon), c.name, c.mutedUntil ? h('span.badge', { title: 'Заглушено до ' + new Date(c.mutedUntil).toLocaleString('ru-RU') }, '🔕') : null),
          h('span', c.kind === 'heartbeat' ? period(c.interval) + ' · ' + c.hbUrl : c.target + ' · ' + every_(c.interval)),
          c.state === 'down' && c.lastError ? h('em', c.lastError, W.ai ? h('button.ai-btn.chk-ai', { type: 'button', title: 'ИИ: почему упало', onclick: () => W.ai.drawer({ fresh: true, send: true, prompt: 'Проверка «' + c.name + '» (' + c.target + ') упала с ошибкой: ' + c.lastError + '. Выясни причину и предложи, как поднять.' }) }, icon('sparkles'), h('span', 'Почему?')) : null) : null),
        h('div.ubar', { title: 'Последние проверки' }, bars),
        h('div.chk-stat', h('b', pctS(c.up24)), h('span', c.kind === 'heartbeat' ? stateText : fmtMs(c.lastMs) + ' · ' + stateText)),
        more);
    }
    async function act(kind, c) { try { await api.post('monitor/checks/' + c.id + '/run'); await load(); status(); W.toast('Проверено', 'ok'); } catch (e) { W.toast(e.message, 'bad'); } }
    async function mute(c, minutes) { await api.post('monitor/checks/' + c.id + '/mute', { minutes }); W.toast(minutes ? 'Заглушено' : 'Оповещения включены', 'ok'); load(); }
    async function logs(c) {
      const pre = h('pre.code-box', { style: { maxHeight: '60vh', whiteSpace: 'pre-wrap', fontSize: '12px' } }, 'Загружаю…');
      W.sheet({ title: 'Логи · ' + c.target, wide: true, body: pre });
      try { pre.textContent = (await api.get('monitor/checks/' + c.id + '/logs')).logs; pre.scrollTop = pre.scrollHeight; } catch (e) { pre.textContent = e.message; }
    }
    async function restart(c) {
      if (!(await W.confirm('Перезапустить ' + c.target + '?', 'Сервис будет недоступен несколько секунд.', 'Перезапустить', true))) return;
      try { await api.post('monitor/checks/' + c.id + '/restart'); W.toast('Перезапускаю…', 'ok'); setTimeout(load, 4000); } catch (e) { W.toast(e.message, 'bad'); }
    }
    load();
    every(15000, load);
  }

  /* ---------- добавить / изменить проверку ---------- */
  function editCheck(c, done, kind0) {
    let kind = c ? c.kind : kind0 || 'http';
    const cfg = (c && c.cfg) || {};
    const err = h('div.error-box', { role: 'alert' });
    const fields = h('div', { style: { display: 'grid', gap: '14px' } });
    const kinds = c ? null : h('div.kinds', Object.entries(KINDS).map(([k, v]) => h('button.kind' + (k === kind ? '.on' : ''), { type: 'button', dataset: { k }, onclick: () => { kind = k; kinds.querySelectorAll('.kind').forEach((b) => b.classList.toggle('on', b.dataset.k === k)); build(); } }, h('div.tile-ic', icon(v.icon)), h('b', v.title), h('span', v.text))));
    const name = h('input.input', { value: c ? c.name : '', placeholder: 'Как назвать', maxlength: 60 });
    let get = () => ({});
    const sel = (opts, val) => h('select.input', opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(val) ? true : null }, t)));
    function build() {
      W.clear(fields);
      fields.append(h('label.field', h('span', 'Название'), name));
      if (kind === 'http') {
        const url = h('input.input.mono', { value: c ? c.target : '', placeholder: 'https://example.com', inputmode: 'url', autocapitalize: 'off', spellcheck: 'false' });
        const every_ = sel([[30, 'каждые 30 с'], [60, 'каждую минуту'], [300, 'каждые 5 мин'], [900, 'каждые 15 мин'], [3600, 'каждый час']], c ? c.interval : 60);
        const kw = h('input.input', { value: cfg.keyword || '', placeholder: 'например, «Купить» — если пропадёт, тревога' });
        const expect = h('input.input.mono', { value: cfg.expect || '', placeholder: 'любой 2xx/3xx', inputmode: 'numeric', maxlength: 3 });
        const method = sel([['GET', 'GET'], ['HEAD', 'HEAD (быстрее)']], cfg.method || 'GET');
        const timeout = sel([[5, '5 с'], [10, '10 с'], [20, '20 с'], [30, '30 с']], cfg.timeout || 10);
        const retries = sel([[1, 'сразу'], [2, 'после 2 неудач'], [3, 'после 3 неудач']], cfg.retries || 2);
        const ssl = h('input', { type: 'checkbox', checked: cfg.ssl !== false });
        fields.append(h('label.field', h('span', 'Адрес'), url), h('label.field', h('span', 'Как часто'), every_),
          h('details.more', h('summary', 'Дополнительно'), h('div', { style: { display: 'grid', gap: '14px' } },
            h('label.field', h('span', 'Слово на странице'), kw),
            h('div.form-2', h('label.field', h('span', 'Ожидаемый код'), expect), h('label.field', h('span', 'Метод'), method)),
            h('div.form-2', h('label.field', h('span', 'Таймаут'), timeout), h('label.field', h('span', 'Тревога'), retries)),
            h('label.row', { style: { justifyContent: 'space-between' } }, h('span.hint', 'Следить за SSL-сертификатом'), h('span.switch', ssl, h('i'))))));
        get = () => ({ target: url.value.trim(), interval: +every_.value, cfg: { keyword: kw.value, expect: expect.value.trim(), method: method.value, timeout: +timeout.value, retries: +retries.value, ssl: ssl.checked } });
        setTimeout(() => (c ? name : url).focus(), 60);
      } else if (kind === 'tcp') {
        const target = h('input.input.mono', { value: c ? c.target : '', placeholder: 'db.example.com:5432', autocapitalize: 'off', spellcheck: 'false' });
        const every_ = sel([[30, 'каждые 30 с'], [60, 'каждую минуту'], [300, 'каждые 5 мин'], [900, 'каждые 15 мин']], c ? c.interval : 60);
        const retries = sel([[1, 'сразу'], [2, 'после 2 неудач'], [3, 'после 3 неудач']], cfg.retries || 2);
        fields.append(h('label.field', h('span', 'Хост и порт'), target), h('div.form-2', h('label.field', h('span', 'Как часто'), every_), h('label.field', h('span', 'Тревога'), retries)));
        get = () => ({ target: target.value.trim(), interval: +every_.value, cfg: { retries: +retries.value, timeout: 5 } });
      } else if (kind === 'service') {
        const target = h('input.input.mono', { value: c ? c.target : '', placeholder: 'nginx', autocapitalize: 'off', spellcheck: 'false' });
        const every_ = sel([[30, 'каждые 30 с'], [60, 'каждую минуту'], [300, 'каждые 5 мин']], c ? c.interval : 60);
        fields.append(h('label.field', h('span', 'systemd-юнит'), target), h('label.field', h('span', 'Как часто'), every_),
          h('p.hint', 'Список: ', h('code', 'systemctl list-units --type=service'), '. Если сервис начнёт перезапускаться по кругу — тоже скажу. Из Telegram можно перезапустить и посмотреть логи.'));
        get = () => ({ target: target.value.trim(), interval: +every_.value });
      } else {
        const period = sel([[300, '5 минут'], [900, '15 минут'], [3600, 'час'], [21600, '6 часов'], [86400, 'сутки'], [604800, 'неделю']], c ? c.interval : 86400);
        const grace = sel([[60, '1 мин'], [300, '5 мин'], [900, '15 мин'], [3600, '1 ч'], [10800, '3 ч']], cfg.grace || 900);
        fields.append(h('div.form-2', h('label.field', h('span', 'Сигнал приходит раз в'), period), h('label.field', h('span', 'Можно опоздать на'), grace)));
        if (c && c.hbUrl) fields.append(hbHelp(c.hbUrl));
        else fields.append(h('p.hint', 'После сохранения получишь ссылку. Добавь её в конец своей cron-задачи или скрипта бэкапа — если сигнал не придёт вовремя, бот напишет.'));
        get = () => ({ interval: +period.value, cfg: { grace: +grace.value } });
      }
      fields.append(err);
    }
    build();
    const s = W.sheet({
      title: c ? 'Проверка · ' + c.name : 'Новая проверка', wide: true,
      body: [kinds, fields],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: c ? 'Сохранить' : 'Добавить', kind: 'primary', icon: 'check', onClick: async (close) => {
        err.textContent = '';
        const v = get();
        const payload = { kind, name: name.value.trim() || (KINDS[kind].title + ' ' + (v.target || '')).trim(), ...v };
        try {
          const r = c ? await api.put('monitor/checks/' + c.id, { ...payload, enabled: c.enabled }) : await api.post('monitor/checks', payload);
          close();
          W.toast(c ? 'Сохранено' : 'Проверка добавлена', 'ok');
          // ссылку heartbeat показываем отдельно; обновляем список, когда шторку закроют
          if (!c && r.hbUrl) W.sheet({ title: 'Ссылка для heartbeat', wide: true, body: hbHelp(r.hbUrl), actions: [{ label: 'Готово', kind: 'primary' }], onClose: done });
          else if (done) setTimeout(done, c ? 0 : 600);
          if (W.refreshMonitorBadge) W.refreshMonitorBadge();
        } catch (e) { err.textContent = e.message; }
      } }],
    });
    return s;
  }
  function hbHelp(url) {
    const cron = '0 3 * * *  /root/backup.sh && curl -fsS -m 10 --retry 3 ' + url + ' > /dev/null';
    return h('div', { style: { display: 'grid', gap: '12px' } },
      h('div.secret', h('span', url), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать', onclick: () => W.copy(url, 'Ссылка скопирована') }, icon('copy'))),
      h('p.hint', 'Пример для crontab — сигнал уйдёт, только если бэкап прошёл успешно:'),
      h('div.code-box', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: '12px' } }, cron),
      h('button.btn.sm', { type: 'button', style: { justifySelf: 'start' }, onclick: () => W.copy(cron, 'Пример скопирован') }, icon('copy'), 'Скопировать пример'));
  }
  W.addCheck = (kind) => editCheck(null, () => W.go('#/m/monitor/checks'), kind);

  /* ================= инциденты ================= */
  function alerts(body, every) {
    const open = h('div.list'), mutesBox = h('div'), hist = h('div.list');
    body.append(
      h('div.glass.card', h('div.card-head', h('div.card-title', icon('alert'), 'Сейчас открыто')), open),
      mutesBox,
      h('div.section-title', 'История'),
      h('div.glass.card', hist));
    const when = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    function item(a, isOpen) {
      const lasting = a.resolved && a.resolved !== a.ts ? 'длилось ' + W.duration((a.resolved - a.ts) / 1000) : a.resolved ? 'событие' : 'уже ' + W.duration((Date.now() - a.ts) / 1000);
      return h('div.inc',
        h('div.inc-ic.' + a.level, icon(a.key.startsWith('ssh:') ? 'terminal' : LVL[a.level])),
        h('div', h('b', a.title), a.text ? h('p', a.text) : null,
          isOpen ? h('div.row', { style: { marginTop: '8px' } },
            h('button.btn.sm', { type: 'button', onclick: async () => { await api.post('monitor/mute', { key: a.key, minutes: 60 }); W.toast('Заглушено на час', 'ok'); load(); } }, icon('bell'), '1 ч'),
            h('button.btn.sm', { type: 'button', onclick: async () => { await api.post('monitor/mute', { key: a.key, minutes: 1440 }); W.toast('Заглушено на сутки', 'ok'); load(); } }, icon('bell'), '24 ч'),
            W.ai ? h('button.ai-btn', { type: 'button', onclick: () => W.ai.drawer({ fresh: true, send: true, prompt: 'Инцидент: «' + a.title + '»' + (a.text ? ' — ' + a.text : '') + '. Объясни, что это значит, насколько опасно, найди причину на сервере и предложи, что сделать.' }) }, icon('sparkles'), h('span', 'Разобрать с ИИ')) : null) : null),
        h('div.when', h('b', when(a.ts)), h('div', lasting)));
    }
    async function load() {
      const [r, m] = await Promise.all([api.get('monitor/alerts'), api.get('monitor/mutes')]).catch((e) => { W.toast(e.message, 'bad'); return [null, null]; });
      if (!r) return;
      open.replaceChildren(...(r.open.length ? r.open.map((a) => item(a, true)) : [h('div.li', h('div.li-ic.ok', icon('check')), h('div.li-main', h('b', 'Всё спокойно'), h('span', 'Открытых инцидентов нет')))]));
      mutesBox.replaceChildren(m.mutes.length ? h('div.glass.card', { style: { marginTop: '16px' } }, h('div.card-head', h('div.card-title', icon('bell'), 'Заглушено')),
        h('div.list', m.mutes.map((x) => h('div.li', h('div.li-ic', icon('bell')), h('div.li-main', h('b', x.name), h('span', 'до ' + when(x.until))),
          h('div.li-side.keep', h('button.btn.sm', { type: 'button', onclick: async () => { await api.post('monitor/mute', { key: x.key, minutes: 0 }); load(); } }, 'Включить')))))) : '');
      hist.replaceChildren(...(r.recent.length ? r.recent.map((a) => item(a, false)) : [h('p.hint', 'Пока пусто — и это хорошо')]));
    }
    load();
    every(20000, load);
  }

  /* ================= правила ================= */
  function rules(body) {
    let S = null, dirty = false;
    const wrap = h('div.s-body');
    const bar = h('div.save-bar', { hidden: true }, icon('info'), 'Есть несохранённые изменения', h('div.spacer'),
      h('button.btn.ghost.sm', { type: 'button', onclick: () => draw() }, 'Отменить'),
      h('button.btn.primary.sm', { type: 'button', onclick: save }, icon('check'), 'Сохранить'));
    body.append(wrap, bar);
    const touch = () => { dirty = true; bar.hidden = false; };
    const sw = (obj, k, onChange) => { const i = h('input', { type: 'checkbox', checked: !!obj[k], onchange: () => { obj[k] = i.checked; touch(); if (onChange) onChange(i.checked); } }); return h('label.switch', i, h('i')); };
    const num = (obj, k, min, max) => h('input.input.sm.num-in', { type: 'number', min, max, value: obj[k], oninput: (e) => { obj[k] = +e.target.value; touch(); } });
    const time = (obj, k) => h('input.input.sm', { type: 'time', value: obj[k], style: { width: '110px' }, oninput: (e) => { obj[k] = e.target.value; touch(); } });
    function rule(obj, title, text, vals) {
      const el = h('div.rule' + (obj.on ? '' : '.off'));
      el.append(sw(obj, 'on', (on) => el.classList.toggle('off', !on)), h('div.grow', h('b', title), h('span', text)), h('div.vals', vals));
      return el;
    }
    async function load() {
      const r = await api.get('monitor/settings');
      S = r.settings; S._meta = { telegram: r.telegram, bot: r.bot };
      draw();
    }
    function draw() {
      if (dirty) { dirty = false; bar.hidden = true; return load(); }
      const s = S, R = s.rules;
      const tzList = (Intl.supportedValuesOf && Intl.supportedValuesOf('timeZone')) || [s.tz];
      const tz = h('select.input.sm', { style: { maxWidth: '220px' }, onchange: (e) => { s.tz = e.target.value; touch(); } }, tzList.map((z) => h('option', { value: z, selected: z === s.tz ? true : null }, z.replace(/_/g, ' '))));
      const sshLim = h('div.vals', 'от', num(s.ssh, 'limit', 3, 10000), 'попыток за 10 мин');
      const m = S._meta;
      wrap.replaceChildren(
        m.telegram ? null : h('div.glass.s-card', h('h3', icon('send'), 'Бот не подключён'), h('p', 'Правила работают, инциденты пишутся в историю, но в Telegram ничего не уйдёт, пока не впишешь TELEGRAM_BOT_TOKEN в конфиг.'), h('a.btn.sm', { href: '#/settings/telegram' }, 'Как подключить')),
        h('div.glass.s-card', h('h3', icon('server'), 'Сервер'), h('p', 'Тревога, когда значение держится выше порога. Когда вернётся в норму — придёт 🟢.'),
          rule(R.cpu, 'Процессор', 'Средняя загрузка всех ядер', ['≥', num(R.cpu, 'limit', 10, 100), '% дольше', num(R.cpu, 'minutes', 1, 15), 'мин']),
          rule(R.mem, 'Память', 'Занятая RAM без кэша', ['≥', num(R.mem, 'limit', 10, 100), '% дольше', num(R.mem, 'minutes', 1, 15), 'мин']),
          rule(R.swap, 'Swap', 'Если сервер начал свопиться — он тормозит', ['≥', num(R.swap, 'limit', 5, 100), '% дольше', num(R.swap, 'minutes', 1, 15), 'мин']),
          rule(R.disk, 'Диск', 'Заполненность корневого раздела', ['≥', num(R.disk, 'limit', 10, 99), '%']),
          rule(R.forecast, 'Прогноз диска', 'По тренду за неделю', ['кончится раньше чем через', num(R.forecast, 'days', 1, 90), 'дн.'])),
        h('div.glass.s-card', h('h3', icon('shieldCheck'), 'Безопасность'),
          h('div.rule', sw(s.ssh, 'logins'), h('div.grow', h('b', 'SSH-входы'), h('span', 'Сообщать о каждом успешном входе на сервер')), h('span')),
          h('div.rule', sw(s.ssh, 'brute', (on) => sshLim.classList.toggle('off', !on)), h('div.grow', h('b', 'Подбор паролей'), h('span', 'Не чаще раза в час, с самыми настырными IP')), sshLim),
          h('div.rule', h('span'), h('div.grow', h('b', 'SSL-сертификаты'), h('span', 'Для сайтов из проверок')), h('div.vals', 'за', num(s.ssl, 'days', 1, 60), 'дн. до конца')),
          h('div.rule', sw(s.updates, 'on'), h('div.grow', h('b', 'Обновления Ubuntu'), h('span', 'Обновления безопасности и нужна ли перезагрузка')), h('span'))),
        h('div.glass.s-card', h('h3', icon('clock'), 'Когда беспокоить'),
          h('div.rule', sw(s.quiet, 'on'), h('div.grow', h('b', 'Тихие часы'), h('span', 'Сообщения приходят без звука')), h('div.vals', 'с', time(s.quiet, 'from'), 'до', time(s.quiet, 'to'))),
          h('div.rule', sw(s.quiet, 'loudCritical'), h('div.grow', h('b', 'Критичное — всегда со звуком'), h('span', 'Сайт или сервис упал — разбудить даже ночью')), h('span')),
          h('div.rule', sw(s.summary, 'on'), h('div.grow', h('b', 'Вечерняя сводка'), h('span', 'Сервер, аптайм, инциденты, SSH, обновления — одним сообщением')), h('div.vals', 'в', time(s.summary, 'at'))),
          h('div.rule', h('span'), h('div.grow', h('b', 'Часовой пояс'), h('span', 'Для тихих часов и сводки')), h('div.vals', tz)),
          h('div.row', { style: { marginTop: '8px', flexWrap: 'wrap' } },
            h('button.btn.sm', { type: 'button', onclick: preview }, icon('eye'), 'Посмотреть сводку'),
            h('button.btn.sm', { type: 'button', disabled: !m.telegram, onclick: async (e) => { e.currentTarget.disabled = true; try { await api.post('monitor/summary/send'); W.toast('Сводка отправлена', 'ok'); } catch (er) { W.toast(er.message, 'bad'); } e.currentTarget.disabled = false; } }, icon('send'), 'Отправить сейчас'))));
      if (!s.ssh.brute) sshLim.classList.add('off');
    }
    async function preview() {
      const r = await api.get('monitor/summary');
      const text = r.html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      W.sheet({ title: 'Сводка за день', body: h('div.preview', text), actions: [{ label: 'Закрыть', kind: 'ghost' }] });
    }
    async function save() {
      const { _meta, ...settings } = S;
      try { S = Object.assign((await api.put('monitor/settings', { settings })).settings, { _meta }); dirty = false; bar.hidden = true; W.toast('Правила сохранены', 'ok'); draw(); }
      catch (e) { W.toast(e.message, 'bad'); }
    }
    load().catch((e) => W.toast(e.message, 'bad'));
  }
})();
