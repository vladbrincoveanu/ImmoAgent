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

## Co-op alerts and mail

This is a separate handoff. Keep the external dispatch trigger available for
rollback. Leave the listing schedules and Top 5 reports alone. Wait for any
listing migration to finish. Both operators use the same lock.

Before activation, check for `/opt/immoagent/current/deploy/vps/handoff.sh`.
If installed, retire this older systemd entry point or update it from the
reviewed release. Confirm the operator refuses legacy rollback when
`~/.config/immoagent/k3s-main` exists. Older copies can re-enable GitHub
while K3s is sending.

Use the reviewed main-branch image and scripts as above, including `units.py`.
Place `worker.tar.gz` and `BASE_REVISION` beside `coop.py` in the verified
administrator release. Check the node has room for the image. Only the operator
needs access to the GitHub CLI. The pods use the local database connection and
have no host directories or service account token.

### One-time deployment from GitHub Actions

Use this route when the eight existing Telegram and mail values live in
Actions. Leave the external poll trigger running. The hosted runner has no
SSH or Kubernetes credentials. The administrator starts a single waiting
operator on the VPS and the repository owner approves the deployment on GitHub.

1. In GitHub **Settings → Environments**, create `coop-k3s`. Limit deployments
   to the `main` branch, make the repository owner the required reviewer and
   allow self-review so the owner can dispatch and approve. Disable protection
   rule bypass. Keep the existing repository secrets in place.
2. From the verified, root-owned release matching the current `main` commit,
   run these commands as administrator. Use the same search overrides as the
   local path below if needed.

   ```sh
   bash deploy/vps/k3s/install-kubeseal.sh &&
   systemd-run --collect --unit=immo-k3s-coop --property=LimitCORE=0 \
     --property=RuntimeDirectory=immo-k3s-coop --property=RuntimeDirectoryMode=0700 \
     /usr/bin/python3 -IBu "$PWD/deploy/vps/k3s/coop.py" approved
   cat /run/immo-k3s-coop.status
   ```

3. When the status shows the waiting release, copy the public certificate
   after `COOP_K3S_CERT=` into the **environment variable** `COOP_K3S_CERT`
   for `coop-k3s`. Keep the private key on the VPS. The operator waits up to
   30 minutes and removes the temporary key when it finishes waiting.
4. As owner, run **Deploy co-op to K3s** on `main` with the fingerprint
   printed by the VPS. Under **Review deployments**, compare the run's commit
   and fingerprint with the administrator console before approving `coop-k3s`.
   Only approve a deployment you started.
5. Once the workflow finishes, remove the public variable. Follow the
   operator status and check the workloads below. GitHub success
   means the sealed manifest was published. Only the VPS can confirm activation.
   If approval times out or validation fails, start again with a fresh certificate
   and a new dispatch. Reruns are rejected.

The public repository retains a [strict SealedSecret](https://github.com/bitnami/sealed-secrets#scopes)
artifact for one day. It is encrypted for `immo-coop/coop`. The operator checks
the release, owner approval and archive digest directly with GitHub before
opening it locally using the pinned kubeseal CLI. It accepts only the expected
eight values and adds the database connection locally. No controller is required.

### Local credentials

For a deployment without Actions, provision one encrypted systemd credential per setting under
`~/.config/immoagent/credentials`. For each key use `systemd-creds --user
encrypt --name=KEY - ~/.config/immoagent/credentials/KEY` with private input
on stdin. Keep values out of the command line. Use the existing settings.

- The feeds need `TELEGRAM_MAIN_BOT_TOKEN`, `TELEGRAM_COOP_CHANNEL_ID`,
  `TELEGRAM_PRIVATE_COOP_CHANNEL_ID` and `COOP_CHANNEL_ALERT_OWNERS`.
- Both feeds and mail use `SMTP_USER` and `SMTP_PASSWORD` from the waitlist
  mailbox. Only mail gets `WAITLIST_OWNER_EMAIL` and the dashboard's current
  `MCP_MAIL_QUEUE_KEY`. A different key can strand existing mail.

Both feeds use their default searches unless configured. If the GitHub workflow
uses a repository variable for `MYGEWO_SEARCH_URL` or
`WILLHABEN_PRIVATE_COOP_MAX_FEED_URLS`, pass its current value with
`--setenv=NAME=VALUE` to `systemd-run`. As administrator, run once from the
verified release root.

```sh
systemd-run --collect --unit=immo-k3s-coop /usr/bin/python3 -IBu "$PWD/deploy/vps/k3s/coop.py" activate
cat /run/immo-k3s-coop.status
journalctl -fu immo-k3s-coop
```

### Verify either deployment

A preflight Job checks database permissions, SMTP authentication and posting
rights on both channels without sending a message. The installer then disables
only `coop-fast-poll.yml` and waits for existing runs to finish. Each single-replica
Deployment must complete a poll before the mail and transfer CronJobs start.
Check both feeds, the first mail run and the next transfer sweep.

```sh
k3s kubectl -n immo-coop get deployments,cronjobs,jobs,pods
k3s kubectl -n immo-coop logs deploy/mygewo --tail=20
k3s kubectl -n immo-coop logs deploy/willhaben --tail=20
```

Both loops target 30 seconds between starts around the clock, with backoff
after failures. Mail runs every minute. Transfers get a broader hourly sweep
and an extra one at half past from 06 through 20 UTC Monday through Saturday.
Check the [delivery target](../README.md#timing) separately from poll health.

Reserve the entire `immo-coop` namespace for this release. On failure the
installer removes it and waits for shutdown before restoring GitHub. For a
manual rollback after a successful switch, run from the same directory.

```sh
systemd-run --collect --unit=immo-coop-rollback /usr/bin/python3 -IBu "$PWD/deploy/vps/k3s/coop.py" rollback
```

After an interruption check the namespace, operator marker
`~/.config/immoagent/k3s-main`, service journal and GitHub workflow. If namespace
deletion failed or timed out, confirm all co-op workloads have stopped before
enabling GitHub. If GitHub failed after namespace deletion, repeat the K3s
rollback with the marker intact. Verify the next dispatch and mail run.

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
