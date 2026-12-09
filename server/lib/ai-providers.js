// ИИ: провайдеры. Anthropic — по своему Messages API, остальные (OpenAI, Gemini, OpenRouter, DeepSeek, Mistral,
// Ollama, любой совместимый) — по формату OpenAI Chat Completions. Всё через fetch, без SDK, со стримингом (SSE).
// История хранится в нейтральном виде и переводится в формат нужного провайдера на лету — поэтому модели можно
// менять посреди разговора, ничего не теряя.

export const PROVIDERS = {
  anthropic: { name: 'Claude (Anthropic)', kind: 'anthropic', base: 'https://api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys', suggest: 'claude-opus-5-5' },
  openai: { name: 'ChatGPT (OpenAI)', kind: 'openai', base: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Gemini (Google)', kind: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey' },
  deepseek: { name: 'DeepSeek', kind: 'openai', base: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys' },
  xai: { name: 'Grok (xAI)', kind: 'openai', base: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai' },
  moonshot: { name: 'Kimi (Moonshot)', kind: 'openai', base: 'https://api.moonshot.ai/v1', keyUrl: 'https://platform.moonshot.ai/console/api-keys', note: 'Для китайского аккаунта адрес — https://api.moonshot.cn/v1' },
  qwen: { name: 'Qwen (Alibaba)', kind: 'openai', base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', keyUrl: 'https://bailian.console.alibabacloud.com', note: 'Для Китая — https://dashscope.aliyuncs.com/compatible-mode/v1' },
  zhipu: { name: 'GLM (Zhipu / Z.ai)', kind: 'openai', base: 'https://api.z.ai/api/paas/v4', keyUrl: 'https://z.ai/manage-apikey/apikey-list', note: 'Для Китая — https://open.bigmodel.cn/api/paas/v4' },
  mistral: { name: 'Mistral', kind: 'openai', base: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys' },
  github: { name: 'GitHub Models (Copilot-модели)', kind: 'openai', base: 'https://models.github.ai/inference', keyUrl: 'https://github.com/settings/personal-access-tokens', note: 'Токен GitHub с правом models:read. У самого Microsoft Copilot публичного API нет — это его ближайшая замена' },
  openrouter: { name: 'OpenRouter (сотни моделей)', kind: 'openai', base: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  groq: { name: 'Groq', kind: 'openai', base: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys' },
  perplexity: { name: 'Perplexity', kind: 'openai', base: 'https://api.perplexity.ai', keyUrl: 'https://www.perplexity.ai/settings/api', noTools: true },
  cohere: { name: 'Cohere', kind: 'openai', base: 'https://api.cohere.ai/compatibility/v1', keyUrl: 'https://dashboard.cohere.com/api-keys' },
  together: { name: 'Together AI', kind: 'openai', base: 'https://api.together.xyz/v1', keyUrl: 'https://api.together.ai/settings/api-keys' },
  fireworks: { name: 'Fireworks', kind: 'openai', base: 'https://api.fireworks.ai/inference/v1', keyUrl: 'https://fireworks.ai/account/api-keys' },
  cerebras: { name: 'Cerebras', kind: 'openai', base: 'https://api.cerebras.ai/v1', keyUrl: 'https://cloud.cerebras.ai' },
  nvidia: { name: 'NVIDIA NIM', kind: 'openai', base: 'https://integrate.api.nvidia.com/v1', keyUrl: 'https://build.nvidia.com' },
  huggingface: { name: 'Hugging Face', kind: 'openai', base: 'https://router.huggingface.co/v1', keyUrl: 'https://huggingface.co/settings/tokens' },
  minimax: { name: 'MiniMax', kind: 'openai', base: 'https://api.minimax.io/v1', keyUrl: 'https://www.minimax.io/platform' },
  ollama: { name: 'Ollama (свой сервер)', kind: 'openai', base: 'http://127.0.0.1:11434/v1', noKey: true, local: true },
  lmstudio: { name: 'LM Studio (свой компьютер)', kind: 'openai', base: 'http://127.0.0.1:1234/v1', noKey: true, local: true },
  custom: { name: 'Любой OpenAI-совместимый', kind: 'openai', base: '', noKey: true, note: 'Свой адрес: Azure OpenAI, YandexGPT, GigaChat через прокси, vLLM и т. п.' },
};
const ANTHROPIC_VERSION = '2026-10-21';
// модели Claude, у которых при отказе классификатора есть серверный запасной вариант (fallbacks: "default")
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/;

class ProviderError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
const human = (status, body) => {
  let msg = '';
  // Gemini (OpenAI-совместимый адрес) отдаёт ошибку массивом: [{ error: { message } }]
  try { let j = JSON.parse(body); if (Array.isArray(j)) j = j[0] || {}; msg = (j.error && (j.error.message || j.error)) || j.message || ''; } catch { msg = body.slice(0, 300); }
  if (typeof msg !== 'string') msg = JSON.stringify(msg).slice(0, 300);
  if (status === 401 || status === 403) return 'Ключ не подходит (' + status + '): ' + msg;
  if (status === 429) return 'Лимит запросов или денег на счёте (429): ' + msg;
  if (status === 404) return 'Модель или адрес не найдены (404)' + (msg ? ': ' + msg : '') + '. Выбери обычную чат-модель — например, gemini-2.5-flash, gpt-5-mini или claude-sonnet-5-5';
  return 'Ошибка провайдера (' + status + '): ' + msg;
};

/** читать SSE построчно: onData(eventName, jsonOrString) */
async function readSSE(res, onData, signal) {
  const dec = new TextDecoder();
  let buf = '', ev = 'message';
  for await (const chunk of res.body) {
    if (signal && signal.aborted) break;
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (!line) { ev = 'message'; continue; }
      if (line.startsWith('event:')) { ev = line.slice(6).trim(); continue; }
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') return;
      let j; try { j = JSON.parse(d); } catch { continue; }
      onData(ev, j);
    }
  }
}

/* ---------- перевод нейтральной истории ---------- */
// сообщение: user {text}, assistant {text, tools:[{id,name,args}], raw?}, tool {results:[{id,name,ok,result}]}
const asText = (r) => (typeof r === 'string' ? r : JSON.stringify(r));
function toAnthropic(messages) {
  const out = [];
  for (const m of messages) {
    const c = m.content;
    if (m.role === 'user') out.push({ role: 'user', content: c.text || '…' });
    else if (m.role === 'assistant') {
      // ответ Claude отдаём как был (с блоками размышлений); чужие модели — текст и вызовы инструментов
      let blocks = c.raw && c.raw.length ? c.raw : [
        ...(c.text ? [{ type: 'text', text: c.text }] : []),
        ...(c.tools || []).map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: t.args || {} })),
      ];
      if (!blocks.length) blocks = [{ type: 'text', text: '…' }];
      out.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      out.push({ role: 'user', content: c.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: asText(r.result).slice(0, 60000), ...(r.ok ? {} : { is_error: true }) })) });
    }
  }
  // подряд идущие сообщения одной роли склеиваем (API ждёт чередования)
  const merged = [];
  for (const m of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) {
      const a = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
      const b = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
      last.content = m.role === 'user' ? [...a.filter((x) => x.type === 'tool_result'), ...b.filter((x) => x.type === 'tool_result'), ...a.filter((x) => x.type !== 'tool_result'), ...b.filter((x) => x.type !== 'tool_result')] : [...a, ...b];
    } else merged.push({ ...m });
  }
  // метка кеша на последнем сообщении: следующий шаг (после инструмента) читает переписку из кеша, а не заново
  const last = merged[merged.length - 1];
  if (last) {
    const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content.map((b) => ({ ...b }));
    const i = blocks.length - 1;
    if (!/thinking/.test(blocks[i].type)) { blocks[i].cache_control = { type: 'ephemeral' }; last.content = blocks; }
  }
  return merged;
}
// Gemini подписывает свои «мысли» перед вызовом инструмента (extra_content.google.thought_signature) и требует вернуть
// подпись на следующем шаге. У вызовов из старой истории или от другой модели подписи нет — ставим метку пропуска проверки.
const SKIP_SIG = { google: { thought_signature: 'skip_thought_signature_validator' } };
function toOpenAI(system, messages, gemini = false) {
  const out = system ? [{ role: 'system', content: system }] : [];
  for (const m of messages) {
    const c = m.content;
    if (m.role === 'user') out.push({ role: 'user', content: c.text || '…' });
    else if (m.role === 'assistant') {
      const list = c.tools || [], signed = list.some((t) => t.extra);
      const tc = list.map((t, i) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args || {}) },
        ...(gemini && t.extra ? { extra_content: t.extra } : gemini && !signed && i === 0 ? { extra_content: SKIP_SIG } : {}) }));
      out.push({ role: 'assistant', content: c.text || (tc.length ? null : '…'), ...(tc.length ? { tool_calls: tc } : {}) });
    } else if (m.role === 'tool') for (const r of c.results) out.push({ role: 'tool', tool_call_id: r.id, content: asText(r.result).slice(0, 60000) });
  }
  return out;
}

