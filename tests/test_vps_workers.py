"""Deployment tests. No real service manager, provider, credentials or GitHub writes."""
from contextlib import nullcontext
import fcntl
import os
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import pytest

DEPLOY = Path(__file__).resolve().parents[1] / 'deploy/vps'
sys.path.insert(0, str(DEPLOY))
import configure
import job
import units


def test_only_scheduled_jobs_are_enabled_and_only_mail_can_read_queue_key(tmp_path):
    units.render(tmp_path, Path('/opt/immoagent/current'), Path('/etc/immoagent'))
    target = (tmp_path / 'immoagent.target').read_text()
    for path in tmp_path.glob('*.service'):
        name = path.stem.removeprefix('immoagent-')
        body = path.read_text()
        assert 'User=immoagent\n' in body and 'ProtectHome=yes' in body
        assert 'LoadCredential=MONGODB_URI:' in body
        assert ('ConditionPathExists=/etc/immoagent/live' in body) == (name != 'check')
        assert ('MCP_MAIL_QUEUE_KEY' in body) == (name == 'mail')
        assert (path.name in target) == (name in units.FEEDS)
        if name in ('deep', 'quick', 'availability', 'recovery', 'rent', 'houses', 'umland'):
            assert 'SMTP_' not in body and 'TELEGRAM_' not in body
    for name in units.SCHEDULES:
        timer = tmp_path / f'immoagent-{name}.timer'
        assert timer.name in target
        assert 'ConditionPathExists=/etc/immoagent/live' in timer.read_text()
    assert units.SCHEDULES['quick'] == ('*-*-* 05..20:07,37:00 UTC',)
    assert 'OnSuccess=immoagent-reports.service' in (tmp_path / 'immoagent-deep.service').read_text()
    assert 'Wants=immoagent-availability-recovery.service' in (tmp_path / 'immoagent-recovery.service').read_text()


def test_production_settings_checked_before_activation(tmp_path):
    fields = dict.fromkeys(units.CREDENTIALS, 'dummy')
    fields['MONGODB_URI'] = 'mongodb://localhost/test'
    fields['MCP_MAIL_QUEUE_KEY'] = '0' * 64
    configure.configure(tmp_path, fields, check=True)
    for name in fields:
        path = tmp_path / name
        assert path.stat().st_mode & 0o777 == 0o600
        path.unlink()
        with pytest.raises(SystemExit, match=name):
            configure.configure(tmp_path, {}, check=True)
        configure.configure(tmp_path, {name: fields[name]})
    for key, value in [('MCP_MAIL_QUEUE_KEY', 'short'), ('MONGODB_URI', 'bad')]:
        with pytest.raises(SystemExit):
            configure.validate({**fields, key: value})
    with pytest.raises(SystemExit):
        configure.configure(tmp_path, {'PATH': 'bad'})


def test_provider_checks_only_authenticate_and_read(monkeypatch):
    for name in units.EXTRA['check']:
        monkeypatch.setenv(name, 'pretend')
    smtp = Mock()
    monkeypatch.setattr('smtplib.SMTP', lambda *args, **kwargs: nullcontext(smtp))
    post = Mock()
    post.return_value.status_code = 200
    bot = {'id': 42, 'type': 'private', 'status': 'administrator', 'can_post_messages': True}
    post.return_value.json.return_value = {'ok': True, 'result': bot}
    monkeypatch.setattr('requests.post', post)
    job.check_providers()
    assert [c.args[0].split('/')[-1] for c in post.call_args_list] == [
        'getMe', 'getChat', 'getChatMember', 'getChatMember']
    assert post.call_args.kwargs['data']['user_id'] == 42
    assert [c[0] for c in smtp.mock_calls] == ['starttls', 'ehlo_or_helo_if_needed', 'auth']
    bot['can_post_messages'] = False
    with pytest.raises(SystemExit, match='TELEGRAM_COOP_CHANNEL_ID'):
        job.check_providers()
    bot['type'] = 'channel'
    with pytest.raises(SystemExit, match='TELEGRAM_MAIN_CHAT_ID'):
        job.check_providers()
    post.side_effect = ValueError('pretend')
    with pytest.raises(SystemExit, match='Telegram') as exc:
        job.check_providers()
    assert 'pretend' not in str(exc.value)


