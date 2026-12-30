"""Worker image updates against a stand-in cluster. Never call a live cluster or download an image."""
import copy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import zipfile

import pytest

K3S = Path(__file__).resolve().parents[1] / 'deploy/vps/k3s'
sys.path.insert(0, str(K3S))
import render
import update

OLD, NEW, OLDER = (update.IMAGE + letter * 40 for letter in 'abc')


class Cluster:
    def __init__(self):
        self.jobs = {item['metadata']['name']: item for item in render.render('a' * 40, 1000, 'cron')}
        self.images = {OLD: True, OLDER: True}  # Name and whether it is pinned.
        self.running = []  # One answer per look at the pods, then nothing.
        self.check = 'succeeded'
        self.fail_patch = None
        self.patched = []
        self.events = []

    def used(self):
        return {update.container(self.jobs[name])['image'] for name in update.WORKERS}

    def kube(self, *args, objects=None):
        self.events.append(args[0] + ' ' + args[1])
        if args[:2] == ('get', 'cronjobs'):
            return json.dumps({'items': list(self.jobs.values())})
        if args[:2] == ('get', 'pods'):
            if '-l' in args:
                waiting = {'waiting': {'reason': 'ErrImageNeverPull'}} if self.check == 'no image' else {'running': {}}
                return json.dumps({'items': [{'status': {'containerStatuses': [{'state': waiting}]}}]})
            names = self.running.pop(0) if self.running else []
            return json.dumps({'items': [{'metadata': {'name': name}, 'status': {'phase': 'Running'}} for name in names]})
        if args[:2] == ('get', 'jobs'):
            return json.dumps({'items': []})
        if args[:2] == ('get', 'job'):
            return json.dumps({'status': {self.check: 1} if self.check != 'no image' else {'active': 1}})
        if args[0] == 'create':
            container, = objects['spec']['template']['spec']['containers']
            assert container['args'] == ['dbcheck'] and container['image'] == NEW
        if args[0] == 'patch':
            test, replace = json.loads(args[-1])
            container = update.container(self.jobs[args[2]])
            assert args[1] == 'cronjob' and test['value'] == container['image']
            assert test['path'] == replace['path'] == '/spec/jobTemplate/spec/template/spec/containers/0/image'
            if '--dry-run=server' in args:
                return ''
            if len(self.patched) == self.fail_patch:
                self.fail_patch = None
                raise subprocess.CalledProcessError(1, 'kubectl')
            container['image'] = replace['value']
            self.patched.append(args[2])
        return ''

    def ctr(self, action, image, label):
        assert action == 'label'
        self.images[image] = label.endswith('=pinned')

    def visible(self, image):
        return image in self.images, self.images.get(image, False)


@pytest.fixture
def cluster(tmp_path, monkeypatch):
    fake = Cluster()
    for name in ('kube', 'ctr', 'visible'):
        monkeypatch.setattr(update, name, getattr(fake, name))
    monkeypatch.setattr(update, 'import_image', lambda archive: fake.images.setdefault(NEW, False))
    monkeypatch.setattr(update, 'ROOT', tmp_path)
    monkeypatch.setattr(update, 'RECORD', tmp_path / 'worker-image.json')
    monkeypatch.setattr(update, 'STATUS', tmp_path / 'status')
    monkeypatch.setattr(update.signal, 'signal', lambda *args: None)
    clock = SimpleNamespace(now=0.0)
    monkeypatch.setattr(update.time, 'monotonic', lambda: clock.now)
    monkeypatch.setattr(update.time, 'sleep', lambda seconds: setattr(clock, 'now', clock.now + seconds))
    return fake


def test_update_switches_only_the_worker_images_and_rollback_returns(cluster):
    before = copy.deepcopy(cluster.jobs)
    cluster.running = [['quick-1'], ['backup-1'], []]
    update.record(current=OLD, previous=OLDER)
    update.apply('b' * 40, 'archive', 60)

    assert cluster.used() == {NEW} and sorted(cluster.patched) == sorted(update.WORKERS)
    assert cluster.jobs['backup'] == before['backup']
    assert cluster.events.index('create -f') < cluster.events.index('patch cronjob')
    assert update.recorded() == {'current': NEW, 'previous': OLD}
    # The way back stays protected from K3s's clean-up. The one before it does not.
    assert cluster.images == {OLD: True, NEW: True, OLDER: False}

    update.rollback(dry_run=True)
    assert cluster.used() == {NEW}
    update.rollback(dry_run=False)
    assert cluster.jobs == before
    assert update.recorded() == {'current': OLD, 'previous': NEW}


@pytest.mark.parametrize('check, reason', [('failed', 'job events'), ('no image', 'ErrImageNeverPull')])
def test_a_failed_check_switches_nothing(cluster, check, reason):
    cluster.check = check
    with pytest.raises(SystemExit, match=reason):
        update.apply('b' * 40, 'archive', 60)
    assert not cluster.patched and cluster.used() == {OLD} and not update.recorded()
    assert cluster.events.count('delete job') == 2 and cluster.images[NEW] is False


def test_no_gap_stops_before_the_import(cluster):
    cluster.running = [['deep-1']] * 1000
    with pytest.raises(SystemExit, match='No gap found.*deep-1'):
        update.apply('b' * 40, 'archive', 5)
    assert not cluster.patched and NEW not in cluster.images


@pytest.mark.parametrize('failed_patch', [0, 4, len(update.WORKERS) - 1])
def test_a_failure_during_the_switch_goes_back_by_itself(cluster, failed_patch):
    before = copy.deepcopy(cluster.jobs)
    cluster.fail_patch = failed_patch
    with pytest.raises(subprocess.CalledProcessError):
        update.apply('b' * 40, 'archive', 60)
    assert cluster.jobs == before and update.recorded()['current'] == OLD
    assert cluster.images[OLD] is True


