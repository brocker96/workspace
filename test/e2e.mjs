// Сквозной тест: установка → вход → главная → настройки → палитра → телефон.
process.removeAllListeners('warning');
// Запуск: WS_URL=http://127.0.0.1:8787 WS_DATA_DIR=./data-test node test/e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { hotp } from '../server/lib/auth.js';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const URL = process.env.WS_URL || 'http://127.0.0.1:8787';
const DATA = process.env.WS_DATA_DIR || './data';
const SHOTS = process.env.WS_SHOTS || '';
const errors = [];
let lastStep = 0;
async function totp(secret) {
  // ждём новый шаг, чтобы сервер не отверг повтор кода
  while (Math.floor(Date.now() / 30000) <= lastStep) await new Promise((r) => setTimeout(r, 500));
  lastStep = Math.floor(Date.now() / 30000);
  return hotp(secret, lastStep);
}
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false }); };
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });

const token = fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim();
await page.goto(URL + '/#/setup?token=' + token);
await page.getByText('Добро пожаловать').waitFor();
await shot(page, '1-setup');
await page.getByPlaceholder('например, brocker').fill('brocker');
await page.getByPlaceholder('минимум 12 символов').fill('correct horse battery');
await page.getByPlaceholder('ещё раз').fill('correct horse battery');
await page.getByRole('button', { name: 'Дальше' }).click();
await page.locator('.qr svg').waitFor();
await shot(page, '2-totp');
const secret = (await page.locator('.secret > span').textContent()).replace(/\s/g, '');
await page.locator('input.code').fill(await totp(secret));
await page.getByRole('button', { name: 'Подтвердить' }).click();
await page.getByText('Коды восстановления').waitFor();
const codes = await page.locator('.codes span').allTextContents();
ok(codes.length === 10, 'выдано 10 кодов восстановления');
ok(await page.getByRole('button', { name: /Я сохранил/ }).isDisabled(), 'кнопка заблокирована до сохранения');
await page.getByRole('button', { name: 'Скачать' }).click();
await page.getByRole('button', { name: /Я сохранил/ }).click();
await page.locator('.metric').first().waitFor();
await page.waitForFunction(() => /\d/.test(document.querySelector('.metric-val')?.textContent || ''));
ok(true, 'после установки — главная с метриками');
await page.waitForTimeout(400);
await shot(page, '3-home');

await page.keyboard.press('Control+K');
await page.locator('.pal').waitFor();
await page.keyboard.type('telegr');
await shot(page, '4-palette');
await page.keyboard.press('Enter');
await page.getByText('Кому писать').waitFor();
ok(page.url().endsWith('#/settings/telegram'), 'палитра открыла настройки Telegram');
await page.locator('input[aria-label="Chat ID"]').first().fill('123456789');
await page.locator('input[aria-label="Подпись"]').first().fill('я');
await page.getByRole('button', { name: 'Сохранить' }).click();
await page.getByText('Сохранено').waitFor();
ok(true, 'chat ID сохранён');
await shot(page, '5-telegram');

await page.goto(URL + '/#/settings/sessions');
await page.getByText('это устройство').waitFor();
await page.goto(URL + '/#/m/vpn');
await page.getByText('Дорожная карта').waitFor();
await shot(page, '6-module');
ok(true, 'страница модуля VPN');

