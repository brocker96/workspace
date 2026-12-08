// Мини-фреймворк: маршруты, JSON, cookie, заголовки безопасности, раздача статики.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, message, code, data) { super(message); this.status = status; this.code = code; this.data = data; }
}
export const fail = (status, message, code, data) => { throw new HttpError(status, message, code, data); };

/** decodeURIComponent без исключения на кривой %-кодировке (иначе любой мусор в cookie или URL — 500) */
export const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
export function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) { const v = decode(p.slice(i + 1).trim()); if (v != null) out[p.slice(0, i).trim()] = v; } });
  return out;
}
export function clientIp(req) {
  if (config.trustProxy) { const f = req.headers['x-forwarded-for']; if (f) return String(f).split(',')[0].trim(); }
  return req.socket.remoteAddress || '';
}
export async function readJson(req, limit = 1 << 20) {
  if (!/application\/json/.test(req.headers['content-type'] || '')) return {};
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) fail(413, 'Слишком большой запрос'); chunks.push(c); }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail(400, 'Неверный JSON'); }
}

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "frame-ancestors 'self'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join('; ');
export function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN'); // окна рабочего стола — свои же страницы во фреймах; чужим сайтам нельзя
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (config.secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
export function json(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, headers));
  res.end(body);
}

/* ---------- маршрутизатор ---------- */
export function router() {
  const routes = [];
  const add = (method, pattern, handler, opts = {}) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler, opts, key: method + ' ' + pattern });
  };
  const match = (method, p) => {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(p);
      if (m) {
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decode(m[i + 1])]));
        if (Object.values(params).includes(null)) fail(400, 'Неверный адрес');
        return { route: r, params };
      }
    }
    return null;
  };
  return { get: (p, h, o) => add('GET', p, h, o), post: (p, h, o) => add('POST', p, h, o), put: (p, h, o) => add('PUT', p, h, o), del: (p, h, o) => add('DELETE', p, h, o), match };
}

/* ---------- статика ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const WEB = path.join(config.root, 'web');
export function serveStatic(req, res, urlPath, root = WEB) {
  let rel = decode(urlPath);
  if (rel == null || rel.includes('\0')) return false;
  rel = rel.replace(/\\/g, '/');
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) return false;
  let st;
  try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(file);
  const isIndex = rel === '/index.html' || rel === '/sw.js';
  res.writeHead(200, {
    'content-type': TYPES[ext] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': isIndex ? 'no-cache' : /[?&]v=/.test(req.url) || ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}
