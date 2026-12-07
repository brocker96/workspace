// Поддельный VPN-узел для тестов: SSH-сервер (ssh2), вход по паролю или ключу из ~/.ssh/authorized_keys,
// команды выполняет настоящий bash с HOME в своей папке — так агент deploy/vpn-node.sh работает по-настоящему
// (NODE_MODE=child: Xray запускается процессом вместо службы systemd, apt и ufw не трогаются).
// startNode({ port, password, home, env }) → { close, fingerprint }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import ssh2 from 'ssh2';

const { Server, utils } = ssh2;
export function startNode({ port, password, home, env = {}, user = 'root' }) {
  const hostKey = utils.generateKeyPairSync('ed25519').private;
  const fingerprint = 'SHA256:' + crypto.createHash('sha256').update(utils.parseKey(hostKey).getPublicSSH()).digest('base64').replace(/=+$/, '');
  fs.mkdirSync(home, { recursive: true });
  const conns = new Set();
  const keyOk = (key) => {
    let lines = [];
    try { lines = fs.readFileSync(path.join(home, '.ssh/authorized_keys'), 'utf8').split('\n').filter(Boolean); } catch { return false; }
    return lines.some((l) => { const k = utils.parseKey(l); return !(k instanceof Error) && k.type === key.algo && k.getPublicSSH().equals(key.data) ? k : false; });
  };
  const srv = new Server({ hostKeys: [hostKey] }, (client) => {
    conns.add(client);
    client.on('close', () => conns.delete(client));
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.username !== user) return ctx.reject();
      if (ctx.method === 'password' && password && ctx.password === password) return ctx.accept();
      if (ctx.method === 'publickey' && keyOk(ctx.key)) {
        if (!ctx.signature) return ctx.accept();
        const line = fs.readFileSync(path.join(home, '.ssh/authorized_keys'), 'utf8').split('\n').filter(Boolean).map((l) => utils.parseKey(l)).find((k) => !(k instanceof Error) && k.getPublicSSH().equals(ctx.key.data));
        if (line && line.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
      }
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => client.on('session', (accept) => {
      const sess = accept();
      sess.on('exec', (acc, _rej, info) => {
        const ch = acc();
        const p = spawn('bash', ['-c', info.command], { cwd: home, env: { ...process.env, HOME: home, ...env } });
        ch.pipe(p.stdin);
        p.stdout.pipe(ch, { end: false });
        p.stderr.pipe(ch.stderr, { end: false });
        p.on('close', (code) => { ch.exit(code == null ? 1 : code); ch.end(); });
      });
    }));
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ fingerprint, close: () => { conns.forEach((c) => c.end()); srv.close(); } })));
}
