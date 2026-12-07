// Языковой сервер Java (Eclipse JDT LS) для редактора: подсказки, ошибки, переход к определению, форматирование.
// jdtls живёт в раннере (от его пользователя), по одному на проект; Workspace сам делает initialize и
// мостит сообщения LSP в браузерные WebSocket: у каждой вкладки свои номера запросов.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as R from './runner.js';

export const JDTLS = process.env.WS_JDTLS_DIR || '/opt/workspace-tools/jdtls';
const IDLE_MS = +(process.env.WS_LSP_IDLE_MS || 10 * 60 * 1000);
const servers = new Map(); // dir → сервер

const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
function launcher() {
  try { const f = fs.readdirSync(path.join(JDTLS, 'plugins')).find((n) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(n)); return f ? path.join(JDTLS, 'plugins', f) : null; } catch { return null; }
}
export const available = () => !!launcher();

const frame = (m) => { const b = Buffer.from(JSON.stringify(m), 'utf8'); return Buffer.concat([Buffer.from('Content-Length: ' + b.length + '\r\n\r\n'), b]); };

const CAPS = {
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false },
    completion: { completionItem: { snippetSupport: false, documentationFormat: ['markdown', 'plaintext'], deprecatedSupport: true, resolveSupport: { properties: ['documentation', 'detail'] } }, contextSupport: true },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'] } },
    definition: {}, references: {}, formatting: {}, rangeFormatting: {}, documentSymbol: {},
    publishDiagnostics: { relatedInformation: false },
  },
  workspace: { configuration: true, workspaceFolders: true, didChangeConfiguration: {} },
  window: { workDoneProgress: false },
};

