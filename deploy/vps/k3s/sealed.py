"""One-use, namespace-bound SealedSecret for the administrator's co-op handoff."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from units import ALERTS, EXTRA

REPO = 'vladbrincoveanu/ImmoAgent'
NAMESPACE = 'immo-coop'
TARGET = {'name': 'coop', 'namespace': NAMESPACE}
KEYS = set(ALERTS + EXTRA['mail'])
KUBESEAL = HERE / 'kubeseal'


def check_manifest(manifest):
    # No templates, extra cleartext fields or wider scope annotations.
    data = manifest['spec']['encryptedData']
    if set(data) != KEYS or manifest != {
        'apiVersion': 'bitnami.com/v1alpha1', 'kind': 'SealedSecret', 'metadata': TARGET,
        'spec': {'encryptedData': data, 'template': {'metadata': TARGET}},
    }:
        raise ValueError('Expected only the strict co-op SealedSecret')


def seal():
    """Hosted runner. Only the public certificate and sealed manifest touch disk."""
    der = base64.b64decode(os.environ['COOP_K3S_CERT'].strip(), validate=True)
    if hashlib.sha256(der).hexdigest() != os.environ['FINGERPRINT']:
        raise ValueError('Wrong VPS certificate fingerprint')
    values = {key: os.environ.pop(key) for key in KEYS}
    if not all(value.strip() for value in values.values()):
        raise ValueError('Missing co-op settings')
    secret = {'apiVersion': 'v1', 'kind': 'Secret', 'metadata': TARGET, 'stringData': values}
    with tempfile.NamedTemporaryFile() as cert:
        subprocess.run(['openssl', 'x509', '-inform', 'DER', '-out', cert.name], input=der, check=True)
        subprocess.run(['openssl', 'x509', '-in', cert.name, '-checkend', '0', '-noout'],
                       check=True, stdout=subprocess.DEVNULL)
        result = subprocess.check_output([KUBESEAL, '--cert', cert.name, '--scope', 'strict', '-o', 'json'],
                                         input=json.dumps(secret).encode(), stderr=subprocess.DEVNULL)
    check_manifest(json.loads(result))
    Path('coop.sealed.json').write_bytes(result)


def github(path):
    # Read public provenance directly from GitHub, independently of the download account.
    with urlopen(f'https://api.github.com/repos/{REPO}/actions/{path}', timeout=20) as response:
        return json.load(response)


def approved_digest(artifact_id, name, version):
    artifact = github('artifacts/' + artifact_id)
    path = 'runs/' + str(artifact['workflow_run']['id'])
    run = github(path)
    owner = REPO.split('/')[0]
    if (artifact['expired'] or artifact['name'] != name or run['head_sha'] != version
            or run['head_branch'] != 'main' or run['path'] != '.github/workflows/coop-k3s.yml'
            or run['event'] != 'workflow_dispatch' or run['actor']['login'] != owner or run['run_attempt'] != 1):
        raise ValueError('Not the expected manual co-op release')
    if run['conclusion'] is None:
        return None
    if run['conclusion'] != 'success' or not any(
        review['state'] == 'approved' and review['user']['login'] == owner
        and any(env['name'] == 'coop-k3s' for env in review['environments'])
        for review in github(path + '/approvals')
    ):
        raise ValueError('Missing successful, owner-approved co-op run')
    return artifact['digest']


def receive(worker, version, fingerprint, key):
    name = 'coop-' + fingerprint
    api = f'repos/{REPO}/actions/artifacts'
    deadline = time.monotonic() + 1800
    while time.monotonic() < deadline:
        artifact_id = worker('gh', 'api', api + '?name=' + name, '--jq', '.artifacts[0].id // empty')
        if artifact_id:
            if not artifact_id.isdecimal():
                raise ValueError('Invalid artifact ID')
            digest = approved_digest(artifact_id, name, version)
            if digest:
                break
        time.sleep(20)
    else:
        raise TimeoutError('No approved co-op release within 30 minutes')
    archive = worker('gh', 'api', '--allow-escape-sequences', f'{api}/{artifact_id}/zip', binary=True)
    if 'sha256:' + hashlib.sha256(archive).hexdigest() != digest:
        raise ValueError('Co-op archive checksum mismatch')
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        if bundle.namelist() != ['coop.sealed.json'] or bundle.infolist()[0].file_size > 128 * 1024:
            raise ValueError('Unexpected co-op archive')
        manifest = bundle.read('coop.sealed.json')
    check_manifest(json.loads(manifest))
    result = subprocess.check_output([KUBESEAL, '--recovery-unseal', '--recovery-private-key', key, '-o', 'json'],
                                     input=manifest, stderr=subprocess.DEVNULL, timeout=30)
    data = json.loads(result)['data']
    if set(data) != KEYS:
        raise ValueError('Unexpected co-op settings')
    return {k: base64.b64decode(value, validate=True).decode().rstrip('\r\n') for k, value in data.items()}


def provision(worker, version, step):
    # Remove the key immediately on return. systemd also cleans up on forced stop.
    with tempfile.TemporaryDirectory(dir=os.environ['RUNTIME_DIRECTORY']) as temp:
        key = Path(temp, 'key.pem')
        der = subprocess.check_output(['openssl', 'req', '-newkey', 'rsa:4096', '-noenc', '-x509',
                                       '-days', '1', '-subj', '/CN=immo-coop', '-keyout', key, '-outform', 'DER'],
                                      stderr=subprocess.DEVNULL, timeout=60)
        fingerprint = hashlib.sha256(der).hexdigest()
        step(f'Waiting up to 30 minutes for co-op approval on {version}\n'
             f'Public COOP_K3S_CERT={base64.b64encode(der).decode()}\nFingerprint={fingerprint}')
        return receive(worker, version, fingerprint, key)


if __name__ == '__main__':
    seal()
