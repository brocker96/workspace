// Тест ИИ (этап 9): ключи шифруются и не отдаются, проверка ключа (список моделей), чат с агентом на поддельных
// Anthropic и OpenAI-совместимом серверах: инструменты (заметка, задача), «Разрешить»/«Отклонить» для опасных,
// смена модели посреди чата (история переводится), блоки размышлений Claude возвращаются как были, стоп, ошибки,
// разовый ответ для кнопок ✨, гостям закрыто, /ai в Telegram.
// Запуск: node test/ai.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8837, BASE = 'http://127.0.0.1:' + PORT, TG = 9347, LLM = 9348;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-ai-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };

/* ---------- поддельный Telegram ---------- */
const sent = []; let updates = [];
const tg = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const m = req.url.split('/').pop(), j = b ? JSON.parse(b) : {};
  if (m === 'sendMessage') sent.push(j);
  let result = { message_id: 1 };
  if (m === 'getUpdates') { result = updates; updates = []; if (!result.length) await sleep(300); }
  if (m === 'getMe') result = { username: 'b' };
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, result }));
}).listen(TG, '127.0.0.1');

/* ---------- поддельные провайдеры: очередь сценариев ---------- */
const reqs = []; const script = [];
const sseOut = (res, events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [e, d] of events) res.write((e ? 'event: ' + e + '\n' : '') + 'data: ' + (typeof d === 'string' ? d : JSON.stringify(d)) + '\n\n'); res.end(); };
const A = { // ответы в формате Anthropic
  text: (t) => [['message_start', { type: 'message_start', message: { usage: { input_tokens: 100 } } }], ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ...t.match(/.{1,7}/gs).map((x) => ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: x } }]),
    ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } }], ['message_stop', { type: 'message_stop' }]],
  tool: (id, name, input, { think = false } = {}) => {
    const j = JSON.stringify(input), off = think ? 1 : 0;
    return [['message_start', { type: 'message_start', message: { usage: { input_tokens: 100 } } }],
      ...(think ? [['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG123' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }]] : []),
      ['content_block_start', { type: 'content_block_start', index: off, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: off, delta: { type: 'text_delta', text: 'Сейчас сделаю.' } }], ['content_block_stop', { type: 'content_block_stop', index: off }],
      ['content_block_start', { type: 'content_block_start', index: off + 1, content_block: { type: 'tool_use', id, name, input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: off + 1, delta: { type: 'input_json_delta', partial_json: j.slice(0, 10) } }],
      ['content_block_delta', { type: 'content_block_delta', index: off + 1, delta: { type: 'input_json_delta', partial_json: j.slice(10) } }],
      ['content_block_stop', { type: 'content_block_stop', index: off + 1 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } }]];
  },
};
const O = { // ответы в формате OpenAI
  text: (t) => [...t.match(/.{1,7}/gs).map((x) => [null, { choices: [{ index: 0, delta: { content: x } }] }]), [null, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 10 } }], [null, '[DONE]']],
  tool: (id, name, args) => [[null, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] } }] }],
    [null, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] } }] }], [null, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }], [null, '[DONE]']],
};
const llm = http.createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  const body = b ? JSON.parse(b) : null;
  reqs.push({ url: req.url, headers: req.headers, body });
  if (req.url.startsWith('/a/v1/models')) { if (req.headers['x-api-key'] !== 'sk-ant-test-1234') { res.writeHead(401); return res.end('{"error":{"message":"invalid x-api-key"}}'); } res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }] })); }
  if (req.url === '/o/models') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] })); }
  const next = script.shift();
  if (!next) { res.writeHead(500); return res.end('{"error":{"message":"no script"}}'); }
  if (next.status) { res.writeHead(next.status); return res.end(next.body); }
  if (next.slow) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1}}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n');
    let i = 0; const t = setInterval(() => { if (res.destroyed || i++ > 100) { clearInterval(t); return res.end(); } res.write('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"бла "}}\n\n'); }, 50);
    req.on('close', () => clearInterval(t)); return; }
  sseOut(res, next);
}).listen(LLM, '127.0.0.1');

