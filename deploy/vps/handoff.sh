#!/usr/bin/env bash
# Run as the authenticated operator on the VPS. GitHub credentials stay out of systemd.
set -euo pipefail
repo=vladbrincoveanu/ImmoAgent
batch=(purchase-quick.yml scrapeJob.yml daily-revalidation.yml transfer-rents.yml umland-scan.yml)
workflows=("${batch[@]}" coop-fast-poll.yml)
dir=/opt/immoagent/current/deploy/vps
cd /
exec 9>"${XDG_RUNTIME_DIR:?}/immoagent-cutover.lock"
flock -n 9 || exit 1
if [[ -e "$HOME/.config/immoagent/k3s-main" ]]; then
    echo 'K3s owns co-op delivery. Use the K3s coop.py rollback command first.' >&2
    exit 1
fi

# A temporary release-specific helper can restrict sudo to these operations.
operator_admin() {
    if [[ -n ${IMMOAGENT_SUDO_HELPER:-} ]]; then
        sudo -n "$IMMOAGENT_SUDO_HELPER" "$@"
    else
        sudo -n "$@"
    fi
}
state() {
    gh api "repos/$repo/actions/workflows/$1" --jq .state
}
stop_vps() {
    operator_admin rm -f /etc/immoagent/live || return 1
    operator_admin systemctl disable --now immoagent.target || return 1
    # Include any timer or job that was started by hand before the target.
    operator_admin systemctl stop 'immoagent-*.timer' 'immoagent-*.service'
}
restore() {
    local failed=0
    for workflow in "$@"; do
        gh workflow enable "$workflow" --repo "$repo" || failed=1
    done
    return "$failed"
}
preflight() {
    operator_admin python3 -I -B "$dir/configure.py" --check
    operator_admin systemctl start immoagent-check.service
}
disable_and_drain() {
    local workflow active status deadline=$((SECONDS + 14400))
    for workflow in "$@"; do
        # A lost response doesn't mean GitHub left the workflow enabled.
        disabled+=("$workflow")
        gh workflow disable "$workflow" --repo "$repo"
        [[ $(state "$workflow") == disabled_manually ]]
    done
    # Never cancel a run that could already have sent or saved data.
    # A long run can be older than a full page of cancelled triggers.
    # Check running jobs last so we also catch work leaving the queue.
    for workflow in "$@"; do
        while :; do
            for status in requested waiting pending queued in_progress; do
                active=$(gh api "repos/$repo/actions/workflows/$workflow/runs?status=$status&per_page=1" --jq .total_count)
                [[ $active =~ ^[0-9]+$ ]]
                if ((active)); then break; fi
            done
            ((active)) || break
            echo "Draining $workflow"
            ((SECONDS < deadline)) || return 1
            operator_admin -v
            sleep 30
        done
    done
}

case "${1:-}" in
    check) preflight; exit ;;
    rollback)
        stop_vps
        restore "${workflows[@]}"
        exit ;;
    activate) ;;
    *) echo 'Usage: handoff.sh check|activate|rollback' >&2; exit 2 ;;
esac
operator_admin -v
if operator_admin test -e /etc/immoagent/live || systemctl is-active --quiet immoagent.target; then
    echo 'Workers already activated.' >&2
    exit 1
fi
preflight
for workflow in "${workflows[@]}"; do
    [[ $(state "$workflow") == active ]] || { echo "Unexpected state for $workflow" >&2; exit 1; }
done
disabled=()
started=0
rollback_on_failure() {
    # Never re-enable sending while any VPS worker might still be running.
    if ((started)) && ! stop_vps; then
        echo 'Unable to confirm VPS shutdown. GitHub workflows remain disabled.' >&2
        return 1
    fi
    restore "${disabled[@]}"
}
trap rollback_on_failure EXIT
trap 'exit 1' INT TERM
# Keep the fast poll running until even the longest purchase jobs have finished.
disable_and_drain "${batch[@]}"
disable_and_drain coop-fast-poll.yml
operator_admin -v
for workflow in "${workflows[@]}"; do [[ $(state "$workflow") == disabled_manually ]]; done
started=1
operator_admin touch /etc/immoagent/live
operator_admin systemctl enable --now immoagent.target
for unit in immoagent-{mygewo,willhaben}.service immoagent-{quick,deep,recovery,mail,sweep,availability,rent,umland,houses}.timer; do
    systemctl is-active --quiet "$unit"
done
trap - EXIT INT TERM
systemctl list-timers 'immoagent-*' --no-pager
