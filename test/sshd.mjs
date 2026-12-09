// Настоящий OpenSSH для тестов (нужен root и пакет openssh-server): свой конфиг, ключ хоста и ключ клиента
// во временной папке, вход только по ключу. startSshd({ port }) → { user, privateKey, close() } или null, если sshd нет.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

export async function startSshd({ port }) {
  if (!fs.existsSync('/usr/sbin/sshd') || process.getuid() !== 0) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-sshd-'));
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'host')]);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(dir, 'client')]);
  fs.copyFileSync(path.join(dir, 'client.pub'), path.join(dir, 'auth'));
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, 'cfg'), [
    'Port ' + port, 'ListenAddress 127.0.0.1', 'HostKey ' + path.join(dir, 'host'), 'PidFile ' + path.join(dir, 'pid'),
    'AuthorizedKeysFile ' + path.join(dir, 'auth'), 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'UsePAM no',
    'PermitRootLogin prohibit-password', 'StrictModes no', 'AllowStreamLocalForwarding yes', 'LogLevel ERROR', '',
  ].join('\n'));
  fs.mkdirSync('/run/sshd', { recursive: true });
  let log = '';
  const p = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', path.join(dir, 'cfg')], { stdio: ['ignore', 'pipe', 'pipe'] });
  p.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 50; i++) {
    const up = await new Promise((r) => { const s = require_net().connect(port, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
    if (up) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { user: 'root', privateKey: fs.readFileSync(path.join(dir, 'client'), 'utf8'), log: () => log,
    close: () => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
import net from 'node:net';
const require_net = () => net;
