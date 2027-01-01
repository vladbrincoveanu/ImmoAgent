# ImmoAgent workers on one VPS

The systemd target owns the two co-op feeds, queued mail and listing scrapes.
The [dashboard](web/README.md) has its own services. Workers use the same MongoDB database and
delivery ledgers as the dashboard. Worker installation opens no inbound port.
Moving [MongoDB from Atlas to the VPS](mongodb/README.md) is a separate
operation. Keep the current database URI until that cutover.

## Cleaning development builds

The workspace owner's systemd timer checks every six hours at 03:12, 09:12,
15:12 and 21:12 UTC. It runs at low priority and catches up after downtime.
It only removes generated `dashboard/node_modules` and `dashboard/.next` in
clean, idle Git worktrees linked to `~/projects/ImmoAgent`. It checks direct
children of `~/.t3/worktrees/ImmoAgent`, `~/worktrees`, `~/projects` and the
repository's `scratchpad/worktrees`. Merged and unmerged branches qualify.
The main checkout, worktrees, source files, databases and backups stay in place.

The cleaner waits at least 24 hours after changes to the checkout metadata
or build output. It skips worktrees with local changes, locks, active
processes or shared builds. Use `git worktree lock <path>` to keep a build
indefinitely and `git worktree unlock <path>` to allow cleanup again.
Run `npm ci` in `dashboard` to restore packages and `npm run build` for a new build.

From a reviewed checkout, preview the candidates and install as the workspace
owner. The timer runs a private copy independent of future branch changes.
The user manager must run at boot for unattended operation.

```sh
cd deploy/vps
/usr/bin/python3 -I -B clean_builds.py
install -Dm700 clean_builds.py "$HOME/.local/lib/immoagent/clean_builds.py"
install -Dm644 -t "$HOME/.config/systemd/user" immo-build-cleanup.service immo-build-cleanup.timer
systemctl --user daemon-reload
systemctl --user enable --now immo-build-cleanup.timer
systemctl --user list-timers immo-build-cleanup.timer
```

Inspect runs with `journalctl --user -u immo-build-cleanup.service`.
Stop future runs with `systemctl --user disable --now immo-build-cleanup.timer`.

## Timing

Times are UTC, so Vienna local time shifts with daylight saving.

| Work | Existing GitHub schedule | VPS schedule |
| --- | --- | --- |
| mygewo, newest Willhaben rentals | One external dispatch per minute, one poll at a time | Independent loops every 30 seconds, including overnight |
| Broader Willhaben transfers | Every 60th dispatch and fallback | Hourly, plus the half-hour at 06–20 Monday–Saturday |
| Quick purchase search | Hourly at 05–20, minute 47 | Twice hourly at 05–20, minutes 07 and 37 |
| Full purchases with both Top 5 reports | 06:17, 11:17, 15:17, 18:17 weekdays and 09:17 Saturday | Unchanged |
| Listing availability | Every four hours from 01:43 | Unchanged |
| Transfer rent verification | 04:17 daily | Unchanged |
| Umland and Vienna houses | 04:27 and 15:27 daily | Unchanged |
| Waitlist, queued keys and watch emails | With the co-op poll | Every minute at second 15 |

The fast loops wait for the previous pass to finish, respect publisher pacing
and back off on failure. New offers take priority over refreshing unchanged
rows. Quick checks skip a busy purchase slot. A full scan can wait for an
active quick scan. Every two hours independent recovery checks look for a
successful full purchase scan in the last 12 hours and an availability check
in the last six. A new host can run both. Failed scans leave the previous
success timestamps untouched.

A scheduled interval gives no guarantee of delivery. Use the feed logs to
inspect gaps between successful starts. To check the 95% target, count eligible
offers from their first appearance through acceptance by all required providers.
For a missing source timestamp, bound appearance between the last complete
negative poll and first observation. Keep late, undelivered and ambiguous
offers in the total and record coverage gaps. A test with simulated recipients
cannot establish production acceptance times.

## Install an inactive release

Use an operator with temporary sudo access and GitHub Actions write access to
`vladbrincoveanu/ImmoAgent`. This host needs systemd, Node, Python 3 and uv.
Keep the existing production jobs active during installation.

