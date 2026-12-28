# Move the immo database from Atlas to the VPS

This is an offline copy. Time a read-only Atlas dump to protected storage
before scheduling downtime. Allow for the dump, restore, index builds, recovery
drill and two full reads of Atlas over the network. A local rehearsal cannot
predict the transfer time. Atlas stays intact. A single voting member
supports transactions and change streams but has no automatic failover. A VPS
outage also takes the dashboard's database offline. Keep the worker scheduler
handoff separate. Its rollback stops services named `immoagent-*`.

## Stage without changing clients

For the single-node Kubernetes deployment, follow [Install K3s and MongoDB](k3s/README.md),
then return to [remote access](#prove-remote-access-before-downtime). Choose one
installation method. Both use the same local port and credentials directory.

### Standalone systemd alternative

Use a reviewed, root-owned [worker release](../README.md) with its Python
environment, or stage the same tree and Python requirements separately. Install
verified [MongoDB 8.0 binaries](https://www.mongodb.com/docs/community-platform-support/)
and [Database Tools](https://www.mongodb.com/docs/database-tools/) as
`/usr/local/bin/{mongod,mongodump,mongorestore}`. Tested with 8.0.40 and
100.20.1. Install restic with `--stdin-from-command` support at `/usr/bin/restic`.
Check free space for the archive, restored data, indexes, 1 GiB oplog, journal
and growth. Monitor disk usage, memory, service failures and backup age.

On a fresh host, check that port 27018 and the service and state paths are
unused. Keep untrusted local users and forwarding proxies out during initial
setup. Run in a shell that stops on errors.

```sh
set -eu
release=/opt/immoagent/current
dir=$release/deploy/vps/mongodb
python=$release/venv/bin/python
sudo mkdir -m 700 /etc/immo-mongod
sudo sh -ec 'umask 077; openssl rand -base64 512 > /etc/immo-mongod/replica.key'
sudo systemd-analyze verify "$dir"/immo-*
sudo install -m 644 "$dir"/immo-* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now immo-mongod.service
sudo "$python" -I -B "$dir/migrate.py" init
```

The service keeps state in `/var/lib/immo-mongod` and only listens on
`127.0.0.1:27018`. Initialization uses the [localhost exception](https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-with-keyfile-access-control/).
Escrow the root-only files in `/etc/immo-mongod` securely. The operator URI
and backup configuration must never be given to applications. The generated
`MONGODB_URI` grants read/write access to `immo` only. If interrupted, inspect
the replica state and saved credentials before proceeding. Never regenerate
keys on an existing installation.

## Prove remote access before downtime

The Vercel dashboard and GitHub jobs cannot use VPS loopback. Keep the
MongoDB port closed externally. For remote clients use a private route or
a TCP proxy that requires mutual TLS. Bind only the intended interface. The server
certificate needs a SAN matching the exact hostname or IP in the remote
URI. Use a dedicated client CA, issue separate client certificates for
each service and track certificate expiry.

```haproxy
listen immo
    mode tcp
    bind 10.0.0.2:27019 ssl crt /etc/haproxy/db.pem ca-file /etc/haproxy/clients.crt verify required ssl-min-ver TLSv1.2
    timeout connect 5s
    timeout client 10m
    timeout server 10m
    server local 127.0.0.1:27018
```

Keep `MONGODB_URI` and `MONGODB_TLS` together in each production secret store.
Use service-specific MongoDB users scoped to `immo`, the proxy address,
`tls=true` and `directConnection=true` because the replica advertises localhost.
For `MONGODB_TLS`, base64 encode a UTF-8 JSON object with three PEM strings.
Use `ca` for the server CA, `cert` for the client certificate and `key` for its
private key. Treat the entire bundle as a secret. Remote Python jobs use
Linux anonymous file descriptors. Leave this variable unset on Atlas and
loopback. Keep production credentials out of previews.

For a populated target, put a dedicated read-only URI and certificate bundle in
`MONGODB_PROBE_URI` and `MONGODB_PROBE_TLS` temporarily. Run the MongoDB on K3s
workflow manually on main to verify a read from a hosted runner. Remove the
probe secrets after verification. Check access from the dashboard runtime
separately. Verify that a client without a valid certificate is blocked.

## Copy and switch

1. Save each old URI privately for rollback. Use a read-only Atlas credential
   for all of `immo` with `authSource=admin`. Allow the VPS as a source in Atlas.
   Confirm the expected cluster and that all application data is in `immo`.
   The copier expects regular collections, including a nonempty `listings`.
2. Pause dashboard traffic including old deployments, webhooks, cron and
   external dispatch. Record enabled workflows and disable and drain every
   database consumer, including reusable callers. Find them with
   `git grep -l MONGODB_URI -- .github/workflows` (CI uses test data).
   If workers are live, move `/etc/immoagent/live` aside, stop the target and
   its services and confirm they are inactive. For user services also move
   `~/.config/immoagent/live` and `~/.config/immoagent/live-standalone` aside
   as applicable. Stop the corresponding user targets, timers and services.
   Check `systemctl --user list-units 'immoagent*'` as the worker owner. The
   copy guard checks only the system marker. Keep all writers off through
   verification. [Atlas Free has no oplog dump](https://www.mongodb.com/docs/atlas/unsupported-commands/).
3. Run the copy once. Enter the Atlas URI at the hidden prompt or pipe it on
   stdin from a secret manager. Never pass it in arguments. The script refuses
   an occupied destination and keeps a private, unencrypted archive under
   `/var/backups`. Protect it under the same retention policy as the database.

   ```sh
   sudo "$python" -I -B "$dir/migrate.py" copy --writers-stopped
   ```

4. Require a successful comparison of collection names, options, indexes,
   counts and SHA-256 hashes of raw BSON in ID order. If expiry sweeps raced,
   wait for both and rerun `verify` without copying. For other discrepancies
   keep clients on Atlas and investigate with a fresh isolated target.
   Complete the backup and recovery check below before switching.
5. While all clients are still paused, run
   `sudo "$python" -I -B "$dir/migrate.py" verify` one last time. Do this before
   any dashboard requests or deployment. Even viewing an offer can write
   counters or update a listing.
6. Set the remote `MONGODB_URI` and matching `MONGODB_TLS` for GitHub Actions and Vercel production and
   redeploy. Give stopped VPS workers the local `MONGODB_URI` via
   [configure.py](../configure.py) for system units. For user units, replace
   the encrypted `MONGODB_URI` in the worker account's credential store
   using `systemd-creds --user`. Keep all other keys, particularly the
   mail queue key. Run the worker preflight and check the new dashboard.
   Expect writes on the VPS from here on. Keep old deployments fenced.
   Reopen traffic and resume only the previously active schedulers. Check a
   saved search transaction, live listing updates, queue progress and the
   next scrape. Check Atlas directly for unexpected writes.

**Rollback.** Before new writes, restore every URI and TLS setting, redeploy and resume the old
schedulers. After any new writes, pause all consumers again and preserve both
databases. Reconcile changes, including delivery claims, into a verified
writable target with sufficient space before switching. Reverting to stale
Atlas data can lose accounts or resend notifications.

## Backups and recovery

Use an off-host restic backend configured through environment variables
such as S3 or REST. The backup service cannot read SSH keys in a home
directory. Store `RESTIC_REPOSITORY`
and backend settings in `/etc/immo-mongod/restic.env`, and the repository
password separately in `/etc/immo-mongod/restic.password` (root-only, 0600).
Escrow recovery access independently of the VPS. Run
`sudo systemctl start immo-backup.service`. The [backup command](https://restic.readthedocs.io/en/stable/040_backup.html#reading-data-from-a-command)
streams a full dump with the [oplog](https://www.mongodb.com/docs/database-tools/mongodump/#std-option-mongodump.--oplog).
On an isolated recovery host with the repository configured and a **fresh**
replica set, test the snapshot using a protected restore config file.

```sh
set -euo pipefail
restic check --read-data
restic dump latest /mongo.archive.gz |
  mongorestore --config=/secure/recovery.yaml --gzip --archive --oplogReplay --stopOnError
```

Compare the recovered data, test logins and transaction support, then enable
`sudo systemctl enable --now immo-backup.timer` on the VPS. It runs daily at
02:15 UTC. Set retention and failure alerts for the repository and repeat the
restore drill regularly. A daily schedule can lose up to a day of writes.
