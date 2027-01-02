"""Co-op scheduler tests. Never call a live cluster or a real GitHub workflow."""
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import pytest

K3S = Path(__file__).resolve().parents[1] / 'deploy/vps/k3s'
sys.path.insert(0, str(K3S))
import coop
from units import ALERTS, EXTRA


def test_coop_workloads_share_no_host_files_or_unrelated_credentials(monkeypatch):
    monkeypatch.setenv('WILLHABEN_PRIVATE_COOP_MAX_FEED_URLS', '15')
    verify, feeds, schedules = coop.manifests('a' * 40)
    assert verify['kind'] == 'Job'
    assert [feed['metadata']['name'] for feed in feeds] == ['mygewo', 'willhaben']
    assert {job['metadata']['name']: job['spec']['schedule'] for job in schedules} == {
        'mail': '* * * * *', 'sweep': '0 * * * *', 'sweep-extra': '30 6-20 * * 1-6',
    }
    for obj in [verify, *feeds, *schedules]:
        spec = obj['spec']
        if obj['kind'] == 'CronJob':
            assert spec['concurrencyPolicy'] == 'Forbid'
            assert spec['timeZone'] == 'Etc/UTC'
            spec = spec['jobTemplate']['spec']
        pod = spec['template']['spec']
        c, = pod['containers']
        task, = c['args']
        env = {setting['name']: setting.get('value') for setting in c['env']}
        assert ('FAVOURITE_MAIL' in env) == (task == 'mail') and env.get('FAVOURITE_MAIL') is None  # Off by default.
        assert env.get('WILLHABEN_PRIVATE_COOP_MAX_FEED_URLS') == ('15' if task == 'willhaben' else None)
        assert pod['hostNetwork'] and not pod['automountServiceAccountToken']
        assert not any('hostPath' in volume for volume in pod['volumes'])
        assert pod['securityContext']['runAsNonRoot']
        assert c['securityContext']['readOnlyRootFilesystem']
        assert c['imagePullPolicy'] == 'Never' and c['image'].endswith('a' * 40)
        assert {m['subPath'] for m in c['volumeMounts'] if 'subPath' in m} == {
            'MONGODB_URI', *(EXTRA['mail'] if task == 'mail' else ALERTS)}
        assert 'TELEGRAM_MAIN_CHAT_ID' not in json.dumps(obj)
        if obj['kind'] == 'Deployment':
            assert spec['replicas'] == 1 and spec['strategy']['type'] == 'Recreate'
            assert pod['restartPolicy'] == 'Always'
            assert 'readinessProbe' in c and 'livenessProbe' in c
        else:
            assert spec['backoffLimit'] == 0 and pod['restartPolicy'] == 'Never'
    with pytest.raises(ValueError):
        coop.manifests('latest')


def test_coop_preflight_accepts_a_direct_chat_and_still_checks_the_second_feed(monkeypatch):
    from contextlib import nullcontext
    import job

    monkeypatch.delenv('TELEGRAM_MAIN_CHAT_ID', raising=False)
    for name in ALERTS:
        monkeypatch.setenv(name, 'fixture')
    monkeypatch.setenv('TELEGRAM_COOP_CHANNEL_ID', '123')
    monkeypatch.setenv('TELEGRAM_PRIVATE_COOP_CHANNEL_ID', '-100456')
    monkeypatch.setattr('smtplib.SMTP', lambda *a, **k: nullcontext(Mock()))
    replies = {
        ('getMe', None): {'id': 42},
        ('getChatMember', '123'): {'status': 'member'},
        ('getChat', '123'): {'type': 'private'},
        ('getChatMember', '-100456'): {'status': 'administrator', 'can_post_messages': True},
    }

    def post(url, *, data, **kwargs):
        result = replies[url.rsplit('/', 1)[-1], data.get('chat_id')]
        return Mock(status_code=200, json=lambda: {'ok': True, 'result': result})

    monkeypatch.setattr('requests.post', post)
    job.check_providers(reports=False)
    replies['getChatMember', '-100456']['can_post_messages'] = False
    with pytest.raises(SystemExit, match='cannot post to TELEGRAM_PRIVATE_COOP_CHANNEL_ID'):
        job.check_providers(reports=False)
    replies['getChat', '123']['type'] = 'channel'
    with pytest.raises(SystemExit, match='cannot post to TELEGRAM_COOP_CHANNEL_ID'):
        job.check_providers(reports=False)


