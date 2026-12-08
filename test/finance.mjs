// Тест финансов: конверты в разных валютах, пополнить/взять/переложить, нельзя уйти в минус, курсы (свой фейковый
// источник и запасной НБУ), итог в EUR/USD/RUB/KZT, цель с бюджетом, темпом и прогнозом, гость по правам, бот /fin.
// Запуск: node test/finance.mjs
process.removeAllListeners('warning');
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8824, FX = 8825, BASE = 'http://127.0.0.1:' + PORT;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-fin-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// фейковые курсы: open.er-api отдаёт единицы валюты за 1 гривну; «НБУ» — гривен за единицу
let fxDown = false, fxHits = 0;
const fx = http.createServer((req, res) => {
  fxHits++;
  if (req.url.startsWith('/er')) {
    if (fxDown) { res.writeHead(500); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ result: 'success', base_code: 'UAH', rates: { UAH: 1, EUR: 0.02, USD: 0.025, RUB: 2.2, KZT: 12.5 } }));
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify([{ cc: 'EUR', rate: 50 }, { cc: 'USD', rate: 40 }, { cc: 'KZT', rate: 0.08 }]));
}).listen(FX);
let log = '';
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server/index.js')], {
  env: { ...process.env, WS_DATA_DIR: DATA, WS_PORT: String(PORT), WS_CONFIG: '/nonexistent', TELEGRAM_BOT_TOKEN: '', WS_RUNNER_SOCKET: '',
    WS_FX_URL: 'http://127.0.0.1:' + FX + '/er', WS_FX_NBU_URL: 'http://127.0.0.1:' + FX + '/nbu' },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
