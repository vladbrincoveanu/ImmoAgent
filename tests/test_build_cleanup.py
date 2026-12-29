"""Use only disposable repositories, including real linked and unmerged checkouts."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/vps'))
import clean_builds


def git(root, *args):
    subprocess.run(['git', '-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                    *args], check=True, capture_output=True)


def builds(root):
    dash = root / 'dashboard'
    modules = dash / 'node_modules'
    (modules / 'dependency').mkdir(parents=True)
    (modules / '.package-lock.json').write_bytes((dash / 'package-lock.json').read_bytes())
    (modules / '.bin').mkdir()
    (modules / '.bin/tool').symlink_to('../dependency')
    build = dash / '.next'
    build.mkdir()
    (build / 'build-manifest.json').write_text('{}')
    (build / 'BUILD_ID').write_text('test')
    return modules, build


@pytest.fixture
def checkout(tmp_path):
    primary = tmp_path / 'projects/ImmoAgent'
    dash = primary / 'dashboard'
    dash.mkdir(parents=True)
    (dash / '.gitignore').write_text('node_modules/\n.next/\n.env\n')
    (dash / 'package.json').write_text('{}')
    (dash / 'package-lock.json').write_text(json.dumps({
        'packages': {'node_modules/dependency': {'version': '1.0.0'}}}))
    git(primary, 'init', '-b', 'main')
    git(primary, 'add', '.')
    git(primary, 'commit', '-m', 'base')
    linked = tmp_path / '.t3/worktrees/ImmoAgent/test branch'
    git(primary, 'worktree', 'add', '-b', 'feature', linked)
    builds(primary)
    builds(linked)
    return linked


@pytest.mark.parametrize('interrupted', [False, True])
def test_preview_then_clean_only_generated_folders_on_an_unmerged_branch(tmp_path, checkout, interrupted):
    (checkout / 'work').write_text('not on main')
    git(checkout, 'add', 'work')
    git(checkout, 'commit', '-m', 'local only')
    dashboard = checkout / 'dashboard'
    (dashboard / '.env').write_text('preserve')
    if interrupted:
        build = dashboard / '.next'
        (build / 'BUILD_ID').unlink()
        (build / 'build-manifest.json').unlink()
        (build / 'diagnostics').mkdir()
        (build / 'diagnostics/framework.json').write_text('{"name":"Next.js"}')
        (build / 'types').mkdir()
        (build / 'types/validator.ts').touch()
        (build / 'cache').mkdir()
    cutoff = time.time() + 10
    assert clean_builds.cleanup(tmp_path, cutoff) == 2
    assert (dashboard / 'node_modules').exists() and (dashboard / '.next').exists()
    assert clean_builds.cleanup(tmp_path, cutoff, apply=True) == 2
    assert not (dashboard / 'node_modules').exists() and not (dashboard / '.next').exists()
    assert (tmp_path / 'projects/ImmoAgent/dashboard/node_modules').is_dir()
    assert (dashboard / '.env').read_text() == 'preserve'
    assert (checkout / 'work').read_text() == 'not on main'
    assert clean_builds.cleanup(tmp_path, cutoff, apply=True) == 0


@pytest.mark.parametrize('blocker', [
    'locked', 'dirty', 'untracked', 'tracked-build', 'recent', 'shared', 'unexpected-file', 'wrong-version',
])
def test_protected_worktrees_are_skipped(tmp_path, checkout, blocker):
    build = checkout / 'dashboard/.next'
    cutoff = time.time() + 10
    if blocker == 'locked':
        git(checkout, 'worktree', 'lock', checkout)
    elif blocker == 'dirty':
        (checkout / 'dashboard/package.json').write_text('{"local":true}')
    elif blocker == 'untracked':
        (checkout / 'draft').touch()
    elif blocker == 'tracked-build':
        git(checkout, 'add', '-f', 'dashboard/.next/BUILD_ID')
        git(checkout, 'commit', '-m', 'tracked')
    elif blocker == 'recent':
        os.utime(build / 'BUILD_ID', (cutoff + 1, cutoff + 1))
    elif blocker == 'unexpected-file':
        (build / 'backup.zip').touch()
    elif blocker == 'wrong-version':
        lock = checkout / 'dashboard/node_modules/.package-lock.json'
        lock.write_text(lock.read_text().replace('1.0.0', '2.0.0'))
    else:
        (tmp_path / 'projects/ImmoAgent/shared').symlink_to(build)
    assert clean_builds.cleanup(tmp_path, cutoff, apply=True) == 0
    assert build.is_dir() and (checkout / 'dashboard/node_modules').is_dir()


def test_running_process_protects_checkout(tmp_path, checkout):
    with subprocess.Popen(['sleep', '60'], cwd=checkout / 'dashboard') as child:
        try:
            assert clean_builds.cleanup(tmp_path, time.time() + 10, apply=True) == 0
        finally:
            child.terminate()


def test_symlinks_and_unrelated_data_are_preserved(tmp_path, checkout):
    dashboard = checkout / 'dashboard'
    modules = dashboard / 'node_modules'
    modules.rename(tmp_path / 'shared')
    modules.symlink_to(tmp_path / 'shared')
    (dashboard / '.next/.env').write_text('preserve')
    assert clean_builds.cleanup(tmp_path, time.time() + 10, apply=True) == 0
    assert modules.is_symlink() and (tmp_path / 'shared/dependency').is_dir()
    assert (dashboard / '.next/.env').read_text() == 'preserve'
