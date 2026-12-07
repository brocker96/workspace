/* Workspace — клиент языкового сервера (сейчас Java: Eclipse JDT LS на сервере, мост /api/code/lsp).
 * Один на проект: открытые .java-вкладки шлют текст целиком, получают ошибки, подсказки, определения, форматирование. */
(function () {
  'use strict';
  const W = window.W;
  const KIND = { 1: 'ab', 2: 'm', 3: 'f', 4: 'new', 5: 'fld', 6: 'v', 7: 'C', 8: 'I', 9: 'pkg', 10: 'p', 12: 'val', 13: 'E', 14: 'K', 15: '{}', 20: 'e', 21: 'c', 25: 'T' };

  class Lsp {
    constructor(path, { onState, onDiag } = {}) {
      this.path = path;
      this.onState = onState || (() => {});
      this.onDiag = onDiag || (() => {});
      this.state = 'off'; this.status = ''; this.root = null;
      this.docs = new Map();   // rel → {version, text, sent}
      this.diags = new Map();  // rel → массив
      this.waits = new Map();
      this.seq = 0; this.tries = 0;
    }
    connect() {
      if (this.ws || this.closed) return;
      this.state = 'starting'; this.onState();
      const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/code/lsp?path=' + encodeURIComponent(this.path));
      this.ws = ws;
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'starting') { this.root = m.rootUri; this.state = 'starting'; this.onState(); }
        else if (m.t === 'ready') { this.root = m.rootUri; this.state = 'ready'; this.tries = 0; this.status = ''; for (const [rel, d] of this.docs) this.sendOpen(rel, d); this.onState(); }
        else if (m.t === 'status') { this.status = m.msg || ''; this.onState(); }
        else if (m.t === 'error') { this.state = 'error'; this.status = m.msg; this.errCode = m.code; this.onState(); }
        else if (m.t === 'exit') { this.state = 'off'; this.onState(); }
        else if (m.id !== undefined && this.waits.has(m.id)) { const w = this.waits.get(m.id); this.waits.delete(m.id); w(m); }
        else if (m.method === 'textDocument/publishDiagnostics') {
          const rel = this.rel(m.params.uri);
          if (rel == null) return;
          this.diags.set(rel, m.params.diagnostics.map((d) => ({ line: d.range.start.line, col: d.range.start.character, endLine: d.range.end.line, endCol: d.range.end.character, severity: d.severity || 1, message: d.message })));
          this.onDiag(rel);
        } else if (m.method === 'window/showMessage' && m.params && m.params.type === 1) W.toast(m.params.message, 'bad');
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        for (const w of this.waits.values()) w({ error: { message: 'нет связи' } });
        this.waits.clear();
        for (const d of this.docs.values()) d.sent = false;
        if (this.closed || this.state === 'error') return;
        this.state = 'off'; this.onState();
        // переподключаемся сами (обрыв сети, перезапуск Workspace)
        const delay = Math.min(15000, 1000 * 2 ** this.tries++);
        this.retryT = setTimeout(() => this.connect(), delay);
      };
    }
    close() { this.closed = true; clearTimeout(this.retryT); clearTimeout(this.flushT); if (this.ws) this.ws.close(); this.ws = null; }
    restart() { this.closed = false; this.state = 'off'; this.errCode = null; if (this.ws) { const w = this.ws; this.ws = null; w.close(); } this.connect(); }
    ready() { return this.state === 'ready' && this.ws && this.ws.readyState === 1; }
    uri(rel) { return this.root + rel.split('/').map(encodeURIComponent).join('/'); }
    rel(uri) { return this.root && uri.startsWith(this.root) ? decodeURIComponent(uri.slice(this.root.length)) : null; }
    send(m) { if (this.ready()) this.ws.send(JSON.stringify({ jsonrpc: '2.0', ...m })); }
    request(method, params, ms = 15000) {
      if (!this.ready()) return Promise.resolve(null);
      this.flush();
      const id = ++this.seq;
      return new Promise((resolve) => {
        const t = setTimeout(() => { this.waits.delete(id); resolve(null); }, ms);
        this.waits.set(id, (m) => { clearTimeout(t); resolve(m.error ? null : m.result); });
        this.send({ id, method, params });
      });
    }

    /* ---------- документы ---------- */
    open(rel, text) {
      const d = { version: 1, text, sent: false };
      this.docs.set(rel, d);
      this.connect();
      this.sendOpen(rel, d);
    }
    sendOpen(rel, d) {
      if (!this.ready()) return;
      this.send({ method: 'textDocument/didOpen', params: { textDocument: { uri: this.uri(rel), languageId: 'java', version: d.version, text: d.text } } });
      d.sent = true; d.dirty = false;
    }
    change(rel, text) {
      const d = this.docs.get(rel);
      if (!d || d.text === text) return;
      d.text = text; d.version++; d.dirty = true;
      clearTimeout(this.flushT);
      this.flushT = setTimeout(() => this.flush(), 250);
    }
    flush() {
      clearTimeout(this.flushT);
      if (!this.ready()) return;
      for (const [rel, d] of this.docs) {
        if (!d.sent) this.sendOpen(rel, d);
        else if (d.dirty) { this.send({ method: 'textDocument/didChange', params: { textDocument: { uri: this.uri(rel), version: d.version }, contentChanges: [{ text: d.text }] } }); d.dirty = false; }
      }
    }
    saved(rel) { if (this.docs.has(rel)) { this.flush(); this.send({ method: 'textDocument/didSave', params: { textDocument: { uri: this.uri(rel) } } }); } }
    closeDoc(rel) {
      if (!this.docs.has(rel)) return;
      this.flush();
      this.send({ method: 'textDocument/didClose', params: { textDocument: { uri: this.uri(rel) } } });
      this.docs.delete(rel);
    }

    /* ---------- возможности ---------- */
    async complete(rel, pos) {
      const r = await this.request('textDocument/completion', { textDocument: { uri: this.uri(rel) }, position: { line: pos.line, character: pos.col } }, 10000);
      if (!r) return null;
      const items = Array.isArray(r) ? r : r.items || [];
      return items.sort((a, b) => (a.sortText || a.label).localeCompare(b.sortText || b.label)).slice(0, 300).map((it) => {
        const insert = it.textEdit ? it.textEdit.newText : (it.insertText != null ? it.insertText : it.label);
        return {
          label: it.label, filter: it.filterText || insert, insert, kind: KIND[it.kind] || 'ab', detail: it.detail && !it.detail.includes(it.label.split('(')[0] + '(') && it.detail !== it.label ? it.detail : '',
          doc: typeof it.documentation === 'string' ? it.documentation : it.documentation && it.documentation.value || '',
          // импорт добавляется отдельной правкой: просим её у сервера, когда выбор сделан
          after: async (ed) => {
            let add = it.additionalTextEdits;
            if (!add) { const full = await this.request('completionItem/resolve', it, 5000); add = full && full.additionalTextEdits; }
            if (add && add.length) ed.applyEdits(add);
          },
        };
      });
    }
    async definition(rel, pos) {
      const r = await this.request('textDocument/definition', { textDocument: { uri: this.uri(rel) }, position: { line: pos.line, character: pos.col } });
      const loc = Array.isArray(r) ? r[0] : r;
      if (!loc) return null;
      const uri = loc.uri || loc.targetUri, range = loc.range || loc.targetSelectionRange;
      return { rel: this.rel(uri), uri, line: range.start.line, col: range.start.character };
    }
    format(rel, tab) { return this.request('textDocument/formatting', { textDocument: { uri: this.uri(rel) }, options: { tabSize: tab || 4, insertSpaces: true } }, 20000); }
    problems() { let e = 0, w = 0; for (const list of this.diags.values()) for (const d of list) { if (d.severity === 1) e++; else if (d.severity === 2) w++; } return { e, w }; }
  }
  W.CodeLsp = Lsp;
})();
