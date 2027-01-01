"""The dashboard operator without a server. Never touches systemd, GitHub or the network."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps/web'))
import web

A, B, C = ('a' * 40, 'b' * 40, 'c' * 40)


@pytest.fixture
def host(tmp_path, monkeypatch):
    for name in ('OPT', 'ETC', 'STATE', 'UNITS'):
        path = tmp_path / name
        path.mkdir()
        monkeypatch.setattr(web, name, path)
    monkeypatch.setattr(web, 'RELEASES', web.STATE / 'releases')
    monkeypatch.setattr(web, 'RECORD', web.STATE / 'state.json')
    monkeypatch.setattr(web, 'MARK', web.STATE / 'active-1')
    monkeypatch.setattr(web, 'STATIC', web.STATE / 'static')
    monkeypatch.setattr(web, 'STATUS', tmp_path / 'status')
    monkeypatch.setattr(web, 'GATEWAY', tmp_path / 'haproxy.cfg')
    monkeypatch.setattr(web.time, 'sleep', lambda _: None)
    monkeypatch.setattr(web.shutil, 'disk_usage', lambda _: SimpleNamespace(free=web.sys.maxsize))
    web.RELEASES.mkdir()
    calls = []
    monkeypatch.setattr(web, 'run', lambda *args, **_: calls.append(args))
    monkeypatch.setattr(web.subprocess, 'run', lambda args, **_: calls.append(tuple(args)))
    monkeypatch.setattr(web, 'healthy', lambda slot: None)
    return calls


def release(version, name='server.js'):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as files:
        for path, text in (('REVISION', version), (name, 'x'), ('.next/static/' + version[:3] + '.js', 'x')):
            info = tarfile.TarInfo(path)
            info.size = len(text)
            files.addfile(info, io.BytesIO(text.encode()))
    path = web.STATE / (version[:3] + '.tar.gz')
    path.write_bytes(buffer.getvalue())
    return path


def test_settings_are_private_quoted_and_limited(host):
    web.save({'SITE_OPERATOR_NAME': ' A "B" $C `d` \\e\n'})
    path = web.ETC / 'env'
    assert path.read_text() == 'SITE_OPERATOR_NAME="A \\"B\\" \\$C \\`d\\` \\\\e"\n'
    assert path.stat().st_mode & 0o777 == 0o600
    web.save({'GOOGLE_CLIENT_ID': 'x'})
    assert set(web.settings()) == {'SITE_OPERATOR_NAME', 'GOOGLE_CLIENT_ID'}
    for bad in ({'NODE_OPTIONS': 'x'}, {'GOOGLE_CLIENT_ID': 'a\nLD_PRELOAD=b'}, {'GOOGLE_CLIENT_ID': ' '}):
        with pytest.raises(SystemExit):
            web.save(bad)
    assert set(web.settings()) == {'SITE_OPERATOR_NAME', 'GOOGLE_CLIENT_ID'}


def test_releases_alternate_slots_and_keep_one_to_go_back_to(host):
    served = None
    for version in (A, B, C):
        web.unpack(release(version), version)
        web.switch(version)
        served = served or (web.STATIC / 'aaa.js').open()
    assert os.fstat(served.fileno()).st_nlink and served.read() == 'x'  # Never replaced or cut short while in use.
    assert web.record() == {'slot': 1, 'version': C, 'previous': B, 'failed': None}
    assert (web.STATE / 'slot-1').resolve().name == C
    assert {path.name for path in web.RELEASES.iterdir()} == {B, C}
    assert len(list(web.STATIC.iterdir())) == 3  # Tabs from every release still find their scripts.
    web.rollback()
    assert web.record() == {'slot': 2, 'version': B, 'previous': C, 'failed': C}
    web.switch(B)  # New settings. The release that was rolled back must stay away.
    assert web.record() == {'slot': 1, 'version': B, 'previous': C, 'failed': C}


def test_an_unhealthy_release_never_replaces_the_running_one(host, monkeypatch):
    web.unpack(release(A), A)
    web.switch(A)
    web.unpack(release(B), B)
    monkeypatch.setattr(web, 'healthy', lambda slot: (_ for _ in ()).throw(SystemExit('down')))
    host.clear()
    with pytest.raises(SystemExit, match='down'):
        web.switch(B)
    assert web.record() == {'slot': 1, 'version': A, 'previous': None, 'failed': B}
    assert ('systemctl', 'stop', 'immo-web@2') in host
    assert not [call for call in host if 'immo-web@1' in call]
    with pytest.raises(SystemExit, match='down'):
        web.switch(A)  # Bad settings say nothing about the release. B must still stay away.
    assert web.record()['failed'] == B


@pytest.mark.parametrize('name, version', [('other.js', A), ('server.js', B)])
def test_an_incomplete_or_mislabelled_release_is_refused(host, name, version):
    with pytest.raises(SystemExit, match='Not a dashboard release'):
        web.unpack(release(version, name), A)
    assert not list(web.RELEASES.iterdir())


def build(number, **changes):
    return {'id': number, 'run_number': number, 'path': '.github/workflows/web.yml', 'head_branch': 'main', 'event': 'push',
            'conclusion': 'success', 'head_repository': {'full_name': web.REPO}, 'head_sha': B} | changes


def test_only_this_repositorys_main_builds_go_live(host, monkeypatch):
    bad = [{'head_branch': 'x'}, {'event': 'pull_request'}, {'conclusion': 'failure'}, {'path': '.github/workflows/ci.yml'},
           {'head_repository': {'full_name': 'someone/ImmoAgent'}}]
    runs = [build(9 - index, head_sha=C, **change) for index, change in enumerate(bad)]
    monkeypatch.setattr(web, 'api', lambda path: {'workflow_runs': [build(1), build(3, head_sha=A), *runs]})
    assert web.newest()['head_sha'] == A


@pytest.mark.parametrize('state, status, expected', [
    ({'version': A, 'failed': None}, 'ahead', True), ({'version': A, 'failed': None}, 'behind', False),
    ({'version': A, 'failed': B}, 'ahead', False), ({'version': B, 'failed': None}, 'ahead', False)])
def test_updates_move_forward_and_skip_known_bad_releases(host, monkeypatch, state, status, expected):
    (web.STATE / 'slot-1').symlink_to(web.RELEASES / state['version'])
    web.MARK.touch()
    web.RECORD.write_text(json.dumps({'previous': None, 'failed': state['failed']}))
    monkeypatch.setattr(web, 'newest', lambda: build(2))
    monkeypatch.setattr(web, 'api', lambda path: {'status': status})
    monkeypatch.setattr(web, 'download', lambda *_: release(B))
    live = []
    monkeypatch.setattr(web, 'switch', live.append)
    web.update()
    assert live == ([B] if expected else [])


def test_the_gateway_goes_back_when_the_database_route_changes(host, monkeypatch):
    old = 'database only'
    web.GATEWAY.write_text('edited by hand')
    with pytest.raises(SystemExit, match='Nothing changed'):
        web.gateway()
    assert web.GATEWAY.read_text() == 'edited by hand'
    web.GATEWAY.write_text(old)
    monkeypatch.setattr(web, 'OLD_GATEWAY_SHA256', hashlib.sha256(old.encode()).hexdigest())
    answers = iter([b'db'])
    monkeypatch.setattr(web, 'certificate', lambda name=None: next(answers, None))
    with pytest.raises(SystemExit, match='did not come back'):
        web.gateway()
    assert web.GATEWAY.read_text() == old
    monkeypatch.setattr(web, 'certificate', lambda name=None: None if name else b'db')
    web.gateway()
    assert web.GATEWAY.read_text() == (web.HERE / 'haproxy.cfg').read_text()
    # Interrupted between the new file and the restart: the site still gets the database's certificate.
    restarts = []
    monkeypatch.setattr(web, 'run', lambda *args, **_: restarts.append(args))
    monkeypatch.setattr(web, 'certificate', lambda name=None: None if name and restarts else b'db')
    web.gateway()
    assert restarts == [('systemctl', 'restart', 'immo-db-tls')]
    monkeypatch.setattr(web, 'certificate', lambda name=None: None)
    with pytest.raises(SystemExit, match='did not come back'):
        web.gateway()
    assert web.GATEWAY.read_text() == old


@pytest.mark.parametrize('answer, started', [('64.29.17.1\n216.198.79.1\n', False), ('', False),
                                             (web.ADDRESS + '\n64.29.17.1\n', False), (web.ADDRESS + '\n', True)])
def test_https_starts_only_once_the_domain_points_here(host, monkeypatch, answer, started):
    monkeypatch.setattr(web, 'active', lambda unit: False)
    monkeypatch.setattr(web.subprocess, 'run', lambda args, **_: subprocess.CompletedProcess(args, 0, answer))
    assert web.front() is started
    assert bool(host) is started


def test_the_live_check_follows_the_release_workflow():
    """GitHub links the two by name only. A rename would silently end the deployment records."""
    workflows = Path(__file__).resolve().parents[1] / '.github/workflows'
    name = (workflows / web.WORKFLOW).read_text().splitlines()[0].removeprefix('name: ')
    assert f'workflows: [{name}]' in (workflows / 'web-live.yml').read_text()
