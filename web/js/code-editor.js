/* Workspace — редактор кода без зависимостей.
 * Прозрачная textarea поверх подсвеченных строк: ввод, выделение, IME, буфер обмена и отмена (Ctrl+Z) — родные,
 * правки идут через execCommand('insertText'), поэтому история отмены не теряется. Рисуются только видимые строки.
 *   const ed = new W.CodeEditor(el, { text, lang, onChange, onSave, onCursor });  ed.value, ed.setValue(), ed.goTo(line, col) */
(function () {
  'use strict';
  const W = window.W;
  const { h, icon } = W;
  const LH = 20;          // высота строки, px
  const PAD = 8;          // отступ сверху/снизу
  const OVER = 30;        // строк про запас выше и ниже экрана
  const esc = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
  const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
  const CLOSE = new Set([')', ']', '}']);
  const isWord = (c) => !!c && /[\p{L}\p{N}_$]/u.test(c);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);

  class CodeEditor {
    constructor(root, opts = {}) {
      this.opts = opts;
      this.lang = opts.lang || 'text';
      this.tab = 4;
      this.readOnly = !!opts.readOnly;
      this.lines = [''];
      this.starts = [0];
      this.states = [null];       // состояние подсветки на начало строки i
      this.valid = 0;             // states[0..valid] достоверны
      this.cache = new Map();     // строка → html (с учётом состояния)
      this.cw = 7.8;
      this.find = { q: '', cs: false, re: false, word: false, list: [], cur: -1 };
      this.marks = [];            // подсветка совпадений/скобок: {line, col, len, cls}
      this.flash = null;
      this.diags = [];            // ошибки и предупреждения: {line, col, endLine, endCol, severity, message}
      this.diagLines = new Map(); // строка → худшая серьёзность

      this.el = h('div.ce', { tabindex: '-1' });
      this.scroller = h('div.ce-scroll');
      this.sizer = h('div.ce-sizer');
      this.gutter = h('div.ce-gutter');
      this.gutterIn = h('div.ce-gutter-in');
      this.gutter.append(this.gutterIn);
      this.area = h('div.ce-area');
      this.curLine = h('div.ce-curline');
      this.markLayer = h('div.ce-marks');
      this.view = h('div.ce-lines', { 'aria-hidden': 'true' });
      this.ta = h('textarea.ce-input', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', wrap: 'off', 'aria-label': opts.label || 'Код', 'aria-multiline': 'true' });
      this.ta.readOnly = this.readOnly;
      this.measure = h('span.ce-measure', 'x'.repeat(100));
      this.area.append(this.curLine, this.markLayer, this.view, this.ta, this.measure);
      this.sizer.append(this.gutter, this.area);
      this.scroller.append(this.sizer);
      this.pop = h('div.ce-pop', { hidden: true, role: 'listbox' });
      this.el.append(this.scroller, this.pop);
      root.append(this.el);

      this.ta.addEventListener('input', () => this.onInput());
      this.ta.addEventListener('keydown', (e) => this.onKey(e));
      this.ta.addEventListener('scroll', () => { this.ta.scrollTop = 0; this.ta.scrollLeft = 0; });
      this.ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== this.ta) this.hidePop(); }, 150));
      this.scroller.addEventListener('scroll', () => this.schedule());
      this.gutter.addEventListener('mousedown', (e) => { e.preventDefault(); const ln = this.lineAtY(e.clientY); this.ta.focus(); this.select(this.starts[ln], ln + 1 < this.lines.length ? this.starts[ln + 1] : this.ta.value.length); });
      this.ta.addEventListener('click', (e) => { if ((mac ? e.metaKey : e.ctrlKey) && this.opts.onDefinition) { e.preventDefault(); this.opts.onDefinition(this.ta.selectionStart); } });
      this.ta.addEventListener('mousemove', (e) => { if (!this.diags.length) { if (this.ta.title) this.ta.title = ''; return; } const d = this.diagAt(e); const t = d ? d.message : ''; if (this.ta.title !== t) this.ta.title = t; });
      this.onSel = () => { if (document.activeElement === this.ta) this.cursorMoved(); };
      document.addEventListener('selectionchange', this.onSel);
      this.ro = new ResizeObserver(() => { this.measureChar(); this.schedule(); });
      this.ro.observe(this.scroller);
      this.setValue(opts.text || '');
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { this.measureChar(); this.layout(); this.schedule(); });
    }

    /* ---------- текст и модель ---------- */
    get value() { return this.ta.value; }
    setValue(text, keepUndo) {
      text = String(text).replace(/\r\n?/g, '\n');
      if (keepUndo) { this.select(0, this.ta.value.length); this.insert(text); }
      else { this.ta.value = text; this.rebuild(0); }
      this.select(0, 0);
      this.scroller.scrollTop = 0; this.scroller.scrollLeft = 0;
    }
    setLang(lang) { this.lang = lang; this.cache.clear(); this.valid = 0; this.wordsCache = null; this.schedule(); }
    rebuild(from) {
      const old = this.lines;
      const nl = this.ta.value.split('\n');
      // первая отличающаяся строка — с неё пересчитываем подсветку
      let i = 0;
      const lim = Math.min(old.length, nl.length);
      if (from == null) { while (i < lim && old[i] === nl[i]) i++; } else i = from;
      this.lines = nl;
      const st = new Array(nl.length);
      let off = 0;
      for (let k = 0; k < nl.length; k++) { st[k] = off; off += nl[k].length + 1; }
      this.starts = st;
      this.states.length = Math.min(this.states.length, nl.length);
      this.valid = Math.min(this.valid, i);
      let mx = 0;
      for (const l of nl) if (l.length > mx) mx = l.length;
      this.maxLen = mx;
      this.wordsCache = null;
      this.layout();
    }
    layout() {
      const n = this.lines.length;
      const digits = Math.max(2, String(n).length);
      this.gutter.style.width = (digits * this.cw + 22) + 'px';
      const hgt = n * LH + PAD * 2;
      const wid = Math.ceil((this.maxLen + 4) * this.cw * 1.15) + 40;
      this.area.style.height = hgt + 'px';
      this.area.style.minWidth = wid + 'px';
      this.ta.style.height = hgt + 'px';
      this.ta.style.width = '100%';
      this.gutter.style.height = hgt + 'px';
    }
    measureChar() {
      const w = this.measure.getBoundingClientRect().width / 100;
      if (w && Math.abs(w - this.cw) > 0.01) { this.cw = w; this.layout(); }
    }
    stateAt(line) {
      while (this.valid < line) {
        const i = this.valid;
        const r = W.hl.line(this.lang, this.lines[i], this.states[i] || null);
        this.states[i + 1] = r.state;
        this.valid++;
      }
      return this.states[line] || null;
    }
    lineHtml(i) {
      const text = this.lines[i];
      const state = this.stateAt(i);
      const key = this.lang + '\u0001' + (state ? JSON.stringify(state) : '') + '\u0001' + text;
      let v = this.cache.get(key);
      if (v == null) {
        const { tokens } = W.hl.line(this.lang, text, state);
        v = tokens.map(([c, t]) => (c ? '<span class="tk-' + c + '">' + esc(t) + '</span>' : esc(t))).join('') || '​';
        if (this.cache.size > 5000) this.cache.clear();
        this.cache.set(key, v);
      }
      return v;
    }

    /* ---------- отрисовка ---------- */
    schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
    render() {
      const top = this.scroller.scrollTop, hgt = this.scroller.clientHeight || 600;
      const n = this.lines.length;
      const first = Math.max(0, Math.floor((top - PAD) / LH) - OVER);
      const last = Math.min(n - 1, Math.ceil((top + hgt - PAD) / LH) + OVER);
      let html = '', gut = '';
      const cur = this.cursorLine();
      for (let i = first; i <= last; i++) {
        html += '<div>' + this.lineHtml(i) + '</div>';
        const dg = this.diagLines.get(i);
        gut += '<div class="' + (i === cur ? 'on' : '') + (dg ? (dg === 1 ? ' err' : ' warn') : '') + '">' + (i + 1) + '</div>';
      }
      const y = PAD + first * LH;
      this.view.style.transform = 'translateY(' + y + 'px)';
      this.view.innerHTML = html;
      this.gutterIn.style.transform = 'translateY(' + y + 'px)';
      this.gutterIn.innerHTML = gut;
      this.curLine.style.transform = 'translateY(' + (PAD + cur * LH) + 'px)';
      this.renderMarks(first, last);
      this.rendered = [first, last];
    }
    /** визуальная колонка с учётом табуляции */
    vcol(line, col) { const t = this.lines[line] || ''; let v = 0; for (let i = 0; i < col && i < t.length; i++) v = t[i] === '\t' ? v + this.tab - (v % this.tab) : v + 1; return v; }
    renderMarks(first, last) {
      let html = '';
      const add = (m) => {
        if (m.line < first || m.line > last) return;
        const x = this.vcol(m.line, m.col) * this.cw, w = Math.max(2, (this.vcol(m.line, m.col + m.len) - this.vcol(m.line, m.col)) * this.cw);
        html += '<i class="' + m.cls + '" style="transform:translate(' + (x + 10) + 'px,' + (PAD + m.line * LH) + 'px);width:' + w + 'px"></i>';
      };
      const f = this.find;
      if (f.list.length) {
        // совпадения поиска — только в видимом диапазоне (бинарный поиск по смещению)
        const a = this.starts[first], b = last + 1 < this.lines.length ? this.starts[last + 1] : Infinity;
        let lo = 0, hi = f.list.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (f.list[mid][0] < a) lo = mid + 1; else hi = mid; }
        for (let k = lo; k < f.list.length && f.list[k][0] < b; k++) {
          const [s, len] = f.list[k];
          const ln = this.lineOf(s);
          add({ line: ln, col: s - this.starts[ln], len: Math.min(len, this.lines[ln].length - (s - this.starts[ln])) || 1, cls: k === f.cur ? 'm-find cur' : 'm-find' });
        }
      }
      for (const d of this.diags) {
        if (d.endLine < first || d.line > last) continue;
        for (let ln = Math.max(d.line, first); ln <= Math.min(d.endLine, last); ln++) {
          const c0 = ln === d.line ? d.col : 0, c1 = ln === d.endLine ? d.endCol : (this.lines[ln] || '').length;
          add({ line: ln, col: c0, len: Math.max(1, c1 - c0), cls: d.severity === 1 ? 'm-err' : d.severity === 2 ? 'm-warn' : 'm-info' });
        }
      }
      for (const m of this.marks) add(m);
      if (this.flash) add(this.flash);
      this.markLayer.innerHTML = html;
    }

    /* ---------- позиция ---------- */
    lineOf(off) { const s = this.starts; let lo = 0, hi = s.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid] <= off) lo = mid; else hi = mid - 1; } return lo; }
    cursorLine() { return this.lineOf(this.ta.selectionEnd); }
    pos(off) { const l = this.lineOf(off); return { line: l, col: off - this.starts[l] }; }
    offset(line, col) { line = Math.max(0, Math.min(this.lines.length - 1, line)); return this.starts[line] + Math.max(0, Math.min(this.lines[line].length, col || 0)); }
    lineAtY(clientY) { const r = this.area.getBoundingClientRect(); return Math.max(0, Math.min(this.lines.length - 1, Math.floor((clientY - r.top - PAD) / LH))); }
    select(a, b = a) { this.ta.setSelectionRange(Math.min(a, b), Math.max(a, b), a > b ? 'backward' : 'forward'); this.cursorMoved(); }
    /** показать курсор: прокрутка так, чтобы строка и колонка были видны */
    reveal(off = this.ta.selectionEnd, center) {
      const p = this.pos(off);
      const y = PAD + p.line * LH, x = this.vcol(p.line, p.col) * this.cw + this.gutter.offsetWidth + 10;
      const sc = this.scroller, H = sc.clientHeight, Wd = sc.clientWidth;
      if (center && (y < sc.scrollTop || y + LH > sc.scrollTop + H)) sc.scrollTop = y - H / 2 + LH;
      else if (y < sc.scrollTop + 4) sc.scrollTop = y - 4;
      else if (y + LH > sc.scrollTop + H - 4) sc.scrollTop = y + LH - H + 4;
      const gw = this.gutter.offsetWidth;
      if (x < sc.scrollLeft + gw + 20) sc.scrollLeft = Math.max(0, x - gw - 40);
      else if (x > sc.scrollLeft + Wd - 30) sc.scrollLeft = x - Wd + 60;
    }
    goTo(line, col = 0, len = 0) {
      const a = this.offset(line - 1, col);
      this.ta.focus({ preventScroll: true });
      this.select(a, a + len);
      this.reveal(a, true);
      this.flash = { line: line - 1, col, len: Math.max(1, len || this.lines[line - 1]?.length || 1), cls: 'm-flash' };
      clearTimeout(this.flashT); this.flashT = setTimeout(() => { this.flash = null; this.schedule(); }, 1200);
      this.schedule();
    }
    cursorMoved() {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      const p = this.pos(e);
      if (this.lastCur !== s + ':' + e) {
        this.lastCur = s + ':' + e;
        this.matchBrackets();
        this.schedule();
        if (this.opts.onCursor) this.opts.onCursor({ line: p.line + 1, col: p.col + 1, sel: Math.abs(e - s), lines: this.lines.length });
      }
    }
    matchBrackets() {
      this.marks = [];
      const t = this.ta.value, i = this.ta.selectionEnd;
      if (this.ta.selectionStart !== i || t.length > 3e6) return;
      const O = '([{', C = ')]}';
      let at = -1;
      if (O.includes(t[i]) || C.includes(t[i])) at = i; else if (O.includes(t[i - 1]) || C.includes(t[i - 1])) at = i - 1;
      if (at < 0) return;
      const ch = t[at], open = O.includes(ch), pair = open ? C[O.indexOf(ch)] : O[C.indexOf(ch)];
      let depth = 0, j = at, steps = 0;
      while (j >= 0 && j < t.length && steps++ < 200000) {
        if (t[j] === ch) depth++; else if (t[j] === pair && --depth === 0) break;
        j += open ? 1 : -1;
      }
      if (depth !== 0 || j < 0 || j >= t.length) return;
      for (const k of [at, j]) { const p = this.pos(k); this.marks.push({ line: p.line, col: p.col, len: 1, cls: 'm-br' }); }
    }

    /* ---------- правка ---------- */
    insert(text, a = this.ta.selectionStart, b = this.ta.selectionEnd) {
      if (this.readOnly) return;
      if (document.activeElement !== this.ta) this.ta.focus({ preventScroll: true });
      this.ta.setSelectionRange(a, b);
      // родная вставка — попадает в историю отмены
      let ok = false;
      try { ok = text ? document.execCommand('insertText', false, text) : (a === b || document.execCommand('delete')); } catch { ok = false; }
      if (!ok) { this.ta.setRangeText(text, a, b, 'end'); this.onInput(); }
    }
    onInput() {
      this.rebuild();
      this.find.list.length && this.runFind(true);
      this.schedule();
      this.reveal();
      this.cursorMoved();
      if (this.opts.onChange) this.opts.onChange();
      this.suggestSoon();
    }
    indentUnit() { const c = W.hl.conf(this.lang); return c.tabs ? '\t' : ' '.repeat(c.indent || 2); }
    lineRange() {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      const l1 = this.lineOf(s);
      let l2 = this.lineOf(e);
      if (l2 > l1 && e === this.starts[l2]) l2--;
      return [l1, l2];
    }
    /** заменить строки l1..l2 новыми и выделить диапазон */
    replaceLines(l1, l2, newLines, selA, selB) {
      const a = this.starts[l1], b = this.starts[l2] + this.lines[l2].length;
      this.insert(newLines.join('\n'), a, b);
      if (selA != null) this.select(selA, selB);
    }
    indent(dir) {
      const [l1, l2] = this.lineRange();
      const unit = this.indentUnit();
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      const out = [];
      let dS = 0, dE = 0;
      for (let i = l1; i <= l2; i++) {
        const t = this.lines[i];
        if (dir > 0) { const add = t.length || l1 === l2 ? unit : ''; out.push(add + t); if (i === l1) dS = add.length; dE += add.length; }
        else {
          const m = /^(\t| {1,8})/.exec(t);
          let cut = 0;
          if (m) cut = m[1] === '\t' ? 1 : Math.min(m[1].length, unit === '\t' ? 4 : unit.length);
          out.push(t.slice(cut)); if (i === l1) dS = -Math.min(cut, s - this.starts[l1]); dE -= cut;
        }
      }
      this.replaceLines(l1, l2, out, Math.max(this.starts[l1], s + dS), e + dE);
    }
    toggleComment() {
      const c = W.hl.comment(this.lang);
      if (!c) return;
      const [l1, l2] = this.lineRange();
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      const ls = this.lines.slice(l1, l2 + 1);
      if (c.line) {
        const tok = c.line;
        const filled = ls.filter((t) => t.trim());
        const all = filled.length && filled.every((t) => t.trimStart().startsWith(tok));
        const ind = Math.min(...filled.map((t) => /^\s*/.exec(t)[0].length), 1e9);
        let d1 = 0, dAll = 0;
        const out = ls.map((t, k) => {
          if (!t.trim()) return t;
          if (all) { const i = t.indexOf(tok); const cut = tok.length + (t[i + tok.length] === ' ' ? 1 : 0); if (k === 0) d1 = -cut; dAll -= cut; return t.slice(0, i) + t.slice(i + cut); }
          if (k === 0) d1 = tok.length + 1; dAll += tok.length + 1;
          return t.slice(0, ind) + tok + ' ' + t.slice(ind);
        });
        this.replaceLines(l1, l2, out, Math.max(this.starts[l1], s + d1), Math.max(this.starts[l1], e + dAll));
      } else {
        const [o, cl] = c.block;
        const first = ls[0], last = ls[ls.length - 1];
        if (first.trimStart().startsWith(o) && last.trimEnd().endsWith(cl)) {
          const out = ls.slice();
          out[0] = first.replace(o + ' ', '').replace(o, '');
          const li = out.length - 1;
          out[li] = out[li].replace(new RegExp('\\s?' + cl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'), '');
          this.replaceLines(l1, l2, out);
        } else {
          const out = ls.slice();
          const ind = /^\s*/.exec(first)[0];
          out[0] = ind + o + ' ' + first.slice(ind.length);
          out[out.length - 1] = out[out.length - 1] + ' ' + cl;
          this.replaceLines(l1, l2, out);
        }
      }
    }
    moveLines(dir) {
      const [l1, l2] = this.lineRange();
      if ((dir < 0 && l1 === 0) || (dir > 0 && l2 >= this.lines.length - 1)) return;
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      if (dir < 0) {
        const above = this.lines[l1 - 1];
        const out = [...this.lines.slice(l1, l2 + 1), above];
        const d = -(above.length + 1);
        this.replaceLines(l1 - 1, l2, out, s + d, e + d);
      } else {
        const below = this.lines[l2 + 1];
        const out = [below, ...this.lines.slice(l1, l2 + 1)];
        const d = below.length + 1;
        this.replaceLines(l1, l2 + 1, out, s + d, e + d);
      }
      this.reveal();
    }
    duplicate() {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd;
      if (s !== e) { const t = this.ta.value.slice(s, e); this.insert(t, e, e); this.select(e, e + t.length); return; }
      const [l1, l2] = this.lineRange();
      const block = this.lines.slice(l1, l2 + 1);
      const d = block.join('\n').length + 1;
      this.replaceLines(l1, l2, [...block, ...block], s + d, e + d);
    }
    deleteLines() {
      const [l1, l2] = this.lineRange();
      const a = this.starts[l1];
      let b = l2 + 1 < this.lines.length ? this.starts[l2 + 1] : this.ta.value.length;
      let a2 = a;
      if (l2 + 1 >= this.lines.length && l1 > 0) a2 = a - 1;
      this.insert('', a2, b);
      this.select(Math.min(a2 === a ? a : this.starts[this.lineOf(a2)], this.ta.value.length));
    }
    newline() {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd, t = this.ta.value;
      const ln = this.lineOf(s);
      const lineText = this.lines[ln];
      const before = t.slice(this.starts[ln], s);
      let ind = /^[ \t]*/.exec(lineText)[0];
      if (ind.length > before.length) ind = ind.slice(0, before.length);
      const unit = this.indentUnit();
      const prev = before.trimEnd().slice(-1), next = t[e];
      const conf = W.hl.conf(this.lang);
      let extra = '';
      if ('{[('.includes(prev) && prev) extra = unit;
      else if (conf.colonIndent && prev === ':') extra = unit;
      else if (this.lang === 'ruby' || this.lang === 'lua') { if (/\b(do|then|def\s.*|function.*|class\s.*|module\s.*)\s*$/.test(before) || /^\s*(if|unless|while|for|begin|else|elsif)\b/.test(before)) extra = unit; }
      else if (this.lang === 'sh' && /\b(then|do|else)\s*$/.test(before)) extra = unit;
      else if ((this.lang === 'html' || this.lang === 'xml') && /<([\w-]+)[^>]*>$/.test(before) && !/^<(br|hr|img|input|meta|link)\b/i.test(/<([\w-]+)[^>]*>$/.exec(before)[0])) extra = unit;
      if (extra && PAIRS[prev] && next === PAIRS[prev]) {
        this.insert('\n' + ind + extra + '\n' + ind, s, e);
        this.select(s + 1 + ind.length + extra.length);
      } else if ((this.lang === 'html' || this.lang === 'xml') && extra && t.startsWith('</', e)) {
        this.insert('\n' + ind + extra + '\n' + ind, s, e);
        this.select(s + 1 + ind.length + extra.length);
      } else this.insert('\n' + ind + extra, s, e);
    }
    backspace() {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd, t = this.ta.value;
      if (s !== e || s === 0) return false;
      // удалить пару скобок/кавычек целиком
      if (PAIRS[t[s - 1]] && t[s] === PAIRS[t[s - 1]]) { this.insert('', s - 1, s + 1); return true; }
      // в отступе из пробелов — удаляем до предыдущей позиции табуляции
      const ln = this.lineOf(s), before = t.slice(this.starts[ln], s);
      const unit = this.indentUnit();
      if (unit !== '\t' && before.length && /^ +$/.test(before)) {
        const n = before.length % unit.length || unit.length;
        this.insert('', s - n, s); return true;
      }
      return false;
    }
    typedChar(ch) {
      const s = this.ta.selectionStart, e = this.ta.selectionEnd, t = this.ta.value;
      // перескочить закрывающую, если она уже стоит
      if ((CLOSE.has(ch) || ch === '"' || ch === "'" || ch === '`') && s === e && t[s] === ch && (CLOSE.has(ch) || this.autoPaired === s)) { this.select(s + 1); return true; }
      if (!PAIRS[ch]) {
        // закрывающая скобка на пустой строке — убрать лишний отступ
        if (CLOSE.has(ch) && s === e) {
          const ln = this.lineOf(s), before = t.slice(this.starts[ln], s);
          if (/^\s+$/.test(before) && ln > 0) {
            const unit = this.indentUnit();
            if (before.endsWith(unit)) { this.insert(before.slice(0, -unit.length) + ch, this.starts[ln], s); return true; }
          }
        }
        return false;
      }
      if (s !== e) { const sel = t.slice(s, e); this.insert(ch + sel + PAIRS[ch], s, e); this.select(s + 1, e + 1); return true; }
      const next = t[s] || '', prev = t[s - 1] || '';
      const quote = ch === '"' || ch === "'" || ch === '`';
      if (quote && (isWord(prev) || prev === ch)) return false;
      if (ch === "'" && (this.lang === 'rust' || this.lang === 'md' || this.lang === 'text')) return false;
      if (next && !/[\s)\]},;:]/.test(next)) return false;
      this.insert(ch + PAIRS[ch], s, e);
      this.select(s + 1);
      this.autoPaired = s + 1;
      return true;
    }
    smartHome(shift) {
      const e = this.ta.selectionEnd, s = this.ta.selectionStart;
      const ln = this.lineOf(this.ta.selectionDirection === 'backward' ? s : e);
      const ind = /^[ \t]*/.exec(this.lines[ln])[0].length;
      const cur = (this.ta.selectionDirection === 'backward' ? s : e) - this.starts[ln];
      const to = this.starts[ln] + (cur === ind ? 0 : ind);
      if (shift) { const anchor = this.ta.selectionDirection === 'backward' ? e : s; this.select(anchor, to); } else this.select(to);
    }

    /* ---------- клавиши ---------- */
    onKey(e) {
      const mod = mac ? e.metaKey : e.ctrlKey;
      const k = e.key;
      if (!this.pop.hidden && this.popKey(e)) return;
      const done = () => { e.preventDefault(); e.stopPropagation(); };
      if (mod && !e.altKey && (k === 's' || k === 'S' || k === 'ы' || k === 'Ы')) { done(); if (this.opts.onSave) this.opts.onSave(); return; }
      if (mod && (k === 'f' || k === 'а') && !e.shiftKey) { done(); this.openFind(false); return; }
      if (mod && (k === 'h' || k === 'р')) { done(); this.openFind(true); return; }
      if (mod && (k === 'g' || k === 'п')) { done(); this.askLine(); return; }
      if (k === 'F3' || (mod && k === 'Enter' && this.findBar)) { done(); this.findStep(e.shiftKey ? -1 : 1); return; }
      if (k === 'Escape' && this.findBar) { done(); this.closeFind(); return; }
      if (this.readOnly) return;
      if (k === 'Tab' && !mod && !e.altKey) {
        done();
        const s = this.ta.selectionStart, en = this.ta.selectionEnd;
        if (e.shiftKey || this.lineOf(s) !== this.lineOf(en)) this.indent(e.shiftKey ? -1 : 1);
        else this.insert(this.indentUnit() === '\t' ? '\t' : ' '.repeat(this.indentUnit().length - (this.vcol(this.lineOf(s), s - this.starts[this.lineOf(s)]) % this.indentUnit().length)));
        return;
      }
      if (k === 'Enter' && !mod && !e.altKey && !e.isComposing) { done(); this.newline(); return; }
      if (k === 'Backspace' && !mod && !e.altKey && this.backspace()) { done(); return; }
      if (mod && (k === '/' || e.code === 'Slash')) { done(); this.toggleComment(); return; }
      if (e.altKey && !mod && (k === 'ArrowUp' || k === 'ArrowDown')) { done(); if (e.shiftKey) this.duplicate(); else this.moveLines(k === 'ArrowUp' ? -1 : 1); return; }
      if (mod && e.shiftKey && (k === 'D' || k === 'd' || e.code === 'KeyD')) { done(); this.duplicate(); return; }
      if (mod && e.shiftKey && (k === 'K' || k === 'k' || e.code === 'KeyK')) { done(); this.deleteLines(); return; }
      if (mod && (k === ']' || k === '[')) { done(); this.indent(k === ']' ? 1 : -1); return; }
      if (mod && k === ' ') { done(); this.suggest(true); return; }
      if (k === 'F12' && this.opts.onDefinition) { done(); this.opts.onDefinition(this.ta.selectionStart); return; }
      if (e.shiftKey && e.altKey && (e.code === 'KeyF') && this.opts.onFormat) { done(); this.opts.onFormat(); return; }
      if (k === 'F8' && this.diags.length) { done(); this.nextDiag(e.shiftKey ? -1 : 1); return; }
      if (k === 'Home' && !mod) { done(); this.smartHome(e.shiftKey); return; }
      if (k.length === 1 && !mod && !e.altKey && !e.isComposing && this.typedChar(k)) { done(); }
    }

    /* ---------- подсказки ---------- */
    words() {
      if (this.wordsCache) return this.wordsCache;
      const set = new Set(W.hl.words(this.lang));
      const t = this.ta.value.length > 1.5e6 ? this.ta.value.slice(0, 1.5e6) : this.ta.value;
      for (const m of t.matchAll(/[\p{L}_$][\p{L}\p{N}_$]{2,40}/gu)) set.add(m[0]);
      return (this.wordsCache = [...set]);
    }
    suggestSoon() { clearTimeout(this.sugT); this.sugT = setTimeout(() => this.suggest(false), this.opts.complete ? 120 : 60); }
    async suggest(force) {
      const s = this.ta.selectionStart;
      if (s !== this.ta.selectionEnd || document.activeElement !== this.ta) return this.hidePop();
      const t = this.ta.value;
      let a = s; while (a > 0 && isWord(t[a - 1])) a--;
      const pre = t.slice(a, s);
      const afterDot = t[a - 1] === '.' && /[\w)\]>]/.test(t[a - 2] || '');
      if (isWord(t[s]) || /^\d/.test(pre)) return this.hidePop();
      let list = null;
      // подсказки языкового сервера (если подключён): после точки и по мере набора
      if (this.opts.complete && (force || afterDot || pre.length >= 2)) {
        const seq = (this.sugSeq = (this.sugSeq || 0) + 1);
        let items = null;
        try { items = await this.opts.complete(s, force); } catch { items = null; }
        if (seq !== this.sugSeq || this.ta.selectionStart !== this.ta.selectionEnd || document.activeElement !== this.ta) return;
        if (items) {
          const s2 = this.ta.selectionStart;
          let a2 = s2; while (a2 > 0 && isWord(this.ta.value[a2 - 1])) a2--;
          if (a2 !== a) return; // курсор ушёл в другое слово — устарело
          const p2 = this.ta.value.slice(a2, s2).toLowerCase();
          list = items.filter((x) => (x.filter || x.label).toLowerCase().startsWith(p2))
            .concat(p2.length >= 2 ? items.filter((x) => !(x.filter || x.label).toLowerCase().startsWith(p2) && (x.filter || x.label).toLowerCase().includes(p2)) : [])
            .slice(0, 60);
          if (!list.length) return this.hidePop();
          return this.showPop(list, a2, s2, p2.length);
        }
      }
      if (!force && pre.length < 2) return this.hidePop();
      const lp = pre.toLowerCase();
      const cands = this.words().filter((w) => w !== pre && w.toLowerCase().startsWith(lp));
      const extra = pre.length >= 3 ? this.words().filter((w) => !w.toLowerCase().startsWith(lp) && w.toLowerCase().includes(lp)) : [];
      const kw = new Set(W.hl.words(this.lang));
      list = [...cands.sort((x, y) => x.length - y.length || x.localeCompare(y)), ...extra].slice(0, 9).map((w) => ({ label: w, kind: kw.has(w) ? 'K' : 'ab' }));
      if (!list.length) return this.hidePop();
      this.showPop(list, a, s, pre.length);
    }
    /** список подсказок: {label, insert?, kind, detail?} */
    showPop(list, from, to, plen) {
      this.sug = { list, i: 0, from, to };
      this.pop.replaceChildren(...list.map((w, i) => h('div.ce-opt' + (i === 0 ? '.on' : ''), { role: 'option', title: w.doc || '', onmousedown: (ev) => { ev.preventDefault(); this.sug.i = i; this.accept(); } },
        h('span.ce-opt-k.k-' + String(w.kind || 'ab').replace(/\W/g, ''), w.kind || 'ab'), h('span.ce-opt-l', h('b', w.label.slice(0, plen)), w.label.slice(plen)), w.detail ? h('span.ce-opt-d', w.detail) : null)));
      const p = this.pos(from);
      const r = this.area.getBoundingClientRect(), er = this.el.getBoundingClientRect();
      let x = r.left - er.left + 10 + this.vcol(p.line, p.col) * this.cw;
      let y = r.top - er.top + PAD + (p.line + 1) * LH + 2;
      this.pop.hidden = false;
      const pw = this.pop.offsetWidth, ph = this.pop.offsetHeight;
      if (x + pw > er.width - 6) x = Math.max(6, er.width - pw - 6);
      if (y + ph > er.height - 6) y = y - ph - LH - 4;
      this.pop.style.transform = 'translate(' + x + 'px,' + y + 'px)';
    }
    hidePop() { this.pop.hidden = true; this.sug = null; }
    popKey(e) {
      const sg = this.sug;
      if (!sg) return false;
      const move = (d) => { sg.i = (sg.i + d + sg.list.length) % sg.list.length; [...this.pop.children].forEach((c, i) => c.classList.toggle('on', i === sg.i)); this.pop.children[sg.i].scrollIntoView({ block: 'nearest' }); };
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return true; }
      if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return true; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this.accept(); return true; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.hidePop(); return true; }
      return false;
    }
    accept() {
      const sg = this.sug;
      if (!sg) return;
      this.hidePop();
      const it = sg.list[sg.i];
      let end = this.ta.selectionStart;
      // дописываем и хвост слова справа, если подсказка его заменяет
      if (it.insert != null) { while (end < this.ta.value.length && isWord(this.ta.value[end])) end++; }
      this.insert(it.insert != null ? it.insert : it.label, sg.from, it.insert != null ? end : this.ta.selectionStart);
      if (it.after) it.after(this);
      clearTimeout(this.sugT);
    }

    /* ---------- поиск и замена ---------- */
    openFind(replace) {
      if (!this.findBar) {
        const q = h('input.input.sm.ce-fq', { placeholder: 'Найти', spellcheck: 'false', autocapitalize: 'off' });
        const r = h('input.input.sm.ce-fr', { placeholder: 'Заменить на', spellcheck: 'false', autocapitalize: 'off' });
        const cnt = h('span.ce-fcnt');
        const tog = (key, label, title) => { const b = h('button.ce-ftog', { type: 'button', title, 'aria-pressed': 'false', onclick: () => { this.find[key] = !this.find[key]; b.setAttribute('aria-pressed', this.find[key]); this.runFind(); } }, label); return b; };
        const btn = (ic, title, fn) => h('button.icon-btn.sm', { type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic));
        const repRow = h('div.ce-frow', r, h('button.btn.sm', { type: 'button', onclick: () => this.replaceOne() }, 'Заменить'), h('button.btn.sm', { type: 'button', onclick: () => this.replaceAll() }, 'Все'));
        this.findBar = h('div.ce-find',
          h('div.ce-frow', q, tog('cs', 'Aa', 'С учётом регистра'), tog('word', 'ab', 'Слово целиком'), tog('re', '.*', 'Регулярное выражение'), cnt,
            btn('up', 'Предыдущее (Shift+Enter)', () => this.findStep(-1)), btn('down', 'Следующее (Enter)', () => this.findStep(1)), btn('x', 'Закрыть (Esc)', () => this.closeFind())),
          repRow);
        Object.assign(this.findBar, { q, r, cnt, repRow });
        q.addEventListener('input', () => { this.find.q = q.value; this.runFind(); this.findStep(0); });
        q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.findStep(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeFind(); } });
        r.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (mac ? e.metaKey : e.ctrlKey) this.replaceAll(); else this.replaceOne(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeFind(); } });
        // Ctrl+F / Ctrl+H, пока фокус в самой панели поиска
        this.findBar.addEventListener('keydown', (e) => {
          const mod = mac ? e.metaKey : e.ctrlKey;
          if (mod && (e.key === 'h' || e.key === 'р')) { e.preventDefault(); this.openFind(true); }
          else if (mod && (e.key === 'f' || e.key === 'а')) { e.preventDefault(); this.openFind(false); }
        });
        this.el.append(this.findBar);
      }
      this.findBar.hidden = false;
      this.findBar.repRow.hidden = !replace || this.readOnly;
      const sel = this.ta.value.slice(this.ta.selectionStart, this.ta.selectionEnd);
      if (sel && !sel.includes('\n') && sel.length < 200) { this.findBar.q.value = sel; this.find.q = sel; }
      this.findBar.q.focus(); this.findBar.q.select();
      this.runFind();
    }
    closeFind() { if (this.findBar) this.findBar.hidden = true; this.find.list = []; this.find.cur = -1; this.schedule(); this.ta.focus({ preventScroll: true }); }
    findRe() {
      const f = this.find;
      if (!f.q) return null;
      try {
        const body = f.re ? f.q : f.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(f.word ? '\\b(?:' + body + ')\\b' : body, 'g' + (f.cs ? '' : 'i') + 'mu');
      } catch { return null; }
    }
    runFind(keep) {
      const f = this.find;
      f.list = [];
      const re = this.findRe();
      if (this.findBar) this.findBar.q.classList.toggle('bad', !!f.q && !re);
      if (re) {
        const t = this.ta.value;
        let m;
        while ((m = re.exec(t)) && f.list.length < 20000) { if (!m[0].length) { re.lastIndex++; continue; } f.list.push([m.index, m[0].length]); }
      }
      if (!keep) f.cur = -1;
      if (f.cur >= f.list.length) f.cur = f.list.length - 1;
      this.paintCount();
      this.schedule();
    }
    paintCount() { if (this.findBar) { const f = this.find; this.findBar.cnt.textContent = f.q ? (f.list.length ? (f.cur >= 0 ? f.cur + 1 : '?') + ' из ' + f.list.length + (f.list.length >= 20000 ? '+' : '') : 'нет') : ''; } }
    findStep(d) {
      const f = this.find;
      if (!f.list.length) { this.paintCount(); return; }
      const at = this.ta.selectionStart;
      if (f.cur < 0 || d === 0) {
        let k = f.list.findIndex(([s]) => s >= (d === 0 ? at : at + 1));
        if (d < 0) { k = -1; for (let i = f.list.length - 1; i >= 0; i--) if (f.list[i][0] < at) { k = i; break; } }
        f.cur = k < 0 ? (d < 0 ? f.list.length - 1 : 0) : k;
      } else f.cur = (f.cur + d + f.list.length) % f.list.length;
      const [s, len] = f.list[f.cur];
      this.ta.setSelectionRange(s, s + len);
      this.reveal(s, true);
      this.paintCount();
      this.cursorMoved();
      this.schedule();
    }
    replaceOne() {
      const f = this.find;
      if (!f.list.length) return;
      if (f.cur < 0) { this.findStep(1); return; }
      const [s, len] = f.list[f.cur];
      const re = this.findRe();
      const src = this.ta.value.slice(s, s + len);
      const rep = f.re ? src.replace(new RegExp(re.source, re.flags.replace('g', '')), this.findBar.r.value) : this.findBar.r.value;
      const cur = f.cur;
      this.insert(rep, s, s + len);
      this.runFind(true);
      f.cur = Math.min(cur, f.list.length - 1);
      if (f.cur >= 0) { const [a, l] = f.list[f.cur]; this.ta.setSelectionRange(a, a + l); this.reveal(a, true); }
      this.paintCount();
    }
    replaceAll() {
      const re = this.findRe();
      if (!re || !this.find.list.length) return;
      const n = this.find.list.length;
      const rep = this.findBar.r.value;
      const text = this.ta.value.replace(re, this.find.re ? rep : () => rep);
      const top = this.scroller.scrollTop;
      this.insert(text, 0, this.ta.value.length);
      this.select(0); this.scroller.scrollTop = top;
      this.runFind();
      W.toast('Заменено: ' + n, 'ok');
    }
    askLine() {
      const inp = h('input.input', { inputmode: 'numeric', placeholder: 'строка или строка:колонка (1–' + this.lines.length + ')' });
      const go = (close) => { const m = /^(\d+)(?::(\d+))?$/.exec(inp.value.trim()); if (!m) return; close(); this.goTo(+m[1], m[2] ? +m[2] - 1 : 0); };
      const s = W.sheet({ title: 'Перейти к строке', body: [inp], onClose: () => setTimeout(() => this.ta.focus({ preventScroll: true }), 0), actions: [{ label: 'Отмена', kind: 'ghost' }, { label: 'Перейти', kind: 'primary', onClick: go }] });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(s.close); } });
      setTimeout(() => inp.focus(), 60);
    }

    /* ---------- прочее ---------- */
    focus() { this.ta.focus({ preventScroll: true }); }
    exec(cmd) { this.ta.focus({ preventScroll: true }); document.execCommand(cmd); }
    /* ---------- ошибки языкового сервера ---------- */
    setDiagnostics(list) {
      this.diags = (list || []).slice(0, 2000).sort((x, y) => x.line - y.line || x.col - y.col);
      this.diagLines = new Map();
      for (const d of this.diags) { const cur = this.diagLines.get(d.line); if (!cur || d.severity < cur) this.diagLines.set(d.line, d.severity); }
      this.schedule();
    }
    diagAt(e) {
      const ln = this.lineAtY(e.clientY);
      const r = this.area.getBoundingClientRect();
      const vx = (e.clientX - r.left - 10) / this.cw;
      let col = 0, v = 0; const t = this.lines[ln] || '';
      while (col < t.length && v + (t[col] === '\t' ? this.tab - (v % this.tab) : 1) <= vx) { v += t[col] === '\t' ? this.tab - (v % this.tab) : 1; col++; }
      return this.diags.find((d) => (ln > d.line || (ln === d.line && col >= d.col - 1)) && (ln < d.endLine || (ln === d.endLine && col <= d.endCol))) || null;
    }
    nextDiag(dir) {
      const off = this.ta.selectionStart, ds = this.diags.map((d) => ({ d, o: this.offset(d.line, d.col) }));
      const n = dir > 0 ? (ds.find((x) => x.o > off) || ds[0]) : ([...ds].reverse().find((x) => x.o < off) || ds[ds.length - 1]);
      if (!n) return;
      this.goTo(n.d.line + 1, n.d.col, Math.max(0, this.offset(n.d.endLine, n.d.endCol) - n.o));
      if (this.opts.onDiag) this.opts.onDiag(n.d);
    }
    /** правки LSP ({range:{start:{line,character},end}, newText}) одним шагом отмены */
    applyEdits(edits) {
      if (!edits || !edits.length) return false;
      const conv = edits.map((x) => ({ a: this.offset(x.range.start.line, x.range.start.character), b: this.offset(x.range.end.line, x.range.end.character), t: x.newText }))
        .sort((x, y) => y.a - x.a);
      let text = this.ta.value;
      const cur = this.ta.selectionStart;
      let shift = 0;
      for (const e of conv) { text = text.slice(0, e.a) + e.t + text.slice(e.b); if (e.b <= cur) shift += e.t.length - (e.b - e.a); }
      const lo = conv[conv.length - 1].a, hi = conv[0].b;
      // заменяем только изменившийся кусок — меньше мерцания и аккуратный шаг отмены
      const tail = this.ta.value.length - hi;
      const st = this.getState();
      this.insert(text.slice(lo, text.length - tail), lo, hi);
      this.setState({ ...st, s: cur + shift, e: cur + shift });
      return true;
    }
    getState() { return { s: this.ta.selectionStart, e: this.ta.selectionEnd, top: this.scroller.scrollTop, left: this.scroller.scrollLeft }; }
    setState(st) { if (!st) return; this.ta.setSelectionRange(st.s, st.e); this.scroller.scrollTop = st.top; this.scroller.scrollLeft = st.left; this.schedule(); }
    refresh() { this.measureChar(); this.layout(); this.schedule(); }
    destroy() { document.removeEventListener('selectionchange', this.onSel); this.ro.disconnect(); cancelAnimationFrame(this.raf); this.el.remove(); }
  }

  W.CodeEditor = CodeEditor;
})();