// мониторинг
await page.goto(URL + '/#/m/monitor');
await page.locator('.chart svg').first().waitFor();
ok(await page.locator('.chart-card').count() === 4, 'мониторинг: 4 графика');
await page.locator('.ptable tbody tr').first().waitFor();
ok(true, 'мониторинг: таблица процессов');
{
  const st = await page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => setTimeout(r, 150));
    const r = { y: scrollY, side: document.querySelector('.side').getBoundingClientRect().top, top: document.querySelector('.topbar').getBoundingClientRect().top };
    window.scrollTo(0, 0);
    return r;
  });
  ok(st.y > 100 && Math.abs(st.side) < 1 && Math.abs(st.top) < 1, 'меню и шапка стоят на месте при прокрутке (' + JSON.stringify(st) + ')');
}
await page.locator('.chart').first().hover({ position: { x: 200, y: 60 } });
ok(await page.locator('.chart.hover .chart-tip').first().isVisible(), 'подсказка графика при наведении');
await shot(page, 'm1-overview');
await page.getByRole('link', { name: 'Проверки' }).click();
await page.getByText('Что будем сторожить?').waitFor();
await page.locator('.card .kind', { hasText: 'Сайт' }).click();
await page.getByPlaceholder('https://example.com').fill(URL + '/api/state');
await page.getByPlaceholder('Как назвать').fill('Workspace API');
await page.locator('.sheet').getByRole('button', { name: 'Добавить', exact: true }).click();
await page.locator('.chk', { hasText: 'Workspace API' }).waitFor();
await page.waitForFunction(() => document.querySelector('.chk .chk-dot.up'), null, { timeout: 15000 });
ok(true, 'проверка сайта добавлена и зелёная');
await page.getByRole('button', { name: 'Добавить проверку' }).click();
await page.locator('.sheet .kind', { hasText: 'Порт' }).click();
await page.getByPlaceholder('db.example.com:5432').fill('127.0.0.1:59997');
await page.getByPlaceholder('Как назвать').fill('Закрытый порт');
await page.locator('.sheet').getByLabel('Тревога').selectOption('1');
await page.locator('.sheet').getByRole('button', { name: 'Добавить', exact: true }).click();
await page.waitForFunction(() => [...document.querySelectorAll('.chk')].some((e) => e.textContent.includes('Закрытый порт') && e.querySelector('.chk-dot.down')), null, { timeout: 20000 });
ok(true, 'закрытый порт — красный');
await page.getByRole('button', { name: 'Добавить проверку' }).click();
await page.locator('.sheet .kind', { hasText: 'Heartbeat' }).click();
await page.getByPlaceholder('Как назвать').fill('Ночной бэкап');
await page.locator('.sheet').getByRole('button', { name: 'Добавить', exact: true }).click();
await page.getByText('Ссылка для heartbeat').waitFor();
const hb = await page.locator('.sheet .secret > span').textContent();
ok(/\/hb\/[\w-]+$/.test(hb), 'heartbeat: показана ссылка');
await shot(page, 'm2-heartbeat');
await page.getByRole('button', { name: 'Готово' }).click();
const hbRes = await fetch(hb, { method: 'POST' });
ok(hbRes.status === 200, 'heartbeat-ссылка принимает сигнал');
await page.reload();
await page.waitForFunction(() => [...document.querySelectorAll('.chk')].some((e) => e.textContent.includes('Ночной бэкап') && e.querySelector('.chk-dot.up')), null, { timeout: 20000 });
await page.waitForTimeout(300);
await shot(page, 'm3-checks');
ok(true, 'heartbeat стал зелёным');
await page.locator('.chk', { hasText: 'Закрытый порт' }).locator('button[aria-label="Действия"]').click();
await page.getByRole('menuitem', { name: 'Заглушить на 1 час' }).click();
await page.locator('.chk', { hasText: 'Закрытый порт' }).locator('.badge', { hasText: '🔕' }).waitFor();
ok(true, 'проверка заглушена из меню');
await page.getByRole('link', { name: 'Инциденты' }).click();
await page.locator('.inc', { hasText: 'Закрытый порт' }).first().waitFor();
await page.waitForTimeout(300);
await shot(page, 'm4-alerts');
ok(true, 'инцидент виден');
await page.getByRole('link', { name: 'Правила' }).click();
await page.getByText('Тихие часы').waitFor();
await page.locator('.rule', { hasText: 'Тихие часы' }).locator('.switch').click();
await page.getByText('Есть несохранённые изменения').waitFor();
await shot(page, 'm5-rules');
await page.locator('.save-bar').getByRole('button', { name: 'Сохранить' }).click();
await page.getByText('Правила сохранены').waitFor();
ok(true, 'правила сохраняются');
await page.locator('.nav-item[data-id="monitor"] .cnt').waitFor({ timeout: 35000 }).catch(() => {});
ok(await page.locator('.nav-item[data-id="monitor"] .cnt').count() === 1, 'счётчик упавших в меню');

