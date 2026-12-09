// Браузерный тест «Финансов»: карты-конверты, переворот, «Положить» через форму, обмен, цель и бюджет, телефон.
// Запуск: node test/finance-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8826, FX = 8827, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-finui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fx = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ rates: { EUR: 0.0205, USD: 0.0238, RUB: 2.31, KZT: 12.1 } })); }).listen(FX);
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '', WS_FX_URL: 'http://127.0.0.1:' + FX + '/', WS_FX_NBU_URL: 'http://127.0.0.1:' + FX + '/' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); fx.close(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r.json(); };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'brocker', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
await api('POST', 'finance/rates');
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const kz = (await api('POST', 'finance/envelopes', { name: 'Казахстан', color: 'steppe', start: 42000 })).envelope;
const eur = (await api('POST', 'finance/envelopes', { name: 'Евро-запас', currency: 'EUR', color: 'gold', start: 300 })).envelope;
await api('POST', 'finance/envelopes', { name: 'Подушка', color: 'emerald', start: 15000 });
await api('POST', 'finance/envelopes', { name: 'На жизнь', color: 'graphite', inGoal: false, start: 3200 });
for (let i = 1; i <= 5; i++) await api('POST', 'finance/ops', { env: kz.id, amount: 4000 + i * 500, day: day(-i * 28), note: 'зарплата' });
await api('PUT', 'finance/goal', { date: day(300), budget: [{ name: 'Дорога (билеты, багаж)', amount: 9000 }, { name: 'Жильё: первый месяц + залог', amount: 900, currency: 'USD', done: true }, { name: 'Документы и переводы', amount: 4000 }, { name: 'Подушка на 3–6 месяцев', amount: 90000 }] });

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n, p = page) => { if (SHOTS) { await p.waitForTimeout(1500); await p.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  await page.goto(BASE + '/#/m/finance');
  await page.locator('.fc-total').waitFor();
  ok(await page.locator('.side-nav .nav-item', { hasText: 'Финансы' }).count() === 1, 'раздел «Финансы» в меню');
  const total = await page.locator('.fc-total .fc-amount').textContent();
  ok(/₴/.test(total) && await page.locator('.fc-total .fc-x').count() === 4 && /₸/.test(await page.locator('.fc-total .fc-xs').textContent()), 'главная карта: всего в ₴ и в €, $, ₽, ₸');
  ok(await page.locator('.fc-env').count() === 4 && await page.locator('.fc-new').count() === 1, 'четыре карты-конверта и «Новый конверт»');
  ok(/собрано/.test(await page.locator('.fin-ring-t').textContent()) && /Соберёшь|Чтобы успеть/.test(await page.locator('.fin-facts').textContent()), 'цель: кольцо, темп и прогноз');
  ok(await page.locator('.fin-bi').count() === 4 && await page.locator('.fin-bi.done').count() === 1, 'бюджет переезда с отметками');
  ok(await page.locator('.fin-rate').count() === 4 && await page.locator('.fin-bar').count() === 12, 'курсы и график за год');
  await shot('f1-finance');

  // переворот и «Положить»
  const card = page.locator('.fc-env', { hasText: 'Казахстан' });
  await card.click({ position: { x: 40, y: 60 } });
  await page.waitForTimeout(800);
  ok(await card.evaluate((e) => e.classList.contains('flipped')), 'клик — карта переворачивается');
  await card.locator('.fc-op').first().waitFor();
  await shot('f2-flipped');
  await card.getByRole('button', { name: 'Положить' }).click();
  await page.locator('.sheet .fin-amt').fill('2500');
  await page.locator('.sheet').getByRole('button', { name: '+500' }).click();
  await page.locator('.sheet input[placeholder^="откуда"]').fill('премия');
  await shot('f3-deposit');
  await page.locator('.sheet').getByRole('button', { name: 'Положить' }).click();
  await page.locator('.fin-op', { hasText: 'премия' }).waitFor();
  ok(/3[\s ]000/.test(await page.locator('.fin-op', { hasText: 'премия' }).textContent()), 'положил 3 000 ₴ (2500 + чип +500) — в операциях');
  ok(/72[\s ]500/.test(await page.locator('.fc-env', { hasText: 'Казахстан' }).locator('.fc-front .fc-amount').textContent()), 'баланс карты обновился');

  // обмен гривен на евро
  await page.locator('.fc-env', { hasText: 'Казахстан' }).click({ position: { x: 40, y: 60 } });
  await page.locator('.fc-env', { hasText: 'Казахстан' }).getByRole('button', { name: 'Переложить' }).click();
  await page.locator('.sheet select').first().selectOption({ label: 'Евро-запас (EUR)' });
  await page.locator('.sheet .fin-amt').first().fill('4900');
  await page.locator('.sheet .fin-amt').nth(1).fill('100');
  await page.locator('.sheet').getByRole('button', { name: 'Переложить' }).click();
  await page.waitForTimeout(800);
  ok(/400/.test(await page.locator('.fc-env', { hasText: 'Евро-запас' }).locator('.fc-front .fc-amount').textContent()), 'обмен: 4 900 ₴ → 100 €, в евро-конверте 400 €');

  // новый конверт
  await page.getByRole('button', { name: 'Конверт', exact: true }).click();
  await page.locator('.sheet input[placeholder^="Казахстан"]').fill('Отпуск');
  await page.locator('.sheet .fin-sw.c-violet').click();
  await shot('f4-new');
  await page.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await page.locator('.fc-env.c-violet', { hasText: 'Отпуск' }).waitFor();
  ok(true, 'новый конверт фиолетовой картой');

  // телефон
  const m = await browser.newContext({ ...devices['iPhone 13'] });
  await m.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const p2 = await m.newPage(); p2.on('pageerror', (e) => errs.push(e.message));
  await p2.goto(BASE + '/#/m/finance');
  await p2.locator('.fc-env').first().waitFor();
  ok(await p2.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'телефон: без горизонтальной прокрутки');
  await shot('f5-phone', p2);
  if (SHOTS) { await p2.locator('.fin-goal').scrollIntoViewIfNeeded(); await shot('f6-phone-goal', p2); }
  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('все проверки пройдены 🎉');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
