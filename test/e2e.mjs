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
const pl = await phone.newPage();
await phone.clearCookies();
await pl.goto(URL + '/#/');
await pl.getByRole('button', { name: 'Войти' }).waitFor();
await shot(pl, '12-phone-login');

ok(errors.length === 0, 'нет ошибок в консоли' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
console.log('ВСЁ ПРОШЛО');
