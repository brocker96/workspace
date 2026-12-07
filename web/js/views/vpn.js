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
  const seenText = (d) => (d.online ? 'в сети' : d.seen ? 'был ' + W.ago(d.seen) : d.fetched ? 'ключ получен ' + W.ago(d.fetched) : 'ещё не подключался');

  W.modViews.vpn = function () {
    const page = h('div.page.vpn-page');
    const top = h('div');
    const list = h('div.glass.card.vpn-list');
    let st = null, timer = null;
    page.append(h('div.hero', h('div', h('h2', 'VPN'), h('p', 'Свой Xray: VLESS + Reality. Отдельный ключ для каждого устройства — отключается одним нажатием.')), h('div.spacer'),
      h('button.btn.primary', { type: 'button', onclick: () => addSheet() }, icon('plus'), 'Новое устройство')), top, list);

    async function load() {
      try { st = await api.get('vpn'); } catch (e) { top.replaceChildren(h('p.muted', e.message)); return; }
      renderTop(); renderList();
    }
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
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + d.name, onclick: () => W.menu(more, [
          { icon: 'qr', label: 'Подключить', onClick: () => connect(d.id) },
          { icon: 'edit', label: 'Переименовать', onClick: () => renameSheet(d) },
          { icon: d.disabled ? 'play' : 'stop', label: d.disabled ? 'Включить' : 'Отключить', onClick: () => act(() => api.put('vpn/devices/' + d.id, { disabled: !d.disabled }), d.disabled ? 'Устройство включено' : 'Устройство отключено') },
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
        return h('div.li.vpn-li' + (d.disabled ? '.off' : ''),
          h('div.li-ic' + (d.disabled ? '.bad' : d.online ? '.ok' : ''), icon(ic)),
          h('div.li-main', h('b', d.name, d.disabled ? h('span.badge.bad', 'отключено') : d.online ? h('span.badge.ok', 'в сети') : null),
            h('span', pl + ' · ↓ ' + W.bytes(d.down) + ' ↑ ' + W.bytes(d.up) + ' · ' + seenText(d))),
          h('button.btn.sm', { type: 'button', 'aria-label': 'Подключить', onclick: () => connect(d.id) }, icon('qr'), h('span.vpn-hide-m', 'Подключить')),
          more);
      }));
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
          h('div.secret', h('span.mono', r.vless), h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ключ', onclick: () => W.copy(r.vless, 'Ключ скопирован') }, icon('copy'))),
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
      W.sheet({ title: 'Настройки VPN', body: [
        h('label.field', h('span', 'Порт'), port, h('span.faint', 'Отдельный порт TCP — ufw откроет его сам. Порт 443 занят сайтом Workspace.')),
        h('label.field', h('span', 'Маскировка (SNI)'), sni, chips, h('span.faint', 'Сайт, под который маскируется VPN: снаружи соединение выглядит как HTTPS к нему. Нужен сайт с TLS 1.3, доступный из твоей страны.')),
        h('label.field', h('span', 'Адрес для устройств'), host, h('span.faint', st.cloudflare ? 'Домен за Cloudflare, поэтому по умолчанию — IP сервера: VPN через оранжевое облако не ходит.' : 'Домен или IP этого сервера. Если домен за Cloudflare (оранжевое облако) — впиши IP.')),
        h('details.vpn-more', h('summary', 'Дополнительно'), h('label.field', h('span', 'Куда отвечать чужим (target)'), target)),
        h('p.muted.small', 'Устройства подхватят изменения сами при обновлении подписки (Hiddify — раз в 12 часов или кнопкой ↻).')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
        if (await act(() => api.put('vpn', { port: +port.value, sni: sni.value, host: host.value, target: target.value }), 'Сохранено, Xray перезапущен')) close();
      } }] });
    }

    load();
    timer = setInterval(() => { if (!document.hidden && !document.querySelector('.overlay')) load(); }, 10000);
    return { el: page, title: 'VPN', destroy: () => clearInterval(timer), onShow: load };
  };
})();
