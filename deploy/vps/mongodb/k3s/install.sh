#!/usr/bin/env bash
# First installation only. Use a reviewed, root-owned release and install media.
set -euo pipefail
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077
[[ $EUID == 0 ]] || { echo 'Run as VPS administrator.' >&2; exit 1; }
dir=$(cd "$(dirname "$0")" && pwd -P)
cd "${1:?Usage: install.sh DIRECTORY_WITH_K3S_AND_INSTALLER}"
sha256sum --strict --check "$dir/SHA256SUMS"
grep -qw avx /proc/cpuinfo || { echo 'MongoDB needs AVX.' >&2; exit 1; }
for path in /etc/rancher/k3s /var/lib/rancher/k3s/server /etc/systemd/system/k3s*.service \
            /usr/local/bin/k3s /etc/immo-mongod /var/lib/immo-mongod /var/lib/immo-db \
            /etc/systemd/system/immo-{mongod.service,backup.*}; do
    if [[ -e $path || -L $path ]]; then
        echo "Existing $path. Inspect it before proceeding." >&2
        exit 1
    fi
done
listeners=$(ss -H -ltn '( sport = :27018 or sport = :6443 or sport = :10250 )')
[[ -z $listeners ]] || { echo 'MongoDB or Kubernetes port already in use.' >&2; exit 1; }

install -d -m 0700 /etc/rancher/k3s /etc/immo-mongod /var/lib/immo-db
openssl rand -base64 512 > /etc/immo-mongod/replica.key
install -m 0600 "$dir/server.yaml" /etc/rancher/k3s/config.yaml
install -m 0755 k3s /usr/local/bin/k3s
INSTALL_K3S_SKIP_DOWNLOAD=true sh ./install-k3s.sh server

# Always target the fresh local cluster, even if the operator has another context.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
k3s kubectl wait --for=create node/immo-vps --timeout=5m
k3s kubectl wait --for=condition=Ready node/immo-vps --timeout=5m
install -d -m 0700 -o 10001 -g 10001 /var/lib/immo-db/data
k3s kubectl create namespace immo-db
k3s kubectl -n immo-db create secret generic membership --from-file=/etc/immo-mongod/replica.key
k3s kubectl create -f "$dir/mongodb.yaml"
k3s kubectl -n immo-db rollout status deployment/mongodb --timeout=10m
install -m 0644 "$dir"/../immo-backup.{service,timer} /etc/systemd/system/
systemctl daemon-reload
echo 'Local listener ready. Run migrate.py init before allowing any client access.'
