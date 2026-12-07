// Браузерный тест VPN 6b: карточка «Трафик» с графиком и периодами, лимит и срок устройства (шторка, полоска, бейджи),
// статистика устройства, VPN для гостя (приглашение с VPN, гость видит только свои устройства). Нужен xray: WS_XRAY_BIN=…
// История трафика для графиков засевается прямо в базу (сам учёт трафика и лимиты на настоящем Xray — в test/vpn-limits.mjs).
// Запуск: WS_XRAY_BIN=… node test/vpn-limits-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const XRAY = process.env.WS_XRAY_BIN || '/usr/local/bin/xray';
if (!fs.existsSync(XRAY)) { console.log('нет xray (' + XRAY + ') — пропускаю'); process.exit(0); }
const PORT = 8817, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-vpnlui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_XRAY: 'child', WS_XRAY_BIN: XRAY, WS_XRAY_API_PORT: '18190', WS_VPN_TICK_MS: '1000' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
function client() {
  const c = { cookie: '' };
  c.api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
  return c;
}
const own = client(), g = client();
const GB = 1024 ** 3;
const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
await own.api('PUT', 'vpn', { enabled: true, port: 18547, host: 'vpn.example.com' });
const ids = {};
for (const [n, p] of [['iPhone', 'ios'], ['Ноутбук', 'windows'], ['Планшет', 'android']]) ids[n] = (await own.api('POST', 'vpn/devices', { name: n, platform: p })).device.id;
await own.api('PUT', 'vpn/devices/' + ids.iPhone, { limit: 50 * GB });
await own.api('PUT', 'vpn/devices/' + ids['Планшет'], { expires: Date.now() - 3600e3 });
// история: неделя по часам, днём больше, ночью меньше
{
  const sdb = new DatabaseSync(path.join(DATA, 'workspace.sqlite'));
  const ins = sdb.prepare('INSERT INTO vpn_traffic (device_id, node_id, ts, up, down) VALUES (?, 0, ?, ?, ?)');
  const now = Date.now(), h0 = now - (now % 3600e3);
  sdb.exec('BEGIN');
  for (let i = 0; i < 24 * 30; i++) {
    const ts = h0 - i * 3600e3, hr = new Date(ts).getUTCHours();
    const day = Math.max(0.05, Math.sin(((hr - 6) / 24) * Math.PI * 2) + 0.6);
    ins.run(ids.iPhone, ts, Math.round(day * 9e6), Math.round(day * 1.6e8 * (1 + ((i * 7) % 5) / 10)));
    ins.run(ids['Ноутбук'], ts, Math.round(day * 2e7), Math.round(day * 9e7));
    if (i % 3 === 0) ins.run(ids['Планшет'], ts, 3e6, Math.round(day * 3e7));
  }
  sdb.prepare("UPDATE vpn_devices SET used = ?, up = ?, down = ? WHERE id = ?").run(Math.round(42.7 * GB), 2.1 * GB, 61 * GB, ids.iPhone);
  sdb.prepare('UPDATE vpn_devices SET up = ?, down = ? WHERE id = ?').run(9.3 * GB, 38 * GB, ids['Ноутбук']);
  sdb.exec('COMMIT'); sdb.close();
}

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: own.cookie.split('=')[0], value: own.cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(500); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  await page.goto(BASE + '/#/m/vpn');
  await page.locator('.vpn-stats .chart svg').waitFor();
  ok(await page.locator('.vpn-stats .vpn-bar-row').count() === 3, 'карточка «Трафик»: график и «больше всех» — три устройства');
  const iph = page.locator('.vpn-li', { hasText: 'iPhone' });
  ok(await iph.locator('.vpn-bar.warn').count() === 1 && /43 ГБ из 50 ГБ в месяц/.test(await iph.innerText()), 'iPhone: полоска лимита 85% (жёлтая), «43 ГБ из 50 ГБ в месяц»');
  ok(await page.locator('.vpn-li', { hasText: 'Планшет' }).locator('.badge.bad', { hasText: 'срок вышел' }).count() === 1, 'Планшет: бейдж «срок вышел»');
  await page.locator('.vpn-stats').hover({ position: { x: 600, y: 160 } });
  await shot('l1-page');
  await page.locator('.vpn-stats .vpn-range button', { hasText: '30 дн' }).click();
  await page.waitForFunction(() => /\d+ [а-я]{3}/.test(document.querySelector('.vpn-stats .chart-x')?.textContent || ''));
  ok(true, 'период «30 дн» — по дням');

  // лимит и срок для ноутбука
  await page.locator('.vpn-li', { hasText: 'Ноутбук' }).locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Лимит и срок' }).click();
  const sh = page.locator('.sheet');
  await sh.locator('label.field', { hasText: 'Лимит трафика' }).locator('input').fill('100');
  await sh.locator('button', { hasText: '+30 дней' }).click();
  ok(/Работает до/.test(await sh.innerText()), 'шторка: «+30 дней» показывает дату');
  await shot('l2-limit');
  await sh.getByRole('button', { name: 'Сохранить' }).click();
  await page.locator('.vpn-li', { hasText: 'Ноутбук' }).locator('.vpn-limit').waitFor();
  const lap = (await own.api('GET', 'vpn')).devices.find((d) => d.id === ids['Ноутбук']);
  ok(lap.limit === 100 * GB && lap.expires > Date.now() + 29 * 864e5 && /до \d+/.test(await page.locator('.vpn-li', { hasText: 'Ноутбук' }).innerText()), 'Ноутбук: лимит 100 ГБ и срок сохранены, видно в строке');
  // срок планшета: бессрочно — снова работает
  await page.locator('.vpn-li', { hasText: 'Планшет' }).locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Лимит и срок' }).click();
  await page.locator('.sheet button', { hasText: 'Бессрочно' }).click();
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.waitForFunction(() => !/срок вышел/.test([...document.querySelectorAll('.vpn-li')].find((x) => /Планшет/.test(x.textContent))?.textContent || 'срок вышел'));
  ok(true, 'Планшет: «бессрочно» — бейдж пропал');

  // статистика устройства
  await iph.locator('button[aria-label^="Действия"]').click();
  await page.locator('.menu button', { hasText: 'Статистика' }).click();
  await page.locator('.sheet .vpn-dstats .chart svg').waitFor();
  ok(/Всего за всё время/.test(await page.locator('.sheet').innerText()), 'статистика устройства: график и итоги');
  await shot('l3-device-stats');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // 6c: правила и подбор маскировки в настройках
  await page.locator('.vpn-status').getByRole('button', { name: 'Настройки' }).click();
  await page.locator('.sheet .vpn-rule', { hasText: 'рекламу' }).locator('input').check();
  await page.locator('.sheet summary', { hasText: 'Подобрать маскировку' }).click();
  await page.locator('.sheet .vpn-sni').locator('..').locator('input.input').fill('127.0.0.1:1 127.0.0.1:' + PORT);
  await page.locator('.sheet').getByRole('button', { name: 'Подобрать' }).click();
  await page.locator('.sheet .vpn-sni-row').nth(1).waitFor({ timeout: 15000 });
  ok(await page.locator('.sheet .vpn-sni-row:disabled').count() >= 1, 'подбор маскировки: строки с результатом, недоступные — серые');
  await shot('l7-rules');
  await page.locator('.sheet').getByRole('button', { name: 'Сохранить' }).click();
  await page.waitForFunction(() => !document.querySelector('.sheet'));
  ok((await own.api('GET', 'vpn')).rules.ads === true, 'правило «реклама» сохранено из настроек');
  await own.api('PUT', 'vpn/rules', { ads: false });

  // гость с VPN
  await page.goto(BASE + '/#/settings/guests');
  await page.getByRole('button', { name: 'Пригласить' }).click();
  await page.getByPlaceholder('например, vasya').fill('vasya');
  await page.locator('.g-vpn label.check input').check();
  await page.getByRole('spinbutton', { name: 'Устройств', exact: true }).fill('2');
  await page.locator('.g-vpn label.field', { hasText: 'Лимит' }).locator('input').fill('30');
  await shot('l4-guest-invite');
  await page.getByRole('button', { name: 'Создать ссылку' }).click();
  const link = await page.locator('.g-link code').textContent();
  const gl = (await own.api('GET', 'guests')).guests[0];
  ok(gl.vpn.max === 2 && gl.vpn.limit === 30 * GB, 'приглашение с VPN: 2 устройства, 30 ГБ в месяц');
  const token = new URL(link.replace('#/', '')).searchParams.get('token');
  let r = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: r.ticket, code: code(r.secret) });
  const gctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await gctx.addCookies([{ name: g.cookie.split('=')[0], value: g.cookie.split('=').slice(1).join('='), url: BASE }]);
  const gp = await gctx.newPage(); gp.on('pageerror', (e) => errs.push(e.message));
  await gp.goto(BASE + '/#/m/vpn');
  await gp.getByText('Устройств пока нет').waitFor();
  ok(await gp.locator('.side a[data-id="vpn"], .side [data-id="vpn"]').count() >= 1 && !(await gp.locator('.vpn-nodes').isVisible()), 'гость: VPN в меню, карточки «Серверы» нет');
  ok(/0 из 2/.test(await gp.locator('.vpn-status').innerText()) && /30 ГБ в месяц/.test(await gp.locator('.vpn-status').innerText()), 'гость видит «0 из 2» и свой лимит');
  await gp.getByRole('button', { name: 'Новое устройство' }).click();
  await gp.locator('.vpn-plats button', { hasText: 'Android' }).click();
  await gp.locator('.sheet').getByRole('button', { name: 'Создать' }).click();
  await gp.locator('.vpn-qr svg').waitFor();
  ok(true, 'гость создал устройство, шторка с QR');
  await gp.keyboard.press('Escape');
  await gp.locator('.vpn-li').first().waitFor();
  await gp.locator('.vpn-li button[aria-label^="Действия"]').click();
  const items = await gp.locator('.menu button').allInnerTexts();
  ok(!items.some((t) => /Лимит|Отключить|Серверы/.test(t)) && items.some((t) => /Статистика/.test(t)), 'в меню гостя нет лимита, отключения и серверов');
  await gp.keyboard.press('Escape');
  ok(/0 Б из 30 ГБ в месяц/.test(await gp.locator('.vpn-li').innerText()), 'у устройства гостя — лимит 30 ГБ');
  ok(!(await gp.locator('.vpn-list').innerText()).includes('iPhone'), 'устройств владельца гость не видит');
  await shot('l5-guest', gp);

  // телефон
  const ph = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 3 : 1, isMobile: true, hasTouch: true });
  await ph.addCookies([{ name: own.cookie.split('=')[0], value: own.cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage(); pp.on('pageerror', (e) => errs.push(e.message));
  await pp.goto(BASE + '/#/m/vpn');
  await pp.locator('.vpn-stats .chart svg').waitFor();
  ok(!(await pp.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), 'телефон: без горизонтальной прокрутки');
  await pp.locator('.vpn-stats').scrollIntoViewIfNeeded();
  await shot('l6-phone', pp);
  ok(!errs.length, 'нет ошибок на странице ' + errs.join('; '));
  console.log('\nВсе проверки интерфейса 6b пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
