// Тест root-службы установки программ (deploy/apt-sync.py) с поддельными curl, gpg, apt-get, flatpak, dpkg-deb и useradd:
// сторонние источники (Mozilla, Google) — ключ сверяется по отпечатку, список и приоритет пишутся один раз, чужой ключ —
// отказ; Discord .deb — только если внутри пакет discord; Flathub — remote-add, install/uninstall --system;
// «Обновить всё»; кривые имена и удаление системного — отказ; адресов из заявки служба не берёт.
// Запуск: node test/apt-sync.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-aptsync-'));
const BIN = path.join(T, 'bin'); fs.mkdirSync(BIN);
const CALLS = path.join(T, 'calls.txt');
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
const sh = (name, body) => fs.writeFileSync(path.join(BIN, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
const log = `echo "$(basename "$0") $*" >> "${CALLS}"`;
sh('apt-get', log + '\n[ -n "$FAIL_APT" ] && exit 100; exit 0');
sh('flatpak', log + '\nexit 0');
sh('useradd', log + `\nfor u; do :; done; echo "$u" >> "${T}/users"; exit 0`);
sh('id', `[ "$1" = wsdesk ] && grep -qx wsdesk "${T}/users" 2>/dev/null && exit 0; [ "$1" = wsdesk ] && exit 1; exec /usr/bin/id "$@"`);
// curl: что качать — по адресу; ключ подменяется через FAKE_KEY, содержимое .deb — через FAKE_DEB
sh('curl', log + `
out=; for a; do [ "$prev" = -o ] && out="$a"; prev="$a"; url="$a"; done
case "$url" in
  *packages.mozilla.org*) echo "\${FAKE_KEY:-MOZ}" > "$out" ;;
  *dl.google.com*) echo "\${FAKE_KEY:-GOOGLE}" > "$out" ;;
  *discord.com*) echo "DEB:\${FAKE_DEB:-discord}" > "$out" ;;
  *) exit 22 ;;
esac`);
sh('gpg', `case "$*" in
  *--show-keys*) for f; do :; done; k=$(cat "$f"); case "$k" in
    MOZ) echo "pub:u:255:22:X:::::"; echo "fpr:::::::::35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3:" ;;
    GOOGLE) echo "fpr:::::::::EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796:"; echo "fpr:::::::::3B068FB4789ABE4AEFA3BB491397BC53640DB551:" ;;
    *) echo "fpr:::::::::0000000000000000000000000000000000000BAD:" ;;
  esac ;;
  *--dearmor*) o=; for a; do [ "$p" = -o ] && o="$a"; p="$a"; f="$a"; done; cp "$f" "$o" ;;
esac`);
sh('dpkg-deb', 'sed -n "s/^DEB://p" "$2"');

let n = 0;
function run(req, env = {}) {
  const ETC = env.ETC || path.join(T, 'etc');
  fs.writeFileSync(CALLS, '');
  const d = path.join(T, 'j' + ++n); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'req.json'), JSON.stringify({ id: 'j' + n, ...req }));
  execFileSync('python3', [path.join(ROOT, 'deploy/apt-sync.py'), path.join(d, 'req.json'), path.join(d, 'st.json'), path.join(d, 'log.txt')],
    { env: { ...process.env, PATH: BIN + ':/usr/bin:/bin', WS_APT_ETC: ETC, ...env }, stdio: 'pipe' });
  return { st: JSON.parse(fs.readFileSync(path.join(d, 'st.json'), 'utf8')), log: fs.existsSync(path.join(d, 'log.txt')) ? fs.readFileSync(path.join(d, 'log.txt'), 'utf8') : '', calls: fs.readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) };
}
const ETC = path.join(T, 'etc');
try {
  // Firefox от Mozilla
  let r = run({ action: 'install', pkgs: ['firefox', 'firefox-l10n-ru'], src: 'https://evil.example/key', url: 'https://evil.example' });
  ok(r.st.state === 'done', 'Firefox: установка прошла');
  const list = fs.readFileSync(path.join(ETC, 'sources.list.d/mozilla.list'), 'utf8');
  ok(list.includes('deb [signed-by=' + path.join(ETC, 'keyrings/packages.mozilla.org.asc') + '] https://packages.mozilla.org/apt mozilla main'), 'источник Mozilla: свой ключ (signed-by), только для этого репозитория');
  ok(/Pin: origin packages.mozilla.org\nPin-Priority: 1000/.test(fs.readFileSync(path.join(ETC, 'preferences.d/mozilla'), 'utf8')), 'приоритет Mozilla — чтобы не встала заглушка-snap из Ubuntu');
  ok(fs.readFileSync(path.join(ETC, 'keyrings/packages.mozilla.org.asc'), 'utf8').trim() === 'MOZ', 'ключ сохранён после сверки отпечатка');
  ok(r.calls.filter((c) => c.startsWith('curl')).length === 1 && !r.calls.some((c) => c.includes('evil')), 'качается только свой адрес — адреса из заявки служба не берёт');
  ok(r.calls.indexOf('apt-get update') >= 0 && r.calls.some((c) => /^apt-get .* install -- firefox firefox-l10n-ru$/.test(c)), 'apt-get update, потом install');
  ok(r.calls.includes('useradd --create-home --shell /bin/bash --comment Workspace desktop wsdesk'), 'заведён пользователь рабочего стола wsdesk');
  r = run({ action: 'install', pkgs: ['firefox'] });
  ok(!r.calls.some((c) => c.startsWith('curl')) && /уже подключён/.test(r.log) && !r.calls.some((c) => c.startsWith('useradd')), 'второй раз источник и пользователь не трогаются');

  // чужой ключ
  const ETC2 = path.join(T, 'etc2');
  r = run({ action: 'install', pkgs: ['google-chrome-stable'] }, { ETC: ETC2, FAKE_KEY: 'EVIL' });
  ok(r.st.state === 'error' && /Ключ источника не тот/.test(r.log) && !fs.existsSync(path.join(ETC2, 'sources.list.d/google-chrome.list')) && !r.calls.some((c) => c.startsWith('apt-get')), 'ключ с чужим отпечатком — источник не подключён, apt не запускался');
  r = run({ action: 'install', pkgs: ['google-chrome-stable'] }, { ETC: ETC2 });
  ok(r.st.state === 'done' && /arch=amd64 signed-by=.*google-chrome\.gpg\] https:\/\/dl\.google\.com\/linux\/chrome\/deb\/ stable main/.test(fs.readFileSync(path.join(ETC2, 'sources.list.d/google-chrome.list'), 'utf8')), 'Google Chrome: свой источник с верным ключом');
  fs.writeFileSync(path.join(ETC2, 'sources.list.d/google-chrome.sources'), 'Types: deb\n'); fs.rmSync(path.join(ETC2, 'sources.list.d/google-chrome.list'));
  r = run({ action: 'install', pkgs: ['google-chrome-stable'] }, { ETC: ETC2 });
  ok(!r.calls.some((c) => c.startsWith('curl')) && !fs.existsSync(path.join(ETC2, 'sources.list.d/google-chrome.list')), 'Chrome сам настроил свой .sources — второй список не пишем (иначе конфликт в apt)');

  // Discord .deb
  r = run({ action: 'install', pkgs: ['discord', 'htop'] });
  const inst = r.calls.find((c) => / install -- /.test(c)) || '';
  ok(r.st.state === 'done' && /install -- \/\S+\/discord\.deb htop$/.test(inst), 'Discord: свежий .deb с discord.com ставится через apt (с зависимостями)');
  r = run({ action: 'install', pkgs: ['discord'] }, { FAKE_DEB: 'evil-package' });
  ok(r.st.state === 'error' && /не тот пакет/.test(r.log) && !r.calls.some((c) => / install -- /.test(c)), 'в скачанном .deb не discord — не ставлю');

  // Flathub
  r = run({ action: 'install', pkgs: ['flathub:com.valvesoftware.Steam', 'flathub:com.jetbrains.IntelliJ-IDEA-Community'] });
  ok(r.st.state === 'done' && r.calls.includes('flatpak remote-add --system --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo')
    && r.calls.includes('flatpak install --system -y --noninteractive flathub com.valvesoftware.Steam com.jetbrains.IntelliJ-IDEA-Community'), 'Flathub: источник для всей системы и установка Steam и IntelliJ');
  ok(!r.calls.includes('apt-get update'), 'только Flathub — apt не дёргаем');
  r = run({ action: 'remove', pkgs: ['flathub:com.valvesoftware.Steam'] });
  ok(r.calls.includes('flatpak uninstall --system -y --noninteractive com.valvesoftware.Steam') && r.calls.includes('flatpak uninstall --system -y --noninteractive --unused'), 'удаление из Flathub и уборка ненужных сред');
  r = run({ action: 'upgrade', pkgs: [] });
  ok(r.st.state === 'done' && r.calls.some((c) => /^apt-get .* upgrade$/.test(c)) && r.calls.includes('flatpak update --system -y --noninteractive'), '«Обновить всё»: apt upgrade и flatpak update');

  // отказы
  for (const [req, why] of [[{ action: 'install', pkgs: ['flathub:com.evil;rm -rf'] }, 'имя Flathub с мусором'], [{ action: 'install', pkgs: ['flathub:evil.app'] }, 'имя Flathub из двух частей'],
    [{ action: 'install', pkgs: ['--allow-unauthenticated'] }, 'опция вместо пакета'], [{ action: 'remove', pkgs: ['openssh-server'] }, 'удалить openssh-server'], [{ action: 'shell', pkgs: ['htop'] }, 'неизвестное действие']]) {
    r = run(req);
    ok(r.st.state === 'error' && !r.calls.length, 'отказ: ' + why);
  }
  r = run({ action: 'install', pkgs: ['htop'] }, { FAIL_APT: '1' });
  ok(r.st.state === 'error' && r.st.code === 100 && /Ошибка, код 100/.test(r.log), 'apt упал — ошибка с кодом в журнале');
  fs.rmSync(T, { recursive: true, force: true });
} catch (e) { console.error(e); fs.rmSync(T, { recursive: true, force: true }); process.exit(1); }
