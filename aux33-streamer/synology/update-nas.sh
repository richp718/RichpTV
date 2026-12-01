#!/bin/bash
# AUX33 — update the Synology copy straight from GitHub (run from DSM Task Scheduler as root).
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
rm -rf "$D/app" && cp -r "$NEW/app" "$D/app"
mkdir -p "$D/mediamtx" && cp "$NEW/mediamtx/mediamtx.yml" "$D/mediamtx/mediamtx.yml"
echo "Files updated:"; ls "$D/app/src"
[ -n "$TEST_DIR" ] && exit 0
cd "$D/synology"
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi
$DC -p aux33 build app
$DC -p aux33 up -d
echo "DONE - AUX33 updated and restarted $(date)"