async function done(c) { srv.kill(); fx.close(); await sleep(800); fs.rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }); if (c) console.error(log.slice(-2000)); process.exit(c); }
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
for (let i = 0; i < 80 && !/слушает http/.test(log); i++) await sleep(100);
const { hotp } = await import(path.join(ROOT, 'server/lib/auth.js'));
const code = (s) => hotp(s, Math.floor(Date.now() / 30000));
function client() {
  const c = { cookie: '' };
  c.api = async (method, p, body) => {
    const r = await fetch(BASE + '/api/' + p, { method, headers: { 'x-ws': '1', 'content-type': 'application/json', cookie: c.cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) c.cookie = sc.split(';')[0];
    let j; try { j = await r.json(); } catch { j = {}; } j._status = r.status; return j;
  };
  return c;
}
const own = client();
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

try {
  const st = await own.api('POST', 'setup/start', { token: fs.readFileSync(path.join(DATA, 'setup-token'), 'utf8').trim(), username: 'owner', password: 'correct horse battery' });
  await own.api('POST', 'setup/finish', { ticket: st.ticket, code: code(st.secret) });

  let o = await own.api('POST', 'finance/rates');
  ok(o.rates.rates.EUR === 0.02 && o.rates.rates.KZT === 12.5 && o.rates.source === 'open.er-api.com', 'курсы с основного источника');
  ok(o.envelopes.length === 0 && o.total === 0 && o.goal.name === 'Переезд в Казахстан', 'пусто, цель по умолчанию — переезд');

  // конверты
  let r = await own.api('POST', 'finance/envelopes', { name: 'Казахстан', start: '10 000' });
  const kz = r.envelope;
  ok(kz.balance === 1000000 && kz.currency === 'UAH' && kz.inGoal, 'конверт с начальной суммой (10 000 ₴), в цели');
  const eur = (await own.api('POST', 'finance/envelopes', { name: 'Евро', currency: 'EUR', start: 100 })).envelope;
  ok(eur.uah === 500000, 'конверт в евро: 100 € = 5 000 ₴ по курсу');
  const fun = (await own.api('POST', 'finance/envelopes', { name: 'На жизнь', inGoal: false })).envelope;
  ok((await own.api('POST', 'finance/envelopes', { name: '' }))._status === 400 && (await own.api('POST', 'finance/envelopes', { name: 'x', currency: 'BTC' }))._status === 400, 'без имени и с чужой валютой — нельзя');

  // операции
  r = await own.api('POST', 'finance/ops', { env: kz.id, amount: '2500,50', note: 'зарплата' });
  ok(r.envelope.balance === 1250050, 'положил 2 500,50 ₴ (запятая понимается)');
  r = await own.api('POST', 'finance/ops', { env: kz.id, amount: 500, kind: 'out', note: 'билеты' });
  ok(r.envelope.balance === 1200050 && r.op.amount === -50000, 'взял 500 ₴');
  r = await own.api('POST', 'finance/ops', { env: fun.id, amount: 1, kind: 'out' });
  ok(r._status === 400 && /столько нет/.test(r.error), 'взять больше, чем есть, — нельзя');
  ok((await own.api('POST', 'finance/ops', { env: kz.id, amount: 0 }))._status === 400 && (await own.api('POST', 'finance/ops', { env: kz.id, amount: 'abc' }))._status === 400, 'ноль и не число — нельзя');
  ok((await own.api('POST', 'finance/ops', { env: kz.id, amount: 1, day: day(5) }))._status === 400, 'дата из будущего — нельзя');
  await own.api('POST', 'finance/ops', { env: kz.id, amount: 3000, day: day(-40), note: 'прошлый месяц' });

  // переложить: та же валюта и обмен
  r = await own.api('POST', 'finance/move', { from: kz.id, to: fun.id, amount: 1000 });
  ok(r.ok, 'переложил 1 000 ₴ в «На жизнь»');
  r = await own.api('POST', 'finance/move', { from: kz.id, to: eur.id, amount: 1000, got: 19.5 });
  o = await own.api('GET', 'finance');
  const E = (id) => o.envelopes.find((e) => e.id === id);
  ok(E(eur.id).balance === 11950 && E(kz.id).balance === 1300050, 'обмен: 1 000 ₴ → 19,50 € (сколько реально дали)');
  ok((await own.api('POST', 'finance/move', { from: kz.id, to: kz.id, amount: 1 }))._status === 400, 'в тот же конверт — нельзя');

  // итог в других валютах
  const total = E(kz.id).uah + E(eur.id).uah + E(fun.id).uah;
  ok(o.total === total && o.inAll.EUR === Math.round(total * 0.02) && o.inAll.KZT === Math.round(total * 12.5) && o.inAll.RUB === Math.round(total * 2.2), 'всего в ₴ и в €, $, ₽, ₸');
  ok(o.month.in > 0 && o.month.out === 50000, 'месяц: пополнения и траты (перекладывания не считаются)');
  ok(o.history.length === 12 && o.history[11].total === o.total, 'график за 12 месяцев, последний = сейчас');

  // история и удаление
  r = await own.api('GET', 'finance/ops?env=' + kz.id);
  ok(r.ops.length >= 5 && r.ops.every((x) => x.env === kz.id) && r.ops.some((x) => x.start), 'история конверта, начальный остаток помечен');
  const mv = (await own.api('GET', 'finance/ops?env=' + fun.id)).ops.find((x) => x.pair);
  ok((await own.api('DELETE', 'finance/ops/' + mv.id)).ok, 'удалил перекладывание…');
  o = await own.api('GET', 'finance');
  ok(E(fun.id).balance === 0 && E(kz.id).balance === 1400050, '…обе половины ушли, деньги вернулись');
  await own.api('POST', 'finance/move', { from: kz.id, to: fun.id, amount: 300 });
  await own.api('POST', 'finance/ops', { env: fun.id, amount: 300, kind: 'out' });
  const inc = (await own.api('GET', 'finance/ops?env=' + fun.id)).ops.find((x) => x.amount > 0);
  ok((await own.api('DELETE', 'finance/ops/' + inc.id))._status === 409, 'нельзя удалить пополнение, из которого уже потратил');
  ok((await own.api('DELETE', 'finance/envelopes/' + kz.id))._status === 409, 'нельзя удалить конверт с деньгами');
  ok((await own.api('PUT', 'finance/envelopes/' + kz.id, { currency: 'EUR' }))._status === 409, 'валюту конверта с историей не меняем');
  r = await own.api('PUT', 'finance/envelopes/' + fun.id, { archived: true, color: 'gold', name: 'Жизнь' });
  ok(r.envelope.archived && r.envelope.color === 'gold' && r.envelope.name === 'Жизнь', 'архив, цвет, имя');

  // цель
  o = await own.api('PUT', 'finance/goal', { budget: [{ name: 'Билеты', amount: 8000 }, { name: 'Жильё: первый месяц + залог', amount: 500, currency: 'USD' }, { name: 'Подушка', amount: 60000 }] });
  ok(o.goal.budgetUah === 800000 + 2000000 + 6000000 && o.goal.target === o.goal.budgetUah && !o.goal.manual, 'цель = сумма бюджета (доллары по курсу)');
  ok(o.goal.saved === E(kz.id).uah + E(eur.id).uah, 'накоплено в цели — только конверты цели');
  ok(o.goal.perMonth > 0 && o.goal.eta && o.goal.eta > day(0), 'темп в месяц и прогноз даты');
  o = await own.api('PUT', 'finance/goal', { target: 100000, date: day(365) });
  ok(o.goal.target === 10000000 && o.goal.manual && o.goal.needPerMonth > 0, 'своя сумма цели и «сколько откладывать в месяц, чтобы успеть»');
  ok((await own.api('PUT', 'finance/goal', { date: '31.12.2027' }))._status === 400, 'кривая дата — нельзя');

  // запасной источник курсов
  fxDown = true;
  o = await own.api('POST', 'finance/rates');
  ok(o.rates.source === 'НБУ' && o.rates.rates.EUR === 0.02 && o.rates.rates.RUB === 2.2, 'основной упал — курсы НБУ, рубль остался прежним');

  // гость
  const gr = await own.api('POST', 'guests', { username: 'helper', perms: { finance: ['view'] } });
  const g = client();
  const s1 = await g.api('POST', 'invite/start', { token: gr.link.split('/i/')[1], password: 'helper strong password' });
  await g.api('POST', 'invite/finish', { ticket: s1.ticket, code: code(s1.secret) });
  ok((await g.api('GET', 'finance'))._status === 200, 'гость с правом «смотреть» видит финансы');
  ok((await g.api('POST', 'finance/ops', { env: kz.id, amount: 1 }))._status === 403 && (await g.api('PUT', 'finance/goal', { target: 1 }))._status === 403, 'но не меняет');
  await own.api('PUT', 'guests/' + gr.guest.id, { perms: {} });
  ok((await g.api('GET', 'finance'))._status === 403, 'без права — закрыто');

  // бот: «/fin +500 конверт заметка» — разбор в отдельном процессе на той же базе
  const quick = (args) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
      "const F = await import(process.argv[1]); try { const r = F.quickOp(process.argv[2]); console.log(JSON.stringify({ env: r.envelope.name, amount: r.op.amount, note: r.op.note, text: F.summaryText() })); } catch (e) { console.log(JSON.stringify({ error: e.message })); }",
      path.join(ROOT, 'server/lib/finance.js'), args], { env: { ...process.env, WS_DATA_DIR: DATA, WS_CONFIG: '/nonexistent', WS_FX_URL: 'http://127.0.0.1:' + FX + '/er' } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => { try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { resolve({ error: out }); } });
  });
  let q = await quick('+1 500 Евро на обмен');
  ok(q.env === 'Евро' && q.amount === 150000 && q.note === 'на обмен', '/fin +1 500 Евро на обмен → конверт по названию, заметка');
  q = await quick('-200 каз такси');
  ok(q.env === 'Казахстан' && q.amount === -20000 && q.note === 'такси', '/fin -200 каз такси → по началу названия');
  q = await quick('+300');
  ok(q.env === 'Казахстан' && q.amount === 30000, '/fin +300 → первый конверт цели');
  ok(/Накоплено/.test(q.text) && /Переезд в Казахстан/.test(q.text) && /₸/.test(q.text), '/fin без суммы — сводка с целью и тенге');
  ok((await quick('много'))?.error, 'непонятная команда — подсказка формата');
  ok(fxHits > 0, 'курсы ходили только в фейковый источник');
  console.log('ВСЁ ПРОШЛО');
  await done(0);
} catch (e) { console.error(e.message); await done(1); }
