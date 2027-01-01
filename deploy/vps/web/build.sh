#!/usr/bin/env bash
# Build the dashboard as a self-contained server. Needs no database and no secrets.
set -euo pipefail
cd "$(dirname "$0")/../../../dashboard"
out=${1:?Usage: build.sh OUTPUT.tar.gz}
revision=$(git rev-parse --verify 'HEAD^{commit}')
NEXT_PUBLIC_HOST=vps NEXT_TELEMETRY_DISABLED=1 npm run build
app=.next/standalone
[[ -f $app/server.js ]] || { echo 'Unexpected layout of the standalone build.' >&2; exit 1; }
cp -r public "$app/"
cp -r .next/static "$app/.next/"
# The build has no database, so these pages hold no homes. Next.js would serve them for the
# first minute after every start. Without them it renders the first request with live data.
rm "$app"/.next/server/app/{index,de,dashboard,dashboard/map}.{html,meta,rsc}
printf '%s\n' "$revision" | tee "$app/REVISION" > "$app/public/revision.txt"
tar -C "$app" --owner=0 --group=0 --sort=name -czf "$out" .
