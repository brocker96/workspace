#!/usr/bin/env bash
# Workspace — установка и обновление на Ubuntu 22.04 / 24.04.
#
#   git clone https://github.com/brocker96/workspace.git
#   cd workspace
#   sudo ./deploy/install.sh --domain workspace.example.com
#
# Повторный запуск обновляет код и перезапускает сервис; данные и конфиг не трогает.
# Флаги:
#   --domain NAME   домен (A-запись должна уже указывать на этот сервер)
#   --firewall      включить ufw (откроются только SSH, 80 и 443)
#   --no-caddy      не ставить Caddy (если HTTPS делаешь сам)
#   --no-dev        без инструментов для кода: JDK 25, Maven, Python venv, языковой сервер Java (~450 МБ)
#   --no-db         без PostgreSQL, MariaDB и Redis для «Серверов» (~250 МБ)
#   --no-vpn        без Xray для VPN
#   --cloudflare    домен за прокси Cloudflare (оранжевое облако): реальные IP посетителей, VPN по IP сервера
#   --cf-cert FILE --cf-key FILE   Origin-сертификат Cloudflare (режим SSL «Full (strict)»); без них — свой (режим «Full»)
#   --cf-lock       80 и 443 открыты только для Cloudflare (сайт не открыть в обход прокси)
#   --no-cloudflare выключить режим Cloudflare
#   --mail HOST     почтовый сервер (Postfix, Dovecot, Rspamd) с именем HOST, например mail.example.com;
#                   A-запись HOST — прямо на сервер (в Cloudflare — серое облако). Повторно указывать не нужно
#   --no-mail       больше не настраивать почту при обновлениях (сама почта и ящики остаются)
set -Eeuo pipefail

APP_DIR=/opt/workspace
DATA_DIR=/var/lib/workspace
CONF_DIR=/etc/workspace
CONF=$CONF_DIR/config.env
BACKUP_DIR=/var/backups/workspace
SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
NODE_MAJOR=24

DOMAIN=""
FIREWALL=0
CADDY=1
DEV=1
DBS=1
VPN=1
CF=""
CF_CERT=""
CF_KEY=""
CF_LOCK=0
MAIL=""
RUN_HOME=/var/lib/workspace-runner
TOOLS=/opt/workspace-tools
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --domain=*) DOMAIN="${1#*=}"; shift ;;
    --firewall) FIREWALL=1; shift ;;
    --no-caddy) CADDY=0; shift ;;
    --no-dev) DEV=0; shift ;;
    --no-db) DBS=0; shift ;;
    --no-vpn) VPN=0; shift ;;
    --cloudflare) CF=1; shift ;;
    --no-cloudflare) CF=0; shift ;;
    --cf-cert) CF_CERT="${2:-}"; CF=1; shift 2 ;;
    --cf-key) CF_KEY="${2:-}"; CF=1; shift 2 ;;
    --cf-lock) CF_LOCK=1; CF=1; shift ;;
    --mail) MAIL="${2:-}"; shift 2 ;;
    --mail=*) MAIL="${1#*=}"; shift ;;
    --no-mail) MAIL=-; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "Неизвестный флаг: $1" >&2; exit 1 ;;
  esac
done

c_ok=$'\e[32m'; c_dim=$'\e[2m'; c_b=$'\e[1m'; c_err=$'\e[31m'; c_0=$'\e[0m'
step() { echo; echo "${c_b}▸ $*${c_0}"; }
ok() { echo "  ${c_ok}✓${c_0} $*"; }
die() { echo "${c_err}✗ $*${c_0}" >&2; exit 1; }
trap 'die "Ошибка в строке $LINENO. Пришли вывод выше — разберёмся."' ERR

[ "$(id -u)" -eq 0 ] || die "Запусти через sudo: sudo $0 $*"
. /etc/os-release 2>/dev/null || true
[ "${ID:-}" = "ubuntu" ] || echo "  ${c_dim}Это не Ubuntu (${ID:-?}) — пробую всё равно.${c_0}"
[ -f "$SRC_DIR/server/index.js" ] || die "Запускай скрипт из клона репозитория (не нашёл server/index.js)"

