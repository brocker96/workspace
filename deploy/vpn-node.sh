#!/usr/bin/env bash
# Workspace: агент VPN-узла. Workspace кладёт его на твой сервер по SSH (Ubuntu 22.04/24.04, root)
# и управляет Xray только через него. Сам по себе ничего не делает и наружу ничего не открывает, кроме порта VPN.
#   node.sh version | install PORT | open PORT | stats | restart | uninstall
#   node.sh config — новый конфиг Xray (stdin), перезапуск только если он поменялся или Xray лежит
#   node.sh save   — записать конфиг без перезапуска (после adu/rmu, чтобы он пережил перезагрузку)
#   node.sh adu (JSON на stdin) | rmu EMAIL — добавить/убрать ключ на лету
#   node.sh tlscheck ХОСТ… — проверить сайты для маскировки: TLS 1.3, h2, сертификат, время (с этого сервера)
set -Eeuo pipefail
VERSION=2
NODE_DIR=${NODE_DIR:-/etc/workspace-node}
XRAY_BIN=${XRAY_BIN:-/usr/local/bin/xray}
NODE_MODE=${NODE_MODE:-systemd}          # systemd | child (child — только для тестов Workspace)
API=--server=127.0.0.1:${XRAY_API_PORT:-10085}
UNIT=workspace-xray
CONF=$NODE_DIR/xray.json
die() { echo "ERR $*" >&2; exit 1; }

alive() { "$XRAY_BIN" api statsquery "$API" -pattern nothing >/dev/null 2>&1; }
restart() {
  if [ "$NODE_MODE" = child ]; then
    if [ -f "$NODE_DIR/xray.pid" ]; then
      old=$(cat "$NODE_DIR/xray.pid"); kill "$old" 2>/dev/null || true
      for _ in $(seq 1 50); do kill -0 "$old" 2>/dev/null || break; sleep 0.1; done
    fi
    nohup "$XRAY_BIN" run -c "$CONF" >"$NODE_DIR/xray.log" 2>&1 </dev/null &
    echo $! > "$NODE_DIR/xray.pid"
  else
    systemctl restart "$UNIT"
  fi
  for _ in $(seq 1 40); do alive && return 0; sleep 0.15; done
  die "Xray не поднялся: $(tail -n 5 "$NODE_DIR/xray.log" 2>/dev/null || journalctl -u $UNIT -n 5 --no-pager 2>/dev/null | tail -n 5)"
}

install_xray() {
  case "$(uname -m)" in x86_64) XA=64 ;; aarch64|arm64) XA=arm64-v8a ;; *) die "архитектура $(uname -m) не поддерживается" ;; esac
  export DEBIAN_FRONTEND=noninteractive
  command -v curl >/dev/null && command -v unzip >/dev/null || { apt-get update -qq && apt-get install -y -qq curl unzip ca-certificates >/dev/null; }
  local tag cur tmp url
  tag=$(curl -fsSLo /dev/null -w '%{url_effective}' https://github.com/XTLS/Xray-core/releases/latest | sed -n 's#.*/tag/v##p')
  [ -n "$tag" ] || die "не узнал версию Xray (нет доступа к github.com?)"
  cur=$("$XRAY_BIN" version 2>/dev/null | awk 'NR==1 {print $2}' || true)
  [ "$tag" = "$cur" ] && return 0
  tmp=$(mktemp -d)
  url="https://github.com/XTLS/Xray-core/releases/download/v$tag/Xray-linux-$XA.zip"
  curl -fsSL "$url" -o "$tmp/x.zip" && curl -fsSL "$url.dgst" -o "$tmp/x.dgst" || die "Xray не скачался"
  [ "$(sha256sum "$tmp/x.zip" | cut -d' ' -f1)" = "$(sed -n 's/^SHA2-256= *//p' "$tmp/x.dgst")" ] || die "контрольная сумма Xray не сошлась"
  unzip -qo "$tmp/x.zip" xray geoip.dat geosite.dat -d "$tmp/x"
  install -m 0755 "$tmp/x/xray" "$XRAY_BIN"
  install -d -m 0755 /usr/local/share/xray
  install -m 0644 "$tmp/x/geoip.dat" "$tmp/x/geosite.dat" /usr/local/share/xray/
  rm -rf "$tmp"
}

open_port() {
  local port=$1
  [[ "$port" =~ ^[0-9]+$ ]] || die "порт"
  [ "$NODE_MODE" = child ] && return 0
  command -v ufw >/dev/null || return 0
  # свои старые правила убираем, новый порт открываем (если ufw выключен — правило просто ждёт включения)
  while n=$(ufw status numbered | grep "workspace-vpn" | head -1 | sed -E 's/^\[ *([0-9]+)\].*/\1/') && [ -n "$n" ]; do ufw --force delete "$n" >/dev/null; done
  ufw allow "$port/tcp" comment workspace-vpn >/dev/null
}

