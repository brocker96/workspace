#!/usr/bin/env python3
"""Workspace: установка и удаление программ «Рабочего стола».

Запускается от root службой workspace-apt.service, когда Workspace пишет apt-request.json.
Заявке не доверяет: сама проверяет имена пакетов и не даёт удалить то, без чего сервер не работает.
Журнал apt пишет в apt-log.txt (его показывает «Магазин»), итог — в apt-status.json.
Сторонние программы (Firefox от Mozilla, Google Chrome, Discord) ставятся только из своего списка источников ниже:
ключ репозитория скачивается по https и сверяется с зашитым отпечатком, .deb Discord — только с discord.com
и только если внутри действительно пакет discord. Адресов из заявки служба не берёт никогда.
Использование: apt-sync.py <apt-request.json> <apt-status.json> <apt-log.txt>
"""
import json, os, re, shutil, subprocess, sys, tempfile, time

src, out, logf = sys.argv[1], sys.argv[2], sys.argv[3]
PKG = re.compile(r'^[a-z0-9][a-z0-9+.-]{0,99}(:[a-z0-9]{1,16})?$')
# программы Flathub: «flathub:com.valvesoftware.Steam» (обратное доменное имя, как в самом Flathub)
FLAT = re.compile(r'^flathub:[A-Za-z0-9_-]{1,60}(\.[A-Za-z0-9_-]{1,60}){2,6}$')
FLATHUB = 'https://dl.flathub.org/repo/flathub.flatpakrepo'
DESK_USER = 'wsdesk'  # от него работают графические программы, если Workspace заходит по SSH под root
PROTECTED = re.compile(r'^(apt|dpkg|libc6|libc-bin|base-files|base-passwd|bash|coreutils|dash|debconf|init|init-system-helpers|login|passwd|mount|util-linux|sudo|systemd|systemd-sysv|libsystemd0|dbus|udev|openssh-server|openssh-client|ssh|caddy|nodejs|python3|python3-minimal|ufw|iptables|nftables|netplan\.io|ifupdown|network-manager|cloud-init|grub.*|linux-image.*|linux-generic.*|linux-headers.*|linux-modules.*|shim-signed|ca-certificates|openssl|tzdata|ubuntu-minimal|ubuntu-server|ubuntu-standard|postfix|dovecot-.*|rspamd|redis-server|wireguard.*|xray)$')


ETC = os.environ.get('WS_APT_ETC', '/etc/apt')  # для тестов — своя папка
SOURCES = {
    'mozilla': dict(title='Mozilla (Firefox)', key='https://packages.mozilla.org/apt/repo-signing-key.gpg',
                    fpr='35BAA0B33E9EB396F59CA838C0BA5CE6DC6315A3', keyfile='keyrings/packages.mozilla.org.asc', dearmor=False,
                    list='sources.list.d/mozilla.list', line='deb [signed-by={key}] https://packages.mozilla.org/apt mozilla main',
                    # иначе Ubuntu поставит свой «firefox» — заглушку, которая тянет snap
                    pin=('preferences.d/mozilla', 'Package: *\nPin: origin packages.mozilla.org\nPin-Priority: 1000\n')),
    'google': dict(title='Google Chrome', key='https://dl.google.com/linux/linux_signing_key.pub',
                   fpr='EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796', keyfile='keyrings/google-chrome.gpg', dearmor=True,
                   list='sources.list.d/google-chrome.list', line='deb [arch=amd64 signed-by={key}] https://dl.google.com/linux/chrome/deb/ stable main',
                   # после установки Chrome сам заменяет наш список своим .sources — тогда источник уже есть
                   own='sources.list.d/google-chrome.sources'),
    'discord': dict(title='Discord', deb='https://discord.com/api/download?platform=linux&format=deb', pkg='discord'),
}
PKG_SOURCE = {'firefox': 'mozilla', 'firefox-l10n-ru': 'mozilla', 'google-chrome-stable': 'google', 'discord': 'discord'}


def status(**kw):
    tmp = out + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(kw, f)
    os.chmod(tmp, 0o644)
    os.replace(tmp, out)


try:
    with open(src) as f:
        req = json.load(f)
