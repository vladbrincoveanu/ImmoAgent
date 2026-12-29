#!/bin/bash
# Run only in a clean disposable checkout or verified administrator release.
set -euo pipefail
cd "$(dirname "$0")"
curl -fsSL --max-time 90 https://github.com/bitnami/sealed-secrets/releases/download/v0.41.2/kubeseal-0.41.2-linux-amd64.tar.gz -o kubeseal.tar.gz
echo '666b5db6788ad1dedb56e2d97064e1cc3779aa77bbd6f4b56b62beeb1941ed79  kubeseal.tar.gz' | sha256sum --check -
tar --no-same-owner -xzf kubeseal.tar.gz kubeseal
rm kubeseal.tar.gz
