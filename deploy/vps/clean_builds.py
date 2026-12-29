"""Reclaim reproducible dashboard builds from idle ImmoAgent worktrees on Linux."""
import argparse
from contextlib import suppress
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import time

OUTPUTS = ('node_modules', '.next')


def git(root, *args):
    return subprocess.check_output(
        ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, *args],
        timeout=30, stderr=subprocess.DEVNULL,
    ).decode(errors='surrogateescape')


def linked_worktrees(repo):
    for record in git(repo, 'worktree', 'list', '--porcelain', '-z').split('\0\0'):
        fields = dict(line.partition(' ')[::2] for line in record.split('\0'))
        if 'HEAD' in fields and not {'locked', 'prunable'} & fields.keys():
            root = Path(fields['worktree'])
            if root != repo:
                yield root


def references(parents):
    # A different checkout can borrow the installation through a symlink.
    for parent in parents:
        for directory, dirs, files in os.walk(parent):
            for name in dirs + files:
                path = Path(directory) / name
                if path.is_symlink():
                    yield path.resolve()
            dirs[:] = [d for d in dirs if d not in (*OUTPUTS, '.git', '.venv', 'venv', '__pycache__')]
    # Even bind mounts on the same filesystem must never be traversed during removal.
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        yield Path(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), line.split()[4]))


def busy(root):
    prefix = os.fsencode(root) + b'/'
    for proc in Path('/proc').glob('[0-9]*'):
        with suppress(FileNotFoundError, ProcessLookupError, PermissionError):
            if proc.stat().st_uid != os.getuid() or proc.name == str(os.getpid()):
                continue
            for name in ('cmdline', 'maps'):
                with suppress(PermissionError):
                    if prefix in (proc / name).read_bytes():
                        return True
            for link in (proc / 'cwd', proc / 'exe', *(proc / 'fd').iterdir()):
                with suppress(FileNotFoundError, PermissionError):
                    if Path(os.readlink(link)).is_relative_to(root):
                        return True
    return False


def clean_checkout(root, repo, cutoff):
    # Only a registered, unlocked linked checkout of this repository, with its
    # tracked install recipe intact. Branch ancestry is deliberately irrelevant.
    if root.resolve() != root or (root / 'dashboard').is_symlink() or (root / '.git').is_symlink():
        return False
    admin = Path(git(root, 'rev-parse', '--absolute-git-dir').strip())
    if (admin.resolve().parent != repo / '.git/worktrees' or (admin / 'locked').exists()
            or (admin / 'gitdir').read_text().rstrip('\n') != str(root / '.git')):
        return False
    if any(p.stat().st_mtime >= cutoff for p in (root, admin / 'index', admin / 'logs/HEAD')):
        return False
    if git(root, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'):
        return False
    tracked = git(root, 'ls-files', '--', 'dashboard/package.json', 'dashboard/package-lock.json',
                  'dashboard/node_modules', 'dashboard/.next')
    return tracked.splitlines() == ['dashboard/package-lock.json', 'dashboard/package.json']


def generated(path):
    if path.name == '.next':
        known = {'BUILD_ID', 'cache', 'diagnostics', 'server', 'static', 'trace', 'types',
                 'export-marker.json', 'package.json', 'required-server-files.json'}
        if any(f.name not in known and not f.name.endswith(('-manifest.json', '.js.nft.json'))
               for f in path.iterdir()):
            return False
        if (path / 'BUILD_ID').is_file() and (path / 'build-manifest.json').is_file():
            return True
        # An interrupted build can leave types and diagnostics before writing any manifests.
        framework = path / 'diagnostics/framework.json'
        return (path / 'types/validator.ts').is_file() and (
            (path / 'server/pages-manifest.json').is_file()
            or framework.is_file() and json.loads(framework.read_text())['name'] == 'Next.js')
    installed = json.loads((path / '.package-lock.json').read_text())['packages']
    locked = json.loads((path.parent / 'package-lock.json').read_text())['packages']
    expected = {key.split('/')[1] for key in installed if key.startswith('node_modules/')}
    extra = {child.name for child in path.iterdir()} - expected - {'.bin', '.cache', '.package-lock.json'}
    return bool(expected) and not extra and all(
        not pkg.get('link') and locked[key]['version'] == pkg['version'] for key, pkg in installed.items())


def fail_scan(error):
    raise error


def idle_tree(path, cutoff):
    for directory, dirs, files, fd in os.fwalk(path, onerror=fail_scan):
        for name in dirs + files:
            meta = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if meta.st_uid != os.getuid() or meta.st_mtime >= cutoff:
                return False
            if name in ('.git', '.env', 'WiredTiger', 'mongod.lock', 'PG_VERSION') or name.startswith('.env.'):
                return False
            if stat.S_ISLNK(meta.st_mode):
                if not (Path(directory) / name).resolve().is_relative_to(path):
                    return False
            elif not (stat.S_ISDIR(meta.st_mode) or stat.S_ISREG(meta.st_mode)):
                return False
    return True


def candidates(root, repo, cutoff, protected):
    dash = root / 'dashboard'
    paths = [dash / name for name in OUTPUTS if (dash / name).is_dir()]
    if (not paths or dash.stat().st_mtime >= cutoff or dash in protected or root in protected
            or not clean_checkout(root, repo, cutoff) or busy(root)):
        return {}
    result = {}
    for path in paths:
        meta = path.lstat()
        if (not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.getuid() or meta.st_mtime >= cutoff
                or any(p.is_relative_to(path) for p in protected)
                or not git(root, 'check-ignore', '--', f'dashboard/{path.name}/')
                or not idle_tree(path, cutoff) or not generated(path)):
            return {}
        result[path] = meta
    return result


def cleanup(home, cutoff, *, apply=False):
    repo = home / 'projects/ImmoAgent'
    parents = {home / '.t3/worktrees/ImmoAgent', home / 'worktrees', repo.parent, repo / 'scratchpad/worktrees'}
    protected = set(references(parents | {home / 'work'}))
    count = 0
    for root in linked_worktrees(repo):
        if root.parent not in parents or not root.is_dir():
            continue
        try:
            targets = candidates(root, repo, cutoff, protected)
            if not targets:
                continue
            # Recheck after the tree walk. Use a directory descriptor so a
            # replaced dashboard symlink can't redirect recursive deletion.
            fd = os.open(root / 'dashboard', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                for path, before in targets.items():
                    current = os.stat(path.name, dir_fd=fd, follow_symlinks=False)
                    if (not os.path.samestat(before, current) or current.st_mtime_ns != before.st_mtime_ns
                            or not clean_checkout(root, repo, cutoff) or busy(root)):
                        break
                    if apply:
                        shutil.rmtree(path.name, dir_fd=fd)
                    print('Removed' if apply else 'Would remove', repr(str(path)), flush=True)
                    count += 1
            finally:
                os.close(fd)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print('Skipped', repr(str(root)), type(error).__name__, flush=True)
    print(f'{"Removed" if apply else "Would remove"} {count} generated folders')
    return count


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='remove eligible builds, default is preview')
    args = parser.parse_args()
    if os.getuid() == 0 or not shutil.rmtree.avoids_symlink_attacks:
        raise SystemExit('Run as the workspace owner on Linux')
    cleanup(Path.home(), time.time() - 24 * 3600, apply=args.apply)