except (FileNotFoundError, ValueError):
    sys.exit(0)

jid = str(req.get('id', ''))[:32]
try:
    with open(out) as f:
        if json.load(f).get('id') == jid:
            sys.exit(0)  # эту заявку уже выполнили (служба сработала ещё раз)
except (FileNotFoundError, ValueError):
    pass

action = req.get('action')
pkgs = [p for p in req.get('pkgs', []) if isinstance(p, str)][:20]
base = dict(id=jid, action=action, pkgs=pkgs, started=int(time.time() * 1000))


def done(state, code=None, error=None):
    status(**base, state=state, code=code, error=error, finished=int(time.time() * 1000))


bad = [p for p in pkgs if not (PKG.match(p) or (FLAT.match(p) and len(p) <= 160))]
if action not in ('install', 'remove', 'update', 'upgrade') or bad or (action in ('install', 'remove') and not pkgs):
    done('error', error='заявка не прошла проверку: ' + ', '.join(bad or [str(action)]))
    sys.exit(0)
if action == 'remove' and any(PROTECTED.match(p) for p in pkgs):
    done('error', error='эти пакеты нужны серверу — удалять их нельзя')
    sys.exit(0)

status(**base, state='running')
env = dict(os.environ, DEBIAN_FRONTEND='noninteractive', LANG='C.UTF-8', LC_ALL='C.UTF-8', NEEDRESTART_MODE='a')
opts = ['-y', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold', '-o', 'APT::Color=0']
flat = [p.split(':', 1)[1] for p in pkgs if p.startswith('flathub:')]
pkgs_apt = [p for p in pkgs if not p.startswith('flathub:')]
srcs = []
if action == 'install':
    for p in pkgs_apt:
        s = PKG_SOURCE.get(p.split(':')[0])
        if s and s not in srcs:
            srcs.append(s)
tmp = tempfile.mkdtemp(prefix='ws-apt-')
os.chmod(tmp, 0o755)  # apt качает от пользователя _apt — пусть видит .deb


def run(log, cmd, **kw):
    log.write('$ ' + ' '.join(cmd) + '\n')
    log.flush()
    try:
        return subprocess.run(cmd, stdout=kw.pop('stdout', log), stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env, timeout=1800, **kw).returncode
    except subprocess.TimeoutExpired:
        return 124


def fetch(log, url, dest, limit):
    return run(log, ['curl', '-fsSL', '--proto', '=https', '--tlsv1.2', '--retry', '2', '--max-filesize', str(limit), '-o', dest, url])


def add_repo(log, sid):
    """ключ (сверка отпечатка) + список + приоритет. Уже настроенный источник не трогаем."""
    s = SOURCES[sid]
    key = os.path.join(ETC, s['keyfile'])
    lst = os.path.join(ETC, s['list'])
    line = s['line'].format(key=key)
    if s.get('own') and os.path.exists(os.path.join(ETC, s['own'])):
        log.write('Источник «' + s['title'] + '» уже подключён (его настроила сама программа)\n')
        return 0
    if os.path.exists(key) and os.path.exists(lst):
        with open(lst) as f:
            if line in f.read():
                log.write('Источник «' + s['title'] + '» уже подключён\n')
                return 0
    log.write('Подключаю источник «' + s['title'] + '»\n')
    raw = os.path.join(tmp, sid + '.key')
    if fetch(log, s['key'], raw, 1 << 20):
        return 1
    out = subprocess.run(['gpg', '--batch', '--show-keys', '--with-colons', raw], capture_output=True, text=True, env=env).stdout
    prim = [l.split(':')[9] for l in out.splitlines() if l.startswith('fpr:')][:1]
    if prim != [s['fpr']]:
        log.write('Ключ источника не тот (ждал ' + s['fpr'] + ', пришёл ' + (prim[0] if prim else 'ничего') + ') — не подключаю\n')
        return 1
    os.makedirs(os.path.dirname(key), mode=0o755, exist_ok=True)
    if s['dearmor']:
        if run(log, ['gpg', '--batch', '--yes', '--dearmor', '-o', key + '.new', raw]):
            return 1
    else:
        shutil.copyfile(raw, key + '.new')
    os.chmod(key + '.new', 0o644)
    os.replace(key + '.new', key)
    os.makedirs(os.path.dirname(lst), mode=0o755, exist_ok=True)
    with open(lst, 'w') as f:
        f.write('# Workspace: источник «' + s['title'] + '» (ключ ' + s['fpr'] + ')\n' + line + '\n')
    os.chmod(lst, 0o644)
    if s.get('pin'):
        pf = os.path.join(ETC, s['pin'][0])
        os.makedirs(os.path.dirname(pf), mode=0o755, exist_ok=True)
        with open(pf, 'w') as f:
            f.write(s['pin'][1])
        os.chmod(pf, 0o644)
    return 0


def get_deb(log, sid):
    """свежий .deb с сайта программы; внутри должен быть именно тот пакет"""
    s = SOURCES[sid]
    log.write('Скачиваю ' + s['title'] + ' с ' + s['deb'].split('/')[2] + '\n')
    dest = os.path.join(tmp, sid + '.deb')
    if fetch(log, s['deb'], dest, 400 << 20):
        return None
    os.chmod(dest, 0o644)
    got = subprocess.run(['dpkg-deb', '-f', dest, 'Package'], capture_output=True, text=True, env=env).stdout.strip()
    if got != s['pkg']:
        log.write('В скачанном файле не тот пакет («' + got + '») — не ставлю\n')
        return None
    return dest


def has(cmd):
    return shutil.which(cmd) is not None


def desk_user(log):
    """обычный пользователь для графических программ (Chrome, Discord, Steam и flatpak не работают от root как надо)"""
    if subprocess.run(['id', DESK_USER], capture_output=True).returncode == 0:
        return
    log.write('Завожу пользователя «' + DESK_USER + '» — от него будут работать программы с окнами\n')
    run(log, ['useradd', '--create-home', '--shell', '/bin/bash', '--comment', 'Workspace desktop', DESK_USER])


def flatpak(log):
    """Flathub: сам flatpak из apt, потом источник flathub для всей системы"""
    c = 0
    if not has('flatpak'):
        c = run(log, ['apt-get', *opts, 'install', '--', 'flatpak'])
    if not c:
        c = run(log, ['flatpak', 'remote-add', '--system', '--if-not-exists', 'flathub', FLATHUB])
    return c


code = 0
try:
    with open(logf, 'w') as log:
        os.chmod(logf, 0o644)
        for sid in srcs:
            if 'line' in SOURCES[sid]:
                code = add_repo(log, sid)
                if code:
                    break
        if not code and (pkgs_apt or action in ('update', 'upgrade')):
            code = run(log, ['apt-get', 'update'])
        if not code and action == 'upgrade':
            code = run(log, ['apt-get', *opts, 'upgrade'])
            if not code and has('flatpak'):
                code = run(log, ['flatpak', 'update', '--system', '-y', '--noninteractive'])
        if not code and action in ('install', 'remove') and pkgs_apt:
            names = list(pkgs_apt)
            for sid in srcs:
                if 'deb' in SOURCES[sid]:
                    f = get_deb(log, sid)
                    if not f:
                        code = 1
                        break
                    names = [f if n.split(':')[0] == SOURCES[sid]['pkg'] else n for n in names]
            if not code:
                code = run(log, ['apt-get', *opts, action, '--', *names])
        if not code and action == 'install' and flat:
            code = flatpak(log)
            if not code:
                code = run(log, ['flatpak', 'install', '--system', '-y', '--noninteractive', 'flathub', *flat])
        if not code and action == 'remove' and flat:
            code = run(log, ['flatpak', 'uninstall', '--system', '-y', '--noninteractive', *flat])
            if not code:
                run(log, ['flatpak', 'uninstall', '--system', '-y', '--noninteractive', '--unused'])  # освободить место от ненужных сред
        if not code and action == 'install':
            desk_user(log)
        log.write('\n' + ('Готово ✓' if code == 0 else 'Ошибка, код ' + str(code)) + '\n')
finally:
    shutil.rmtree(tmp, ignore_errors=True)
done('done' if code == 0 else 'error', code=code)
