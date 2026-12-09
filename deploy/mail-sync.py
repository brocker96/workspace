#!/usr/bin/env python3
"""Workspace: почта — перенос доменов, ящиков и пересылок из mail.json в Postfix и Dovecot.

Запускается от root службой workspace-mail.service: когда Workspace меняет mail.json и раз в час
(сертификат, порт 25, место ящиков). Пароли приходят уже хешами (SCRAM-SHA-256), открытых паролей тут нет.
Результат — в mail.status (его показывает Workspace): ключи DKIM, сертификат, службы, очередь, ошибки.
Использование: mail-sync.py <mail.json> <mail.status> [--check-25]
"""
import base64, glob, json, os, re, shutil, socket, subprocess, sys, time

PF = '/etc/postfix/workspace'
DV = '/etc/dovecot/workspace'
VMAIL = '/var/mail/vhosts'
TLS = '/etc/workspace-mail/tls'
DKIM = '/var/lib/rspamd/dkim'
SEL = 'ws'
CADDY = ['/var/lib/caddy/.local/share/caddy/certificates', '/root/.local/share/caddy/certificates']

DOMAIN = re.compile(r'^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$')
LOCAL = re.compile(r'^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$')
HASH = re.compile(r'^\{SCRAM-SHA-256\}\d{4,7},[A-Za-z0-9+/=]{16,64},[A-Za-z0-9+/=]{40,64},[A-Za-z0-9+/=]{40,64}$')

src, out = sys.argv[1], sys.argv[2]
force25 = '--check-25' in sys.argv
errors = []


def run(*args, **kw):
    try:
        return subprocess.run(list(args), capture_output=True, text=True, timeout=kw.pop('timeout', 60), **kw)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, '', str(e))


def write(path, text, mode=0o644, group=None):
    """Атомарно; возвращает True, если содержимое поменялось."""
    prev = None
    try:
        with open(path) as f:
            if f.read() == text:
                return False
        prev = os.stat(path).st_mtime
    except FileNotFoundError:
        pass
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        f.write(text)
    os.chmod(tmp, mode)
    if group:
        shutil.chown(tmp, 'root', group)
    # Dovecot замечает смену passwd-file по времени (секунды) и размеру; хеши одной длины — время должно сдвинуться
    if prev is not None and int(time.time()) <= int(prev):
        os.utime(tmp, (int(prev) + 1, int(prev) + 1))
    os.replace(tmp, path)
    return True


def addr_ok(a):
    if not isinstance(a, str) or a.count('@') != 1:
        return False
    l, d = a.split('@')
    return bool(LOCAL.match(l) and DOMAIN.match(d))


def prev_status():
    try:
        with open(out) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


# ---------- вход ----------
try:
    with open(src) as f:
        data = json.load(f)
except FileNotFoundError:
    data = {}
except ValueError as e:
    data = None
    errors.append(f'mail.json не читается: {e}')

old = prev_status()
if data is None:  # битый файл — ничего не трогаем
    old.update(ts=int(time.time() * 1000), errors=errors)
    write(out, json.dumps(old, ensure_ascii=False))
    sys.exit(1)

domains = sorted({d for d in (x.get('name') for x in data.get('domains', [])[:100]) if isinstance(d, str) and DOMAIN.match(d)})
dset = set(domains)

boxes = []
for b in data.get('mailboxes', [])[:2000]:
    a, h = b.get('addr'), b.get('hash')
    if not addr_ok(a) or a.split('@')[1] not in dset:
        errors.append(f'ящик пропущен: {a!r}')
        continue
    if not isinstance(h, str) or not HASH.match(h):
        errors.append(f'ящик {a}: неверный хеш пароля')
        continue
    q = b.get('quota_mb')
    boxes.append({'addr': a, 'hash': h, 'quota': int(q) if isinstance(q, int) and 0 < q <= 10_000_000 else 0,
                  'active': b.get('active', True) is not False})
local = {b['addr'] for b in boxes}

aliases = []
for x in data.get('aliases', [])[:5000]:
    frm, to = x.get('from'), [t for t in (x.get('to') or [])[:50] if addr_ok(t)]
    catch = isinstance(frm, str) and frm.startswith('@') and frm[1:] in dset
    if not (catch or (addr_ok(frm) and frm.split('@')[1] in dset)) or not to:
        errors.append(f'пересылка пропущена: {frm!r}')
        continue
    if frm in local:
        errors.append(f'пересылка {frm}: такой ящик уже есть')
        continue
    aliases.append((frm, to))

# ---------- Postfix ----------
maps_changed = False


def pmap(name, lines):
    global maps_changed
    path = f'{PF}/{name}'
    if write(path, ''.join(f'{k} {v}\n' for k, v in lines)) or not os.path.exists(path + '.db'):
        r = run('postmap', f'hash:{path}')
        maps_changed = True
        if r.returncode:
            errors.append(f'postmap {name}: {r.stderr.strip()}')

