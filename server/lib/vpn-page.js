// Страница устройства VPN: та же ссылка, что и подписка. Браузер получает эту страницу (поставить приложение,
// добавить в него VPN одной кнопкой, QR для телефона), а VPN-клиент — сами ключи. Без входа: ссылка и есть доступ.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { config } from './config.js';

// тот же генератор QR, что и в браузере (web/vendor), в отдельном контексте
const qrcode = vm.runInNewContext(fs.readFileSync(path.join(config.root, 'web/vendor/qrcode.js'), 'utf8') + ';qrcode', {});
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function qrSvg(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); }

const REL = 'https://github.com/hiddify/hiddify-app/releases/latest/download/';
export const APPS = {
  ios: { name: 'iPhone и iPad', get: [['App Store', 'https://apps.apple.com/us/app/hiddify-proxy-vpn/id6596777532']] },
  android: { name: 'Android', get: [['Google Play', 'https://play.google.com/store/apps/details?id=app.hiddify.com'], ['APK-файл', REL + 'Hiddify-Android-universal.apk']] },
  windows: { name: 'Windows', get: [['Microsoft Store', 'https://apps.microsoft.com/detail/9ndgwm32bnxk'], ['Установщик .exe', REL + 'Hiddify-Windows-Setup-x64.exe']] },
  linux: { name: 'Linux', get: [['AppImage', REL + 'Hiddify-Linux-x64.AppImage'], ['.deb (Ubuntu, Debian)', REL + 'Hiddify-Debian-x64.deb']] },
  macos: { name: 'macOS', get: [['Установщик .dmg', REL + 'Hiddify-MacOS.dmg']] },
};
export function osFromUa(ua) {
  ua = String(ua || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return /Mobile/.test(ua) ? 'ios' : 'macos';
  if (/Linux|X11|CrOS/i.test(ua)) return 'linux';
  return '';
}
const fmt = (n) => { const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 1 : 0) : Math.round(n)) + ' ' + u[i]; };

