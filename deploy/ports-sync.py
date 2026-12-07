#!/usr/bin/env python3
"""Workspace: правила ufw для портов «Серверов».

Запускается от root службой workspace-ports.service, когда Workspace меняет ports.json.
Трогает только свои правила (с комментарием workspace-srv): добавляет нужные, удаляет лишние.
Результат пишет в ports.status, его показывает Workspace.
Использование: ports-sync.py <ports.json> <ports.status>
"""
import json, os, re, shutil, subprocess, sys, time

TAG = 'workspace-srv'
src, out = sys.argv[1], sys.argv[2]


def status(**kw):
    kw['ts'] = int(time.time() * 1000)
    tmp = out + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(kw, f)
    os.chmod(tmp, 0o644)
    os.replace(tmp, out)


def ufw(*args):
    return subprocess.run(['ufw', *args], capture_output=True, text=True, timeout=60)


if not shutil.which('ufw'):
    status(ufw='absent', ports=[])
    sys.exit(0)

try:
    with open(src) as f:
        data = json.load(f)
except FileNotFoundError:
    data = {'ports': []}

want = set()
for p in data.get('ports', [])[:200]:
    port, proto = p.get('port'), p.get('proto')
    if isinstance(port, int) and 1024 <= port <= 65535 and proto in ('tcp', 'udp'):
        want.add((port, proto))

have = set()
for line in ufw('show', 'added').stdout.splitlines():
    m = re.search(r'\ballow (\d+)/(tcp|udp)\b.*comment \'' + TAG + "'", line)
    if m:
        have.add((int(m.group(1)), m.group(2)))

errors = []
for port, proto in sorted(have - want):
    r = ufw('delete', 'allow', f'{port}/{proto}')
    if r.returncode:
        errors.append(r.stderr.strip() or r.stdout.strip())
for port, proto in sorted(want - have):
    r = ufw('allow', f'{port}/{proto}', 'comment', TAG)
    if r.returncode:
        errors.append(r.stderr.strip() or r.stdout.strip())

active = 'Status: active' in ufw('status').stdout
status(ufw='active' if active else 'inactive', ports=[{'port': p, 'proto': x} for p, x in sorted(want)], error='; '.join(errors)[:500] or None)
