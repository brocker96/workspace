// API мониторинга: обзор, процессы, проверки, инциденты, правила.
import * as M from '../lib/monitor.js';
import * as sys from '../lib/system.js';
import { fail } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { telegramReady } from '../lib/telegram.js';
import { botState } from '../lib/bot.js';

const id = (ctx) => { const n = +ctx.params.id; if (!Number.isInteger(n) || n <= 0) fail(400, 'Неверный id'); return n; };
const exists = (n) => { const c = M.getCheck(n); if (!c) fail(404, 'Проверка не найдена'); return c; };

export function registerMonitor(r) {
  r.get('/api/monitor/status', () => M.statusSummary());
  r.get('/api/monitor/overview', (ctx) => M.overview(ctx.query.get('range') || '24h'));
  r.get('/api/monitor/processes', () => sys.processes(12));

  r.get('/api/monitor/checks', () => ({ checks: M.listChecks() }));
  r.post('/api/monitor/checks', (ctx) => {
    const c = M.createCheck(ctx.body);
    logEvent('check-created', { ip: ctx.ip, ua: ctx.ua, detail: c.name });
    return { check: c, hbUrl: c.kind === 'heartbeat' ? M.heartbeatUrl(c.target) : null };
  });
  r.put('/api/monitor/checks/:id', (ctx) => ({ check: M.updateCheck(id(ctx), ctx.body) }));
  r.del('/api/monitor/checks/:id', (ctx) => {
    const c = exists(id(ctx));
    M.deleteCheck(c.id);
    logEvent('check-deleted', { ip: ctx.ip, ua: ctx.ua, detail: c.name });
    return { ok: true };
  });
  r.post('/api/monitor/checks/:id/run', async (ctx) => { exists(id(ctx)); await M.runCheck(id(ctx)); return { ok: true }; });
  r.post('/api/monitor/checks/:id/mute', (ctx) => { exists(id(ctx)); return { until: M.mute('check:' + id(ctx), Math.max(0, Math.min(43200, +ctx.body.minutes || 0))) }; });
  r.get('/api/monitor/checks/:id/logs', async (ctx) => ({ logs: await M.serviceLogs(id(ctx), 80) }));
  r.post('/api/monitor/checks/:id/restart', async (ctx) => {
    const c = exists(id(ctx));
    await M.serviceRestart(c.id);
    logEvent('service-restart', { ip: ctx.ip, ua: ctx.ua, detail: c.target });
    return { ok: true };
  });

  r.get('/api/monitor/alerts', () => M.listAlerts(150));
  r.post('/api/monitor/mute', (ctx) => {
    const key = String(ctx.body.key || '');
    if (!/^(sys|ssh|check|ssl|svc):[\w:]+$/.test(key)) fail(400, 'Неверный ключ');
    return { until: M.mute(key, Math.max(0, Math.min(43200, +ctx.body.minutes || 0))) };
  });
  r.get('/api/monitor/mutes', () => ({ mutes: M.mutes() }));

  r.get('/api/monitor/settings', () => ({ settings: M.getMonitorSettings(), defaults: M.DEFAULTS, telegram: telegramReady(), bot: { running: botState.running, error: botState.lastError } }));
  r.put('/api/monitor/settings', (ctx) => {
    const s = M.setMonitorSettings(ctx.body.settings);
    logEvent('monitor-settings', { ip: ctx.ip, ua: ctx.ua });
    return { settings: s };
  });
  r.get('/api/monitor/summary', () => ({ html: M.buildSummary() }));
  r.post('/api/monitor/summary/send', async () => {
    if (!telegramReady()) fail(400, 'Сначала подключи бота: TELEGRAM_BOT_TOKEN в конфиге');
    const res = await M.sendSummary();
    if (!res.sent) fail(502, 'Не отправилось' + (res.errors && res.errors.length ? ': ' + res.errors.join('; ') : ' — добавь chat ID'));
    return res;
  });
}
