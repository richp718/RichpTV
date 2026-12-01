#!/usr/bin/env bash
# AUX33 Streamer installer / updater.
# Run on a fresh Ubuntu 22.04 or 24.04 server as root. Running it again updates
# the software and keeps your settings and recordings.
#
# Optional settings (put them before the command, or in the server's "User data" box):
#   AUX33_PASSWORD   control page password (otherwise one is made up for you)
#   AUX33_DOMAIN     your own web address, e.g. stream.richpproductions.com
#   AUX33_TIMEZONE   e.g. America/New_York, America/Chicago, America/Los_Angeles
set -euo pipefail

REPO="${AUX33_REPO:-https://github.com/richp718/RichpTV.git}"
BRANCH="${AUX33_BRANCH:-main}"
HOME_DIR=/opt/aux33
SRC="$HOME_DIR/src"
APP="$SRC/aux33-streamer"

say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
rand() { head -c 1000 /dev/urandom | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }

if [ "$(id -u)" -ne 0 ]; then echo "Please run as root (sudo)."; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

say "Installing Docker (if needed)"
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y ca-certificates curl git
  curl -fsSL https://get.docker.com | sh
fi
command -v git >/dev/null 2>&1 || { apt-get update -y && apt-get install -y git; }
systemctl enable --now docker >/dev/null 2>&1 || true

say "Downloading AUX33 Streamer ($BRANCH)"
mkdir -p "$HOME_DIR"
if [ -d "$SRC/.git" ]; then
  git -C "$SRC" fetch --depth 1 origin "$BRANCH"
  git -C "$SRC" checkout -q -B "$BRANCH" FETCH_HEAD
else
  git clone --depth 1 --branch "$BRANCH" "$REPO" "$SRC"
fi
cd "$APP"

if [ ! -f .env ]; then
  say "Creating settings"
  IP="$(curl -4 -fsS --max-time 10 https://api.ipify.org || curl -4 -fsS --max-time 10 https://ifconfig.me || hostname -I | awk '{print $1}')"
  HOST="${AUX33_DOMAIN:-$(echo "$IP" | tr . -).sslip.io}"
  cat > .env <<EOF
ADMIN_PASSWORD=${AUX33_PASSWORD:-$(rand 12)}
INGEST_KEY=$(rand 16)
INTERNAL_SECRET=$(rand 40)
PUBLIC_HOST=$HOST
PUBLIC_IP=$IP
TZ=${AUX33_TIMEZONE:-America/New_York}
NAS_USER=nas
NAS_PASSWORD=$(rand 20)
EOF
  chmod 600 .env
fi
mkdir -p data recordings

say "Opening firewall ports (web 80/443, RTMP 1935, SRT 8890/udp)"
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  ufw allow 1935/tcp >/dev/null; ufw allow 8890/udp >/dev/null
fi

say "Starting AUX33 Streamer (first time takes 2-4 minutes)"
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null 2>&1 || true

# shellcheck disable=SC1091
set -a; . ./.env; set +a
cat > /root/AUX33-LOGIN.txt <<EOF
AUX33 Streamer is running.

Control page:  https://$PUBLIC_HOST
Password:      $ADMIN_PASSWORD

(The YoloBox addresses are on the control page under Settings.)
To change the password, edit $APP/.env and run this installer again.
EOF
chmod 600 /root/AUX33-LOGIN.txt
say "Done"
cat /root/AUX33-LOGIN.txt
