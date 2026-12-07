// Сборка и запуск кода проекта: определяем, что это за проект (Maven, Gradle, Python, Node…),
// предлагаем задачи и запускаем их через раннер в настоящем терминале. Артефакты — собранные jar.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as R from './runner.js';
import { real, norm } from './files.js';
import { fail } from './http.js';
import { getSetting, setSetting } from './db.js';

const has = (dir, f) => fs.existsSync(path.join(dir, f));
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
const sh = (cmd) => ['bash', '-c', cmd];
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const CUSTOM_MAX = 30;

/** окружение для Python: свой .venv проекта впереди PATH */
function envFor(dir) {
  const env = {};
  const venv = ['.venv', 'venv'].map((v) => path.join(dir, v)).find((v) => fs.existsSync(path.join(v, 'bin', 'python')));
  if (venv) { env.PATH_PREPEND = path.join(venv, 'bin'); env.VIRTUAL_ENV = venv; }
  if (has(dir, 'node_modules/.bin')) env.PATH_PREPEND = (env.PATH_PREPEND ? env.PATH_PREPEND + ':' : '') + path.join(dir, 'node_modules', '.bin');
  return env;
}

/** что это за проект и какие задачи у него есть */
export function detect(dir) {
  const kinds = [];
  const tasks = [];
  const add = (id, name, argv, group, extra = {}) => tasks.push({ id, name, argv, group, ...extra });

  if (has(dir, 'pom.xml')) {
    kinds.push('maven');
    const mvn = has(dir, 'mvnw') ? 'sh ./mvnw' : 'mvn';
    const flags = ' -B -Dstyle.color=always';
    add('mvn-package', 'Собрать jar (Maven)', sh(mvn + flags + ' package -DskipTests'), 'build', { main: true });
    add('mvn-verify', 'Собрать с тестами', sh(mvn + flags + ' verify'), 'build');
    add('mvn-test', 'Тесты', sh(mvn + flags + ' test'), 'test');
    add('mvn-clean', 'Очистить', sh(mvn + flags + ' clean'), 'build');
  }
  const gfile = ['build.gradle.kts', 'build.gradle'].find((f) => has(dir, f));
  if (gfile || has(dir, 'gradlew')) {
    kinds.push('gradle');
    const g = has(dir, 'gradlew') ? 'sh ./gradlew' : 'gradle';
    const flags = ' --console=rich';
    const text = gfile ? read(dir, gfile) : '';
    if (/shadow/i.test(text)) add('gradle-shadow', 'Собрать jar со всем внутри (shadowJar)', sh(g + flags + ' shadowJar'), 'build', { main: !tasks.some((t) => t.main) });
    add('gradle-build', 'Собрать (Gradle)', sh(g + flags + ' build -x test'), 'build', { main: !tasks.some((t) => t.main) });
    add('gradle-test', 'Тесты', sh(g + flags + ' test'), 'test');
    if (/run-paper|runServer/.test(text)) add('gradle-runserver', 'Тестовый сервер Paper (runServer)', sh(g + flags + ' runServer'), 'run');
    if (/\bapplication\b/.test(text)) add('gradle-run', 'Запустить (gradle run)', sh(g + flags + ' run'), 'run');
    add('gradle-clean', 'Очистить', sh(g + flags + ' clean'), 'build');
  }
  const py = has(dir, 'requirements.txt') || has(dir, 'pyproject.toml') || has(dir, 'setup.py') ||
    ['main.py', 'app.py', 'bot.py', 'run.py', 'manage.py', '__main__.py'].some((f) => has(dir, f));
  if (py) {
    kinds.push('python');
    const inst = has(dir, 'requirements.txt') ? ' && .venv/bin/pip install -r requirements.txt'
      : (has(dir, 'pyproject.toml') || has(dir, 'setup.py')) ? ' && .venv/bin/pip install -e .' : '';
    add('py-venv', 'Подготовить окружение (.venv + зависимости)', sh('test -x .venv/bin/python || python3 -m venv .venv; .venv/bin/pip install -q --upgrade pip' + inst), 'build');
    const entry = ['main.py', 'app.py', 'bot.py', 'run.py', '__main__.py'].find((f) => has(dir, f));
    if (has(dir, 'manage.py')) add('py-django', 'Запустить Django (runserver)', ['python3', 'manage.py', 'runserver', '127.0.0.1:8000'], 'run', { main: !tasks.some((t) => t.main) });
    if (entry) add('py-run', 'Запустить ' + entry, ['python3', entry], 'run', { main: !tasks.some((t) => t.main) });
    if (has(dir, 'tests') || has(dir, 'pytest.ini')) add('py-test', 'Тесты (pytest)', ['python3', '-m', 'pytest'], 'test');
  }
  if (has(dir, 'package.json')) {
    kinds.push('node');
    let pkg = {}; try { pkg = JSON.parse(read(dir, 'package.json')); } catch { /* */ }
    const pm = has(dir, 'pnpm-lock.yaml') ? 'pnpm' : has(dir, 'yarn.lock') ? 'yarn' : 'npm';
    add('npm-install', 'Установить зависимости (' + pm + ' install)', [pm, 'install'], 'build');
    for (const s of Object.keys(pkg.scripts || {}).slice(0, 20)) {
      const group = /test/.test(s) ? 'test' : /build|compile/.test(s) ? 'build' : 'run';
      add('npm:' + s, pm + ' run ' + s, [pm, 'run', s], group, { main: !tasks.some((t) => t.main) && (s === 'start' || s === 'dev') });
    }
    if (!pkg.scripts || !pkg.scripts.start) { const m = pkg.main || (has(dir, 'index.js') ? 'index.js' : ''); if (m) add('node-run', 'Запустить ' + m, ['node', m], 'run'); }
  }
  if (has(dir, 'Makefile')) { kinds.push('make'); add('make', 'make', ['make'], 'build'); }
  if (has(dir, 'Cargo.toml')) { kinds.push('rust'); add('cargo-build', 'cargo build', ['cargo', 'build'], 'build'); add('cargo-run', 'cargo run', ['cargo', 'run'], 'run'); }
  if (has(dir, 'go.mod')) { kinds.push('go'); add('go-build', 'go build', ['go', 'build', './...'], 'build'); add('go-run', 'go run .', ['go', 'run', '.'], 'run'); }
  // плагин Minecraft — в мастере и в подсказках редактора пригодится
  const mc = /io\.papermc|org\.spigotmc|org\.bukkit|com\.velocitypowered|net\.md-5/.test(read(dir, 'pom.xml') + read(dir, 'build.gradle') + read(dir, 'build.gradle.kts'));
  return { kinds, tasks, minecraft: mc };
}

