// Редактор кода: проекты (папка на этом сервере или на SFTP), список файлов для быстрого открытия,
// поиск по содержимому и Git (только для проектов на этом сервере). Чтение и запись файлов — через /api/files/text.
import path from 'node:path';
import * as G from '../lib/git.js';
import { fail } from '../lib/http.js';
import { getSetting, setSetting, logEvent } from '../lib/db.js';
import { srcOf } from './files.js';
import { guardUpgrade } from './term.js';
import { rejectUpgrade } from '../lib/ws.js';
import * as T from '../lib/tasks.js';
import * as R from '../lib/runner.js';
import * as L from '../lib/lsp.js';
import * as S from '../lib/scaffold.js';
import { real, norm } from '../lib/files.js';
import { has, isGuest } from '../lib/access.js';

/** гостю — только задачи «Кода» (не консоли серверов и не языковой сервер) */
const codeJob = (user, id) => { if (!isGuest(user)) return; const j = R.get(id); if (!j || !j.meta || j.meta.kind !== 'code') fail(404, 'Нет такой задачи'); };

const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.next', '.nuxt', '.cache', '.idea', '.gradle', 'vendor', 'target', 'dist', 'build', '.terraform', '.mypy_cache', '.pytest_cache', '.tox', 'coverage']);
const BIN = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|psd|mp[34]|m4a|wav|ogg|flac|webm|mov|mkv|avi|zip|gz|tgz|bz2|xz|7z|rar|zst|jar|war|pdf|docx?|xlsx?|pptx?|odt|exe|dll|so|dylib|o|a|class|pyc|wasm|woff2?|ttf|otf|eot|sqlite3?|db|bin|iso|img|dmg|deb|rpm)$/i;
const PROJ_MAX = 30;

const projects = () => getSetting('code:projects', []);
const authOf = (b) => (b && b.auth && b.auth.pass ? { user: String(b.auth.user || ''), pass: String(b.auth.pass) } : null);
const local = (ctx) => { const s = ctx.query.get('src') || (ctx.body && ctx.body.src) || 'local'; if (s !== 'local') fail(400, 'Git работает для проектов на этом сервере', 'git-remote'); };
const pth = (ctx) => ctx.query.get('path') || (ctx.body && ctx.body.path) || '/';

/** обход папки через адаптер источника (одинаково для своего хранилища и SFTP) */
async function walk(src, root, { maxFiles, onFile, maxDirs = 4000 }) {
  const queue = [root];
  let files = 0, dirs = 0, truncated = false;
  while (queue.length) {
    const d = queue.shift();
    if (++dirs > maxDirs) { truncated = true; break; }
    let list; try { list = (await src.list(d)).items; } catch { continue; }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const it of list) {
      const p = path.posix.join(d, it.name);
      if (it.dir) { if (!SKIP.has(it.name) && !it.link) queue.push(p); continue; }
      if (files >= maxFiles) { truncated = true; queue.length = 0; break; }
      files++;
      if ((await onFile(p, it)) === false) { truncated = true; queue.length = 0; break; }
    }
  }
  return truncated;
}