pmap('domains', [(d, 'OK') for d in domains])
pmap('mailboxes', [(b['addr'], b['addr'].split('@')[1] + '/' + b['addr'].split('@')[0] + '/') for b in boxes])
alias_lines = [(frm, ','.join(to)) for frm, to in aliases]
if any(frm.startswith('@') for frm, _ in aliases):  # «всё остальное» не должно перехватывать настоящие ящики
    alias_lines = [(a, a) for a in sorted(local)] + alias_lines
pmap('aliases', alias_lines)
senders = {a: {a} for a in local}
for frm, to in aliases:  # отправлять от адреса пересылки может ящик, куда она ведёт
    own = [t for t in to if t in local]
    if own:
        senders.setdefault(frm, set()).update(own)
pmap('senders', [(k, ','.join(sorted(v))) for k, v in sorted(senders.items())])

# ---------- Dovecot ----------
users = []
for b in sorted(boxes, key=lambda b: b['addr']):
    extra = [f"userdb_quota_rule=*:storage={b['quota']}M" if b['quota'] else 'userdb_quota_rule=*:storage=0']
    if not b['active']:
        extra.append('nologin=y')
    users.append(f"{b['addr']}:{b['hash']}::::::{' '.join(extra)}\n")
os.makedirs(DV, exist_ok=True)
users_changed = write(f'{DV}/users', ''.join(users), 0o640, 'dovecot')
mh = (data.get('master') or {}).get('hash')
master = f'workspace:{mh}::::::allow_nets=127.0.0.1/32,::1/128\n' if isinstance(mh, str) and HASH.match(mh) else ''
users_changed = write(f'{DV}/master', master, 0o640, 'dovecot') or users_changed

# ---------- удаление почты удалённых ящиков (только по просьбе Workspace) ----------
purged = []
for a in (data.get('purge') or [])[:500]:
    if not addr_ok(a) or a in local:
        continue
    l, d = a.split('@')
    p = os.path.join(VMAIL, d, l)
    if os.path.realpath(p).startswith(VMAIL + '/') and os.path.isdir(p):
        shutil.rmtree(p, ignore_errors=True)
    purged.append(a)
for d in (data.get('purge_domains') or [])[:100]:
    if isinstance(d, str) and DOMAIN.match(d) and d not in dset:
        p = os.path.join(VMAIL, d)
        if os.path.realpath(p).startswith(VMAIL + '/') and os.path.isdir(p):
            shutil.rmtree(p, ignore_errors=True)
        purged.append('@' + d)

# ---------- DKIM ----------
dkim = {}
for d in domains:
    key = f'{DKIM}/{d}.{SEL}.key'
    if not os.path.exists(key):
        r = run('rspamadm', 'dkim_keygen', '-s', SEL, '-d', d, '-b', '2048', '-k', key)
        if r.returncode:
            errors.append(f'DKIM {d}: {r.stderr.strip()}')
            continue
        os.chmod(key, 0o640)
        shutil.chown(key, '_rspamd', '_rspamd')
    r = subprocess.run(['openssl', 'pkey', '-in', key, '-pubout', '-outform', 'DER'], capture_output=True, timeout=30)
    if r.returncode == 0:
        dkim[d] = {'selector': SEL, 'value': 'v=DKIM1; k=rsa; p=' + base64.b64encode(r.stdout).decode()}

# ---------- сертификат: берём у Caddy, пока свой временный ----------
host = run('postconf', '-h', 'myhostname').stdout.strip()
tls = {'host': host, 'source': 'self'}
reload_tls = False
for base in CADDY:
    found = sorted(glob.glob(f'{base}/*/{host}/{host}.crt'), key=os.path.getmtime)
    if found:
        crt = found[-1]
        k = crt[:-4] + '.key'
        with open(crt) as f:
            c = f.read()
        with open(k) as f:
            kk = f.read()
        ch1 = write(f'{TLS}/fullchain.pem', c, 0o644)
        ch2 = write(f'{TLS}/key.pem', kk, 0o640, 'dovecot')
        reload_tls = ch1 or ch2
        tls['source'] = 'caddy'
        break
r = run('openssl', 'x509', '-in', f'{TLS}/fullchain.pem', '-noout', '-enddate', '-issuer')
for line in r.stdout.splitlines():
    if line.startswith('notAfter='):
        tls['until'] = line[9:]
    if line.startswith('issuer='):
        tls['issuer'] = line[7:].strip()
# ---------- доставляемость: исходящие по IPv4, чистые заголовки ----------
# Gmail и другие строго проверяют IPv6-отправителя (PTR, SPF) — у VPS IPv6 обычно без PTR, и письма уходят в спам.
# Поэтому по умолчанию наружу шлём только по IPv4; включить IPv6 можно в Workspace, когда для него заведён PTR.
def pval(spec):
    """значение параметра службы из master.cf (postconf -P), пусто — если не задан"""
    out_ = run('postconf', '-P', spec).stdout.strip()
    return out_.split(' = ', 1)[1].strip() if ' = ' in out_ else ''


