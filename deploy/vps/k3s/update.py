"""Move the scan CronJobs to another worker image, or back. Run as administrator from a reviewed release."""
import argparse
import copy
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from coop import REPO, worker
from render import SCHEDULE, job_spec

IMAGE = 'docker.io/library/immo-worker:'
WORKERS = [name for name in SCHEDULE if name != 'backup']
ROOT = Path('/var/lib/immo-jobs')
RECORD = ROOT / 'worker-image.json'
STATUS = Path('/run/immo-k3s-update.status')
WORKFLOW = 'mongodb-k3s.yml'
CHECK = 'update-check'
CONTAINER = ('jobTemplate', 'spec', 'template', 'spec', 'containers', 0)
IMAGE_PATH = '/spec/' + '/'.join(map(str, CONTAINER)) + '/image'
NO_BUILD = f"""No usable image for {{0}}. GitHub keeps one for 7 days.
Build one for the newest commit on main, wait for it to succeed, then use that commit:
  gh workflow run {WORKFLOW} --repo {REPO} --ref main -f build_jobs=true"""


def step(message):
    print(message, flush=True)
    STATUS.write_text(message + '\n')
    STATUS.chmod(0o644)


# --- The build on GitHub ---

def api(path):
    # Public metadata over TLS, without the operator's session, so it can vouch for what the operator downloads.
    request = urllib.request.Request(f'https://api.github.com/repos/{REPO}/{path}',
                                     headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'k3s-update'})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def find_build(version):
    """The image that this repository's own workflow built from this commit on main."""
    if api(f'compare/{version}...main')['status'] not in ('ahead', 'identical'):
        raise SystemExit(f'{version} is not on main')
    found = api(f'actions/artifacts?name=immo-worker-{version}&per_page=100')['artifacts']
    for artifact in sorted(found, key=lambda item: item['created_at'], reverse=True):
        if artifact['expired'] or not re.fullmatch('sha256:[0-9a-f]{64}', artifact.get('digest') or ''):
            continue
        run = api(f"actions/runs/{artifact['workflow_run']['id']}")
        if (run['path'].split('@')[0] == '.github/workflows/' + WORKFLOW and run['head_sha'] == version
                and run['head_branch'] == 'main' and run['event'] in ('push', 'workflow_dispatch')
                and run['conclusion'] == 'success' and run['head_repository']['full_name'] == REPO):
            return artifact
    raise SystemExit(NO_BUILD.format(version))


