// Учёба: формат материалов Quizer (тест, карточки, лекция). Разбор ответа ИИ «как есть» (JSON найдётся сам,
// типичные ошибки починятся), нормализация вопросов и проверка ответов — на сервере, чтобы оценка была одна.

/* ---------- терпимый разбор JSON ---------- */
const str = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const arr = (v) => (Array.isArray(v) ? v : null);
const optText = (o) => (o && typeof o === 'object' ? str(o.text ?? o.label ?? o.value ?? o.option) : str(o));

function segmentsOf(text) {
  const t = String(text || '').replace(/^﻿/, '').trim();
  const fences = [...t.matchAll(/```[a-zA-Z]*\s*\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter((s) => /^[[{]/.test(s));
  return (fences.length ? fences : [t]).map((s) => {
    const a = s.search(/[[{]/), b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
    return a >= 0 && b > a ? s.slice(a, b + 1) : s;
  });
}
function escapeNewlinesInStrings(s) {
  let out = '', inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === '\\') { esc = true; out += ch; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') continue;
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else { if (ch === '"') inStr = true; out += ch; }
  }
  return out;
}
const REPAIRS = [
  ['убрал лишние запятые', (s) => s.replace(/,(\s*[}\]])/g, '$1')],
  ['экранировал переносы строк внутри текста', escapeNewlinesInStrings],
  ['убрал комментарии', (s) => s.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')],
  ['заменил типографские кавычки на обычные', (s) => s.replace(/[“”„]/g, '"')],
  ['склеил несколько объектов в список', (s) => (/^\s*\{/.test(s) ? '[' + s.replace(/\}\s*\{/g, '},{') + ']' : s)],
];
const tryParse = (s) => { try { return { ok: true, value: JSON.parse(s) }; } catch (e) { return { ok: false, error: e }; } };
// скобки не закрыты (вне строк) — ответ оборван
function unclosed(s) {
  let depth = 0, inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true; else if (ch === '{' || ch === '[') depth++; else if (ch === '}' || ch === ']') depth--;
  }
  return depth > 0 || inStr;
}
function humanJsonError(msg, seg) {
  if (/Unexpected end|unterminated|end of (data|input)/i.test(msg) || (seg && unclosed(seg))) return 'JSON оборван на середине — похоже, ИИ не дописал ответ. Попроси его продолжить или сгенерировать заново покороче.';
  if (/Unexpected token|Unexpected character|Expected|Bad control/i.test(msg)) return 'В JSON синтаксическая ошибка (лишний или пропущенный символ).';
  return 'Не получилось прочитать JSON.';
}
const looksLikeQuestion = (v) => v && typeof v === 'object' && !v.type && (v.q || v.question) && !v.blocks;
export function parseLoose(text) {
  const segs = segmentsOf(text);
  if (!segs.length || !segs[0].trim()) return { ok: false, error: 'Пусто — вставь JSON, который выдал ИИ' };
  const values = [], fixes = new Set();
  for (const seg of segs) {
    let r = tryParse(seg);
    if (!r.ok) {
      let cur = seg; const applied = [];
      for (const [name, fn] of REPAIRS) {
        const next = fn(cur);
        if (next !== cur) { applied.push(name); cur = next; }
        const t = tryParse(cur);
        if (t.ok) { r = t; applied.forEach((a) => fixes.add(a)); break; }
      }
    }
    if (!r.ok) return { ok: false, error: humanJsonError(String(r.error && r.error.message), seg) };
    // голый массив вопросов — это тест
    if (Array.isArray(r.value) && r.value.length && looksLikeQuestion(r.value[0])) values.push({ type: 'test', questions: r.value });
    else if (Array.isArray(r.value)) values.push(...r.value);
    else values.push(r.value);
  }
  return { ok: true, values, fixes: [...fixes] };
}

/* ---------- вопросы ---------- */
const QTYPE_ALIAS = {
  single: 'single', one: 'single', radio: 'single', choice: 'single', mcq: 'single', select: 'single',
  multiple: 'multiple', multi: 'multiple', checkbox: 'multiple', checkboxes: 'multiple', many: 'multiple',
  truefalse: 'truefalse', true_false: 'truefalse', 'true-false': 'truefalse', tf: 'truefalse', boolean: 'truefalse', bool: 'truefalse', yesno: 'truefalse',
  input: 'input', text: 'input', short: 'input', open: 'input', write: 'input', answer: 'input', number: 'input', numeric: 'input',
  order: 'order', ordering: 'order', sequence: 'order', sort: 'order', arrange: 'order',
  match: 'match', matching: 'match', pairs: 'match', connect: 'match',
  fill: 'fill', blanks: 'fill', cloze: 'fill', gaps: 'fill', fillblanks: 'fill', fill_blanks: 'fill',
  code: 'code', program: 'code', programming: 'code', coding: 'code', codetask: 'code', code_task: 'code',
};
export const QTYPE_NAMES = { single: 'Один ответ', multiple: 'Несколько ответов', truefalse: 'Верно / неверно', input: 'Ввод ответа', order: 'Порядок', match: 'Сопоставление', fill: 'Пропуски' };
function resolveIndex(a, options) {
  if (typeof a === 'number' && Number.isInteger(a)) return a >= 0 && a < options.length ? a : -1;
  const s = str(a);
  if (!s) return -1;
  if (/^\d+$/.test(s)) { const n = +s; return n < options.length ? n : -1; }
  const exact = options.findIndex((o) => o.toLowerCase() === s.toLowerCase());
  if (exact >= 0) return exact;
  if (/^[a-zA-Zа-яА-Я]$/.test(s)) {
    const L = s.toUpperCase();
    let i = 'ABCDEFGHIJ'.indexOf(L); if (i < 0) i = 'АБВГДЕЖЗИК'.indexOf(L);
    return i >= 0 && i < options.length ? i : -1;
  }
  return -1;
}
function toBool(v) {
  if (typeof v === 'boolean') return v;
  const s = str(v).toLowerCase();
  if (['true', 'верно', 'правда', 'да', 'yes', '1', 'истина'].includes(s)) return true;
  if (['false', 'неверно', 'ложь', 'нет', 'no', '0'].includes(s)) return false;
  return null;
}
function normCode(c) {
  if (!c) return null;
  if (typeof c === 'string') return { lang: '', code: c };
  if (typeof c === 'object' && str(c.code)) return { lang: str(c.lang || c.language), code: String(c.code) };
  return null;
}
function inferType(raw, options, ans) {
  if (Array.isArray(raw.tests) && raw.tests.length) return 'code';
  if (raw.pairs || raw.matches) return 'match';
  if ((raw.items || raw.sequence) && !options) return 'order';
  if (/\{\{.+?\}\}/.test(str(raw.q ?? raw.question ?? raw.text))) return 'fill';
  if (options) return Array.isArray(ans) ? 'multiple' : 'single';
  if (typeof ans === 'boolean') return 'truefalse';
  return 'input';
}
export function normalizeQuestion(raw, n) {
  const E = [], W = [];
  if (!raw || typeof raw !== 'object') return { errors: ['должен быть объектом { … }'], warnings: [] };
  let options = arr(raw.options ?? raw.choices ?? raw.variants);
  const optObjs = options && options.some((o) => o && typeof o === 'object') ? options : null;
  if (options) options = options.map(optText);
  let ans = raw.answer ?? raw.answers ?? raw.correct ?? raw.correctAnswer ?? raw.correct_answer ?? raw.right;
  if (ans === undefined && optObjs) {
    const idx = optObjs.map((o, i) => (o && (o.correct === true || o.isCorrect === true || o.right === true) ? i : -1)).filter((i) => i >= 0);
    if (idx.length) ans = idx.length === 1 && !String(raw.type || '').startsWith('multi') ? idx[0] : idx;
  }
  const typeKey = str(raw.type).toLowerCase().replace(/\s/g, '');
  let type = QTYPE_ALIAS[typeKey];
  if (typeKey && !type) W.push('неизвестный тип «' + raw.type + '» — определил сам');
  if (!type) type = inferType(raw, options, ans);
  if (type === 'code') return { errors: ['задачи с кодом здесь не проверяются — оставь их в Quizer'], warnings: [] };
  const q = {
    id: str(raw.id) || 'q' + n, type,
    text: str(raw.q ?? raw.question ?? raw.text ?? raw.prompt ?? raw.title),
    hint: str(raw.hint), explanation: str(raw.explanation ?? raw.explain ?? raw.why ?? raw.comment ?? raw.rationale),
    topic: str(raw.topic ?? raw.tag ?? raw.category ?? raw.section), code: normCode(raw.code),
  };
  switch (type) {
    case 'single': {
      if (!options || options.length < 2) { E.push('нужен массив options минимум из 2 вариантов'); break; }
      q.options = options;
      const a = resolveIndex(Array.isArray(ans) ? ans[0] : ans, options);
      if (a < 0) E.push('answer должен быть номером правильного варианта (с 0) или его текстом');
      q.answer = a;
      break;
    }
    case 'multiple': {
      if (!options || options.length < 2) { E.push('нужен массив options минимум из 2 вариантов'); break; }
      q.options = options;
      const list = (Array.isArray(ans) ? ans : ans == null ? [] : [ans]).map((x) => resolveIndex(x, options));
      if (!list.length || list.some((x) => x < 0)) E.push('answer должен быть массивом номеров правильных вариантов, например [0, 2]');
      q.answer = [...new Set(list.filter((x) => x >= 0))].sort((a, b) => a - b);
      break;
    }
    case 'truefalse': { const b = toBool(ans); if (b === null) E.push('answer должен быть true или false'); q.answer = b; break; }
    case 'input': {
      let acc = (Array.isArray(ans) ? ans : ans == null ? [] : [ans]).map(str).filter(Boolean);
      const extra = arr(raw.accept ?? raw.alternatives ?? raw.accepted);
      if (extra) acc = acc.concat(extra.map(str).filter(Boolean));
      if (!acc.length) E.push('нужен answer — правильный ответ (строка или массив вариантов)');
      q.accepted = [...new Set(acc)];
      if (typeof raw.tolerance === 'number') q.tolerance = Math.abs(raw.tolerance);
      if (raw.caseSensitive === true) q.caseSensitive = true;
      break;
    }
    case 'order': {
      let items = arr(raw.items ?? raw.sequence ?? raw.order);
      if (!items && options && Array.isArray(ans) && ans.length === options.length) items = ans.map((i) => options[resolveIndex(i, options)]);
      if (!items && options) items = options;
      items = (items || []).map(optText).filter(Boolean);
      if (items.length < 2) E.push('нужен массив items — элементы в ПРАВИЛЬНОМ порядке (минимум 2)');
      q.items = items;
      break;
    }
    case 'match': {
      const src = raw.pairs ?? raw.matches ?? raw.match;
      let pairs = [];
      if (Array.isArray(src)) pairs = src.map((p) => (Array.isArray(p) ? [optText(p[0]), optText(p[1])] : p && typeof p === 'object' ? [str(p.left ?? p.a ?? p.term ?? p.key ?? p.from), str(p.right ?? p.b ?? p.definition ?? p.value ?? p.to)] : null)).filter(Boolean);
      else if (src && typeof src === 'object') pairs = Object.entries(src).map(([k, v]) => [str(k), optText(v)]);
      pairs = pairs.filter((p) => p[0] && p[1]);
      if (pairs.length < 2) E.push('нужен массив pairs вида [["слева","справа"], …] минимум из 2 пар');
      q.pairs = pairs;
      const extra = arr(raw.extra ?? raw.distractors);
      q.extra = extra ? extra.map(optText).filter(Boolean) : [];
      break;
    }
    case 'fill': {
      let text = q.text;
      if (!/\{\{.+?\}\}/.test(text) && /_{3,}/.test(text) && Array.isArray(ans)) { let i = 0; text = text.replace(/_{3,}/g, () => '{{' + (Array.isArray(ans[i]) ? ans[i++].join('|') : str(ans[i++])) + '}}'); }
      const parts = text.split(/\{\{(.+?)\}\}/), blanks = [];
      for (let i = 1; i < parts.length; i += 2) blanks.push(parts[i].split('|').map((s) => s.trim()).filter(Boolean));
      if (!blanks.length || blanks.some((b) => !b.length)) E.push('в тексте нужны пропуски вида {{ответ}} или {{ответ|вариант}}');
      q.text = text; q.parts = parts.map((p, i) => (i % 2 ? '' : p)); q.blanks = blanks;
      q.prompt = str(raw.instruction ?? raw.task);
      break;
    }
  }
  if (!q.text && type !== 'fill') E.push('нет текста вопроса (поле q)');
  if (!q.explanation) W.push('нет объяснения');
  return { q, errors: E, warnings: W };
}

/* ---------- лекция → markdown-заметка (термины и слова — строки «лицо :: оборот», они станут карточками) ---------- */
const CALLOUT = { info: 'info', note: 'info', tip: 'tip', warning: 'warning', mistake: 'warning', danger: 'warning', important: 'important', example: 'example', remember: 'tip' };
const oneLine = (s) => String(s || '').replace(/\s*\n\s*/g, ' ').trim();
const quoteLines = (s) => String(s || '').split('\n').map((l) => '> ' + l).join('\n');
function blockMd(raw) {
  if (typeof raw === 'string') return raw;
  if (!raw || typeof raw !== 'object') return null;
  let kind = str(raw.kind ?? raw.block).toLowerCase() || (raw.q || raw.question ? 'question' : str(raw.type).toLowerCase());
  const text = str(raw.text ?? raw.content ?? raw.md ?? raw.body);
  const alias = { h: 'heading', h2: 'heading', h3: 'heading', title: 'heading', header: 'heading', section: 'heading', paragraph: 'text', p: 'text', markdown: 'text', md: 'text', ul: 'list', ol: 'list', bullets: 'list', points: 'list',
    note: 'callout', tip: 'callout', warning: 'callout', important: 'callout', example: 'callout', remember: 'callout', info: 'callout', mistake: 'callout', math: 'formula', latex: 'formula', equation: 'formula',
    img: 'image', picture: 'image', definition: 'term', glossary: 'term', words: 'vocab', vocabulary: 'vocab', phrases: 'vocab', quiz: 'question', check: 'question', hr: 'divider', separator: 'divider',
    conclusion: 'summary', keypoints: 'summary', takeaways: 'summary', recap: 'summary', blockquote: 'quote' };
  const orig = kind; kind = alias[kind] || kind;
  switch (kind) {
    case 'heading': return (+raw.level === 3 || orig === 'h3' ? '### ' : '## ') + oneLine(text || str(raw.title));
    case 'text': return text || null;
    case 'list': { const items = (arr(raw.items ?? raw.points) || []).map(str).filter(Boolean); return (str(raw.title) ? '**' + str(raw.title) + '**\n\n' : '') + items.map((x, i) => (raw.ordered || orig === 'ol' ? i + 1 + '. ' : '- ') + oneLine(x)).join('\n'); }
    case 'callout': { const st = CALLOUT[str(raw.style ?? raw.variant ?? raw.tone).toLowerCase()] || CALLOUT[orig] || 'info'; return '> [!' + st + ']' + (str(raw.title) ? ' ' + oneLine(raw.title) : '') + '\n' + quoteLines(text); }
    case 'code': return (str(raw.caption ?? raw.title) ? '*' + str(raw.caption ?? raw.title) + '*\n' : '') + '```' + str(raw.lang ?? raw.language) + '\n' + String(raw.code ?? raw.text ?? '').replace(/\n$/, '') + '\n```';
    case 'formula': return '```tex\n' + str(raw.tex ?? raw.latex ?? raw.formula ?? raw.text) + '\n```' + (str(raw.caption) ? '\n*' + str(raw.caption) + '*' : '');
    case 'image': { const src = str(raw.src ?? raw.url ?? raw.image); return /^https?:\/\//.test(src) ? '![' + oneLine(raw.caption || raw.alt || '') + '](' + src + ')' : null; }
    case 'table': {
      const headers = (arr(raw.headers ?? raw.columns) || []).map(str);
      const rows = (arr(raw.rows) || []).map((r) => (Array.isArray(r) ? r.map(str) : r && typeof r === 'object' ? Object.values(r).map(str) : [str(r)]));
      if (!rows.length) return null;
      const w = Math.max(headers.length, ...rows.map((r) => r.length)), cell = (x) => oneLine(x).replace(/\|/g, '\\|');
      const head = headers.length ? headers : Array(w).fill(' ');
      return [head, Array(w).fill('---'), ...rows].map((r) => '| ' + Array.from({ length: w }, (_, i) => cell(r[i] ?? '')).join(' | ') + ' |').join('\n');
    }
    case 'quote': return quoteLines(text) + (str(raw.author) ? '\n> — ' + str(raw.author) : '');
    case 'term': { const t = str(raw.term ?? raw.word ?? raw.title), d = str(raw.definition ?? raw.text ?? raw.meaning); return t && d ? oneLine(t) + ' :: ' + oneLine(d) : null; }
    case 'vocab': {
      const items = (arr(raw.items ?? raw.words) || []).map((it) => (Array.isArray(it) ? { word: str(it[0]), translation: str(it[1]) } : it && typeof it === 'object' ? { word: str(it.word ?? it.term ?? it.phrase), translation: str(it.translation ?? it.meaning ?? it.ru), example: str(it.example) } : null)).filter((x) => x && x.word && x.translation);
      return (str(raw.title) ? '**' + str(raw.title) + '**\n\n' : '') + items.map((x) => '- ' + oneLine(x.word) + ' :: ' + oneLine(x.translation) + (x.example ? ' — *' + oneLine(x.example) + '*' : '')).join('\n');
    }
    case 'summary': { const p = (arr(raw.points ?? raw.items) || []).map(str).filter(Boolean); return '> [!tip] ' + (str(raw.title) || 'Главное') + '\n' + quoteLines(p.length ? p.map((x) => '- ' + oneLine(x)).join('\n') : text); }
    case 'divider': return '---';
    case 'question': {
      const r = normalizeQuestion({ ...raw, kind: undefined }, 'b');
      if (r.errors.length) return null;
      return '> [!question] ' + oneLine(r.q.type === 'fill' ? r.q.parts.join('___') : r.q.text) + (r.q.options ? '\n' + r.q.options.map((o, i) => '> ' + 'ABCDEFGHIJ'[i] + ') ' + oneLine(o)).join('\n') : '') +
        '\n>\n> **Ответ:** ' + oneLine(correctText(r.q)) + (r.q.explanation ? '\n> ' + oneLine(r.q.explanation) : '');
    }
  }
  return text || null;
}
export function lectureMarkdown(raw) {
  let blocks = arr(raw.blocks) || arr(raw.content) || [];
  const sections = arr(raw.sections);
  if (sections) for (const s of sections) { if (!s || typeof s !== 'object') continue; if (str(s.title)) blocks.push({ kind: 'heading', text: str(s.title) }); (arr(s.blocks) || arr(s.content) || []).forEach((b) => blocks.push(b)); }
  const parts = [];
  if (str(raw.description)) parts.push('*' + oneLine(raw.description) + '*');
  for (const b of blocks) { const md = blockMd(b); if (md) parts.push(md); }
  return parts.join('\n\n') + '\n';
}

/* ---------- материал целиком ---------- */
function detectType(raw) {
  const t = str(raw.type).toLowerCase();
  if (['lecture', 'лекция', 'lesson', 'урок', 'article', 'notes'].includes(t)) return 'lecture';
  if (['test', 'тест', 'quiz', 'exam', 'экзамен', 'квиз'].includes(t)) return 'test';
  if (['cards', 'flashcards', 'deck', 'карточки', 'колода', 'anki'].includes(t)) return 'cards';
  if (raw.blocks || raw.sections || (raw.content && Array.isArray(raw.content))) return 'lecture';
  if (raw.cards || raw.flashcards) return 'cards';
  if (raw.questions) return 'test';
  return null;
}
export function normalizeCards(src) {
  const warnings = [], out = [], seen = new Set();
  (src || []).forEach((rc, i) => {
    let c = null;
    if (Array.isArray(rc)) c = { front: str(rc[0]), back: str(rc[1]), example: str(rc[2]) };
    else if (rc && typeof rc === 'object') c = { front: str(rc.front ?? rc.q ?? rc.question ?? rc.term ?? rc.word ?? rc.side1 ?? rc.a), back: str(rc.back ?? rc.answer ?? rc.definition ?? rc.translation ?? rc.meaning ?? rc.side2 ?? rc.b), example: str(rc.example ?? rc.note ?? rc.context), hint: str(rc.hint) };
    else if (typeof rc === 'string' && /\s[—–-]\s|::|\t/.test(rc)) { const p = rc.split(/\s[—–-]\s|::|\t/); c = { front: p[0].trim(), back: p.slice(1).join(' — ').trim() }; }
    if (!c || !c.front || !c.back) { warnings.push('карточка ' + (i + 1) + ' пропущена: нужны front и back'); return; }
    if (c.front.length > 1000 || c.back.length > 4000) { warnings.push('карточка ' + (i + 1) + ' пропущена: слишком длинная'); return; }
    const k = c.front.toLowerCase();
    if (seen.has(k)) { warnings.push('карточка «' + c.front.slice(0, 40) + '» повторяется — взял первую'); return; }
    seen.add(k);
    out.push({ front: c.front, back: c.back, example: c.example || '', hint: c.hint || '' });
  });
  return { cards: out, warnings };
}
/** сырой объект → { item, errors, warnings } */
export function normalizeItem(raw) {
  const errors = [], warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { errors: ['ожидался объект { … }'], warnings, label: '?' };
  const type = detectType(raw), label = str(raw.title) || '(без названия)';
  if (!type) return { errors: ['не понял, что это: нужно поле "type": "lecture", "test" или "cards"'], warnings, label };
  const item = {
    type, title: (str(raw.title) || { test: 'Тест без названия', cards: 'Карточки без названия', lecture: 'Лекция без названия' }[type]).slice(0, 200),
    subject: (str(raw.subject ?? raw.course ?? raw.category) || 'Разное').slice(0, 80),
    description: str(raw.description ?? raw.summary ?? raw.subtitle).slice(0, 2000), lang: str(raw.lang ?? raw.language).slice(0, 20),
  };
  if (type === 'cards') {
    const src = arr(raw.cards ?? raw.flashcards ?? raw.items) || [];
    if (!src.length) errors.push('нет карточек: нужен массив cards');
    const r = normalizeCards(src);
    warnings.push(...r.warnings);
    if (src.length && !r.cards.length) errors.push('ни одну карточку не удалось прочитать');
    if (r.cards.length > 5000) errors.push('больше 5000 карточек в одной колоде — раздели её');
    item.cards = r.cards;
    item.reverse = raw.reverse === true || raw.both === true || raw.twoWay === true;
  } else if (type === 'test') {
    const qs = arr(raw.questions) || [];
    if (!qs.length) errors.push('нет вопросов: нужен массив questions');
    if (qs.length > 1000) errors.push('больше 1000 вопросов в одном тесте — раздели его');
    const seen = new Set(), out = [];
    let noExpl = 0;
    qs.slice(0, 1000).forEach((rq, i) => {
      const r = normalizeQuestion(rq, i + 1);
      if (r.errors.length) { warnings.push('вопрос ' + (i + 1) + ' пропущен: ' + r.errors.join('; ')); return; }
      r.warnings.forEach((w) => (w === 'нет объяснения' ? noExpl++ : warnings.push('вопрос ' + (i + 1) + ': ' + w)));
      let id = r.q.id.slice(0, 40); while (seen.has(id)) id += '_'; seen.add(id); r.q.id = id;
      out.push(r.q);
    });
    if (noExpl) warnings.push('у ' + noExpl + ' вопр. нет объяснения — учиться будет сложнее');
    if (qs.length && !out.length) errors.push('ни один вопрос не удалось прочитать');
    item.questions = out;
    const tl = +(raw.timeLimit ?? raw.time_limit ?? raw.minutes);
    item.timeLimit = tl > 0 && tl <= 600 ? Math.round(tl) : null;
  } else {
    item.markdown = lectureMarkdown(raw);
    if (item.markdown.trim().length < 2) errors.push('нет содержимого: нужен массив blocks');
  }
  return { item: errors.length ? null : item, errors, warnings, label, type };
}

/* ---------- проверка ответов ---------- */
const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е').replace(/[«»“”"'`]/g, '').replace(/\s+/g, ' ').trim().replace(/[.!?;,:]+$/, '').trim();
const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const toNum = (s) => { const t = String(s).replace(/\s/g, '').replace(',', '.'); return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? parseFloat(t) : NaN; };
function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length; if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
export function gradeText(resp, accepted, opts = {}) {
  const r = String(resp == null ? '' : resp).trim().slice(0, 2000);
  if (!r) return { status: 'wrong', score: 0 };
  const cs = opts.caseSensitive, nr = cs ? r.replace(/\s+/g, ' ') : norm(r);
  for (const a of accepted) if ((cs ? a.trim().replace(/\s+/g, ' ') : norm(a)) === nr) return { status: 'correct', score: 1 };
  const rn = toNum(r);
  if (!isNaN(rn)) for (const a of accepted) { const an = toNum(a); if (!isNaN(an) && Math.abs(an - rn) <= (opts.tolerance || 1e-9)) return { status: 'correct', score: 1 }; }
  if (cs) return { status: 'wrong', score: 0 };
  for (const a of accepted) if (strip(norm(a)) === strip(nr)) return { status: 'correct', score: 1, note: 'Засчитано! Но обрати внимание на написание: «' + a + '»' };
  for (const a of accepted) {
    if (!isNaN(toNum(a))) continue;
    const na = strip(norm(a)), allowed = na.length >= 10 ? 2 : na.length >= 4 ? 1 : 0;
    if (allowed && lev(strip(nr), na) <= allowed) return { status: 'partial', score: 0.5, note: 'Почти! Похоже на опечатку — правильно: «' + a + '»' };
  }
  return { status: 'wrong', score: 0 };
}
const statusOf = (score) => (score >= 0.999 ? 'correct' : score > 0 ? 'partial' : 'wrong');
const isPerm = (r, n) => Array.isArray(r) && r.length === n && r.every((x) => Number.isInteger(x) && x >= 0 && x < n) && new Set(r).size === n;
/**
 * Ответ: single — индекс; multiple — индексы; truefalse — true/false; input — строка; order — исходные индексы в порядке
 * ученика; match — для каждой левой части индекс в списке правых (пары, затем extra); fill — строки по пропускам.
 */
export function grade(q, r) {
  if (r == null) return { status: 'skipped', score: 0 };
  switch (q.type) {
    case 'single': case 'truefalse': return r === q.answer ? { status: 'correct', score: 1 } : { status: Number.isInteger(r) || typeof r === 'boolean' ? 'wrong' : 'skipped', score: 0 };
    case 'multiple': {
      if (!Array.isArray(r) || !r.length) return { status: 'skipped', score: 0 };
      const right = new Set(q.answer), mine = [...new Set(r.filter(Number.isInteger))];
      const hit = mine.filter((i) => right.has(i)).length, miss = mine.length - hit;
      if (hit === right.size && !miss) return { status: 'correct', score: 1 };
      const score = Math.min(0.99, Math.max(0, (hit - miss) / right.size));
      return { status: statusOf(score), score };
    }
    case 'input': return String(r).trim() ? gradeText(r, q.accepted, q) : { status: 'skipped', score: 0 };
    case 'order': { if (!isPerm(r, q.items.length)) return { status: 'skipped', score: 0 }; const ok = r.filter((v, i) => v === i).length / r.length; return { status: statusOf(ok), score: ok }; }
    case 'match': {
      const n = q.pairs.length, total = n + (q.extra || []).length;
      if (!Array.isArray(r) || r.length !== n || r.some((x) => !Number.isInteger(x) || x < 0 || x >= total)) return { status: 'skipped', score: 0 };
      const ok = r.filter((v, i) => v === i).length / n;
      return { status: statusOf(ok), score: ok };
    }
    case 'fill': {
      if (!Array.isArray(r) || !r.some((x) => String(x || '').trim())) return { status: 'skipped', score: 0 };
      const notes = []; let sum = 0;
      const per = q.blanks.map((alts, i) => { const g = gradeText(r[i], alts, q); sum += g.score; if (g.note) notes.push(g.note); return g.status; });
      const score = sum / q.blanks.length;
      return { status: statusOf(score), score, per, note: notes.join(' ') || undefined };
    }
  }
  return { status: 'wrong', score: 0 };
}
export function correctText(q) {
  switch (q.type) {
    case 'single': return q.options[q.answer];
    case 'multiple': return q.answer.map((i) => q.options[i]).join('; ');
    case 'truefalse': return q.answer ? 'Верно' : 'Неверно';
    case 'input': return q.accepted.join(' / ');
    case 'order': return q.items.join(' → ');
    case 'match': return q.pairs.map((p) => p[0] + ' — ' + p[1]).join('; ');
    case 'fill': return q.blanks.map((b) => b[0]).join(' | ');
  }
  return '';
}
/** текст вопроса без пропусков-ответов — для карточки «работы над ошибками» */
export const questionText = (q) => (q.type === 'fill' ? q.parts.map((p, i) => p + (i < q.blanks.length ? '___' : '')).join('') : q.text);
