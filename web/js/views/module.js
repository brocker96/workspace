/* Workspace — страница модуля, который ещё в пути: что будет и когда */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon } = W;

  W.views.module = function (id, sub) {
    const m = W.mod(id);
    if (!m) return W.views.notFound();
    if (W.modViews && W.modViews[id]) return W.modViews[id](sub);
    const page = h('div.page');
    const st = W.STAGES.find((s) => s.n === m.stage);
    page.appendChild(h('div.mod-hero.glass',
      h('div.mod-ic', icon(m.icon)),
      h('div',
        h('h2', m.title),
        h('p', m.desc),
        h('div.row', h('span.badge.blue', icon('clock'), 'Этап ' + m.stage + (st ? ' · ' + st.title : '')), h('span.badge', 'сейчас идёт этап ' + W.CURRENT_STAGE)))));
    page.appendChild(h('div.section-title', 'Что здесь будет'));
    page.appendChild(h('div.grid.g2.stack-m', (m.features || []).map(([ic, t, d]) =>
      h('div.feat.glass', h('div.li-ic', icon(ic)), h('div', h('b', t), h('span', d))))));
    page.appendChild(h('div.section-title', 'Дорожная карта'));
    page.appendChild(h('div.glass.card', h('div.roadmap', W.STAGES.map((s) =>
      h('div.rm' + (s.n < W.CURRENT_STAGE ? '.done' : s.n === W.CURRENT_STAGE ? '.now' : ''),
        h('div.rm-n', s.n < W.CURRENT_STAGE ? '✓' : String(s.n)),
        h('div', h('b', s.title), h('span', s.text)),
        s.n === m.stage ? h('span.badge.blue', 'этот модуль') : s.n === W.CURRENT_STAGE ? h('span.badge.ok', 'в работе') : h('span'))))));
    return { el: page, title: m.title };
  };

  W.views.notFound = function () {
    return { el: h('div.page', h('div.mod-hero.glass', h('div.mod-ic', icon('alert')), h('div', h('h2', 'Нет такой страницы'), h('p', 'Ссылка устарела или в ней опечатка.'), h('div.row', h('a.btn.primary', { href: '#/' }, icon('home'), 'На главную'))))), title: 'Не найдено' };
  };
})();
