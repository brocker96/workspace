// Браузерный тест веб-почты (7b) на настоящих Postfix + Dovecot: папки со счётчиками, список, чтение текста и HTML
// (песочница, кнопка «Показать картинки»), вложения, ответ из шторки, черновик, поиск, корзина, звёздочка, телефон.
// Только в одноразовом контейнере, от root, после deploy/mail-setup.sh --host mail.example.test --no-systemd:
//   WS_MAIL_SYSTEM_TEST=1 node test/webmail-ui.mjs   (SHOTS=папка — сохранить скриншоты)
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
if (process.env.WS_MAIL_SYSTEM_TEST !== '1' || process.getuid() !== 0) { console.log('нужны root и WS_MAIL_SYSTEM_TEST=1 (меняет системную почту) — пропускаю'); process.exit(0); }
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodemailer = require(path.join(ROOT, 'node_modules/nodemailer'));
const PORT = 8820, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-wmui-'));
const SHOTS = process.env.SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
let log = '', browser = null;
for (const l of ['me', 'friend']) fs.rmSync(path.join('/var/mail/vhosts/example.test', l), { recursive: true, force: true });
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent',
    WS_MAIL_HOST: 'mail.example.test', WS_MAIL_SYNC: 'python3 ' + path.join(ROOT, 'deploy/mail-sync.py'), WS_MAIL_IP: '203.0.113.7' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { if (browser) await browser.close().catch(() => {}); srv.kill(); await sleep(400); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
let cookie = '';
const api = async (m, p, b) => { const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie }, body: b ? JSON.stringify(b) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; const j = await r.json().catch(() => ({})); j._status = r.status; return j; };
const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
await api('POST', 'setup/finish', { ticket: st.ticket, code: hotp(st.secret, Math.floor(Date.now() / 30000)) });
const D = (await api('POST', 'mail/domains', { name: 'example.test' })).domain.id;
const ME = (await api('POST', 'mail/mailboxes', { domain_id: D, local: 'me', name: 'Вадим', password: 'long password 1' })).mailbox.id;
await api('POST', 'mail/mailboxes', { domain_id: D, local: 'friend', name: 'Друг', password: 'long password 2' });
const smtp = nodemailer.createTransport({ host: '127.0.0.1', port: 25, secure: false, tls: { rejectUnauthorized: false } });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const mails = [
  { from: 'Друг <friend@example.test>', subject: 'Встреча в субботу', text: 'Привет! Встречаемся в 12:00 у входа.\nСсылка на место: https://maps.example/place\n\n> Ты будешь?\n> Да, буду' , attachments: [{ filename: 'план.pdf', content: Buffer.from('%PDF-1.4 test') }] },
  { from: 'GitHub <noreply@github.example>', subject: '[workspace] PR #5 обновлён', text: 'В пулл-реквесте новые коммиты.' },
  { from: 'Магазин <shop@shop.example>', subject: 'Скидки недели −30%', text: 'текстовая версия',
    html: '<div style="font-family:Arial"><h1 style="color:#2563eb">Скидки недели</h1><p>Только до воскресенья — <b>−30%</b> на всё.</p><img src="cid:logo" width="40"><img src="https://tracker.example/p.gif"><p><a href="https://shop.example">Перейти в магазин</a></p><script>document.body.innerHTML="ВЗЛОМ"</script></div>',
    attachments: [{ filename: 'logo.png', cid: 'logo', content: PNG }] },
  { from: 'Банк <bank@bank.example>', subject: 'Выписка за ноябрь', text: 'Выписка во вложении.', attachments: [{ filename: 'выписка.csv', content: 'дата;сумма\n01.11;100' }] },
];
for (const m of mails) { await smtp.sendMail({ to: 'me@example.test', ...m }); await sleep(250); }
await sleep(1500);

browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await ctx.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => { errs.push('dialog: ' + d.message()); d.dismiss(); });
  const shot = async (n, pg = page) => { if (SHOTS) { await pg.waitForTimeout(450); await pg.screenshot({ path: path.join(SHOTS, n + '.png') }); } };
  const sheet = () => page.locator('.sheet').last();

  await page.goto(BASE + '/#/m/mail');
  await page.locator('select.wm-box').selectOption({ label: 'me@example.test' });
  await page.locator('.wm-row').first().waitFor();
  ok(await page.locator('.wm-row').count() === 4 && await page.locator('.wm-row.unread').count() === 4, 'Входящие: 4 письма, все непрочитанные');
  ok((await page.locator('.wm-f.on').innerText()).includes('4'), 'счётчик непрочитанных у папки');
  ok((await page.locator('.wm-row').first().innerText()).includes('Выписка за ноябрь'), 'новые сверху');
  ok(await page.locator('.wm-empty').count() === 1, 'справа — «Выбери письмо»');
  ok(await page.locator('select.wm-box option').count() === 2, 'выбор ящика (их два)');

  // текстовое письмо: ссылки, цитата, вложение
  await page.locator('.wm-row', { hasText: 'Встреча в субботу' }).click();
  await page.locator('.wm-head h2', { hasText: 'Встреча в субботу' }).waitFor();
  ok(await page.locator('.wm-text a[href="https://maps.example/place"]').count() === 1, 'ссылка в тексте кликабельна');
  ok(await page.locator('.wm-text .q').count() === 2, 'цитата приглушена');
  ok(await page.locator('.wm-att', { hasText: 'план.pdf' }).count() === 1, 'вложение со ссылкой на скачивание');
  await page.waitForFunction(() => document.querySelectorAll('.wm-row.unread').length === 3);
  ok(true, 'письмо стало прочитанным в списке');
  await shot('w1-text');

  // HTML: песочница, скрипт не сработал, картинки по кнопке
  await page.locator('.wm-row', { hasText: 'Скидки недели' }).click();
  const frame = page.frameLocator('iframe.wm-frame');
  await frame.locator('h1', { hasText: 'Скидки недели' }).waitFor();
  ok(!(await frame.locator('body').innerText()).includes('ВЗЛОМ'), 'скрипт письма не выполнился');
  ok(await frame.locator('img[src^="data:image/png"]').count() === 1, 'встроенная картинка (cid) показана');
  ok(await page.locator('.wm-imgs').count() === 1, 'плашка «картинки из интернета скрыты»');
  ok(await page.locator('iframe.wm-frame').getAttribute('sandbox') === 'allow-popups allow-popups-to-escape-sandbox', 'iframe в песочнице (без скриптов и своего origin)');
  await shot('w2-html');
  await page.locator('.wm-imgs button', { hasText: 'Показать' }).click();
  await page.waitForFunction(() => /images=1/.test(document.querySelector('iframe.wm-frame')?.src || ''));
  ok(await page.locator('.wm-imgs').count() === 0, '«Показать» — внешние картинки разрешены');

  // звёздочка
  await page.getByRole('button', { name: 'Звёздочка' }).click();
  await page.locator('.wm-row', { hasText: 'Скидки недели' }).locator('.wm-star').waitFor();
  ok(true, 'звёздочка в письме и в списке');

  // ответ
  await page.locator('.wm-row', { hasText: 'Встреча в субботу' }).click();
  await page.locator('.wm-head h2', { hasText: 'Встреча в субботу' }).waitFor();
  await page.locator('.wm-read-bar').getByRole('button', { name: 'Ответить' }).click();
  ok(await sheet().getByLabel('Кому').inputValue() === 'Друг <friend@example.test>' && await sheet().getByLabel('Тема').inputValue() === 'Re: Встреча в субботу', 'ответ: кому и «Re:» подставлены');
  ok(/написал\(а\):\n> Привет! Встречаемся/.test(await sheet().getByLabel('Текст письма').inputValue()), 'исходное письмо процитировано');
  await sheet().getByLabel('Текст письма').press('Control+Home');
  await sheet().getByLabel('Текст письма').type('Буду, до встречи!');
  await shot('w3-reply');
  await sheet().getByRole('button', { name: 'Отправить' }).click();
  await page.getByText('Отправлено').waitFor();
  const fr = (await api('GET', 'mail/web')).boxes.find((b) => b.addr === 'friend@example.test').id;
  const got = await (async () => { for (let i = 0; i < 30; i++) { const l = await api('GET', `mail/web/${fr}/messages?folder=INBOX`); if (l.messages?.length) return l.messages[0]; await sleep(250); } return null; })();
  ok(got && got.subject === 'Re: Встреча в субботу' && got.from[0].name === 'Вадим', 'друг получил ответ от «Вадим»');
  await page.locator('.wm-f', { hasText: 'Отправленные' }).click();
  await page.locator('.wm-row', { hasText: 'Re: Встреча в субботу' }).waitFor();
  ok((await page.locator('.wm-row').first().innerText()).includes('Кому: Друг'), '«Отправленные»: копия, «Кому: Друг»');

  // черновик
  await page.locator('.wm-compose').click();
  await sheet().getByLabel('Кому').fill('friend@example.test');
  await sheet().getByLabel('Тема').fill('Список покупок');
  await sheet().getByLabel('Текст письма').fill('Молоко, хлеб');
  await sheet().locator('input[type=file]').setInputFiles({ name: 'список.txt', mimeType: 'text/plain', buffer: Buffer.from('молоко\nхлеб') });
  ok(await sheet().locator('.wm-chip', { hasText: 'список.txt' }).count() === 1, 'вложение прикреплено (чип)');
  await shot('w4-compose');
  await sheet().getByRole('button', { name: 'В черновики' }).click();
  await page.getByText('Черновик сохранён').waitFor();
  await page.locator('.wm-f', { hasText: 'Черновики' }).click();
  await page.locator('.wm-row', { hasText: 'Список покупок' }).click();
  ok(await sheet().getByLabel('Тема').inputValue() === 'Список покупок' && (await sheet().getByLabel('Текст письма').inputValue()).trim() === 'Молоко, хлеб', 'черновик открывается для правки');
  await sheet().getByRole('button', { name: 'Отправить' }).click();
  await page.getByText('Отправлено').waitFor();
  await page.waitForFunction(() => !document.querySelector('.wm-row'));
  ok(true, 'отправленный черновик исчез из «Черновиков»');

  // поиск и корзина
  await page.locator('.wm-f', { hasText: 'Входящие' }).click();
  await page.locator('.wm-row').first().waitFor();
  await page.getByLabel('Поиск писем').fill('выписка');
  await page.getByLabel('Поиск писем').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.wm-row').length === 1);
  ok((await page.locator('.wm-row').innerText()).includes('Выписка за ноябрь') && /найдено 1/.test(await page.locator('.wm-list-title').innerText()), 'поиск находит «Выписка»');
  await page.locator('.wm-row').click();
  await page.locator('.wm-att', { hasText: 'выписка.csv' }).waitFor();
  await page.getByRole('button', { name: 'Удалить' }).click();
  await page.getByText('В корзине').waitFor();
  await page.getByLabel('Поиск писем').fill('');
  await page.getByLabel('Поиск писем').press('Enter');
  await page.locator('.wm-f', { hasText: 'Корзина' }).click();
  await page.locator('.wm-row', { hasText: 'Выписка за ноябрь' }).waitFor();
  ok(true, 'удалённое — в «Корзине»');
  await page.locator('.wm-f', { hasText: 'Входящие' }).click();
  await page.locator('.wm-row', { hasText: 'Скидки недели' }).click();
  await page.frameLocator('iframe.wm-frame').locator('h1').waitFor();
  await page.mouse.move(0, 0);
  await shot('w5-page');

  // «Это спам» → письмо в «Спаме»; там — «Не спам» обратно во «Входящие»
  await page.getByRole('button', { name: 'Это спам' }).click();
  await page.locator('.toast', { hasText: 'В «Спаме»' }).waitFor();
  ok(await page.locator('.wm-row', { hasText: 'Скидки недели' }).count() === 0, '«Это спам»: письмо ушло из «Входящих»');
  await page.locator('.wm-f', { hasText: 'Спам' }).click();
  await page.locator('.wm-row', { hasText: 'Скидки недели' }).click();
  await page.getByRole('button', { name: 'Не спам' }).waitFor();
  ok(await page.getByRole('button', { name: 'Это спам' }).count() === 0, 'в «Спаме» вместо «Это спам» — «Не спам»');
  await shot('w8-junk');
  await page.getByRole('button', { name: 'Не спам' }).click();
  await page.locator('.toast', { hasText: 'Во «Входящих»' }).waitFor();
  await page.locator('.wm-f', { hasText: 'Входящие' }).click();
  await page.locator('.wm-row', { hasText: 'Скидки недели' }).waitFor();
  ok(true, '«Не спам»: письмо вернулось во «Входящие»');

  // почта на телефоне: настройки и новый пароль ящика
  await page.locator('.wm-phone').click();
  ok(/me@example\.test/.test(await sheet().innerText()) && /993/.test(await sheet().innerText()), 'шторка «Почта на телефоне»: логин и порты');
  await sheet().getByRole('button', { name: 'Выдать новый пароль' }).click();
  await page.locator('.sheet').last().getByRole('button', { name: 'Новый пароль' }).click();
  await page.locator('.mail-pw .mono').waitFor();
  ok(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/.test(await page.locator('.mail-pw .mono').innerText()), 'новый пароль показан один раз');
  await shot('w9-phone-settings');
  await page.keyboard.press('Escape');

  // телефон: список → письмо → назад
  const ph = await browser.newContext({ ...devices['iPhone 13'] });
  await ph.addCookies([{ name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: BASE }]);
  const pp = await ph.newPage(); pp.on('pageerror', (e) => errs.push(e.message));
  await pp.goto(BASE + '/#/m/mail');
  await pp.evaluate((id) => localStorage.setItem('ws:mailBox', id), ME);
  await pp.reload();
  await pp.locator('.wm-row').first().waitFor();
  ok(await pp.locator('.wm-side').isHidden() && await pp.locator('.wm-fsel').isVisible(), 'телефон: вместо боковой панели — выбор папки');
  ok(await pp.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, 'телефон: ничего не вылезает по ширине');
  await shot('w6-phone-list', pp);
  await pp.locator('.wm-row', { hasText: 'Встреча в субботу' }).click();
  await pp.locator('.wm-head h2').waitFor();
  ok(await pp.locator('.wm-list').isHidden(), 'телефон: письмо на весь экран');
  await shot('w7-phone-read', pp);
  await pp.getByRole('button', { name: 'Назад к списку' }).click();
  await pp.locator('.wm-list').waitFor();
  ok(await pp.locator('.wm-read').isHidden(), '«Назад» — к списку');
  await ph.close();

  // гость с ящиком friend@: только «Письма», без «Управления» и чужих ящиков
  const inv = await api('POST', 'guests', { username: 'drug' });
  const token = new URL(inv.link.replace('#/invite', 'invite')).searchParams.get('token');
  let gc = '';
  const gapi = async (m, p, b) => { const x = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: gc }, body: b ? JSON.stringify(b) : undefined }); const sc = x.headers.get('set-cookie'); if (sc) gc = sc.split(';')[0]; return x.json().catch(() => ({})); };
  const gs = await gapi('POST', 'invite/start', { token, password: 'friend strong password' });
  await gapi('POST', 'invite/finish', { ticket: gs.ticket, code: hotp(gs.secret, Math.floor(Date.now() / 30000)) });
  const FR = (await api('GET', 'mail')).mailboxes.find((b) => b.local === 'friend').id;
  await api('PUT', 'mail/mailboxes/' + FR, { user_id: inv.guest.id });
  const gx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await gx.addCookies([{ name: gc.split('=')[0], value: gc.split('=').slice(1).join('='), url: BASE }]);
  const gp = await gx.newPage();
  gp.on('pageerror', (e) => errs.push('guest: ' + e.message));
  await gp.goto(BASE + '/#/m/mail');
  await gp.locator('.wm-row').first().waitFor();
  ok(await gp.locator('.side-nav .nav-item[data-id="mail"]').count() === 1, 'гость: «Почта» в меню');
  ok(await gp.locator('.wm-box1').innerText() === 'friend@example.test' && await gp.locator('select.wm-box').count() === 0, 'гость видит только свой ящик');
  ok(!/\bnull\b/.test(await gp.locator('.wm-side').innerText()), 'гость: в боковой панели нет мусора');
  ok(await gp.locator('.wm-admin').count() === 0 && await gp.locator('.wm-tabs').count() === 0, 'гостю нет «Управления»');
  ok(await gp.locator('.wm-row', { hasText: 'Re: Встреча в субботу' }).count() === 1, 'гость читает свои письма');
  await shot('w10-guest', gp);
  await gp.goto(BASE + '/#/m/mail/admin');
  await gp.locator('.wm-row').first().waitFor();
  ok(await gp.locator('.mail-doms').count() === 0, 'гость по ссылке на «Управление» попадает в свои письма');
  await gx.close();

  ok(!errs.length, 'без ошибок JS' + (errs.length ? ': ' + errs.join('; ') : ''));
  console.log('\nВсе проверки интерфейса веб-почты пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