/* ---------- запрос со стримингом ---------- */
/**
 * p — { id, base, key }; req — { model, system, messages, tools: [{name, description, params}], effort, fallbacks }
 * on — { text(delta), tool(name) } ; возвращает { text, tools:[{id,name,args,bad?}], raw?, stop, usage:{in,out} }
 */
export async function stream(p, req, on = {}, signal) {
  const def = PROVIDERS[p.id] || PROVIDERS.custom;
  const base = (p.base || def.base || '').replace(/\/+$/, '');
  if (!base) throw new ProviderError('Не указан адрес API');
  return def.kind === 'anthropic' ? streamAnthropic(base, p, req, on, signal) : streamOpenAI(base, p, req, on, signal);
}

async function streamAnthropic(base, p, req, on, signal) {
  const useFallback = req.fallbacks !== false && FALLBACK_MODELS.test(req.model);
  const body = {
    model: req.model, max_tokens: 32000, stream: true,
    system: req.system ? [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] : undefined,
    messages: toAnthropic(req.messages),
    ...(req.tools && req.tools.length ? { tools: req.tools.map((t, i) => ({ name: t.name, description: t.description, input_schema: t.params, eager_input_streaming: true, ...(i === req.tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}) })) } : {}),
    ...(req.effort ? { output_config: { effort: req.effort } } : {}),
    ...(useFallback ? { fallbacks: 'default' } : {}),
  };
  const headers = { 'content-type': 'application/json', 'x-api-key': p.key || '', 'anthropic-version': ANTHROPIC_VERSION };
  if (useFallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  const res = await fetch(base + '/v1/messages', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw new ProviderError(human(res.status, await res.text()), res.status);
  const blocks = [], usage = { in: 0, out: 0 };
  let stop = null, err = null, text = '';
  await readSSE(res, (_ev, d) => {
    if (d.type === 'message_start' && d.message && d.message.usage) { usage.in += (d.message.usage.input_tokens || 0) + (d.message.usage.cache_read_input_tokens || 0) + (d.message.usage.cache_creation_input_tokens || 0); usage.cached = d.message.usage.cache_read_input_tokens || 0; }
    else if (d.type === 'content_block_start') {
      const b = { ...d.content_block };
      if (b.type === 'tool_use') { b._json = ''; if (on.tool) on.tool(b.name); }
      if (b.type === 'text') b.text = b.text || '';
      blocks[d.index] = b;
    } else if (d.type === 'content_block_delta') {
      const b = blocks[d.index]; if (!b) return;
      const x = d.delta;
      if (x.type === 'text_delta') { b.text += x.text; text += x.text; if (on.text) on.text(x.text); }
      else if (x.type === 'input_json_delta') b._json += x.partial_json;
      else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + x.thinking;
      else if (x.type === 'signature_delta') b.signature = (b.signature || '') + x.signature;
    } else if (d.type === 'message_delta') {
      if (d.delta && d.delta.stop_reason) stop = d.delta.stop_reason;
      if (d.usage) usage.out += d.usage.output_tokens || 0;
    } else if (d.type === 'error') err = (d.error && d.error.message) || 'ошибка потока';
  }, signal);
  if (err) throw new ProviderError('Ошибка провайдера: ' + err);
  const tools = [];
  const raw = blocks.filter(Boolean).map((b) => {
    if (b.type !== 'tool_use') return b;
    // ввод инструмента приходит кусками без проверки — разбираем сами и проверяем
    let args = null, bad = false;
    try { args = b._json ? JSON.parse(b._json) : (b.input || {}); } catch { bad = true; args = {}; }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) { bad = true; args = {}; }
    tools.push({ id: b.id, name: b.name, args, ...(bad ? { bad: true } : {}) });
    return { type: 'tool_use', id: b.id, name: b.name, input: args };
  });
  // обрезанный по лимиту ответ — инструменты не запускаем
  if (stop === 'max_tokens') tools.forEach((t) => { t.bad = true; });
  return { text, tools, raw, stop, usage };
}