// пароли
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: URL });
const MASTER = 'тихий синий кит плывёт';
await page.goto(URL + '/#/m/vault');
await page.getByText('Новое хранилище паролей').waitFor();
await page.getByPlaceholder('минимум 10 символов').fill(MASTER);
await page.locator('.v-str').waitFor();
await page.getByPlaceholder('ещё раз').fill(MASTER);
await shot(page, 'v1-create');
await page.getByRole('button', { name: 'Создать хранилище' }).click();
await page.getByText('Подтверди, что запомнил').waitFor();
await page.locator('.v-check input').check();
await page.getByRole('button', { name: 'Создать хранилище' }).click();
await page.getByText('Пока пусто').waitFor();
ok(true, 'хранилище создано');
await page.locator('.v-list .kind', { hasText: 'Логин' }).click();
let sh = page.locator('.sheet', { hasText: 'Новая запись' });
await sh.getByPlaceholder('например, GitHub').fill('GitHub');
await sh.getByPlaceholder('me@example.com').fill('brocker');
await sh.getByRole('button', { name: 'Сгенерировать пароль' }).click();
await page.locator('.sheet', { hasText: 'Генератор' }).getByRole('button', { name: 'Использовать' }).click();
const genPass = await sh.locator('.pw-wrap input').inputValue();
ok(genPass.length >= 16, 'пароль из генератора подставлен');
await sh.getByPlaceholder('https://…').fill('github.com');
await sh.getByPlaceholder('секрет или otpauth://…').fill('otpauth://totp/GitHub:brocker?secret=JBSWY3DPEHPK3PXP&issuer=GitHub');
await sh.getByText('Сейчас код').waitFor();
await shot(page, 'v2-edit');
await sh.getByRole('button', { name: 'Сохранить' }).click();
await page.locator('.v-otp').waitFor();
const shownCode = (await page.locator('.v-otp').textContent()).replace(/\s/g, '');
const step = Math.floor(Date.now() / 30000);
ok([hotp('JBSWY3DPEHPK3PXP', step), hotp('JBSWY3DPEHPK3PXP', step - 1)].includes(shownCode), 'код 2FA совпадает с эталоном (' + shownCode + ')');
async function addLogin(name, user, pass) {
  await page.locator('.hero').getByRole('button', { name: 'Добавить' }).click();
  await page.getByRole('menuitem', { name: 'Логин' }).click();
  const s2 = page.locator('.sheet', { hasText: 'Новая запись' });
  await s2.getByPlaceholder('например, GitHub').fill(name);
  await s2.getByPlaceholder('me@example.com').fill(user);
  await s2.locator('.pw-wrap input').fill(pass);
  await s2.getByRole('button', { name: 'Сохранить' }).click();
  await s2.waitFor({ state: 'detached' });
}
await addLogin('Почта', 'me@mail.ru', 'qwerty123');
await addLogin('Форум', 'brocker', 'qwerty123');
await page.locator('.hero').getByRole('button', { name: 'Добавить' }).click();
await page.getByRole('menuitem', { name: 'Карта' }).click();
sh = page.locator('.sheet', { hasText: 'Новая запись' });
await sh.getByPlaceholder('например, GitHub').fill('Тинькофф');
await sh.getByPlaceholder('0000 0000 0000 0000').fill('4111 1111 1111 1111');
await sh.getByPlaceholder('ММ/ГГ').fill('12/29');
await sh.getByRole('button', { name: 'Сохранить' }).click();
await page.getByText('•••• 1111').waitFor();
ok(await page.locator('.v-row').count() === 4, 'в списке 4 записи');
await page.locator('.v-search').fill('почт');
await page.waitForTimeout(200);
ok(await page.locator('.v-row').count() === 1, 'поиск фильтрует');
await page.locator('.v-search').fill('');
await page.locator('.v-row', { hasText: 'GitHub' }).click();
await page.locator('.v-detail .v-otp').waitFor();
await page.waitForTimeout(300);
await shot(page, 'v3-list');
await page.locator('.v-detail').getByRole('button', { name: 'Скопировать Пароль' }).click();
ok(await page.evaluate(() => navigator.clipboard.readText()) === genPass, 'пароль копируется в буфер');

