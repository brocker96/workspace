/* Workspace — VPN: свой Xray (VLESS + Reality). Устройства со своими ключами, подключение без копипаста:
 * у каждого устройства одна ссылка — на телефоне она открывает страницу с кнопками «Поставить Hiddify» и
 * «Открыть в Hiddify», а сам Hiddify по ней же получает ключ и потом обновляет его сам. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const PLAT = {
    ios: ['iPhone, iPad', 'phone'], android: ['Android', 'phone'], windows: ['Windows', 'monitor'], linux: ['Linux', 'terminal'], macos: ['macOS', 'monitor'],
  };
  const REL = 'https://github.com/hiddify/hiddify-app/releases/latest/download/';
  const APPS = {
    ios: [['App Store', 'https://apps.apple.com/us/app/hiddify-proxy-vpn/id6596777532']],
    android: [['Google Play', 'https://play.google.com/store/apps/details?id=app.hiddify.com'], ['APK', REL + 'Hiddify-Android-universal.apk']],
    windows: [['Microsoft Store', 'https://apps.microsoft.com/detail/9ndgwm32bnxk'], ['Установщик .exe', REL + 'Hiddify-Windows-Setup-x64.exe']],
    linux: [['AppImage', REL + 'Hiddify-Linux-x64.AppImage'], ['.deb', REL + 'Hiddify-Debian-x64.deb']],
    macos: [['Установщик .dmg', REL + 'Hiddify-MacOS.dmg']],
  };
  const qr = (text) => { const box = h('div.vpn-qr'); if (window.qrcode) { const q = window.qrcode(0, 'M'); q.addData(text); q.make(); box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); } return box; };
  const GB = 1024 ** 3;
  const RANGES = [['24h', '24 ч'], ['7d', '7 дн'], ['30d', '30 дн']];
  const dateText = (ts) => new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  const STATUS = { limit: 'лимит исчерпан', expired: 'срок вышел', user: 'VPN не выдан', off: 'отключено' };
  /** график трафика: ↓ и ↑ по часам или дням */
  const trafficChart = (s, height = 150) => W.chart({ times: s.times, height, yFmt: (v) => W.bytes(v),
    tFmt: s.range === '30d' ? (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : undefined,
    lines: [{ values: s.down, color: '#ececec', label: '↓ скачано' }, { values: s.up, color: '#34d399', label: '↑ отдано', fill: false, width: 1.4 }] });
  const rangeSeg = (cur, onPick) => { const seg = h('div.seg.vpn-range', RANGES.map(([r, t]) => h('button' + (r === cur ? '.on' : ''), { type: 'button', dataset: { r }, onclick: () => { seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.r === r)); onPick(r); } }, t))); return seg; };
  /** подбор маскировки: проверка сайтов с сервера (node — с узла); клик по строке — вписать в поле */
  function sniPicker(input, node = 0) {
    const box = h('div.vpn-sni');
    const own = h('input.input.mono', { placeholder: 'свои сайты через пробел (необязательно)', spellcheck: 'false', autocapitalize: 'off' });
    const go = h('button.btn.sm', { type: 'button', onclick: async () => {
      go.disabled = true; box.replaceChildren(h('p.muted.small', 'Проверяю сайты ' + (node ? 'с узла' : 'с сервера') + '… до 30 секунд'));
      try {
        const hosts = own.value.trim() ? own.value.trim().split(/[\s,]+/) : undefined;
        const r = await api.post('vpn/sni-check', { node, hosts });
        box.replaceChildren(...r.results.map((x) => h('button.vpn-sni-row' + (x.good ? '.good' : ''), { type: 'button', disabled: !x.ok, onclick: (e) => { input.value = x.host; box.querySelectorAll('.on').forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); } },
          h('b.mono', x.host),
          x.ok ? h('span', [x.tls13 ? 'TLS 1.3' : 'без TLS 1.3', x.h2 ? 'h2' : 'без h2', x.cert ? 'сертификат ✓' : 'сертификат ✗'].join(' · ')) : h('span', x.error || 'не ответил'),
          h('i', x.ok ? x.ms + ' мс' : '—'))));
      } catch (e) { box.replaceChildren(h('p.muted.small', e.message)); }
      go.disabled = false;
    } }, icon('zap'), 'Подобрать');
    return h('details.vpn-more', h('summary', 'Подобрать маскировку'),
      h('p.muted.small', 'Проверю популярные сайты: годятся с TLS 1.3 и h2, лучше с настоящим сертификатом и поменьше задержкой — сверху лучшие. Нажми строку, чтобы выбрать.'),
      h('div.vpn-lim-row', own, go), box);
  }
  const seenText = (d) => (d.online ? 'в сети' : d.seen ? 'был ' + W.ago(d.seen) : d.fetched ? 'ключ получен ' + W.ago(d.fetched) : 'ещё не подключался');

  W.modViews.vpn = function () {
    const guest = W.limited('vpn', 'admin');
    const page = h('div.page.vpn-page');
    const top = h('div');
    const statsBox = h('div.glass.card.vpn-stats');
    const nodesBox = h('div.glass.card.vpn-nodes', { hidden: guest });
    const list = h('div.glass.card.vpn-list');
    let st = null, timer = null, fast = null, range = localStorage.getItem('ws:vpnRange') || '24h', statsAt = 0;
    page.append(h('div.hero', h('div', h('h2', 'VPN'), h('p', guest ? 'VPN от владельца Workspace: свои устройства, у каждого — своя ссылка и QR.' : 'Свой Xray: VLESS + Reality. Отдельный ключ для каждого устройства — отключается одним нажатием.')), h('div.spacer'),
      guest || !W.ai ? null : W.ai.button({ label: 'ИИ', title: 'VPN', text: '', actions: [
        { label: 'Не подключается — помоги', icon: 'alert', chat: true, prompt: 'У меня не подключается VPN. Проверь состояние Xray (vpn_overview), статистику, порт и логи службы и подскажи, в чём проблема.' },
        { label: 'Кто сколько трафика', icon: 'activity', chat: true, prompt: 'Покажи, какие устройства VPN сколько трафика потратили, и есть ли подозрительные.' },
        { label: 'Добавить устройство', icon: 'plus', chat: true, prompt: 'Добавь в VPN новое устройство с именем: ' },
      ] }),
      h('button.btn.primary', { type: 'button', onclick: () => addSheet() }, icon('plus'), 'Новое устройство')), top, statsBox, nodesBox, list);

    async function load() {
      try { st = await api.get('vpn'); } catch (e) { top.replaceChildren(h('p.muted', e.message)); return; }
      if (guest) { st.nodes = []; renderGuestTop(); } else { renderTop(); renderNodes(); }
      renderList();
      if (Date.now() - statsAt > 55000) loadStats();
      // пока узел ставится — обновляем чаще
      clearTimeout(fast);
      if (st.nodes.some((n) => n.state === 'installing')) fast = setTimeout(() => { if (!document.querySelector('.overlay')) load(); }, 2000);
    }

    /* ---------- трафик: график, кто больше всех, по серверам ---------- */
    async function loadStats() {
      statsAt = Date.now();
      let s; try { s = await api.get('vpn/stats?range=' + range); } catch { return; }
      if (!st || (!st.devices.length && !s.total.up && !s.total.down)) { statsBox.hidden = true; return; }
      statsBox.hidden = false;
      const top5 = s.devices.slice(0, 5), max = Math.max(1, ...top5.map((d) => d.up + d.down));
      statsBox.replaceChildren(
        h('div.card-head', h('div.card-title', icon('activity'), 'Трафик'),
          h('span.vpn-tot', '↓ ', h('b', W.bytes(s.total.down)), ' · ↑ ', h('b', W.bytes(s.total.up))), h('div.spacer'),
          rangeSeg(range, (r) => { range = r; localStorage.setItem('ws:vpnRange', r); loadStats(); })),
        trafficChart(s),
        h('div.vpn-stats-low',
          h('div', h('div.section-title', 'Больше всех'), top5.length ? top5.map((d) => h('div.vpn-bar-row',
            h('span.ellipsis', d.name), h('div.vpn-bar', h('i', { style: { width: Math.max(2, ((d.up + d.down) / max) * 100) + '%' } })), h('b', W.bytes(d.up + d.down)))) : h('p.muted.small', 'За этот период трафика не было')),
          s.nodes.length > 1 ? h('div', h('div.section-title', 'По серверам'), s.nodes.map((n) => h('div.vpn-bar-row', h('span.ellipsis', n.name),
            h('div.vpn-bar', h('i', { style: { width: Math.max(2, ((n.up + n.down) / Math.max(1, ...s.nodes.map((x) => x.up + x.down))) * 100) + '%' } })), h('b', W.bytes(n.up + n.down))))) : null));
    }

    /* ---------- гость: что ему выдано ---------- */
    function renderGuestTop() {
      const live = st.enabled && st.running;
      top.replaceChildren(h('div.glass.card.vpn-status',
        h('div.vpn-state',
          h('div.vpn-orb' + (live ? '.on' : ''), icon('vpn')),
          h('div.vpn-state-text', h('b', live ? 'VPN работает' : 'VPN сейчас не работает'),
            h('span', live ? 'Серверы: ' + (st.servers.join(', ') || '—') : 'Владелец выключил VPN или он перезапускается — попробуй позже'))),
        h('div.pills',
          h('span.pill', icon('phone'), 'Устройств ', h('b', st.devices.length + ' из ' + st.max)),
          st.defaultLimit ? h('span.pill', icon('net'), 'Лимит ', h('b', W.bytes(st.defaultLimit) + ' в месяц на устройство')) : null)));
    }
    const nodeName = (id) => (id === 0 ? st.name : (st.nodes.find((n) => n.id === id) || {}).name || '—');
    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); await load(); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };

    function renderTop() {
      const out = [];
      if (!st.installed) out.push(h('div.glass.card.vpn-warn', icon('alert'), h('div', h('b', 'Xray не установлен'), h('span', 'Обнови Workspace на сервере: ', h('code.mono', 'sudo ./deploy/install.sh'), ' — поставит Xray и службу workspace-xray. Устройства можно завести уже сейчас.'))));
      if (st.cfNoIp) out.push(h('div.glass.card.vpn-warn', icon('alert'), h('div', h('b', 'Впиши IP сервера'), h('span', 'Домен за Cloudflare (оранжевое облако), а VPN через него не ходит. Не нашёл внешний IP на сетевых картах — открой «Настройки» и впиши IP в «Адрес для устройств».'))));
      const total = st.devices.reduce((a, d) => a + d.up + d.down, 0);
      const live = st.enabled && st.running;
      const sw = h('input', { type: 'checkbox', checked: st.enabled, 'aria-label': 'VPN включён', onchange: async (e) => {
        sw.disabled = true;
        await act(() => api.put('vpn', { enabled: e.target.checked }), e.target.checked ? 'VPN включён' : 'VPN выключен');
      } });
      out.push(h('div.glass.card.vpn-status',
        h('div.vpn-state',
          h('div.vpn-orb' + (live ? '.on' : ''), icon('vpn')),
          h('div.vpn-state-text',
            h('b', live ? 'VPN работает' : st.enabled ? (st.installed ? 'Xray не отвечает' : 'Ждёт установки Xray') : 'VPN выключен'),
            h('span', live ? 'Для провайдера это обычный HTTPS к ' + st.sni : st.enabled ? 'Нажми «Перезапустить» или проверь журнал службы workspace-xray' : 'Включи, когда добавишь устройства')),
          h('label.switch', sw, h('i'))),
        h('div.pills',
          h('span.pill', icon('globe'), 'Адрес ', h('b', (st.host || st.hostAuto) + ':' + st.port)),
          h('span.pill', icon('shield'), 'Маскировка ', h('b', st.sni)),
          h('span.pill', icon('phone'), 'Устройств ', h('b', String(st.devices.length))),
          h('span.pill', icon('net'), 'Трафик ', h('b', W.bytes(total))),
          st.version ? h('span.pill', 'Xray ', h('b', st.version)) : null),
        st.log && st.log.length ? h('pre.vpn-log.mono', st.log.join('\n')) : null,
        h('div.row.vpn-acts',
          h('button.btn.sm', { type: 'button', onclick: () => settingsSheet() }, icon('settings'), 'Настройки'),
          st.installed ? h('button.btn.sm.ghost', { type: 'button', onclick: (e) => { e.currentTarget.disabled = true; act(() => api.post('vpn/restart'), 'Xray перезапущен'); } }, icon('refresh'), 'Перезапустить') : null)));
      top.replaceChildren(...out);
    }

    function renderList() {
      if (!st.devices.length) {
        list.classList.add('empty');
        list.replaceChildren(h('div.tile-ic', icon('phone')), h('h3', 'Устройств пока нет'),
          h('p', 'Добавь телефон или ноутбук — получишь ссылку и QR. На телефоне ссылка откроет страницу: поставить приложение и добавить VPN в два нажатия.'),
          h('button.btn.primary', { type: 'button', onclick: () => addSheet() }, icon('plus'), 'Добавить устройство'));
        return;
      }
      list.classList.remove('empty');
      list.replaceChildren(h('div.card-head', h('div.card-title', icon('phone'), 'Устройства')), ...st.devices.map((d) => {
        const [pl, ic] = PLAT[d.platform] || ['Устройство', 'phone'];
        const bad = d.status !== 'ok';
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + d.name, onclick: () => W.menu(more, [
          { icon: 'qr', label: 'Подключить', onClick: () => connect(d.id) },
          { icon: 'activity', label: 'Статистика', onClick: () => deviceStatsSheet(d) },
          guest ? null : { icon: 'clock', label: 'Лимит и срок', onClick: () => limitSheet(d) },
          { icon: 'edit', label: 'Переименовать', onClick: () => renameSheet(d) },
          st.nodes.length ? { icon: 'server', label: 'Серверы', onClick: () => deviceNodesSheet(d) } : null,
          guest ? null : { icon: d.disabled ? 'play' : 'stop', label: d.disabled ? 'Включить' : 'Отключить', onClick: () => act(() => api.put('vpn/devices/' + d.id, { disabled: !d.disabled }), d.disabled ? 'Устройство включено' : 'Устройство отключено') },
          { icon: 'refresh', label: 'Новый ключ и ссылка', onClick: async () => {
            if (!(await W.confirm('Новый ключ для «' + d.name + '»?', 'Старая ссылка и ключ перестанут работать — на устройстве нужно будет добавить VPN заново. Делай так, если ссылка могла утечь.', 'Выпустить новый'))) return;
            const r = await act(() => api.post('vpn/devices/' + d.id + '/rotate'), 'Новый ключ готов');
            if (r) connectSheet(r);
          } },
          '-',
          { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => {
            if (await W.confirm('Удалить «' + d.name + '»?', 'Ключ перестанет работать сразу, ссылка — тоже.', 'Удалить', true)) act(() => api.del('vpn/devices/' + d.id), 'Устройство удалено');
          } },
        ]) }, icon('more'));
        const sub = [pl, d.guest ? 'гость ' + d.guest : null, d.limit ? null : '↓ ' + W.bytes(d.down) + ' ↑ ' + W.bytes(d.up), seenText(d),
          d.expires && d.status !== 'expired' ? 'до ' + dateText(d.expires) : null, d.nodes && st.nodes.length ? 'только: ' + (d.nodes.map(nodeName).join(', ') || 'нигде') : null].filter(Boolean).join(' · ');
        const frac = d.limit ? Math.min(1, d.used / d.limit) : 0;
        return h('div.li.vpn-li' + (bad ? '.off' : ''),
          h('div.li-ic' + (bad ? '.bad' : d.online ? '.ok' : ''), icon(ic)),
          h('div.li-main', h('b', d.name, bad ? h('span.badge.bad', STATUS[d.status]) : d.online ? h('span.badge.ok', 'в сети') : null),
            h('span', sub),
            d.limit ? h('div.vpn-limit', h('div.vpn-bar' + (frac >= 1 ? '.full' : frac >= 0.8 ? '.warn' : ''), h('i', { style: { width: Math.max(1, frac * 100) + '%' } })),
              h('span', W.bytes(d.used) + ' из ' + W.bytes(d.limit) + (d.period === 'month' ? ' в месяц' : ''))) : null),
          h('button.btn.sm', { type: 'button', 'aria-label': 'Подключить', onclick: () => connect(d.id) }, icon('qr'), h('span.vpn-hide-m', 'Подключить')),
          more);
      }));
    }

    /* ---------- серверы: этот и свои узлы ---------- */
    const NODE_STATE = { installing: ['ставится…', 'warn'], ready: ['работает', 'ok'], error: ['ошибка', 'bad'], new: ['новый', ''] };
    function renderNodes() {
      const head = h('div.card-head', h('div.card-title', icon('server'), 'Серверы'), h('div.spacer'),
        h('button.btn.sm', { type: 'button', onclick: () => nodeSheet() }, icon('plus'), 'Добавить сервер'));
      const mainLive = st.enabled && st.running;
      const rows = [h('div.li.vpn-node',
        h('div.li-ic' + (mainLive ? '.ok' : ''), icon('vpn')),
        h('div.li-main', h('b', st.name, h('span.badge' + (mainLive ? '.ok' : ''), mainLive ? 'работает' : st.enabled ? 'не отвечает' : 'выключен')),
          h('span', 'этот сервер · ' + (st.host || st.hostAuto) + ':' + st.port)),
        h('span.li-side', 'Workspace'))];
      for (const n of st.nodes) {
        let [txt, cls] = NODE_STATE[n.state] || [n.state, ''];
        if (n.state === 'ready' && !n.enabled) [txt, cls] = ['выключен', ''];
        else if (n.state === 'ready' && !n.online) [txt, cls] = ['не отвечает', 'bad'];
        const hl = n.health;
        const load = hl ? 'нагрузка ' + Math.round((hl.load1 / (hl.cpus || 1)) * 100) + '% · память ' + Math.round((1 - hl.memAvail / (hl.memTotal || 1)) * 100) + '%' : '';
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + n.name, onclick: () => W.menu(more, [
          { icon: 'settings', label: 'Настройки', onClick: () => nodeSettingsSheet(n) },
          n.state === 'ready' ? { icon: n.enabled ? 'stop' : 'play', label: n.enabled ? 'Выключить' : 'Включить', onClick: () => act(() => api.put('vpn/nodes/' + n.id, { enabled: !n.enabled }), n.enabled ? 'Узел выключен' : 'Узел включён') } : null,
          { icon: 'refresh', label: 'Переустановить', onClick: () => reinstallSheet(n) },
          /ключ SSH узла изменился/i.test(n.error || '') ? { icon: 'key', label: 'Доверять новому ключу SSH', onClick: async () => {
            if (await W.confirm('Доверять новому ключу?', 'Делай так, только если сам переустанавливал этот сервер. Иначе это может быть подмена.', 'Доверять')) act(() => api.post('vpn/nodes/' + n.id + '/forget-hostkey'), 'Ключ сброшен — переустанови узел');
          } } : null,
          '-',
          { icon: 'trash', label: 'Удалить', danger: true, onClick: () => removeNodeSheet(n) },
        ]) }, icon('more'));
        rows.push(h('div.li.vpn-node',
          h('div.li-ic' + (cls === 'ok' ? '.ok' : cls === 'bad' ? '.bad' : ''), icon('server')),
          h('div.li-main', h('b', n.name, h('span.badge' + (cls ? '.' + cls : ''), txt)),
            h('span', n.host + ':' + n.port + (n.state === 'ready' ? ' · ↓ ' + W.bytes(n.down) + ' ↑ ' + W.bytes(n.up) + (load ? ' · ' + load : '') : '')),
            n.error ? h('span.vpn-err', n.error) : null),
          h('span.li-side.vpn-hide-m', n.version ? 'Xray ' + n.version : ''),
          more));
      }
      if (!st.nodes.length) rows.push(h('p.muted.small.vpn-nodes-hint', 'Есть ещё серверы? Добавь их — они станут точками выхода в другие страны с теми же устройствами и ссылками: в Hiddify появится список серверов.'));
      nodesBox.replaceChildren(head, ...rows);
    }
    function nodeSheet() {
      const f = (ph, props = {}) => h('input.input', { placeholder: ph, spellcheck: 'false', autocapitalize: 'off', ...props });
      const name = f('Нидерланды', { maxlength: 40 }), hostI = f('203.0.113.10'), pass = W.passwordInput({ placeholder: 'пароль root', autocomplete: 'off' });
      const sshPort = f('22', { type: 'number', value: 22 }), user = f('root', { value: 'root' }), port = f('8443', { type: 'number', value: 8443 }), sni = f(st.sni, { value: st.sni });
      W.sheet({ title: 'Добавить сервер', body: [
        h('p.muted.small', 'Ubuntu 22.04 или 24.04 с доступом root. Workspace сам поставит туда Xray и будет им управлять, твои устройства получат этот сервер в своих ссылках.'),
        h('label.field', h('span', 'Название'), name, h('span.faint', 'Так он будет называться в Hiddify. Можно с флагом: 🇳🇱 Амстердам')),
        h('label.field', h('span', 'IP сервера'), hostI),
        h('label.field', h('span', 'Пароль root'), pass, h('span.faint', 'Нужен один раз: Workspace положит на сервер свой SSH-ключ и дальше входит им. Пароль нигде не сохраняется.')),
        h('details.vpn-more', h('summary', 'Без пароля (вход только по ключу)'),
          h('p.muted.small', 'Добавь на сервере в /root/.ssh/authorized_keys эту строку и оставь пароль пустым:'),
          h('div.secret', h('span.mono', st.sshKey), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ключ', onclick: () => W.copy(st.sshKey, 'Ключ скопирован') }, icon('copy')))),
        h('details.vpn-more', h('summary', 'Дополнительно'),
          h('div.vpn-grid2', h('label.field', h('span', 'Порт SSH'), sshPort), h('label.field', h('span', 'Пользователь'), user),
            h('label.field', h('span', 'Порт VPN'), port), h('label.field', h('span', 'Маскировка (SNI)'), sni)))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Добавить', kind: 'primary', onClick: async (close) => {
        try {
          const r = await api.post('vpn/nodes', { name: name.value.trim(), host: hostI.value.trim(), password: pass.input.value, sshPort: +sshPort.value, user: user.value.trim(), port: +port.value, sni: sni.value.trim() });
          close(); W.toast('Вход есть — ставлю Xray на «' + r.node.name + '», это пара минут', 'ok'); load();
        } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
    }
    function nodeSettingsSheet(n) {
      const name = h('input.input', { value: n.name, maxlength: 40 });
      const port = h('input.input.mono', { type: 'number', min: 1024, max: 65535, value: n.port });
      const sni = h('input.input.mono', { value: n.sni, spellcheck: 'false', autocapitalize: 'off' });
      W.sheet({ title: 'Сервер «' + n.name + '»', body: [
        h('label.field', h('span', 'Название'), name),
        h('label.field', h('span', 'Порт VPN'), port, h('span.faint', 'ufw на сервере откроет его сам.')),
        h('label.field', h('span', 'Маскировка (SNI)'), sni),
        n.state === 'ready' ? sniPicker(sni, n.id) : null,
        h('p.muted.small', n.host + ' · SSH ' + n.user + '@' + n.host + ':' + n.sshPort + (n.hostkey ? ' · ключ ' + n.hostkey.slice(0, 22) + '…' : ''))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        if (await act(() => api.put('vpn/nodes/' + n.id, { name: name.value, port: +port.value, sni: sni.value }), 'Сохранено')) close();
      } }] });
    }
    function reinstallSheet(n) {
      const pass = W.passwordInput({ placeholder: 'можно пусто — войду своим ключом', autocomplete: 'off' });
      W.sheet({ title: 'Переустановить «' + n.name + '»', body: [h('p.muted.small', 'Обновлю агент и Xray, заново применю настройки и ключи устройств.'), h('label.field', h('span', 'Пароль root'), pass)],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Переустановить', kind: 'primary', onClick: async (close) => { if (await act(() => api.post('vpn/nodes/' + n.id + '/reinstall', { password: pass.input.value }), 'Ставлю заново…')) close(); } }] });
    }
    function removeNodeSheet(n) {
      const wipe = h('input', { type: 'checkbox', checked: n.state === 'ready' });
      W.sheet({ title: 'Удалить «' + n.name + '»?', body: [h('p', 'Устройства перестанут видеть этот сервер в своих ссылках.'),
        h('label.check', wipe, h('span', 'Убрать Xray и правило ufw с самого сервера'))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Удалить', kind: 'danger', onClick: async (close) => { if (await act(() => api.del('vpn/nodes/' + n.id + (wipe.checked ? '?wipe=1' : '')), 'Сервер удалён')) close(); } }] });
    }
    function deviceNodesSheet(d) {
      const all = [{ id: 0, name: st.name }, ...st.nodes.map((n) => ({ id: n.id, name: n.name }))];
      const any = h('input', { type: 'checkbox', checked: !d.nodes });
      const boxes = all.map((x) => ({ x, el: h('input', { type: 'checkbox', checked: !d.nodes || d.nodes.includes(x.id), disabled: !d.nodes }) }));
      any.addEventListener('change', () => boxes.forEach((b) => { b.el.disabled = any.checked; if (any.checked) b.el.checked = true; }));
      W.sheet({ title: 'Серверы для «' + d.name + '»', body: [
        h('label.check', any, h('span', 'Все серверы, и новые тоже')),
        h('div.vpn-node-checks', boxes.map((b) => h('label.check', b.el, h('span', b.x.name))))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        if (await act(() => api.put('vpn/devices/' + d.id, { nodes: any.checked ? null : boxes.filter((b) => b.el.checked).map((b) => b.x.id) }), 'Сохранено')) close();
      } }] });
    }

    /* ---------- лимит и срок ---------- */
    function limitSheet(d) {
      let period = d.period || 'month', exp = d.expires;
      const lim = h('input.input.mono', { type: 'number', min: 0, step: 0.5, placeholder: 'без лимита', value: d.limit ? +(d.limit / GB).toFixed(2) : '' });
      const per = h('div.seg', [['month', 'В месяц'], ['total', 'Всего']].map(([k, t]) => h('button' + (k === period ? '.on' : ''), { type: 'button', dataset: { k }, onclick: () => { period = k; per.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.k === k)); } }, t)));
      const toDate = (ts) => { const x = new Date(ts); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
      const date = h('input.input', { type: 'date', value: exp ? toDate(exp) : '', onchange: () => { exp = date.value ? new Date(date.value + 'T23:59:59').getTime() : null; expText(); } });
      const expInfo = h('span.faint');
      const expText = () => expInfo.replaceChildren(exp ? (exp < Date.now() ? 'Срок уже вышел — устройство отключено' : 'Работает до ' + new Date(exp).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) + ', потом отключится само') : 'Бессрочно');
      const add = (days) => { exp = Math.max(exp || 0, Date.now()) + days * 864e5; date.value = toDate(exp); expText(); };
      expText();
      W.sheet({ title: 'Лимит и срок · ' + d.name, body: [
        h('label.field', h('span', 'Лимит трафика, ГБ'), h('div.vpn-lim-row', lim, per),
          h('span.faint', 'Сейчас: ' + W.bytes(d.used) + (period === 'month' ? ' в этом месяце' : '') + '. Дойдёт до лимита — устройство отключится само и вернётся ' + (period === 'month' ? '1-го числа' : 'после обнуления') + '. На 80% и 100% придёт оповещение в Telegram.')),
        h('div.row.wrap', h('button.btn.sm.ghost', { type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; await act(() => api.put('vpn/devices/' + d.id, { resetUsed: true }), 'Счётчик обнулён'); } }, icon('refresh'), 'Обнулить счётчик')),
        h('label.field', h('span', 'Срок'), date,
          h('div.row.wrap', [['+7 дней', 7], ['+30 дней', 30], ['+90 дней', 90]].map(([t, n]) => h('button.btn.sm.ghost', { type: 'button', onclick: () => add(n) }, t)),
            h('button.btn.sm.ghost', { type: 'button', onclick: () => { exp = null; date.value = ''; expText(); } }, 'Бессрочно')), expInfo)],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        const gb = parseFloat(String(lim.value).replace(',', '.'));
        if (await act(() => api.put('vpn/devices/' + d.id, { limit: gb > 0 ? Math.round(gb * GB) : 0, period, expires: exp }), 'Сохранено')) close();
      } }] });
    }
    /* ---------- статистика устройства ---------- */
    function deviceStatsSheet(d) {
      let r = range;
      const box = h('div.vpn-dstats');
      async function draw() {
        let s; try { s = await api.get('vpn/stats?range=' + r + '&device=' + d.id); } catch (e) { box.replaceChildren(h('p.muted', e.message)); return; }
        box.replaceChildren(
          h('div.pills', h('span.pill', '↓ ', h('b', W.bytes(s.total.down))), h('span.pill', '↑ ', h('b', W.bytes(s.total.up))),
            h('span.pill', 'Всего за всё время ', h('b', W.bytes(d.up + d.down)))),
          trafficChart(s, 170),
          s.nodes.length > 1 ? h('div.pills', s.nodes.map((n) => h('span.pill', icon('server'), n.name + ' ', h('b', W.bytes(n.up + n.down))))) : null);
      }
      draw();
      W.sheet({ title: 'Трафик · ' + d.name, wide: true, body: [rangeSeg(r, (x) => { r = x; draw(); }), box], actions: [{ label: 'Готово', kind: 'primary' }] });
    }

    /* ---------- новое устройство ---------- */
    function addSheet() {
      const guess = /iPhone|iPad/.test(navigator.userAgent) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : /Windows/.test(navigator.userAgent) ? 'windows' : /Mac/.test(navigator.userAgent) ? 'macos' : 'linux';
      let plat = 'ios';
      const name = h('input.input', { placeholder: 'iPhone', maxlength: 40 });
      const seg = h('div.vpn-plats', Object.entries(PLAT).map(([k, [t, ic]]) => h('button' + (k === plat ? '.on' : ''), { type: 'button', dataset: { p: k }, onclick: (e) => {
        plat = k; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.p === k));
        if (!name.dataset.touched) name.value = '';
        name.placeholder = { ios: 'iPhone', android: 'Телефон', windows: 'Ноутбук', linux: 'Ноутбук', macos: 'MacBook' }[k];
        e.currentTarget.blur();
      } }, icon(ic), t)));
      name.addEventListener('input', () => { name.dataset.touched = '1'; });
      W.sheet({ title: 'Новое устройство', body: [
        h('label.field', h('span', 'Что подключаем'), seg),
        h('label.field', h('span', 'Название'), name, h('span.faint', 'Чтобы отличать устройства в списке и в Hiddify. Сейчас ты на: ' + PLAT[guess][0] + '.'))],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
        try {
          const r = await api.post('vpn/devices', { name: name.value.trim() || name.placeholder, platform: plat });
          close(); await load(); connectSheet(r);
        } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
    }
    function renameSheet(d) {
      const name = h('input.input', { value: d.name, maxlength: 40 });
      W.sheet({ title: 'Переименовать', body: [h('label.field', h('span', 'Название'), name)],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => { if (await act(() => api.put('vpn/devices/' + d.id, { name: name.value }), 'Сохранено')) close(); } }] });
    }

    /* ---------- подключение: QR, кнопки и шаги для платформы ---------- */
    async function connect(id) { try { connectSheet(await api.get('vpn/devices/' + id)); } catch (e) { W.toast(e.message, 'bad'); } }
    function connectSheet(r) {
      const d = r.device;
      let plat = d.platform || 'ios';
      const steps = h('div.vpn-steps');
      const deep = 'hiddify://import/' + r.sub + '#' + encodeURIComponent(r.name);
      const tabs = h('div.seg.vpn-ptabs', Object.entries(PLAT).map(([k, [t]]) => h('button' + (k === plat ? '.on' : ''), { type: 'button', dataset: { p: k }, onclick: () => { plat = k; draw(); } }, t)));
      const mobile = () => plat === 'ios' || plat === 'android';
      function draw() {
        tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.p === plat));
        steps.replaceChildren(
          h('div.vpn-step', h('i', '1'), h('div', h('b', 'Поставь Hiddify'), h('span', 'Бесплатный клиент без рекламы и регистрации.'),
            h('div.row.wrap', APPS[plat].map(([t, href], i) => h('a.btn.sm' + (i ? '' : '.primary'), { href, target: '_blank', rel: 'noopener noreferrer' }, icon('download'), t))))),
          h('div.vpn-step', h('i', '2'), h('div', h('b', 'Добавь VPN'),
            h('span', mobile() ? 'Наведи камеру телефона на QR — откроется страница с кнопкой «Открыть в Hiddify». Или отправь ссылку себе в Telegram.' : 'На этом компьютере — кнопкой ниже. Не открылось: скопируй ссылку и в Hiddify нажми «+» → «Добавить из буфера обмена».'),
            h('div.row.wrap',
              mobile() ? null : h('a.btn.sm.primary', { href: deep }, icon('zap'), 'Открыть в Hiddify'),
              h('button.btn.sm', { type: 'button', onclick: () => W.copy(r.sub, 'Ссылка скопирована') }, icon('copy'), 'Скопировать ссылку'),
              navigator.share ? h('button.btn.sm', { type: 'button', onclick: () => navigator.share({ title: r.name, url: r.sub }).catch(() => {}) }, icon('send'), 'Отправить') : null))),
          h('div.vpn-step', h('i', '3'), h('div', h('b', 'Подключись'), h('span', 'Большая кнопка в Hiddify. Ключ дальше обновляется сам — менять ничего не придётся.'))));
      }
      draw();
      W.sheet({ title: 'Подключить «' + d.name + '»', wide: true, body: [
        tabs,
        h('div.vpn-connect',
          h('div.vpn-qr-box', qr(r.sub), h('span.faint', 'Камера телефона или «Сканировать QR» в Hiddify')),
          steps),
        h('details.vpn-more', h('summary', 'Для других клиентов'),
          h('p.muted.small', 'v2rayN, v2rayNG, Streisand, Happ, NekoBox и другие тоже понимают эту ссылку-подписку. Или ключ напрямую:'),
          (r.links || []).map((l) => [r.links.length > 1 ? h('div.faint.small.vpn-lname', l.name) : null,
            h('div.secret', h('span.mono', l.link), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ключ ' + l.name, onclick: () => W.copy(l.link, 'Ключ скопирован') }, icon('copy')))]),
          h('div.row.wrap', { style: { marginTop: '10px' } },
            h('a.btn.sm.ghost', { href: r.sub, target: '_blank', rel: 'noopener' }, icon('link'), 'Страница устройства'),
            h('a.btn.sm.ghost', { href: r.sub + '?format=json', download: 'workspace-vpn.json' }, icon('download'), 'Конфиг Xray (Linux)'))),
        h('p.faint.small', 'Ссылка личная: кто её знает, тот подключится. Утекла — «Новый ключ и ссылка» в меню устройства.')],
      actions: [{ label: 'Готово', kind: 'primary' }] });
    }

    /* ---------- настройки ---------- */
    function settingsSheet() {
      const port = h('input.input.mono', { type: 'number', min: 1024, max: 65535, value: st.port });
      const sni = h('input.input.mono', { value: st.sni, spellcheck: 'false', autocapitalize: 'off' });
      const host = h('input.input.mono', { value: st.host, placeholder: st.hostAuto + ' (сам)', spellcheck: 'false', autocapitalize: 'off' });
      const target = h('input.input.mono', { value: st.target, placeholder: 'как у маскировки: ' + st.sni + ':443', spellcheck: 'false', autocapitalize: 'off' });
      const chips = h('div.row.wrap', ['www.microsoft.com', 'www.apple.com', 'dl.google.com', 'www.samsung.com', 'www.nvidia.com'].map((s) => h('button.btn.sm.ghost', { type: 'button', onclick: () => { sni.value = s; } }, s)));
      const mname = h('input.input', { value: st.name, maxlength: 40 });
      const R = st.rules || {};
      const rule = (k, t, hint) => { const el = h('input', { type: 'checkbox', checked: !!R[k], dataset: { k } }); return h('label.check.vpn-rule', el, h('span', h('b', t), h('span.faint', hint))); };
      const rules = h('div.vpn-rules',
        rule('ads', 'Блокировать рекламу и трекеры', 'Список geosite:category-ads-all — для всех устройств, на всех серверах'),
        rule('torrents', 'Блокировать торренты', 'Чтобы на IP сервера не пришли жалобы'),
        rule('ipv4', 'Наружу только по IPv4', 'Если сайты открываются через раз — у сервера бывает сломан IPv6'),
        rule('ruDirect', 'Российские сайты — мимо VPN', 'В конфиге Xray для Linux. В Hiddify это делает его настройка региона: выбери «Россия»'));
      W.sheet({ title: 'Настройки VPN', body: [
        h('label.field', h('span', 'Название этого сервера'), mname, h('span.faint', 'Видно в Hiddify, когда серверов несколько.')),
        h('label.field', h('span', 'Порт'), port, h('span.faint', 'Отдельный порт TCP — ufw откроет его сам. Порт 443 занят сайтом Workspace.')),
        h('label.field', h('span', 'Маскировка (SNI)'), sni, chips, h('span.faint', 'Сайт, под который маскируется VPN: снаружи соединение выглядит как HTTPS к нему. Нужен сайт с TLS 1.3, доступный из твоей страны.')),
        sniPicker(sni),
        h('h4.g-h', 'Правила'), rules,
        h('label.field', h('span', 'Адрес для устройств'), host, h('span.faint', st.cloudflare ? 'Домен за Cloudflare, поэтому по умолчанию — IP сервера: VPN через оранжевое облако не ходит.' : 'Домен или IP этого сервера. Если домен за Cloudflare (оранжевое облако) — впиши IP.')),
        h('details.vpn-more', h('summary', 'Дополнительно'), h('label.field', h('span', 'Куда отвечать чужим (target)'), target)),
        h('p.muted.small', 'Устройства подхватят изменения сами при обновлении подписки (Hiddify — раз в 12 часов или кнопкой ↻).')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        const rb = Object.fromEntries([...rules.querySelectorAll('input')].map((x) => [x.dataset.k, x.checked]));
        if (await act(async () => { await api.put('vpn/rules', rb); return api.put('vpn', { name: mname.value, port: +port.value, sni: sni.value, host: host.value, target: target.value }); }, 'Сохранено')) close();
      } }] });
    }

    load();
    timer = setInterval(() => { if (!document.hidden && !document.querySelector('.overlay')) load(); }, 10000);
    return { el: page, title: 'VPN', destroy: () => { clearInterval(timer); clearTimeout(fast); }, onShow: load };
  };
})();