/** как запустить один файл */
export function fileCommand(rel, abs) {
  const ext = path.extname(rel).toLowerCase();
  const name = path.basename(abs);
  switch (ext) {
    case '.py': return ['python3', name];
    case '.js': case '.mjs': case '.cjs': return ['node', name];
    case '.ts': case '.mts': return ['node', '--experimental-strip-types', name];
    case '.sh': case '.bash': return ['bash', name];
    case '.java': return ['java', name];
    case '.rb': return ['ruby', name];
    case '.php': return ['php', name];
    case '.lua': return ['lua', name];
    case '.pl': return ['perl', name];
    case '.go': return ['go', 'run', name];
    case '.jar': return ['java', '-jar', name];
    default: fail(400, 'Не знаю, как запустить ' + ext + ' — добавьте свою команду', 'no-runner');
  }
}

/* ---------- свои команды проекта ---------- */
const customKey = (p) => 'code:tasks:' + norm(p);
export const customList = (p) => getSetting(customKey(p), []);
export function customSave(p, list) {
  if (!Array.isArray(list) || list.length > CUSTOM_MAX) fail(400, 'Не больше ' + CUSTOM_MAX + ' команд');
  const clean = list.map((x, i) => ({ id: 'my:' + (String(x.id || '').replace(/^my:/, '').replace(/[^\w-]/g, '').slice(0, 24) || i), name: String(x.name || '').trim().slice(0, 60), cmd: String(x.cmd || '').slice(0, 4000) }))
    .filter((x) => x.cmd.trim()).map((x) => ({ ...x, name: x.name || x.cmd.slice(0, 40) }));
  setSetting(customKey(p), clean);
  return clean;
}

