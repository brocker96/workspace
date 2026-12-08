// Визуальный аудит: все экраны × телефоны / планшет / ПК. Автопроверки вёрстки:
//  • страница шире экрана (горизонтальная прокрутка);
//  • элемент вылез за край экрана или обрезан родителем (overflow: hidden), а не прокручиваемой полосой;
//  • текст обрезан без многоточия;
//  • кнопка / поле перекрыты чем-то другим (в точке центра сверху чужой элемент);
//  • мелкие кнопки на телефоне (< 28 px).
// Запуск: node test/visual.mjs            — проверки; падает, если что-то нашлось
//         SHOTS=папка node test/visual.mjs — ещё и скриншоты всех экранов (для глаз)
//         ONLY=monitor,ai VP=390 node test/visual.mjs — часть экранов / размеров
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OFF = +(process.env.OFF || 0), PORT = 8843 + OFF, LLM = 9352 + OFF, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-visual-'));
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- поддельный Claude: длинный ответ с кодом, таблицей и ссылкой ---------- */
const ev = (e, d) => 'event: ' + e + '\ndata: ' + JSON.stringify(d) + '\n\n';
const LONG = 'Смотри, бро, вот что с сервером:\n\n## Обновления\n\n176 обновлений безопасности. Поставь так:\n\n```bash\nsudo apt update && sudo apt upgrade -y && sudo apt autoremove -y && sudo needrestart -r a && echo "готово, перезагрузка не нужна"\n```\n\n| Пакет | Было | Стало |\n|---|---|---|\n| openssh-server | 1:9.6p1-3ubuntu13.5 | 1:9.6p1-3ubuntu13.14 |\n| linux-image-generic-hwe-24.04 | 6.8.0-88 | 6.8.0-90 |\n\nПодробности: https://ubuntu.com/security/notices/USN-7000-1-очень-длинная-ссылка-без-пробелов-которая-не-должна-ломать-вёрстку\n\nСлово-без-пробелов: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const llm = http.createServer(async (req, res) => {
  for await (const _ of req); // eslint-disable-line no-unused-vars
  if (req.url.startsWith('/a/v1/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }] })); }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 900 } } }));
  res.write(ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
  res.write(ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: LONG } }));
  res.end(ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 300 } }));
}).listen(LLM, '127.0.0.1');

let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '', TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); llm.close(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c === 2) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 300 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });

/* ---------- данные «как в жизни», с длинными строками ---------- */
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const n1 = await api('POST', 'notes', { title: 'Workspace — план на зиму и очень длинное название заметки, которое не влезет', folder: 'Проекты', body: '# План\n\n- [ ] бэкапы #сервер #очень-длинный-тег-без-пробелов\n- [x] шлюз\n\n```bash\nsudo apt update && sudo apt upgrade -y && sudo apt autoremove -y\n```\n\n[[Сервер]]' });
await api('POST', 'notes', { title: 'Сервер', folder: 'Проекты', body: 'VPS 2 ядра, 4 ГБ. https://example.com/очень/длинный/путь/без/пробелов/который/может/вылезти/за/экран/телефона' });
const proj = await api('POST', 'tasks/projects', { name: 'Workspace', color: '#3b82f6' });
await api('POST', 'tasks', { title: 'Продлить домен brocker96.bio до конца года и проверить DNS-записи для почты', due: day(-1), priority: 3, project: proj.id || (proj.project && proj.project.id) });
await api('POST', 'tasks', { title: 'Купить билеты', due: day(0), priority: 2 });
await api('POST', 'tasks', { title: 'Разобрать инциденты', due: day(3) });
await api('POST', 'learn/import', { text: JSON.stringify([{ type: 'cards', title: 'English — неправильные глаголы (полный список с примерами)', subject: 'Английский', cards: [['to run', 'бежать', 'I run every morning'], ['to read', 'читать']] }]) });
await api('POST', 'monitor/checks', { kind: 'http', name: 'Сам Workspace', target: BASE + '/api/state', interval: 30 });
await api('POST', 'monitor/checks', { kind: 'http', name: 'Мёртвый сайт с очень длинным названием проверки', target: 'http://127.0.0.1:59998/очень/длинный/адрес', interval: 30, cfg: { retries: 1, timeout: 2 } });
await api('POST', 'guests', { username: 'vasya_the_longest_guest_name', note: 'Друг из Казахстана, у которого очень длинная заметка' });
await api('PUT', 'ai/providers/anthropic', { key: 'sk-ant-visual-1234', base: 'http://127.0.0.1:' + LLM + '/a' });
for (const [n, p] of [['iPhone Вадима', 'ios'], ['Ноутбук для работы и учёбы', 'windows']]) await api('POST', 'vpn/devices', { name: n, platform: p });
// инциденты — как на живом сервере
const db = new DatabaseSync(path.join(DATA, 'workspace.sqlite'));
const now = Date.now();
db.prepare('INSERT INTO alerts (key, level, title, text, ts) VALUES (?, ?, ?, ?, ?)').run('sys:updates', 'info', 'Обновления безопасности: 176', 'Всего доступно: 240\nУстановить: sudo apt update && sudo apt upgrade -y', now - 3e5);
db.prepare('INSERT INTO alerts (key, level, title, text, ts) VALUES (?, ?, ?, ?, ?)').run('sys:disk', 'crit', 'Диск почти заполнен: /var/lib/workspace/files/very-long-folder-name', 'Свободно 1,2 ГБ из 47,4 ГБ', now - 6e5);
db.prepare('INSERT INTO alerts (key, level, title, text, ts, resolved) VALUES (?, ?, ?, ?, ?, ?)').run('ssh:brute', 'warn', 'Подбор пароля SSH: 37 попыток за 10 мин', 'Больше всех: 77.239.124.216 ×35, 213.189.26.81 ×1, 147.90.88.14 ×1\nСовет: вход только по ключу и fail2ban.', now - 9e5, now - 9e5);
db.close();
await sleep(300);