async function streamOpenAI(base, p, req, on, signal) {
  const body = {
    model: req.model, stream: true, messages: toOpenAI(req.system, req.messages, p.id === 'gemini' || /generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com/.test(base)),
    ...(req.tools && req.tools.length && !(PROVIDERS[p.id] || {}).noTools ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.params } })) } : {}),
  };
  const headers = { 'content-type': 'application/json' };
  if (p.key) headers.authorization = 'Bearer ' + p.key;
  if (p.id === 'openrouter') { headers['x-title'] = 'Workspace'; }
  const res = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw new ProviderError(human(res.status, await res.text()), res.status);
  let text = '', stop = null;
  const calls = [], usage = { in: 0, out: 0 };
  await readSSE(res, (_ev, d) => {
    if (d.error) throw new ProviderError('Ошибка провайдера: ' + (d.error.message || JSON.stringify(d.error)));
    if (d.usage) { usage.in = d.usage.prompt_tokens || usage.in; usage.out = d.usage.completion_tokens || usage.out; }
    const ch = d.choices && d.choices[0];
    if (!ch) return;
    const x = ch.delta || {};
    if (x.content) { text += x.content; if (on.text) on.text(x.content); }
    for (const t of x.tool_calls || []) {
      const i = t.index ?? calls.length;
      const c = calls[i] || (calls[i] = { id: '', name: '', json: '' });
      if (t.id) c.id = t.id;
      if (t.extra_content && typeof t.extra_content === 'object' && !Array.isArray(t.extra_content) && JSON.stringify(t.extra_content).length < 64000) c.extra = t.extra_content;
      if (t.function && t.function.name) { c.name += t.function.name; if (on.tool) on.tool(c.name); }
      if (t.function && t.function.arguments) c.json += t.function.arguments;
    }
    if (ch.finish_reason) stop = ch.finish_reason;
  }, signal);
  const tools = calls.filter(Boolean).map((c, i) => {
    let args = {}, bad = false;
    try { args = c.json ? JSON.parse(c.json) : {}; } catch { bad = true; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) { args = {}; bad = true; }
    return { id: (c.id || 'call_' + Date.now().toString(36) + i).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64), name: c.name, args, ...(c.extra ? { extra: c.extra } : {}), ...(bad || stop === 'length' ? { bad: true } : {}) };
  });
  return { text, tools, stop: stop === 'tool_calls' ? 'tool_use' : stop === 'length' ? 'max_tokens' : stop, usage };
}

