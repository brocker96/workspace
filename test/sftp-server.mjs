// Маленький SFTP-сервер для тестов: отдаёт папку как корень (chroot), вход по паролю или ключу.
// startSftp({ root, port, password, publicKey }) → { close, hostKeyFingerprint }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ssh2 from 'ssh2';

const { Server, utils } = ssh2;
const { STATUS_CODE, flagsToString } = utils.sftp;

export function makeKeys() {
  return { host: utils.generateKeyPairSync('ed25519'), client: utils.generateKeyPairSync('ed25519') };
}

export function startSftp({ root, port, user = 'tester', password, clientPublicKey, hostKey }) {
  const pub = clientPublicKey ? utils.parseKey(clientPublicKey) : null;
  const hostParsed = utils.parseKey(hostKey);
  const fp = 'SHA256:' + crypto.createHash('sha256').update(hostParsed.getPublicSSH()).digest('base64').replace(/=+$/, '');
  const conns = new Set();
  const srv = new Server({ hostKeys: [hostKey] }, (client) => {
    conns.add(client);
    client.on('close', () => conns.delete(client));
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.username !== user) return ctx.reject();
      if (ctx.method === 'password' && password && ctx.password === password) return ctx.accept();
      if (ctx.method === 'publickey' && pub && ctx.key.algo === pub.type && ctx.key.data.equals(pub.getPublicSSH())) {
        if (!ctx.signature) return ctx.accept();
        if (pub.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
      }
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => client.on('session', (accept) => {
      const sess = accept();
      const pty = { cols: 80, rows: 24 };
      sess.on('sftp', (acc) => serve(acc(), root));
      sess.on('pty', (acc, _rej, info) => { pty.cols = info.cols; pty.rows = info.rows; acc && acc(); });
      sess.on('window-change', (acc, _rej, info) => { pty.cols = info.cols; pty.rows = info.rows; acc && acc(); });
      sess.on('shell', (acc) => fakeShell(acc(), user, pty));
    }));
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({
    fingerprint: fp,
    close: () => { conns.forEach((c) => c.end()); srv.close(); },
  })));
}

function serve(sftp, root) {
  const handles = new Map();
  let next = 0;
  const real = (p) => { const n = path.posix.normalize('/' + String(p)); return path.join(root, n); };
  const attrsOf = (st) => ({ mode: st.mode, uid: st.uid, gid: st.gid, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
  const fail = (id, e) => sftp.status(id, e && e.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : e && (e.code === 'EACCES' || e.code === 'EPERM') ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE, e && e.message);
  const wrap = (fn) => (id, ...a) => { try { fn(id, ...a); } catch (e) { fail(id, e); } };
  const newHandle = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(next++); handles.set(b.toString('hex'), v); return b; };
  const get = (h) => handles.get(h.toString('hex'));

  sftp.on('REALPATH', wrap((id, p) => {
    const n = path.posix.normalize('/' + (p === '.' ? '' : p));
    sftp.name(id, [{ filename: n, longname: n, attrs: {} }]);
  }));
  sftp.on('STAT', wrap((id, p) => sftp.attrs(id, attrsOf(fs.statSync(real(p))))));
  sftp.on('LSTAT', wrap((id, p) => sftp.attrs(id, attrsOf(fs.lstatSync(real(p))))));
  sftp.on('FSTAT', wrap((id, h) => sftp.attrs(id, attrsOf(fs.fstatSync(get(h).fd)))));
  sftp.on('OPEN', wrap((id, p, flags, attrs) => {
    const fd = fs.openSync(real(p), flagsToString(flags), attrs && attrs.mode != null ? attrs.mode : 0o644);
    sftp.handle(id, newHandle({ fd }));
  }));
  sftp.on('READ', wrap((id, h, offset, len) => {
    const buf = Buffer.alloc(len);
    const n = fs.readSync(get(h).fd, buf, 0, len, offset);
    if (!n) return sftp.status(id, STATUS_CODE.EOF);
    sftp.data(id, buf.subarray(0, n));
  }));
  sftp.on('WRITE', wrap((id, h, offset, data) => { fs.writeSync(get(h).fd, data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('OPENDIR', wrap((id, p) => { const d = real(p); if (!fs.statSync(d).isDirectory()) throw Object.assign(new Error('not dir'), { code: 'ENOTDIR' }); sftp.handle(id, newHandle({ dir: d, done: false })); }));
  sftp.on('READDIR', wrap((id, h) => {
    const x = get(h);
    if (x.done) return sftp.status(id, STATUS_CODE.EOF);
    x.done = true;
    sftp.name(id, fs.readdirSync(x.dir).map((n) => ({ filename: n, longname: n, attrs: attrsOf(fs.lstatSync(path.join(x.dir, n))) })));
  }));
  sftp.on('CLOSE', wrap((id, h) => { const x = get(h); if (x && x.fd != null) fs.closeSync(x.fd); handles.delete(h.toString('hex')); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('MKDIR', wrap((id, p) => { fs.mkdirSync(real(p)); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('RMDIR', wrap((id, p) => { fs.rmdirSync(real(p)); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('REMOVE', wrap((id, p) => { fs.unlinkSync(real(p)); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('RENAME', wrap((id, a, b) => { if (fs.existsSync(real(b))) throw new Error('exists'); fs.renameSync(real(a), real(b)); sftp.status(id, STATUS_CODE.OK); }));
  sftp.on('SETSTAT', wrap((id) => sftp.status(id, STATUS_CODE.OK)));
  sftp.on('FSETSTAT', wrap((id) => sftp.status(id, STATUS_CODE.OK)));
}

/** игрушечная оболочка для тестов терминала: эхо, несколько команд, цвета, exit */
function fakeShell(st, user, pty) {
  let line = '';
  st.write('\x1b]0;' + user + '@test: ~\x07Добро пожаловать на тестовый сервер\r\n$ ');
  st.on('data', (d) => {
    for (const ch of d.toString('utf8')) {
      if (ch === '\r') {
        st.write('\r\n');
        const cmd = line.trim(); line = '';
        if (cmd === 'exit') { st.exit(0); st.end(); return; }
        if (cmd === 'whoami') st.write(user + '\r\n');
        else if (cmd === 'size') st.write(pty.cols + 'x' + pty.rows + '\r\n');
        else if (cmd === 'colors') st.write('\x1b[31mкрасный\x1b[0m \x1b[1;32mзелёный\x1b[0m \x1b[38;5;208mоранжевый\x1b[0m\r\n');
        else if (cmd === 'big') { for (let i = 1; i <= 20000; i++) st.write('строка ' + i + '\r\n'); }
        else if (cmd.startsWith('echo ')) st.write(cmd.slice(5) + '\r\n');
        else if (cmd) st.write(cmd + ': команда не найдена\r\n');
        st.write('$ ');
      } else if (ch === '\x7f') { if (line) { line = line.slice(0, -1); st.write('\b \b'); } }
      else if (ch === '\x03') { line = ''; st.write('^C\r\n$ '); }
      else if (ch >= ' ') { line += ch; st.write(ch); }
    }
  });
}
