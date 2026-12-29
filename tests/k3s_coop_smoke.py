"""Run only on the disposable CI cluster. No external providers or GitHub credentials."""
import hashlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps/k3s'))
import coop
import sealed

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


def provision_fixture(version):
    """Run the actual sealing and receiving code with only the GitHub transport replaced."""
    settings = {key: 'fixture-' + key for key in sealed.KEYS}
    settings['MCP_MAIL_QUEUE_KEY'] = '1' * 64
    archive = io.BytesIO()

    def publish(status):
        _, cert, fingerprint = status.splitlines()
        env = dict(settings, COOP_K3S_CERT=cert.split('=', 1)[1], FINGERPRINT=fingerprint.split('=')[1])
        with tempfile.TemporaryDirectory() as temp:
            subprocess.run([sys.executable, '-IB', sealed.__file__], env=env, cwd=temp, check=True)
            path = Path(temp, 'coop.sealed.json')
            assert all(value.encode() not in path.read_bytes() for value in settings.values())
            with zipfile.ZipFile(archive, 'w') as bundle:
                bundle.write(path, path.name)

    def worker(*args, binary=False):
        return archive.getvalue() if binary else '9'

    def digest(*args):
        return 'sha256:' + hashlib.sha256(archive.getvalue()).hexdigest()

    with patch.object(sealed, 'approved_digest', digest):
        result = sealed.provision(worker, version, publish)
    assert result == settings
    return result


def main(version):
    check, feeds, schedules = coop.manifests(version)
    kube = coop.kube
    kube('create', 'namespace', coop.NAMESPACE)
    with tempfile.TemporaryDirectory(dir='/run') as temp, patch.dict('os.environ', RUNTIME_DIRECTORY=temp):
        coop.install_secret(provision_fixture(version))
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
