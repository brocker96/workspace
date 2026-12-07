/* Workspace — подсветка синтаксиса без зависимостей. Построчный разбор с состоянием между строками
 * (многострочные комментарии и строки), поэтому редактор может перекрашивать только изменённые и видимые строки.
 *   W.hl.langOf('app.py') → 'python';  W.hl.line('python', text, state) → { tokens: [[класс, текст], …], state } */
(function () {
  'use strict';
  const W = window.W;
  const set = (s) => new Set(s.split(' ').filter(Boolean));

  const JS_KW = 'break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await as get set';
  const TS_KW = JS_KW + ' interface type enum implements namespace declare abstract private protected public readonly keyof infer is satisfies module override';
  const C_KW = 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false nullptr class namespace template typename public private protected virtual override new delete this using try catch throw operator friend constexpr noexcept';
  const LANGS = {
    js: { line: '//', block: ['/*', '*/'], str: '"\'`', kw: set(JS_KW), bi: set('true false null undefined NaN Infinity console window document globalThis process require module exports JSON Math Object Array String Number Promise Map Set Date Error RegExp Symbol'), regex: true, indent: 2 },
    ts: { line: '//', block: ['/*', '*/'], str: '"\'`', kw: set(TS_KW), bi: set('true false null undefined NaN Infinity console window document process require module exports JSON Math Object Array String Number Promise Map Set Date Error string number boolean any unknown never void object bigint symbol Record Partial Readonly Pick Omit'), regex: true, indent: 2 },
    json: { str: '"', bi: set('true false null'), keys: true, indent: 2 },
    python: { line: '#', str: '"\'', triple: true, kw: set('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'), bi: set('True False None self cls print len range str int float bool list dict set tuple open isinstance super Exception ValueError TypeError KeyError enumerate zip map filter sorted min max sum any all'), deco: '@', indent: 4, colonIndent: true },
    go: { line: '//', block: ['/*', '*/'], str: '"\'`', kw: set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'), bi: set('true false nil iota append cap close complex copy delete imag len make new panic print println real recover error string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 byte rune bool any'), indent: 4, tabs: true },
    rust: { line: '//', block: ['/*', '*/'], str: '"', kw: set('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'), bi: set('true false None Some Ok Err Option Result String Vec Box i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str println print format vec panic'), deco: '#', indent: 4 },
    c: { line: '//', block: ['/*', '*/'], str: '"\'', kw: set(C_KW), bi: set('NULL printf scanf malloc free std string vector map cout cin endl size_t uint8_t uint32_t int64_t'), pre: true, indent: 4 },
    java: { line: '//', block: ['/*', '*/'], str: '"\'', kw: set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record fun val when object companion data sealed suspend override open internal lateinit'), bi: set('true false null String System Integer List Map println'), deco: '@', indent: 4 },
    cs: { line: '//', block: ['/*', '*/'], str: '"\'', kw: set('abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await record'), bi: set('true false null Console Task List'), indent: 4 },
    php: { line: '//', block: ['/*', '*/'], str: '"\'', kw: set('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public require require_once return static switch throw trait try unset use var while xor yield'), bi: set('true false null TRUE FALSE NULL'), vars: '$', hashComment: true, indent: 4 },
    ruby: { line: '#', str: '"\'', kw: set('alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require attr_accessor puts'), bi: set('true false nil'), vars: '@', indent: 2 },
    lua: { line: '--', block: ['--[[', ']]'], str: '"\'', kw: set('and break do else elseif end for function goto if in local not or repeat return then until while'), bi: set('true false nil print pairs ipairs require table string math'), indent: 2 },
    sh: { line: '#', str: '"\'`', kw: set('if then else elif fi case esac for while until do done in function return local export readonly declare unset shift exit break continue select time source alias set'), bi: set('echo printf cd ls cat grep sed awk find xargs sudo apt systemctl docker git curl wget chmod chown mkdir rm cp mv tar ssh test true false read'), vars: '$', indent: 2 },
    sql: { line: '--', block: ['/*', '*/'], str: '\'"`', kw: set('select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer full on as group by order having limit offset distinct union all exists in is null like between case when then else end begin commit rollback transaction default unique check constraint if returning with recursive pragma'), bi: set('count sum avg min max coalesce now integer text real blob varchar int boolean timestamp date true false'), ci: true, indent: 2 },
    css: { block: ['/*', '*/'], str: '"\'', css: true, indent: 2 },
    yaml: { line: '#', str: '"\'', bi: set('true false null yes no on off ~'), yaml: true, indent: 2 },
    toml: { line: '#', str: '"\'', bi: set('true false'), ini: true, triple: true, indent: 2 },
    ini: { line: '#', str: '"\'', ini: true, semi: true, indent: 2 },
    docker: { line: '#', str: '"\'', kw: set('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS'), vars: '$', indent: 4 },
    conf: { line: '#', str: '"\'', kw: set('server listen location root index proxy_pass return rewrite include upstream reverse_proxy encode file_server tls handle route respond redir log header import'), vars: '$', indent: 4 },
    html: { html: true, indent: 2 },
    xml: { html: true, indent: 2 },
    md: { md: true, indent: 2 },
    text: { indent: 2 },
  };
  const EXT = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', mts: 'ts', json: 'json', jsonc: 'json', webmanifest: 'json', map: 'json',
    py: 'python', pyw: 'python', go: 'go', rs: 'rust', c: 'c', h: 'c', cpp: 'c', cc: 'c', hpp: 'c', cxx: 'c', java: 'java', kt: 'java', kts: 'java', scala: 'java', cs: 'cs',
    php: 'php', rb: 'ruby', lua: 'lua', sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh', env: 'sh', sql: 'sql', css: 'css', scss: 'css', less: 'css',
    yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'conf', service: 'ini', timer: 'ini', properties: 'ini', html: 'html', htm: 'html', vue: 'html', svelte: 'html', xml: 'xml', svg: 'xml',
    md: 'md', markdown: 'md', txt: 'text', log: 'text', csv: 'text',
  };
  function langOf(name) {
    const n = String(name || '').toLowerCase().split('/').pop();
    if (n === 'dockerfile' || n.startsWith('dockerfile.') || n.endsWith('.dockerfile')) return 'docker';
    if (n === 'caddyfile' || n.includes('nginx')) return 'conf';
    if (n === 'makefile' || n === '.bashrc' || n === '.profile' || n === '.zshrc' || n.startsWith('.env')) return 'sh';
    if (n === '.gitignore' || n === '.dockerignore' || n === '.editorconfig' || n === '.npmrc') return 'ini';
    const ext = n.includes('.') ? n.slice(n.lastIndexOf('.') + 1) : '';
    return EXT[ext] || 'text';
  }
  const NAMES = { js: 'JavaScript', ts: 'TypeScript', json: 'JSON', python: 'Python', go: 'Go', rust: 'Rust', c: 'C / C++', java: 'Java / Kotlin', cs: 'C#', php: 'PHP', ruby: 'Ruby', lua: 'Lua', sh: 'Shell', sql: 'SQL', css: 'CSS', yaml: 'YAML', toml: 'TOML', ini: 'INI', docker: 'Dockerfile', conf: 'Конфиг', html: 'HTML', xml: 'XML', md: 'Markdown', text: 'Текст' };

  const isId = (c) => /[\p{L}\p{N}_$]/u.test(c);
  const NUM = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/;

  /** разбор строки обычного языка; state: null | {b:1} (блок-комментарий) | {s:кавычка} (многострочная строка) */
  function generic(L, text, state) {
    const out = [];
    const push = (c, t) => { if (!t) return; const last = out[out.length - 1]; if (last && last[0] === c) last[1] += t; else out.push([c, t]); };
    let i = 0;
    const n = text.length;
    // продолжение многострочных конструкций
    if (state && state.b) {
      const e = text.indexOf(L.block[1]);
      if (e < 0) { push('com', text); return { tokens: out, state }; }
      push('com', text.slice(0, e + L.block[1].length)); i = e + L.block[1].length; state = null;
    } else if (state && state.s) {
      const r = scanStr(text, 0, state.s);
      push('str', text.slice(0, r.end));
      if (!r.closed) return { tokens: out, state };
      i = r.end; state = null;
    }
    // YAML/INI: ключи в начале строки
    if (L.yaml && i === 0) { const m = /^(\s*-?\s*)([^\s:#'"][^:#]*?)(:)(?=\s|$)/.exec(text); if (m) { push('', m[1]); push('key', m[2]); push('pun', m[3]); i = m[0].length; } }
    if (L.ini && i === 0) {
      const sec = /^\s*\[[^\]]*\]/.exec(text); if (sec) { push('ty', sec[0]); i = sec[0].length; }
      else { const m = /^(\s*)([\w.\-"']+)(\s*=)/.exec(text); if (m) { push('', m[1]); push('key', m[2]); push('pun', m[3]); i = m[0].length; } }
    }
    if (L.pre && /^\s*#/.test(text)) { push('meta', text); return { tokens: out, state: null }; }
    let prevSig = '';
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t') { let j = i; while (j < n && (text[j] === ' ' || text[j] === '\t')) j++; push('', text.slice(i, j)); i = j; continue; }
      if (L.block && text.startsWith(L.block[0], i)) {
        const e = text.indexOf(L.block[1], i + L.block[0].length);
        if (e < 0) { push('com', text.slice(i)); return { tokens: out, state: { b: 1 } }; }
        push('com', text.slice(i, e + L.block[1].length)); i = e + L.block[1].length; continue;
      }
      if ((L.line && text.startsWith(L.line, i)) || (L.semi && c === ';' && /^\s*$/.test(text.slice(0, i))) || (L.hashComment && c === '#')) {
        // в shell «#» внутри слова — не комментарий
        if (!(L.line === '#' && i > 0 && !/\s/.test(text[i - 1]) && L === LANGS.sh)) { push('com', text.slice(i)); break; }
      }
      if (L.triple && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
        const q = text.slice(i, i + 3);
        const r = scanStr(text, i + 3, q);
        push('str', text.slice(i, r.end));
        if (!r.closed) return { tokens: out, state: { s: q } };
        i = r.end; prevSig = 'x'; continue;
      }
      if (L.str && L.str.includes(c) && !(c === "'" && L === LANGS.rust)) {
        const r = scanStr(text, i + 1, c);
        // JSON: строка перед «:» — ключ
        let cls = 'str';
        if (L.keys) { let j = r.end; while (text[j] === ' ') j++; if (text[j] === ':') cls = 'key'; }
        push(cls, text.slice(i, r.end));
        if (!r.closed && c === '`') return { tokens: out, state: { s: '`' } };
        i = r.end; prevSig = 'x'; continue;
      }
      if (L.regex && c === '/' && (!prevSig || /[(,=:[!&|?{};+\-*%<>~^]$/.test(prevSig) || /^(return|typeof|case|in|of)$/.test(prevSig))) {
        const m = /^\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\\n])+\/[dgimsuyv]*/.exec(text.slice(i));
        if (m) { push('str', m[0]); i += m[0].length; prevSig = 'x'; continue; }
      }
      if (L.css) {
        const m = /^(?:[.#][\w-]+|@[\w-]+|::?[\w-]+|--[\w-]+|#[\da-fA-F]{3,8}\b)/.exec(text.slice(i));
        if (m) { push(m[0][0] === '@' ? 'kw' : m[0].startsWith('--') ? 'var' : m[0][0] === '#' && /^#[\da-fA-F]+$/.test(m[0]) && prevSig === ':' ? 'num' : 'ty', m[0]); i += m[0].length; prevSig = 'x'; continue; }
        const p = /^([\w-]+)(\s*:)(?!:)/.exec(text.slice(i));
        if (p && !/[{,]\s*$/.test(text.slice(i + p[0].length))) { push('key', p[1]); push('pun', p[2]); i += p[0].length; prevSig = ':'; continue; }
      }
      if (L.vars && c === L.vars) {
        const m = /^[$@](?:\{[^}]*\}|[\w]+|[?#!*@0-9])/.exec(text.slice(i));
        if (m) { push('var', m[0]); i += m[0].length; prevSig = 'x'; continue; }
      }
      if (L.deco && c === L.deco) {
        const m = L.deco === '#' ? /^#!?\[[^\]]*\]/.exec(text.slice(i)) : /^@[\w.]+/.exec(text.slice(i));
        if (m) { push('meta', m[0]); i += m[0].length; continue; }
      }
      if (/\d/.test(c) || (c === '.' && /\d/.test(text[i + 1] || ''))) {
        const m = NUM.exec(text.slice(i));
        if (m && !(i > 0 && isId(text[i - 1]))) { push('num', m[0]); i += m[0].length; prevSig = 'x'; continue; }
      }
      if (isId(c)) {
        let j = i; while (j < n && isId(text[j])) j++;
        if (L === LANGS.ruby && text[j] === '?') j++;
        const w = text.slice(i, j);
        const key = L.ci ? w.toLowerCase() : w;
        let cls = '';
        if (L.kw && L.kw.has(key)) cls = 'kw';
        else if (L.bi && L.bi.has(key)) cls = 'bi';
        else if (/^\s*\(/.test(text.slice(j)) || (L === LANGS.rust && text[j] === '!')) cls = 'fn';
        else if (/^[A-Z][a-z0-9]\w*$/.test(w) && L !== LANGS.sql) cls = 'ty';
        else if (L.yaml || L.ini) cls = 'str';
        push(cls, w); i = j; prevSig = w; continue;
      }
      // знаки
      let j = i + 1;
      while (j < n && /[=+\-*/%<>!&|^~?:.]/.test(text[j]) && /[=+\-*/%<>!&|^~?:.]/.test(c)) j++;
      const t = text.slice(i, j);
      push(/[{}()[\],;]/.test(t) ? 'pun' : 'op', t);
      prevSig = t; i = j;
    }
    return { tokens: out, state: null };
  }
  function scanStr(text, i, q) {
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text.startsWith(q, i)) return { end: i + q.length, closed: true };
      i++;
    }
    return { end: text.length, closed: q.length === 1 && q !== '`' ? true : false };
  }

  /** HTML/XML: теги, атрибуты, комментарии; <script>/<style> — внутри обычный текст (без вложенной подсветки) */
  function html(text, state) {
    const out = [];
    const push = (c, t) => { if (t) out.push([c, t]); };
    let i = 0;
    if (state && state.c) {
      const e = text.indexOf('-->');
      if (e < 0) { push('com', text); return { tokens: out, state }; }
      push('com', text.slice(0, e + 3)); i = e + 3; state = null;
    }
    let inTag = state && state.tag;
    while (i < text.length) {
      if (inTag) {
        const m = /^(\s+)|^([\w:@.#-]+)|^(=)|^("[^"]*"?|'[^']*'?)|^(\/?>)/.exec(text.slice(i));
        if (!m) { push('', text[i]); i++; continue; }
        if (m[1]) push('', m[1]); else if (m[2]) push('attr', m[2]); else if (m[3]) push('op', m[3]); else if (m[4]) push('str', m[4]); else { push('tag', m[5]); inTag = false; }
        i += m[0].length; continue;
      }
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i + 4);
        if (e < 0) { push('com', text.slice(i)); return { tokens: out, state: { c: 1 } }; }
        push('com', text.slice(i, e + 3)); i = e + 3; continue;
      }
      const t = /^<\/?[\w:.-]+|^<![\w]+/.exec(text.slice(i));
      if (t) { push('tag', t[0]); i += t[0].length; inTag = true; continue; }
      const ent = /^&[#\w]+;/.exec(text.slice(i));
      if (ent) { push('num', ent[0]); i += ent[0].length; continue; }
      let j = text.indexOf('<', i + 1); if (j < 0) j = text.length;
      const a = text.indexOf('&', i + 1);
      if (a > 0 && a < j) j = a;
      push('', text.slice(i, j)); i = j;
    }
    return { tokens: out, state: inTag ? { tag: 1 } : null };
  }

  function md(text, state) {
    if (state && state.f) {
      if (/^\s*(```|~~~)/.test(text)) return { tokens: [['meta', text]], state: null };
      return { tokens: [['code', text]], state };
    }
    if (/^\s*(```|~~~)/.test(text)) return { tokens: [['meta', text]], state: { f: 1 } };
    if (/^#{1,6}\s/.test(text)) return { tokens: [['hd', text]], state: null };
    if (/^\s*>/.test(text)) return { tokens: [['com', text]], state: null };
    const out = [];
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(!?\[[^\]]*\]\([^)]*\))|(^\s*(?:[-*+]|\d+\.)\s)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(['', text.slice(last, m.index)]);
      out.push([m[1] ? 'code' : m[2] ? 'bold' : m[3] ? 'em' : m[4] ? 'link' : 'kw', m[0]]);
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(['', text.slice(last)]);
    return { tokens: out, state: null };
  }

  function line(lang, text, state) {
    const L = LANGS[lang] || LANGS.text;
    if (lang === 'text' || text.length > 4000) return { tokens: [['', text]], state: lang === 'text' ? null : state };
    if (L.html) return html(text, state);
    if (L.md) return md(text, state);
    return generic(L, text, state);
  }
  const sameState = (a, b) => (a === b) || (!!a && !!b && a.b === b.b && a.s === b.s && a.c === b.c && a.tag === b.tag && a.f === b.f);
  /** слова для подсказок: ключевые слова и встроенные имена языка */
  function words(lang) { const L = LANGS[lang] || {}; return [...(L.kw || []), ...(L.bi || [])]; }
  const comment = (lang) => { const L = LANGS[lang] || {}; return L.line ? { line: L.line } : L.block ? { block: L.block } : L.html ? { block: ['<!--', '-->'] } : L.css ? { block: ['/*', '*/'] } : null; };

  W.hl = { langOf, line, sameState, words, comment, names: NAMES, conf: (lang) => LANGS[lang] || LANGS.text };
})();
