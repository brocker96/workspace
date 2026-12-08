#!/usr/bin/env python3
"""Workspace: установка и удаление программ «Рабочего стола».

Запускается от root службой workspace-apt.service, когда Workspace пишет apt-request.json.
Заявке не доверяет: сама проверяет имена пакетов и не даёт удалить то, без чего сервер не работает.
Журнал apt пишет в apt-log.txt (его показывает «Магазин»), итог — в apt-status.json.
Использование: apt-sync.py <apt-request.json> <apt-status.json> <apt-log.txt>
"""
import json, os, re, subprocess, sys, time

src, out, logf = sys.argv[1], sys.argv[2], sys.argv[3]
PKG = re.compile(r'^[a-z0-9][a-z0-9+.-]{0,99}(:[a-z0-9]{1,16})?$')
PROTECTED = re.compile(r'^(apt|dpkg|libc6|libc-bin|base-files|base-passwd|bash|coreutils|dash|debconf|init|init-system-helpers|login|passwd|mount|util-linux|sudo|systemd|systemd-sysv|libsystemd0|dbus|udev|openssh-server|openssh-client|ssh|caddy|nodejs|python3|python3-minimal|ufw|iptables|nftables|netplan\.io|ifupdown|network-manager|cloud-init|grub.*|linux-image.*|linux-generic.*|linux-headers.*|linux-modules.*|shim-signed|ca-certificates|openssl|tzdata|ubuntu-minimal|ubuntu-server|ubuntu-standard|postfix|dovecot-.*|rspamd|redis-server|wireguard.*|xray)$')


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


bad = [p for p in pkgs if not PKG.match(p)]
if action not in ('install', 'remove', 'update') or bad or (action != 'update' and not pkgs):
    done('error', error='заявка не прошла проверку: ' + ', '.join(bad or [str(action)]))
    sys.exit(0)
if action == 'remove' and any(PROTECTED.match(p) for p in pkgs):
    done('error', error='эти пакеты нужны серверу — удалять их нельзя')
    sys.exit(0)

status(**base, state='running')
env = dict(os.environ, DEBIAN_FRONTEND='noninteractive', LANG='C.UTF-8', LC_ALL='C.UTF-8', NEEDRESTART_MODE='a')
opts = ['-y', '-o', 'Dpkg::Options::=--force-confdef', '-o', 'Dpkg::Options::=--force-confold', '-o', 'APT::Color=0']
steps = [['apt-get', 'update']]
if action == 'install':
    steps.append(['apt-get', *opts, 'install', '--', *pkgs])
elif action == 'remove':
    steps.append(['apt-get', *opts, 'remove', '--', *pkgs])

code = 0
with open(logf, 'w') as log:
    os.chmod(logf, 0o644)
    for cmd in steps:
        log.write('$ ' + ' '.join(cmd) + '\n')
        log.flush()
        try:
            code = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env, timeout=1800).returncode
        except subprocess.TimeoutExpired:
            code = 124
        if code:
            break
    log.write('\n' + ('Готово ✓' if code == 0 else 'Ошибка, код ' + str(code)) + '\n')
done('done' if code == 0 else 'error', code=code)
