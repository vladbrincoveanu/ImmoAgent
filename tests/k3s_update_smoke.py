"""Run only on the disposable CI cluster, after prepare.sh. Update and roll back real CronJobs."""
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps/k3s'))
import render
import update


def main(version, uid, image):
    old, new = update.IMAGE + 'a' * 40, update.IMAGE + version
    # The same build under another name plays the running release. Then remove the new name, so the import counts.
    update.ctr('tag', new, old)
    update.ctr('rm', new)
    cron = render.render('a' * 40, int(uid), 'cron')
    for job in cron:
        job['spec']['suspend'] = True
    update.kube('create', '-f', '-', objects={'apiVersion': 'v1', 'kind': 'List', 'items': cron})
    before = update.schedules()

    def used():
        return update.images(update.schedules())

    with tempfile.TemporaryDirectory() as directory:
        archive = Path(directory, 'artifact.zip')
        with zipfile.ZipFile(archive, 'w') as files:
            files.write(image, 'worker.tar.gz')
        # A failure after the switch must go back by itself.
        real, calls = update.verify, []

        def fail_once(*args):
            calls.append(args)
            if len(calls) == 1:
                assert used() == {new}
                raise SystemExit('forced')
            real(*args)

        with patch.object(update, 'verify', fail_once):
            try:
                update.apply(version, archive, 5)
            except SystemExit as error:
                assert str(error) == 'forced'
            else:
                raise AssertionError('Expected the forced failure')
        assert used() == {old} and update.visible(old) == (True, True)

        update.ctr('rm', new)
        assert not update.visible(new)[0]
        update.apply(version, archive, 5)
    assert used() == {new} and update.visible(old) == update.visible(new) == (True, True)
    assert update.schedules()['backup']['spec'] == before['backup']['spec']
    update.rollback(dry_run=True)
    assert used() == {new}
    update.rollback(dry_run=False)
    assert {name: job['spec'] for name, job in update.schedules().items()} == {
        name: job['spec'] for name, job in before.items()}
    print(subprocess.check_output(['k3s', 'kubectl', '-n', 'immo-jobs', 'get', 'cronjobs,jobs'], text=True))


if __name__ == '__main__':
    main(*sys.argv[1:])
