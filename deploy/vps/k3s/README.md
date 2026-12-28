# Single-node worker handoff

The Helsinki node runs MongoDB on loopback. The eight existing worker timers
become nine CronJobs because the weekday and Saturday deep scans have different
hours. The tenth CronJob runs the encrypted local backup at 02:15 UTC. The
database, TLS proxy, co-op alerts and mail stay where they are. A successful
deep scan leaves one pending file. The host's `immo-top5.path` dispatches the
existing Top 5 workflow with the factory account. A failed dispatch needs
manual reconciliation in Actions before any retry.

## Release and activation

Use the successful **MongoDB on K3s** main-branch run for the reviewed
commit. The workflow builds a clean image, tests the Gateway upgrade, reads
the disposable database, starts the scan browser and restores a fresh
encrypted snapshot. To build a later release manually, dispatch the workflow
on main with `build_jobs` selected. It never deploys to the VPS.

1. Check the workflow run's repository, event, commit and artifact digest.
   Extract `worker.tar.gz` from the matching `immo-worker-<commit>` artifact.
   Export `deploy/vps/k3s`, `deploy/vps/units.py` and
   `deploy/vps/mongodb/k3s/server.yaml` from that commit. Place the image and
   a `BASE_REVISION` file containing the full SHA beside `cutover.sh`.
2. Pack the release under `deploy/`. Copy the tar to a new root-only directory
   on the node. Verify its SHA-256 against the reviewed release before
   extracting. Never run a user-writable checkout as root.
3. Check `systemctl status immo-k3s-jobs` and `/run/immo-k3s-jobs.status`
   before starting. From the extracted root run once as administrator.

   ```sh
   systemd-run --unit=immo-k3s-jobs /bin/bash "$PWD/deploy/vps/k3s/cutover.sh"
   journalctl -fu immo-k3s-jobs
   ```

The installer locks the previous operator, checks the five disabled GitHub
schedules and waits for active scans to finish. It accepts the original
single-node config or its reviewed upgrade. It disables the unused K3s
Gateway chart with one restart and leaves the API on loopback. If Helm
needs an uninstall Job, bootstrap mode lets that Job reach the local API.
An unexpected chart or installed Gateway CRDs block this upgrade.

The worker and backup use separate Secrets in `immo-jobs`. Pods share host
networking for loopback and use the node resolver. Keep the node dedicated
and access to this namespace restricted. Workers share locks and timestamps
under `/var/lib/immo-jobs/work`. The backup uses UID 10003 and a private copy
of the original repository under `/var/lib/immo-jobs/repository`. The password
stays under `/etc/immo-mongod`. Restic checks all data before applying the
14-day policy. Losing this VPS can lose both the database and all local copies.

Only after both verification Jobs succeed does the installer stop the old
timers, retire their live markers, transfer recovery timestamps and create
the CronJobs. It never initializes MongoDB or changes the application URI.
Verify ten CronJobs, both completed verification Jobs, the next scheduled
runs and the latest snapshot. Check for failed Jobs and failed Top 5 dispatches.

```sh
k3s kubectl -n immo-jobs get cronjobs,jobs,pods
k3s kubectl -n kube-system get jobs
systemctl is-active k3s immo-db-tls immo-top5.path
restic --no-cache -r /var/lib/immo-jobs/repository --password-file /etc/immo-mongod/restic.password snapshots --latest 2
```

## Dashboard warm-up timer

GitHub skips many scheduled runs. `immo-warm.timer` therefore starts the
**Warm dashboard tabs** workflow at minute 50 of every odd hour in Vienna,
with sale alerts on. Alerts are queued from 07:00 Vienna time. The job stays
on GitHub because the Market report accepts only a GitHub identity. The timer works with the old timers and with the CronJobs;
`cutover.sh` does not install it. First merge the workflow's `alerts` input,
then run as administrator from the reviewed release:

```sh
install -m 0644 deploy/vps/k3s/immo-warm.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now immo-warm.timer
```

To stop it, run `systemctl disable --now immo-warm.timer`. GitHub's own schedule
stays as a fallback. Both can run on one day without repeating an alert.

## Interrupted handoff or rollback

Inspect the journal, Jobs, both timer owners and markers before deciding.
Do not rerun the installer. Before the create request it can restore the old
timers on a normal error. Once creation begins an API error can leave only
some schedules active. Leave their old owners disabled until reconciled.

1. As root suspend **every** CronJob, wait for all active Jobs and any
   pending Top 5 dispatch to finish, then disable the dispatch path.

   ```sh
   k3s kubectl -n immo-jobs get cronjobs -o name |
     while read -r job; do k3s kubectl -n immo-jobs patch "$job" --type merge -p '{"spec":{"suspend":true}}'; done
   k3s kubectl -n immo-jobs get cronjobs,jobs,pods
   ```

2. Confirm all schedules are suspended and all pods have terminated. Check
   GitHub for any pending report. Run `systemctl disable --now immo-top5.path`.
   Confirm the original repository is readable and enable
   `immo-backup.timer` again. Preserve the newer repository and its snapshots.
3. As factory copy the two recovery timestamps back with `touch -r` if
   present. Rename each retired `~/.config/immoagent/k3s-<group>` marker to
   `live-<group>` for purchases, availability and standalone. Run
   `systemctl --user enable --now immoagent-{purchases,availability,standalone}.target`
   in Bash and verify the eight timers. The old operator's rollback command
   would also start GitHub schedules. Keep those disabled.