case "${1:-}" in
  version) echo "$VERSION $("$XRAY_BIN" version 2>/dev/null | awk 'NR==1 {print $2}' || true)" ;;
  install)
    port=${2:-}
    if [ "$NODE_MODE" = child ]; then mkdir -p "$NODE_DIR"
    else
      [ "$(id -u)" = 0 ] || die "нужен root"
      install_xray
      id wsxray >/dev/null 2>&1 || useradd --system --no-create-home --home /nonexistent --shell /usr/sbin/nologin wsxray
      install -d -m 0750 -o root -g wsxray "$NODE_DIR"
      cat > /etc/systemd/system/$UNIT.service <<UNITFILE
[Unit]
Description=Workspace — VPN-узел (Xray: VLESS + Reality)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
User=wsxray
Group=wsxray
Environment=XRAY_LOCATION_ASSET=/usr/local/share/xray
ExecStart=$XRAY_BIN run -c $CONF
Restart=on-failure
RestartSec=3
LimitNOFILE=65535
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true

[Install]
WantedBy=multi-user.target
UNITFILE
      systemctl daemon-reload
      systemctl enable --quiet $UNIT
    fi
    [ -n "$port" ] && open_port "$port"
    echo "OK $("$XRAY_BIN" version | awk 'NR==1 {print $2}')"
    ;;
  config|save)
    tmp=$(mktemp --suffix=.json "$NODE_DIR/.xray.XXXXXX")
    cat > "$tmp"
    "$XRAY_BIN" run -test -c "$tmp" >/dev/null 2>"$tmp.err" || { e=$(grep -v "^Xray\|^A unified\|Reading config" "$tmp.err" | tail -n 3); unlink "$tmp"; unlink "$tmp.err"; die "конфиг не прошёл проверку: $e"; }
    unlink "$tmp.err"
    same=0; cmp -s "$tmp" "$CONF" && same=1
    [ "$NODE_MODE" = child ] || chgrp wsxray "$tmp"
    chmod 0640 "$tmp"; mv -f "$tmp" "$CONF"
    if [ "$1" = save ]; then echo OK
    elif [ $same = 1 ] && alive; then echo SAME
    else restart; echo OK; fi ;;
  open) open_port "${2:-}"; echo OK ;;
  restart) restart; echo OK ;;
  adu)
    tmp=$(mktemp --suffix=.json); cat > "$tmp"
    r=0; "$XRAY_BIN" api adu "$API" "$tmp" >/dev/null 2>"$tmp.err" || r=$?
    [ $r = 0 ] || cat "$tmp.err" >&2
    unlink "$tmp"; unlink "$tmp.err"; exit $r ;;
  rmu)
    [[ "${2:-}" =~ ^d[0-9]+$ ]] || die "email"
    "$XRAY_BIN" api rmu "$API" -tag=vless "$2" >/dev/null 2>&1 || true; echo OK ;;
  tlscheck)
    shift
    for d in "$@"; do
      [[ "$d" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || continue
      host=${d%%:*}; port=443; [[ "$d" == *:* ]] && port=${d##*:}
      t0=$(date +%s%N)
      out=$(timeout 6 openssl s_client -connect "$host:$port" -servername "$host" -tls1_3 -alpn h2,http/1.1 </dev/null 2>/dev/null || true)
      t1=$(date +%s%N)
      proto=$(printf '%s\n' "$out" | sed -n 's/^New, \(TLSv[0-9.]*\),.*/\1/p' | head -n 1)
      alpn=$(printf '%s\n' "$out" | sed -n 's/^ALPN protocol: *//p' | head -n 1)
      verify=$(printf '%s\n' "$out" | sed -n 's/^ *Verify return code: \([0-9]*\).*/\1/p' | tail -n 1)
      echo "$d ${proto:-none} ${alpn:-none} ${verify:-x} $(( (t1 - t0) / 1000000 ))"
    done ;;
  stats)
    # трафик по ключам (со сбросом), нагрузка, память, служба
    "$XRAY_BIN" api statsquery "$API" -pattern 'user>>>' -reset 2>/dev/null || echo '{}'
    echo '---'; cat /proc/loadavg
    echo '---'; awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {print t*1024, a*1024}' /proc/meminfo
    echo '---'; awk '{print int($1)}' /proc/uptime
    echo '---'; nproc ;;
  uninstall)
    if [ "$NODE_MODE" = child ]; then [ -f "$NODE_DIR/xray.pid" ] && kill "$(cat "$NODE_DIR/xray.pid")" 2>/dev/null || true
    else
      systemctl disable --now $UNIT >/dev/null 2>&1 || true
      rm -f /etc/systemd/system/$UNIT.service; systemctl daemon-reload
      if command -v ufw >/dev/null; then while n=$(ufw status numbered | grep "workspace-vpn" | head -1 | sed -E 's/^\[ *([0-9]+)\].*/\1/') && [ -n "$n" ]; do ufw --force delete "$n" >/dev/null; done; fi
    fi
    rm -rf "$NODE_DIR"; echo OK ;;
  *) die "команда?" ;;
esac