1. Review the release commit. From the repository root, package the application
   and worker tools from that commit. The archive excludes local edits,
   developer configuration and virtual environments. Use a new directory each time.

   ```sh
   base=$(git rev-parse HEAD)
   release=$(mktemp -d "$PWD/scratchpad/immo-release.XXXXXX")/app
   bash deploy/vps/stage.sh "$release" "$base"
   sudo bash "$release/deploy/vps/install.sh"
   ```

2. Supply the existing production settings privately. Interactive entry hides
   input. Empty fields keep their installed values. Automation can instead pipe
   a JSON object to the same command with `--stdin`. Never pass values in command
   arguments. The preflight requires all settings used by the live workflows.

   ```sh
   dir=/opt/immoagent/current/deploy/vps
   sudo python3 -I -B "$dir/configure.py"
   ```

   Use `MONGODB_URI`, `TELEGRAM_MAIN_BOT_TOKEN`, `TELEGRAM_MAIN_CHAT_ID`,
   `TELEGRAM_COOP_CHANNEL_ID`, `TELEGRAM_PRIVATE_COOP_CHANNEL_ID`,
   `COOP_CHANNEL_ALERT_OWNERS`, `WAITLIST_OWNER_EMAIL` and the dashboard's
   current `MCP_MAIL_QUEUE_KEY`. Map `WAITLIST_SMTP_USER` and
   `WAITLIST_SMTP_PASSWORD` to `SMTP_USER` and `SMTP_PASSWORD`. Replacing the
   queue key can strand existing mail. For Atlas, allow the VPS outbound address
   if required. Retain access for Vercel and remaining jobs.

3. Check connectivity and permissions with the existing GitHub schedules active.
   The check inspects MongoDB grants without writing data, authenticates to Gmail
   over STARTTLS and checks both co-op destinations. It verifies bot membership
   for direct chats and posting rights for broadcast channels, including Top 5
   when it uses a channel. It sends no messages.
   Check the operator can manage the six workflows before activating.

   ```sh
   sudo -v
   bash "$dir/handoff.sh" check
   ```

The installer creates the non-login `immoagent` account, root-owned releases
in `/opt/immoagent/releases` and root-only configuration in `/etc/immoagent`.
Services read credentials via `LoadCredential` and write state in
`/var/lib/immoagent`. Fast workers share 1.25 CPU cores and 1500 MiB of RAM.
Batch jobs share 1.5 cores and 2500 MiB. The production workers require the
root-owned `live` marker. Installing a release alone never creates it.

## Switch and verify

Run the handoff script as the authenticated operator. It uses sudo for system
changes. It first disables and drains `purchase-quick.yml`, `scrapeJob.yml`,
`daily-revalidation.yml`, `transfer-rents.yml` and `umland-scan.yml`. It keeps
`coop-fast-poll.yml` running until that group finishes, then disables and drains
the co-op workflow. Keep the external dispatch trigger configured during the
rollback window. The disabled workflow ignores dispatches. Once stable, pause
the external job if desired and restore it during rollback.

```sh
sudo -v
bash "$dir/handoff.sh" activate
systemctl list-timers 'immoagent-*' --no-pager
systemctl is-active immoagent-{mygewo,willhaben}.service
sudo journalctl -u immoagent-mygewo -u immoagent-willhaben -u immoagent-mail --since '10 minutes ago'
```

Check both feeds for successful polls, the mail queue for progress and the
next purchase scan for coverage. Compare normal, overnight and simultaneous
deep-scan periods. Each feed signals readiness after its first successful
pass. A partial mygewo crawl still processes available offers, but only a
complete crawl counts toward readiness and the logged interval. Check
individual delivery and coverage outcomes separately. The daily sale
price job, standalone daily ranking, outreach, dashboard warming and CI retain
their existing GitHub schedules. A VPS outage interrupts every migrated job.

## Return to GitHub

```sh
sudo -v
bash "$dir/handoff.sh" rollback
```

Rollback removes the marker and stops the entire target before enabling the
six workflows. If shutdown fails, leave GitHub disabled until shutdown can be
confirmed. If the handoff terminal dies, inspect both the target and GitHub
workflow states before starting another sender. Keep the ledgers and state
directory. To replace a release, roll back, install the new package, repeat the
checks and activate. Remove temporary administrator access when finished.
