// Markdown для заметок: заголовки, списки (и задачи [ ] / [x]), цитаты, код с подсветкой, таблицы, ссылки, картинки,
// [[связи]] между заметками, #теги, ==выделение==. Безопасно: весь текст сначала экранируется, HTML из заметки не исполняется,
// ссылки — только http(s), mailto и свои (#, /api/notes/files/…).
// W.md(text, { exists(title) → bool }) → HTML; у задач data-line — номер строки в исходнике (чтобы отметить галочку).
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const unesc = (s) => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
  /** ссылка безопасна? (на входе — уже экранированный текст) */
  function safeUrl(u, { image = false } = {}) {
    const raw = unesc(u).trim();
    if (/^\/api\/notes\/files\/[a-f0-9]{32}\.(png|jpg|gif|webp)$/.test(raw)) return raw;
    if (!image && /^#[\w\-/%.]*$/.test(raw)) return raw;
    try { const x = new URL(raw); if (/^https?:$/.test(x.protocol) || (!image && x.protocol === 'mailto:')) return x.href; } catch { /* */ }
    return null;
  }
  const slug = (t) => String(t).toLowerCase().replace(/<[^>]+>/g, '').replace(/&[#\w]+;/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

  /* ---------- строка: код, картинки, ссылки, [[связи]], #теги, выделение ---------- */
  function inline(src, o) {
    const keep = [];
    const put = (html) => '\u0000' + (keep.push(html) - 1) + '\u0000';
    // \u0000 — служебный знак для вставок ниже; в самом тексте его быть не должно (иначе чужая вставка попадёт в атрибут)
    let s = esc(String(src).replace(/\u0000/g, ''));
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, c) => put('<code>' + c.trim() + '</code>'));
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, alt, u) => { const url = safeUrl(u, { image: true }); return url ? put('<img src="' + esc(url) + '" alt="' + alt + '" loading="lazy">') : m; });
    s = s.replace(/\[\[([^[\]|#\n]+)(#[^[\]|\n]*)?(?:\|([^[\]\n]*))?\]\]/g, (_, t, hd, alias) => {
      const title = unesc(t).trim();
      const ok = !o.exists || o.exists(title);
      return put('<a class="wl' + (ok ? '' : ' missing') + '" href="#" data-note="' + esc(title) + '"' + (hd ? ' data-head="' + esc(unesc(hd.slice(1))) + '"' : '') + '>' + (alias != null && alias.trim() ? alias.trim() : t.trim() + (hd ? ' › ' + hd.slice(1) : '')) + '</a>');
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, u) => { const url = safeUrl(u); return url ? put('<a href="' + esc(url) + '"' + (url[0] === '#' ? '' : ' target="_blank" rel="noopener noreferrer"') + '>' + text + '</a>') : m; });
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+[^\s<.,;:!?)\]'"])/g, (m, pre, u) => { const url = safeUrl(u); return url ? pre + put('<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + u + '</a>') : m; });
    s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>').replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>').replace(/==(?=\S)([\s\S]*?\S)==/g, '<mark>$1</mark>');
    s = s.replace(/(^|[\s(,;])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu, (m, pre, t) => (/^\d+$/.test(t) ? m : pre + put('<a class="tag" href="#" data-tag="' + esc(t.toLowerCase().replace(/[/-]+$/, '')) + '">#' + t + '</a>')));
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]).replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }

  /* ---------- код с подсветкой (если загружен W.hl из «Кода») ---------- */
  const LANG = { javascript: 'js', node: 'js', jsx: 'js', typescript: 'ts', tsx: 'ts', py: 'python', python3: 'python', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh',
    yml: 'yaml', markdown: 'md', kotlin: 'java', kt: 'java', cpp: 'c', 'c++': 'c', rs: 'rust', golang: 'go', csharp: 'cs', rb: 'ruby', dockerfile: 'docker', htm: 'html' };
  function code(text, lang) {
    lang = (lang || '').toLowerCase();
    const hl = W.hl, name = LANG[lang] || lang;
    if (!hl || !name || !hl.names || !(name in hl.names)) return '<pre><code>' + esc(text) + '</code></pre>';
    let state = null;
    const out = text.split('\n').map((ln) => {
      const r = hl.line(name, ln, state); state = r.state;
      return r.tokens.map(([c, t]) => (c ? '<span class="tk-' + esc(c) + '">' + esc(t) + '</span>' : esc(t))).join('');
    });
    return '<pre data-lang="' + esc(lang) + '"><code>' + out.join('\n') + '</code></pre>';
  }

  /* ---------- блоки ---------- */
  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

  function blocks(lines, base, o) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      // код ``` / ~~~
      let m = /^\s*(```|~~~)\s*([\w+-]*)/.exec(l);
      if (m) {
        const end = lines.findIndex((x, j) => j > i && x.trim().startsWith(m[1]));
        const body = lines.slice(i + 1, end < 0 ? lines.length : end).join('\n');
        out.push(code(body, m[2]));
        i = end < 0 ? lines.length : end + 1; continue;
      }
      if (!l.trim()) { i++; continue; }
      if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l))) {
        const n = m[1].length, html = inline(m[2], o);
        out.push('<h' + n + ' id="' + esc(slug(m[2])) + '">' + html + '</h' + n + '>'); i++; continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
      if (/^\s{0,3}>/.test(l)) {
        const q = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) q.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
        // > [!note] Заголовок — «плашка», как в Obsidian
        const c = /^\[!(\w+)\]\s*(.*)$/.exec(q[0] || '');
        if (c) out.push('<div class="callout" data-kind="' + esc(c[1].toLowerCase()) + '"><div class="callout-t">' + inline(c[2] || c[1], o) + '</div>' + blocks(q.slice(1), -1, o) + '</div>');
        else out.push('<blockquote>' + blocks(q, -1, o) + '</blockquote>');
        continue;
      }
      if (l.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = cells(l), al = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
        const td = (t, k, tag) => '<' + tag + (al[k] ? ' style="text-align:' + al[k] + '"' : '') + '>' + inline(t, o) + '</' + tag + '>';
        let html = '<div class="tbl"><table><thead><tr>' + head.map((t, k) => td(t, k, 'th')).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { html += '<tr>' + cells(lines[i]).map((t, k) => td(t, k, 'td')).join('') + '</tr>'; i++; }
        out.push(html + '</tbody></table></div>'); continue;
      }
      if (LIST.test(l)) { const r = list(lines, i, base, o); out.push(r.html); i = r.next; continue; }
      // абзац: строки подряд, перенос строки — <br>
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~)/.test(lines[i]) && !/^\s{0,3}(#{1,6}\s|>)/.test(lines[i]) && !LIST.test(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) p.push(lines[i++]);
      if (!p.length) { out.push('<p>' + inline(lines[i++], o) + '</p>'); continue; }
      out.push('<p>' + p.map((x) => inline(x.trim(), o)).join('<br>') + '</p>');
    }
    return out.join('');
  }
  /** список с вложенностью по отступу; задачи — с data-line (номер строки в исходнике) */
  function list(lines, i, base, o) {
    const first = LIST.exec(lines[i]);
    const indent = first[1].replace(/\t/g, '    ').length;
    const ordered = /\d/.test(first[2]);
    const start = ordered ? parseInt(first[2], 10) : 1;
    let html = ordered ? '<ol' + (start !== 1 ? ' start="' + start + '"' : '') + '>' : '<ul>';
    while (i < lines.length) {
      const m = LIST.exec(lines[i]);
      if (!m) break;
      const ind = m[1].replace(/\t/g, '    ').length;
      if (ind < indent) break;
      if (ind > indent) { const r = list(lines, i, base, o); html = html.replace(/<\/li>$/, '') + r.html + '</li>'; i = r.next; continue; }
      if (/\d/.test(m[2]) !== ordered) break;
      let text = m[3];
      const line = i;
      i++;
      // продолжение пункта: строки с отступом, не начинающиеся новым пунктом
      while (i < lines.length && lines[i].trim() && !LIST.test(lines[i]) && /^\s{2,}/.test(lines[i])) text += '\n' + lines[i++].trim();
      const t = /^\[([ xX])\]\s+([\s\S]*)$/.exec(text);
      const body = (t ? t[2] : text).split('\n').map((x) => inline(x, o)).join('<br>');
      if (t) {
        const done = t[1] !== ' ';
        html += '<li class="task' + (done ? ' done' : '') + '"><input type="checkbox"' + (done ? ' checked' : '') + (base >= 0 ? ' data-line="' + (base + line) + '"' : ' disabled') + ' aria-label="Задача"><span>' + body + '</span></li>';
      } else html += '<li>' + body + '</li>';
      while (i < lines.length && !lines[i].trim() && i + 1 < lines.length && LIST.test(lines[i + 1]) && LIST.exec(lines[i + 1])[1].length >= indent) i++;
    }
    return { html: html + (ordered ? '</ol>' : '</ul>'), next: i };
  }

  W.md = (text, o = {}) => blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'), 0, o);
  W.md.esc = esc;
  W.md.inline = (t, o = {}) => inline(t, o);
})();
