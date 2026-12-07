// Тест редактора кода в браузере (Playwright): подсветка, ввод, автоотступ и скобки, комментарии, перенос строк,
// отмена, поиск и замена, подсказки, большие файлы. Запуск: node test/editor.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ok = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok -', m); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.setContent('<!doctype html><html><body style="margin:0;background:#000"><div id="e" style="position:relative;width:900px;height:500px"></div></body></html>');
await page.addStyleTag({ path: path.join(ROOT, 'web/css/app.css') });
for (const f of ['core.js', 'code-hl.js', 'code-editor.js']) await page.addScriptTag({ path: path.join(ROOT, 'web/js', f) });
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const make = async (text, lang) => { await page.evaluate(([t, l]) => { if (window.ed) window.ed.destroy(); window.saved = 0; window.ed = new W.CodeEditor(document.getElementById('e'), { text: t, lang: l, onSave: () => { window.saved++; } }); window.ed.focus(); }, [text, lang]); await frame(); };
const val = () => page.evaluate(() => ed.value);
const caret = (a, b = a) => page.evaluate(([x, y]) => { ed.focus(); ed.select(x, y); }, [a, b]);

/* ---------- подсветка ---------- */
const tok = (lang, text, st) => page.evaluate(([l, t, s]) => W.hl.line(l, t, s), [lang, text, st || null]);
let r = await tok('js', 'const x = "привет" + 42; // всё');
ok(r.tokens.some(([c, t]) => c === 'kw' && t === 'const') && r.tokens.some(([c, t]) => c === 'str' && t === '"привет"') && r.tokens.some(([c, t]) => c === 'num' && t === '42') && r.tokens.some(([c, t]) => c === 'com' && t === '// всё'), 'JS: ключевые слова, строки, числа, комментарии');
r = await tok('js', 'a = /re[/]x/g.test(s) / 2');
ok(r.tokens.some(([c, t]) => c === 'str' && t === '/re[/]x/g') && r.tokens.some(([c, t]) => c === 'op' && t === '/'), 'JS: регулярка против деления');
r = await tok('js', 'x = 1; /* начало');
ok(r.state && r.state.b, 'многострочный комментарий: состояние переходит на след. строку');
r = await tok('js', 'конец */ let y', r.state);
ok(r.tokens[0][0] === 'com' && r.tokens.some(([c, t]) => c === 'kw' && t === 'let') && !r.state, '…и закрывается');
r = await tok('python', 'def f(self): return """док');
ok(r.tokens.some(([c, t]) => c === 'kw' && t === 'def') && r.tokens.some(([c, t]) => c === 'fn' && t === 'f') && r.tokens.some(([c, t]) => c === 'bi' && t === 'self') && r.state && r.state.s === '"""', 'Python: def, функция, self, тройные кавычки');
r = await tok('html', '<a href="x">текст</a><!-- к');
ok(r.tokens.some(([c, t]) => c === 'tag' && t === '<a') && r.tokens.some(([c, t]) => c === 'attr' && t === 'href') && r.state && r.state.c, 'HTML: теги, атрибуты, комментарий');
r = await tok('json', '{"ключ": "значение", "n": true}');
ok(r.tokens.some(([c, t]) => c === 'key' && t === '"ключ"') && r.tokens.some(([c, t]) => c === 'str' && t === '"значение"') && r.tokens.some(([c, t]) => c === 'bi' && t === 'true'), 'JSON: ключи отличаются от значений');
r = await tok('sh', 'echo "$HOME" # коммент ${x}');
ok(r.tokens.some(([c]) => c === 'com') && r.tokens.some(([c, t]) => c === 'bi' && t === 'echo'), 'Shell');
r = await tok('yaml', '  name: workspace # c');
ok(r.tokens.some(([c, t]) => c === 'key' && t === 'name'), 'YAML: ключи');
ok(await page.evaluate(() => ['a.py', 'Dockerfile', 'x.tsx', 'Caddyfile', 'main.rs', 'README.md', '.env', 'y.unknown'].map(W.hl.langOf).join()) === 'python,docker,ts,conf,rust,md,sh,text', 'язык по имени файла');

