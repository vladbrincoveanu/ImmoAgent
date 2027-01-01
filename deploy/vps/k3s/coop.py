"""One-time migration of coop-fast-poll and its mail queue to a dedicated K3s namespace."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import sealed
from render import job_spec, pod_template
from sealed import NAMESPACE, REPO
from units import FEEDS

UID = 10004
WORKFLOW = 'coop-fast-poll.yml'
API = f'repos/{REPO}/actions/workflows/{WORKFLOW}'
CONFIG = Path('/home/factory/.config/immoagent')
STATUS = Path('/run/immo-k3s-coop.status')


def check_revision(version):
    if not re.fullmatch('[a-f0-9]{40}', version):
        raise ValueError('Expected a 40-character release SHA in BASE_REVISION')


def manifests(version):
    check_revision(version)
    verify = {'apiVersion': 'batch/v1', 'kind': 'Job', 'metadata': {'name': 'verify-coop'},
              'spec': job_spec('coopcheck', version, UID)}
    feeds, schedules = [], []
    for feed in FEEDS:
        labels = {'app': feed}
        template = pod_template(feed, version, UID)
        override = 'MYGEWO_SEARCH_URL' if feed == 'mygewo' else 'WILLHABEN_PRIVATE_COOP_MAX_FEED_URLS'
        if value := os.environ.get(override):
            template['spec']['containers'][0]['env'].append({'name': override, 'value': value})
        template['metadata'] = {'labels': labels}
        feeds.append({'apiVersion': 'apps/v1', 'kind': 'Deployment', 'metadata': {'name': feed},
                      'spec': {'replicas': 1, 'strategy': {'type': 'Recreate'},
                               'selector': {'matchLabels': labels}, 'template': template}})
    for name, schedule in [('mail', '* * * * *'), ('sweep', '0 * * * *'), ('sweep-extra', '30 6-20 * * 1-6')]:
        task = 'mail' if name == 'mail' else 'sweep'
        spec = {'schedule': schedule, 'timeZone': 'Etc/UTC', 'concurrencyPolicy': 'Forbid',
                'startingDeadlineSeconds': 45 if task == 'mail' else 180,
                'successfulJobsHistoryLimit': 1, 'failedJobsHistoryLimit': 2,
                'jobTemplate': {'spec': job_spec(task, version, UID)}}
        schedules.append({'apiVersion': 'batch/v1', 'kind': 'CronJob', 'metadata': {'name': name},
                          'spec': spec})
    return verify, feeds, schedules


def step(message):
    print(message, flush=True)
    STATUS.write_text(message + '\n')
    STATUS.chmod(0o644)


def worker(*args, binary=False):
    # The unprivileged operator owns the GitHub session and encrypted settings.
    runtime = '/run/user/' + str(pwd.getpwnam('factory').pw_uid)
    output = subprocess.check_output(['runuser', '-u', 'factory', '--', 'env', 'XDG_RUNTIME_DIR=' + runtime,
                                      'GH_PROMPT_DISABLED=1', *args], cwd='/', timeout=60)
    return output if binary else output.decode().rstrip('\r\n')


def kube(*args, objects=None):
    data = None if objects is None else json.dumps({'apiVersion': 'v1', 'kind': 'List', 'items': objects})
    return subprocess.check_output(['k3s', 'kubectl', '-n', NAMESPACE, *args], text=True,
                                   input=data, timeout=420).strip()


def install_secret(settings=None):
    """Create the co-op Secret, consuming any supplied settings in place."""
    # Keep plaintext off disk, out of arguments and out of kubectl's error output.
    directory = '/run' if settings is None else os.environ['RUNTIME_DIRECTORY']
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        for key in sorted(sealed.KEYS):
            if settings is None:
                value = worker('systemd-creds', '--user', 'decrypt', '--name=' + key,
                               str(CONFIG / 'credentials' / key), '-')
            else:
                value = settings.pop(key)
            if not value.strip() or any(c in value for c in '\0\n\r'):
                raise ValueError('Invalid setting ' + key)
            if key == 'MCP_MAIL_QUEUE_KEY' and not re.fullmatch('[0-9a-fA-F]{64}', value):
                raise ValueError('Use the existing mail queue key')
            if key == 'COOP_CHANNEL_ALERT_OWNERS' and not any(s.strip() for s in value.split(',')):
                raise ValueError('Broadcast owners required')
            Path(temp, key).write_text(value)
        kube('create', 'secret', 'generic', 'coop', '--from-file=' + temp,
             '--from-file=/etc/immo-mongod/MONGODB_URI')


def state():
    return worker('gh', 'api', API, '--jq', '.state')


def drain():
    worker('gh', 'workflow', 'disable', WORKFLOW, '--repo', REPO)
    if state() != 'disabled_manually':
        raise RuntimeError('Could not disable the co-op workflow')
    deadline = time.monotonic() + 75 * 60
    # A running job can be older than a full page of replaced dispatches.
    while True:
        for status in ('requested', 'waiting', 'pending', 'queued', 'in_progress'):
            count = worker('gh', 'api', f'{API}/runs?status={status}&per_page=1', '--jq', '.total_count')
            if int(count):
                break
        else:
            if state() != 'disabled_manually':
                raise RuntimeError('GitHub ownership changed')
            return
        if time.monotonic() >= deadline:
            raise TimeoutError('Co-op workflow still running')
        time.sleep(15)


def rollback(*, restore=True):
    step('Stopping K3s co-op workers before restoring GitHub')
    # Never enable a second sender after a failed or uncertain shutdown.
    namespace = kube('get', 'namespace', NAMESPACE, '--ignore-not-found', '-o', 'json')
    if namespace:
        if json.loads(namespace)['metadata'].get('labels', {}).get('immo-owner') != 'coop':
            raise RuntimeError('Unrecognized co-op namespace')
        kube('delete', 'namespace', NAMESPACE, '--wait=true', '--timeout=6m', '--ignore-not-found=false')
    elif not (CONFIG / 'k3s-main').exists():
        raise RuntimeError('No co-op handoff to restore')
    if restore and state() != 'active':
        worker('gh', 'workflow', 'enable', WORKFLOW, '--repo', REPO)
    if state() != 'active':
        raise RuntimeError('Check GitHub co-op workflow immediately')
    worker('rm', '-f', str(CONFIG / 'k3s-main'))
    step('K3s co-op stopped, GitHub co-op active')


def activate(version, settings=None):
    verify, feeds, schedules = manifests(version)
    if state() != 'active':
        raise RuntimeError('Expected GitHub to own co-op')
    pressure = kube('get', 'node', 'immo-vps', '-o',
                    'jsonpath={.status.conditions[?(@.type=="DiskPressure")].status}')
    if pressure != 'False':
        raise RuntimeError('Check node disk pressure before importing another worker image')
    step('Importing co-op release')
    subprocess.run(['bash', '-eo', 'pipefail', '-c', 'gzip -dc worker.tar.gz | k3s ctr images import -'],
                   cwd=HERE, check=True)
    # Exclusive creation. Never take over an existing namespace.
    restore = False
    namespace = {'apiVersion': 'v1', 'kind': 'Namespace',
                 'metadata': {'name': NAMESPACE, 'labels': {'immo-owner': 'coop'}}}
    kube('create', '-f', '-', objects=[namespace])
    try:
        step('Checking K3s, MongoDB, SMTP and both Telegram destinations without sending')
        install_secret(settings)
        kube('create', '--dry-run=server', '-f', '-', objects=feeds + schedules)
        kube('create', '-f', '-', objects=[verify])
        kube('wait', '--for=condition=complete', 'job/verify-coop', '--timeout=200s')
        worker('touch', str(CONFIG / 'k3s-main'))
        step('Draining the GitHub co-op workflow')
        restore = True  # A lost disable response can still mean GitHub stopped.
        drain()
        step('Waiting for both feeds to complete a poll')
        kube('create', '-f', '-', objects=feeds)
        kube('wait', '--for=condition=Available', *(f'deployment/{name}' for name in FEEDS), '--timeout=5m')
        kube('create', '-f', '-', objects=schedules)
        step('Both co-op feeds ready, transfer sweeps and queued mail scheduled in K3s')
    except BaseException:
        rollback(restore=restore)
        raise


def main(action):
    if os.geteuid() != 0:
        raise SystemExit('Run as administrator from a verified release')
    os.umask(0o077)
    os.environ['PATH'] = '/usr/local/bin:/usr/sbin:/usr/bin:/bin'
    os.environ['KUBECONFIG'] = '/etc/rancher/k3s/k3s.yaml'
    runtime = Path('/run/user', str(pwd.getpwnam('factory').pw_uid))
    lockfile = runtime / 'immoagent-cutover.lock'
    worker('touch', str(lockfile))  # The runtime directory is empty after reboot.
    with lockfile.open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        active = worker('systemctl', '--user', 'list-units', '--no-legend', '--no-pager',
                        '--state=active,activating,deactivating', 'immoagent.target',
                        'immoagent-mygewo.*', 'immoagent-willhaben.*', 'immoagent-mail.*', 'immoagent-sweep.*')
        if active or (CONFIG / 'live').exists():
            raise SystemExit('Check the existing systemd co-op workers')
        marked = (CONFIG / 'k3s-main').exists()
        if action in ('activate', 'approved') and not marked:
            revision = HERE / 'BASE_REVISION'
            version = revision.read_text().strip() if revision.is_file() else ''
            check_revision(version)
            settings = None
            if action == 'approved':
                if state() != 'active':
                    raise RuntimeError('Expected GitHub to own co-op')
                try:
                    settings = sealed.provision(worker, version, step)
                except Exception:
                    step('Stopped before co-op activation. Check approval and release verification.')
                    raise
            activate(version, settings)
        elif action == 'rollback' and marked:
            rollback()
        else:
            raise SystemExit('Expected activate before migration or rollback after migration')


if __name__ == '__main__':
    main(*sys.argv[1:])