def test_quick_scan_skips_busy_slots_and_recovery_only_follows_stale_full_scan(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    from Application import main
    from Application.scraping.purchase_quality import PURCHASE_SOURCES
    run = Mock()
    monkeypatch.setattr(main, 'main', run)
    with open('purchase.lock', 'a') as locked:
        fcntl.flock(locked, fcntl.LOCK_EX)
        job.purchases('quick')
        job.purchases('recovery')
        run.assert_not_called()
    job.purchases('quick')
    args = run.call_args.args[0]
    scheduled = [source for source in PURCHASE_SOURCES if source != 'derstandard']
    assert args.quick_scan and args.purchase_refresh and args.sources == scheduled
    assert not Path('last-full-scan').exists()
    job.purchases('deep')
    args = run.call_args.args[0]
    assert args.require_fresh_purchases and args.skip_images and args.sources == scheduled
    assert 'genossenschaft' not in args.sources
    job.purchases('recovery')
    assert run.call_count == 2
    os.utime('last-full-scan', times=(0, 0))
    run.side_effect = RuntimeError('failed scan')
    with pytest.raises(RuntimeError):
        job.purchases('recovery')
    assert Path('last-full-scan').stat().st_mtime == 0


def test_availability_recovery_only_retries_overdue_checks(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    check = Mock(side_effect=[None, RuntimeError('failed'), None])
    monkeypatch.setattr(job, 'availability', check)
    job.revalidate('availability')
    job.revalidate('availability-recovery')
    check.assert_called_once()
    os.utime('last-availability', times=(0, 0))
    with pytest.raises(RuntimeError):
        job.revalidate('availability-recovery')
    job.revalidate('availability-recovery')
    assert check.call_count == 3


@pytest.fixture
def handoff(tmp_path):
    # The only binaries the shell can find are our stand-ins and flock.
    (tmp_path / 'flock').symlink_to('/usr/bin/flock')
    for command in ('gh', 'systemctl', 'sudo', 'sleep'):
        script = tmp_path / command
        script.write_text(r"""#!/bin/bash
set -eu
cd "$XDG_RUNTIME_DIR"
echo "${0##*/} $*" >>events
case "${0##*/}" in
    gh)
        if [[ $1 == workflow ]]; then
            if [[ $2 == disable ]]; then
                echo disabled_manually >"$3"
                # The server committed the change, then the response was lost.
                [[ $3 != "${FAIL_DISABLE:-}" ]] || exit 4
            else
                echo active >"$3"
            fi
        elif [[ $2 == */runs?* ]]; then
            if [[ $2 == *purchase-quick*status=in_progress* && ! -e drained ]]; then
                echo 1
                : >drained
            else
                echo 0
            fi
        else
            file=${2##*/}
            if [[ -e $file ]]; then echo "$(<"$file")"; else echo active; fi
        fi ;;
    systemctl)
        [[ $* != *is-active*immoagent.target* && $* != *is-active*"${FAIL_SERVICE:-none}"* ]] ;;
    sudo)
        [[ $* != *test\ -e* ]] || exit 1
        [[ $* != *"${FAIL_SUDO:-none}"* ]] || exit 2 ;;
esac
""")
        script.chmod(0o700)

    def simulate(action='activate', expected=0, **env):
        result = subprocess.run(['/bin/bash', str(DEPLOY / 'handoff.sh'), action], text=True,
                                capture_output=True, timeout=10,
                                env={'PATH': str(tmp_path), 'XDG_RUNTIME_DIR': str(tmp_path),
                                     'HOME': str(tmp_path), **env})
        assert result.returncode == expected, result.stderr
        return (tmp_path / 'events').read_text()

    return simulate


def test_legacy_rollback_cannot_restart_a_second_coop_sender(handoff, tmp_path):
    marker = tmp_path / '.config/immoagent/k3s-main'
    marker.parent.mkdir(parents=True)
    marker.touch()
    (tmp_path / 'events').touch()
    assert handoff('rollback', expected=1) == ''


def test_handoff_drains_batch_before_pausing_coop_and_stops_before_restoring(handoff):
    log = handoff(IMMOAGENT_SUDO_HELPER='/run/operator')
    assert all(line.startswith('sudo -n /run/operator ') for line in log.splitlines() if line.startswith('sudo '))
    for status in ('requested', 'waiting', 'pending', 'queued', 'in_progress'):
        assert f'coop-fast-poll.yml/runs?status={status}&' in log
    assert log.index('sleep 30') < log.index('gh workflow disable coop-fast-poll') < log.index('touch /etc')
    assert log.count('gh workflow disable') == 6 and 'gh workflow enable' not in log
    log = handoff('rollback')
    assert log.index('rm -f /etc') < log.index('systemctl stop') < log.index('gh workflow enable')
    assert log.count('gh workflow enable') == 6


def test_handoff_preflight_failure_and_partial_disable(handoff):
    assert 'gh workflow' not in handoff(FAIL_SUDO='immoagent-check', expected=2)
    log = handoff(FAIL_DISABLE='scrapeJob.yml', expected=4)
    assert log.count('gh workflow enable') == 2
    assert 'gh workflow enable purchase-quick.yml' in log
    assert 'gh workflow enable scrapeJob.yml' in log
    assert 'touch /etc' not in log


def test_start_failure_restores_old_owner_only_after_verified_shutdown(handoff):
    log = handoff(FAIL_SERVICE='willhaben', expected=1)
    assert log.index('systemctl stop') < log.index('gh workflow enable')
    assert log.count('gh workflow enable') == 6


def test_uncertain_shutdown_never_starts_second_sender(handoff):
    log = handoff(FAIL_SERVICE='willhaben', FAIL_SUDO='systemctl stop', expected=1)
    assert 'systemctl stop' in log and 'gh workflow enable' not in log