/* ---------- отрисовка ---------- */
await make('function hi() {\n  return "<b>&amp;</b>";\n}\n', 'js');
let html = await page.evaluate(() => ed.view.innerHTML);
ok(/tk-kw">function/.test(html) && /&lt;b&gt;&amp;amp;/.test(html) && !(await page.evaluate(() => !!ed.view.querySelector('b'))), 'строки подсвечены, HTML из файла экранируется');
ok(await page.evaluate(() => ed.gutterIn.children.length === 4 && ed.gutterIn.children[0].textContent === '1'), 'номера строк');

/* ---------- ввод ---------- */
await make('', 'js');
await page.keyboard.type('if (x) {');
ok(await val() === 'if (x) {}', 'автозакрытие скобок');
await page.keyboard.press('Enter');
ok(await val() === 'if (x) {\n  \n}', 'Enter между {} — отступ и закрывающая на своей строке');
await page.keyboard.type('a = [1');
ok(await val() === 'if (x) {\n  a = [1]\n}', 'вложенные скобки');
await page.keyboard.type(']');
ok(await val() === 'if (x) {\n  a = [1]\n}' && (await page.evaluate(() => ed.ta.selectionStart)) === 18, 'закрывающая скобка «перепрыгивается»');
await page.keyboard.press('Enter');
await page.keyboard.type('b');
ok(await val() === 'if (x) {\n  a = [1]\n  b\n}', 'новая строка сохраняет отступ');
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
ok(!(await val()).includes('b\n'), 'Ctrl+Z отменяет (родная история)');
await make('x = "', 'js');
await caret(5);
await page.keyboard.press('Backspace');
ok(await val() === 'x = ', 'Backspace');
await page.keyboard.type('(');
await page.keyboard.press('Backspace');
ok(await val() === 'x = ', 'Backspace удаляет пару скобок');

/* ---------- отступы, комментарии, строки ---------- */
await make('a\nb\nc', 'python');
await caret(0, 3);
await page.keyboard.press('Tab');
ok(await val() === '    a\n    b\nc', 'Tab по выделению — сдвиг строк (Python: 4 пробела)');
await page.keyboard.press('Shift+Tab');
ok(await val() === 'a\nb\nc', 'Shift+Tab — обратно');
await page.keyboard.press('Control+/');
ok(await val() === '# a\n# b\nc', 'Ctrl+/ — комментарий');
await page.keyboard.press('Control+/');
ok(await val() === 'a\nb\nc', 'Ctrl+/ — снять комментарий');
await caret(0);
await page.keyboard.press('Alt+ArrowDown');
ok(await val() === 'b\na\nc', 'Alt+↓ — переместить строку');
await page.keyboard.press('Alt+ArrowUp');
ok(await val() === 'a\nb\nc', 'Alt+↑');
await page.keyboard.press('Shift+Alt+ArrowDown');
ok(await val() === 'a\na\nb\nc', 'Shift+Alt+↓ — дублировать строку');
await page.keyboard.press('Control+Shift+K');
ok(await val() === 'a\nb\nc', 'Ctrl+Shift+K — удалить строку');
await make('def f():', 'python');
await caret(8);
await page.keyboard.press('Enter');
ok(await val() === 'def f():\n    ', 'Python: отступ после двоеточия');
await make('<div></div>', 'html');
await caret(5);
await page.keyboard.press('Enter');
ok(await val() === '<div>\n  \n</div>', 'HTML: Enter между тегами');
await make('    x', 'js');
await caret(5);
await page.keyboard.press('Home');
ok(await page.evaluate(() => ed.ta.selectionStart) === 4, 'Home — к первому символу строки');
await page.keyboard.press('Control+s');
ok(await page.evaluate(() => window.saved) === 1, 'Ctrl+S вызывает сохранение');

/* ---------- скобки ---------- */
await make('f(a, (b))', 'js');
await caret(1);
await frame();
ok(await page.evaluate(() => ed.marks.length === 2 && ed.marks[1].col === 8), 'подсветка парной скобки');

/* ---------- поиск и замена ---------- */
await make('foo bar\nFoo baz\nfoo', 'js');
await page.keyboard.press('Control+f');
await page.keyboard.type('foo');
await frame();
ok(await page.evaluate(() => ed.find.list.length === 3 && ed.findBar.cnt.textContent.includes('из 3')), 'Ctrl+F: найдено 3 без учёта регистра');
await page.click('.ce-ftog[title="С учётом регистра"]');
ok(await page.evaluate(() => ed.find.list.length === 2), 'с учётом регистра — 2');
await page.keyboard.press('Control+h');
await page.fill('.ce-fr', 'qux');
await page.click('.ce-frow button:text("Все")');
ok(await val() === 'qux bar\nFoo baz\nqux', 'заменить все');
await page.evaluate(() => ed.exec('undo'));
ok(await val() === 'foo bar\nFoo baz\nfoo', 'замена отменяется одним Ctrl+Z');
await page.evaluate(() => { ed.find.re = true; ed.find.cs = false; ed.findBar.q.value = 'f(o+)'; ed.find.q = 'f(o+)'; ed.runFind(); ed.findBar.r.value = 'F$1!'; ed.replaceAll(); });
ok(await val() === 'Foo! bar\nFoo! baz\nFoo!', 'регулярное выражение с группой $1');
await page.evaluate(() => ed.closeFind());

/* ---------- подсказки ---------- */
await make('const counterValue = 1;\n', 'js');
await caret(24);
await page.keyboard.type('cou');
await page.waitForTimeout(150);
ok(await page.evaluate(() => !ed.pop.hidden && ed.sug.list[0].label === 'counterValue'), 'подсказка слова из файла');
await page.keyboard.press('Enter');
ok(await val() === 'const counterValue = 1;\ncounterValue', 'Enter — принять подсказку');
await page.keyboard.type(';\nret');
await page.waitForTimeout(150);
ok(await page.evaluate(() => !ed.pop.hidden && ed.sug.list.some((x) => x.label === 'return')), 'ключевые слова языка в подсказках');
await page.keyboard.press('Escape');
ok(await page.evaluate(() => ed.pop.hidden), 'Esc закрывает подсказки');

/* ---------- большой файл ---------- */
const big = await page.evaluate(async () => {
  let s = ''; for (let i = 1; i <= 50000; i++) s += 'const line' + i + ' = "строка ' + i + '"; /* x */\n';
  const t0 = performance.now();
  ed.destroy(); window.ed = new W.CodeEditor(document.getElementById('e'), { text: s, lang: 'js' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t1 = performance.now();
  ed.goTo(45000);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t2 = performance.now();
  ed.focus(); ed.insert('X');
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t3 = performance.now();
  return { open: t1 - t0, jump: t2 - t1, type: t3 - t2, rows: ed.view.children.length, line: ed.view.textContent.includes('line45000') };
});
ok(big.rows < 200 && big.line, '50 000 строк: рисуются только видимые (' + big.rows + ')');
ok(big.open < 1500 && big.jump < 1500 && big.type < 400, 'скорость: открыть ' + Math.round(big.open) + ' мс, прыжок в конец ' + Math.round(big.jump) + ' мс, ввод ' + Math.round(big.type) + ' мс');

/* ---------- только чтение ---------- */
await page.evaluate(() => { ed.destroy(); window.ed = new W.CodeEditor(document.getElementById('e'), { text: 'abc', lang: 'text', readOnly: true }); ed.focus(); });
await page.keyboard.type('zzz');
ok(await val() === 'abc', 'режим только для чтения');
ok(errors.length === 0, 'без ошибок JS ' + errors.join(' | '));
await browser.close();
console.log('ВСЁ ПРОШЛО');