# домен: флаг → старый конфиг → вопрос
if [ -z "$DOMAIN" ] && [ -f "$CONF" ]; then DOMAIN=$(grep -E '^WS_DOMAIN=' "$CONF" | cut -d= -f2- | tr -d '"'"'" || true); fi
if [ -z "$DOMAIN" ] && [ -t 0 ]; then read -rp "Домен для Workspace (например, workspace.example.com): " DOMAIN; fi
[ -n "$DOMAIN" ] || die "Нужен домен: --domain workspace.example.com"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "Странный домен: $DOMAIN"

step "Пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg rsync ufw git debian-keyring debian-archive-keyring apt-transport-https >/dev/null
ok "базовые пакеты"

step "Node.js $NODE_MAJOR"
need_node=1
if command -v node >/dev/null; then
  v=$(node -p 'process.versions.node')
  if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; then need_node=0; ok "уже стоит Node $v"; fi
fi
if [ $need_node = 1 ]; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_$NODE_MAJOR.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq && apt-get install -y -qq nodejs >/dev/null
  ok "Node $(node -v)"
fi

if [ $CADDY = 1 ]; then
  step "Caddy (HTTPS)"
  if ! command -v caddy >/dev/null; then
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq && apt-get install -y -qq caddy >/dev/null
  fi
  ok "$(caddy version | cut -d' ' -f1)"
fi

step "Пользователь и папки"
id workspace >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin workspace
install -d -m 0750 -o workspace -g workspace "$DATA_DIR"
install -d -m 0750 -o root -g workspace "$CONF_DIR"
install -d -m 0755 "$APP_DIR"
# обновление: перед заменой кода — снимок данных (база целиком, ключи, конфиг). Хранятся 10 последних
if [ -f "$DATA_DIR/workspace.sqlite" ]; then
  BK="$BACKUP_DIR/$(date +%Y-%m-%d_%H-%M-%S)"
  install -d -m 0700 "$BACKUP_DIR" "$BK"
  # VACUUM INTO — целостная копия даже на работающей базе (WAL), без остановки сервиса
  node -e 'const {DatabaseSync}=require("node:sqlite");const [src,dst]=process.argv.slice(1);new DatabaseSync(src,{readOnly:true}).exec("VACUUM INTO \x27"+dst.replace(/\x27/g,"\x27\x27")+"\x27")' \
    "$DATA_DIR/workspace.sqlite" "$BK/workspace.sqlite" 2>/dev/null \
    || { cp -a "$DATA_DIR/workspace.sqlite" "$BK/"; for w in -wal -shm; do [ -f "$DATA_DIR/workspace.sqlite$w" ] && cp -a "$DATA_DIR/workspace.sqlite$w" "$BK/"; done; }
  for f in ai.key wg.json mail.json ports.json; do [ -f "$DATA_DIR/$f" ] && cp -a "$DATA_DIR/$f" "$BK/"; done
  [ -f "$CONF" ] && cp -a "$CONF" "$BK/config.env"
  chmod -R go-rwx "$BK"
  ls -1d "$BACKUP_DIR"/20* 2>/dev/null | sort | head -n -10 | while read -r old; do case "$old" in "$BACKUP_DIR"/20*) rm -r -- "$old" ;; esac; done || true
  ok "снимок данных перед обновлением: $BK"
fi
rsync -a --delete --exclude .git --exclude node_modules --exclude data --exclude 'data-*' --exclude config.env "$SRC_DIR"/ "$APP_DIR"/
# одна зависимость — ssh2 (SFTP), чистый JS: без нативной сборки и без скриптов установки
(cd "$APP_DIR" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null)
chown -R root:root "$APP_DIR"
ok "код в $APP_DIR, данные в $DATA_DIR"

step "Конфиг"
if [ ! -f "$CONF" ]; then
  sed -e "s/^WS_DOMAIN=.*/WS_DOMAIN=$DOMAIN/" "$APP_DIR/deploy/config.env.example" > "$CONF"
  ok "создан $CONF"
else
  if grep -qE '^WS_DOMAIN=' "$CONF"; then sed -i "s/^WS_DOMAIN=.*/WS_DOMAIN=$DOMAIN/" "$CONF"; else echo "WS_DOMAIN=$DOMAIN" >> "$CONF"; fi
  ok "оставил твой $CONF"