/** все задачи проекта (свои + определённые) */
export async function tasksOf(p) {
  const dir = await real(p);
  const d = detect(dir);
  const mine = customList(p).map((c) => ({ id: c.id, name: c.name, argv: sh(c.cmd), group: 'custom', cmd: c.cmd }));
  return { dir, ...d, tasks: [...mine, ...d.tasks] };
}

/* ---------- задачи в раннере ---------- */
const jobsOut = (all) => all.filter((j) => j.meta && j.meta.kind === 'code').map((j) => ({ id: j.id, running: j.running, code: j.code, signal: j.signal, started: j.started, ended: j.ended, ...j.meta }));
export async function jobs(p) {
  const all = jobsOut(await R.list());
  return p ? all.filter((j) => j.project === norm(p)) : all;
}

/** запустить задачу проекта или файл: {path, task} | {path, file} | {path, cmd} */
export async function start({ path: p, task, file, cmd, cols, rows }) {
  const project = norm(p);
  const dir = await real(project);
  let argv, name, cwd = dir, key;
  if (file) {
    const abs = await real(file);
    argv = fileCommand(file, abs);
    cwd = path.dirname(abs);
    name = '▶ ' + path.basename(abs);
    key = 'file:' + norm(file);
  } else if (cmd) {
    argv = sh(String(cmd).slice(0, 4000)); name = '$ ' + String(cmd).slice(0, 60); key = 'cmd:' + crypto.randomBytes(3).toString('hex');
  } else {
    const t = (await tasksOf(project)).tasks.find((x) => x.id === task);
    if (!t) fail(404, 'Нет такой задачи');
    argv = t.argv; name = t.name; key = 'task:' + t.id;
  }
  // эта же задача уже идёт — не плодим копии
  const same = (await jobs(project)).find((j) => j.running && j.key === key);
  if (same) fail(409, 'Уже запущено', 'running', { id: same.id });
  const env = envFor(dir);
  // python в .venv, если окружение готово
  if (env.VIRTUAL_ENV && argv[0] === 'python3') argv = [path.join(env.VIRTUAL_ENV, 'bin', 'python'), ...argv.slice(1)];
  // старые завершённые этого же ключа больше не нужны
  for (const j of (await jobs(project)).filter((x) => !x.running && x.key === key)) await R.forget(j.id);
  const meta = { kind: 'code', project, name, key, argv: argv.join(' ').slice(0, 300) };
  return R.run({ argv, cwd, env, pty: true, cols, rows, meta });
}

/* ---------- артефакты ---------- */
export async function artifacts(p) {
  const dir = await real(p);
  const out = [];
  for (const sub of ['target', 'build/libs', 'dist']) {
    let names; try { names = await fsp.readdir(path.join(dir, sub)); } catch { continue; }
    for (const n of names) {
      if (!/\.(jar|war|whl|zip|tar\.gz)$/.test(n) || /(-sources|-javadoc)\.jar$|^original-/.test(n)) continue;
      const st = await fsp.stat(path.join(dir, sub, n)).catch(() => null);
      if (st && st.isFile()) out.push({ name: n, path: path.posix.join(norm(p), sub, n), size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** распаковать загруженный zip в папку (через раннер — от его пользователя) */
export async function unzip(zipPath, destDir) {
  const z = await real(zipPath), d = await real(destDir);
  const r = await R.exec(['python3', '-c', 'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nfor n in z.namelist():\n  if n.startswith("/") or ".." in n.split("/"): sys.exit("bad path: "+n)\nz.extractall(sys.argv[2])', z, d], d, { timeout: 300000 });
  if (r.code !== 0) fail(400, 'Не удалось распаковать: ' + r.out.trim().slice(-300));
  return { ok: true };
}
export const shq = q;