export function devicePage({ d, url, usable, platform }) {
  const os = APPS[platform] ? platform : 'ios';
  const mobile = platform === 'ios' || platform === 'android';
  const name = 'Workspace · ' + d.name;
  const deep = 'hiddify://import/' + url + '#' + encodeURIComponent(name);
  const tabs = Object.entries(APPS).map(([k, a]) => `<input type="radio" name="os" id="os-${k}"${k === os ? ' checked' : ''}><label for="os-${k}">${esc(a.name)}</label>`).join('');
  const panes = Object.entries(APPS).map(([k, a]) => `<section class="pane p-${k}">
  <div class="step"><b>1</b><div><h3>Поставь Hiddify</h3><p>Бесплатный клиент для VLESS + Reality, без рекламы и регистрации.</p>
    <div class="btns">${a.get.map(([t, href], i) => `<a class="btn${i ? '' : ' pri'}" href="${esc(href)}" rel="noreferrer">${esc(t)}</a>`).join('')}</div></div></div>
  <div class="step"><b>2</b><div><h3>Добавь этот VPN</h3>
    <div class="btns"><a class="btn pri" href="${esc(deep)}">Открыть в Hiddify</a><button class="btn" type="button" data-copy="${esc(url)}">Скопировать ссылку</button></div>
    <p class="hint">Не открылось? Скопируй ссылку, в Hiddify нажми «+» → «Добавить из буфера обмена».${k === 'linux' ? ' Для терминала есть <a href="' + esc(url) + '?format=json" download="workspace-vpn.json">конфиг Xray</a>: <code>xray run -c workspace-vpn.json</code> — SOCKS 127.0.0.1:10808, HTTP :10809.' : ''}</p></div></div>
  <div class="step"><b>3</b><div><h3>Подключись</h3><p>Нажми большую кнопку в Hiddify.${k === 'ios' || k === 'android' ? ' В первый раз телефон спросит разрешение на VPN — разреши.' : ''} Ключ обновляется сам: если владелец поменяет настройки, ничего делать не нужно.</p></div></div>
</section>`).join('');
  const css = Object.keys(APPS).map((k) => `#os-${k}:checked~.panes .p-${k}`).join(',') + '{display:block}' +
    Object.keys(APPS).map((k) => `#os-${k}:checked+label`).join(',') + '{background:#3b82f6;color:#fff;border-color:transparent}';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="dark">
<title>${esc(name)}</title><link rel="icon" href="/icons/icon.svg"><style>
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e6eaf2;background:#0b0f17 radial-gradient(1000px 600px at 10% -10%,#1d3b74 0,transparent 60%) no-repeat;min-height:100vh}
main{max-width:640px;margin:0 auto;padding:28px 18px 40px}.top{display:flex;gap:14px;align-items:center;margin-bottom:18px}
.logo{width:48px;height:48px;border-radius:14px;background:linear-gradient(135deg,#3b82f6,#6366f1);display:grid;place-items:center;flex:none}
h1{font-size:22px;margin:0}h1+p{margin:2px 0 0;color:#93a0b5}h3{margin:0 0 4px;font-size:16px}p{margin:0 0 8px}
.card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:16px;margin:14px 0}
.off{border-color:#f87171;color:#fecaca}.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 4px}.tabs input{position:absolute;opacity:0;pointer-events:none}
.tabs label{padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.12);cursor:pointer;font-size:14px;color:#c6cfdd}
.panes{flex-basis:100%}.pane{display:none}.step{display:flex;gap:12px;padding:14px 0;border-top:1px solid rgba(255,255,255,.06)}.step:first-child{border:0}
.step>b{flex:none;width:28px;height:28px;border-radius:50%;background:rgba(59,130,246,.18);color:#93c5fd;display:grid;place-items:center;font-size:14px}
.step>div{min-width:0;flex:1}.btns{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e6eaf2;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn.pri{background:#3b82f6;border-color:transparent;color:#fff}.btn.done{background:#16a34a;border-color:transparent}
.hint{color:#93a0b5;font-size:13.5px}a{color:#93c5fd}code{font:12.5px ui-monospace,monospace;background:rgba(255,255,255,.07);padding:1px 5px;border-radius:6px;word-break:break-all}
.qr{display:flex;gap:16px;align-items:center}.qr svg{width:148px;height:148px;flex:none;background:#fff;padding:10px;border-radius:14px}.qr svg rect{fill:#fff}.qr svg path{fill:#0b0f17}
.meta{display:flex;flex-wrap:wrap;gap:6px 18px;color:#93a0b5;font-size:13.5px}.foot{color:#6b778c;font-size:12.5px;text-align:center;margin-top:22px}
@media(max-width:480px){.qr{flex-direction:column;text-align:center}.btns .btn{flex:1 1 100%}}${css}</style></head><body><main>
<div class="top"><div class="logo"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg></div>
<div><h1>${esc(d.name)}</h1><p>Личный VPN Workspace · VLESS + Reality</p></div></div>
${usable ? '' : '<div class="card off"><b>Устройство отключено.</b> Подключиться сейчас не получится — напиши владельцу.</div>'}
<div class="card"><div class="tabs">${tabs}<div class="panes">${panes}</div></div></div>
${mobile ? '' : `<div class="card qr">${qrSvg(url)}<div><h3>Настраиваешь телефон?</h3><p class="hint">Наведи на код камеру телефона — откроется эта же страница с кнопками для него. Или отсканируй код прямо в Hiddify: «+» → «Сканировать QR».</p></div></div>`}
<div class="card meta"><span>Скачано: ${fmt(d.down)}</span><span>Отправлено: ${fmt(d.up)}</span>${d.limit_bytes ? `<span>Лимит: ${fmt(d.limit_bytes)}</span>` : ''}${d.expires ? `<span>До ${esc(new Date(d.expires).toLocaleDateString('ru-RU'))}</span>` : ''}</div>
<p class="foot">Ссылка личная: по ней подключается только это устройство. Не пересылай её — если она утекла, владелец выпустит новую одной кнопкой.</p>
</main><script src="/js/sub-page.js?v=1"></script></body></html>`;
}