const noteId = n1.id || (n1.note && n1.note.id);
const L = await api('GET', 'learn'); const learnId = ((L.items || [])[0] || {}).id;

/* ---------- экраны ---------- */
const VPS = [
  { n: '360', w: 360, h: 740, phone: true }, { n: '375', w: 375, h: 667, phone: true }, { n: '390', w: 390, h: 844, phone: true },
  { n: '768', w: 768, h: 1024, phone: true }, { n: '1280', w: 1280, h: 800 }, { n: '1920', w: 1920, h: 1080 },
].filter((v) => !process.env.VP || process.env.VP.split(',').includes(v.n));
const openAi = async (p) => { await p.evaluate(() => W.ai.drawer()); await p.locator('.ai-drawer.open, .ai-dr.open, .open textarea').first().waitFor({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(500); };
const SCREENS = [
  ['home', '#/'], ['monitor', '#/m/monitor'], ['monitor-checks', '#/m/monitor/checks'], ['monitor-alerts', '#/m/monitor/alerts'], ['monitor-rules', '#/m/monitor/rules'],
  ['ai', '#/m/ai'], ['notes', '#/m/notes'], ['tasks', '#/m/tasks'], ['code', '#/m/code'], ['terminal', '#/m/terminal'], ['files', '#/m/files'],
  ['servers', '#/m/servers'], ['mail', '#/m/mail'], ['vault', '#/m/vault'], ['vpn', '#/m/vpn'], ['learn', '#/m/learn'],
  ...['security', 'access', 'sessions', 'guests', 'telegram', 'log', 'about'].map((t) => ['settings-' + t, '#/settings/' + t]),
  ['ai-drawer', '#/m/monitor', openAi],
  ['ai-drawer-chat', '#/m/monitor', async (p) => { await openAi(p); const ta = p.locator('.open textarea').first(); await ta.fill('Что с сервером? Разбери инциденты и скажи что делать'); await ta.press('Enter'); await p.getByText('Слово-без-пробелов').first().waitFor({ timeout: 8000 }).catch(() => {}); await p.waitForTimeout(600); }],
  ['note-open', '#/m/notes/' + noteId], ['learn-item', '#/m/learn/i' + learnId], ['learn-review', '#/m/learn/review'],
  ['task-open', '#/m/tasks', async (p) => { await p.locator('.td-title, .td-row b, .td-t').first().click().catch(() => {}); await p.waitForTimeout(600); }],
  ['vpn-device', '#/m/vpn', async (p) => { await p.getByRole('button', { name: /QR|Подключить|Ссылка/ }).first().click().catch(() => {}); await p.waitForTimeout(700); }],
  ['palette', '#/', async (p) => { await p.evaluate(() => W.palette()); await p.waitForTimeout(400); }],
  ['add-check', '#/m/monitor/checks', async (p) => { await p.evaluate(() => W.addCheck('http')); await p.waitForTimeout(500); }],
  ['guest-invite', '#/settings/guests', async (p) => { await p.getByRole('button', { name: 'Пригласить' }).first().click(); await p.waitForTimeout(500); }],
  ['more', '#/', async (p, vp) => { if (!vp.phone || vp.w > 820) return 'skip'; await p.locator('.tabbar .tab', { hasText: 'Ещё' }).click(); await p.waitForTimeout(500); }],
  ['login', '#/login', async (p) => { await p.context().clearCookies(); await p.reload(); await p.waitForTimeout(800); }],
].filter(([n]) => !ONLY.length || ONLY.some((o) => n.startsWith(o)));

/* ---------- детектор (в странице) ---------- */
function detect([phone, mode]) {
  const vw = document.documentElement.clientWidth, vh = innerHeight, out = [];
  const name = (el) => { const c = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''; const t = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40); return el.tagName.toLowerCase() + (c ? '.' + c : '') + (t ? ' «' + t + '»' : ''); };
  const shown = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || +cs.opacity === 0) return null; return r; };
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const content = (el) => ownText(el) || /^(BUTTON|INPUT|SELECT|TEXTAREA|IMG|A|svg|CANVAS|KBD|CODE)$/i.test(el.tagName);
  if (document.documentElement.scrollWidth > vw + 1) out.push(['страница шире экрана', 'scrollWidth ' + document.documentElement.scrollWidth + ' > ' + vw]);
  const all = [...document.querySelectorAll('body *')].filter((el) => !el.closest('[hidden], script, style, template, .sr-only, [aria-hidden="true"]'));
  for (const el of all) {
    const r = shown(el); if (!r || !content(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed' && cs.pointerEvents === 'none') continue;
    // ближайший обрезающий предок
    let a = el.parentElement, clip = null, scroll = false;
    while (a && a !== document.body && a !== document.documentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { clip = a; scroll = /auto|scroll/.test(s.overflowX) || /auto|scroll/.test(s.overflowY); break; }
      if (s.position === 'fixed') break;
      a = a.parentElement;
    }
    const cr = clip ? clip.getBoundingClientRect() : { left: 0, right: vw };
    if (!scroll) {
      const over = Math.max(r.right - Math.min(cr.right, clip ? 1e9 : vw), Math.max(cr.left, 0) - r.left);
      if (over > 2) out.push([clip ? 'обрезано родителем' : 'вылезло за экран', name(el) + ' на ' + Math.round(over) + 'px' + (clip ? ' (в ' + name(clip) + ')' : '')]);
    } else if (clip && r.right > vw + 2 && cr.right > vw + 2) out.push(['прокрутка шире экрана', name(clip)]);
    else if (clip && r.right > cr.right + 2) {
      // вылезло вбок внутри колонки, которая прокручивается вниз (а не задуманная лента вбок, код или таблица)
      const s = getComputedStyle(clip);
      const strip = !/auto|scroll/.test(s.overflowY) || clip.tagName === 'PRE' || /tbl|table/.test(clip.className) || (s.display.includes('flex') && !s.flexDirection.startsWith('column') && s.flexWrap === 'nowrap');
      if (!strip) out.push(['уехало вбок в колонке', name(el) + ' (в ' + name(clip) + ')']);
    }
    // текст обрезан без многоточия
    if (ownText(el) && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2 && cs.textOverflow !== 'ellipsis' && el.tagName !== 'TEXTAREA') out.push(['текст обрезан', name(el)]);
  }
  // перекрытия: интерактивное, видимое на экране (и в своей прокручиваемой области), а сверху чужой элемент.
  // Шапка, нижнее меню, липкие кнопки шторки поверх прокручиваемого — нормально; кроме прохода bottom:
  // там страница докручена до конца, и под «хромом» остаться ничего не должно.
  const layerOf = (n) => { while (n && n !== document.body) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return n; n = n.parentElement; } return null; };
  const inView = (el, x, y) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX === 'visible' && s.overflowY === 'visible') continue; const q = a.getBoundingClientRect(); if (x < q.left || x > q.right || y < q.top || y > q.bottom) return false; } return true; };
  for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button]')) {
    if (el.closest('[hidden]')) continue;
    const r = shown(el); if (!r) continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > vw || y > vh || !inView(el, x, y)) continue;
    const top = document.elementFromPoint(x, y);
    if (!top || el.contains(top) || top.contains(el)) continue;
    if (top.closest('label') && top.closest('label').contains(el)) continue;
    const layer = layerOf(top);
    if (layer && !layer.contains(el)) {
      if (mode !== 'bottom') continue;
      if (layerOf(el)) continue; // шторка под шторкой и т. п.
      const lr = layer.getBoundingClientRect(); if (lr.width * lr.height > vw * vh * 0.5 || lr.top < vh / 2) continue; // шапка сверху: это просто прокрученное
      out.push(['не докрутить — под меню', name(el) + ' ← ' + name(layer)]); continue;
    }
    if (mode === 'bottom') continue;
    out.push(['перекрыто', name(el) + ' ← ' + name(top)]);
  }
  if (mode === 'bottom') return [...new Map(out.map((o) => [o.join('|'), o])).values()];
  if (phone) for (const el of document.querySelectorAll('button, a[href], input[type=checkbox], [role=button]')) {
    if (el.closest('[hidden]') || (el.tagName === 'INPUT' && el.closest('label'))) continue;
    const r = shown(el); if (!r || r.bottom < 0 || r.top > vh) continue;
    if (el.closest('.md, .msg, p, li') && el.tagName === 'A') continue; // ссылки в тексте
    if (Math.max(r.width, r.height) < 28 && Math.min(r.width, r.height) < 24) out.push(['мелкая кнопка', name(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height)]);
  }
  return [...new Map(out.map((o) => [o.join('|'), o])).values()];
}

