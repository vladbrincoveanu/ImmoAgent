# Install K3s and MongoDB

Use a fresh single-node Linux host with systemd, x86-64, AVX and a private
administrative session. Keep the provider firewall closed to Kubernetes and
MongoDB traffic. Check that the [K3s networks and ports](https://docs.k3s.io/installation/requirements)
are free and that there is room for the database, indexes, journal, 1 GiB
oplog, archives and growth. Allow memory for the control plane, the 2 GiB
MongoDB limit and concurrent workers. Keep untrusted users, workloads and
forwarders off the host during the localhost bootstrap.

Stage a reviewed release with [stage.sh](../../stage.sh). Put a verified,
root-owned copy at `/opt/immo-db`, independent of worker releases. Install
uv, [Database Tools](https://www.mongodb.com/docs/database-tools/)
(`/usr/local/bin/mongodump` and `mongorestore`) and restic with
`--stdin-from-command` support at `/usr/bin/restic`. Only the backup units
run under systemd on the host alongside K3s. Leave the standalone
`immo-mongod.service` uninstalled.

Run once as root. The [installer](install.sh) checks both K3s downloads
against [pinned checksums](SHA256SUMS). It starts an empty replica member,
leaves the backup timer off and changes no client settings.

```sh
set -eu
cd /opt/immo-db
release=$PWD
dir=$release/deploy/vps/mongodb
python=$release/venv/bin/python
export UV_NO_CONFIG=1 UV_PYTHON_INSTALL_DIR=$release/python
uv python install 3.11 --no-bin
uv venv --managed-python --python 3.11 venv
uv pip install --python "$python" --only-binary=:all: -r Project/requirements.txt
uv pip check --python "$python"
media=$(mktemp -d)
version=v1.37.4%2Bk3s1
curl -fsSL "https://github.com/k3s-io/k3s/releases/download/$version/k3s" -o "$media/k3s"
curl -fsSL "https://raw.githubusercontent.com/k3s-io/k3s/$version/install.sh" -o "$media/install-k3s.sh"
bash "$dir/k3s/install.sh" "$media"
"$python" -I -B "$dir/migrate.py" init
k3s kubectl get nodes
k3s kubectl -n immo-db get pods,pvc
k3s secrets-encrypt status
ss -lntup
```

Check for one Ready node, a Bound claim, a Ready pod, enabled Secret
encryption and only loopback listeners for MongoDB, the API and kubelet.
The TCP probe checks the listener. Initialization separately requires a
writable primary and creates the operator, application and backup users.
Escrow `/etc/immo-mongod` privately. After any interruption, inspect
`journalctl -u k3s`, the pod, volume and credentials before continuing from
the last completed step. Use `k3s crictl ps -a` and `k3s crictl logs ID`
if the kubelet tunnel is unavailable. Never regenerate keys or reinitialize
existing data.

The [workload](mongodb.yaml) shares the host network for
`127.0.0.1:27018`. There is no MongoDB Service or ingress. Cluster DNS is
disabled because this dedicated node uses host networking and a loopback
API. Revisit that design before adding other workloads. Use a single
replica and `k3s kubectl -n immo-db rollout restart deployment/mongodb`
for planned restarts. Allow downtime. The prebound [local volume](https://kubernetes.io/docs/concepts/storage/volumes/#local)
retains `/var/lib/immo-db/data` on this node. Its 10 GiB capacity is a
scheduling value. Monitor actual disk space. Losing the VPS loses this copy.

Continue with [remote access, verified copy and off-host recovery](../README.md#prove-remote-access-before-downtime).
Keep Atlas live until the restricted TLS path and backup repository are ready.
Alert on backup failure. If a missed timer fires during boot before the pod
is ready, rerun `systemctl start immo-backup.service` after primary election
and verify the snapshot.
