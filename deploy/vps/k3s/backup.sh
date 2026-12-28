#!/bin/sh
# Run only against the existing encrypted local repository. A failed
# mongodump must never produce a successful snapshot or run retention.
set -eu
umask 077
export GOMAXPROCS=2 RESTIC_REPOSITORY=/repository RESTIC_PASSWORD_FILE=/credentials/password
# A killed pod can leave a stale lock behind. Keep live locks intact.
restic --no-cache unlock
restic --no-cache backup --host immo-vps --stdin-filename mongo.archive.gz \
    --stdin-from-command -- mongodump --config=/credentials/backup.json --oplog --gzip --archive --quiet
restic --no-cache check --read-data
# This repository contains only MongoDB archives. Include the old systemd host.
restic --no-cache forget --group-by paths --keep-daily 14 --prune
