#!/usr/bin/env python3
"""Workspace: WireGuard-пропуск в панель (интерфейс wsgate).

Запускается от root службой workspace-wg.service: когда Workspace меняет wg.json (workspace-wg.path)
и раз в минуту (workspace-wg.timer), чтобы отдать Workspace свежие рукопожатия пропусков.
Поднимает и гасит интерфейс через wg-quick@wsgate, список пропусков меняет на лету (wg syncconf),
без обрыва остальных. Пиры видят только сам сервер: пересылка из wsgate запрещена (FORWARD DROP).
Порт в ufw открывает служба workspace-ports (Workspace сам добавляет его в ports.json).
Использование: wg-sync.py <wg.json> <wg.status>
"""
import hashlib, json, os, re, shutil, subprocess, sys, tempfile, time

IF = 'wsgate'
src, out = sys.argv[1], sys.argv[2]
ETC = os.environ.get('WG_DIR', '/etc/wireguard')
WG = os.environ.get('WG_BIN', 'wg')
WGQ = os.environ.get('WG_QUICK_BIN', 'wg-quick')
SYSCTL = os.environ.get('SYSTEMCTL_BIN', 'systemctl')
UNIT = 'wg-quick@' + IF
CONF = os.path.join(ETC, IF + '.conf')
STAMP = os.path.join(ETC, IF + '.stamp')
KEY = re.compile(r'^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$')
IPS = re.compile(r'^(10\.77\.0\.(\d{1,3})/32|fd77:7:7::(\d{1,3})/128)$')
ADDR = {'10.77.0.1/24', 'fd77:7:7::1/64'}


def status(**kw):
    kw['ts'] = int(time.time() * 1000)
    tmp = out + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(kw, f)
    os.chmod(tmp, 0o644)
    os.replace(tmp, out)


def run(*args):
    return subprocess.run(list(args), capture_output=True, text=True, timeout=60)


def is_up():
    return run(WG, 'show', IF).returncode == 0


def dump():
    peers = {}
    r = run(WG, 'show', IF, 'dump')
    for line in r.stdout.splitlines()[1:]:
        f = line.split('\t')
        if len(f) >= 7:
            peers[f[0]] = {'endpoint': f[2], 'handshake': int(f[4] or 0), 'rx': int(f[5] or 0), 'tx': int(f[6] or 0)}
    return peers


def write_secret(path, text):
    fd, tmp = tempfile.mkstemp(dir=ETC, prefix='.' + IF)
    with os.fdopen(fd, 'w') as f:
        f.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


if not shutil.which(WG) or not shutil.which(WGQ):
    status(installed=False, up=False, peers={}, error='не установлен wireguard-tools')
    sys.exit(0)

try:
    with open(src) as f:
        data = json.load(f)
except (FileNotFoundError, ValueError):
    data = {}

if not data.get('up'):
    run(SYSCTL, 'disable', '--now', UNIT)
    for p in (CONF, STAMP):
        if os.path.exists(p):
            os.remove(p)
    status(installed=True, up=is_up(), peers={})
    sys.exit(0)

# проверяем всё, что пришло от Workspace: в конфиг попадают только ключи, адреса и порт
port, priv = data.get('port'), data.get('privateKey', '')
addr = [a for a in data.get('address', []) if a in ADDR]
if not (isinstance(port, int) and 1024 <= port <= 65535) or not KEY.match(priv) or '10.77.0.1/24' not in addr:
    status(installed=True, up=is_up(), peers={}, error='wg.json не прошёл проверку')
    sys.exit(1)
iface = ['[Interface]', 'Address = ' + ', '.join(addr), 'ListenPort = %d' % port, 'PrivateKey = ' + priv,
         'PostUp = iptables -I FORWARD -i %i -j DROP || true; ip6tables -I FORWARD -i %i -j DROP || true',
         'PostDown = iptables -D FORWARD -i %i -j DROP || true; ip6tables -D FORWARD -i %i -j DROP || true', '']
peers = []
for p in data.get('peers', [])[:253]:
    pub, ips = p.get('publicKey', ''), [x for x in p.get('ips', []) if IPS.match(x)]
    if KEY.match(pub) and ips:
        peers += ['[Peer]', 'PublicKey = ' + pub, 'AllowedIPs = ' + ', '.join(ips), '']

os.makedirs(ETC, mode=0o700, exist_ok=True)
write_secret(CONF, '\n'.join(iface + peers))
stamp = hashlib.sha256('\n'.join(iface).encode()).hexdigest()
old = open(STAMP).read() if os.path.exists(STAMP) else ''
err = ''
if not is_up() or old != stamp:
    # новый адрес, порт или ключ сервера — перезапуск интерфейса (пропуска переподключатся сами)
    r = run(SYSCTL, 'restart', UNIT)
    if r.returncode:
        err = (r.stderr or r.stdout).strip()[-400:]
    run(SYSCTL, 'enable', UNIT)
    write_secret(STAMP, stamp)
else:
    # только список пропусков — на лету, остальных не трогаем
    strip = run(WGQ, 'strip', IF)
    fd, tmp = tempfile.mkstemp(dir=ETC, prefix='.' + IF)
    try:
        with os.fdopen(fd, 'w') as f:
            f.write(strip.stdout)
        r = run(WG, 'syncconf', IF, tmp)
        if r.returncode:
            err = (r.stderr or r.stdout).strip()[-400:]
    finally:
        os.remove(tmp)

up = is_up()
status(installed=True, up=up, port=port, peers=dump() if up else {}, error=err or None)
