#!/usr/bin/env bash
# Run once as root from a verified, private release. Does not stop any timers.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
revision=${1:?worker revision}
uid=${2:?worker uid}
root=/var/lib/immo-jobs
secrets=/etc/immo-mongod
old=/var/lib/immo-backup/restic
k() { k3s kubectl -n immo-jobs "$@"; }
[[ $EUID == 0 && ! -e $root && ! -L $root && $uid != 10003 ]]
namespace=$(k get ns immo-jobs --ignore-not-found -o name)
[[ -z "$namespace" ]]
test -x /usr/bin/restic
test -s "$secrets/MONGODB_URI"
test -s "$secrets/restic.password"
test -s "$secrets/backup.json"
test -s "$old/config"
mkdir -m 0711 "$root"
python3 -IB render.py "$revision" "$uid" cron > "$root/cron.json"
python3 -IB render.py "$revision" "$uid" verify > "$root/verify.json"
install -d -m 0700 -o "$uid" -g "$uid" "$root/work" "$root/work/log"
# Preserve the original repository for rollback. Never initialize over it.
cp -a --reflink=auto "$old" "$root/repository"
chown -R 10003:10003 "$root/repository"
chmod 0700 "$root/repository"
k create namespace immo-jobs
k create secret generic worker --from-file="$secrets/MONGODB_URI"
k create secret generic backup --from-file="$secrets/backup.json" --from-file="password=$secrets/restic.password"
k create --dry-run=server -f "$root/cron.json"
k create -f "$root/verify.json"
for job in verify-dbcheck verify-backup; do
    until [[ $(k get job "$job" -o jsonpath='{.status.succeeded}') == 1 ]]; do
        if [[ $(k get job "$job" -o jsonpath='{.status.failed}') -gt 0 || $SECONDS -gt 600 ]]; then
            echo "Inspect $job. No schedules started." >&2
            exit 1
        fi
        sleep 3
    done
done
echo 'Verified the worker and a new encrypted backup from K3s.'
