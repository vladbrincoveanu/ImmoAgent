"""Run only on the disposable CI cluster. No external providers or GitHub credentials."""
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps/k3s'))
import coop

# Exercise the release entry point, projected files and real MongoDB connection.
# Replace external traffic only inside this disposable pod.
FIXTURE = """
import sys
sys.path.insert(0, '/app/deploy/vps')
import job
import run_coop
job.check_providers = lambda **kwargs: None
row = run_coop.Listing('https://example.invalid/fixture', run_coop.Source.GENOSSENSCHAFT)
run_coop.coop.crawl_mygewo = lambda _: ([row], True)
run_coop.process_offers = lambda *a, **kw: {row.url}
run_coop.crawl_newest = lambda *a, **kw: []
job.main(sys.argv[1])
"""


def main(version):
    check, feeds, schedules = coop.manifests(version)
    kube = coop.kube
    kube('create', 'namespace', coop.NAMESPACE)
    with patch.object(coop, 'worker', return_value='1' * 64):
        coop.install_secret()
    kube('create', '--dry-run=server', '-f', '-', objects=[check, *feeds, *schedules])
    for obj in [check, *feeds]:
        container, = obj['spec']['template']['spec']['containers']
        container['command'][-1:] = ['-c', FIXTURE]
    kube('create', '-f', '-', objects=[check, *feeds])
    kube('wait', '--for=condition=complete', 'job/verify-coop', '--timeout=120s')
    kube('wait', '--for=condition=Available', 'deployments', '--all', '--timeout=120s')
    for cron in schedules:
        cron['spec']['suspend'] = True
    kube('create', '-f', '-', objects=schedules)
    kube('create', 'job', 'verify-mail', '--from=cronjob/mail')
    kube('wait', '--for=condition=complete', 'job/verify-mail', '--timeout=120s')
    print(kube('get', 'deploy,cronjobs,jobs'))


if __name__ == '__main__':
    main(sys.argv[1])