browser = await chromium.launch();
const report = [];
try {
  for (const vp of VPS) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: SHOTS ? 2 : 1, isMobile: !!vp.phone && vp.w < 800, hasTouch: !!vp.phone });
    await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
    for (const [n, hash, act] of SCREENS) {
      const page = await ctx.newPage();
      const errs = []; page.on('pageerror', (e) => errs.push(e.message));
      await page.addInitScript(() => { try { localStorage.removeItem('ws:tabs2'); } catch { /* */ } });
      await page.goto(BASE + '/' + hash);
      await page.waitForSelector('.view, .m-top', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(900);
      const r = act ? await act(page, vp) : null;
      if (r === 'skip') { await page.close(); continue; }
      if (process.env.EVAL) console.log(vp.n, n, JSON.stringify(await page.evaluate(process.env.EVAL)));
      const found = await page.evaluate(detect, [!!vp.phone, '']);
      if (!act) { await page.evaluate(() => scrollTo(0, 1e7)); await page.waitForTimeout(250); found.push(...await page.evaluate(detect, [!!vp.phone, 'bottom'])); }
      for (const e of errs) found.push(['ошибка JS', e]);
      if (found.length) report.push({ vp: vp.n, screen: n, found });
      if (SHOTS) { fs.mkdirSync(path.join(SHOTS, vp.n), { recursive: true }); await page.screenshot({ path: path.join(SHOTS, vp.n, n + '.png'), fullPage: !act }); }
      await page.close();
    }
    await ctx.close();
  }
  for (const x of report) { console.log('\n■ ' + x.vp + ' · ' + x.screen); for (const [k, v] of x.found) console.log('   ' + k + ': ' + v); }
  if (process.env.REPORT) fs.writeFileSync(process.env.REPORT, JSON.stringify(report, null, 1));
  const total = report.reduce((a, x) => a + x.found.length, 0);
  console.log(total ? '\nнайдено проблем: ' + total : '\nвсё чисто 🎉');
  await done(total ? 1 : 0);
} catch (e) { console.error(e); await done(2); }
