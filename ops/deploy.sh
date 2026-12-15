#!/bin/sh
# Builds one OS app from this checkout and makes it the one served, as shop.work's ops do:
#   MOTE_HOME=/srv/mote sh ops/deploy.sh id      (or: mail)
# then, as root: systemctl restart os-id   (or: os-mail)
# Each app is /srv/os/<app>/current -> builds/<id>, run by ops/os-<app>.service on its port, with
# its data in /srv/os/<app>/data. The tunnel sends its hostname to that port (ops/README.md).
set -e
app="$1"
case "$app" in id|mail) ;; *) echo "usage: deploy.sh id|mail"; exit 2;; esac
cd "$(dirname "$0")/.."
mote=${MOTE_BIN:-${MOTE_HOME:-$HOME/mote}/compiler/target/release/mote}
root=${OS_ROOT:-/srv/os}/$app
id="$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD 2>/dev/null || echo local)"
mkdir -p "$root/builds" "$root/data"
"$mote" build "apps/$app/app.mote" --out "$root/builds/$id" >"$root/builds/$id.log" 2>&1 || { tail -20 "$root/builds/$id.log"; exit 1; }
ln -sfn "$root/builds/$id" "$root/current"
echo "built $app: $id"