deliver = data.get('deliver') or {}
v6 = []
try:
    with open('/proc/net/if_inet6') as f:
        for line in f:
            p = line.split()
            if len(p) >= 6 and p[3] == '00' and p[5] != 'lo' and not p[0].startswith('fe80'):
                v6.append(':'.join(p[0][i:i + 4] for i in range(0, 32, 4)))
except OSError:
    pass
out6 = bool(deliver.get('ipv6')) and bool(v6)
tune = False
if out6 and pval('smtp/unix/inet_protocols'):
    run('postconf', '-PX', 'smtp/unix/inet_protocols')
    tune = True
elif not out6 and pval('smtp/unix/inet_protocols') != 'ipv4':
    run('postconf', '-P', 'smtp/unix/inet_protocols=ipv4')
    tune = True
if run('postconf', '-h', 'smtp_address_preference').stdout.strip() != 'ipv4':
    run('postconf', '-e', 'smtp_address_preference = ipv4')
    tune = True
# письма из почтовых программ: убрать домашний IP отправителя и «подпись» программы — спам-фильтры
# считают домашние адреса подозрительными (Spamhaus PBL). Подпись DKIM эти заголовки не затрагивает.
CLEAN = f'{PF}/submission_header_cleanup'
if write(CLEAN, '/^Received:.*\\(Authenticated sender:/ IGNORE\n/^Received:.*with ESMTPSA/ IGNORE\n'
         '/^X-Originating-IP:/ IGNORE\n/^X-Mailer:/ IGNORE\n/^User-Agent:/ IGNORE\n'):
    tune = True
if 'subcleanup' not in run('postconf', '-M', 'subcleanup/unix').stdout:
    run('postconf', '-M', 'subcleanup/unix=subcleanup unix n - y - 0 cleanup')
    tune = True
if pval('subcleanup/unix/header_checks') != f'regexp:{CLEAN}':
    run('postconf', '-P', f'subcleanup/unix/header_checks=regexp:{CLEAN}')
    tune = True
for svc in ('submission', 'submissions'):
    if run('postconf', '-M', f'{svc}/inet').stdout.strip() and pval(f'{svc}/inet/cleanup_service_name') != 'subcleanup':
        run('postconf', '-P', f'{svc}/inet/cleanup_service_name=subcleanup')
        tune = True
maps_changed = maps_changed or tune
ipv6 = {'has': bool(v6), 'addr': v6[0] if v6 else '', 'out': out6}

# уже запущенные процессы Postfix видят новые карты не сразу — перечитать, чтобы новый адрес работал с первого письма
if reload_tls or maps_changed:
    run('postfix', 'reload')
if reload_tls:
    run('doveadm', 'reload')


# ---------- службы, очередь, место ----------
def alive(name):
    return run('pgrep', '-x', name).returncode == 0

services = {'postfix': alive('master'), 'dovecot': alive('dovecot'), 'rspamd': alive('rspamd')}
queue = {'total': 0, 'deferred': 0}
r = run('postqueue', '-j')
for line in r.stdout.splitlines():
    try:
        m = json.loads(line)
    except ValueError:
        continue
    queue['total'] += 1
    if m.get('queue_name') == 'deferred':
        queue['deferred'] += 1
        # почему не уходит: ответ сервера получателя (Gmail прямо пишет, чего не хватает)
        for rc in (m.get('recipients') or [])[:3]:
            why = rc.get('delay_reason')
            if why and len(queue.setdefault('reasons', [])) < 10:
                queue['reasons'].append({'to': str(rc.get('address', ''))[:200], 'why': str(why)[:600], 'at': int(m.get('arrival_time') or 0) * 1000})


def du(p):
    n = 0
    for root, _, files in os.walk(p):
        for f in files:
            try:
                n += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return n

usage = {b['addr']: du(os.path.join(VMAIL, b['addr'].split('@')[1], b['addr'].split('@')[0])) for b in boxes}

# ---------- исходящий порт 25 (многие хостеры закрывают): не чаще раза в 6 часов ----------
p25 = old.get('port25') or {}
if force25 or time.time() * 1000 - (p25.get('ts') or 0) > 6 * 3600 * 1000:
    res = 'blocked'
    for mx in ('gmail-smtp-in.l.google.com', 'mx.yandex.ru', 'mxs.mail.ru'):
        try:
            with socket.create_connection((mx, 25), timeout=6) as s:
                s.settimeout(6)
                if s.recv(64).startswith(b'220'):
                    res = 'open'
                    break
        except OSError:
            continue
    p25 = {'state': res, 'ts': int(time.time() * 1000)}

# Dovecot проверяет passwd-file не чаще раза в секунду: ответить, когда новый пароль уже действует
if users_changed:
    time.sleep(1.2)
write(out, json.dumps({
    'ts': int(time.time() * 1000), 'host': host, 'services': services, 'queue': queue, 'tls': tls,
    'dkim': dkim, 'usage': usage, 'port25': p25, 'purged': purged, 'errors': errors, 'ipv6': ipv6,
    'counts': {'domains': len(domains), 'mailboxes': len(boxes), 'aliases': len(aliases)},
}, ensure_ascii=False))
