/* Workspace — эмулятор терминала без зависимостей (xterm-256color в объёме, нужном bash, vim, htop, mc, nano, less).
 * Разбор ESC/CSI/OSC, цвета 16/256/truecolor, жирный/курсив/подчёркивание/инверсия, области прокрутки,
 * альтернативный экран, вставка/удаление строк и символов, широкие символы, мышь (X10/SGR), bracketed paste.
 * Отрисовка — DOM-строки (родное выделение и копирование), прокрутка истории — обычный скролл.
 *   const t = new W.TermEmu(el, { onData, onResize, onTitle, fontSize });  t.write(bytes);  t.fit(); */
(function () {
  'use strict';
  const W = window.W;

  const SCROLLBACK = 5000;
  // DEC Special Graphics: рамки в mc, dialog, tmux
  const DEC = { '`': '◆', a: '▒', f: '°', g: '±', h: '␤', i: '␋', j: '┘', k: '┐', l: '┌', m: '└', n: '┼', o: '⎺', p: '⎻', q: '─', r: '⎼', s: '⎽', t: '├', u: '┤', v: '┴', w: '┬', x: '│', y: '≤', z: '≥', '{': 'π', '|': '≠', '}': '£', '~': '·' };
  const FKEYS = { F1: '\x1bOP', F2: '\x1bOQ', F3: '\x1bOR', F4: '\x1bOS', F5: '\x1b[15~', F6: '\x1b[17~', F7: '\x1b[18~', F8: '\x1b[19~', F9: '\x1b[20~', F10: '\x1b[21~', F11: '\x1b[23~', F12: '\x1b[24~' };

  // ширина символа: 0 — комбинируемые, 2 — CJK и эмодзи
  function wcwidth(cp) {
    if (cp < 0x300) return 1;
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x20d0 && cp <= 0x20ff) || cp === 0x200d) return 0;
    if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1faff) ||
      (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
    return 1;
  }
  // 256 цветов: 0–15 — палитра темы (CSS-переменные), 16–231 — куб, 232–255 — серые
  const C256 = [];
  for (let i = 0; i < 256; i++) {
    if (i < 16) C256.push('var(--t' + i + ')');
    else if (i < 232) { const n = i - 16, v = (x) => (x ? x * 40 + 55 : 0); C256.push('rgb(' + v(Math.floor(n / 36)) + ',' + v(Math.floor(n / 6) % 6) + ',' + v(n % 6) + ')'); }
    else { const g = (i - 232) * 10 + 8; C256.push('rgb(' + g + ',' + g + ',' + g + ')'); }
  }
  const colorCss = (c) => (c < 256 ? C256[c] : '#' + (c & 0xffffff).toString(16).padStart(6, '0'));
  // атрибуты — неизменяемые общие объекты: одинаковые соседние ячейки склеиваются в один span
  const ATTRS = new Map();
  function attr(fg, bg, f) {
    const k = fg + '|' + bg + '|' + f;
    let a = ATTRS.get(k);
    if (!a) { a = { fg, bg, f }; ATTRS.set(k, a); }
    return a;
  }
  const DEF = attr(-1, -1, 0);
  const B = 1, DIM = 2, IT = 4, UL = 8, INV = 16, HID = 32, ST = 64, BLINK = 128;
  const esc = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
  function styleOf(a) {
    if (a === DEF) return '';
    let fg = a.fg, bg = a.bg;
    if (a.f & INV) { const t = fg; fg = bg === -1 ? -2 : bg; bg = t === -1 ? -2 : t; }
    let s = '';
    if (fg === -2) s += 'color:var(--tbg);'; else if (fg >= 0) s += 'color:' + colorCss(fg) + ';';
    if (bg === -2) s += 'background:var(--tfg);'; else if (bg >= 0) s += 'background:' + colorCss(bg) + ';';
    if (a.f & B) s += 'font-weight:700;';
    if (a.f & DIM) s += 'opacity:.6;';
    if (a.f & IT) s += 'font-style:italic;';
    if (a.f & (UL | ST)) s += 'text-decoration:' + (a.f & UL ? 'underline ' : '') + (a.f & ST ? 'line-through' : '') + ';';
    if (a.f & HID) s += 'color:transparent;';
    return s;
  }

  class Line {
    constructor(cols, a = DEF) { this.c = new Array(cols).fill(' '); this.a = new Array(cols).fill(a); this.w = false; }
    resize(cols) {
      while (this.c.length < cols) { this.c.push(' '); this.a.push(DEF); }
      this.c.length = cols; this.a.length = cols;
      if (this.c[cols - 1] === '\0') this.c[cols - 1] = ' ';
    }
  }

  class TermEmu {
    constructor(el, opts = {}) {
      this.opts = opts;
      this.el = el;
      el.classList.add('t-term');
      this.view = W.h('div.t-view', { tabindex: '-1' });
      this.rowsEl = W.h('div.t-rows');
      this.altEl = W.h('div.t-rows.t-alt');
      this.altEl.hidden = true;
      this.measure = W.h('span.t-measure', 'WWWWWWWWWW');
      this.input = W.h('textarea.t-input', { autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'Ввод в терминал', enterkeyhint: 'send' });
      this.view.append(this.rowsEl, this.altEl);
      el.append(this.view, this.measure, this.input);
      this.cols = 80; this.rows = 24;
      this.decoder = new TextDecoder('utf-8');
      this.fontSize = opts.fontSize || 14;
      this.mods = { ctrl: false, alt: false };
      this.fullReset();
      this.bind();
      this.setFontSize(this.fontSize);
    }

    /* ---------- состояние ---------- */
    fullReset() {
      this.normal = { lines: [], divs: [] };
      this.alt = { lines: [], divs: [] };
      this.buf = this.normal;
      W.clear(this.rowsEl); W.clear(this.altEl);
      this.sbCount = 0; this.pendingSb = [];
      this.altEl.hidden = true; this.rowsEl.hidden = false;
      this.state = 0; this.escBuf = ''; this.oscBuf = '';
      this.softReset();
      this.saved = null; this.savedAltCursor = null;
      for (const b of [this.normal, this.alt]) this.build(b);
      this.dirty = new Set();
      this.markAll();
    }
    softReset() {
      this.x = 0; this.y = 0; this.wrapNext = false;
      this.cur = DEF; this.top = 0; this.bottom = this.rows - 1;
      this.m = { appCursor: false, appKeypad: false, wrap: true, origin: false, insert: false, cursor: true, paste: false, mouse: 0, sgrMouse: false, lnm: false };
      this.g = [null, null]; this.gl = 0; // наборы символов (null — обычный, DEC — рамки)
      this.tabs = new Set(); for (let i = 8; i < 1000; i += 8) this.tabs.add(i);
      this.last = ' ';
    }
    build(b) {
      const host = b === this.normal ? this.rowsEl : this.altEl;
      b.divs.forEach((d) => d.remove());
      b.lines = []; b.divs = [];
      for (let i = 0; i < this.rows; i++) { b.lines.push(new Line(this.cols)); const d = W.h('div.t-row'); b.divs.push(d); host.append(d); }
    }
    get lines() { return this.buf.lines; }
    markAll() { for (let i = 0; i < this.rows; i++) this.dirty.add(i); this.schedule(); }
    mark(y) { this.dirty.add(y); this.schedule(); }
    eraseAttr() { return this.cur.bg === -1 ? DEF : attr(-1, this.cur.bg, 0); }

    /* ---------- ввод данных с сервера ---------- */
    write(data) {
      const s = typeof data === 'string' ? data : this.decoder.decode(data, { stream: true });
      const prevY = this.y;
      for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        const code = s.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) { ch = s.slice(i, i + 2); i++; }
        this.feed(ch);
      }
      this.mark(prevY); this.mark(this.y);
    }
    feed(ch) {
      const c = ch.codePointAt(0);
      switch (this.state) {
        case 0: // обычный текст
          if (c < 0x20 || c === 0x7f) return this.control(c);
          return this.print(ch, c);
        case 1: return this.escape(ch, c);
        case 2: // CSI
          if (c >= 0x40 && c <= 0x7e) { this.state = 0; return this.csi(this.escBuf, ch); }
          if (c === 0x1b) { this.state = 1; return; }
          if (c < 0x20) return this.control(c);
          this.escBuf += ch;
          if (this.escBuf.length > 64) this.state = 0;
          return;
        case 3: // OSC до BEL или ESC \
          if (c === 7) { this.osc(this.oscBuf); this.state = 0; return; }
          if (c === 0x1b) { this.state = 4; return; }
          if (this.oscBuf.length < 4096) this.oscBuf += ch;
          return;
        case 4: this.state = ch === '\\' ? 0 : 1; if (ch === '\\') this.osc(this.oscBuf); else this.escape(ch, c); return;
        case 5: // DCS/APC/PM — пропускаем до ST
          if (c === 0x1b) this.state = 6; else if (c === 7) this.state = 0;
          return;
        case 6: this.state = ch === '\\' ? 0 : 5; return;
        case 7: this.g[this.escBuf] = ch === '0' ? DEC : null; this.state = 0; return; // ESC ( X
        case 8: this.state = 0; if (ch === '8') this.alignTest(); return; // ESC # 8
        default: this.state = 0;
      }
    }
    control(c) {
      switch (c) {
        case 7: if (this.opts.onBell) this.opts.onBell(); this.el.classList.remove('t-bell'); void this.el.offsetWidth; this.el.classList.add('t-bell'); return;
        case 8: if (this.x > 0) { this.x = Math.min(this.x, this.cols - 1) - 1; } this.wrapNext = false; return;
        case 9: { let x = this.x + 1; while (x < this.cols - 1 && !this.tabs.has(x)) x++; this.x = Math.min(x, this.cols - 1); this.wrapNext = false; return; }
        case 10: case 11: case 12: this.lineFeed(); if (this.m.lnm) this.x = 0; return;
        case 13: this.x = 0; this.wrapNext = false; return;
        case 14: this.gl = 1; return;
        case 15: this.gl = 0; return;
        case 0x1b: this.state = 1; this.escBuf = ''; return;
        default:
      }
    }
    print(ch, c) {
      const set = this.g[this.gl];
      if (set && set[ch]) { ch = set[ch]; c = ch.codePointAt(0); }
      const w = wcwidth(c);
      if (w === 0) { // комбинируемый — к предыдущей ячейке
        const px = this.wrapNext ? this.cols - 1 : Math.max(0, this.x - 1);
        const L = this.lines[this.y];
        if (L.c[px] !== '\0') L.c[px] += ch;
        return;
      }
      if (this.wrapNext && this.m.wrap) { this.lines[this.y].w = true; this.x = 0; this.lineFeed(); }
      this.wrapNext = false;
      if (w === 2 && this.x === this.cols - 1) {
        if (this.m.wrap) { this.lines[this.y].c[this.x] = ' '; this.lines[this.y].w = true; this.x = 0; this.lineFeed(); } else return;
      }
      const L = this.lines[this.y];
      if (this.m.insert) { for (let k = 0; k < w; k++) { L.c.splice(this.x, 0, ' '); L.a.splice(this.x, 0, this.cur); } L.c.length = this.cols; L.a.length = this.cols; }
      // затираем половинку широкого символа, если пишем поверх
      if (L.c[this.x] === '\0' && this.x > 0) L.c[this.x - 1] = ' ';
      if (this.x + w < this.cols && L.c[this.x + w] === '\0') L.c[this.x + w] = ' ';
      L.c[this.x] = ch; L.a[this.x] = this.cur;
      if (w === 2) { L.c[this.x + 1] = '\0'; L.a[this.x + 1] = this.cur; }
      this.last = ch;
      this.mark(this.y);
      if (this.x + w >= this.cols) { this.x = this.cols - 1; this.wrapNext = true; } else this.x += w;
    }
    escape(ch) {
      this.state = 0;
      switch (ch) {
        case '[': this.state = 2; this.escBuf = ''; return;
        case ']': this.state = 3; this.oscBuf = ''; return;
        case 'P': case '_': case '^': case 'X': this.state = 5; return;
        case '(': this.state = 7; this.escBuf = 0; return;
        case ')': this.state = 7; this.escBuf = 1; return;
        case '*': case '+': case '-': case '.': this.state = 7; this.escBuf = 2; return;
        case '#': this.state = 8; return;
        case '7': this.saveCursor(); return;
        case '8': this.restoreCursor(); return;
        case 'D': this.lineFeed(); return;
        case 'E': this.x = 0; this.lineFeed(); return;
        case 'M': this.reverseIndex(); return;
        case 'H': this.tabs.add(this.x); return;
        case 'c': this.fullReset(); return;
        case '=': this.m.appKeypad = true; return;
        case '>': this.m.appKeypad = false; return;
        case '\\': return;
        default:
      }
    }
    osc(s) {
      const i = s.indexOf(';');
      const n = i < 0 ? s : s.slice(0, i), v = i < 0 ? '' : s.slice(i + 1);
      if ((n === '0' || n === '2') && this.opts.onTitle) this.opts.onTitle(v.slice(0, 200));
      // OSC 52 (буфер обмена) намеренно не поддерживаем: сервер не должен писать в твой буфер
    }
    alignTest() { for (const L of this.lines) { L.c.fill('E'); L.a.fill(DEF); } this.markAll(); }

    /* ---------- CSI ---------- */
    csi(raw, f) {
      let pre = '', inter = '';
      if (/^[?>=<]/.test(raw)) { pre = raw[0]; raw = raw.slice(1); }
      const im = /[ -/]+$/.exec(raw); if (im) { inter = im[0]; raw = raw.slice(0, -inter.length); }
      const p = raw === '' ? [] : raw.split(/[;:]/).map((x) => (x === '' ? 0 : parseInt(x, 10) || 0));
      const n = (i = 0, d = 1) => (p[i] ? p[i] : d);
      const L = () => this.lines[this.y];
      this.wrapNext = false;
      if (inter) {
        if (inter === '!' && f === 'p') this.softReset();
        return; // CSI Ps SP q (форма курсора) и прочее — игнор
      }
      switch (f) {
        case '@': { const k = Math.min(n(), this.cols - this.x); const l = L(); l.c.splice(this.x, 0, ...new Array(k).fill(' ')); l.a.splice(this.x, 0, ...new Array(k).fill(this.eraseAttr())); l.c.length = this.cols; l.a.length = this.cols; this.mark(this.y); return; }
        case 'A': this.y = Math.max(this.y < this.top ? 0 : this.top, this.y - n()); return;
        case 'B': case 'e': this.y = Math.min(this.y > this.bottom ? this.rows - 1 : this.bottom, this.y + n()); return;
        case 'C': case 'a': this.x = Math.min(this.cols - 1, this.x + n()); return;
        case 'D': this.x = Math.max(0, Math.min(this.x, this.cols - 1) - n()); return;
        case 'E': this.x = 0; this.y = Math.min(this.bottom, this.y + n()); return;
        case 'F': this.x = 0; this.y = Math.max(this.top, this.y - n()); return;
        case 'G': case '`': this.x = Math.min(this.cols - 1, n() - 1); return;
        case 'H': case 'f': {
          const oy = this.m.origin ? this.top : 0;
          this.y = Math.max(0, Math.min(this.m.origin ? this.bottom : this.rows - 1, oy + n(0) - 1));
          this.x = Math.min(this.cols - 1, n(1) - 1); return;
        }
        case 'I': for (let k = 0; k < n(); k++) this.control(9); return;
        case 'Z': for (let k = 0; k < n(); k++) { let x = this.x - 1; while (x > 0 && !this.tabs.has(x)) x--; this.x = Math.max(0, x); } return;
        case 'J': return this.eraseDisplay(p[0] || 0);
        case 'K': return this.eraseLine(p[0] || 0);
        case 'L': if (this.y >= this.top && this.y <= this.bottom) this.scrollDown(n(), this.y); this.x = 0; return;
        case 'M': if (this.y >= this.top && this.y <= this.bottom) this.scrollUp(n(), this.y); this.x = 0; return;
        case 'P': { const k = Math.min(n(), this.cols - this.x); const l = L(); l.c.splice(this.x, k); l.a.splice(this.x, k); while (l.c.length < this.cols) { l.c.push(' '); l.a.push(this.eraseAttr()); } this.mark(this.y); return; }
        case 'S': if (!pre) this.scrollUp(n(), this.top); return;
        case 'T': if (!pre) this.scrollDown(n(), this.top); return;
        case 'X': { const l = L(); const e = this.eraseAttr(); for (let k = this.x; k < Math.min(this.cols, this.x + n()); k++) { l.c[k] = ' '; l.a[k] = e; } this.mark(this.y); return; }
        case 'b': for (let k = 0; k < Math.min(n(), 2000); k++) this.print(this.last, this.last.codePointAt(0)); return;
        case 'c': if (pre === '>') this.reply('\x1b[>0;10;0c'); else if (!pre) this.reply('\x1b[?62;22c'); return;
        case 'd': this.y = Math.max(0, Math.min(this.rows - 1, n() - 1)); return;
        case 'g': if (!p[0]) this.tabs.delete(this.x); else if (p[0] === 3) this.tabs.clear(); return;
        case 'h': case 'l': return this.setMode(pre, p, f === 'h');
        case 'm': if (!pre) this.sgr(p); return;
        case 'n':
          if (p[0] === 5) this.reply('\x1b[0n');
          else if (p[0] === 6) this.reply('\x1b[' + (pre === '?' ? '?' : '') + (this.y - (this.m.origin ? this.top : 0) + 1) + ';' + (Math.min(this.x, this.cols - 1) + 1) + 'R');
          return;
        case 'r':
          if (pre) return;
          { const t = n(0) - 1, b = Math.min(this.rows, n(1, this.rows)) - 1; if (t < b) { this.top = t; this.bottom = b; this.x = 0; this.y = this.m.origin ? t : 0; } }
          return;
        case 's': if (!pre) this.saveCursor(); return;
        case 'u': if (!pre) this.restoreCursor(); return;
        case 't': if (p[0] === 18) this.reply('\x1b[8;' + this.rows + ';' + this.cols + 't'); return;
        default:
      }
    }
    setMode(pre, p, on) {
      for (const k of p) {
        if (!pre) { if (k === 4) this.m.insert = on; else if (k === 20) this.m.lnm = on; continue; }
        if (pre !== '?') continue;
        switch (k) {
          case 1: this.m.appCursor = on; break;
          case 6: this.m.origin = on; this.x = 0; this.y = on ? this.top : 0; break;
          case 7: this.m.wrap = on; break;
          case 25: this.m.cursor = on; this.mark(this.y); break;
          case 47: case 1047: this.switchBuffer(on, false); break;
          case 1049: this.switchBuffer(on, true); break;
          case 1048: if (on) this.saveCursor(); else this.restoreCursor(); break;
          case 9: case 1000: case 1002: case 1003: this.m.mouse = on ? k : 0; this.el.classList.toggle('t-mouse', !!this.m.mouse); break;
          case 1006: this.m.sgrMouse = on; break;
          case 2004: this.m.paste = on; break;
          default:
        }
      }
    }
    sgr(p) {
      if (!p.length) p = [0];
      let { fg, bg, f } = this.cur;
      for (let i = 0; i < p.length; i++) {
        const k = p[i];
        if (k === 0) { fg = -1; bg = -1; f = 0; }
        else if (k === 1) f |= B; else if (k === 2) f |= DIM; else if (k === 3) f |= IT; else if (k === 4) f |= UL; else if (k === 5 || k === 6) f |= BLINK;
        else if (k === 7) f |= INV; else if (k === 8) f |= HID; else if (k === 9) f |= ST;
        else if (k === 21) f |= UL; else if (k === 22) f &= ~(B | DIM); else if (k === 23) f &= ~IT; else if (k === 24) f &= ~UL; else if (k === 25) f &= ~BLINK;
        else if (k === 27) f &= ~INV; else if (k === 28) f &= ~HID; else if (k === 29) f &= ~ST;
        else if (k >= 30 && k <= 37) fg = k - 30; else if (k === 39) fg = -1;
        else if (k >= 40 && k <= 47) bg = k - 40; else if (k === 49) bg = -1;
        else if (k >= 90 && k <= 97) fg = k - 90 + 8; else if (k >= 100 && k <= 107) bg = k - 100 + 8;
        else if (k === 38 || k === 48) {
          let c = null;
          if (p[i + 1] === 5) { c = (p[i + 2] || 0) & 255; i += 2; }
          else if (p[i + 1] === 2) { c = 0x1000000 | (((p[i + 2] || 0) & 255) << 16) | (((p[i + 3] || 0) & 255) << 8) | ((p[i + 4] || 0) & 255); i += 4; }
          if (c != null) { if (k === 38) fg = c; else bg = c; }
        }
      }
      this.cur = attr(fg, bg, f);
    }
    reply(s) { if (this.opts.onData) this.opts.onData(s); }

    /* ---------- курсор, прокрутка, стирание ---------- */
    saveCursor() { this.saved = { x: this.x, y: this.y, cur: this.cur, origin: this.m.origin, wrap: this.m.wrap, g: this.g.slice(), gl: this.gl }; }
    restoreCursor() {
      const s = this.saved || { x: 0, y: 0, cur: DEF, origin: false, wrap: true, g: [null, null], gl: 0 };
      this.x = Math.min(s.x, this.cols - 1); this.y = Math.min(s.y, this.rows - 1); this.cur = s.cur; this.m.origin = s.origin; this.m.wrap = s.wrap; this.g = s.g.slice(); this.gl = s.gl; this.wrapNext = false;
    }
    lineFeed() {
      this.wrapNext = false;
      if (this.y === this.bottom) this.scrollUp(1, this.top);
      else if (this.y < this.rows - 1) this.y++;
    }
    reverseIndex() {
      if (this.y === this.top) this.scrollDown(1, this.top);
      else if (this.y > 0) this.y--;
    }
    /** сдвиг строк [from..bottom] вверх; в основном экране на весь экран — уходят в историю */
    scrollUp(k, from) {
      k = Math.min(k, this.bottom - from + 1);
      const toHistory = this.buf === this.normal && from === 0 && this.bottom === this.rows - 1;
      for (let i = 0; i < k; i++) {
        const gone = this.lines.splice(from, 1)[0];
        if (toHistory) this.pendingSb.push(gone);
        this.lines.splice(this.bottom, 0, new Line(this.cols, this.eraseAttr()));
      }
      for (let y = from; y <= this.bottom; y++) this.dirty.add(y);
      this.schedule();
    }
    scrollDown(k, from) {
      k = Math.min(k, this.bottom - from + 1);
      for (let i = 0; i < k; i++) { this.lines.splice(this.bottom, 1); this.lines.splice(from, 0, new Line(this.cols, this.eraseAttr())); }
      for (let y = from; y <= this.bottom; y++) this.dirty.add(y);
      this.schedule();
    }
    eraseLine(mode, y = this.y) {
      const l = this.lines[y], e = this.eraseAttr();
      const [a, b] = mode === 0 ? [Math.min(this.x, this.cols - 1), this.cols] : mode === 1 ? [0, Math.min(this.x, this.cols - 1) + 1] : [0, this.cols];
      for (let i = a; i < b; i++) { l.c[i] = ' '; l.a[i] = e; }
      if (mode !== 1) l.w = false;
      this.mark(y);
    }
    eraseDisplay(mode) {
      if (mode === 0) { this.eraseLine(0); for (let y = this.y + 1; y < this.rows; y++) this.eraseLine(2, y); }
      else if (mode === 1) { this.eraseLine(1); for (let y = 0; y < this.y; y++) this.eraseLine(2, y); }
      else if (mode === 2) {
        // clear: в основном экране старое содержимое уходит в историю (как в xterm/VS Code)
        if (this.buf === this.normal) { const last = this.lines.reduce((m, l, i) => (l.c.some((ch) => ch !== ' ') ? i : m), -1); for (let i = 0; i <= last; i++) this.pendingSb.push(this.lines[i]); this.lines.splice(0, this.rows, ...Array.from({ length: this.rows }, () => new Line(this.cols))); this.markAll(); }
        for (let y = 0; y < this.rows; y++) this.eraseLine(2, y);
      } else if (mode === 3 && this.buf === this.normal) { this.pendingSb = []; this.dropHistory = true; this.schedule(); }
    }
    switchBuffer(toAlt, cursor) {
      if (toAlt === (this.buf === this.alt)) return;
      if (toAlt) {
        if (cursor) this.saveCursor();
        this.buf = this.alt;
        this.build(this.alt);
        this.altEl.hidden = false; this.rowsEl.hidden = true;
      } else {
        this.buf = this.normal;
        this.altEl.hidden = true; this.rowsEl.hidden = false;
        if (cursor) this.restoreCursor();
        this.stickBottom = true;
      }
      this.markAll();
    }

    /* ---------- отрисовка ---------- */
    schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
    lineHtml(l, cx) {
      let out = '';
      const n = this.cols;
      for (let i = 0; i < n;) {
        const a = l.a[i];
        if (i === cx) {
          const ch = l.c[i] === '\0' ? ' ' : l.c[i];
          out += '<span class="t-cur" style="' + styleOf(a) + '">' + this.cell(ch) + '</span>'; i++; continue;
        }
        let j = i, txt = '';
        while (j < n && l.a[j] === a && j !== cx) { const ch = l.c[j]; if (ch !== '\0') txt += this.cell(ch); j++; }
        const st = styleOf(a);
        out += st ? '<span style="' + st + '">' + txt + '</span>' : txt;
        i = j;
      }
      return out;
    }
    // латиница и кириллица — в шрифте JetBrains Mono; остальное (рамки, эмодзи, CJK) держим в своей клетке
    cell(ch) {
      const cp = ch.codePointAt(0);
      if (cp < 0x2000 && ch.length === 1) return ch === '&' || ch === '<' || ch === '>' ? esc(ch) : ch;
      return '<span class="' + (wcwidth(cp) === 2 ? 't-w' : 't-c') + '">' + esc(ch) + '</span>';
    }
    render() {
      const atBottom = this.stickBottom || this.view.scrollTop + this.view.clientHeight >= this.view.scrollHeight - 4;
      this.stickBottom = false;
      // история: новые строки вставляем перед экраном, старые сверх лимита убираем
      if (this.dropHistory) { this.dropHistory = false; while (this.rowsEl.firstChild !== this.normal.divs[0]) this.rowsEl.firstChild.remove(); this.sbCount = 0; }
      if (this.pendingSb.length) {
        const list = this.pendingSb.slice(-SCROLLBACK);
        this.pendingSb = [];
        const frag = document.createDocumentFragment();
        for (const l of list) { const d = document.createElement('div'); d.className = 't-row'; d.innerHTML = this.lineHtml(l, -1); frag.append(d); }
        this.rowsEl.insertBefore(frag, this.normal.divs[0]);
        this.sbCount += list.length;
        while (this.sbCount > SCROLLBACK) { this.rowsEl.firstChild.remove(); this.sbCount--; }
      }
      const focusCur = this.m.cursor && this.buf.divs.length;
      if (this.prevCur != null && this.prevCur !== this.y) this.dirty.add(this.prevCur);
      for (const y of this.dirty) {
        if (y < 0 || y >= this.rows) continue;
        const cx = focusCur && y === this.y ? Math.min(this.x, this.cols - 1) : -1;
        this.buf.divs[y].innerHTML = this.lineHtml(this.buf.lines[y], cx);
      }
      this.dirty.clear();
      this.prevCur = this.y;
      if (atBottom) this.view.scrollTop = this.view.scrollHeight;
    }

    /* ---------- размер ---------- */
    setFontSize(px) {
      this.fontSize = Math.max(9, Math.min(28, px));
      this.el.style.setProperty('--tfs', this.fontSize + 'px');
      this.fit();
    }
    fit() {
      if (!this.view.clientWidth || !this.view.clientHeight) return; // вкладка скрыта
      const r = this.measure.getBoundingClientRect();
      const cw = r.width / 10, ch = r.height;
      if (!cw || !ch) return;
      this.cellW = cw; this.cellH = ch;
      const vw = this.view.clientWidth - 12, vh = this.view.clientHeight - 8;
      const cols = Math.max(20, Math.floor(vw / cw)), rows = Math.max(5, Math.floor(vh / ch));
      if (cols !== this.cols || rows !== this.rows) this.resize(cols, rows);
    }
    resize(cols, rows) {
      for (const b of [this.normal, this.alt]) {
        const host = b === this.normal ? this.rowsEl : this.altEl;
        b.lines.forEach((l) => l.resize(cols));
        if (rows < b.lines.length) {
          // лишние строки сверху (если курсор внизу) уходят в историю, иначе — обрезаем снизу
          const cy = b === this.buf ? this.y : 0;
          const over = b.lines.length - rows;
          const fromTop = Math.max(0, Math.min(over, cy - rows + 1));
          const gone = b.lines.splice(0, fromTop);
          if (b === this.normal) this.pendingSb.push(...gone);
          b.lines.length = rows;
          b.divs.splice(0, fromTop).forEach((d) => d.remove());
          b.divs.splice(rows).forEach((d) => d.remove());
          if (b === this.buf) this.y = Math.max(0, cy - fromTop);
        }
        while (b.lines.length < rows) { b.lines.push(new Line(cols)); const d = W.h('div.t-row'); b.divs.push(d); host.append(d); }
      }
      if (this.saved) { this.saved.x = Math.min(this.saved.x, cols - 1); this.saved.y = Math.min(this.saved.y, rows - 1); }
      this.cols = cols; this.rows = rows;
      this.x = Math.min(this.x, cols - 1); this.y = Math.min(this.y, rows - 1);
      this.top = 0; this.bottom = rows - 1;
      this.stickBottom = true;
      this.markAll();
      if (this.opts.onResize) this.opts.onResize(cols, rows);
    }

    /* ---------- клавиатура, мышь, вставка ---------- */
    send(s) { if (this.opts.onData) this.opts.onData(s); }
    key(e) {
      const mod = (e.shiftKey ? 1 : 0) | (e.altKey ? 2 : 0) | (e.ctrlKey ? 4 : 0);
      const csiMod = (base, fin) => (mod ? '\x1b[1;' + (mod + 1) + fin : base);
      const arrows = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
      if (arrows[e.key]) { const f = arrows[e.key]; return csiMod((this.m.appCursor ? '\x1bO' : '\x1b[') + f, f); }
      const tilde = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6 };
      if (tilde[e.key]) return mod ? '\x1b[' + tilde[e.key] + ';' + (mod + 1) + '~' : '\x1b[' + tilde[e.key] + '~';
      if (FKEYS[e.key]) return FKEYS[e.key];
      switch (e.key) {
        case 'Enter': return e.altKey ? '\x1b\r' : '\r';
        case 'Backspace': return e.ctrlKey ? '\x08' : e.altKey ? '\x1b\x7f' : '\x7f';
        case 'Tab': return e.shiftKey ? '\x1b[Z' : '\t';
        case 'Escape': return '\x1b';
        default:
      }
      if (e.key.length !== 1) return null;
      if (e.ctrlKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        let c = null;
        if (k >= 'a' && k <= 'z') c = String.fromCharCode(k.charCodeAt(0) - 96);
        else if (k === ' ' || k === '@' || k === '2') c = '\x00';
        else if (k === '[' || k === '3') c = '\x1b'; else if (k === '\\' || k === '4') c = '\x1c'; else if (k === ']' || k === '5') c = '\x1d';
        else if (k === '^' || k === '6') c = '\x1e'; else if (k === '_' || k === '-' || k === '7') c = '\x1f'; else if (k === '/') c = '\x1f';
        if (c != null) return e.altKey ? '\x1b' + c : c;
        return null;
      }
      if (e.altKey && !e.metaKey) return '\x1b' + e.key;
      return null;
    }
    /** ввод с учётом «залипших» Ctrl/Alt с телефонной панели */
    typed(s) {
      if (!s) return;
      if (this.mods.ctrl || this.mods.alt) {
        const fake = { key: s.length === 1 ? s : s[0], ctrlKey: this.mods.ctrl, altKey: this.mods.alt, shiftKey: false, metaKey: false };
        const out = this.key(fake);
        this.setMods({ ctrl: false, alt: false });
        if (out != null) { this.send(out + s.slice(1)); return; }
      }
      this.send(s);
    }
    setMods(m) { Object.assign(this.mods, m); if (this.opts.onMods) this.opts.onMods(this.mods); }
    paste(text) {
      text = text.replace(/\r?\n/g, '\r');
      this.send(this.m.paste ? '\x1b[200~' + text.replace(/\x1b\[20[01]~/g, '') + '\x1b[201~' : text);
    }
    selection() { const s = getSelection(); return s && this.el.contains(s.anchorNode) ? s.toString() : ''; }
    focus() { this.input.focus({ preventScroll: true }); }
    cellAt(e) {
      const r = (this.buf === this.alt ? this.altEl : this.rowsEl).getBoundingClientRect();
      const firstScreen = this.buf.divs[0].getBoundingClientRect();
      const x = Math.max(0, Math.min(this.cols - 1, Math.floor((e.clientX - r.left) / this.cellW)));
      const y = Math.max(0, Math.min(this.rows - 1, Math.floor((e.clientY - firstScreen.top) / this.cellH)));
      return { x, y };
    }
    mouseReport(btn, e, release) {
      const { x, y } = this.cellAt(e);
      const mod = (e.shiftKey ? 4 : 0) | (e.altKey ? 8 : 0) | (e.ctrlKey ? 16 : 0);
      if (this.m.sgrMouse) this.send('\x1b[<' + (btn + mod) + ';' + (x + 1) + ';' + (y + 1) + (release ? 'm' : 'M'));
      else if (x < 223 && y < 223) this.send('\x1b[M' + String.fromCharCode(32 + (release ? 3 : btn) + mod, 33 + x, 33 + y));
    }
    bind() {
      const inp = this.input;
      inp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        // копирование и вставка: Ctrl+Shift+C/V, Ctrl+C при выделении — копирует, а не прерывает
        const k = e.key.toLowerCase();
        if ((e.ctrlKey || e.metaKey) && (k === 'v' || (e.shiftKey && k === 'v'))) return; // вставку отдаст событие paste
        if (e.metaKey && k === 'c') return;
        if (e.ctrlKey && (e.shiftKey && k === 'c' || k === 'c' && this.selection())) { e.preventDefault(); const t = this.selection(); if (t) W.copy(t, 'Скопировано'); return; }
        if (e.shiftKey && (e.key === 'PageUp' || e.key === 'PageDown')) { e.preventDefault(); this.view.scrollTop += (e.key === 'PageUp' ? -1 : 1) * this.view.clientHeight * 0.9; return; }
        if (e.metaKey) return;
        let out = null;
        if (this.mods.ctrl || this.mods.alt) out = this.key({ key: e.key, ctrlKey: e.ctrlKey || this.mods.ctrl, altKey: e.altKey || this.mods.alt, shiftKey: e.shiftKey, metaKey: false });
        else out = this.key(e);
        if (out == null && e.key.length === 1 && !e.ctrlKey && !e.altKey) out = e.key;
        if (out != null) {
          e.preventDefault();
          if (this.mods.ctrl || this.mods.alt) this.setMods({ ctrl: false, alt: false });
          this.send(out);
          this.view.scrollTop = this.view.scrollHeight;
        }
      });
      // телефоны и IME: текст приходит событием input / compositionend
      inp.addEventListener('compositionend', (e) => { if (e.data) this.typed(e.data); inp.value = ''; });
      inp.addEventListener('input', (e) => {
        if (e.isComposing) return;
        if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') this.typed(e.data || inp.value);
        else if (e.inputType === 'insertLineBreak') this.send('\r');
        else if (e.inputType === 'deleteContentBackward') this.send('\x7f');
        inp.value = '';
      });
      inp.addEventListener('paste', (e) => { e.preventDefault(); const t = e.clipboardData.getData('text/plain'); if (t) this.paste(t); });
      inp.addEventListener('focus', () => this.el.classList.add('t-focus'));
      inp.addEventListener('blur', () => this.el.classList.remove('t-focus'));
      // клик — фокус (если это не выделение текста мышью)
      this.view.addEventListener('mouseup', (e) => {
        if (this.m.mouse && !e.shiftKey) return;
        if (!this.selection()) this.focus();
      });
      this.view.addEventListener('mousedown', (e) => {
        if (!this.m.mouse || e.shiftKey) return;
        e.preventDefault(); this.focus();
        this.mouseReport(e.button === 1 ? 1 : e.button === 2 ? 2 : 0, e, false);
      });
      this.view.addEventListener('mouseup', (e) => { if (this.m.mouse && !e.shiftKey && this.m.mouse !== 9) this.mouseReport(e.button === 1 ? 1 : e.button === 2 ? 2 : 0, e, true); });
      this.view.addEventListener('mousemove', (e) => { if ((this.m.mouse === 1002 && e.buttons) || this.m.mouse === 1003) this.mouseReport(32 + (e.buttons & 1 ? 0 : e.buttons & 4 ? 1 : e.buttons & 2 ? 2 : 3), e, false); });
      this.view.addEventListener('contextmenu', (e) => { if (this.m.mouse && !e.shiftKey) e.preventDefault(); });
      this.view.addEventListener('wheel', (e) => {
        if (this.m.mouse) { e.preventDefault(); this.mouseReport(e.deltaY < 0 ? 64 : 65, e, false); return; }
        // в полноэкранных программах (less, man, vim) колесо листает стрелками
        if (this.buf === this.alt) { e.preventDefault(); const k = this.m.appCursor ? '\x1bO' : '\x1b['; this.send((k + (e.deltaY < 0 ? 'A' : 'B')).repeat(3)); }
      }, { passive: false });
      this.ro = new ResizeObserver(() => this.fit());
      this.ro.observe(this.view);
      if (document.fonts) document.fonts.ready.then(() => this.fit());
    }
    dispose() { if (this.ro) this.ro.disconnect(); cancelAnimationFrame(this.raf); this.el.replaceChildren(); }
    /** текст экрана — для тестов и «скопировать всё» */
    text(all) {
      const rows = [];
      if (all) this.rowsEl.querySelectorAll('.t-row').forEach((d) => rows.push(d.textContent.replace(/\s+$/, '')));
      else this.buf.lines.forEach((l) => rows.push(l.c.filter((c) => c !== '\0').join('').replace(/\s+$/, '')));
      return rows.join('\n');
    }
  }
  W.TermEmu = TermEmu;
})();
