// Git для проектов в хранилище на этом сервере. Вызываем системный git (execFile, без оболочки) с защитой:
// хуки, fsmonitor, внешние diff и pager выключены, сеть — только https, git ничего не спрашивает в терминале.
// Токен для pull/push/clone приходит из браузера (хранилище паролей) на одну операцию и передаётся git
// через переменные окружения (GIT_CONFIG_*), а не в аргументах и не на диск.
import { execFile } from 'node:child_process';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { config } from './config.js';
import { fail } from './http.js';
import * as F from './files.js';
import { getSetting } from './db.js';

const SAFE = [
  ['core.hooksPath', '/dev/null'], ['core.fsmonitor', 'false'], ['core.pager', 'cat'], ['core.editor', 'true'],
  ['core.askPass', ''], ['credential.helper', ''], ['core.sshCommand', 'false'], ['diff.external', ''],
  ['protocol.allow', 'never'], ['protocol.https.allow', 'always'], ['protocol.http.allow', 'always'],
  ['advice.detachedHead', 'false'], ['init.defaultBranch', 'main'], ['safe.directory', '*'], ['color.ui', 'false'],
];
let available = null;
export async function gitAvailable() {
  if (available === null) available = await new Promise((r) => execFile('git', ['--version'], (e, out) => r(e ? false : String(out).trim())));
  return available;
}

function identity() {
  const g = getSetting('code:git', {});
  return { name: g.name || '', email: g.email || '' };
}
const scrub = (s, auth) => {
  let t = String(s || '');
  if (auth && auth.pass) t = t.split(auth.pass).join('***');
  return t.replace(/https?:\/\/[^\s/@]+@/g, 'https://***@').trim();
};

/** запуск git; auth = {user, pass} — только для сетевых команд */
export function git(cwd, args, { auth, timeout = 30000, input, allowFail = false, max = 20 * 1024 * 1024 } = {}) {
  const extra = [...SAFE];
  if (auth && auth.pass) extra.push(['http.extraHeader', 'Authorization: Basic ' + Buffer.from((auth.user || 'x-access-token') + ':' + auth.pass).toString('base64')]);
  const env = {
    PATH: process.env.PATH, HOME: config.dataDir, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', SSH_ASKPASS: 'true', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_COUNT: String(extra.length),
  };
  extra.forEach(([k, v], i) => { env['GIT_CONFIG_KEY_' + i] = k; env['GIT_CONFIG_VALUE_' + i] = v; });
  const id = identity();
  if (id.name) { env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = id.name; }
  if (id.email) { env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = id.email; }
  return new Promise((resolve, reject) => {
    const p = execFile('git', args, { cwd, env, timeout, maxBuffer: max, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err && !allowFail) {
        const msg = scrub(stderr || err.message, auth);
        if (err.killed) return reject(Object.assign(new Error('Git не ответил вовремя'), { status: 504 }));
        if (/Authentication failed|could not read Username|terminal prompts disabled|403|401|Invalid username or password|access denied|not authorized/i.test(msg)) {
          return reject(Object.assign(new Error('Нужен доступ: войди токеном из хранилища паролей'), { status: 401, code: 'git-auth', data: { detail: msg.slice(-500) } }));
        }
        return reject(Object.assign(new Error(msg.split('\n').filter((l) => l.trim() && !/^hint:/.test(l)).slice(-4).join('\n') || 'Ошибка git'), { status: 400, code: 'git' }));
      }
      resolve({ out: stdout, err: stderr, code: err ? err.code : 0 });
    });
    if (input != null) p.stdin.end(input);
  });
}
const wrap = (fn) => fn().catch((e) => fail(e.status || 400, e.message, e.code, e.data));

/** папка проекта → абсолютный путь и корень репозитория (он обязан лежать внутри хранилища) */
async function repo(p, need = true) {
  if (!(await gitAvailable())) fail(501, 'На сервере не установлен git: sudo apt install git', 'no-git');
  const dir = await F.real(p);
  const r = await git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
  const top = r.code === 0 ? path.resolve(r.out.trim()) : null;
  const inside = top && (top === F.ROOT || top.startsWith(F.ROOT + path.sep));
  if (!inside) { if (need) fail(400, 'Эта папка — не Git-репозиторий', 'not-repo'); return { dir, top: null }; }
  return { dir, top, rel: '/' + path.relative(F.ROOT, top).split(path.sep).filter(Boolean).join('/') };
}
const files = (list) => {
  if (!Array.isArray(list) || list.length > 5000) fail(400, 'Нужен список файлов');
  return list.map(String).filter((f) => f && !f.startsWith('-') && !path.isAbsolute(f) && !f.split('/').includes('..'));
};

