/* Workspace — Почта: свой сервер (Postfix + Dovecot + Rspamd). Домены, ящики, пересылки и DNS-записи
 * с живой проверкой. Пароли ящиков показываются один раз — Workspace хранит только хеши. */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon, api } = W;
  W.modViews = W.modViews || {};

  const MB = 1024 * 1024;
  const STATE = { ok: ['есть', 'ok'], warn: ['проверь', 'warn'], bad: ['нет', 'bad'], wait: ['ждём ключ', ''] };
  const copyBtn = (text, what) => h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Скопировать ' + what, onclick: () => W.copy(text, 'Скопировано: ' + what) }, icon('copy'));
  const quotaText = (mb) => (!mb ? 'без ограничения' : mb >= 1024 ? +(mb / 1024).toFixed(1) + ' ГБ' : mb + ' МБ');
  const QUOTAS = [[0, 'Без ограничения'], [1024, '1 ГБ'], [5120, '5 ГБ'], [10240, '10 ГБ'], [25600, '25 ГБ']];
  const field = (label, input, hint) => h('label.field', h('span', label), input, hint ? h('span.faint', hint) : null);
  const pl = (n, a, b, c) => n + ' ' + W.plural(n, [a, b, c]);
  const inp = (props = {}) => h('input.input', { spellcheck: 'false', autocapitalize: 'off', ...props });

  /** управление: домены, ящики, пересылки, DNS */
  W.mailAdmin = function () {
    const page = h('div.page.mail-page');
    const top = h('div'), doms = h('div.glass.card.mail-card.mail-doms'), boxes = h('div.glass.card.mail-card.mail-boxes'), als = h('div.glass.card.mail-card.mail-als');
    let st = null, timer = null;
    const addBtn = h('button.btn.primary', { type: 'button', onclick: () => boxSheet() }, icon('plus'), 'Новый ящик');
    page.append(W.mailTabs('admin'), h('div.hero', h('div', h('h2', 'Почта'), h('p', 'Свой почтовый сервер: ящики вида имя@домен, пересылки и подсказки по DNS, чтобы письма не падали в спам.')), h('div.spacer'), addBtn),
      top, doms, boxes, als);

    const act = async (fn, okMsg) => { try { const r = await fn(); if (okMsg) W.toast(okMsg, 'ok'); await load(); return r; } catch (e) { W.toast(e.message, 'bad'); return null; } };
    async function load() {
      try { st = await api.get('mail'); } catch (e) { top.replaceChildren(h('p.muted', e.message)); return; }
      addBtn.hidden = !st.enabled || !st.domains.length;
      renderTop();
      if (!st.enabled) { doms.hidden = boxes.hidden = als.hidden = true; return; }
      doms.hidden = boxes.hidden = als.hidden = false;
      renderDomains(); renderBoxes(); renderAliases();
    }

    /* ---------- состояние сервера ---------- */
    function renderTop() {
      if (!st.enabled) {
        top.replaceChildren(h('div.glass.card.empty',
          h('div.tile-ic', icon('mail')), h('h3', 'Почтовый сервер ещё не поставлен'),
          h('p', 'Заведи у регистратора A-запись для имени сервера почты (например, mail.твой-домен) на IP этого сервера — в Cloudflare с серым облаком — и выполни на сервере:'),
          h('div.secret.mail-cmd', h('span.mono', 'sudo ./deploy/install.sh --mail mail.example.com'), copyBtn('sudo ./deploy/install.sh --mail mail.example.com', 'команду')),
          h('p.faint.small', 'Поставит Postfix, Dovecot и Rspamd (~150 МБ), откроет порты 25, 465, 587 и 993. Дальше всё — здесь.')));
        return;
      }
      const s = st.status, sv = s.services || {};
      const down = Object.entries(sv).filter(([, v]) => !v).map(([k]) => ({ postfix: 'Postfix', dovecot: 'Dovecot', rspamd: 'Rspamd' }[k]));
      const live = s.ts && !down.length;
      const out = [];
      if (s.port25 && s.port25.state === 'blocked') out.push(h('div.glass.card.vpn-warn', icon('alert'), h('div', h('b', 'Исходящий порт 25 закрыт'),
        h('span', 'Хостер не пускает письма наружу: принимать почту и читать её можно, а отправлять на Gmail, Яндекс и другие — нет. Напиши в поддержку хостера «откройте исходящий порт 25 для почтового сервера» — обычно открывают за день.'))));
      if (s.tls && s.tls.source === 'self') out.push(h('div.glass.card.vpn-warn', icon('alert'), h('div', h('b', 'Временный сертификат'),
        h('span', 'Почтовые программы будут ругаться на сертификат. Настоящий Caddy получит на ' + st.host + ', когда A-запись начнёт вести на сервер (порт 80 должен быть открыт), — служба заберёт его в течение часа.'))));
      const tlsText = s.tls ? (s.tls.source === 'caddy' ? 'Let’s Encrypt' : 'временный') + (s.tls.until ? ' до ' + new Date(s.tls.until).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '') : '—';
      out.push(h('div.glass.card.vpn-status',
        h('div.vpn-state',
          h('div.vpn-orb' + (live ? '.on' : ''), icon('mail')),
          h('div.vpn-state-text',
            h('b', !s.ts ? 'Ждём службу почты' : live ? 'Почта работает' : 'Не работает: ' + down.join(', ')),
            h('span', !s.ts ? 'Служба workspace-mail ещё не ответила — проверь: sudo systemctl status workspace-mail' : s.pending ? 'Применяю изменения…' : 'Сервер ' + st.host + (st.ip ? ' · ' + st.ip : '')))),
        h('div.pills',
          h('span.pill', icon('globe'), 'Сервер ', h('b', st.host)),
          h('span.pill', icon('lock'), 'Сертификат ', h('b', tlsText)),
          s.port25 ? h('span.pill', icon('send'), 'Порт 25 ', h('b', s.port25.state === 'open' ? 'открыт' : 'закрыт')) : null,
          s.queue ? h('span.pill', icon('clock'), 'В очереди ', h('b', String(s.queue.total)), s.queue.deferred ? ' (отложено ' + s.queue.deferred + ')' : '') : null),
        s.errors && s.errors.length ? h('pre.vpn-log.mono', s.errors.join('\n')) : null,
        h('div.row.vpn-acts',
          h('button.btn.sm', { type: 'button', onclick: () => clientSheet() }, icon('phone'), 'Настройки для программ'),
          h('button.btn.sm.ghost', { type: 'button', onclick: (e) => { e.currentTarget.disabled = true; act(() => api.post('mail/sync'), 'Обновлено'); } }, icon('refresh'), 'Обновить'))));
      top.replaceChildren(...out);
    }

    /* ---------- домены ---------- */
    function renderDomains() {
      const head = h('div.card-head', h('div.card-title', icon('globe'), 'Домены'), h('div.spacer'),
        h('button.btn.sm', { type: 'button', onclick: () => domainSheet() }, icon('plus'), 'Добавить домен'));
      if (!st.domains.length) {
        doms.replaceChildren(head, h('div.mail-empty', h('p', 'Добавь домен, на котором будут адреса — например, example.com. Потом заведёшь DNS-записи по подсказке и создашь ящики.'),
          h('button.btn.primary', { type: 'button', onclick: () => domainSheet() }, icon('plus'), 'Добавить домен')));
        return;
      }
      doms.replaceChildren(head, ...st.domains.map((d) => {
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + d.display, onclick: () => W.menu(more, [
          { icon: 'shieldCheck', label: 'DNS-записи', onClick: () => dnsSheet(d) },
          { icon: 'plus', label: 'Новый ящик', onClick: () => boxSheet(d.id) },
          { icon: 'send', label: 'Новая пересылка', onClick: () => aliasSheet(null, d.id) },
          '-',
          { icon: 'trash', label: 'Удалить домен', danger: true, onClick: () => removeDomain(d) },
        ]) }, icon('more'));
        return h('div.li',
          h('div.li-ic', icon('globe')),
          h('div.li-main', h('b', d.display), h('span', [pl(d.mailboxes, 'ящик', 'ящика', 'ящиков'), d.aliases ? pl(d.aliases, 'пересылка', 'пересылки', 'пересылок') : null, d.dkim ? 'DKIM готов' : 'DKIM создаётся…'].filter(Boolean).join(' · '))),
          h('button.btn.sm', { type: 'button', 'aria-label': 'DNS-записи ' + d.display, onclick: () => dnsSheet(d) }, icon('shieldCheck'), h('span.vpn-hide-m', 'DNS-записи')),
          more);
      }));
    }
    function domainSheet() {
      const name = inp({ placeholder: 'example.com', autocomplete: 'off' });
      W.sheet({ title: 'Добавить домен', body: [field('Домен', name, 'Можно кириллический — пример.рф. Сайт на домене не мешает: почта живёт в своих DNS-записях.')],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Добавить', kind: 'primary', onClick: async (close) => {
          const r = await act(() => api.post('mail/domains', { name: name.value }), 'Домен добавлен');
          if (r) { close(); dnsSheet(r.domain); }
        } }] });
    }
    async function removeDomain(d) {
      const n = d.mailboxes;
      if (!(await W.confirm('Удалить ' + d.display + '?', n ? 'Удалятся ' + pl(n, 'ящик', 'ящика', 'ящиков') + ' вместе со всей почтой в них и все пересылки домена. Это не отменить.' : 'Пересылки домена тоже удалятся.', 'Удалить', true))) return;
      act(() => api.del('mail/domains/' + d.id), 'Домен удалён');
    }

    /* ---------- DNS ---------- */
    function dnsSheet(d) {
      const box = h('div.mail-dns', h('p.muted.small', 'Загружаю…'));
      const sum = h('div.mail-dns-sum');
      const check = h('button.btn.sm', { type: 'button', onclick: () => run(true) }, icon('refresh'), 'Проверить');
      const row = (r, res) => {
        const [txt, cls] = res ? STATE[res.state] : ['', ''];
        return h('div.mail-rec' + (res ? '.' + res.state : ''),
          h('div.mail-rec-h', h('span.mail-type', r.type), h('b.mono', r.name), r.prio ? h('span.faint', 'приоритет ' + r.prio) : null, h('div.spacer'), res ? h('span.badge.' + cls, txt) : null),
          r.value ? h('div.secret.mail-val', h('span.mono', r.value), copyBtn(r.value, r.type + ' ' + r.name)) : h('p.faint.small', 'Значение появится, когда служба почты создаст ключ'),
          h('span.faint.small', r.why),
          res && res.note ? h('span.mail-note', res.note) : null,
          res && res.found && res.found.length && res.state !== 'ok' ? h('span.faint.small.mono.mail-found', 'Сейчас в DNS: ' + res.found.join(' | ')) : null);
      };
      async function run(live) {
        check.disabled = true;
        try {
          const info = live ? await api.post('mail/domains/' + d.id + '/dns-check') : await api.get('mail/domains/' + d.id + '/dns');
          const recs = info.records.map((r) => row(r, live ? r : null));
          const p = info.ptr;
          recs.push(h('div.mail-rec' + (live ? '.' + p.state : ''),
            h('div.mail-rec-h', h('span.mail-type', 'PTR'), h('b.mono', p.ip || 'IP сервера'), h('div.spacer'), live ? h('span.badge.' + STATE[p.state][1], STATE[p.state][0]) : null),
            h('div.secret.mail-val', h('span.mono', p.value), copyBtn(p.value, 'PTR')),
            h('span.faint.small', p.why), live && p.note ? h('span.mail-note', p.note) : null));
          box.replaceChildren(...recs);
          if (live) {
            const bad = [...info.records, p].filter((x) => x.state !== 'ok').length;
            sum.className = 'mail-dns-sum ' + (info.ok ? 'ok' : 'bad');
            sum.replaceChildren(icon(info.ok ? 'check' : 'alert'), h('span', info.ok ? 'Все записи на месте — письма будут доходить' : 'Не хватает: ' + bad + '. После правки у регистратора записи расходятся от минут до пары часов.'));
          }
        } catch (e) { box.replaceChildren(h('p.muted.small', e.message)); }
        check.disabled = false;
      }
      W.sheet({ title: 'DNS-записи · ' + d.display, wide: true, body: [
        h('p.muted.small', 'Заведи эти записи у регистратора домена (или в Cloudflare → DNS). «@» — сам домен. Нажми на копирование рядом со значением.'),
        h('div.row', check, h('div.spacer')), sum, box],
      actions: [{ label: 'Готово', kind: 'primary' }] });
      run(false).then(() => run(true));
    }

    /* ---------- ящики ---------- */
    function renderBoxes() {
      const head = h('div.card-head', h('div.card-title', icon('at'), 'Ящики'), h('div.spacer'),
        st.domains.length ? h('button.btn.sm', { type: 'button', onclick: () => boxSheet() }, icon('plus'), 'Новый ящик') : null);
      if (!st.mailboxes.length) {
        boxes.replaceChildren(head, h('p.muted.small.mail-empty', st.domains.length ? 'Ящиков пока нет. Создай первый — на него же придут письма для postmaster@ и abuse@.' : 'Сначала добавь домен.'));
        return;
      }
      boxes.replaceChildren(head, ...st.mailboxes.map((b) => {
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + b.display, onclick: () => W.menu(more, [
          { icon: 'phone', label: 'Настройки для программ', onClick: () => clientSheet(b) },
          { icon: 'key', label: 'Пароль', onClick: () => passwordSheet(b) },
          { icon: 'edit', label: st.guests.length ? 'Имя, размер, чей ящик' : 'Имя и размер', onClick: () => editSheet(b) },
          { icon: b.active ? 'stop' : 'play', label: b.active ? 'Отключить вход' : 'Включить вход', onClick: () => act(() => api.put('mail/mailboxes/' + b.id, { active: !b.active }), b.active ? 'Вход отключён — почта продолжает приходить' : 'Вход включён') },
          '-',
          { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => {
            if (await W.confirm('Удалить ' + b.display + '?', 'Вся почта в ящике удалится с сервера, письма на этот адрес будут возвращаться отправителю. Это не отменить.', 'Удалить', true)) act(() => api.del('mail/mailboxes/' + b.id), 'Ящик удалён');
          } },
        ]) }, icon('more'));
        const frac = b.quota_mb && b.used != null ? Math.min(1, b.used / (b.quota_mb * MB)) : 0;
        return h('div.li.vpn-li' + (b.active ? '' : '.off'),
          h('div.li-ic' + (b.active ? '' : '.bad'), icon('at')),
          h('div.li-main', h('b', b.display, b.active ? null : h('span.badge.bad', 'вход отключён'), b.guest ? h('span.badge', 'гость: ' + b.guest) : null),
            h('span', [b.name || null, b.used != null ? W.bytes(b.used) + (b.quota_mb ? ' из ' + quotaText(b.quota_mb) : '') : null].filter(Boolean).join(' · ') || 'пусто'),
            b.quota_mb ? h('div.vpn-limit', h('div.vpn-bar' + (frac >= 1 ? '.full' : frac >= 0.8 ? '.warn' : ''), h('i', { style: { width: Math.max(1, frac * 100) + '%' } }))) : null),
          more);
      }));
    }
    const quotaSel = (cur = 0) => {
      const s = h('select.input', QUOTAS.map(([v, t]) => h('option', { value: v, selected: v === cur }, t)));
      if (!QUOTAS.some(([v]) => v === cur)) s.append(h('option', { value: cur, selected: true }, quotaText(cur)));
      return s;
    };
    // ящик можно отдать гостю: он увидит его в своей веб-почте (и больше ничего из почты)
    const ownerSel = (cur = null) => h('select.input', { 'aria-label': 'Чей ящик' }, h('option', { value: '', selected: !cur }, 'Мой'),
      st.guests.map((g) => h('option', { value: g.id, selected: g.id === cur }, 'Гостя: ' + g.username)));
    const ownerHint = 'Гость видит в веб-почте только свои ящики; «Управление» ему недоступно.';
    function boxSheet(domainId) {
      const local = inp({ placeholder: 'имя', autocomplete: 'off', maxlength: 64 });
      const dom = h('select.input', st.domains.map((d) => h('option', { value: d.id, selected: d.id === domainId }, '@' + d.display)));
      const name = inp({ placeholder: 'Вадим', maxlength: 80 });
      const pass = W.passwordInput({ placeholder: 'оставь пустым — придумаю сам', autocomplete: 'new-password' });
      const quota = quotaSel(0), owner = ownerSel();
      W.sheet({ title: 'Новый ящик', body: [
        h('label.field', h('span', 'Адрес'), h('div.mail-addr', local, dom)),
        field('Имя отправителя', name, 'Так тебя увидят получатели: «Вадим <имя@домен>»'),
        field('Пароль', pass, 'Для почтовых программ на телефоне и компьютере. От 8 символов; Workspace хранит только хеш.'),
        field('Размер ящика', quota),
        st.guests.length ? field('Чей ящик', owner, ownerHint) : null],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Создать', kind: 'primary', onClick: async (close) => {
        try {
          const r = await api.post('mail/mailboxes', { domain_id: +dom.value, local: local.value, name: name.value, password: pass.input.value || undefined, quota_mb: +quota.value, user_id: owner.value ? +owner.value : null });
          close(); await load();
          W.toast('Ящик ' + r.mailbox.display + ' создан' + (r.auto.length ? '; на него же — ' + r.auto.join(', ') : ''), 'ok');
          clientSheet(r.mailbox, r.password);
        } catch (e) { W.toast(e.message, 'bad'); }
      } }] });
    }
    function editSheet(b) {
      const name = inp({ value: b.name, maxlength: 80 }), quota = quotaSel(b.quota_mb), owner = ownerSel(b.user_id);
      W.sheet({ title: b.display, body: [field('Имя отправителя', name), field('Размер ящика', quota, b.used != null ? 'Сейчас занято ' + W.bytes(b.used) : null),
        st.guests.length || b.user_id ? field('Чей ящик', owner, ownerHint) : null],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', onClick: async (close) => {
          if (await act(() => api.put('mail/mailboxes/' + b.id, { name: name.value, quota_mb: +quota.value, user_id: owner.value ? +owner.value : null }), 'Сохранено')) close();
        } }] });
    }
    function passwordSheet(b) {
      const pass = W.passwordInput({ placeholder: 'новый пароль', autocomplete: 'new-password' });
      W.sheet({ title: 'Пароль · ' + b.display, body: [field('Новый пароль', pass, 'Почтовые программы попросят войти заново.')],
        actions: [{ label: 'Отмена', kind: 'ghost' },
          { label: 'Придумай сам', kind: 'ghost', onClick: async (close) => { const r = await act(() => api.put('mail/mailboxes/' + b.id, { reset: true })); if (r) { close(); clientSheet(r.mailbox, r.password); } } },
          { label: 'Сохранить', kind: 'primary', onClick: async (close) => { if (await act(() => api.put('mail/mailboxes/' + b.id, { password: pass.input.value }), 'Пароль сменён')) close(); } }] });
    }
    /** как подключить телефон и почтовые программы; password — показать один раз после создания или сброса */
    function clientSheet(b, password) {
      const c = st.client;
      const line = (k, v, what) => h('div.mail-kv', h('span', k), h('b.mono', v), copyBtn(String(v), what));
      W.sheet({ title: b ? b.display : 'Настройки для программ', body: [
        password ? h('div.mail-pw', h('span', 'Пароль — сохрани его сейчас, потом его не показать:'), h('div.secret', h('span.mono', password), copyBtn(password, 'пароль'))) : null,
        h('p.muted.small', 'iPhone, Android (Gmail, FairEmail), Thunderbird, Outlook — выбери «другой» или «IMAP» и впиши:'),
        h('div.mail-kvs',
          h('div.section-title', 'Входящая почта (IMAP)'), line('Сервер', c.imap.host, 'сервер'), line('Порт', c.imap.port, 'порт'), h('div.mail-kv', h('span', 'Защита'), h('b', c.imap.security)),
          h('div.section-title', 'Исходящая (SMTP)'), line('Сервер', c.smtp.host, 'сервер'), line('Порт', c.smtp.port, 'порт'), h('div.mail-kv', h('span', 'Защита'), h('b', c.smtp.security + ' (или ' + c.smtp.alt.port + ' + ' + c.smtp.alt.security + ')')),
          h('div.section-title', 'Вход'), b ? line('Логин', b.addr, 'логин') : h('div.mail-kv', h('span', 'Логин'), h('b', c.login)), h('div.mail-kv', h('span', 'Пароль'), h('b', 'пароль ящика')))],
      actions: [{ label: 'Готово', kind: 'primary' }] });
    }

    /* ---------- пересылки ---------- */
    function renderAliases() {
      const head = h('div.card-head', h('div.card-title', icon('send'), 'Пересылки'), h('div.spacer'),
        st.domains.length ? h('button.btn.sm', { type: 'button', onclick: () => aliasSheet() }, icon('plus'), 'Новая пересылка') : null);
      if (!st.aliases.length) { als.replaceChildren(head, h('p.muted.small.mail-empty', 'Дополнительные адреса без своего ящика: info@, support@ — письма уходят в нужные ящики или на внешний адрес.')); return; }
      als.replaceChildren(head, ...st.aliases.map((a) => {
        const more = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Действия с ' + a.display, onclick: () => W.menu(more, [
          { icon: 'edit', label: 'Куда пересылать', onClick: () => aliasSheet(a) },
          { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => { if (await W.confirm('Удалить пересылку ' + a.display + '?', 'Письма на этот адрес будут возвращаться отправителю.', 'Удалить', true)) act(() => api.del('mail/aliases/' + a.id), 'Пересылка удалена'); } },
        ]) }, icon('more'));
        return h('div.li',
          h('div.li-ic', icon(a.local ? 'send' : 'layers')),
          h('div.li-main', h('b', a.local ? a.display : 'Все остальные адреса @' + a.display.split('@')[1]), h('span', '→ ' + a.targets.join(', '))),
          more);
      }));
    }
    function aliasSheet(a, domainId) {
      const local = inp({ placeholder: 'info  или  *  — все остальные адреса', autocomplete: 'off', maxlength: 64, value: a ? a.local || '*' : '', disabled: !!a });
      const dom = h('select.input', { disabled: !!a }, st.domains.map((d) => h('option', { value: d.id, selected: a ? d.id === a.domain_id : d.id === domainId }, '@' + d.display)));
      const to = h('textarea.input.mono', { rows: 3, placeholder: 'me@example.com\nвнешний@gmail.com', spellcheck: 'false', autocapitalize: 'off' });
      to.value = a ? a.targets.join('\n') : (st.mailboxes[0] ? st.mailboxes[0].addr : '');
      W.sheet({ title: a ? 'Пересылка ' + a.display : 'Новая пересылка', body: [
        h('label.field', h('span', 'Адрес'), h('div.mail-addr', local, dom)),
        field('Куда пересылать', to, 'По адресу в строке: свои ящики или внешние. Ящик, куда ведёт пересылка, может и отправлять письма от её имени.')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: a ? 'Сохранить' : 'Создать', kind: 'primary', onClick: async (close) => {
        const targets = to.value.split(/[\s,;]+/).filter(Boolean);
        const r = await act(() => (a ? api.put('mail/aliases/' + a.id, { targets }) : api.post('mail/aliases', { domain_id: +dom.value, local: local.value, targets })), a ? 'Сохранено' : 'Пересылка создана');
        if (r) close();
      } }] });
    }

    load();
    timer = setInterval(() => { if (!document.hidden && !document.querySelector('.overlay')) load(); }, 15000);
    return { el: page, title: 'Почта', destroy: () => clearInterval(timer), onShow: load };
  };
})();