// модели, с которыми нельзя переписываться (картинки, звук, эмбеддинги, поиск по документам…) — в список не показываем
// (своё название по-прежнему можно вписать вручную)
const NOT_CHAT = /(^aqa$|embed|^text-embedding|tts|whisper|transcribe|dall-e|^gpt-image|imagen|^veo|lyria|moderation|native-audio|audio-preview|realtime|computer-use|deep-research|-image(-|$)|^omni-moderation|^babbage|^davinci|robotics)/i;
/** список моделей у провайдера — заодно проверка ключа */
export async function models(p, signal) {
  const def = PROVIDERS[p.id] || PROVIDERS.custom;
  const base = (p.base || def.base || '').replace(/\/+$/, '');
  if (!base) throw new ProviderError('Не указан адрес API');
  const anth = def.kind === 'anthropic';
  const headers = anth ? { 'x-api-key': p.key || '', 'anthropic-version': ANTHROPIC_VERSION } : p.key ? { authorization: 'Bearer ' + p.key } : {};
  const res = await fetch(base + (anth ? '/v1/models?limit=100' : '/models'), { headers, signal: signal || AbortSignal.timeout(15000) });
  if (!res.ok) throw new ProviderError(human(res.status, await res.text()), res.status);
  const j = await res.json();
  const list = (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter((id) => id && !NOT_CHAT.test(id));
  return [...new Set(list)].sort((a, b) => a.localeCompare(b)).slice(0, 500);
}
export { ProviderError };