export const status = (p) => wrap(async () => {
  const { top, rel } = await repo(p, false);
  if (!top) return { repo: false, git: !!(await gitAvailable()) };
  const r = await git(top, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all']);
  const parts = r.out.split('\0');
  let branch = '', upstream = '', ahead = 0, behind = 0;
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    if (!s) continue;
    if (s.startsWith('## ')) {
      const m = /^## (?:No commits yet on |Initial commit on )?([^.\s]+(?:\.(?!\.)[^.\s]*)*)(?:\.\.\.(\S+))?(?: \[(.*)\])?/.exec(s);
      if (m) { branch = m[1]; upstream = m[2] || ''; const a = /ahead (\d+)/.exec(m[3] || ''), b = /behind (\d+)/.exec(m[3] || ''); ahead = a ? +a[1] : 0; behind = b ? +b[1] : 0; }
      if (/^## HEAD \(no branch\)/.test(s)) branch = '(detached)';
      continue;
    }
    const x = s[0], y = s[1], file = s.slice(3);
    const it = { path: file, x, y };
    if (x === 'R' || x === 'C') it.from = parts[++i];
    out.push(it);
  }
  const remote = (await git(top, ['remote', 'get-url', 'origin'], { allowFail: true })).out.trim();
  const head = (await git(top, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).out.trim();
  return { repo: true, root: rel, branch, upstream, ahead, behind, files: out, remote: scrub(remote), empty: !head, identity: identity() };
});

export const diff = (p, file, untracked) => wrap(async () => {
  const { top } = await repo(p);
  const f = files([file])[0];
  if (!f) fail(400, 'Нет файла');
  if (untracked) {
    const r = await git(top, ['diff', '--no-index', '--no-ext-diff', '--no-color', '--', '/dev/null', f], { allowFail: true, max: 4 * 1024 * 1024 });
    return { diff: r.out };
  }
  const head = (await git(top, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).out.trim();
  const r = head ? await git(top, ['diff', '--no-ext-diff', '--no-color', 'HEAD', '--', f], { max: 4 * 1024 * 1024 })
    : await git(top, ['diff', '--no-ext-diff', '--no-color', '--cached', '--', f], { max: 4 * 1024 * 1024 });
  return { diff: r.out };
});

export const commit = (p, message, list) => wrap(async () => {
  const { top } = await repo(p);
  message = String(message || '').trim();
  if (!message) fail(400, 'Напиши сообщение коммита');
  const id = identity();
  if (!id.name || !id.email) fail(400, 'Укажи имя и почту для коммитов', 'git-identity');
  const fl = list == null ? null : files(list);
  if (fl && !fl.length) fail(400, 'Не выбраны файлы');
  if (fl) {
    await git(top, ['reset', '-q'], { allowFail: true });
    await git(top, ['add', '-A', '--', ...fl]);
  } else await git(top, ['add', '-A']);
  await git(top, ['commit', '-q', '--no-verify', '-F', '-'], { input: message });
  const h = (await git(top, ['rev-parse', '--short', 'HEAD'])).out.trim();
  return { hash: h };
});

export const discard = (p, list) => wrap(async () => {
  const { top, rel } = await repo(p);
  const fl = files(list);
  const st = await status(p);
  const map = new Map(st.files.map((f) => [f.path, f]));
  const untracked = [], tracked = [];
  for (const f of fl) { const it = map.get(f); if (!it) continue; if (it.x === '?') untracked.push(f); else { tracked.push(f); if (it.from) tracked.push(it.from); } }
  if (tracked.length) {
    const head = (await git(top, ['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).out.trim();
    if (head) {
      // новые (добавленные) файлы без HEAD-версии — в корзину, остальное — вернуть из HEAD
      const added = tracked.filter((f) => { const it = map.get(f); return it && it.x === 'A'; });
      const rest = tracked.filter((f) => !added.includes(f));
      if (added.length) { await git(top, ['rm', '-q', '--cached', '--', ...added]); untracked.push(...added); }
      if (rest.length) await git(top, ['checkout', '-q', 'HEAD', '--', ...rest]);
    } else { await git(top, ['rm', '-q', '--cached', '--', ...tracked], { allowFail: true }); untracked.push(...tracked); }
  }
  // неотслеживаемые не удаляем насовсем — кладём в корзину хранилища
  if (untracked.length) await F.trash(untracked.map((f) => path.posix.join(rel, f)));
  F.dropUsageCache();
  return { ok: true, trashed: untracked.length };
});

export const log = (p, n = 60) => wrap(async () => {
  const { top } = await repo(p);
  const r = await git(top, ['log', '-n', String(Math.min(+n || 60, 300)), '--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1e'], { allowFail: true });
  return { commits: r.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((s) => { const [hash, short, author, at, subject] = s.split('\x1f'); return { hash, short, author, ts: +at * 1000, subject }; }) };
});

export const show = (p, hash) => wrap(async () => {
  const { top } = await repo(p);
  if (!/^[0-9a-f]{4,64}$/i.test(String(hash || ''))) fail(400, 'Неверный коммит');
  const r = await git(top, ['show', '--no-ext-diff', '--no-color', '--format=commit %H%nАвтор: %an <%ae>%nДата:  %ad%n%n%w(0,4,4)%B', '--date=iso', hash], { max: 4 * 1024 * 1024 });
  return { diff: r.out };
});

export const branches = (p) => wrap(async () => {
  const { top } = await repo(p);
  const r = await git(top, ['branch', '-a', '--format=%(HEAD)%(refname:short)'], { allowFail: true });
  const list = r.out.split('\n').filter(Boolean).map((s) => { const name = s.slice(1); return { name, current: s[0] === '*', remote: name.startsWith('origin/') }; })
    .filter((b) => b.name !== 'origin/HEAD' && b.name !== 'origin');
  return { branches: list };
});
export const checkout = (p, name, create) => wrap(async () => {
  const { top } = await repo(p);
  name = String(name || '').trim();
  if (!name || name.startsWith('-') || /[\s~^:?*[\\]|\.\.|@\{/.test(name)) fail(400, 'Неверное имя ветки');
  if (create) await git(top, ['switch', '-q', '-c', name]);
  else if (name.startsWith('origin/')) await git(top, ['switch', '-q', '--track', name]).catch(() => git(top, ['switch', '-q', name.slice(7)]));
  else await git(top, ['switch', '-q', name]);
  return { ok: true };
});

const NET = 180000;
export const fetchRemote = (p, auth) => wrap(async () => { const { top } = await repo(p); await git(top, ['fetch', '-q', '--prune', 'origin'], { auth, timeout: NET }); return { ok: true }; });
export const pull = (p, auth) => wrap(async () => {
  const { top } = await repo(p);
  const r = await git(top, ['pull', '--ff-only', '--no-rebase', '-q'], { auth, timeout: NET });
  return { ok: true, out: scrub(r.out + r.err, auth).slice(-1000) };
});
export const push = (p, auth) => wrap(async () => {
  const { top } = await repo(p);
  const up = await git(top, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { allowFail: true });
  const args = up.code === 0 ? ['push', '-q'] : ['push', '-q', '-u', 'origin', 'HEAD'];
  const r = await git(top, args, { auth, timeout: NET });
  return { ok: true, out: scrub(r.out + r.err, auth).slice(-1000) };
});
export const init = (p) => wrap(async () => {
  if (!(await gitAvailable())) fail(501, 'На сервере не установлен git: sudo apt install git', 'no-git');
  const dir = await F.real(p);
  const { top } = await repo(p, false);
  if (top) fail(400, 'Здесь уже есть репозиторий');
  await git(dir, ['init', '-q']);
  return { ok: true };
});
export const clone = (dirPath, url, name, auth) => wrap(async () => {
  if (!(await gitAvailable())) fail(501, 'На сервере не установлен git: sudo apt install git', 'no-git');
  let u;
  try { u = new URL(String(url || '').trim()); } catch { fail(400, 'Нужна ссылка вида https://github.com/user/repo.git'); }
  if (!/^https?:$/.test(u.protocol)) fail(400, 'Клонировать можно по https://');
  if (u.username || u.password) fail(400, 'Не вставляй токен в ссылку — выбери его из хранилища паролей');
  const base = name || decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'repo').replace(/\.git$/, '');
  F.checkName(base);
  const dir = await F.real(dirPath);
  const target = path.join(dir, base);
  if (await fsp.stat(target).then(() => true, () => false)) fail(409, 'Папка «' + base + '» уже есть');
  try { await git(dir, ['clone', '-q', '--', u.href, base], { auth, timeout: 600000 }); }
  catch (e) { await fsp.rm(target, { recursive: true, force: true }).catch(() => {}); throw e; }
  F.dropUsageCache();
  return { path: path.posix.join(F.norm(dirPath), base) };
});
