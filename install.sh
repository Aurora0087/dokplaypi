#!/usr/bin/env bash
# Dokplaypi installer for 64-bit Raspberry Pi OS / Debian (arm64).
#   curl -fsSL https://raw.githubusercontent.com/Aurora0087/dokplaypi/main/install.sh | sudo bash
# or, from a clone:  sudo ./install.sh
# Options: --uninstall   remove the service and app files (keeps Docker and data unless --purge)
#          --purge       with --uninstall, also delete data/ and dokplaypi containers
# Env: DOKPLAYPI_VERSION (release tag, default latest), DOKPLAYPI_PORT (default 8787)
set -euo pipefail

REPO="Aurora0087/dokplaypi"
PORT="${DOKPLAYPI_PORT:-8787}"
VERSION="${DOKPLAYPI_VERSION:-latest}"

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: curl -fsSL …/install.sh | sudo bash"

# The account that owns the install: the sudo caller, else the first normal user.
OWNER="${SUDO_USER:-}"
if [ -z "$OWNER" ] || [ "$OWNER" = root ]; then
  OWNER="$(getent passwd 1000 | cut -d: -f1 || true)"
fi
[ -n "$OWNER" ] || die "no non-root user found; create one first"
HOME_DIR="$(getent passwd "$OWNER" | cut -d: -f6)"
APP="$HOME_DIR/dokplaypi"
UNIT=/etc/systemd/system/dokplaypi.service

if [ "${1:-}" = "--uninstall" ]; then
  say "Removing Dokplaypi"
  systemctl disable --now dokplaypi 2>/dev/null || true
  rm -f "$UNIT"; systemctl daemon-reload
  if [ "${2:-}" = "--purge" ]; then
    if command -v docker >/dev/null; then
      docker ps -aq --filter name=dokplaypi | xargs -r docker rm -f
      docker volume ls -q --filter name=dokplaypi | xargs -r docker volume rm
      docker network ls -q --filter name=dokplaypi | xargs -r docker network rm
    fi
    rm -rf "$APP"
  else
    rm -rf "$APP/dokplaypi" "$APP/web" "$APP/previous" "$APP/tools"
  fi
  say "Done"; exit 0
fi

case "$(uname -m)" in
  aarch64|arm64) ARCH=arm64 ;;
  *) die "Dokplaypi needs a 64-bit ARM OS (found $(uname -m)). Flash Raspberry Pi OS Lite (64-bit)." ;;
esac

export DEBIAN_FRONTEND=noninteractive
say "Installing system packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl avahi-daemon avahi-utils iproute2 >/dev/null

if ! command -v docker >/dev/null; then
  say "Installing Docker (this takes a few minutes on a Pi Zero)"
  curl -fsSL https://get.docker.com | sh >/dev/null
fi
systemctl enable --now docker avahi-daemon >/dev/null
usermod -aG docker "$OWNER"

# Pi Zero 2 W has 512 MB: make sure there is some swap for image pulls.
if [ "$(awk '/SwapTotal/ {print $2}' /proc/meminfo)" -lt 200000 ] && command -v dphys-swapfile >/dev/null; then
  say "Enabling 512 MB swap"
  sed -i 's/^#\?CONF_SWAPSIZE=.*/CONF_SWAPSIZE=512/' /etc/dphys-swapfile
  dphys-swapfile setup >/dev/null && dphys-swapfile swapon
fi

LAN_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}' | head -n1)"
[ -n "$LAN_IP" ] || die "no network connection: connect the Pi to Wi-Fi first"

say "Downloading Dokplaypi ($VERSION)"
if [ "$VERSION" = latest ]; then
  URL="https://github.com/$REPO/releases/latest/download/dokplaypi-linux-$ARCH.tar.gz"
else
  URL="https://github.com/$REPO/releases/download/$VERSION/dokplaypi-linux-$ARCH.tar.gz"
fi
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
curl -fsSL "$URL" -o "$TMP/app.tar.gz" || die "download failed: $URL"
mkdir -p "$TMP/x"; tar -C "$TMP/x" -xzf "$TMP/app.tar.gz"
[ -x "$TMP/x/dokplaypi" ] && [ -d "$TMP/x/web" ] || die "release archive is incomplete"

systemctl stop dokplaypi 2>/dev/null || true
install -d -m 755 -o "$OWNER" -g "$OWNER" "$APP"
install -d -m 700 -o "$OWNER" -g "$OWNER" "$APP/data"
install -d -m 755 -o "$OWNER" -g "$OWNER" "$HOME_DIR/media"
rm -rf "$APP/web"
install -m 755 -o "$OWNER" -g "$OWNER" "$TMP/x/dokplaypi" "$APP/dokplaypi"
cp -R "$TMP/x/web" "$APP/web"; chown -R "$OWNER:$OWNER" "$APP/web"

say "Creating the systemd service"
cat >"$UNIT" <<EOF
[Unit]
Description=Dokplaypi dashboard
After=docker.service network-online.target avahi-daemon.service
Wants=docker.service network-online.target avahi-daemon.service

[Service]
User=$OWNER
SupplementaryGroups=docker
WorkingDirectory=$APP
ExecStart=$APP/dokplaypi --lan $LAN_IP:$PORT --proxy $LAN_IP:80 --media $HOME_DIR/media
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=always
RestartSec=5
StandardOutput=append:$APP/dokplaypi.log
StandardError=append:$APP/dokplaypi.log

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now dokplaypi >/dev/null

say "Waiting for the dashboard"
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "http://$LAN_IP:$PORT/api/session" && break
  sleep 1
done
curl -fsS -o /dev/null "http://$LAN_IP:$PORT/api/session" \
  || die "service did not start; see $APP/dokplaypi.log"

if [ ! -s "$APP/data/account.json" ]; then
  if [ -r /dev/tty ] && [ -w /dev/tty ] && [ -z "${DOKPLAYPI_NO_PROMPT:-}" ]; then
    say "Create the administrator account (password: 12+ characters)"
    until sudo -u "$OWNER" "$APP/dokplaypi" reset-password --data "$APP/data" </dev/tty; do
      echo "Try again."
    done
  else
    echo "Create the admin account later with:  $APP/dokplaypi reset-password --data $APP/data"
  fi
fi

HOST="$(hostname)"
say "Dokplaypi is running"
echo "    http://$HOST.local    (or http://$LAN_IP)"
echo "    Update: run this installer again. Uninstall: sudo bash install.sh --uninstall"