fi
# Cloudflare: флаг → старый конфиг
[ -n "$CF" ] || { grep -qE '^WS_CLOUDFLARE=(1|true|yes|on)' "$CONF" && CF=1 || CF=0; }
[ $CF_LOCK = 1 ] || { [ "$CF" = 1 ] && grep -qE '^WS_CF_LOCK=true' "$CONF" && CF_LOCK=1 || true; }
sed -i -e '/^WS_CLOUDFLARE=/d' -e '/^WS_CF_LOCK=/d' "$CONF"
if [ "$CF" = 1 ]; then echo "WS_CLOUDFLARE=true" >> "$CONF"; [ $CF_LOCK = 1 ] && echo "WS_CF_LOCK=true" >> "$CONF"; fi
# почта: флаг → старый конфиг
[ -n "$MAIL" ] || MAIL=$(sed -n 's/^WS_MAIL_HOST=//p' "$CONF" | tail -1)
[ "$MAIL" = "-" ] && MAIL=""
MAIL=$(echo "$MAIL" | tr 'A-Z' 'a-z')
sed -i '/^WS_MAIL_HOST=/d' "$CONF"
[ -n "$MAIL" ] && echo "WS_MAIL_HOST=$MAIL" >> "$CONF"
chown root:workspace "$CONF"; chmod 0640 "$CONF"
PORT=$(grep -E '^WS_PORT=' "$CONF" | cut -d= -f2 || true); PORT=${PORT:-8787}

