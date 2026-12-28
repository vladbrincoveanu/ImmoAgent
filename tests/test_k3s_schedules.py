"""Contracts for the eight live VPS schedules and their shared recovery state."""
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import pytest

ROOT = Path(__file__).resolve().parents[1]
K3S = ROOT / 'deploy/vps/k3s'
sys.path.insert(0, str(K3S.parent))
import job


def test_private_node_disables_unused_gateway_installer():
    config = (K3S.parent / 'mongodb/k3s/server.yaml').read_text()
    assert '  - gateway-api-crd\n' in config
    assert 'bind-address: 127.0.0.1' in config


def test_jobs_match_live_utc_slots_and_separate_access():
    output = subprocess.check_output([sys.executable, '-I', str(K3S / 'render.py'), 'a' * 40])
    cron = {o['metadata']['name']: o['spec'] for o in json.loads(output)['items']}
    assert {name: job['schedule'] for name, job in cron.items()} == {
        'quick': '7,37 5-20 * * *', 'deep': '17 6,11,15,18 * * 1-5',
        'deep-sat': '17 9 * * 6', 'recovery': '54 */2 * * *',
        'availability': '43 1,5,9,13,17,21 * * *', 'availability-recovery': '54 */2 * * *',
        'rent': '17 4 * * *', 'houses': '27 4,15 * * *', 'umland': '27 4,15 * * *',
        'backup': '15 2 * * *',
    }
    for name, spec in cron.items():
        assert spec['timeZone'] == 'Etc/UTC' and spec['concurrencyPolicy'] == 'Forbid'
        job = spec['jobTemplate']['spec']
        assert job['backoffLimit'] == 0 and job['activeDeadlineSeconds'] > 0
        pod = job['template']['spec']
        assert pod['hostNetwork'] and pod['dnsPolicy'] == 'Default'
        assert not pod['automountServiceAccountToken'] and pod['restartPolicy'] == 'Never'
        c, = pod['containers']
        assert c['securityContext']['readOnlyRootFilesystem']
        assert not c['securityContext']['allowPrivilegeEscalation']
        secrets = [v['secret']['secretName'] for v in pod['volumes'] if 'secret' in v]
        assert secrets == (['backup'] if name == 'backup' else ['worker'])
        if name != 'backup':
            assert c['args'] == ['deep' if name == 'deep-sat' else name]
            assert [v['hostPath']['path'] for v in pod['volumes'] if 'hostPath' in v] == [
                '/var/lib/immo-jobs/work']
            assert 'gh' not in c['command']


def test_only_successful_deep_scan_signals_the_host(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv('CREDENTIALS_DIRECTORY', str(tmp_path))
    monkeypatch.setenv('IMMO_REPORT_TRIGGER', '1')
    monkeypatch.setattr(job, 'credentials', Mock())
    scan = Mock(side_effect=[None, None, RuntimeError, None])
    monkeypatch.setattr(job, 'purchases', scan)
    job.main('quick')
    job.main('recovery')
    with pytest.raises(RuntimeError):
        job.main('deep')
    assert not Path('top5.pending').exists()
    job.main('deep')
    assert Path('top5.pending').is_file()


def test_backup_stops_before_retention_on_failure(tmp_path):
    restic = tmp_path / 'restic'
    restic.write_text('#!/bin/sh\necho "$2" >> calls\n[ "$2" != "$FAIL" ]\n')
    restic.chmod(0o700)
    for fail, calls in [('backup', ['backup']), ('check', ['backup', 'check']),
                        ('', ['backup', 'check', 'forget'])]:
        result = subprocess.run(['/bin/sh', str(K3S / 'backup.sh')], cwd=tmp_path,
                                env={'PATH': str(tmp_path), 'FAIL': fail})
        assert (result.returncode == 0) == (not fail)
        assert (tmp_path / 'calls').read_text().splitlines() == calls
        (tmp_path / 'calls').unlink()
