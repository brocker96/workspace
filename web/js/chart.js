/* Workspace — график-область: оси, сетка, курсор и подсказка (мышь и палец) */
(function () {
  'use strict';
  const W = window.W;
  const { h } = W;
  const NS = 'http://www.w3.org/2000/svg';

  /**
   * W.chart({ times: [ms], lines: [{ values, color, label, fill }], max, yFmt, tFmt, height })
   * values могут содержать null — разрыв линии.
   */
  W.chart = function ({ times, lines, max, min = 0, yFmt = (v) => String(v), tFmt, height = 150, id = Math.random().toString(36).slice(2) }) {
    const n = times.length;
    const el = h('div.chart', { style: { height: height + 'px' } });
    if (n < 2) return h('div.chart-empty', 'Данных пока мало — график появится через пару минут');
    const all = lines.flatMap((l) => l.values).filter((v) => v != null);
    const top = max != null ? max : Math.max(1e-9, ...all) * 1.18;
    const VW = 1000, VH = height;
    const x = (i) => (i / (n - 1)) * VW;
    const y = (v) => VH - ((v - min) / (top - min || 1)) * (VH - 6) - 1;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + VW + ' ' + VH);
    svg.setAttribute('preserveAspectRatio', 'none');
    let html = '<defs>';
    lines.forEach((l, k) => { html += '<linearGradient id="cg' + id + k + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + l.color + '" stop-opacity=".32"/><stop offset="1" stop-color="' + l.color + '" stop-opacity="0"/></linearGradient>'; });
    html += '</defs>';
    for (let g = 1; g <= 3; g++) html += '<line x1="0" x2="' + VW + '" y1="' + (VH * g / 4).toFixed(1) + '" y2="' + (VH * g / 4).toFixed(1) + '" stroke="rgba(140,170,255,.07)" stroke-dasharray="4 6" vector-effect="non-scaling-stroke"/>';
    html += '<line x1="0" x2="' + VW + '" y1="' + VH + '" y2="' + VH + '" stroke="rgba(140,170,255,.12)" vector-effect="non-scaling-stroke"/>';
    lines.forEach((l, k) => {
      // отрезки без null
      const segs = []; let cur = [];
      l.values.forEach((v, i) => { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push([x(i), y(v)]); });
      if (cur.length) segs.push(cur);
      segs.forEach((pts) => {
        const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
        if (l.fill !== false) html += '<path d="' + d + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + VH + ' L' + pts[0][0].toFixed(1) + ' ' + VH + ' Z" fill="url(#cg' + id + k + ')"/>';
        html += '<path d="' + d + '" fill="none" stroke="' + l.color + '" stroke-width="' + (l.width || 1.8) + '" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"' + (l.dash ? ' stroke-dasharray="3 4"' : '') + ' opacity="' + (l.opacity || 1) + '"/>';
      });
    });
    svg.innerHTML = html;
    el.appendChild(svg);
    el.appendChild(h('div.chart-y', h('span', yFmt(top)), h('span', yFmt((top + min) / 2)), h('span', yFmt(min))));
    const tf = tFmt || defaultT(times[0], times[n - 1]);
    const ticks = 5;
    el.appendChild(h('div.chart-x', Array.from({ length: ticks }, (_, i) => h('span', tf(times[Math.round((i / (ticks - 1)) * (n - 1))])))));
    const cur = h('div.chart-cur'), tip = h('div.chart-tip');
    el.append(cur, tip);
    const fullT = (t) => new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    function show(clientX) {
      const r = el.getBoundingClientRect();
      const fx = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      const i = Math.round(fx * (n - 1));
      const px = (i / (n - 1)) * r.width;
      el.classList.add('hover');
      cur.style.left = px + 'px';
      tip.replaceChildren(h('b', fullT(times[i])), ...lines.map((l) => h('div', h('i', { style: { background: l.color } }), (l.label ? l.label + ': ' : '') + (l.values[i] == null ? '—' : yFmt(l.values[i], true)))));
      const tw = tip.offsetWidth;
      tip.style.left = Math.min(r.width - tw, Math.max(0, px - tw / 2)) + 'px';
      tip.style.transform = 'translateY(-100%)';
    }
    const hide = () => el.classList.remove('hover');
    el.addEventListener('pointermove', (e) => show(e.clientX));
    el.addEventListener('pointerdown', (e) => show(e.clientX));
    el.addEventListener('pointerleave', hide);
    el.addEventListener('pointercancel', hide);
    return el;
  };
  function defaultT(a, b) {
    const span = b - a;
    if (span <= 36 * 3600e3) return (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    return (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  }
})();