export function registerCode(r) {
  r.get('/api/code/projects', () => ({ projects: projects() }));
  r.post('/api/code/projects', (ctx) => {
    const src = String(ctx.body.src || 'local'), p = String(ctx.body.path || '/');
    srcOf(src); // проверим, что источник существует
    const list = projects().filter((x) => !(x.src === src && x.path === p));
    const name = String(ctx.body.name || path.posix.basename(p) || 'Корень').slice(0, 80);
    list.unshift({ src, path: p, name, opened: Date.now(), auth: ctx.body.auth ? String(ctx.body.auth).slice(0, 80) : (projects().find((x) => x.src === src && x.path === p) || {}).auth || null });
    setSetting('code:projects', list.slice(0, PROJ_MAX));
    return { projects: projects() };
  });
  r.del('/api/code/projects', (ctx) => {
    const src = ctx.query.get('src') || 'local', p = pth(ctx);
    setSetting('code:projects', projects().filter((x) => !(x.src === src && x.path === p)));
    return { projects: projects() };
  });

  // все файлы проекта — для Ctrl+P
  r.get('/api/code/files', async (ctx) => {
    const src = srcOf(ctx.query.get('src')), root = pth(ctx);
    const out = [];
    const base = root.replace(/\/+$/, '');
    const truncated = await walk(src, root, { maxFiles: src.remote ? 5000 : 30000, onFile: (p) => { out.push(p.slice(base.length + 1)); } });
    return { files: out, truncated };
  });

  // поиск по содержимому
  r.get('/api/code/grep', async (ctx) => {
    const src = srcOf(ctx.query.get('src')), root = pth(ctx);
    const q = ctx.query.get('q') || '';
    if (q.length < 2 || q.length > 500) fail(400, 'Минимум 2 символа');
    const cs = ctx.query.get('case') === '1', word = ctx.query.get('word') === '1';
    let re;
    try {
      const body = ctx.query.get('regex') === '1' ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(word ? '\\b(?:' + body + ')\\b' : body, cs ? 'gu' : 'giu');
    } catch (e) { fail(400, 'Неверное регулярное выражение: ' + e.message); }
    const results = [];
    let matches = 0, scanned = 0;
    const started = Date.now();
    const base = root.replace(/\/+$/, '');
    const truncated = await walk(src, root, { maxFiles: src.remote ? 1500 : 20000, onFile: async (p, it) => {
      if (BIN.test(it.name) || (it.size != null && it.size > 1024 * 1024)) return;
      if (Date.now() - started > 20000 || matches >= 1000) return false;
      let t; try { t = (await src.readText(p)).text; } catch { return; }
      scanned++;
      const lines = t.split('\n');
      const hits = [];
      for (let i = 0; i < lines.length && hits.length < 100; i++) {
        re.lastIndex = 0;
        const m = re.exec(lines[i]);
        if (m) {
          const L = lines[i].replace(/\r$/, '');
          const from = Math.max(0, m.index - 60);
          hits.push({ line: i + 1, col: m.index, len: Math.max(1, m[0].length), text: L.slice(from, from + 220), off: from });
        }
      }
      if (hits.length) { results.push({ path: p.slice(base.length + 1), hits }); matches += hits.length; }
    } });
    return { results, matches, scanned, truncated: truncated || matches >= 1000 };
  });

  /* ---------- Git ---------- */
  r.get('/api/code/git/config', async () => ({ identity: getSetting('code:git', {}), git: await G.gitAvailable() }));
  r.put('/api/code/git/config', (ctx) => {
    const name = String(ctx.body.name || '').trim().slice(0, 100), email = String(ctx.body.email || '').trim().slice(0, 200);
    if (!name || !/^[^\s@<>]+@[^\s@<>]+$/.test(email)) fail(400, 'Нужны имя и почта');
    setSetting('code:git', { name, email });
    return { identity: { name, email } };
  });
  r.get('/api/code/git/status', (ctx) => { local(ctx); return G.status(pth(ctx)); });
  r.get('/api/code/git/diff', (ctx) => { local(ctx); return G.diff(pth(ctx), ctx.query.get('file'), ctx.query.get('untracked') === '1'); });
  r.get('/api/code/git/log', (ctx) => { local(ctx); return G.log(pth(ctx), ctx.query.get('n')); });
  r.get('/api/code/git/show', (ctx) => { local(ctx); return G.show(pth(ctx), ctx.query.get('hash')); });
  r.get('/api/code/git/branches', (ctx) => { local(ctx); return G.branches(pth(ctx)); });
  r.post('/api/code/git/checkout', (ctx) => { local(ctx); return G.checkout(pth(ctx), ctx.body.name, !!ctx.body.create); });
  r.post('/api/code/git/init', (ctx) => { local(ctx); return G.init(pth(ctx)); });
  r.post('/api/code/git/commit', async (ctx) => {
    local(ctx);
    const res = await G.commit(pth(ctx), ctx.body.message, ctx.body.files);
    logEvent('git-commit', { ip: ctx.ip, ua: ctx.ua, detail: pth(ctx) + ' ' + res.hash });
    return res;
  });
  r.post('/api/code/git/discard', (ctx) => { local(ctx); return G.discard(pth(ctx), ctx.body.files); });
  r.post('/api/code/git/fetch', (ctx) => { local(ctx); return G.fetchRemote(pth(ctx), authOf(ctx.body)); });
  r.post('/api/code/git/pull', async (ctx) => { local(ctx); const res = await G.pull(pth(ctx), authOf(ctx.body)); logEvent('git-pull', { ip: ctx.ip, ua: ctx.ua, detail: pth(ctx) }); return res; });
  r.post('/api/code/git/push', async (ctx) => { local(ctx); const res = await G.push(pth(ctx), authOf(ctx.body)); logEvent('git-push', { ip: ctx.ip, ua: ctx.ua, detail: pth(ctx) }); return res; });
  r.post('/api/code/git/clone', async (ctx) => {
    local(ctx);
    const res = await G.clone(pth(ctx), ctx.body.url, ctx.body.name, authOf(ctx.body));
    logEvent('git-clone', { ip: ctx.ip, ua: ctx.ua, detail: String(ctx.body.url).slice(0, 200) });
    return res;
  });

  /* ---------- сборка и запуск ---------- */
  r.get('/api/code/tasks', async (ctx) => {
    local(ctx);
    const t = await T.tasksOf(pth(ctx));
    return { root: t.dir, kinds: t.kinds, minecraft: t.minecraft, tasks: t.tasks.map(({ argv, ...x }) => ({ ...x, line: x.cmd || argv.join(' ') })), custom: T.customList(pth(ctx)), jobs: await T.jobs(pth(ctx)), lsp: L.available() };
  });
  r.put('/api/code/tasks', (ctx) => { local(ctx); return { custom: T.customSave(pth(ctx), ctx.body.custom) }; });
  r.post('/api/code/run', async (ctx) => {
    local(ctx);
    const b = ctx.body;
    const res = await T.start({ path: pth(ctx), task: b.task, file: b.file, cmd: b.cmd, cols: b.cols, rows: b.rows });
    logEvent('code-run', { ip: ctx.ip, ua: ctx.ua, detail: pth(ctx) + ' ' + (b.task || b.file || b.cmd || '').toString().slice(0, 100) });
    return res;
  });
  r.get('/api/code/jobs', async (ctx) => ({ jobs: await T.jobs(ctx.query.get('path')) }));
  r.post('/api/code/jobs/:id/stop', async (ctx) => { codeJob(ctx.user, ctx.params.id); await R.kill(ctx.params.id, ctx.body && ctx.body.force ? 'KILL' : 'INT'); return { ok: true }; });
  r.del('/api/code/jobs/:id', async (ctx) => { codeJob(ctx.user, ctx.params.id); const j = R.get(ctx.params.id); if (j && j.running) fail(409, 'Задача ещё идёт'); await R.forget(ctx.params.id); return { ok: true }; });
  r.get('/api/code/artifacts', async (ctx) => { local(ctx); return { artifacts: await T.artifacts(pth(ctx)) }; });
  r.post('/api/code/unzip', async (ctx) => { local(ctx); return T.unzip(ctx.body.zip, ctx.body.dest); });
  r.post('/api/code/scaffold', async (ctx) => {
    local(ctx);
    const res = await S.create(ctx.body);
    logEvent('code-scaffold', { ip: ctx.ip, ua: ctx.ua, detail: res.path });
    return res;
  });
  r.get('/api/code/scaffold/versions', async () => S.versions());
}

