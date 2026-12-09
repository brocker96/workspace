// Настройки из окружения и файла конфигурации (KEY=VALUE).
// Порядок: переменные окружения > файл WS_CONFIG (по умолчанию /etc/workspace/config.env, затем ./config.env).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseEnvFile(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[line.slice(0, i).trim()] = v;
  }
  return out;
}

const candidates = [process.env.WS_CONFIG, '/etc/workspace/config.env', path.join(ROOT, 'config.env')].filter(Boolean);
let fileVars = {}, configFile = null;
for (const f of candidates) { const v = parseEnvFile(f); if (v) { fileVars = v; configFile = f; break; } }
const get = (k, d) => (process.env[k] != null && process.env[k] !== '' ? process.env[k] : fileVars[k] != null && fileVars[k] !== '' ? fileVars[k] : d);
const bool = (v) => /^(1|true|yes|on)$/i.test(String(v));

const domain = get('WS_DOMAIN', '');
export const config = {
  root: ROOT,
  configFile,
  version: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
  host: get('WS_HOST', '127.0.0.1'),
  port: +get('WS_PORT', 8787),
  domain,
  dataDir: path.resolve(get('WS_DATA_DIR', path.join(ROOT, 'data'))),
  // за Caddy по HTTPS — cookie только по защищённому каналу
  secureCookies: bool(get('WS_SECURE_COOKIES', domain ? 'true' : 'false')),
  // сколько живёт сессия без активности и максимум
  sessionIdleDays: +get('WS_SESSION_IDLE_DAYS', 7),
  sessionMaxDays: +get('WS_SESSION_MAX_DAYS', 30),
  telegramToken: get('TELEGRAM_BOT_TOKEN', ''),
  // адрес Bot API (для своего локального Bot API сервера или тестов)
  telegramApi: get('TELEGRAM_API', 'https://api.telegram.org').replace(/\/+$/, ''),
  // домен за прокси Cloudflare (оранжевое облако): VPN тогда подключается к IP сервера, а не к домену
  cloudflare: bool(get('WS_CLOUDFLARE', 'false')),
  trustProxy: bool(get('WS_TRUST_PROXY', domain ? 'true' : 'false')),
  dev: bool(get('WS_DEV', 'false')),
  // служба запуска кода (workspace-runner); пусто — раннер запускается дочерним процессом (разработка)
  runnerSocket: get('WS_RUNNER_SOCKET', ''),
  // языковой сервер Java (Eclipse JDT LS)
  jdtlsDir: get('WS_JDTLS_DIR', '/opt/workspace-tools/jdtls'),
  // VPN (Xray): systemd — служба workspace-xray (ставит install.sh), child — дочерний процесс (разработка и тесты)
  // почта (этап 7): имя сервера почты из install.sh --mail; WS_MAIL_SYNC — команда синхронизации для тестов и разработки
  // (по умолчанию Workspace только пишет mail.json, а root-служба workspace-mail переносит его в Postfix и Dovecot)
  mailHost: get('WS_MAIL_HOST', ''),
  mailSync: get('WS_MAIL_SYNC', ''),
  mailIp: get('WS_MAIL_IP', ''),
  imapHost: get('WS_IMAP_HOST', '127.0.0.1'),
  dnsServers: get('WS_DNS_SERVERS', ''),
  mailSmtp: get('WS_MAIL_SMTP', '127.0.0.1:25'),
  // контроллер Rspamd: обучение спам-фильтра кнопками «Спам / Не спам» (с 127.0.0.1 пароль не нужен)
  mailRspamd: get('WS_MAIL_RSPAMD', 'http://127.0.0.1:11334'),
  mailPollMs: +get('WS_MAIL_POLL_MS', 20000),
  pushAnyHost: get('WS_PUSH_ANY_HOST', '') === '1', // только для тестов: пуш на свой фейковый сервер
  xrayMode: get('WS_XRAY', 'systemd'),
  xrayBin: get('WS_XRAY_BIN', '/usr/local/bin/xray'),
  xrayApiPort: +get('WS_XRAY_API_PORT', 10085),
  // только для тестов: пустить через VPN к этим портам 127.0.0.1 (по умолчанию Xray закрывает адреса самого сервера)
  xrayAllowLocal: get('WS_XRAY_ALLOW_LOCAL', ''),
  vpnTickMs: +get('WS_VPN_TICK_MS', 60000),
  // шлюз (доступ к панели только через пропуск): WS_GATE_OFF=true — аварийно выключить, если сам себя запер;
  // WS_WG_SYNC — команда синхронизации WireGuard для тестов и разработки (на сервере это root-служба workspace-wg);
  // WS_PANEL_TARGET — куда Xray отправляет VPN-ключи с доступом к панели (Caddy на этом же сервере)
  gateOff: bool(get('WS_GATE_OFF', 'false')),
  wgSync: get('WS_WG_SYNC', ''),
  gateTickMs: +get('WS_GATE_TICK_MS', 60000),
  panelTarget: get('WS_PANEL_TARGET', '127.0.0.1:443'),
  // рабочий стол: установка программ через apt — root-служба workspace-apt; WS_APT_SYNC — команда для тестов и разработки
  aptSync: get('WS_APT_SYNC', ''),
  aptCache: get('WS_APT_CACHE', 'apt-cache'),
  flathubApi: get('WS_FLATHUB_API', 'https://flathub.org/api/v2'),
  flatpak: get('WS_FLATPAK', 'flatpak'),
  novncDir: get('WS_NOVNC_DIR', '/usr/share/novnc'), // noVNC рисует графические программы в окне
  appDirs: get('WS_APP_DIRS', '/usr/share/applications:/usr/local/share/applications:/var/lib/flatpak/exports/share/applications'),
  // где на VPN-узлах лежит агент Workspace (deploy/vpn-node.sh)
  vpnNodeAgent: get('WS_VPN_NODE_AGENT', '/usr/local/sbin/workspace-vpn-node'),
};
fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
