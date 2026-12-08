// ИИ. Гостю с правом «ИИ — чат» — только свои чаты, без инструментов и памяти; остальное — владельцу (access.js). Ответы — потоком: text/event-stream.
import * as A from '../lib/ai.js';
import { HttpError } from '../lib/http.js';

/** null — владелец, иначе id гостя: его чаты отдельно */
const uid = (ctx) => (ctx.user && ctx.user.role === 'guest' ? ctx.user.user_id : null);

/** SSE: заголовки, событие на каждый кусок; ошибка до начала потока — обычный JSON */
function sse(ctx, fn) {
  const { res, req } = ctx;
  const ac = new AbortController();
  let started = false;
  const start = () => {
    if (started) return; started = true;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
  };
  const emit = (ev, data) => { start(); if (!res.writableEnded) res.write('event: ' + ev + '\ndata: ' + JSON.stringify(data) + '\n\n'); };
  // клиент закрыл поток — останавливаем модель (а ход сохранится до этого места)
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  return (async () => {
    try { await fn(emit, ac.signal); }
    catch (e) {
      if (!started) throw e;
      emit('error', { message: e instanceof HttpError ? e.message : 'Ошибка на сервере: ' + e.message });
    }
    start(); res.end();
  })();
}
export function registerAi(r) {
  r.get('/api/ai/settings', (ctx) => (uid(ctx) != null ? A.guestSettings() : A.settings()));
  r.put('/api/ai/settings', (ctx) => A.setSettings(ctx.body), { limit: 64 << 10 });
  r.put('/api/ai/providers/:id', (ctx) => A.setProvider(ctx.params.id, ctx.body));
  r.post('/api/ai/providers/:id/check', (ctx) => A.checkProvider(ctx.params.id));
  r.get('/api/ai/chats', (ctx) => A.chats({ q: ctx.query.get('q') || '', uid: uid(ctx) }));
  r.post('/api/ai/chats', (ctx) => A.createChat(ctx.body, uid(ctx)));
  r.get('/api/ai/chats/:id', (ctx) => A.getChat(ctx.params.id, uid(ctx)));
  r.put('/api/ai/chats/:id', (ctx) => A.updateChat(ctx.params.id, ctx.body, uid(ctx)));
  r.del('/api/ai/chats/:id', (ctx) => A.removeChat(ctx.params.id, uid(ctx)));
  r.post('/api/ai/chats/:id/truncate', (ctx) => A.truncate(ctx.params.id, ctx.body.from, uid(ctx)));
  r.post('/api/ai/chats/:id/stop', (ctx) => A.stop(ctx.params.id, uid(ctx)));
  r.post('/api/ai/chats/:id/compact', (ctx) => A.compactNow(ctx.params.id, uid(ctx)));
  // долгая память ИИ (то же, что пишет сам ИИ инструментом memory_save)
  const bad = (fn) => { try { return fn(); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e.message); } };
  r.get('/api/ai/memory', () => A.memoryList());
  r.post('/api/ai/memory', (ctx) => bad(() => A.memoryAdd(ctx.body.text)));
  r.put('/api/ai/memory/:id', (ctx) => bad(() => A.memoryEdit(ctx.params.id, ctx.body.text)));
  r.del('/api/ai/memory/:id', (ctx) => A.memoryDel(ctx.params.id));
  // новое сообщение или решение по «Разрешить» — ход агента потоком
  r.post('/api/ai/chats/:id/send', (ctx) => sse(ctx, (emit, signal) => {
    const b = ctx.body;
    const run = A.turn(ctx.params.id, { text: b.text ?? null, ctx: b.context || null, provider: b.provider, model: b.model, tools: b.tools !== false, decisions: b.decisions || null }, emit,
      { ip: ctx.ip, ua: ctx.ua, userId: ctx.user.user_id, guest: uid(ctx) != null });
    signal.addEventListener('abort', () => A.stop(ctx.params.id));
    return run;
  }), { limit: 2 << 20 });
  r.post('/api/ai/quick', (ctx) => sse(ctx, (emit, signal) => A.quick(ctx.body, emit, signal, uid(ctx) != null)), { limit: 2 << 20 });
}
