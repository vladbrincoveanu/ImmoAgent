#!/usr/bin/env bash
# One-time handoff for the three live factory user targets and the LOCAL backup.
set -euo pipefail
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
umask 077
cd "$(dirname "$0")"
[[ $EUID == 0 ]]
uid=$(id -u factory)
runtime=/run/user/$uid
base=/var/lib/immo-jobs
state=/home/factory/.local/state/immoagent
config=/home/factory/.config/immoagent
groups=(purchases availability standalone)
units=(immoagent-{purchases,availability,standalone}.target)
timers=(immoagent-{quick,deep,recovery,availability,availability-recovery,rent,umland,houses}.timer)
as_worker() (cd / && runuser -u factory -- env XDG_RUNTIME_DIR="$runtime" GH_PROMPT_DISABLED=1 "$@")
userctl() { as_worker systemctl --user "$@"; }
jobs() { k3s kubectl -n immo-jobs "$@"; }
step() {
    echo "$1"
    printf '%s\n' "$1" > /run/immo-k3s-jobs.status
    chmod 0644 /run/immo-k3s-jobs.status
}
# Don't race the user operator's activate, rollback or release changes.
exec 9< "$runtime/immoagent-cutover.lock"
flock -xn 9
[[ ! -e $base && ! -e /etc/systemd/system/immo-top5.path ]]
[[ ! -e "$config/live" ]]
for group in "${groups[@]}"; do
    [[ -f "$config/live-$group" && ! -e "$config/k3s-$group" ]]
done
for unit in "${units[@]}" "${timers[@]}"; do userctl is-active --quiet "$unit"; done
for unit in "${units[@]}"; do userctl is-enabled --quiet "$unit"; done
systemctl is-enabled --quiet immo-backup.timer
systemctl is-active --quiet immo-backup.timer
[[ $(cat /etc/immo-mongod/restic.env) == RESTIC_REPOSITORY=/var/lib/immo-backup/restic ]]
for workflow in purchase-quick scrapeJob daily-revalidation transfer-rents umland-scan run_top5; do
    expected=disabled_manually
    if [[ $workflow == run_top5 ]]; then expected=active; fi
    [[ $(as_worker gh api "repos/vladbrincoveanu/ImmoAgent/actions/workflows/$workflow.yml" --jq .state) == "$expected" ]]
done
revision=$(cat BASE_REVISION)
[[ $revision =~ ^[0-9a-f]{40}$ ]]
step 'Importing the verified worker image'
gzip -dc worker.tar.gz | k3s ctr images import -
k3s ctr images ls -q | grep -Fx "docker.io/library/immo-worker:$revision"
idle() {
    local running
    running=$(userctl list-units --plain --no-legend --no-pager --state=active,activating,deactivating 'immoagent-*.service') || return 1
    [[ -z "$running" ]]
}
wait_for_gap() {
    step 'Waiting for a gap between workers and backups'
    until idle && [[ $(date -u +%M) =~ ^(0[0-3]|1[0-3]|2[0-3]|3[0-3]|4[6-9]|5[0-1])$ ]] &&
        [[ ! $(date -u +%H) =~ ^0[12]$ && $(systemctl show -p ActiveState --value immo-backup.service) == inactive ]]; do
        (( SECONDS < 21600 )) || exit 1
        sleep 10
    done
}
wait_for_gap
step 'Checking the Gateway installer'
bash gateway.sh
step 'Checking K3s worker access and encrypted backup'
bash prepare.sh "$revision" "$uid"
wait_for_gap
install -m 0644 immo-top5.{service,path} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now immo-top5.path
systemctl is-active --quiet immo-top5.path
# Safe to restore the previous owners only before contacting the CronJob API.
restore() {
    for group in "${groups[@]}"; do
        if [[ -f "$config/k3s-$group" ]]; then
            as_worker mv -T "$config/k3s-$group" "$config/live-$group"
        fi
    done
    systemctl enable --now immo-backup.timer
    userctl enable --now "${units[@]}"
    userctl start "${timers[@]}"
    step 'Stopped before CronJob creation. Original schedules restored.'
}
trap restore EXIT
step 'Stopping previous schedules'
userctl stop "${timers[@]}"
for group in "${groups[@]}"; do
    as_worker mv -T "$config/live-$group" "$config/k3s-$group"
done
idle
userctl disable --now "${units[@]}"
systemctl disable --now immo-backup.timer
idle
for unit in "${units[@]}" "${timers[@]}"; do [[ $(userctl show -p ActiveState --value "$unit") == inactive ]]; done
[[ $(systemctl show -p ActiveState --value immo-backup.service) == inactive ]]
[[ $(systemctl show -p ActiveState --value immo-backup.timer) == inactive ]]
for stamp in last-full-scan last-availability; do
    if [[ -f $state/$stamp ]]; then as_worker touch -r "$state/$stamp" "$base/work/$stamp"; fi
done
existing=$(jobs get cronjobs -o name)
[[ -z "$existing" ]]
trap - EXIT
step 'Creating CronJobs. Inspect immo-jobs before any rollback.'
jobs create -f "$base/cron.json"
jobs get cronjobs
count=$(jobs get cronjobs -o name | wc -l)
[[ $count == 10 ]]
systemctl is-active --quiet k3s
systemctl is-active --quiet immo-db-tls
step 'Verified 10 K3s CronJobs, worker read, encrypted backup and old timers inactive.'
