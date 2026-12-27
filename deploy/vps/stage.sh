#!/usr/bin/env bash
# Package code and deployment tools from the same commit, never the working tree.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
dest=${1:?Usage: stage.sh NEW_DIRECTORY [REVISION]}
revision=$(git rev-parse --verify "${2:-HEAD}^{commit}")
mkdir "$dest"
git archive "$revision" -- deploy/vps Project/Application Project/Domain Project/Integration Project/data \
    Project/run_coop.py Project/coop_worker.py \
    Project/run.py Project/run_top5.py Project/refresh_transfer_rents.py Project/requirements.txt \
    dashboard/data dashboard/public/vienna-districts.geojson dashboard/scripts/score-purchases.cjs \
    'dashboard/lib/*.js' 'dashboard/lib/*.json' | tar -xf - -C "$dest"
printf '%s\n' "$revision" > "$dest/BASE_REVISION"