// Ctrl+K
await page.keyboard.press('Control+K');
await page.keyboard.type('Пароль: Почта');
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
ok(await page.evaluate(() => navigator.clipboard.readText()) === 'qwerty123', 'Ctrl+K копирует пароль записи');

// здоровье и генератор
await page.getByRole('link', { name: 'Здоровье' }).click();
await page.locator('.v-score-n').waitFor();
ok(await page.locator('.v-hgroup', { hasText: 'Повторяются' }).locator('.badge').textContent() === '2', 'здоровье: найдены повторы');
ok(await page.locator('.v-hgroup', { hasText: 'Слабые' }).locator('.badge').textContent() === '2', 'здоровье: найдены слабые');
await shot(page, 'v4-health');
await page.getByRole('link', { name: 'Генератор' }).click();
await page.locator('.v-gen-out').waitFor();
await page.locator('.v-gen').getByRole('button', { name: 'Фраза' }).click();
ok((await page.locator('.v-gen-out').textContent()).split('-').length === 4, 'генератор фраз');
await shot(page, 'v5-generator');

// импорт CSV
await page.getByRole('link', { name: 'Все' }).click();
await page.getByRole('button', { name: 'Настройки хранилища' }).click();
await page.getByRole('menuitem', { name: 'Импорт' }).click();
await page.locator('.sheet input[type=file]').setInputFiles({ name: 'chrome.csv', mimeType: 'text/csv', buffer: Buffer.from('name,url,username,password,note\nGitLab,https://gitlab.com,brocker,Zx9!mq2LwPa7,\nPočta,,u,p1,\n"Сервер, prod",https://1.2.3.4,root,"s""ecret",заметка\nGitLab,https://gitlab.com,brocker,Zx9!mq2LwPa7,\n') });
await page.getByText('Найдено записей: 4').waitFor();
await page.getByRole('button', { name: 'Импортировать 4' }).click();
await page.getByText(/Импортировано: 4/).waitFor();
ok(await page.locator('.v-row').count() === 8, 'импорт CSV');

// корзина
await page.locator('.v-row', { hasText: 'Форум' }).click();
await page.locator('.v-detail').getByRole('button', { name: 'Ещё' }).click();
await page.getByRole('menuitem', { name: 'В корзину' }).click();
await page.getByText(/Перенесено в корзину/).waitFor();
await page.getByRole('link', { name: /Корзина/ }).click();
await page.getByRole('button', { name: 'Вернуть' }).click();
await page.getByText('Корзина пуста').waitFor();
ok(true, 'корзина: удаление и восстановление');

// блокировка
await page.goto(URL + '/#/m/vault');
await page.locator('.v-row').first().waitFor();
await page.locator('.hero').getByRole('button', { name: 'Заблокировать' }).click();
await page.getByText('Хранилище заблокировано').first().waitFor();
await page.getByPlaceholder('мастер-пароль').fill('не тот пароль');
await page.getByRole('button', { name: 'Открыть' }).click();
await page.getByText('Мастер-пароль не подходит').waitFor();
await shot(page, 'v6-locked');
await page.getByPlaceholder('мастер-пароль').fill(MASTER);
await page.getByRole('button', { name: 'Открыть' }).click();
await page.locator('.v-row').first().waitFor();
ok(await page.locator('.v-row').count() === 8, 'разблокировка мастер-паролем');

