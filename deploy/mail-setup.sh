#!/usr/bin/env bash
# Workspace: почтовый сервер на этом же сервере — Postfix (приём и отправка), Dovecot (IMAP, хранение),
# Rspamd (подпись DKIM, спам). Домены, ящики и пароли задаются в Workspace; root-служба workspace-mail
# (deploy/mail-sync.py) переносит их в карты Postfix и файлы Dovecot.
#
#   mail-setup.sh --host mail.example.com --data /var/lib/workspace [--app /opt/workspace] [--no-systemd]
#
# --no-systemd — для одноразового контейнера тестов: без apt, ufw и systemd, службы запускаются напрямую.
# Повторный запуск безопасен: конфиги пишутся заново, почта и ящики не трогаются.
set -Eeuo pipefail

HOST="" DATA=/var/lib/workspace APP=/opt/workspace SYSTEMD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --data) DATA="${2:-}"; shift 2 ;;
    --app) APP="${2:-}"; shift 2 ;;
    --no-systemd) SYSTEMD=0; shift ;;
    *) echo "mail-setup: неизвестный флаг $1" >&2; exit 1 ;;
  esac
done
[[ "$HOST" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || { echo "mail-setup: --host — имя сервера почты, например mail.example.com" >&2; exit 1; }
[ "$(id -u)" = 0 ] || { echo "mail-setup: нужен root" >&2; exit 1; }

VMAIL=/var/mail/vhosts
TLS=/etc/workspace-mail/tls
PF=/etc/postfix/workspace
DV=/etc/dovecot/workspace
DKIM=/var/lib/rspamd/dkim
# без IPv6 на сервере Dovecot и Postfix не поднимаются на ::
if [ -e /proc/net/if_inet6 ]; then LISTEN="*, ::" PROTO=all; else LISTEN="*" PROTO=ipv4; fi

if [ "$SYSTEMD" = 1 ]; then
  export DEBIAN_FRONTEND=noninteractive
  echo "postfix postfix/main_mailer_type select Internet Site" | debconf-set-selections
  echo "postfix postfix/mailname string $HOST" | debconf-set-selections
  # redis-server нужен Rspamd для обучения спам-фильтра; системную службу на 6379 не включаем —
  # порт нужен «Серверам», а у почты свой Redis на unix-сокете (workspace-mail-redis)
  had_redis=0; dpkg -s redis-server >/dev/null 2>&1 && had_redis=1
  apt-get install -y -qq --no-install-recommends postfix dovecot-imapd dovecot-lmtpd dovecot-sieve rspamd redis-server python3 openssl >/dev/null
  [ "$had_redis" = 1 ] || systemctl disable --now --quiet redis-server 2>/dev/null || true
fi

# ---------- пользователь почты и папки ----------
getent group vmail >/dev/null || groupadd --system vmail
id vmail >/dev/null 2>&1 || useradd --system --gid vmail --home "$VMAIL" --no-create-home --shell /usr/sbin/nologin vmail
install -d -m 0770 -o vmail -g vmail "$VMAIL"
install -d -m 0755 "$PF" /etc/workspace-mail
install -d -m 0750 -o root -g dovecot "$DV"
install -d -m 0750 "$TLS"
install -d -m 0750 -o _rspamd -g _rspamd "$DKIM"
for f in domains mailboxes aliases senders; do [ -f "$PF/$f" ] || { : > "$PF/$f"; postmap "hash:$PF/$f"; }; done
for f in users master; do [ -f "$DV/$f" ] || install -m 0640 -o root -g dovecot /dev/null "$DV/$f"; done
# временный сертификат, пока mail-sync не возьмёт настоящий у Caddy
if [ ! -s "$TLS/fullchain.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=$HOST" -keyout "$TLS/key.pem" -out "$TLS/fullchain.pem" 2>/dev/null
  chmod 0640 "$TLS/key.pem"
fi
chgrp dovecot "$TLS/key.pem" 2>/dev/null || true

# ---------- Postfix ----------
postconf -e \
  "myhostname = $HOST" \
  "myorigin = $HOST" \
  "mydestination = localhost" \
  "mynetworks = 127.0.0.0/8 [::1]/128" \
  "inet_interfaces = all" \
  "inet_protocols = $PROTO" \
  "virtual_mailbox_domains = hash:$PF/domains" \
  "virtual_mailbox_maps = hash:$PF/mailboxes" \
  "virtual_alias_maps = hash:$PF/aliases" \
  "virtual_transport = lmtp:unix:private/dovecot-lmtp" \
  "smtpd_sender_login_maps = hash:$PF/senders" \
  "smtpd_tls_cert_file = $TLS/fullchain.pem" \
  "smtpd_tls_key_file = $TLS/key.pem" \
  "smtpd_tls_security_level = may" \
  "smtpd_tls_auth_only = yes" \
  "smtpd_tls_mandatory_protocols = >=TLSv1.2" \
  "smtpd_tls_protocols = >=TLSv1.2" \
  "smtp_tls_security_level = may" \
  "smtpd_sasl_type = dovecot" \
  "smtpd_sasl_path = private/auth" \
  "smtpd_sasl_auth_enable = no" \
  "smtpd_helo_required = yes" \
  "disable_vrfy_command = yes" \
  "smtpd_relay_restrictions = permit_mynetworks permit_sasl_authenticated defer_unauth_destination" \
  "smtpd_recipient_restrictions = permit_mynetworks permit_sasl_authenticated reject_unauth_destination reject_unknown_recipient_domain" \
  "smtpd_milters = inet:127.0.0.1:11332" \
  "non_smtpd_milters = inet:127.0.0.1:11332" \
  "milter_protocol = 6" \
  "milter_default_action = accept" \
  "milter_mail_macros = i {mail_addr} {client_addr} {client_name} {auth_authen}" \
  "message_size_limit = 52428800" \
  "mailbox_size_limit = 0" \
  "recipient_delimiter = +" \
  "biff = no" \
  "append_dot_mydomain = no" \
  "compatibility_level = 3.6"
# отправка с телефона и почтовых программ: 587 (STARTTLS) и 465 (TLS), только с паролем ящика и только со своего адреса
for svc in submission submissions; do
  postconf -M "$svc/inet=$svc inet n - y - - smtpd"
  postconf -P "$svc/inet/syslog_name=postfix/$svc" "$svc/inet/smtpd_sasl_auth_enable=yes" \
    "$svc/inet/smtpd_client_restrictions=permit_sasl_authenticated,reject" \
    "$svc/inet/smtpd_sender_restrictions=reject_sender_login_mismatch" \
    "$svc/inet/smtpd_relay_restrictions=permit_sasl_authenticated,reject" \
    "$svc/inet/smtpd_recipient_restrictions=permit_sasl_authenticated,reject" \
    "$svc/inet/milter_macro_daemon_name=ORIGINATING"
done
postconf -P "submission/inet/smtpd_tls_security_level=encrypt" "submissions/inet/smtpd_tls_wrappermode=yes"

# ---------- Dovecot ----------
# вход только ящиками Workspace: системные пользователи сервера почту не читают
sed -i 's/^!include auth-system.conf.ext/#!include auth-system.conf.ext/' /etc/dovecot/conf.d/10-auth.conf
cat > /etc/dovecot/conf.d/99-workspace.conf <<CONF
# Workspace: ящики из $DV/users (пишет workspace-mail), почта в $VMAIL/домен/ящик/Maildir
protocols = imap lmtp
listen = $LISTEN
mail_location = maildir:~/Maildir
mail_uid = vmail
mail_gid = vmail
first_valid_uid = $(id -u vmail)
mail_plugins = \$mail_plugins quota
auth_mechanisms = plain login
disable_plaintext_auth = yes
auth_master_user_separator = *
ssl = required
ssl_cert = <$TLS/fullchain.pem
ssl_key = <$TLS/key.pem
ssl_min_protocol = TLSv1.2
passdb {
  driver = passwd-file
  args = scheme=SCRAM-SHA-256 username_format=%Lu $DV/users
}
# веб-почта Workspace: входит в любой ящик как «ящик*workspace» с отдельным паролем (только с 127.0.0.1)
passdb {
  driver = passwd-file
  master = yes
  args = $DV/master
  pass = yes
}
userdb {
  driver = passwd-file
  args = username_format=%Lu $DV/users
  default_fields = uid=vmail gid=vmail home=$VMAIL/%Ld/%Ln
}
namespace inbox {
  mailbox Drafts {
    auto = subscribe
    special_use = \\Drafts
  }
  mailbox Sent {
    auto = subscribe
    special_use = \\Sent
  }
  mailbox Junk {
    auto = subscribe
    special_use = \\Junk
  }
  mailbox Trash {
    auto = subscribe
    special_use = \\Trash
  }
  mailbox Archive {
    auto = subscribe
    special_use = \\Archive
  }
}
plugin {
  quota = maildir:Ящик
  quota_rule = *:storage=0
  quota_grace = 10%%
  sieve_after = /etc/dovecot/workspace-sieve/spam.sieve
}
protocol imap {
  mail_plugins = \$mail_plugins imap_quota
  mail_max_userip_connections = 30
}
protocol lmtp {
  mail_plugins = \$mail_plugins sieve
  postmaster_address = postmaster@$HOST
}
service lmtp {
  unix_listener /var/spool/postfix/private/dovecot-lmtp {
    mode = 0600
    user = postfix
    group = postfix
  }
}
service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}
service imap-login {
  inet_listener imap {
    address = 127.0.0.1
    port = 143
  }
  inet_listener imaps {
    port = 993
    ssl = yes
  }
}
CONF
# письма, помеченные Rspamd как спам, — в «Спам»
install -d -m 0755 /etc/dovecot/workspace-sieve
cat > /etc/dovecot/workspace-sieve/spam.sieve <<'SIEVE'
require ["fileinto"];
if header :contains "X-Spam" "Yes" {
  fileinto "Junk";
  stop;
}
SIEVE
sievec /etc/dovecot/workspace-sieve/spam.sieve

# ---------- Redis только для Rspamd: статистика байесовского фильтра (кнопки «Спам / Не спам») ----------
RDATA=/var/lib/workspace-mail-redis
RSOCK=/run/workspace-mail-redis/redis.sock
install -d -m 0750 -o _rspamd -g _rspamd "$RDATA"
cat > /etc/workspace-mail/redis.conf <<CONF
# Redis для Rspamd: без TCP-порта, только сокет; 64 МБ хватает на статистику спама
port 0
unixsocket $RSOCK
unixsocketperm 700
dir $RDATA
dbfilename bayes.rdb
save 900 1
save 300 100
maxmemory 64mb
maxmemory-policy volatile-lru
daemonize no
loglevel warning
logfile ""
CONF
cat > /etc/rspamd/local.d/redis.conf <<CONF
servers = "$RSOCK";
CONF
# обучаемся на кнопках в веб-почте и сами на явном спаме / явно чистых письмах;
# фильтр начинает голосовать после 50 писем каждого вида (по умолчанию 200 — долго для личной почты)
cat > /etc/rspamd/local.d/classifier-bayes.conf <<'CONF'
min_learns = 50;
autolearn {
  spam_threshold = 9.0;
  ham_threshold = -2.0;
  check_balance = true;
  min_balance = 0.9;
}
CONF

# ---------- Rspamd: подпись DKIM своих доменов, заголовки спама; грейлистинг выключен ----------
cat > /etc/rspamd/local.d/dkim_signing.conf <<CONF
path = "$DKIM/\$domain.\$selector.key";
selector = "ws";
allow_username_mismatch = true;
sign_local = true;
use_domain = "header";
use_esld = false;
CONF
cp /etc/rspamd/local.d/dkim_signing.conf /etc/rspamd/local.d/arc.conf
cat > /etc/rspamd/local.d/milter_headers.conf <<'CONF'
use = ["x-spam-status", "authentication-results"];
extended_spam_headers = false;
skip_local = true;
skip_authenticated = true;
routines {
  x-spam-status { header = "X-Spam"; value = "Yes"; remove = 1; }
}
CONF
cat > /etc/rspamd/local.d/greylist.conf <<'CONF'
enabled = false;
CONF
cat > /etc/rspamd/local.d/worker-proxy.inc <<'CONF'
bind_socket = "127.0.0.1:11332";
milter = yes;
timeout = 120s;
upstream "local" { default = yes; self_scan = yes; }
CONF
cat > /etc/rspamd/local.d/worker-controller.inc <<'CONF'
bind_socket = "127.0.0.1:11334";
CONF

# ---------- запуск ----------
if [ "$SYSTEMD" = 1 ]; then
  # служба синхронизации: Workspace меняет mail.json — root переносит в Postfix и Dovecot
  sed "s#/var/lib/workspace#$DATA#g; s#/opt/workspace#$APP#g" "$APP/deploy/workspace-mail.service" > /etc/systemd/system/workspace-mail.service
  sed "s#/var/lib/workspace#$DATA#g" "$APP/deploy/workspace-mail.path" > /etc/systemd/system/workspace-mail.path
  sed "s#/var/lib/workspace#$DATA#g" "$APP/deploy/workspace-mail.timer" > /etc/systemd/system/workspace-mail.timer
  cp "$APP/deploy/workspace-mail-redis.service" /etc/systemd/system/workspace-mail-redis.service
  install -d /etc/systemd/system/rspamd.service.d
  printf '[Unit]\nWants=workspace-mail-redis.service\nAfter=workspace-mail-redis.service\n' > /etc/systemd/system/rspamd.service.d/workspace.conf
  systemctl daemon-reload
  systemctl enable --quiet --now workspace-mail.path workspace-mail.timer
  systemctl enable --quiet --now workspace-mail-redis.service
  systemctl enable --quiet rspamd dovecot postfix
  systemctl restart rspamd dovecot postfix
  if command -v ufw >/dev/null; then
    for p in 25 465 587 993; do ufw allow "$p/tcp" comment workspace-mail >/dev/null; done
  fi
  systemctl start workspace-mail.service || true
else
  pkill -x rspamd 2>/dev/null || true; doveadm stop 2>/dev/null || true; postfix stop 2>/dev/null || true
  pkill -f 'redis-server .*workspace-mail-redis' 2>/dev/null || true
  sleep 1
  install -d -m 0750 -o _rspamd -g _rspamd /run/workspace-mail-redis
  setpriv --reuid=_rspamd --regid=_rspamd --clear-groups redis-server /etc/workspace-mail/redis.conf </dev/null >/dev/null 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -S "$RSOCK" ] && break; sleep 0.3; done
  install -d -m 0755 -o _rspamd -g _rspamd /run/rspamd
  rspamd -u _rspamd -g _rspamd </dev/null >/dev/null 2>&1
  dovecot </dev/null >/dev/null
  postfix start </dev/null >/dev/null 2>&1
fi
echo "OK"
