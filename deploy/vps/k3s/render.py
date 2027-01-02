"""CronJobs for the existing single-node, loopback-only MongoDB installation."""
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from units import ALERTS, EXTRA, FEEDS, LIMITS

MONGO = 'docker.io/library/mongo:8.0.40@sha256:1330e3debc7dd71e268736767218376a66726de6bd8a0c401eaf15291204b181'
SCHEDULE = {
    'quick': '7,37 5-20 * * *',
    'deep': '17 6,11,15,18 * * 1-5',
    'deep-sat': '17 9 * * 6',
    'recovery': '54 */2 * * *',
    'availability': '43 1,5,9,13,17,21 * * *',
    'availability-recovery': '54 */2 * * *',
    'rent': '17 4 * * *',
    'umland': '27 4,15 * * *',
    'houses': '27 4,15 * * *',
    'backup': '15 2 * * *',
}


def pod_template(task, version, uid):
    backup = task == 'backup'
    coop = task in (*FEEDS, 'sweep', 'mail', 'coopcheck')
    role = 'backup' if backup else 'coop' if coop else 'worker'
    # Backup has its own uid, directory and keys. No service account or host sockets.
    identity = 10003 if backup else uid
    volume = 'repository' if backup else 'work'
    volumes = [
        {'name': volume, 'hostPath': {'path': '/var/lib/immo-jobs/' + volume, 'type': 'Directory'}},
        {'name': 'credentials', 'secret': {'secretName': role, 'defaultMode': 0o440}},
        {'name': 'tmp', 'emptyDir': {'sizeLimit': '512Mi'}},
    ]
    mounts = [{'name': volume, 'mountPath': '/' + volume},
              {'name': 'tmp', 'mountPath': '/tmp'}]
    keys = ('MONGODB_URI',)
    if coop:
        # These workers have no host-side state. Expose only the keys this job uses.
        volumes[0] = {'name': 'work', 'emptyDir': {'sizeLimit': '64Mi'}}
        keys += EXTRA['mail'] if task == 'mail' else ALERTS
        volumes[1]['secret']['items'] = [{'key': key, 'path': key} for key in keys]
    if backup:
        # The pinned Mongo image includes mongodump. Use the same restic as the host.
        volumes.append({'name': 'restic', 'hostPath': {'path': '/usr/bin/restic', 'type': 'File'}})
        mounts.extend([{'name': 'restic', 'mountPath': '/usr/local/bin/restic', 'readOnly': True},
                       {'name': 'credentials', 'mountPath': '/credentials', 'readOnly': True}])
        image = MONGO
        command, args = ['/bin/sh', '-c'], [(HERE / 'backup.sh').read_text()]
    else:
        # Individual files keep kubelet's ..data links out of job.credentials.
        for key in keys:
            mounts.append({'name': 'credentials', 'mountPath': '/credentials/' + key,
                           'subPath': key, 'readOnly': True})
        image = 'docker.io/library/immo-worker:' + version
        command, args = ['/usr/local/bin/python', '-I', '-B', '-u', '/app/deploy/vps/job.py'], [task]

    heavy = task in ('deep', 'recovery', 'quick')
    container = {
        'name': role, 'image': image, 'imagePullPolicy': 'IfNotPresent' if backup else 'Never',
        'command': command, 'args': args, 'volumeMounts': mounts,
        'workingDir': '/tmp' if backup else '/work',
        'resources': {'requests': {'cpu': '250m', 'memory': '512Mi' if heavy else '128Mi'},
                      'limits': {'cpu': '1500m' if heavy else '1',
                                 'memory': '2Gi' if heavy else '1Gi'}},
        'securityContext': {'allowPrivilegeEscalation': False, 'readOnlyRootFilesystem': True,
                            'capabilities': {'drop': ['ALL']}},
    }
    if not backup:
        container['env'] = [{'name': 'CREDENTIALS_DIRECTORY', 'value': '/credentials'}]
        if task == 'deep':
            container['env'].append({'name': 'IMMO_REPORT_TRIGGER', 'value': '1'})
        if coop:
            container['env'].append({'name': 'SMTP_PORT', 'value': '587'})
        if task == 'mail':
            # Price emails for favourites stay off until an administrator creates this ConfigMap.
            container['env'].append({'name': 'FAVOURITE_MAIL', 'valueFrom': {
                'configMapKeyRef': {'name': 'settings', 'key': 'FAVOURITE_MAIL', 'optional': True}}})
        if task in FEEDS:
            container['env'].append({'name': 'COOP_HEALTH_DIR', 'value': '/tmp'})
            # Only complete polls count as ready. Allow the full 15-minute backoff
            # before treating a stalled worker as dead.
            for probe, file, minutes in [('readinessProbe', 'ready', 3), ('livenessProbe', 'progress', 20)]:
                cmd = f'test -n "$(find /tmp/{file} -mmin -{minutes} -print)"'
                container[probe] = {'exec': {'command': ['/bin/sh', '-c', cmd]},
                                    'periodSeconds': 10 if file == 'ready' else 60, 'timeoutSeconds': 5}
    return {'spec': {
        'nodeSelector': {'kubernetes.io/hostname': 'immo-vps'},
        'restartPolicy': 'Always' if task in FEEDS else 'Never', 'terminationGracePeriodSeconds': 150,
        'hostNetwork': True, 'dnsPolicy': 'Default', 'enableServiceLinks': False,
        'automountServiceAccountToken': False,
        'securityContext': {'runAsNonRoot': True, 'runAsUser': identity,
                            'runAsGroup': identity, 'fsGroup': identity,
                            'seccompProfile': {'type': 'RuntimeDefault'}},
        'containers': [container], 'volumes': volumes,
    }}


def job_spec(task, version, uid):
    minutes = {'dbcheck': 3, 'coopcheck': 3, 'backup': 60}.get(task) or LIMITS[task]
    return {'backoffLimit': 0, 'activeDeadlineSeconds': minutes * 60,
            'template': pod_template(task, version, uid)}


def render(version, uid, mode):
    if not re.fullmatch('[a-f0-9]{40}', version) or uid < 1000 or uid == 10003:
        raise ValueError('Expected a release SHA and an unprivileged worker uid')
    if mode == 'verify':
        return [{'apiVersion': 'batch/v1', 'kind': 'Job', 'metadata': {'name': 'verify-' + task},
                 'spec': job_spec(task, version, uid)} for task in ('dbcheck', 'backup')]
    if mode != 'cron':
        raise ValueError('Expected cron or verify')
    jobs = []
    for name, schedule in SCHEDULE.items():
        task = 'deep' if name == 'deep-sat' else name
        spec = {
            'schedule': schedule, 'timeZone': 'Etc/UTC', 'concurrencyPolicy': 'Forbid',
            'startingDeadlineSeconds': 300 if task in ('quick', 'recovery', 'availability-recovery') else 86400,
            'successfulJobsHistoryLimit': 1, 'failedJobsHistoryLimit': 2,
            'jobTemplate': {'spec': job_spec(task, version, uid)},
        }
        jobs.append({'apiVersion': 'batch/v1', 'kind': 'CronJob', 'metadata': {'name': name},
                     'spec': spec})
    return jobs


if __name__ == '__main__':
    items = render(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 1000,
                   sys.argv[3] if len(sys.argv) > 3 else 'cron')
    print(json.dumps({'apiVersion': 'v1', 'kind': 'List', 'items': items}))
