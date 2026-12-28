#!/usr/bin/env bash
# Upgrade only the original private, single-node config. The bundled 1.37
# Helm job retries on a node with a loopback-only API and no Gateway users.
set -euo pipefail
cd "$(dirname "$0")"
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
desired=../mongodb/k3s/server.yaml
config=/etc/rancher/k3s/config.yaml
k() { k3s kubectl --request-timeout=20s -n kube-system "$@"; }
[[ $(k get nodes -o name) == node/immo-vps ]]
charts=$(k get helmcharts.helm.cattle.io -o name)
chart=helmchart.helm.cattle.io/gateway-api-crd
if ! cmp -s "$config" "$desired"; then
    # Don't remove another operator's gateway installation or settings.
    cmp "$config" <(sed '/^  - gateway-api-crd$/d' "$desired")
    [[ -z "$charts" || "$charts" == "$chart" ]]
    resources=$(k get crds -o name)
    [[ "$resources" != *gateway.networking.k8s.io* ]]
    install -m 600 "$desired" "$config.new"
    mv -T "$config.new" "$config"
    systemctl restart k3s
fi
# Helm also uses a Job to uninstall. Bootstrap mode runs that one Job on
# localhost. Leave Helm's finalizer and the cluster's API binding intact.
until k get --raw=/readyz >/dev/null 2>&1; do
    (( SECONDS < 120 )) || exit 1
    sleep 2
done
patched=0
while :; do
    status=$(k get "$chart" --ignore-not-found -o jsonpath='{.metadata.deletionTimestamp}{.spec.bootstrap}{.spec.chart}')
    jobs=$(k get job/helm-install-gateway-api-crd job/helm-delete-gateway-api-crd --ignore-not-found -o name)
    if [[ -z "$status" && -z "$jobs" ]]; then break; fi
    if [[ "$status" == 20* && "$status" != *truehttps:* && $patched == 0 ]]; then
        [[ "$status" == *'https://%{KUBERNETES_API}%/static/charts/gateway-api-crd-1.7.1.tgz' ]]
        k patch "$chart" --type=merge -p '{"spec":{"bootstrap":true}}'
        patched=1
    fi
    (( SECONDS < 240 )) || { echo 'Gateway uninstall did not converge.' >&2; exit 1; }
    sleep 3
done
k wait --for=condition=Ready node/immo-vps --timeout=90s
k3s kubectl -n immo-db rollout status deployment/mongodb --timeout=120s
echo 'Gateway installer absent and MongoDB ready.'
