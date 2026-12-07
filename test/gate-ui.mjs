// Интерфейс шлюза (этап 10): «Настройки → Доступ» снаружи и через пропуск, выдача пропуска (QR и файл),
// включение шлюза, 404 для остальных, приглашение гостя с пропуском, телефон, выключение.
// «Откуда пришёл» браузер — заголовок X-Forwarded-For, как его ставит Caddy. WireGuard — поддельный (как в test/gate.mjs).
// Запуск: node test/gate-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8842, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-gateui-'));
const FAKE = path.join(DATA, 'fake'), WGDIR = path.join(DATA, 'etc-wireguard');
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

fs.mkdirSync(FAKE, { recursive: true });
const sh = (name, body) => fs.writeFileSync(path.join(FAKE, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
sh('wg', `if [ "$1" = show ] && [ -z "$3" ]; then [ -f "$FAKE/up" ]; exit; fi
if [ "$1" = show ] && [ "$3" = dump ]; then printf 'a\\tb\\t51820\\toff\\n'; grep '^PublicKey' "$WG_DIR/wsgate.conf" | awk -v now="$(date +%s)" '{printf "%s\\t(none)\\t198.51.100.7:40000\\t10.77.0.0/32\\t%s\\t52000\\t810000\\toff\\n", $3, now}'; fi; exit 0`);
sh('wg-quick', `[ "$1" = strip ] && grep -vE '^(Address|PostUp|PostDown) ' "$WG_DIR/$2.conf"; exit 0`);
sh('systemctl', `case "$1" in restart) touch "$FAKE/up" ;; disable) rm -f "$FAKE/up" ;; esac; exit 0`);

let log = '', browser = null;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '', TZ: 'UTC',
    WS_TRUST_PROXY: 'true', WS_GATE_TICK_MS: '500', WS_WG_SYNC: 'python3 ' + path.join(ROOT, 'deploy/wg-sync.py'),
    WG_DIR: WGDIR, WG_BIN: path.join(FAKE, 'wg'), WG_QUICK_BIN: path.join(FAKE, 'wg-quick'), SYSTEMCTL_BIN: path.join(FAKE, 'systemctl'), FAKE },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
await api('PUT', 'gate', { ip: '203.0.113.10' });

browser = await chromium.launch();
try {
  const errs = [];
  const mk = async (from, opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1, ...opts, extraHTTPHeaders: { 'x-forwarded-for': from } });
    if (opts.owner !== false) await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
    return page;
  };
  const shot = async (n, pg) => { if (SHOTS) { await pg.waitForTimeout(400); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };

  /* ---------- снаружи: шлюз выключен, включить нельзя ---------- */
  const out = await mk('203.0.113.9');
  await out.goto(BASE + '/#/settings/access');
  await out.locator('.s-row b', { hasText: 'Шлюз выключен — панель открыта всему интернету' }).waitFor();
  ok(await out.getByText('снаружи, без пропуска').isVisible(), 'вкладка «Доступ»: шлюз выключен, «ты сейчас снаружи»');
  await out.getByRole('button', { name: 'Включить', exact: true }).click();
  await out.locator('.toast', { hasText: 'Сначала зайди через пропуск' }).waitFor();
  ok(true, 'снаружи включить нельзя — подсказка зайти через пропуск');

  /* ---------- выдать пропуск ---------- */
  await out.getByRole('button', { name: 'Выдать пропуск' }).click();
  await out.locator('.sheet input.input').first().fill('Мой iPhone');
  await out.locator('.sheet').getByRole('button', { name: 'Выдать', exact: true }).click();
  await out.locator('.gate-pass .vpn-qr svg').waitFor();
  ok(await out.getByRole('button', { name: 'Скачать .conf' }).isVisible() && /Показываем один раз/.test(await out.locator('.gate-pass').textContent()), 'пропуск: QR, «Скачать .conf», предупреждение «один раз»');
  const dl = out.waitForEvent('download');
  await out.getByRole('button', { name: 'Скачать .conf' }).click();
  const file = await dl;
  const confText = fs.readFileSync(await file.path(), 'utf8');
  ok(file.suggestedFilename() === 'ws-moy-iphone.conf' && /PrivateKey = /.test(confText) && /AllowedIPs = 203\.0\.113\.10\/32/.test(confText), 'файл ' + file.suggestedFilename() + ' с ключом и IP сервера');
  await shot('g1-pass', out);
  await out.getByRole('button', { name: 'Я сохранил пропуск' }).click();
  await out.locator('.li b', { hasText: 'Мой iPhone' }).waitFor();
  ok(true, 'пропуск в списке');

  /* ---------- через пропуск: включаем шлюз ---------- */
  const wg = await mk('10.77.0.2');
  await wg.goto(BASE + '/#/settings/access');
  await wg.getByText('через пропуск WireGuard').waitFor();
  await wg.locator('.li', { hasText: 'Мой iPhone' }).getByText('на связи').waitFor({ timeout: 8000 });
  ok(true, 'через пропуск: «ты сейчас через пропуск WireGuard», iPhone «на связи»');
  await wg.getByRole('button', { name: 'Включить', exact: true }).click();
  await wg.locator('.s-row b', { hasText: 'Шлюз включён — панель видна только через пропуск' }).waitFor();
  ok(await wg.getByRole('button', { name: 'Выключить' }).isVisible(), 'шлюз включён');
  await shot('g2-on', wg);

  /* ---------- снаружи теперь пусто ---------- */
  await out.goto(BASE + '/');
  ok((await out.locator('body').textContent()).trim() === '404 page not found', 'снаружи — «404 page not found», будто сервер пустой');

  /* ---------- приглашение гостя с пропуском ---------- */
  await wg.goto(BASE + '/#/settings/guests');
  await wg.getByRole('button', { name: 'Пригласить' }).click();
  await wg.locator('.sheet input.input').first().fill('vasya');
  ok(await wg.locator('.g-gate input').isChecked(), 'при включённом шлюзе «выдать пропуск» отмечен сам');
  await wg.locator('.sheet').getByRole('button', { name: 'Создать ссылку' }).click();
  const link = (await wg.locator('.g-link code').textContent()).trim();
  ok(/\/i\/[\w-]{20,}$/.test(link), 'ссылка-приглашение через дверь /i/');
  await wg.locator('.sheet').getByRole('button', { name: 'Готово' }).click();
  const gp = await mk('198.51.100.20', { owner: false });
  await gp.goto(link);
  await gp.getByText('Тебя пригласили').waitFor();
  const pws = gp.locator('input[type=password]');
  await pws.nth(0).fill('guest password long'); await pws.nth(1).fill('guest password long');
  await gp.getByRole('button', { name: 'Дальше' }).click();
  const secret = (await gp.locator('.secret > span').first().textContent()).replace(/\s/g, '');
  await gp.locator('input.code').fill(code(secret));
  await gp.getByRole('button', { name: 'Подтвердить' }).click();
  await gp.getByText('Твой пропуск').waitFor();
  ok(await gp.locator('.gate-invite .qr svg').count() === 1 && await gp.getByRole('button', { name: 'Скачать .conf' }).isVisible(), 'гость сразу получил пропуск: QR и файл');
  await shot('g3-guest-pass', gp);
  await gp.getByRole('button', { name: 'Добавил — дальше' }).click();
  await gp.getByRole('button', { name: 'Скопировать' }).click();
  await gp.getByRole('button', { name: 'Я сохранил коды' }).click();
  await gp.getByText('Почти готово').waitFor();
  ok(true, 'коды восстановления, затем «включи пропуск и открой панель»');

  /* ---------- телефон ---------- */
  const ph = await mk('10.77.0.2', { ...devices['iPhone 13'] });
  await ph.goto(BASE + '/#/settings/access');
  await ph.locator('.s-row b', { hasText: 'Шлюз включён — панель видна только через пропуск' }).waitFor();
  ok(await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'телефон: без горизонтальной прокрутки');
  await shot('g4-phone', ph);

  /* ---------- выключение ---------- */
  await wg.goto(BASE + '/#/settings/access');
  await wg.getByRole('button', { name: 'Выключить' }).click();
  await wg.locator('.sheet').getByRole('button', { name: 'Выключить' }).click();
  await wg.locator('.s-row b', { hasText: 'Шлюз выключен — панель открыта всему интернету' }).waitFor();
  await out.goto(BASE + '/');
  await out.locator('.app, .auth, body').first().waitFor();
  ok((await out.locator('body').textContent()).trim() !== '404 page not found', 'выключили — панель снова открывается снаружи');

  ok(!(await wg.locator('.s-body').textContent()).includes('null'), 'никаких «null» на странице');
  ok(!errs.length, 'нет ошибок на страницах' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log('\nВсе проверки интерфейса шлюза пройдены ✔');
  await done(0);
} catch (e) {
  console.error(e);
  await done(1);
}