step "Сборка и запуск кода"
FILES_DIR=$(grep -E '^WS_FILES_DIR=' "$CONF" | cut -d= -f2- | tr -d '"'"'" || true); FILES_DIR=${FILES_DIR:-$DATA_DIR/files}
if [ $DEV = 1 ]; then
  apt-get install -y -qq acl openjdk-25-jdk-headless maven python3-venv python3-pip >/dev/null
  # maven тянет Java 21 — по умолчанию оставляем 25 (нужна для Paper 26.x и Velocity 4)
  J25=$(update-alternatives --list java 2>/dev/null | grep -m1 'java-25' || true)
  [ -n "$J25" ] && update-alternatives --set java "$J25" >/dev/null && update-alternatives --set javac "${J25%/java}/javac" >/dev/null 2>&1 || true
  ok "JDK $(java -version 2>&1 | awk -F'"' '/version/ {print $2; exit}'), Maven, Python venv"
  # языковой сервер Java: подсказки, ошибки, переход к определению
  JDTLS_FILE=$(curl -fsS https://download.eclipse.org/jdtls/snapshots/latest.txt 2>/dev/null || true)
  if [ -n "$JDTLS_FILE" ] && [ "$(cat "$TOOLS/jdtls/.version" 2>/dev/null)" != "$JDTLS_FILE" ]; then
    tmpd=$(mktemp -d)
    if curl -fsSL "https://download.eclipse.org/jdtls/snapshots/$JDTLS_FILE" -o "$tmpd/j.tgz" && tar -xzf "$tmpd/j.tgz" -C "$tmpd" --exclude 'j.tgz' 2>/dev/null; then
      rm -f "$tmpd/j.tgz"; echo "$JDTLS_FILE" > "$tmpd/.version"
      install -d -m 0755 "$TOOLS"; rm -rf "$TOOLS/jdtls"; mv "$tmpd" "$TOOLS/jdtls"; chmod -R a+rX "$TOOLS/jdtls"
      ok "языковой сервер Java: ${JDTLS_FILE%.tar.gz}"
    else rm -rf "$tmpd"; ok "${c_dim}языковой сервер Java не скачался — подсказки Java будут недоступны, повтори install.sh позже${c_0}"; fi
  elif [ -d "$TOOLS/jdtls" ]; then ok "языковой сервер Java уже свежий"; fi
else
  apt-get install -y -qq acl >/dev/null
  ok "${c_dim}--no-dev: без JDK/Maven/jdtls (запускать можно то, что уже стоит на сервере)${c_0}"
fi
# базы данных для «Серверов»: только программы, без системных служб — экземпляры запускает Workspace
if [ $DBS = 1 ]; then
  fresh=""
  for svc in postgresql redis-server; do systemctl cat "$svc.service" >/dev/null 2>&1 || fresh="$fresh $svc"; done
  # не создавать системный кластер PostgreSQL main (если PostgreSQL ещё не стоял)
  if [ ! -d /etc/postgresql ] && [ ! -f /etc/postgresql-common/createcluster.conf ]; then
    install -d -m 0755 /etc/postgresql-common
    printf '# Workspace: свои экземпляры PostgreSQL создаёт Workspace\ncreate_main_cluster = false\n' > /etc/postgresql-common/createcluster.conf
  fi
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq -o Dpkg::Options::=--force-confold postgresql mariadb-server-core mariadb-client redis-server >/dev/null
  # только что поставленные системные службы не нужны: заняли бы порты 5432 и 6379
  for svc in $fresh; do systemctl disable --now "$svc" >/dev/null 2>&1 || true; done
  PGV=$(ls /usr/lib/postgresql 2>/dev/null | sort -n | tail -1)
  ok "PostgreSQL ${PGV:-?}, MariaDB $(mariadbd --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1), Redis $(redis-server --version | grep -oE 'v=[0-9.]+' | cut -d= -f2)"
else
  ok "${c_dim}--no-db: без PostgreSQL/MariaDB/Redis (типы баз в мастере подскажут, что поставить)${c_0}"
fi
# отдельный пользователь: свои программы не видят базу, пароли и настройки Workspace
id wsrun >/dev/null 2>&1 || useradd --system --home "$RUN_HOME" --shell /usr/sbin/nologin wsrun
install -d -m 0750 -o wsrun -g wsrun "$RUN_HOME"
# песочница для серверов, к которым есть доступ у гостей: их код (плагины, npm-скрипты) пишет гость,
# и такой процесс видит только папку своего сервера (bubblewrap), а не все файлы и раннер
apt-get install -y -qq bubblewrap >/dev/null
# noVNC — рисует графические программы рабочего стола в окне браузера (сами программы и Xvnc ставятся из «Магазина»)
apt-get install -y -qq --no-install-recommends novnc >/dev/null 2>&1 || echo "  ${c_dim}novnc не поставился — графические программы на рабочем столе не откроются${c_0}"
# от этого пользователя работают программы с окнами (браузеры, Discord, Steam, IDE не должны работать от root)
id wsdesk >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --comment "Workspace desktop" wsdesk
bwrap_ok() { setpriv --reuid="$(id -u wsrun)" --regid="$(id -g wsrun)" --clear-groups bwrap --die-with-parent --ro-bind / / --dev /dev --proc /proc --unshare-pid true >/dev/null 2>&1; }
# Ubuntu 24.04+ пускает в user namespaces только программы с профилем AppArmor — даём такой профиль bwrap
if ! bwrap_ok && [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && command -v apparmor_parser >/dev/null; then
  cat > /etc/apparmor.d/workspace-bwrap <<'AA'
abi <abi/4.0>,
include <tunables/global>
profile workspace-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/workspace-bwrap>
}
AA
  apparmor_parser -r /etc/apparmor.d/workspace-bwrap >/dev/null 2>&1 || true
fi
if bwrap_ok; then ok "Песочница для гостевых серверов (bubblewrap)"
else echo "  ${c_err}!${c_0} bubblewrap не запускается — серверы, к которым есть доступ у гостей, не стартуют, пока это не исправить"; fi
install -d -m 0700 -o workspace -g workspace "$FILES_DIR"
# общий доступ к папке файлов через ACL: оба пользователя читают и пишут файлы друг друга
setfacl -m u:wsrun:--x "$DATA_DIR"
[ "$(dirname "$FILES_DIR")" = "$DATA_DIR" ] || setfacl -m u:wsrun:--x "$(dirname "$FILES_DIR")" 2>/dev/null || true
setfacl -R -m u:wsrun:rwX,u:workspace:rwX "$FILES_DIR"
find "$FILES_DIR" -type d -exec setfacl -m d:u:wsrun:rwX,d:u:workspace:rwX,d:m::rwX {} +
grep -qE '^WS_RUNNER_SOCKET=' "$CONF" || printf '\n# Служба запуска кода (workspace-runner.service)\nWS_RUNNER_SOCKET=/run/workspace-runner/runner.sock\n' >> "$CONF"
sed -e "s#/var/lib/workspace/files#$FILES_DIR#g" "$APP_DIR/deploy/workspace-runner.service" > /etc/systemd/system/workspace-runner.service
chmod 0644 /etc/systemd/system/workspace-runner.service
systemctl daemon-reload
systemctl enable --quiet workspace-runner
# перезапуск раннера останавливает «Серверы» — делаем его, только если поменялся сам раннер или его юнит
RUN_VER=$(cat "$APP_DIR/server/runner.js" /etc/systemd/system/workspace-runner.service | sha256sum | cut -c1-16)
if ! systemctl is-active --quiet workspace-runner; then systemctl start workspace-runner
elif [ "$(cat "$RUN_HOME/.ver" 2>/dev/null)" != "$RUN_VER" ]; then
  echo "  ${c_dim}раннер обновился — перезапускаю (запущенные серверы получат stop и сохранят миры)${c_0}"
  systemctl restart workspace-runner
fi
echo "$RUN_VER" > "$RUN_HOME/.ver"
ok "служба workspace-runner (пользователь wsrun, видит только $FILES_DIR)"

# порты «Серверов»: root-служба сверяет правила ufw со списком из Workspace (ports.json)
for u in workspace-ports.service workspace-ports.path; do
  sed -e "s#/var/lib/workspace/#$DATA_DIR/#g" -e "s#/opt/workspace/#$APP_DIR/#g" "$APP_DIR/deploy/$u" > "/etc/systemd/system/$u"
  chmod 0644 "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --quiet --now workspace-ports.path
systemctl start workspace-ports.service || true
ok "порты серверов: ufw открывает и закрывает их сам (только правила с пометкой workspace-srv)"

# «Магазин» рабочего стола: root-служба ставит и удаляет программы через apt по заявке (apt-request.json);
# имена пакетов и запрет на удаление системных она проверяет сама, заявку пишет только владелец с 2FA
for u in workspace-apt.service workspace-apt.path; do
  sed -e "s#/var/lib/workspace/#$DATA_DIR/#g" -e "s#/opt/workspace/#$APP_DIR/#g" "$APP_DIR/deploy/$u" > "/etc/systemd/system/$u"
  chmod 0644 "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --quiet --now workspace-apt.path
ok "магазин программ рабочего стола (apt через root-службу workspace-apt)"

# пропуск в панель (шлюз): root-служба поднимает WireGuard wsgate по списку пропусков из Workspace (wg.json);
# пока пропусков нет и шлюз выключен, интерфейс не поднимается и порт закрыт
step "Пропуск в панель (WireGuard)"
apt-get install -y -qq wireguard-tools iptables >/dev/null
for u in workspace-wg.service workspace-wg.path workspace-wg.timer; do
  sed -e "s#/var/lib/workspace/#$DATA_DIR/#g" -e "s#/opt/workspace/#$APP_DIR/#g" "$APP_DIR/deploy/$u" > "/etc/systemd/system/$u"
  chmod 0644 "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --quiet --now workspace-wg.path workspace-wg.timer
systemctl start workspace-wg.service || true
ok "wireguard-tools; пропуска и шлюз — в «Настройки → Доступ»"

# VPN: Xray от отдельного пользователя wsxray; конфиг пишет Workspace в $DATA_DIR/xray (группа wsxray читает)
if [ $VPN = 1 ]; then
  step "VPN (Xray)"
  case "$(uname -m)" in x86_64) XA=64 ;; aarch64|arm64) XA=arm64-v8a ;; *) XA="" ;; esac
  if [ -z "$XA" ]; then ok "${c_dim}архитектура $(uname -m) — Xray ставь сам в /usr/local/bin/xray${c_0}"; else
    XTAG=$(curl -fsSLo /dev/null -w '%{url_effective}' https://github.com/XTLS/Xray-core/releases/latest 2>/dev/null | sed -n 's#.*/tag/v##p' || true)
    XCUR=$(/usr/local/bin/xray version 2>/dev/null | awk 'NR==1 {print $2}' || true)
    if [ -n "$XTAG" ] && [ "$XTAG" != "$XCUR" ]; then
      tmpd=$(mktemp -d)
      XURL="https://github.com/XTLS/Xray-core/releases/download/v$XTAG/Xray-linux-$XA.zip"
      if curl -fsSL "$XURL" -o "$tmpd/x.zip" && curl -fsSL "$XURL.dgst" -o "$tmpd/x.dgst" \
         && [ "$(sha256sum "$tmpd/x.zip" | cut -d' ' -f1)" = "$(sed -n 's/^SHA2-256= *//p' "$tmpd/x.dgst")" ]; then
        command -v unzip >/dev/null || apt-get install -y -qq unzip >/dev/null
        unzip -qo "$tmpd/x.zip" xray geoip.dat geosite.dat -d "$tmpd/x"
        install -m 0755 "$tmpd/x/xray" /usr/local/bin/xray
        install -d -m 0755 /usr/local/share/xray
        install -m 0644 "$tmpd/x/geoip.dat" "$tmpd/x/geosite.dat" /usr/local/share/xray/
        ok "Xray $XTAG (контрольная сумма сошлась)"
        XNEW=1
      else ok "${c_dim}Xray не скачался или не сошлась контрольная сумма — VPN пока недоступен, повтори install.sh позже${c_0}"; fi
      rm -rf "$tmpd"
    elif [ -n "$XCUR" ]; then ok "Xray $XCUR уже свежий"; fi
    if [ -x /usr/local/bin/xray ]; then
      id wsxray >/dev/null 2>&1 || useradd --system --no-create-home --home /nonexistent --shell /usr/sbin/nologin wsxray
      setfacl -m u:wsxray:--x "$DATA_DIR"
      install -d -m 2750 -o workspace -g wsxray "$DATA_DIR/xray"
      [ -f "$DATA_DIR/xray/config.json" ] && chgrp wsxray "$DATA_DIR/xray/config.json" && chmod 0640 "$DATA_DIR/xray/config.json"
      sed -e "s#/var/lib/workspace/#$DATA_DIR/#g" "$APP_DIR/deploy/workspace-xray.service" > /etc/systemd/system/workspace-xray.service
      chmod 0644 /etc/systemd/system/workspace-xray.service
      systemctl daemon-reload
      systemctl enable --quiet workspace-xray
      grep -qE '^WS_XRAY=' "$CONF" || printf '\n# VPN: служба workspace-xray\nWS_XRAY=systemd\n' >> "$CONF"
      # конфиг создаст Workspace при запуске и сам перезапустит службу; новый Xray — перезапускаем тут
      [ "${XNEW:-0}" = 1 ] && [ -f "$DATA_DIR/xray/config.json" ] && systemctl restart workspace-xray || true
      ok "служба workspace-xray (пользователь wsxray); порт и устройства — в разделе VPN"
    fi
  fi
else
  ok "${c_dim}--no-vpn: без Xray${c_0}"
fi

if [ -n "$MAIL" ]; then
  step "Почта → $MAIL"
  bash "$APP_DIR/deploy/mail-setup.sh" --host "$MAIL" --data "$DATA_DIR" --app "$APP_DIR" >/dev/null || die "почта не настроилась: sudo bash $APP_DIR/deploy/mail-setup.sh --host $MAIL"
  ok "Postfix + Dovecot + Rspamd; порты 25, 465, 587, 993; домены и ящики — в разделе «Почта»"
fi

step "Права для мониторинга"
# журнал: группа systemd-journal выдаётся через SupplementaryGroups в юните
if [ -d /etc/polkit-1/rules.d ] || apt-get install -y -qq polkitd >/dev/null 2>&1; then
  install -d /etc/polkit-1/rules.d
  install -m 0644 "$APP_DIR/deploy/50-workspace.rules" /etc/polkit-1/rules.d/50-workspace.rules
  ok "кнопка «Перезапустить сервис» (только restart, кроме системных юнитов)"
else
  ok "${c_dim}polkit не найден — перезапуск сервисов из Workspace будет недоступен${c_0}"
fi

step "Сервис systemd"
install -m 0644 "$APP_DIR/deploy/workspace.service" /etc/systemd/system/workspace.service
systemctl daemon-reload
systemctl enable --quiet workspace
systemctl restart workspace
for _ in $(seq 1 20); do curl -fsS "http://127.0.0.1:$PORT/api/state" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fsS "http://127.0.0.1:$PORT/api/state" >/dev/null || { journalctl -u workspace -n 30 --no-pager; die "Сервис не поднялся — лог выше"; }
ok "workspace запущен на 127.0.0.1:$PORT"

if [ $CADDY = 1 ]; then
  step "Caddy → $DOMAIN"
  install -d /etc/caddy/sites /var/log/caddy
  chown caddy:caddy /var/log/caddy 2>/dev/null || true
  SITE=/etc/caddy/sites/workspace.caddy
  # файл, который ты правил руками (без строки-метки «Создано install.sh»), обновление не трогает
  MARK='# Создано install.sh. Правишь руками — удали эту строку, и обновления не будут менять файл'
  sed -e "s/workspace.example.com/$DOMAIN/" -e "s/127.0.0.1:8787/127.0.0.1:$PORT/" -e '/^#/d' "$APP_DIR/deploy/Caddyfile.example" > "$SITE.new"
  if [ "$CF" = 1 ]; then
    # сертификат для связи Cloudflare → сервер: Origin-сертификат (Full strict) или свой от Caddy (Full)
    if [ -n "$CF_CERT$CF_KEY" ]; then
      [ -f "$CF_CERT" ] && [ -f "$CF_KEY" ] || die "Нужны оба файла: --cf-cert и --cf-key"
      install -d -m 0750 -o root -g caddy /etc/caddy/certs
      install -m 0640 -o root -g caddy "$CF_CERT" /etc/caddy/certs/cf-origin.pem
      install -m 0640 -o root -g caddy "$CF_KEY" /etc/caddy/certs/cf-origin.key
    fi
    if [ -f /etc/caddy/certs/cf-origin.pem ]; then TLS="tls /etc/caddy/certs/cf-origin.pem /etc/caddy/certs/cf-origin.key"; SSLMODE="Full (strict)"
    else TLS="tls internal"; SSLMODE="Full"; fi
    # адреса Cloudflare: только им верим заголовок CF-Connecting-IP (с настоящим IP посетителя)
    CF_IPS=$( { curl -fsS https://www.cloudflare.com/ips-v4; echo; curl -fsS https://www.cloudflare.com/ips-v6; } 2>/dev/null | grep -E '^[0-9a-fA-F:.]+/[0-9]+$' | tr '\n' ' ' || true)
    [ -n "$CF_IPS" ] || CF_IPS="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32"
    cat > "$SITE.new" <<CADDY
# Workspace за Cloudflare (оранжевое облако). Создано install.sh --cloudflare
$DOMAIN {
	$TLS
	encode zstd gzip
	@cf remote_ip $CF_IPS
	handle @cf {
		reverse_proxy 127.0.0.1:$PORT {
			header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}
		}
	}
	handle {
		reverse_proxy 127.0.0.1:$PORT
	}
	log {
		output file /var/log/caddy/workspace.log {
			roll_size 10mb
			roll_keep 5
		}
	}
}
CADDY
  fi
  if [ -f "$SITE" ] && ! grep -q 'Создано install.sh' "$SITE" && ! cmp -s "$SITE" "$SITE.new"; then
    rm -f "$SITE.new"; ok "${c_dim}$SITE изменён тобой — оставил как есть${c_0}"
  else
    { echo "$MARK"; grep -v '^# Workspace за Cloudflare' "$SITE.new"; } > "$SITE"; rm -f "$SITE.new"
  fi
  if ! grep -qE '^\s*import\s+(/etc/caddy/)?sites/\*' /etc/caddy/Caddyfile 2>/dev/null; then
    if grep -qE '^:80\s*\{' /etc/caddy/Caddyfile 2>/dev/null && grep -q 'file_server' /etc/caddy/Caddyfile; then
      cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%s)"
      echo 'import sites/*' > /etc/caddy/Caddyfile   # стандартная заглушка — заменяем
    else
      printf '\nimport sites/*\n' >> /etc/caddy/Caddyfile   # свой Caddyfile — только дописываем
    fi
  fi
  # сертификат для почты: Caddy получает его на имя сервера почты, служба workspace-mail забирает себе
  if [ -n "$MAIL" ] && [ "$MAIL" != "$DOMAIN" ]; then
    printf '# Сертификат для почты (IMAP, SMTP). Создано install.sh --mail\n%s {\n\trespond "Workspace mail" 200\n}\n' "$MAIL" > /etc/caddy/sites/mail.caddy
  else rm -f /etc/caddy/sites/mail.caddy; fi
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || die "Caddyfile не прошёл проверку: caddy validate --config /etc/caddy/Caddyfile"
  # validate от root сам создаёт файлы логов (root:root) — Caddy от пользователя caddy их потом не откроет
  chown -R caddy:caddy /var/log/caddy 2>/dev/null || true
  systemctl enable --quiet caddy
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
  sleep 2
  systemctl is-active --quiet caddy || { journalctl -u caddy -n 15 --no-pager; die "Caddy не запустился — лог выше"; }
  if [ "$CF" = 1 ]; then ok "https://$DOMAIN через Cloudflare — в панели Cloudflare: SSL/TLS → режим «$SSLMODE»"
  else ok "https://$DOMAIN (сертификат Caddy получит сам при первом заходе)"; fi
fi

step "Фаервол"
SSH_PORT=$(ss -tlnpH 2>/dev/null | awk '/sshd/ {split($4,a,":"); print a[length(a)]; exit}')
SSH_PORT=${SSH_PORT:-22}
ufw allow "$SSH_PORT/tcp" >/dev/null
# старые правила «только Cloudflare» — убираем и ставим заново, если нужно
ufw status numbered 2>/dev/null | grep -q "workspace-cf" && while n=$(ufw status numbered | grep "workspace-cf" | head -1 | sed -E 's/^\[ *([0-9]+)\].*/\1/') && [ -n "$n" ]; do ufw --force delete "$n" >/dev/null; done
if [ "$CF" = 1 ] && [ $CF_LOCK = 1 ] && [ -n "${CF_IPS:-}" ]; then
  for p in 80/tcp 443/tcp 443/udp; do ufw delete allow "$p" >/dev/null 2>&1 || true; done
  for ip in $CF_IPS; do for p in 80 443; do ufw allow proto tcp from "$ip" to any port "$p" comment workspace-cf >/dev/null; done; done
  ok "80 и 443 открыты только для Cloudflare"
else
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
fi
if [ -n "$MAIL" ]; then
  for p in 25 465 587 993; do ufw allow "$p/tcp" comment workspace-mail >/dev/null; done
  ok "почта: 25, 465, 587, 993"
  [ $CF_LOCK = 1 ] && ok "${c_dim}--cf-lock: 80 открыт только Cloudflare — сертификат для $MAIL Caddy не получит, почта останется на временном${c_0}"
fi
if [ $FIREWALL = 1 ]; then ufw --force enable >/dev/null; ok "ufw включён: SSH ($SSH_PORT), 80, 443"
elif ufw status | grep -q 'Status: active'; then ok "ufw уже включён, правила добавлены"
else ok "правила добавлены, но ufw выключен (включить: --firewall)"; fi

echo
TOKEN=$(cat "$DATA_DIR/setup-token" 2>/dev/null || true)
if [ -n "$TOKEN" ]; then
  echo "${c_b}Готово! Открой и создай аккаунт (ссылка одноразовая):${c_0}"
  echo
  echo "  ${c_ok}https://$DOMAIN/#/setup?token=$TOKEN${c_0}"
  echo
  echo "${c_dim}Понадобится приложение-аутентификатор (Google Authenticator, Aegis, 2FAS, Bitwarden).${c_0}"
else
  echo "${c_b}Обновлено и перезапущено:${c_0} https://$DOMAIN"
fi
[ "$CF" = 1 ] && echo "${c_dim}Cloudflare: выключи Rocket Loader (Speed); если VPN-клиенты не могут обновить подписку — выключи Bot Fight Mode (Security).${c_0}"
[ -n "$MAIL" ] && echo "${c_dim}Почта: многие хостеры закрывают исходящий порт 25 — статус и DNS-записи в разделе «Почта».${c_0}"
echo "${c_dim}Telegram: впиши TELEGRAM_BOT_TOKEN в $CONF и выполни: sudo systemctl restart workspace${c_0}"