def test_a_wrong_result_after_the_switch_goes_back(cluster, monkeypatch):
    before = copy.deepcopy(cluster.jobs)
    real, calls = update.verify, []

    def verify(*args):
        calls.append(args)
        if len(calls) == 1:
            raise SystemExit('not as expected')
        real(*args)

    monkeypatch.setattr(update, 'verify', verify)
    with pytest.raises(SystemExit, match='not as expected'):
        update.apply('b' * 40, 'archive', 60)
    assert cluster.jobs == before


def test_verify_notices_any_other_change(cluster):
    before = copy.deepcopy(cluster.jobs)
    update.verify(before, OLD)
    cluster.jobs['backup']['spec']['suspend'] = True
    with pytest.raises(SystemExit, match='backup'):
        update.verify(before, OLD)


def test_rollback_finishes_an_interrupted_switch(cluster):
    before = copy.deepcopy(cluster.jobs)
    cluster.images[NEW] = True
    update.record(current=NEW, previous=OLD)
    for name in update.WORKERS[:3]:
        update.container(cluster.jobs[name])['image'] = NEW
    update.rollback(dry_run=False)
    assert cluster.used() == {OLD}
    assert cluster.jobs == before


@pytest.mark.parametrize('change', [
    lambda jobs: jobs.pop('rent'),
    lambda jobs: jobs['quick']['spec'].update(schedule='* * * * *'),
    lambda jobs: update.container(jobs['deep']).update(args=['offline']),
])
def test_unexpected_schedules_are_left_alone(cluster, change):
    change(cluster.jobs)
    with pytest.raises(SystemExit):
        update.apply('b' * 40, 'archive', 60)
    assert not cluster.patched


def test_unknown_images_are_left_alone(cluster):
    update.container(cluster.jobs[update.WORKERS[0]])['image'] = 'example.invalid/other'
    update.record(current=NEW, previous=OLD)
    with pytest.raises(SystemExit, match='unknown image'):
        update.rollback(dry_run=False)
    assert not cluster.patched


def test_dry_run_downloads_and_changes_nothing(cluster, monkeypatch, capsys):
    monkeypatch.setattr(update, 'find_build', lambda version: {
        'name': 'build', 'size_in_bytes': 1 << 20, 'digest': 'sha256:x'})
    monkeypatch.setattr(update, 'download', lambda *args: pytest.fail('downloaded'))
    before = copy.deepcopy(cluster.jobs)
    update.update('b' * 40, dry_run=True, minutes=1)
    assert cluster.jobs == before and not update.recorded()
    assert 'Dry run only' in capsys.readouterr().out
    with pytest.raises(SystemExit, match='already use'):
        update.update('a' * 40, dry_run=True, minutes=1)


GOOD = {'path': '.github/workflows/mongodb-k3s.yml', 'head_sha': 'b' * 40, 'head_branch': 'main', 'event': 'push',
        'conclusion': 'success', 'head_repository': {'full_name': update.REPO}}


@pytest.mark.parametrize('status, artifact, run, usable', [
    ('ahead', {}, {}, True), ('identical', {}, {'event': 'workflow_dispatch'}, True),
    ('diverged', {}, {}, False), ('behind', {}, {}, False),
    ('ahead', {'expired': True}, {}, False), ('ahead', {'digest': None}, {}, False),
    ('ahead', {}, {'conclusion': 'failure'}, False), ('ahead', {}, {'event': 'pull_request'}, False),
    ('ahead', {}, {'head_branch': 'feature'}, False), ('ahead', {}, {'head_sha': 'c' * 40}, False),
    ('ahead', {}, {'path': '.github/workflows/other.yml'}, False),
    ('ahead', {}, {'head_repository': {'full_name': 'someone/fork'}}, False),
])
def test_only_a_successful_main_build_of_that_commit_is_used(monkeypatch, status, artifact, run, usable):
    found = {'id': 1, 'name': 'build', 'created_at': '2026-01-01', 'expired': False, 'digest': 'sha256:' + '0' * 64,
             'workflow_run': {'id': 2}, **artifact}
    answers = {'compare': {'status': status}, 'actions/artifacts': {'artifacts': [found]}, 'actions/runs': {**GOOD, **run}}
    monkeypatch.setattr(update, 'api', lambda path: next(v for k, v in answers.items() if path.startswith(k)))
    if usable:
        assert update.find_build('b' * 40) == found
    else:
        with pytest.raises(SystemExit):
            update.find_build('b' * 40)


def test_a_download_with_another_digest_is_refused(tmp_path, monkeypatch):
    monkeypatch.setattr(update.pwd, 'getpwnam', lambda name: SimpleNamespace(pw_dir='/home/' + name))
    monkeypatch.setattr(update.subprocess, 'run', lambda *args, stdout, **options: stdout.write(b'image'))
    artifact = {'id': 1, 'size_in_bytes': 5, 'digest': 'sha256:' + hashlib.sha256(b'image').hexdigest()}
    assert update.download(artifact, tmp_path).read_bytes() == b'image'
    with pytest.raises(SystemExit, match='digest'):
        update.download({**artifact, 'digest': 'sha256:' + '0' * 64}, tmp_path)


def test_an_artifact_with_other_files_is_refused(tmp_path):
    archive = tmp_path / 'artifact.zip'
    with zipfile.ZipFile(archive, 'w') as files:
        files.writestr('../worker.tar.gz', b'')
    with pytest.raises(SystemExit, match='Unexpected files'):
        update.import_image(archive)
