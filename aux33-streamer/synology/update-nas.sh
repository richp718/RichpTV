#!/bin/bash
# AUX33 — update the Synology copy straight from GitHub (run from DSM Task Scheduler as root).
# Keeps your password, time zone, settings and recordings.
D=/volume1/docker/aux33-streamer
[ -n "$TEST_DIR" ] && D="$TEST_DIR"
LOG="$D/update-log.txt"
exec > "$LOG" 2>&1
echo "AUX33 update started $(date)"
set -e
cd "$D"
rm -rf /tmp/aux33-update && mkdir -p /tmp/aux33-update
curl -fsSL -o /tmp/aux33-update/code.tar.gz https://codeload.github.com/richp718/RichpTV/tar.gz/refs/heads/claude/new-session-vhavih
tar -xzf /tmp/aux33-update/code.tar.gz -C /tmp/aux33-update --strip-components=1
NEW=/tmp/aux33-update/aux33-streamer
[ -f "$NEW/app/src/update.js" ] || { echo "Download looked wrong - nothing changed"; exit 1; }
rm -rf "$D/synology/app"
for part in app ai; do rm -rf "$D/$part" && cp -r "$NEW/$part" "$D/$part"; done
mkdir -p "$D/mediamtx" && cp "$NEW/mediamtx/mediamtx.yml" "$D/mediamtx/mediamtx.yml"
cp "$NEW/synology/update-nas.sh" "$NEW/synology/README.md" "$NEW/synology/VENUE.md" "$D/synology/" 2>/dev/null || true

# New project settings, keeping your password and time zone
C="$D/synology/docker-compose.yml"
OLDPW="$(grep -m1 'ADMIN_PASSWORD:' "$C" || true)"
OLDTZ="$(grep -m1 -E '^[[:space:]]*TZ:' "$C" || true)"
cp "$C" "$C.bak"
awk -v pw="$OLDPW" -v tz="$OLDTZ" '
  /ADMIN_PASSWORD:/ && pw != "" { print pw; next }
  /^[[:space:]]*TZ:/ && tz != "" { print tz; next }
  { print }' "$NEW/synology/docker-compose.yml" > "$C.new"
# no video chip shared with Docker on this NAS? then leave that part out
if [ ! -e /dev/dri ] && [ -z "$TEST_DIR" ]; then grep -v -e '^    devices:' -e '/dev/dri:/dev/dri' "$C.new" > "$C.tmp" && mv "$C.tmp" "$C.new"; fi
mv "$C.new" "$C"
mkdir -p "$D/synology/data/models" "$D/synology/recordings"
echo "Files updated:"; ls "$D/app/src"
grep -q 'ADMIN_PASSWORD: "change-me"' "$C" && echo "WARNING: password is still change-me - edit docker-compose.yml"
[ -n "$TEST_DIR" ] && exit 0
cd "$D/synology"
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC -p aux33 build
$DC -p aux33 up -d --remove-orphans
echo "DONE - AUX33 updated and restarted $(date)"
