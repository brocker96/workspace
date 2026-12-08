// SQLite из коробки Node (node:sqlite) — без нативных зависимостей.
import path from 'node:path';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

const file = path.join(config.dataDir, 'workspace.sqlite');
export const db = new DatabaseSync(file);
try { fs.chmodSync(file, 0o600); } catch { /* не страшно */ }
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     username TEXT NOT NULL UNIQUE COLLATE NOCASE,
     pass TEXT NOT NULL,
     totp_secret TEXT,
     totp_last INTEGER DEFAULT 0,
     recovery TEXT DEFAULT '[]',
     created INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created INTEGER NOT NULL,
     seen INTEGER NOT NULL,
     expires INTEGER NOT NULL,
     ip TEXT, ua TEXT
   );
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     ts INTEGER NOT NULL,
     kind TEXT NOT NULL,
     ok INTEGER NOT NULL DEFAULT 1,
     ip TEXT, ua TEXT, detail TEXT
   );
   CREATE INDEX events_ts ON events(ts);
   CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);`,
  // этап 2 — мониторинг
  `CREATE TABLE metrics (
     ts INTEGER PRIMARY KEY,           -- начало минуты, мс
     cpu REAL, mem REAL, swap REAL, load REAL,
     disk_used INTEGER, disk_total INTEGER,
     rx REAL, tx REAL                  -- байт/с, среднее за минуту
   );
   CREATE TABLE checks (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL,               -- http | tcp | service | heartbeat
     name TEXT NOT NULL,
     target TEXT NOT NULL,             -- URL, host:port, имя юнита или токен heartbeat
     cfg TEXT NOT NULL DEFAULT '{}',
     interval INTEGER NOT NULL DEFAULT 60,
     enabled INTEGER NOT NULL DEFAULT 1,
     muted_until INTEGER NOT NULL DEFAULT 0,
     state TEXT NOT NULL DEFAULT 'pending',   -- pending | up | down
     since INTEGER,
     fails INTEGER NOT NULL DEFAULT 0,
     last_ts INTEGER, last_ms INTEGER, last_error TEXT,
     next_ts INTEGER NOT NULL DEFAULT 0,
     ssl_expires INTEGER, ssl_ts INTEGER,
     meta TEXT NOT NULL DEFAULT '{}',
     created INTEGER NOT NULL
   );
   CREATE TABLE check_results (
     check_id INTEGER NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
     ts INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER
   );
   CREATE INDEX check_results_i ON check_results(check_id, ts);
   CREATE TABLE alerts (
     id INTEGER PRIMARY KEY,
     key TEXT NOT NULL,                -- check:5, sys:cpu, ssl:5, ssh:brute…
     level TEXT NOT NULL,              -- crit | warn | info
     title TEXT NOT NULL,
     text TEXT,
     check_id INTEGER,
     ts INTEGER NOT NULL,
     resolved INTEGER                  -- NULL — открыт
   );
   CREATE INDEX alerts_ts ON alerts(ts);
   CREATE INDEX alerts_open ON alerts(key, resolved);`,
  // #2 — этап 3: хранилище паролей. Сервер хранит только шифротекст.
  `CREATE TABLE vault_items (
     id TEXT PRIMARY KEY,
     data TEXT NOT NULL,               -- {"iv","ct"} — AES-GCM, ключ знает только браузер
     rev INTEGER NOT NULL DEFAULT 1,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     deleted INTEGER                   -- NULL — не в корзине
   );`,
  // #3 — этап 4: файлы — корзина и ссылки для скачивания
  `CREATE TABLE file_trash (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, orig TEXT NOT NULL, dir INTEGER NOT NULL, size INTEGER, ts INTEGER NOT NULL
   );
   CREATE TABLE file_shares (
     token TEXT PRIMARY KEY, path TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER, max INTEGER, count INTEGER NOT NULL DEFAULT 0, last INTEGER
   );`,
  // #4 — этап 4: SFTP-серверы (без паролей и ключей: их присылает браузер из хранилища при подключении)
  `CREATE TABLE sftp_hosts (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL DEFAULT 22, user TEXT NOT NULL,
     root TEXT NOT NULL DEFAULT '', vault TEXT, hostkey TEXT, created INTEGER NOT NULL, used INTEGER
   );`,
  // #5 — этап 5.4: серверы (игровые и любые свои программы). want — должен ли работать сейчас (сторож поднимает)
  `CREATE TABLE servers (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     kind TEXT NOT NULL,               -- paper | velocity | jar | python | node | custom
     dir TEXT NOT NULL,                -- папка в хранилище файлов
     cfg TEXT NOT NULL DEFAULT '{}',
     ports TEXT NOT NULL DEFAULT '[]', -- [{port, proto, name, open}]
     autostart INTEGER NOT NULL DEFAULT 0,
     restart INTEGER NOT NULL DEFAULT 1,
     want INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL
   );`,
  // #6 — этап 5.4c: гости. role: owner | guest; invite — sha256 ключа приглашения; access — права гостя на серверы
  `ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'owner';
   ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE users ADD COLUMN note TEXT NOT NULL DEFAULT '';
   ALTER TABLE users ADD COLUMN invite TEXT;
   ALTER TABLE users ADD COLUMN invite_exp INTEGER;
   CREATE TABLE server_access (
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
     perms TEXT NOT NULL DEFAULT '[]',  -- console | power | files | db
     PRIMARY KEY (user_id, server_id)
   );`,
  // #7 — этап 6: VPN. Устройство = свой ключ (uuid) и своя ссылка-подписка (token); трафик копится из статистики Xray
  `CREATE TABLE vpn_devices (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     platform TEXT NOT NULL DEFAULT '',  -- ios | android | windows | linux | macos
     uuid TEXT NOT NULL UNIQUE,
     token TEXT NOT NULL UNIQUE,
     disabled INTEGER NOT NULL DEFAULT 0,
     limit_bytes INTEGER NOT NULL DEFAULT 0,
     expires INTEGER,
     up INTEGER NOT NULL DEFAULT 0,
     down INTEGER NOT NULL DEFAULT 0,
     seen INTEGER,
     fetched INTEGER,                    -- когда клиент последний раз обновил подписку
     created INTEGER NOT NULL
   );`,
  // #8 — этап 6d: VPN-узлы — свои серверы как дополнительные точки выхода (Workspace управляет ими по SSH).
  // nodes у устройства: JSON-список узлов, где оно может подключаться (0 — этот сервер), NULL — везде
  `CREATE TABLE vpn_nodes (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     host TEXT NOT NULL,
     ssh_port INTEGER NOT NULL DEFAULT 22,
     ssh_user TEXT NOT NULL DEFAULT 'root',
     hostkey TEXT,                       -- отпечаток SSH-ключа узла (запоминается при добавлении)
     port INTEGER NOT NULL DEFAULT 8443,
     sni TEXT NOT NULL,
     target TEXT NOT NULL DEFAULT '',    -- куда отвечать чужим (пусто — sni:443)
     private_key TEXT NOT NULL,
     public_key TEXT NOT NULL,
     short_id TEXT NOT NULL,
     enabled INTEGER NOT NULL DEFAULT 1,
     state TEXT NOT NULL DEFAULT 'new',  -- new | installing | ready | error
     error TEXT,
     version TEXT,
     up INTEGER NOT NULL DEFAULT 0,
     down INTEGER NOT NULL DEFAULT 0,
     health TEXT,                        -- последняя сводка: нагрузка, память, аптайм
     seen INTEGER,                       -- последний удачный опрос
     created INTEGER NOT NULL
   );
   ALTER TABLE vpn_devices ADD COLUMN nodes TEXT;`,
  // #9 — этап 6b: история трафика по часам (устройство × сервер), лимиты за месяц, гостям — свой VPN.
  // used — трафик в счёт лимита (за месяц или с последнего сброса), used_month — к какому месяцу он относится (ГГГГ-ММ);
  // cut — ключ убран из Xray из-за лимита или срока (вернётся сам, когда снова можно)
  `CREATE TABLE vpn_traffic (
     device_id INTEGER NOT NULL REFERENCES vpn_devices(id) ON DELETE CASCADE,
     node_id INTEGER NOT NULL DEFAULT 0,
     ts INTEGER NOT NULL,                -- начало часа, мс
     up INTEGER NOT NULL DEFAULT 0,
     down INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (device_id, node_id, ts)
   );
   CREATE INDEX vpn_traffic_ts ON vpn_traffic(ts);
   ALTER TABLE vpn_devices ADD COLUMN limit_period TEXT NOT NULL DEFAULT 'month';
   ALTER TABLE vpn_devices ADD COLUMN used INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE vpn_devices ADD COLUMN used_month TEXT;
   ALTER TABLE vpn_devices ADD COLUMN cut INTEGER NOT NULL DEFAULT 0;
   UPDATE vpn_devices SET used = up + down;
   ALTER TABLE users ADD COLUMN vpn_max INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE users ADD COLUMN vpn_limit INTEGER NOT NULL DEFAULT 0;`,
  // #10 — этап 7a: почта. Пароли ящиков — только хеши SCRAM-SHA-256 (их проверяет Dovecot);
  // пересылка: local '' — «всё остальное» на домене, targets — JSON-список адресов
  `CREATE TABLE mail_domains (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL UNIQUE,
     created INTEGER NOT NULL
   );
   CREATE TABLE mailboxes (
     id INTEGER PRIMARY KEY,
     domain_id INTEGER NOT NULL REFERENCES mail_domains(id) ON DELETE CASCADE,
     local TEXT NOT NULL,
     name TEXT NOT NULL DEFAULT '',      -- имя отправителя в письмах
     hash TEXT NOT NULL,
     quota_mb INTEGER NOT NULL DEFAULT 0,
     active INTEGER NOT NULL DEFAULT 1,
     user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created INTEGER NOT NULL,
     UNIQUE (domain_id, local)
   );
   CREATE TABLE mail_aliases (
     id INTEGER PRIMARY KEY,
     domain_id INTEGER NOT NULL REFERENCES mail_domains(id) ON DELETE CASCADE,
     local TEXT NOT NULL,
     targets TEXT NOT NULL,
     created INTEGER NOT NULL,
     UNIQUE (domain_id, local)
   );`,
  // 11 — заметки: markdown, папки, теги из текста, связи [[…]], ежедневные, шифрование ключом хранилища, версии
  `CREATE TABLE notes (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL,
     key TEXT NOT NULL,                  -- название в нижнем регистре: по нему находятся ссылки [[…]]
     body TEXT NOT NULL DEFAULT '',      -- у зашифрованной — JSON {iv, ct}, сервер текста не видит
     folder TEXT NOT NULL DEFAULT '',
     tags TEXT NOT NULL DEFAULT '[]',
     pinned INTEGER NOT NULL DEFAULT 0,
     day TEXT,                           -- YYYY-MM-DD у ежедневной заметки
     enc INTEGER NOT NULL DEFAULT 0,
     rev INTEGER NOT NULL DEFAULT 1,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     deleted INTEGER
   );
   CREATE INDEX notes_key ON notes(key);
   CREATE INDEX notes_folder ON notes(folder);
   CREATE TABLE note_links (
     src INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
     key TEXT NOT NULL,
     PRIMARY KEY (src, key)
   );
   CREATE INDEX note_links_key ON note_links(key);
   CREATE TABLE note_versions (
     id INTEGER PRIMARY KEY,
     note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     enc INTEGER NOT NULL DEFAULT 0,
     ts INTEGER NOT NULL
   );
   CREATE INDEX note_versions_note ON note_versions(note_id, ts);
   CREATE VIRTUAL TABLE notes_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2');`,
  // 12 — задачи: проекты, канбан, сроки, повторы, напоминания в Telegram; links — ключи заметок [[…]] из описания
  `CREATE TABLE task_projects (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     color TEXT NOT NULL DEFAULT '',
     sort REAL NOT NULL DEFAULT 0,
     archived INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL
   );
   CREATE TABLE tasks (
     id INTEGER PRIMARY KEY,
     project_id INTEGER REFERENCES task_projects(id) ON DELETE SET NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'todo',   -- todo | doing | done
     priority INTEGER NOT NULL DEFAULT 0,   -- 0 нет, 1 низкий, 2 средний, 3 высокий
     due TEXT,                              -- YYYY-MM-DD
     at TEXT,                               -- ЧЧ:ММ
     repeat TEXT,                           -- daily | weekdays | weekly | monthly | yearly
     notify INTEGER NOT NULL DEFAULT 1,
     remind INTEGER,                        -- когда напомнить (мс)
     reminded INTEGER NOT NULL DEFAULT 0,
     tags TEXT NOT NULL DEFAULT '[]',
     links TEXT NOT NULL DEFAULT '[]',
     checklist TEXT NOT NULL DEFAULT '[]',
     sort REAL NOT NULL DEFAULT 0,
     done_count INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL,
     done_at INTEGER
   );
   CREATE INDEX tasks_status ON tasks(status, due);
   CREATE INDEX tasks_remind ON tasks(remind) WHERE remind IS NOT NULL;`,
  // 13 — учёба: тесты и колоды (формат Quizer), карточки с интервальным повторением (SM-2) — из колод, из заметок
  // (строки «лицо :: оборот») и из ошибок в тестах; src — откуда карточка: i<id> или n<id>
  `CREATE TABLE learn_items (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL,                  -- test | cards
     title TEXT NOT NULL,
     subject TEXT NOT NULL DEFAULT 'Разное',
     description TEXT NOT NULL DEFAULT '',
     lang TEXT NOT NULL DEFAULT '',
     reverse INTEGER NOT NULL DEFAULT 0,
     time_limit INTEGER,
     data TEXT NOT NULL DEFAULT '{}',     -- у теста — {questions}
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE TABLE learn_cards (
     id INTEGER PRIMARY KEY,
     src TEXT NOT NULL,
     kind TEXT NOT NULL,                  -- deck | note | mistake
     item_id INTEGER REFERENCES learn_items(id) ON DELETE CASCADE,
     note_id INTEGER REFERENCES notes(id) ON DELETE CASCADE,
     key TEXT NOT NULL,
     front TEXT NOT NULL,
     back TEXT NOT NULL,
     example TEXT NOT NULL DEFAULT '',
     hint TEXT NOT NULL DEFAULT '',
     sort INTEGER NOT NULL DEFAULT 0,
     state TEXT,                          -- SM-2: {i, e, r, l, f, t}
     due INTEGER,
     created INTEGER NOT NULL,
     UNIQUE (src, key)
   );
   CREATE INDEX learn_cards_due ON learn_cards(due);
   CREATE TABLE learn_attempts (
     id INTEGER PRIMARY KEY,
     item_id INTEGER NOT NULL REFERENCES learn_items(id) ON DELETE CASCADE,
     mode TEXT NOT NULL,                  -- practice | exam | mistakes
     score REAL NOT NULL,
     total INTEGER NOT NULL,
     correct INTEGER NOT NULL,
     answers TEXT NOT NULL,
     xp INTEGER NOT NULL DEFAULT 0,
     seconds INTEGER NOT NULL DEFAULT 0,
     finished INTEGER NOT NULL
   );
   CREATE INDEX learn_attempts_item ON learn_attempts(item_id, finished);
   CREATE TABLE learn_days (
     day TEXT PRIMARY KEY,
     reviews INTEGER NOT NULL DEFAULT 0,
     xp INTEGER NOT NULL DEFAULT 0
   );`,
  // 14 — ИИ: чаты (история общая для всех моделей), сообщения в нейтральном виде; pending — действия, ждущие «Разрешить»
  `CREATE TABLE ai_chats (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL DEFAULT '',
     module TEXT NOT NULL DEFAULT '',
     provider TEXT NOT NULL DEFAULT '',
     model TEXT NOT NULL DEFAULT '',
     pinned INTEGER NOT NULL DEFAULT 0,
     pending TEXT,
     tokens_in INTEGER NOT NULL DEFAULT 0,
     tokens_out INTEGER NOT NULL DEFAULT 0,
     memory TEXT NOT NULL DEFAULT '',     -- сводка ранней части разговора (пишет сам ИИ); сами сообщения не удаляются
     memory_upto INTEGER NOT NULL DEFAULT 0, -- сообщения с id < этого модели уходят только сводкой
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE TABLE ai_memory (               -- долгая память ИИ: факты о владельце и его делах, видны всем моделям и чатам
     id INTEGER PRIMARY KEY,
     text TEXT NOT NULL,
     chat_id INTEGER,
     created INTEGER NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE TABLE ai_messages (
     id INTEGER PRIMARY KEY,
     chat_id INTEGER NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
     role TEXT NOT NULL,
     content TEXT NOT NULL,
     provider TEXT NOT NULL DEFAULT '',
     model TEXT NOT NULL DEFAULT '',
     created INTEGER NOT NULL
   );
   CREATE INDEX ai_messages_chat ON ai_messages(chat_id, id);
   CREATE INDEX ai_chats_updated ON ai_chats(updated);`,
  // 15 — доступ к панели: пропуска WireGuard (приватный ключ показывается один раз и не хранится),
  // VPN-ключи с правом заходить в панель, гостю — выдать пропуск, когда он примет приглашение
  `CREATE TABLE gate_peers (
     id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     pubkey TEXT NOT NULL UNIQUE,
     n INTEGER NOT NULL UNIQUE,              -- номер адреса: 10.77.0.n и fd77:7:7::n
     disabled INTEGER NOT NULL DEFAULT 0,
     handshake INTEGER NOT NULL DEFAULT 0,
     endpoint TEXT NOT NULL DEFAULT '',
     rx INTEGER NOT NULL DEFAULT 0,
     tx INTEGER NOT NULL DEFAULT 0,
     created INTEGER NOT NULL
   );
   ALTER TABLE vpn_devices ADD COLUMN panel INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE users ADD COLUMN gate_invite INTEGER NOT NULL DEFAULT 0;`,
  // конструктор аккаунтов: права гостя по разделам { раздел: [действия] }; у ИИ-чатов — хозяин (NULL — владелец)
  `ALTER TABLE users ADD COLUMN perms TEXT NOT NULL DEFAULT '{}';
   ALTER TABLE ai_chats ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
   CREATE INDEX ai_chats_user ON ai_chats(user_id);`,
  // финансы: конверты (накопления наличными) и операции; суммы — в копейках, kind 'start' — начальный остаток
  `CREATE TABLE fin_envelopes (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'graphite', currency TEXT NOT NULL DEFAULT 'UAH',
     goal INTEGER NOT NULL DEFAULT 0, in_goal INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0,
     archived INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
   CREATE TABLE fin_ops (
     id INTEGER PRIMARY KEY, env_id INTEGER NOT NULL REFERENCES fin_envelopes(id) ON DELETE CASCADE, amount INTEGER NOT NULL,
     note TEXT NOT NULL DEFAULT '', day TEXT NOT NULL, pair INTEGER, kind TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
   CREATE INDEX fin_ops_env ON fin_ops(env_id, day);`,
  // уведомления (колокольчик) и подписки на пуш; user_id NULL — владелец
  `CREATE TABLE notifications (
     id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, mod TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info',
     title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX notifications_user ON notifications(user_id, id);
   CREATE TABLE push_subs (
     id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
     name TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0);`,
];

db.exec('CREATE TABLE IF NOT EXISTS _migrations (n INTEGER PRIMARY KEY, ts INTEGER)');
const done = new Set(db.prepare('SELECT n FROM _migrations').all().map((r) => r.n));
MIGRATIONS.forEach((sql, i) => {
  if (done.has(i)) return;
  db.exec('BEGIN');
  try { db.exec(sql); db.prepare('INSERT INTO _migrations (n, ts) VALUES (?, ?)').run(i, Date.now()); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
});

export function getSetting(k, d = null) {
  const r = db.prepare('SELECT v FROM settings WHERE k = ?').get(k);
  if (!r) return d;
  try { return JSON.parse(r.v); } catch { return d; }
}
export function setSetting(k, v) {
  db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
}
export function logEvent(kind, { ok = true, ip = null, ua = null, detail = null } = {}) {
  db.prepare('INSERT INTO events (ts, kind, ok, ip, ua, detail) VALUES (?, ?, ?, ?, ?, ?)').run(Date.now(), kind, ok ? 1 : 0, ip, ua, detail == null ? null : String(detail).slice(0, 500));
  // журнал не растёт бесконечно
  db.prepare('DELETE FROM events WHERE ts < ?').run(Date.now() - 180 * 864e5);
}