let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', WS_RUNNER_SOCKET: '', WS_XRAY: 'child', WS_XRAY_BIN: '/nonexistent', TELEGRAM_BOT_TOKEN: '1:T', TELEGRAM_API: 'http://127.0.0.1:' + TG, TZ: 'UTC' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); tg.close(); llm.close(); await sleep(300); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2500)); process.exit(c); }
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
function client() {
  const c = { cookie: '' };
  c.api = async (m, p, b) => {
    const r = await fetch(BASE + '/api/' + p, { method: m, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: b ? JSON.stringify(b) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    const j = await r.json().catch(() => ({})); j._status = r.status; return j;
  };
  // поток: собрать события
  c.stream = async (p, b, { abortAfter } = {}) => {
    const ac = new AbortController();
    const r = await fetch(BASE + '/api/' + p, { method: 'POST', headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: JSON.stringify(b), signal: ac.signal });
    if (!/event-stream/.test(r.headers.get('content-type') || '')) { const j = await r.json(); j._status = r.status; return j; }
    const ev = []; let buf = '', text = '';
    if (abortAfter) setTimeout(() => ac.abort(), abortAfter);
    try {
      for await (const ch of r.body) {
        buf += Buffer.from(ch).toString();
        let i; while ((i = buf.indexOf('\n\n')) >= 0) { const blk = buf.slice(0, i); buf = buf.slice(i + 2); const e = /event: (.+)/.exec(blk)[1], d = JSON.parse(/data: (.+)/.exec(blk)[1]); ev.push([e, d]); if (e === 'text') text += d.d; }
      }
    } catch { /* прервали */ }
    return { ev, text, names: ev.map((x) => x[0]), get: (n) => ev.find((x) => x[0] === n)?.[1] };
  };
  return c;
}
const own = client(), g = client();
const api = own.api;
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
const waitFor = async (fn, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { const x = fn(); if (x) return x; await sleep(100); } return null; };

try {
  const st = await api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });
  await api('PUT', 'settings/telegram', { chats: [{ id: '111', name: 'я' }] });

  /* ---------- настройки и ключи ---------- */
  let S = await api('GET', 'ai/settings');
  const ids = S.providers.map((p) => p.id);
  ok(['anthropic', 'openai', 'gemini', 'deepseek', 'xai', 'moonshot', 'qwen', 'zhipu', 'mistral', 'github', 'openrouter', 'groq', 'perplexity', 'ollama', 'custom'].every((x) => ids.includes(x)) && S.providers.length >= 20, 'провайдеры: ' + S.providers.length + ' (Claude, ChatGPT, Gemini, DeepSeek, Grok, Kimi, Qwen, GLM, GitHub Models…)');
  ok(S.tools.length >= 70 && S.tools.some((t) => t.name === 'shell' && t.danger) && S.tools.some((t) => t.name === 'notes_create' && !t.danger), 'действий агента: ' + S.tools.length + ', опасные помечены');
  ok((await api('PUT', 'ai/providers/anthropic', { key: 'short' }))._status === 400, 'кривой ключ не сохраняется');
  S = await api('PUT', 'ai/providers/anthropic', { key: 'sk-ant-test-1234', base: 'http://127.0.0.1:' + LLM + '/a' });
  const an = S.providers.find((p) => p.id === 'anthropic');
  ok(an.hasKey && an.last4 === '1234' && !JSON.stringify(S).includes('sk-ant-test-1234') && S.provider === 'anthropic' && S.model === 'claude-opus-5-5', 'ключ сохранён: наружу только «…1234», модель по умолчанию — claude-opus-5-5');
  await sleep(300);
  const dbBytes = Buffer.concat(['workspace.sqlite', 'workspace.sqlite-wal'].map((f) => { try { return fs.readFileSync(path.join(DATA, f)); } catch { return Buffer.alloc(0); } }));
  ok(dbBytes.length > 0 && !dbBytes.includes('sk-ant-test-1234') && fs.statSync(path.join(DATA, 'ai.key')).mode % 512 === 0o600, 'в базе ключа открытым текстом нет, ключ шифрования — data/ai.key (0600)');
  const chk = await api('POST', 'ai/providers/anthropic/check');
  ok(chk.models.join() === 'claude-opus-5-5,claude-sonnet-5-5', 'проверка ключа: список моделей');
  ok(reqs.at(-1).headers['x-api-key'] === 'sk-ant-test-1234' && reqs.at(-1).headers['anthropic-version'] === '2026-10-21', 'к Anthropic — с x-api-key и anthropic-version');
  await api('PUT', 'ai/providers/openai', { key: 'sk-openai-test-9999', base: 'http://127.0.0.1:' + LLM + '/o' });

  /* ---------- SpryzenAI: подмодели и их двигатели ---------- */
  S = await api('PUT', 'ai/settings', { brand: { engines: { spark: [{ provider: 'anthropic', model: 'claude-opus-5-5' }], flash: [{ provider: 'openai', model: 'gpt-test' }] } } });
  ok(S.brand.name === 'SpryzenAI' && S.brand.tier === 'spark' && S.brand.tiers.map((t) => t.id + ':' + t.ready).join() === 'flash:true,omen:true,spark:true', 'SpryzenAI: Flash, Omen, Spark готовы, по умолчанию — Spark (Omen без своих двигателей берёт соседние)');
  ok((await api('PUT', 'ai/settings', { brand: { engines: { flash: [{ provider: 'nope', model: 'x' }] } } }))._status === 400 && (await api('PUT', 'ai/settings', { brand: { tier: 'turbo' } }))._status === 400, 'чужая мощность или несуществующая подмодель — 400');

  /* ---------- чат: действие без подтверждения ---------- */
  let chat = await api('POST', 'ai/chats', { module: 'notes' });
  ok(chat.provider === 'spryzen' && chat.model === 'spark', 'новый чат — SpryzenAI Spark');
  script.push(A.tool('toolu_1', 'notes_create', { title: 'Покупки', body: '- молоко\n- хлеб', folder: 'Дом' }, { think: true }), A.text('Готово! Создал заметку [[Покупки]].'));
  let R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Создай заметку со списком покупок: молоко, хлеб', context: 'Открыта папка «Дом»' });
  ok(R.names.includes('calls') && R.names.includes('result') && R.names.at(-1) === 'done' && /Готово! Создал заметку/.test(R.text), 'поток: текст, вызов, результат, ответ');
  const note = (await api('GET', 'notes?q=молоко')).notes[0];
  ok(note && note.title === 'Покупки' && note.folder === 'Дом', 'агент создал заметку');
  const r1 = reqs.filter((x) => x.url === '/a/v1/messages');
  ok(r1[0].body.tools.some((t) => t.name === 'notes_create' && t.eager_input_streaming === true) && /Workspace/.test(r1[0].body.system[0].text) && /<context>\nОткрыта папка «Дом»/.test(r1[0].body.messages[0].content[0].text) && /^\[.+\] Создай заметку/.test(r1[0].body.messages[0].content[0].text) && r1[0].body.messages.at(-1).content.at(-1).cache_control?.type === 'ephemeral' && r1[1].body.messages.at(-1).content.at(-1).type === 'tool_result' && r1[1].body.messages.at(-1).content.at(-1).cache_control?.type === 'ephemeral' && r1[0].body.fallbacks === 'default' && r1[0].headers['anthropic-beta'] === 'server-side-fallback-2026-07-01', 'запрос к Claude: инструменты, системный промпт, контекст экрана, время у сообщения, метка кеша на последнем сообщении, запасная модель при отказе');
  const second = r1[1].body.messages;
  ok(second[1].role === 'assistant' && second[1].content[0].type === 'thinking' && second[1].content[0].signature === 'SIG123' && second[2].content[0].type === 'tool_result' && second[2].content[0].tool_use_id === 'toolu_1', 'блок размышлений вернулся как был, результат инструмента — tool_result');
  const sys0 = r1[0].body.system[0].text;
  ok(/SpryzenAI/.test(sys0) && /# Подмодель/.test(sys0) && !/claude|anthropic|openai|chatgpt|gemini/i.test(sys0), 'системный промпт — личность SpryzenAI, без следов чужих ИИ');
  chat = await api('GET', 'ai/chats/' + chat.id);
  ok(!/claude|anthropic|openai|gpt-test/i.test(JSON.stringify(chat)), 'наружу (в чат) имена двигателей не уходят');
  ok(chat.title.startsWith('Создай заметку') && chat.messages.map((m) => m.role).join() === 'user,assistant,tool,assistant' && chat.tokensIn > 0, 'история сохранена, заголовок из первого сообщения, токены посчитаны');

  /* ---------- опасное: «Отклонить», потом «Разрешить» ---------- */
  script.push(A.tool('toolu_2', 'notes_delete', { id: note.id }), A.text('Хорошо, не удаляю.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Удали эту заметку' });
  const conf = R.get('confirm');
  ok(conf && conf.calls[0].name === 'notes_delete' && conf.calls[0].args.id === note.id && R.names.at(-1) === 'confirm', 'удаление ждёт «Разрешить»');
  ok((await api('GET', 'notes/' + note.id)).deleted == null && (await api('GET', 'ai/chats/' + chat.id)).pending.waiting.length === 1, 'заметка на месте, в чате ожидание');
  R = await own.stream('ai/chats/' + chat.id + '/send', { decisions: { toolu_2: false } });
  ok(/не удаляю/.test(R.text) && (await api('GET', 'notes/' + note.id)).deleted == null, '«Отклонить»: не удалено, модель узнала об отказе');
  ok(reqs.filter((x) => x.url === '/a/v1/messages').at(-1).body.messages.at(-1).content.some((c) => c.type === 'tool_result' && c.is_error && /отклонил/.test(c.content)), 'отказ ушёл модели как tool_result с ошибкой');
  script.push(A.tool('toolu_3', 'notes_delete', { id: note.id }), A.text('Удалил.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Всё-таки удали' });
  R = await own.stream('ai/chats/' + chat.id + '/send', { decisions: { toolu_3: true } });
  ok(R.names.includes('result') && /Удалил/.test(R.text) && (await api('GET', 'notes/' + note.id)).deleted, '«Разрешить»: удалено');
  ok((await own.stream('ai/chats/' + chat.id + '/send', { decisions: { x: true } }))._status === 409, 'нечего подтверждать — 409');

  /* ---------- смена подмодели посреди чата: Spark → Flash (другой двигатель) ---------- */
  script.push(O.tool('call_9', 'tasks_create', { title: 'Купить молоко завтра в 10:00 !2', quick: true }), O.text('Задача добавлена на завтра.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Поставь задачу купить молоко завтра в 10', model: 'flash' });
  ok(/Задача добавлена/.test(R.text) && R.get('step').tier === 'flash', 'переключились на Flash посреди чата');
  const oreq = reqs.filter((x) => x.url === '/o/chat/completions');
  const om = oreq[0].body.messages;
  ok(oreq[0].headers.authorization === 'Bearer sk-openai-test-9999' && om[0].role === 'system' && om.some((m) => m.role === 'assistant' && m.tool_calls && m.tool_calls[0].function.name === 'notes_create') && om.some((m) => m.role === 'tool' && m.tool_call_id === 'toolu_1') && om.some((m) => m.role === 'user' && /списком покупок/.test(m.content)),
    'Flash (другой двигатель) получил всю историю: сообщения, вызовы, результаты');
  ok(oreq[1].body.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'call_9') && oreq[0].body.tools.some((t) => t.function.name === 'tasks_create'), 'инструменты в формате OpenAI, результат — role: tool');
  const task = (await api('GET', 'tasks')).tasks.find((t) => t.title === 'Купить молоко');
  ok(task && task.at === '10:00' && task.priority === 2, 'задача из быстрого ввода создана агентом');
  ok(/SpryzenAI/.test(oreq[0].body.messages[0].content) && !/claude|anthropic|openai|chatgpt/i.test(oreq[0].body.messages[0].content), 'у Flash та же личность SpryzenAI');
  S = await api('PUT', 'ai/settings', { brand: { prompt: 'Ты SpryzenAI. Тёплый и дружелюбный, как брат.' } });
  ok(S.brand.custom && /как брат/.test(S.brand.prompt), 'характер SpryzenAI сохранён');
  script.push(A.text('Снова Spark, всё помню.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'А теперь ты', model: 'spark' });
  const back = reqs.filter((x) => x.url === '/a/v1/messages').at(-1).body;
  ok(back.model === 'claude-opus-5-5' && back.messages.some((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_use' && c.id === 'call_9')) && /всё помню/.test(R.text), 'обратно на Spark: вызовы Flash переведены в формат его двигателя');
  ok((await api('GET', 'ai/chats/' + chat.id)).model === 'spark', 'чат запомнил подмодель');
  ok(/как брат/.test(back.system[0].text) && /# Подача/.test(back.system[0].text), 'свой характер владельца + общая подача');

  /* ---------- память и умная уборка ---------- */
  script.push(A.tool('toolu_m', 'memory_save', { text: 'Владелец держит на сервере Minecraft «survival», любит краткие ответы' }), A.text('Запомнил.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Запомни: у меня сервер survival, и отвечай кратко' });
  const mem = await api('GET', 'ai/memory');
  ok(mem.length === 1 && /survival/.test(mem[0].text), 'ИИ сам записал факт в долгую память');
  ok((await api('POST', 'ai/memory', { text: 'пароль: hunter2 password=1' }))._status === 400, 'секреты в память не пишутся');
  script.push(O.text('Да, помню про survival.'));
  const chat3 = await api('POST', 'ai/chats', {});
  R = await own.stream('ai/chats/' + chat3.id + '/send', { text: 'Что ты обо мне знаешь?', model: 'flash' });
  ok(/<память>[\s\S]*survival/.test(reqs.filter((x) => x.url === '/o/chat/completions').at(-1).body.messages[0].content), 'память видна другой подмодели в другом чате');

  /* ---------- Gemini: подпись мыслей у вызова инструмента возвращается на следующем шаге ---------- */
  ok((await api('PUT', 'ai/providers/gemini', { key: 'AIzaTestKey-1234567890', base: 'http://127.0.0.1:' + LLM + '/g' }))._status === 200, 'ключ Gemini сохранён');
  await api('PUT', 'ai/settings', { brand: { engines: { omen: [{ provider: 'gemini', model: 'gemini-2.5-flash' }] } } });
  const gtool = O.tool('call_g1', 'tasks_create', { title: 'Позвонить маме' });
  gtool[0][1].choices[0].delta.tool_calls[0].extra_content = { google: { thought_signature: 'SIG-G1' } };
  script.push(gtool, O.text('Готово, задача есть.'));
  R = await own.stream('ai/chats/' + chat3.id + '/send', { text: 'Поставь задачу позвонить маме', model: 'omen' });
  const greq = reqs.filter((x) => x.url === '/g/chat/completions');
  const gm = greq.at(-1).body.messages.find((m) => m.role === 'assistant' && m.tool_calls && m.tool_calls[0].id === 'call_g1');
  ok(/Готово, задача есть/.test(R.text) && gm && gm.tool_calls[0].extra_content.google.thought_signature === 'SIG-G1', 'Gemini: thought_signature вернулась вместе с вызовом');
  const chatG = await api('POST', 'ai/chats', {});
  script.push(A.tool('toolu_g', 'tasks_create', { title: 'Полить цветы' }), A.text('Создал.'), O.text('Вижу всю историю.'));
  await own.stream('ai/chats/' + chatG.id + '/send', { text: 'Задача: полить цветы', model: 'spark' });
  R = await own.stream('ai/chats/' + chatG.id + '/send', { text: 'Omen, что было?', model: 'omen' });
  const gh = reqs.filter((x) => x.url === '/g/chat/completions').at(-1).body.messages.filter((m) => m.role === 'assistant' && m.tool_calls);
  ok(gh.length && gh.every((m) => m.tool_calls[0].extra_content && m.tool_calls[0].extra_content.google.thought_signature === 'skip_thought_signature_validator'), 'Gemini: у чужих вызовов из истории — метка пропуска проверки подписи');
  ok(reqs.filter((x) => x.url === '/o/chat/completions').every((x) => !JSON.stringify(x.body).includes('extra_content')), 'ChatGPT не получает полей Gemini');
  const before = (await api('GET', 'ai/chats/' + chat.id)).messages.length;
  script.push(A.tool('toolu_c', 'chat_compact', { summary: 'Сводка: создали заметку «Покупки» (удалена по просьбе), задачу «Купить молоко» на завтра 10:00, переключались между Claude и ChatGPT.', keep: 1 }), A.text('Прибрался в контексте.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Сожми контекст, тема сменилась' });
  script.push(A.text('Продолжаем.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Новая тема: план на выходные' });
  const after = reqs.filter((x) => x.url === '/a/v1/messages').at(-1).body;
  let C = await api('GET', 'ai/chats/' + chat.id);
  ok(C.memoryUpto > 0 && /Купить молоко/.test(C.memory) && C.messages.length === before + 6, 'ИИ сам сжал контекст: сводка есть, в истории — все сообщения');
  ok(/<сводка_начала_разговора>[\s\S]*Купить молоко/.test(after.system[0].text) && !JSON.stringify(after.messages).includes('списком покупок') && /Сожми контекст/.test(JSON.stringify(after.messages[0])), 'модели ушли сводка и свежие сообщения, старые — нет');
  // автоуборка при переполнении
  await api('PUT', 'ai/settings', { context: 'small' });
  const chat4 = await api('POST', 'ai/chats', {});
  for (let i = 1; i <= 4; i++) { script.push(A.text('ок ' + i)); await own.stream('ai/chats/' + chat4.id + '/send', { text: 'шаг ' + i + ': ' + 'данные '.repeat(4000) }); }
  script.push(A.text('Сводка: владелец прислал шаги 1–2 с данными.'), A.text('Готово, всё помню.'));
  R = await own.stream('ai/chats/' + chat4.id + '/send', { text: 'шаг 5' });
  C = await api('GET', 'ai/chats/' + chat4.id);
  ok(R.names.includes('compact') && /шаги 1–2/.test(C.memory) && C.messages.filter((m) => m.role === 'user').length === 5 && /всё помню/.test(R.text), 'длинный разговор сжался сам (модель написала сводку), переписка цела');
  ok(/Сожми эту часть разговора/.test(reqs.filter((x) => x.url === '/a/v1/messages').at(-2).body.messages[0].content[0].text), 'сводку пишет сама модель');
  await api('PUT', 'ai/settings', { context: 'medium' });

  /* ---------- стоп, ошибки, переспросить ---------- */
  script.push({ slow: true });
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Расскажи длинную историю' }, { abortAfter: 600 });
  await sleep(500);
  C = await api('GET', 'ai/chats/' + chat.id);
  ok(R.text.includes('бла') && C.messages.at(-1).role === 'assistant' && C.messages.at(-1).stop === 'stopped' && /бла/.test(C.messages.at(-1).text), 'закрыл поток — модель остановлена, начало ответа сохранено');
  script.push({ status: 401, body: '{"error":{"message":"invalid x-api-key"}}' });
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Привет' });
  ok(R.get('error') && /^SpryzenAI Spark не может подключиться к своим мощностям/.test(R.get('error').message) && !/401|x-api-key|anthropic/i.test(R.get('error').message), 'неверный ключ — понятная ошибка от имени Spark, без кишок провайдера');
  ok((await api('GET', 'me/events')).events.some((e) => e.kind === 'ai-engine' && /anthropic\/claude-opus-5-5: .*invalid x-api-key/.test(e.detail)), 'подробности сбоя двигателя — в журнале');
  // запасной двигатель: основной упал до первого слова — ответ подхватывает следующий, владелец сбоя не видит
  await api('PUT', 'ai/settings', { brand: { engines: { spark: [{ provider: 'anthropic', model: 'claude-opus-5-5' }, { provider: 'openai', model: 'gpt-test' }] } } });
  script.push({ status: 529, body: '{"error":{"message":"overloaded"}}' }, O.text('Подхватил, я тут.'));
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'Ты тут?' });
  ok(!R.get('error') && R.text === 'Подхватил, я тут.' && R.names.at(-1) === 'done', 'Spark: основной двигатель перегружен — тихо ответил запасной');
  script.push({ status: 500, body: '{}' }, { status: 500, body: '{}' });
  R = await own.stream('ai/chats/' + chat.id + '/send', { text: 'А сейчас?' });
  ok(R.get('error') && /^SpryzenAI Spark сейчас перегружен или недоступен/.test(R.get('error').message), 'упали оба двигателя — одна понятная ошибка');
  await api('PUT', 'ai/settings', { brand: { engines: { spark: [{ provider: 'anthropic', model: 'claude-opus-5-5' }] } } });
  C = await api('GET', 'ai/chats/' + chat.id);
  const lastUser = C.messages.filter((m) => m.role === 'user').at(-1);
  C = await api('POST', 'ai/chats/' + chat.id + '/truncate', { from: lastUser.id });
  ok(!C.messages.some((m) => m.id >= lastUser.id), '«переспросить»: сообщения с этого места убраны');
  const fresh = await api('POST', 'ai/chats', {});
  script.push(A.text('Это Spark.'));
  R = await own.stream('ai/chats/' + fresh.id + '/send', { text: 'x', provider: 'deepseek', model: 'g' });
  ok(R.text === 'Это Spark.' && (await api('GET', 'ai/chats/' + fresh.id)).model === 'spark', 'провайдер и модель от клиента игнорируются — только подмодели');

  /* ---------- разовый ответ (кнопки ✨) ---------- */
  script.push(A.text('Короткий пересказ.'));
  R = await own.stream('ai/quick', { prompt: 'Перескажи', text: 'Длинный текст заметки' });
  const q = reqs.filter((x) => x.url === '/a/v1/messages').at(-1).body;
  ok(/как брат/.test(q.system[0].text) && /# Задача/.test(q.system[0].text), '✨ тоже с характером SpryzenAI');
  ok(R.text === 'Короткий пересказ.' && !q.tools && /<text>\nДлинный текст заметки/.test(q.messages[0].content[0].text), '✨ разовый ответ: без инструментов и истории');
  script.push(O.text('Flash кратко.'));
  R = await own.stream('ai/quick', { prompt: 'Перескажи', text: 'текст', model: 'flash' });
  ok(R.text === 'Flash кратко.', '✨ можно попросить и другую подмодель');

  /* ---------- список, поиск, закрепление, удаление ---------- */
  await api('PUT', 'ai/chats/' + chat.id, { pinned: true, title: 'Покупки и дела' });
  let list = await api('GET', 'ai/chats');
  ok(list[0].id === chat.id && list[0].pinned && list[0].title === 'Покупки и дела', 'закреплённый чат — первым, переименован');
  ok((await api('GET', 'ai/chats?q=' + encodeURIComponent('молоко'))).some((c) => c.id === chat.id), 'поиск по содержимому чатов');

  /* ---------- гости ---------- */
  const inv = await api('POST', 'guests', { username: 'friend' });
  const token = inv.link.split('/i/')[1];
  const gs = await g.api('POST', 'invite/start', { token, password: 'friend strong password' });
  await g.api('POST', 'invite/finish', { ticket: gs.ticket, code: code(gs.secret) });
  for (const [m, pth] of [['GET', 'ai/settings'], ['GET', 'ai/chats'], ['POST', 'ai/chats/' + chat.id + '/send'], ['POST', 'ai/quick'], ['PUT', 'ai/providers/openai']])
    ok((await g.api(m, pth, m === 'GET' ? undefined : {}))._status === 403, 'гостю закрыто: ' + m + ' ' + pth);

  /* ---------- быстрые файлы: карта папок в подсказке, файл в новой подпапке — одним вызовом ---------- */
  fs.mkdirSync(path.join(DATA, 'files/Учёба/Математика/Алгебра'), { recursive: true });
  const fchat = await api('POST', 'ai/chats', { provider: 'anthropic', model: chat.model });
  script.push(A.tool('toolu_f', 'files_write', { path: '/Учёба/Математика/Геометрия/конспект.md', text: '# Треугольники' }), A.text('Создал.'));
  R = await own.stream('ai/chats/' + fchat.id + '/send', { text: 'создай конспект по геометрии в папке математики' });
  const fsys = reqs.filter((x) => x.url === '/a/v1/messages').at(-2).body;
  const sysText = JSON.stringify(fsys.system);
  ok(/папки_хранилища/.test(sysText) && /Математика\/[^"]*Алгебра\//.test(sysText) && /минимум шагов/.test(sysText), 'ИИ сразу видит карту папок и правило «минимум шагов»');
  ok(fs.readFileSync(path.join(DATA, 'files/Учёба/Математика/Геометрия/конспект.md'), 'utf8') === '# Треугольники', 'файл в новой подпапке — одним вызовом, папка создалась сама');
  ok(fsys.tools.some((t) => t.name === 'files_tree') && fsys.tools.some((t) => t.name === 'files_search' && t.input_schema.properties.dirs), 'есть files_tree и поиск только папок');
  script.push(A.tool('toolu_f2', 'files_search', { q: 'алгебра', dirs: true }), A.text('Нашёл.'));
  R = await own.stream('ai/chats/' + fchat.id + '/send', { text: 'где папка алгебры?' });
  const fres = reqs.filter((x) => x.url === '/a/v1/messages').at(-1).body.messages.at(-1).content.find((c) => c.type === 'tool_result');
  ok(fres && /Учёба\/Математика\/Алгебра/.test(JSON.stringify(fres.content)), 'поиск папки без учёта регистра');

  /* ---------- Telegram ---------- */
  script.push(A.tool('toolu_t', 'tasks_list', { filter: 'open' }), A.text('Открыта одна задача: купить молоко.'));
  updates = [{ update_id: 1, message: { message_id: 5, chat: { id: 111 }, from: { id: 111 }, text: '/ai что у меня по задачам?' } }];
  const ans = await waitFor(() => sent.find((x) => /^🤖/.test(x.text)), 8000);
  ok(ans && /купить молоко/.test(ans.text), '/ai в Telegram: агент сходил в задачи и ответил');
  script.push(A.tool('toolu_t2', 'tasks_delete', { id: task.id }));
  updates = [{ update_id: 2, message: { message_id: 6, chat: { id: 111 }, from: { id: 111 }, text: '/ai удали задачу про молоко' } }];
  const ans2 = await waitFor(() => sent.find((x) => /Нужно подтверждение/.test(x.text)), 8000);
  ok(ans2 && /tasks_delete/.test(ans2.text) && (await api('GET', 'tasks/' + task.id)).id, 'опасное из Telegram — только с подтверждением в Workspace');

  await api('DELETE', 'ai/chats/' + fresh.id);
  ok((await api('GET', 'ai/chats/' + fresh.id))._status === 404, 'чат удалён');
  console.log('\nВсе проверки ИИ пройдены ✔');
  await done(0);
} catch (e) { console.error(e); await done(1); }
