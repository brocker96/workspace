/* Финансы: накопления в конвертах как банковские карты (переворот — действия и последние операции), общий итог
 * в ₴ и в €, $, ₽, ₸ по курсу, цель «Переезд» с кольцом прогресса, темпом и прогнозом, бюджет-чек-лист, история. */
(function () {
  const { h, icon, api } = W;
  const SYM = { UAH: '₴', EUR: '€', USD: '$', RUB: '₽', KZT: '₸' };
  const CUR_NAME = { UAH: 'Гривна', EUR: 'Евро', USD: 'Доллар', RUB: 'Рубль', KZT: 'Тенге' };
  const COLOR_NAME = { graphite: 'Графит', steel: 'Сталь', gold: 'Золото', emerald: 'Изумруд', ocean: 'Океан', violet: 'Фиалка', rose: 'Роза', sunset: 'Закат', steppe: 'Степь' };
  const can = () => W.can('finance', 'edit');

  /** копейки → «12 345,50 ₴» */
  function money(kop, cur = 'UAH', { sign = false, cents = 'auto' } = {}) {
    if (kop == null) return '—';
    const v = Math.round(kop) / 100, whole = Number.isInteger(v);
    const d = cents === 'auto' ? (whole ? 0 : 2) : cents;
    const s = Math.abs(v).toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (v < 0 ? '−' : sign && v > 0 ? '+' : '') + s + ' ' + (SYM[cur] || cur);
  }
  const big = (kop, cur) => { const s = money(kop, cur, { cents: 0 }); const i = s.lastIndexOf(' '); return [s.slice(0, i), h('small', s.slice(i + 1))]; };
  const dayHuman = (d) => { const t = new Date().toISOString().slice(0, 10); if (d === t) return 'сегодня'; const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10); if (d === y) return 'вчера'; return new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: d.slice(0, 4) === t.slice(0, 4) ? undefined : 'numeric' }); };
  const monthYear = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const chip = () => h('div.fc-chip', h('i'), h('i'), h('i'), h('i'));
  const num = (id) => '•••• ' + String(id).padStart(4, '0');

  W.modViews.finance = function () {
    const page = h('div.page.fin-page');
    const head = h('div.hero', h('div', h('h2', 'Финансы'), h('p', 'Накопления в конвертах — и сколько это в евро, долларах, рублях и тенге')), h('div.spacer'),
      can() ? h('button.btn.primary', { type: 'button', onclick: () => envSheet() }, icon('plus'), 'Конверт') : null);
    const top = h('div.fin-top');
    const cards = h('div.fin-cards');
    const lower = h('div.fin-lower');
    page.append(head, top, h('div.section-title', 'Конверты'), cards, lower);
    let S = null, opsFilter = null;

    async function load() {
      try { S = await api.get('finance'); } catch (e) { top.replaceChildren(h('p.muted', e.message)); return; }
      paint();
    }
    function paint() {
      const live = S.envelopes.filter((e) => !e.archived), arch = S.envelopes.filter((e) => e.archived);
      top.replaceChildren(totalCard(), goalCard());
      cards.replaceChildren(...live.map(envCard), can() ? h('button.fc.fc-new', { type: 'button', onclick: () => envSheet() }, icon('plus'), h('b', 'Новый конверт'), h('span', 'Казахстан, подушка, отпуск…')) : null);
      if (!live.length && !can()) cards.append(h('p.muted', 'Конвертов пока нет'));
      lower.replaceChildren(
        h('div.fin-col', budgetBox(), chartBox()),
        h('div.fin-col', ratesBox(), opsBox(), arch.length ? archBox(arch) : null));
    }

    /* ---------- главная карта: всего ---------- */
    function totalCard() {
      const r = S.rates.rates;
      const other = ['EUR', 'USD', 'RUB', 'KZT'].map((c) => h('div.fc-x', h('span', CUR_NAME[c]), h('b', S.inAll[c] == null ? '—' : money(S.inAll[c], c, { cents: 0 }))));
      return h('div.fc.fc-total.c-black', { role: 'img', 'aria-label': 'Всего ' + money(S.total) },
        h('div.fc-shine'),
        h('div.fc-row', h('span.fc-bank', 'WORKSPACE · CASH'), h('div.spacer'), h('span.fc-brand', icon('wallet'))),
        h('div.fc-row', chip(), h('span.fc-contact', '))))')),
        h('div.fc-label', 'Накоплено всего'),
        h('div.fc-amount', ...big(S.total, 'UAH')),
        h('div.fc-xs', other),
        h('div.fc-row.fc-foot', h('span.fc-holder', (W.user.username || '').toUpperCase()),
          h('div.spacer'), S.goal.date ? h('span.fc-valid', h('small', 'ДО ЦЕЛИ'), S.goal.date.slice(5, 7) + '/' + S.goal.date.slice(2, 4)) : null),
        S.noRate.length ? h('div.fc-warn', 'Нет курса: ' + S.noRate.join(', ')) : null,
        Object.keys(r).length ? null : h('div.fc-warn', 'Курсы ещё не загружены'));
    }

    /* ---------- цель: кольцо, темп, прогноз ---------- */
    function goalCard() {
      const g = S.goal;
      const R = 52, L = 2 * Math.PI * R;
      const ring = h('div.fin-ring');
      ring.innerHTML = '<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="' + R + '" class="rg-bg"/><circle cx="60" cy="60" r="' + R + '" class="rg-fg" stroke-dasharray="' + L + '" stroke-dashoffset="' + L + '" transform="rotate(-90 60 60)"/></svg>';
      ring.append(h('div.fin-ring-t', h('b', Math.round(g.pct * 100) + '%'), h('span', g.target ? 'собрано' : 'нет цели')));
      requestAnimationFrame(() => requestAnimationFrame(() => { const c = ring.querySelector('.rg-fg'); if (c) c.style.strokeDashoffset = String(L * (1 - g.pct)); }));
      const facts = [];
      if (g.target) {
        facts.push(h('div.fin-fact', h('span', 'Собрано'), h('b', money(g.saved)), h('span.faint', 'из ' + money(g.target))));
        if (g.left) facts.push(h('div.fin-fact', h('span', 'Осталось'), h('b', money(g.left))));
        facts.push(h('div.fin-fact', h('span', 'Темп'), h('b', g.perMonth > 0 ? money(g.perMonth) + ' / мес' : '—'), h('span.faint', 'по последним 3 месяцам')));
        if (g.left && g.eta) facts.push(h('div.fin-fact.hl', h('span', 'Соберёшь'), h('b', 'к ' + monthYear(g.eta))));
        if (g.left && g.needPerMonth) facts.push(h('div.fin-fact', h('span', 'Чтобы успеть к ' + dayHuman(g.date)), h('b', money(g.needPerMonth) + ' / мес'),
          g.perMonth >= g.needPerMonth ? h('span.badge.ok', 'успеваешь') : h('span.badge.warn', 'не хватает ' + money(g.needPerMonth - g.perMonth))));
        if (!g.left) facts.push(h('div.fin-fact.hl', h('b', '🎉 Цель собрана!')));
      } else facts.push(h('p.muted.small', 'Задай сумму цели или собери бюджет переезда ниже — посчитаю прогресс, темп и когда соберёшь.'));
      return h('div.glass.card.fin-goal',
        h('div.card-head', h('div.card-title', icon('globe'), g.name), h('div.spacer'), can() ? h('button.btn.ghost.sm', { type: 'button', onclick: goalSheet }, icon('edit'), 'Цель') : null),
        h('div.fin-goal-body', ring, h('div.fin-facts', facts)));
    }

    /* ---------- конверт-карта с переворотом ---------- */
    function envCard(e) {
      const goalPct = e.goal ? Math.min(1, e.balance / e.goal) : null;
      const front = h('div.fc-face.fc-front',
        h('div.fc-shine'),
        h('div.fc-row', h('span.fc-bank', e.name), h('div.spacer'), e.inGoal ? h('span.fc-tag', { title: 'Считается в цели' }, '★ цель') : null),
        h('div.fc-row', chip(), h('div.spacer'), h('span.fc-cur', e.currency)),
        h('div.fc-amount', ...big(e.balance, e.currency)),
        e.currency !== 'UAH' ? h('div.fc-sub', '≈ ' + money(e.uah, 'UAH', { cents: 0 })) : h('div.fc-sub', e.last ? 'последнее — ' + dayHuman(e.last) : 'пока без операций'),
        goalPct != null ? h('div.fc-goal', h('div.bar', h('i', { style: { width: Math.round(goalPct * 100) + '%' } })), h('span', Math.round(goalPct * 100) + '% из ' + money(e.goal, e.currency, { cents: 0 }))) : null,
        h('div.fc-row.fc-foot', h('span.fc-num', num(e.id)), h('div.spacer'), h('span.fc-brand', icon('wallet'))));
      const recent = h('div.fc-ops', h('span.faint', '…'));
      const back = h('div.fc-face.fc-back',
        h('div.fc-strip'),
        h('div.fc-back-body',
          can() ? h('div.fc-acts',
            h('button.fc-act', { type: 'button', onclick: (ev) => { ev.stopPropagation(); opSheet(e, 'in'); } }, icon('plus'), 'Положить'),
            h('button.fc-act', { type: 'button', onclick: (ev) => { ev.stopPropagation(); opSheet(e, 'out'); } }, icon('up'), 'Взять'),
            h('button.fc-act', { type: 'button', onclick: (ev) => { ev.stopPropagation(); moveSheet(e); } }, icon('refresh'), 'Переложить'),
            h('button.fc-act.icon', { type: 'button', 'aria-label': 'Ещё', onclick: (ev) => { ev.stopPropagation(); envMenu(ev.currentTarget, e); } }, icon('more'))) : null,
          recent));
      const card = h('div.fc.fc-env.c-' + e.color, { tabindex: 0, role: 'button', 'aria-label': e.name + ': ' + money(e.balance, e.currency) + '. Перевернуть', dataset: { id: e.id } },
        h('div.fc-inner', front, back));
      let loaded = false;
      const flip = () => {
        card.classList.toggle('flipped');
        if (!loaded) {
          loaded = true;
          api.get('finance/ops?limit=4&env=' + e.id).then((r) => recent.replaceChildren(...(r.ops.length ? r.ops.map((o) => h('div.fc-op', h('span', o.note || (o.amount > 0 ? 'Пополнение' : 'Взял')), h('b' + (o.amount > 0 ? '.pos' : ''), money(o.amount, o.currency, { sign: true })))) : [h('span.faint', 'Операций пока нет')]))).catch(() => {});
        }
      };
      card.addEventListener('click', (ev) => { if (!ev.target.closest('button')) flip(); });
      card.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target === card) { ev.preventDefault(); flip(); } });
      return card;
    }
    function envMenu(anchor, e) {
      W.menu(anchor, [
        { icon: 'edit', label: 'Изменить', onClick: () => envSheet(e) },
        { icon: 'clock', label: 'История', onClick: () => { opsFilter = e.id; paint(); setTimeout(() => page.querySelector('.fin-ops')?.scrollIntoView({ behavior: 'smooth' }), 50); } },
        { icon: e.archived ? 'refresh' : 'package', label: e.archived ? 'Вернуть из архива' : 'В архив', onClick: () => save(api.put('finance/envelopes/' + e.id, { archived: !e.archived })) },
        '-',
        { icon: 'trash', label: 'Удалить', danger: true, onClick: async () => { if (await W.confirm('Удалить «' + e.name + '»?', 'Конверт и его история пропадут. Удалить можно только пустой.', 'Удалить', true)) save(api.del('finance/envelopes/' + e.id), 'Конверт удалён'); } },
      ]);
    }
    async function save(p, msg) { try { await p; if (msg) W.toast(msg, 'ok'); await load(); return true; } catch (e) { W.toast(e.message, 'bad'); return false; } }

    /* ---------- формы ---------- */
    const amountInput = (v) => h('input.input.fin-amt', { inputmode: 'decimal', placeholder: '0', autocomplete: 'off', value: v || '' });
    const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
    function opSheet(e, kind) {
      const amt = amountInput(), note = h('input.input', { placeholder: kind === 'in' ? 'откуда: зарплата, продал велик…' : 'на что: билеты, залог…', maxlength: 120 });
      const day = h('input.input', { type: 'date', value: todayIso(), max: todayIso() });
      const presets = h('div.fin-presets', [500, 1000, 2000, 5000].map((n) => h('button.chip-btn', { type: 'button', onclick: () => { amt.value = String((+amt.value.replace(',', '.') || 0) + n); amt.focus(); } }, '+' + n.toLocaleString('ru-RU'))));
      W.sheet({ title: (kind === 'in' ? 'Положить в «' : 'Взять из «') + e.name + '»', body: [
        h('label.field', h('span', 'Сумма, ' + SYM[e.currency]), amt), presets,
        h('div.mc-grid', h('label.field', h('span', 'Заметка'), note), h('label.field', h('span', 'Дата'), day)),
        kind === 'out' ? h('p.faint.small', 'В конверте сейчас ' + money(e.balance, e.currency)) : null],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: kind === 'in' ? 'Положить' : 'Взять', kind: 'primary', icon: 'check', onClick: async (c) => {
        if (await save(api.post('finance/ops', { env: e.id, kind, amount: amt.value, note: note.value, day: day.value }), kind === 'in' ? 'Положил ' + amt.value + ' ' + SYM[e.currency] : 'Взял ' + amt.value + ' ' + SYM[e.currency])) c();
      } }] });
      amt.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.closest('.sheet').querySelector('.sheet-actions .primary').click(); });
    }
    function moveSheet(e) {
      const others = S.envelopes.filter((x) => !x.archived && x.id !== e.id);
      if (!others.length) { W.toast('Нужен ещё один конверт', 'bad'); return; }
      const to = h('select.input', others.map((x) => h('option', { value: x.id }, x.name + ' (' + x.currency + ')')));
      const amt = amountInput(), got = amountInput(), note = h('input.input', { placeholder: 'например, обменял в обменнике', maxlength: 120 });
      const gotField = h('label.field', h('span'), got);
      const paintGot = () => {
        const t = others.find((x) => x.id === +to.value);
        gotField.hidden = t.currency === e.currency;
        gotField.firstChild.textContent = 'Сколько получилось, ' + SYM[t.currency] + ' (пусто — по курсу)';
      };
      to.addEventListener('change', paintGot); paintGot();
      W.sheet({ title: 'Переложить из «' + e.name + '»', body: [h('label.field', h('span', 'Куда'), to), h('label.field', h('span', 'Сколько, ' + SYM[e.currency]), amt), gotField, h('label.field', h('span', 'Заметка'), note)],
        actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Переложить', kind: 'primary', icon: 'check', onClick: async (c) => {
          if (await save(api.post('finance/move', { from: e.id, to: +to.value, amount: amt.value, got: gotField.hidden ? null : got.value, note: note.value }), 'Переложил')) c();
        } }] });
    }
    function envSheet(e) {
      const name = h('input.input', { placeholder: 'Казахстан, подушка, отпуск…', maxlength: 40, value: e ? e.name : '' });
      const cur = h('select.input', { disabled: !!(e && e.ops) }, S.currencies.map((c) => h('option', { value: c, selected: (e ? e.currency : 'UAH') === c }, SYM[c] + ' ' + CUR_NAME[c])));
      let color = e ? e.color : S.colors[S.envelopes.length % S.colors.length];
      const sw = h('div.fin-swatches');
      const paintSw = () => sw.replaceChildren(...S.colors.map((c) => h('button.fin-sw.c-' + c + (c === color ? '.on' : ''), { type: 'button', title: COLOR_NAME[c], 'aria-label': COLOR_NAME[c], onclick: () => { color = c; paintSw(); } })));
      paintSw();
      const start = amountInput(), goal = amountInput(e && e.goal ? String(e.goal / 100) : '');
      const inGoal = h('input', { type: 'checkbox', checked: e ? e.inGoal : true });
      W.sheet({ title: e ? 'Конверт «' + e.name + '»' : 'Новый конверт', body: [
        h('div.mc-grid', h('label.field', h('span', 'Название'), name), h('label.field', h('span', 'Валюта'), cur)),
        h('label.field', h('span', 'Цвет карты'), sw),
        h('div.mc-grid', e ? null : h('label.field', h('span', 'Сколько уже лежит'), start), h('label.field', h('span', 'Своя цель конверта (необязательно)'), goal)),
        h('label.check', inGoal, h('span', 'Считать в цели «' + S.goal.name + '»')),
        e && e.ops ? h('p.faint.small', 'Валюту можно сменить только у пустого конверта без истории.') : null],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: e ? 'Сохранить' : 'Создать', kind: 'primary', icon: 'check', onClick: async (c) => {
        const body = { name: name.value, color, goal: goal.value || 0, inGoal: inGoal.checked, ...(e && e.ops ? {} : { currency: cur.value }) };
        if (await save(e ? api.put('finance/envelopes/' + e.id, body) : api.post('finance/envelopes', { ...body, start: start.value || 0 }), e ? 'Сохранено' : 'Конверт заведён')) c();
      } }] });
    }
    function goalSheet() {
      const g = S.goal;
      const name = h('input.input', { value: g.name, maxlength: 60 });
      const target = amountInput(g.manual ? String(g.target / 100) : '');
      const date = h('input.input', { type: 'date', value: g.date || '' });
      W.sheet({ title: 'Цель', body: [h('label.field', h('span', 'Название'), name),
        h('div.mc-grid', h('label.field', h('span', 'Сумма, ₴ (пусто — сумма бюджета)'), target), h('label.field', h('span', 'К какой дате'), date)),
        h('p.faint.small', 'В цель идут конверты с отметкой «★ цель». Прогноз — по тому, сколько ты в среднем откладывал за последние 3 месяца.')],
      actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (c) => {
        if (await save(api.put('finance/goal', { name: name.value, target: target.value || 0, date: date.value }), 'Цель сохранена')) c();
      } }] });
    }

    /* ---------- бюджет переезда (он же чек-лист) ---------- */
    const SUGGEST = ['Дорога (билеты, багаж)', 'Жильё: первый месяц + залог', 'Риелтор', 'Документы и переводы', 'SIM и связь', 'Медстраховка', 'Обустройство (посуда, бельё)', 'Подушка на 3–6 месяцев'];
    function budgetBox() {
      const g = S.goal, list = h('div.fin-budget');
      // сервер отдаёт копейки, а принимает обычные суммы
      const units = () => g.budget.map((y) => ({ ...y, amount: y.amount / 100 }));
      const put = (budget) => save(api.put('finance/goal', { budget }));
      g.budget.forEach((x, i) => list.append(h('div.fin-bi' + (x.done ? '.done' : ''),
        h('label.check', h('input', { type: 'checkbox', checked: x.done, disabled: !can(), onchange: (ev) => put(units().map((y, j) => (j === i ? { ...y, done: ev.target.checked } : y))) }), h('span', x.name)),
        h('div.spacer'),
        h('b', money(x.amount, x.currency, { cents: 0 })), x.currency !== 'UAH' && x.uah != null ? h('span.faint.small', '≈ ' + money(x.uah, 'UAH', { cents: 0 })) : null,
        can() ? h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Изменить', onclick: () => itemSheet(x, i) }, icon('edit')) : null)));
      if (!g.budget.length) list.append(h('p.muted.small', 'Распиши, на что пойдут деньги: дорога, жильё, документы, подушка. Сумма бюджета станет целью (если не задал свою).'));
      const doneSum = g.budget.filter((x) => x.done).reduce((s, x) => s + (x.uah || 0), 0);
      function itemSheet(x, i) {
        const name = h('input.input', { value: x ? x.name : '', placeholder: 'например, жильё: первый месяц + залог', maxlength: 60, list: 'fin-sug' });
        const amt = amountInput(x ? String(x.amount / 100) : '');
        const cur = h('select.input', S.currencies.map((c) => h('option', { value: c, selected: (x ? x.currency : 'UAH') === c }, SYM[c] + ' ' + c)));
        W.sheet({ title: x ? 'Статья бюджета' : 'Новая статья', body: [h('datalist#fin-sug', SUGGEST.map((s) => h('option', { value: s }))), h('label.field', h('span', 'Что'), name), h('div.mc-grid', h('label.field', h('span', 'Сколько'), amt), h('label.field', h('span', 'Валюта'), cur)),
          h('p.faint.small', 'Цены уточни сам — на месте и на свежих объявлениях: я их не выдумываю.')],
        actions: [x ? { label: 'Удалить', kind: 'ghost', onClick: async (c) => { if (await put(units().filter((_, j) => j !== i))) c(); } } : { label: 'Отмена', kind: 'ghost' },
          { label: 'Сохранить', kind: 'primary', icon: 'check', onClick: async (c) => {
            const item = { ...(x || {}), name: name.value, amount: amt.value || 0, currency: cur.value };
            if (await put(x ? units().map((y, j) => (j === i ? item : y)) : [...units(), item])) c();
          } }] });
      }
      return h('div.glass.card',
        h('div.card-head', h('div.card-title', icon('tasks'), 'Бюджет и чек-лист переезда'), h('div.spacer'), can() ? h('button.btn.ghost.sm', { type: 'button', onclick: () => itemSheet(null, -1) }, icon('plus'), 'Статья') : null),
        list,
        g.budget.length ? h('div.fin-btot', h('span', 'Итого'), h('b', money(g.budgetUah, 'UAH', { cents: 0 })), doneSum ? h('span.faint', 'закрыто ' + money(doneSum, 'UAH', { cents: 0 })) : null) : null);
    }

    /* ---------- курсы ---------- */
    function ratesBox() {
      const r = S.rates;
      const rows = ['EUR', 'USD', 'RUB', 'KZT'].map((c) => {
        const x = r.rates[c];
        // показываем «сколько гривен за 1» (для ₽ и ₸ — за 100 и 1000, чтобы не было 0,02)
        const per = c === 'RUB' ? 100 : c === 'KZT' ? 1000 : 1;
        return h('div.fin-rate', h('span.fin-rc', SYM[c]), h('div', h('b', per + ' ' + c), h('span', CUR_NAME[c])), h('div.spacer'), h('b', x ? (per / x).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₴' : '—'));
      });
      const refresh = h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Обновить курсы', title: 'Обновить курсы', onclick: async () => { refresh.disabled = true; try { S = await api.post('finance/rates'); paint(); W.toast('Курсы обновлены', 'ok'); } catch (e) { W.toast(e.message, 'bad'); refresh.disabled = false; } } }, icon('refresh'));
      return h('div.glass.card',
        h('div.card-head', h('div.card-title', icon('activity'), 'Курсы'), h('div.spacer'), h('span.faint.small', r.ts ? W.ago(r.ts) + (r.source ? ' · ' + r.source : '') : 'ещё нет'), refresh),
        h('div.fin-rates', rows));
    }

    /* ---------- график: итог по месяцам ---------- */
    function chartBox() {
      const hist = S.history;
      const box = h('div.glass.card', h('div.card-head', h('div.card-title', icon('activity'), 'Как росли накопления'), h('div.spacer'),
        h('span.faint.small', 'за месяц: ', h('b', money(S.month.in, 'UAH', { sign: true, cents: 0 })), S.month.out ? ' · ' + money(-S.month.out, 'UAH', { cents: 0 }) : '')));
      if (!hist.some((x) => x.total)) { box.append(h('p.muted.small', 'Здесь появится график, когда начнёшь откладывать.')); return box; }
      const mx = Math.max(...hist.map((x) => x.total), 1);
      box.append(h('div.fin-bars', hist.map((x, i) => h('div.fin-bar' + (i === hist.length - 1 ? '.now' : ''), { title: x.month + ': ' + money(x.total, 'UAH', { cents: 0 }) },
        h('i', { style: { height: Math.max(2, Math.round(x.total / mx * 100)) + '%', animationDelay: i * 35 + 'ms' } }),
        h('span', new Date(x.month + '-15T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', month: 'short' }).replace('.', ''))))));
      return box;
    }

    /* ---------- операции ---------- */
    function opsBox() {
      const list = h('div.list.fin-ops-list', h('p.muted.small', 'Загружаю…'));
      const live = S.envelopes.filter((e) => !e.archived);
      const chips = h('div.fin-filter', h('button.chip-btn' + (opsFilter ? '' : '.on'), { type: 'button', onclick: () => { opsFilter = null; paint(); } }, 'Все'),
        live.map((e) => h('button.chip-btn' + (opsFilter === e.id ? '.on' : ''), { type: 'button', onclick: () => { opsFilter = e.id; paint(); } }, e.name)));
      api.get('finance/ops?limit=30' + (opsFilter ? '&env=' + opsFilter : '')).then((r) => {
        list.replaceChildren(...(r.ops.length ? r.ops.map((o) => h('div.li.fin-op',
          h('div.li-ic.fin-dot.c-' + o.color, icon(o.pair ? 'refresh' : o.amount > 0 ? 'plus' : 'up')),
          h('div.li-main', h('b', o.note || (o.start ? 'Было в конверте' : o.amount > 0 ? 'Пополнение' : 'Взял')), h('span', o.name + ' · ' + dayHuman(o.day))),
          h('div.li-side.keep', h('b' + (o.amount > 0 ? '.pos' : ''), money(o.amount, o.currency, { sign: true })),
            can() ? h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Удалить операцию', onclick: async () => { if (await W.confirm('Удалить операцию?', (o.pair ? 'Перекладывание удалится целиком — из обоих конвертов. ' : '') + 'Остаток пересчитается.', 'Удалить', true)) save(api.del('finance/ops/' + o.id), 'Удалено'); } }, icon('trash')) : null))) : [h('p.muted.small', 'Операций пока нет')]));
      }).catch((e) => list.replaceChildren(h('p.muted.small', e.message)));
      return h('div.glass.card.fin-ops', h('div.card-head', h('div.card-title', icon('clock'), 'Операции')), chips, list);
    }
    function archBox(arch) {
      return h('div.glass.card', h('div.card-head', h('div.card-title', icon('package'), 'Архив')),
        h('div.list', arch.map((e) => h('div.li', h('div.li-ic.fin-dot.c-' + e.color, icon('wallet')), h('div.li-main', h('b', e.name), h('span', money(e.balance, e.currency))),
          can() ? h('div.li-side.keep', h('button.btn.sm', { type: 'button', onclick: () => save(api.put('finance/envelopes/' + e.id, { archived: false })) }, 'Вернуть')) : null))));
    }

    load();
    if (W.aiCtx) W.aiCtx.finance = () => S && ({ label: 'Финансы', text: 'Накоплено: ' + money(S.total) + '. Цель «' + S.goal.name + '»: ' + money(S.goal.saved) + ' из ' + money(S.goal.target) + ', темп ' + money(S.goal.perMonth) + '/мес. Конверты: ' + S.envelopes.filter((e) => !e.archived).map((e) => e.name + ' ' + money(e.balance, e.currency)).join('; '),
      chips: [{ label: 'Как ускорить?', prompt: 'Как мне быстрее собрать на цель при таком темпе?' }] });
    return { el: page, title: 'Финансы' };
  };

  W.financeCommands = () => W.can('finance', 'view') ? [{ group: 'Финансы', icon: 'wallet', label: 'Финансы: конверты и цель', run: () => W.go('#/m/finance') }] : [];
})();