@pytest.mark.parametrize('failure', [None, 'preflight', 'disable', 'readiness', 'shutdown', 'enable'])
def test_cutover_drains_github_and_restores_only_after_confirmed_shutdown(tmp_path, monkeypatch, failure):
    events = []
    state = 'active'
    monkeypatch.setattr(coop, 'CONFIG', tmp_path)
    monkeypatch.setattr(coop, 'STATUS', tmp_path / 'status')
    monkeypatch.setattr(subprocess, 'run', Mock())
    monkeypatch.setattr(coop.time, 'sleep', lambda delay: events.append('wait'))
    monkeypatch.setattr(coop, 'install_secret', Mock())

    def worker(*args):
        nonlocal state
        if args[0] == 'touch':
            Path(args[1]).touch()
        if args[:2] == ('gh', 'workflow'):
            assert args[3] == 'coop-fast-poll.yml'
            events.append(args[2])
            if args[2] == 'enable' and failure == 'enable' and events.count('enable') == 1:
                raise TimeoutError
            state = 'active' if args[2] == 'enable' else 'disabled_manually'
            if args[2] == 'disable' and failure == 'disable':
                raise TimeoutError
        elif args[:2] == ('gh', 'api'):
            if args[-1] == '.state':
                return state
            status = args[2].split('status=')[1].split('&')[0]
            events.append(status)
            return '1' if status == 'in_progress' and 'wait' not in events else '0'

    def kube(*args, objects=None):
        if args[0] == 'wait':
            stage = 'preflight' if 'job/verify-coop' in args else 'readiness'
            events.append(stage)
            if stage == failure or (stage == 'readiness' and failure == 'shutdown'):
                raise TimeoutError
        elif args[0] == 'get':
            if args[1] == 'node':
                return 'False'
            if 'stop' in events:
                assert '--ignore-not-found' in args
                return ''
            return '{"metadata":{"labels":{"immo-owner":"coop"}}}'
        elif args[0] == 'delete':
            events.append('stop')
            if failure == 'shutdown':
                raise TimeoutError
        elif '--dry-run=server' not in args:
            events.append(objects[0]['kind'])

    monkeypatch.setattr(coop, 'worker', worker)
    monkeypatch.setattr(coop, 'kube', kube)
    if failure in (None, 'enable'):
        coop.activate('b' * 40)
        assert events[:4] == ['Namespace', 'Job', 'preflight', 'disable']
        assert events[events.index('wait') + 1:] == [
            'requested', 'waiting', 'pending', 'queued', 'in_progress', 'Deployment', 'readiness', 'CronJob']
        assert state == 'disabled_manually'
        if failure == 'enable':
            with pytest.raises(TimeoutError):
                coop.rollback()
        coop.rollback()
    else:
        with pytest.raises(TimeoutError):
            coop.activate('b' * 40)
        assert 'CronJob' not in events
    if failure == 'preflight':
        assert 'disable' not in events and 'enable' not in events
    elif failure == 'shutdown':
        assert 'enable' not in events and state == 'disabled_manually'
    elif failure == 'enable':
        assert events[-3:] == ['stop', 'enable', 'enable'] and state == 'active'
    else:
        assert events[-2:] == ['stop', 'enable'] and state == 'active'


def test_sealed_deployment_requires_matching_release_owner_and_approval(monkeypatch):
    import sealed

    sha = 'a' * 40
    name = 'coop-' + 'b' * 64
    owner = {'login': coop.REPO.split('/')[0]}
    artifact = {'workflow_run': {'id': 42}, 'name': name, 'expired': False, 'digest': 'sha256:example'}
    run = {'path': '.github/workflows/coop-k3s.yml', 'event': 'workflow_dispatch', 'head_branch': 'main',
           'head_sha': sha, 'actor': owner, 'run_attempt': 1, 'conclusion': 'success'}
    review = {'state': 'approved', 'user': owner, 'environments': [{'name': 'coop-k3s'}]}
    api = {'artifacts/9': artifact, 'runs/42': run, 'runs/42/approvals': [review]}
    monkeypatch.setattr(sealed, 'github', api.__getitem__)

    assert sealed.approved_digest('9', name, sha) == artifact['digest']
    for obj, change in [(artifact, {'expired': True}), (artifact, {'name': name + 'other'}),
                        (run, {'path': 'other.yml'}), (run, {'head_sha': '0' * 40}),
                        (run, {'head_branch': 'other'}), (run, {'event': 'pull_request'}),
                        (run, {'run_attempt': 2}), (run, {'conclusion': 'failure'}),
                        (run, {'actor': {'login': 'other'}}), (review, {'user': {'login': 'other'}}),
                        (review, {'state': 'rejected'}), (review, {'environments': [{'name': 'other'}]}),
                        (api, {'runs/42/approvals': []})]:
        with monkeypatch.context() as m, pytest.raises(ValueError):
            for key, value in change.items():
                m.setitem(obj, key, value)
            sealed.approved_digest('9', name, sha)


def test_sealed_deployment_rejects_replaced_archive_before_opening(monkeypatch):
    import sealed

    monkeypatch.setattr(sealed, 'approved_digest', lambda *args: 'sha256:' + '0' * 64)
    worker = Mock(side_effect=['9', b'replaced'])
    with pytest.raises(ValueError, match='checksum'):
        sealed.receive(worker, 'a' * 40, 'b' * 64, None)