// выход и вход заново
await page.locator('.side-foot .icon-btn').click();
await page.getByRole('menuitem', { name: 'Выйти' }).click();
await page.getByRole('heading', { name: 'Workspace' }).waitFor();
await shot(page, '7-login');
await page.getByPlaceholder('логин').fill('brocker');
await page.getByPlaceholder('пароль').fill('correct horse battery');
await page.getByRole('button', { name: 'Войти' }).click();
await page.locator('input.code').waitFor();
await page.locator('input.code').fill('000000');
await page.getByText('Код не подошёл').waitFor();
ok(true, 'неверный код отклонён');
await page.locator('input.code').fill(await totp(secret));
await page.locator('.metric').first().waitFor();
ok(true, 'вход с паролем и 2FA');
await page.goto(URL + '/#/m/vault');
await page.getByText('Хранилище заблокировано').first().waitFor();
ok(true, 'после выхода хранилище снова заблокировано');

// телефон
const phone = await browser.newContext({ ...devices['iPhone 13'], storageState: await ctx.storageState() });
const pp = await phone.newPage();
pp.on('pageerror', (e) => errors.push('phone: ' + e.message));
await pp.goto(URL + '/#/');
await pp.locator('.tabbar').waitFor();
await pp.waitForFunction(() => /\d/.test(document.querySelector('.metric-val')?.textContent || ''));
await pp.waitForTimeout(400);
await shot(pp, '8-phone-home');
ok(await pp.locator('.side').isHidden(), 'на телефоне сайдбар спрятан');
await pp.getByRole('button', { name: 'Ещё' }).click();
await pp.getByText('Все разделы').waitFor();
await pp.waitForTimeout(350);
await shot(pp, '9-phone-more');
await pp.locator('.sheet a.tile', { hasText: 'Настройки' }).click();
await pp.getByText('Двухфакторная защита').waitFor();
await shot(pp, '10-phone-settings');
await pp.goto(URL + '/#/m/mail');
await pp.getByText('Дорожная карта').waitFor();
await shot(pp, '11-phone-module');
await pp.goto(URL + '/#/m/monitor');
await pp.locator('.chart svg').first().waitFor();
await pp.waitForTimeout(400);
await shot(pp, 'm6-phone-overview');
await pp.goto(URL + '/#/m/monitor/checks');
await pp.locator('.chk').first().waitFor();
await pp.waitForTimeout(300);
await shot(pp, 'm7-phone-checks');
ok(await pp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'телефон: нет горизонтальной прокрутки');
await pp.goto(URL + '/#/m/monitor/rules');
await pp.getByText('Тихие часы').waitFor();
await shot(pp, 'm8-phone-rules');
await pp.goto(URL + '/#/m/vault');
await pp.getByPlaceholder('мастер-пароль').fill(MASTER);
await pp.getByRole('button', { name: 'Открыть' }).click();
await pp.locator('.v-row').first().waitFor();
await pp.waitForTimeout(300);
await shot(pp, 'v7-phone-list');
ok(await pp.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'телефон: пароли без горизонтальной прокрутки');
await pp.locator('.v-row', { hasText: 'GitHub' }).click();
await pp.locator('.sheet .v-otp').waitFor();
await pp.waitForTimeout(400);
await shot(pp, 'v8-phone-item');
await pp.goto(URL + '/#/m/vault/health');
await pp.locator('.v-score-n').waitFor();
await shot(pp, 'v9-phone-health');
const pl = await phone.newPage();
await phone.clearCookies();
await pl.goto(URL + '/#/');
await pl.getByRole('button', { name: 'Войти' }).waitFor();
await shot(pl, '12-phone-login');

ok(errors.length === 0, 'нет ошибок в консоли' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
console.log('ВСЁ ПРОШЛО');
