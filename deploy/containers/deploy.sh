#!/bin/sh
# Builds and deploys one or all OS apps to Cloudflare Workers / Workers Containers.
#
# Usage:
#   sh deploy/containers/deploy.sh <app|all> [--dry-run] [--cutover]
#
# By default (`wrangler.jsonc`), workers deploy to `*.workers.dev` (safe canary while Nebius is
# still live). Pass `--cutover` (or enable custom_domain routes in `wrangler.jsonc`) once secrets
# and PlanetScale DBs are in place and you are ready to attach `<app>.os.software`.
#
# Environment:
#   MOTE_BIN               path to mote binary (defaults to `mote` on PATH)
#   CLOUDFLARE_API_TOKEN   set in CI (locally `wrangler login` OAuth also works)
#   CLOUDFLARE_ACCOUNT_ID  96e91ad8b31ac3d1d60d9997aba09d73
set -eu

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOTE="${MOTE_BIN:-mote}"
TARGET="${1:-}"
[ -n "$TARGET" ] || { echo "Usage: deploy.sh <www|id|mail|carrier|chat|code|climb|vault|store|messenger|all> [--dry-run]"; exit 2; }
shift

DRY=""
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY="--dry-run" ;;
    *) echo "Unknown flag: $arg"; exit 2 ;;
  esac
done

ALL_APPS="www id mail carrier chat code climb vault store messenger"
if [ "$TARGET" = "all" ]; then
  APPS="$ALL_APPS"
else
  APPS="$TARGET"
fi

parse_check() {
  app="$1"; dir="$2"
  bun -e '
    import { existsSync, readFileSync } from "node:fs";
    const app = process.argv[1], dir = process.argv[2];
    const tr = new Bun.Transpiler({ loader: "js" });
    if (existsSync(`${dir}/index.html`)) {
      const html = readFileSync(`${dir}/index.html`, "utf8");
      for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
        if (/application\/json/.test(m[1])) continue;
        tr.scan(m[2]);
      }
    }
    if (existsSync(`${dir}/server/main.js`)) {
      tr.scan(readFileSync(`${dir}/server/main.js`, "utf8"));
    }
    console.log(`[parse ok] ${app}`);
  ' "$app" "$dir"
}

for app in $APPS; do
  cfg_dir="$ROOT/deploy/containers/$app"
  [ -f "$cfg_dir/wrangler.jsonc" ] || { echo "No wrangler.jsonc for app: $app"; exit 1; }
  echo "=== Building $app ==="
  "$MOTE" check "$ROOT/apps/$app/app.mote"
  rm -rf "$cfg_dir/dist"
  "$MOTE" build "$ROOT/apps/$app/app.mote" --out "$cfg_dir/dist"
  parse_check "$app" "$cfg_dir/dist"

  echo "=== Deploying $app ${DRY:+(dry-run)} ==="
  if ! (cd "$cfg_dir" && wrangler deploy $DRY); then
    if [ -n "$DRY" ]; then
      exit 1
    fi
    echo "=== Retrying $app deploy (first-time Worker propagation) ==="
    sleep 2
    (cd "$cfg_dir" && wrangler deploy)
  fi
done