def download(artifact, directory):
    if shutil.disk_usage(directory).free < 5 * artifact['size_in_bytes']:
        raise SystemExit('Not enough free disk space for another worker image')
    target = Path(directory, 'artifact.zip')
    home = pwd.getpwnam('factory').pw_dir
    with target.open('wb') as file:
        # Only the operator has a GitHub session. The digest below decides whether to trust the bytes.
        subprocess.run(['runuser', '-u', 'factory', '--', 'env', 'HOME=' + home, 'GH_PROMPT_DISABLED=1', 'gh', 'api',
                        f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip"],
                       cwd='/', stdout=file, check=True, timeout=1800)
    with target.open('rb') as file:
        if 'sha256:' + hashlib.file_digest(file, 'sha256').hexdigest() != artifact['digest']:
            raise SystemExit('The download does not match the digest on GitHub')
    return target


# --- The cluster ---

def kube(*args, objects=None):
    data = None if objects is None else json.dumps(objects)
    return subprocess.check_output(['k3s', 'kubectl', '-n', 'immo-jobs', *args], text=True, input=data,
                                   timeout=120).strip()


def ctr(*args):
    return subprocess.check_output(['k3s', 'ctr', 'images', *args], text=True, timeout=120)


def container(cronjob):
    value = cronjob['spec']
    for key in CONTAINER:
        value = value[key]
    return value


def schedules():
    """All CronJobs by name. Stop if anything but the image differs from what this release expects."""
    found = {item['metadata']['name']: item for item in json.loads(kube('get', 'cronjobs', '-o', 'json'))['items']}
    if set(found) != set(SCHEDULE):
        raise SystemExit('Unexpected CronJobs: ' + ', '.join(sorted(set(found) ^ set(SCHEDULE))))
    for name in WORKERS:
        task = 'deep' if name == 'deep-sat' else name
        if found[name]['spec']['schedule'] != SCHEDULE[name] or container(found[name])['args'] != [task]:
            raise SystemExit(f'CronJob {name} differs from this release. An image update cannot fix that.')
    return found


def images(cronjobs):
    return {container(cronjobs[name])['image'] for name in WORKERS}


def busy():
    pods = json.loads(kube('get', 'pods', '-o', 'json'))['items']
    jobs = json.loads(kube('get', 'jobs', '-o', 'json'))['items']
    return sorted({pod['metadata']['name'] for pod in pods if pod['status'].get('phase') in ('Pending', 'Running')}
                  | {job['metadata']['name'] for job in jobs if job['status'].get('active')})


def wait_for_gap(deadline):
    step('Waiting until no worker or backup is running')
    while running := busy():
        if time.monotonic() >= deadline:
            raise SystemExit('No gap found, nothing switched. Still running: ' + ', '.join(running))
        time.sleep(10)


def visible(image):
    """Whether the kubelet finds this image, and whether its clean-up must keep it."""
    result = subprocess.run(['k3s', 'crictl', 'inspecti', '-o', 'json', image], text=True, capture_output=True, timeout=60)
    status = json.loads(result.stdout)['status'] if result.returncode == 0 else {}
    return bool(status.get('id')), bool(status.get('pinned'))


def pin(image, keep=True):
    ctr('label', image, 'io.cri-containerd.pinned=' + ('pinned' if keep else ''))


def require_image(image):
    if not visible(image)[0]:
        raise SystemExit(f'K3s cannot find {image}')
    pin(image)
    for _ in range(15):  # The kubelet's view follows a moment later.
        if visible(image) == (True, True):
            return
        time.sleep(1)
    raise SystemExit(f'K3s does not protect {image} from its image clean-up')


def import_image(archive):
    with zipfile.ZipFile(archive) as files:
        if files.namelist() != ['worker.tar.gz']:
            raise SystemExit('Unexpected files in the artifact')
        with files.open('worker.tar.gz') as packed, gzip.open(packed) as image:
            with subprocess.Popen(['k3s', 'ctr', 'images', 'import', '-'], stdin=subprocess.PIPE) as process:
                shutil.copyfileobj(image, process.stdin, 1 << 20)
        if process.returncode:
            raise SystemExit('K3s could not import the image')


def check_image(version, uid):
    """Run the installer's read-only check: a database read, name resolution and the scan browser."""
    kube('delete', 'job', CHECK, '--ignore-not-found', '--wait=true')
    try:
        kube('create', '-f', '-', objects={'apiVersion': 'batch/v1', 'kind': 'Job', 'metadata': {'name': CHECK},
                                           'spec': job_spec('dbcheck', version, uid)})
        deadline = time.monotonic() + 300
        while True:
            status = json.loads(kube('get', 'job', CHECK, '-o', 'json'))['status']
            if status.get('succeeded'):
                return
            pods = json.loads(kube('get', 'pods', '-l', 'job-name=' + CHECK, '-o', 'json'))['items']
            waiting = [state['state']['waiting'].get('reason', '') for pod in pods
                       for state in pod['status'].get('containerStatuses', []) if 'waiting' in state['state']]
            problem = next((reason for reason in waiting if reason.startswith(('Err', 'Image', 'Create', 'Invalid'))), None)
            if status.get('failed') or problem or time.monotonic() >= deadline:
                raise SystemExit(f"The check job failed ({problem or 'see the job events'}). Nothing switched.")
            time.sleep(3)
    finally:
        kube('delete', 'job', CHECK, '--ignore-not-found', '--wait=true')


def set_images(target, allowed, *options):
    """Change only the image, and only from an image we know."""
    current = schedules()
    for name in WORKERS:
        image = container(current[name])['image']
        if image == target:
            continue
        if image not in allowed:
            raise SystemExit(f'CronJob {name} uses an unknown image. Not touching it.')
        kube('patch', 'cronjob', name, '--type=json', *options, '-p', json.dumps([
            {'op': 'test', 'path': IMAGE_PATH, 'value': image}, {'op': 'replace', 'path': IMAGE_PATH, 'value': target}]))


def verify(before, target):
    after = schedules()
    for name, cronjob in before.items():
        expected = copy.deepcopy(cronjob)
        if name in WORKERS:
            container(expected)['image'] = target
        if after[name]['spec'] != expected['spec']:
            raise SystemExit(f'CronJob {name} is not as expected after the switch')


def record(**values):
    temporary = RECORD.with_suffix('.tmp')
    temporary.write_text(json.dumps(values) + '\n')
    temporary.replace(RECORD)


def recorded():
    return json.loads(RECORD.read_text()) if RECORD.exists() else {}


def apply(version, archive, minutes):
    """Everything after the download. Until the switch, the running schedules are not touched."""
    deadline = time.monotonic() + minutes * 60
    before, new = schedules(), IMAGE + version
    old, = images(before)
    oldest = recorded().get('previous')
    uid = before['quick']['spec']['jobTemplate']['spec']['template']['spec']['securityContext']['runAsUser']
    require_image(old)
    # Import after the gap. K3s may clean up an unused image while we wait.
    wait_for_gap(deadline)
    switched = False
    try:
        step('Importing and checking the new image')
        import_image(archive)
        require_image(new)
        check_image(version, uid)
        wait_for_gap(deadline)
        require_image(new)
        before = schedules()
        if images(before) != {old}:
            raise SystemExit('Someone else changed the image. Nothing switched.')
        step('Switching the scan schedules')
        record(current=new, previous=old)
        switched = True
        set_images(new, {old})
        verify(before, new)
    except BaseException:
        if switched:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            step('The switch failed. Going back to the previous image. If this stops, run the rollback command.')
            set_images(old, {new})
            verify(before, old)
            record(current=old, previous=oldest or old)
        if visible(new)[0]:
            pin(new, keep=False)
        step('Update failed. All scan schedules use the previous image.')
        raise
    if oldest and oldest not in (old, new) and visible(oldest)[0]:
        pin(oldest, keep=False)  # K3s may now clean it up.
    step(f'Verified {len(WORKERS)} scan schedules on {version}. Previous image kept for a rollback.')


def update(version, *, dry_run, minutes):
    if not re.fullmatch('[a-f0-9]{40}', version):
        raise SystemExit('Expected a full commit SHA')
    now = images(schedules())
    if now == {IMAGE + version}:
        raise SystemExit('All scan schedules already use this commit')
    if len(now) != 1:
        raise SystemExit('The scan schedules use different images. Run a rollback first.')
    artifact = find_build(version)
    print(f"Build found: {artifact['name']}, {artifact['size_in_bytes'] >> 20} MB, {artifact['digest']}")
    if dry_run:
        set_images(IMAGE + version, now, '--dry-run=server')
        print('Now:', *now, '\nRunning:', ', '.join(busy()) or 'nothing')
        print('Dry run only. Nothing downloaded, imported or switched.')
        return
    with tempfile.TemporaryDirectory(prefix='update-', dir=ROOT) as directory:
        step('Downloading and verifying the image')
        apply(version, download(artifact, directory), minutes)


def rollback(*, dry_run):
    """Running jobs finish on their own image, so this does not wait for them."""
    known = recorded()
    if not known:
        raise SystemExit('No update recorded, so there is no previous image')
    current, previous = known['current'], known['previous']
    before = schedules()
    if images(before) == {previous}:
        raise SystemExit('All scan schedules already use the previous image')
    if not visible(previous)[0]:
        raise SystemExit(f'K3s no longer has {previous}. Update to that commit instead.')
    if dry_run:
        set_images(previous, {current}, '--dry-run=server')
        print('Would go back to', previous, '\nDry run only. Nothing switched.')
        return
    require_image(previous)
    set_images(previous, {current})
    verify(before, previous)
    record(current=previous, previous=current)
    step(f'Rolled back. Verified {len(WORKERS)} scan schedules on {previous.removeprefix(IMAGE)}.')


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    new = commands.add_parser('update')
    new.add_argument('commit')
    new.add_argument('--wait-minutes', type=int, default=360)
    for command in (new, commands.add_parser('rollback')):
        command.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    if os.geteuid() != 0:
        raise SystemExit('Run as administrator from a reviewed release')
    os.umask(0o077)
    os.environ['PATH'] = '/usr/local/bin:/usr/sbin:/usr/bin:/bin'
    os.environ['KUBECONFIG'] = '/etc/rancher/k3s/k3s.yaml'
    # A stopped service must also take the way back.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit('Stopped'))
    lockfile = Path('/run/user', str(pwd.getpwnam('factory').pw_uid), 'immoagent-cutover.lock')
    worker('touch', str(lockfile))
    with lockfile.open() as lock:  # Shared with the other installers.
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.command == 'update':
            update(args.commit, dry_run=args.dry_run, minutes=args.wait_minutes)
        else:
            rollback(dry_run=args.dry_run)


if __name__ == '__main__':
    main(sys.argv[1:])