/** WebSocket: /api/code/job?id= — вывод и ввод задачи; /api/code/lsp?path= — языковой сервер Java */
export function codeUpgrade(req, socket, head) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname !== '/api/code/job' && url.pathname !== '/api/code/lsp') return rejectUpgrade(socket, 404, 'Not Found');
  const lsp = url.pathname === '/api/code/lsp', jid = url.searchParams.get('id') || '';
  const ws = guardUpgrade(req, socket, head, (u) => {
    if (lsp) return has(u, 'code', 'view');
    const j = R.get(jid);
    return has(u, 'code', 'run') && !!j && !!j.meta && j.meta.kind === 'code';
  });
  if (!ws) return;
  const err = (e) => { ws.json({ t: 'error', code: e.code || null, msg: e.status ? e.message : 'Ошибка на сервере' }); if (!e.status) console.error(e); ws.close(4000, 'error'); };
  if (url.pathname === '/api/code/lsp') {
    real(url.searchParams.get('path') || '/').then((dir) => L.connect(dir, ws)).catch(err);
    return;
  }
  pipeJob(ws, url.searchParams.get('id') || '', { input: true, stop: true }).catch(err);
}

/** вывод задачи раннера в WebSocket (повтор буфера без потерь и дублей) и ввод из него */
export async function pipeJob(ws, id, { input = true, stop = false, onReady } = {}) {
  // подписка до повтора буфера: так не теряется ни байта между ними
  const early = [];
  let live = false, synced = false, exitMsg = null;
  // вывод до снимка буфера уже в нём; после снимка — копим, пока не отправим снимок
  const offOut = R.on('out', id, (d) => { if (live) ws.send(d); else if (synced) early.push(d); });
  const offExit = R.on('exit', id, (m) => { exitMsg = m; if (live) ws.json({ t: 'exit', code: m.code, signal: m.signal }); });
  ws.on('close', () => { offOut(); offExit(); });
  const { data, job } = await R.attach(id, () => { synced = true; });
  if (!job) { ws.json({ t: 'error', code: 'gone', msg: 'Задача уже удалена' }); ws.close(4004, 'gone'); return; }
  ws.json({ t: 'ready', job: { ...job, ...(job.meta || {}) } });
  if (onReady) onReady(job);
  if (data.length) ws.send(data);
  for (const d of early) ws.send(d);
  live = true;
  if (!job.running || exitMsg) ws.json({ t: 'exit', code: exitMsg ? exitMsg.code : job.code, signal: exitMsg ? exitMsg.signal : job.signal });
  ws.on('message', (m, binary) => {
    if (binary) { if (input) R.input(id, m).catch(() => {}); return; }
    let o; try { o = JSON.parse(m); } catch { return; }
    if (o.t === 'input' && input) R.input(id, String(o.data || '')).catch(() => {});
    else if (o.t === 'stop' && stop) R.kill(id, o.force ? 'KILL' : 'INT').catch(() => {});
  });
}