class Server {
  constructor(dir) {
    this.dir = dir;
    this.rootUri = pathToFileURL(dir).href.replace(/\/?$/, '/');
    this.clients = new Set();
    this.pending = new Map(); // id на сервере → {ws, id}
    this.own = new Map();     // свои запросы (initialize, shutdown)
    this.next = 1;
    this.buf = Buffer.alloc(0);
    this.state = 'starting';
    this.status = '';
    this.diags = new Map();   // uri → последние диагностики (для вкладок, открытых позже)
  }
  async start() {
    const jar = launcher();
    if (!jar) throw Object.assign(new Error('Языковой сервер Java не установлен — запустите install.sh ещё раз'), { code: 'no-jdtls' });
    const home = await R.runnerHome();
    const hash = crypto.createHash('sha1').update(this.dir).digest('hex').slice(0, 12);
    const cfg = path.join(home, 'jdtls', 'config'), data = path.join(home, 'jdtls', 'ws-' + hash);
    // прошлый jdtls этого проекта (остался после перезапуска Workspace) — гасим
    for (const j of await R.list()) if (j.running && j.meta && j.meta.kind === 'lsp' && j.meta.dir === this.dir) await R.kill(j.id, 'KILL');
    const java = ['java', '-Xms64m', '-Xmx' + (process.env.WS_JDTLS_XMX || '768m'), '-XX:+UseSerialGC', '-Xss2m',
      '-Declipse.application=org.eclipse.jdt.ls.core.id1', '-Dosgi.bundles.defaultStartLevel=4', '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dlog.level=WARNING', '--add-modules=ALL-SYSTEM', '--add-opens', 'java.base/java.util=ALL-UNNAMED', '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
      '-Duser.home=' + home, '-jar', jar, '-configuration', cfg, '-data', data];
    // конфиг jdtls должен быть доступен на запись — копируем его в дом раннера
    const cmd = 'mkdir -p ' + q(cfg) + ' ' + q(data) + ' && cp -rn ' + q(path.join(JDTLS, process.arch === 'arm64' ? 'config_linux_arm' : 'config_linux')) + '/. ' + q(cfg) + '/ 2>/dev/null; exec ' + java.map(q).join(' ');
    this.offOut = null;
    const id = 'lsp-' + hash + '-' + crypto.randomBytes(3).toString('hex');
    this.id = id;
    this.offOut = R.on('out', id, (d) => this.onData(d));
    this.offExit = R.on('exit', id, () => this.onExit());
    await R.run({ id, argv: ['bash', '-c', cmd], cwd: this.dir, stderr: 'ignore', raw: true, meta: { kind: 'lsp', dir: this.dir, name: 'Java LS' } });
    const init = await this.request('initialize', {
      processId: null, rootUri: this.rootUri, rootPath: this.dir, capabilities: CAPS,
      workspaceFolders: [{ uri: this.rootUri, name: path.basename(this.dir) }],
      initializationOptions: { settings: { java: { format: { enabled: true }, signatureHelp: { enabled: true }, completion: { maxResults: 200, guessMethodArguments: false }, contentProvider: { preferred: null }, autobuild: { enabled: true }, maven: { downloadSources: false }, import: { gradle: { enabled: true }, maven: { enabled: true } } } }, extendedClientCapabilities: { progressReportProvider: false, classFileContentsSupport: false } },
    }, 180000);
    this.caps = init.capabilities || {};
    this.notify('initialized', {});
    this.state = 'ready';
    this.broadcast({ t: 'ready', rootUri: this.rootUri });
  }
  send(m) { if (this.state !== 'dead') R.input(this.id, frame(m)).catch(() => {}); }
  notify(method, params) { this.send({ jsonrpc: '2.0', method, params }); }
  request(method, params, ms = 30000) {
    const id = 'ws' + this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.own.delete(id); reject(new Error('Языковой сервер не ответил на ' + method)); }, ms);
      this.own.set(id, { resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const h = this.buf.indexOf('\r\n\r\n');
      if (h < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buf.slice(0, h).toString('latin1'));
      if (!m) { this.buf = this.buf.slice(h + 4); continue; }
      const len = +m[1];
      if (this.buf.length < h + 4 + len) return;
      const body = this.buf.slice(h + 4, h + 4 + len).toString('utf8');
      this.buf = this.buf.slice(h + 4 + len);
      let msg; try { msg = JSON.parse(body); } catch { continue; }
      this.onMessage(msg);
    }
  }
  onMessage(m) {
    if (m.method && m.id !== undefined) { // запрос от сервера к нам
      let result = null;
      if (m.method === 'workspace/configuration') result = (m.params && m.params.items || []).map(() => null);
      else if (m.method === 'workspace/applyEdit') result = { applied: false };
      else if (m.method === 'workspace/workspaceFolders') result = [{ uri: this.rootUri, name: path.basename(this.dir) }];
      this.send({ jsonrpc: '2.0', id: m.id, result });
      return;
    }
    if (m.id !== undefined && !m.method) { // ответ
      const own = this.own.get(m.id);
      if (own) { this.own.delete(m.id); return m.error ? own.reject(new Error(m.error.message)) : own.resolve(m.result); }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (p.ws.open) p.ws.json({ ...m, id: p.id });
      return;
    }
    if (m.method === 'textDocument/publishDiagnostics') { this.diags.set(m.params.uri, m); this.broadcast(m); }
    else if (m.method === 'language/status') { this.status = m.params && m.params.message || ''; this.broadcast({ t: 'status', type: m.params && m.params.type, msg: this.status }); }
    else if (m.method === 'window/showMessage') this.broadcast(m);
  }
  broadcast(o) { for (const ws of this.clients) if (ws.open) ws.json(o); }
  onExit() {
    if (this.state === 'dead') return;
    this.state = 'dead';
    for (const o of this.own.values()) o.reject(new Error('Языковой сервер завершился'));
    this.broadcast({ t: 'exit' });
    for (const ws of this.clients) ws.close(4010, 'lsp exit');
    if (this.offOut) this.offOut();
    if (this.offExit) this.offExit();
    if (servers.get(this.dir) === this) servers.delete(this.dir);
    R.forget(this.id).catch(() => {});
  }
  async stop() {
    if (this.state === 'dead') return;
    try { await this.request('shutdown', null, 5000); this.notify('exit', null); } catch { /* */ }
    setTimeout(() => R.kill(this.id, 'KILL').catch(() => {}), 3000).unref();
  }
  attach(ws) {
    clearTimeout(this.idleT);
    this.clients.add(ws);
    ws.json(this.state === 'ready' ? { t: 'ready', rootUri: this.rootUri } : { t: 'starting', rootUri: this.rootUri });
    if (this.status) ws.json({ t: 'status', msg: this.status });
    for (const d of this.diags.values()) ws.json(d);
    ws.on('message', (data, binary) => {
      if (binary) return;
      let m; try { m = JSON.parse(data); } catch { return; }
      if (!m || typeof m.method !== 'string' || m.method === 'initialize' || m.method === 'shutdown' || m.method === 'exit') return;
      if (m.id !== undefined && m.id !== null) {
        const sid = 'c' + this.next++;
        this.pending.set(sid, { ws, id: m.id });
        this.send({ jsonrpc: '2.0', id: sid, method: m.method, params: m.params });
      } else this.send({ jsonrpc: '2.0', method: m.method, params: m.params });
    });
    ws.on('close', () => {
      this.clients.delete(ws);
      for (const [k, p] of this.pending) if (p.ws === ws) this.pending.delete(k);
      if (!this.clients.size) { clearTimeout(this.idleT); this.idleT = setTimeout(() => this.stop(), IDLE_MS); this.idleT.unref(); }
    });
  }
}

/** подключить вкладку к языковому серверу проекта (запустит его, если нужно) */
export async function connect(dir, ws) {
  let s = servers.get(dir);
  if (!s || s.state === 'dead') {
    s = new Server(dir);
    servers.set(dir, s);
    s.attach(ws);
    try { await s.start(); }
    catch (e) {
      s.broadcast({ t: 'error', code: e.code || null, msg: e.message });
      servers.delete(dir);
      s.state = 'dead';
      if (s.id) R.kill(s.id, 'KILL').catch(() => {});
      for (const c of s.clients) c.close(4000, 'lsp error');
    }
    return;
  }
  s.attach(ws);
}
export const list = () => [...servers.values()].map((s) => ({ dir: s.dir, state: s.state, clients: s.clients.size, status: s.status }));
export async function stopAll() { await Promise.all([...servers.values()].map((s) => s.stop())); }
