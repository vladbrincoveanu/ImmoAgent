"""Run the dashboard on this VPS. Run as administrator from a reviewed release. See README.md."""
import argparse
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import ssl
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
REPO = 'vladbrincoveanu/ImmoAgent'
WORKFLOW = 'web.yml'
SITE = 'immo-wien.xyz'
ADDRESS = '95.216.219.187'
NAMESERVER = 'launch1.spaceship.net'
CADDY_URL = 'https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_amd64.tar.gz'
CADDY_SHA256 = '5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb'
OPT = Path('/opt/immo-web')
ETC = Path('/etc/immo-web')
STATE = Path('/var/lib/immo-web')
RELEASES = STATE / 'releases'
STATIC = STATE / 'static'
RECORD = STATE / 'state.json'
MARK = STATE / 'active-1'  # Caddy serves slot 1 while this exists, else slot 2.
DRAIN = 290  # Live listing streams end by themselves after 270 seconds.
UNITS = Path('/etc/systemd/system')
GATEWAY = Path('/opt/immo-db-tls/haproxy.cfg')
# The database-only configuration that this release knows how to replace.
OLD_GATEWAY_SHA256 = '36748c6269a2ee7901477bacde9b3e998268646a1e8adddc6228b12d22f0c815'
STATUS = Path('/run/immo-web.status')
KEYS = {'MONGODB_URI', 'SITE_OPERATOR_NAME', 'SITE_OPERATOR_ADDRESS', 'SITE_OPERATOR_DETAILS', 'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET', 'GOOGLE_SITE_VERIFICATION', 'STRIPE_SECRET_KEY', 'STRIPE_PRICE_ID',
        'STRIPE_WEBHOOK_SECRET', 'MCP_MAIL_QUEUE_KEY', 'MCP_DELIVERY_SECRET', 'ADMIN_PASSWORD', 'POSTHOG_PROJECT_TOKEN',
        'TELEGRAM_MAIN_BOT_TOKEN', 'SMTP_USER', 'SMTP_PASSWORD', 'SOCIAL_CRON_SECRET', 'SOCIAL_TOKEN_KEY',
        'FAVOURITE_MAIL'}


def step(message):
    print(message, flush=True)
    STATUS.write_text(message + '\n')
    STATUS.chmod(0o644)


def run(*args, **options):
    return subprocess.run(args, check=True, text=True, timeout=180, **options)


def active(unit):
    return subprocess.run(['systemctl', 'is-active', '--quiet', unit]).returncode == 0


def replace(path, text, mode=0o644):
    temporary = path.with_name(path.name + '.new')
    temporary.unlink(missing_ok=True)
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), 'w') as file:
        file.write(text)
        os.fchmod(file.fileno(), mode)
        file.flush()
        os.fsync(file.fileno())
    temporary.replace(path)


# --- Settings ---

def quote(value):
    value = value.strip()
    if not value or any(ord(character) < 32 for character in value):
        raise SystemExit('Expected one non-empty line')
    return '"' + re.sub(r'(["\\$`])', r'\\\1', value) + '"'


def settings():
    path = ETC / 'env'
    lines = path.read_text().splitlines() if path.exists() else []
    return dict(line.split('=', 1) for line in lines if line)


def save(changes):
    unknown = set(changes) - KEYS
    if unknown:
        raise SystemExit('Unknown setting: ' + ', '.join(sorted(unknown)))
    values = settings() | {key: quote(value) for key, value in changes.items()}
    replace(ETC / 'env', ''.join(f'{key}={value}\n' for key, value in sorted(values.items())), 0o600)


def ask(keys):
    """Hidden prompts, so that no value lands in the shell history."""
    changes = {}
    for key in keys:
        if key not in KEYS:
            raise SystemExit('Unknown setting: ' + key)
        value = getpass.getpass(f'{key} (Enter to skip): ')
        if value.strip():
            changes[key] = value
    return changes


# --- Releases from GitHub ---

def api(path):
    # Public metadata over TLS, without a session, so it can vouch for what the operator downloads.
    request = urllib.request.Request(f'https://api.github.com/repos/{REPO}/{path}',
                                     headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'web-update'})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def trusted(build):
    return (build['path'].split('@')[0] == '.github/workflows/' + WORKFLOW and build['head_branch'] == 'main'
            and build['event'] in ('push', 'workflow_dispatch') and build['conclusion'] == 'success'
            and build['head_repository']['full_name'] == REPO)


def newest():
    builds = api(f'actions/workflows/{WORKFLOW}/runs?branch=main&status=success&per_page=20')['workflow_runs']
    return next((build for build in sorted(builds, key=lambda item: item['run_number'], reverse=True) if trusted(build)), None)


def download(build, directory):
    version = build['head_sha']
    found = api(f"actions/runs/{build['id']}/artifacts?name=immo-web-{version}")['artifacts']
    artifact = next((item for item in found if not item['expired']
                     and re.fullmatch('sha256:[0-9a-f]{64}', item.get('digest') or '')), None)
    if not artifact:
        raise SystemExit(f'No release left for {version}. Run the {WORKFLOW} workflow on main again.')
    target = Path(directory, 'artifact.zip')
    with target.open('wb') as file:
        # Only the operator has a GitHub session. The digest below decides whether to trust the bytes.
        subprocess.run(['runuser', '-u', 'factory', '--', 'env', 'HOME=' + pwd.getpwnam('factory').pw_dir,
                        'GH_PROMPT_DISABLED=1', 'gh', 'api', f"repos/{REPO}/actions/artifacts/{artifact['id']}/zip"],
                       cwd='/', stdout=file, check=True, timeout=600)
    with target.open('rb') as file:
        if 'sha256:' + hashlib.file_digest(file, 'sha256').hexdigest() != artifact['digest']:
            raise SystemExit('The download does not match the digest on GitHub')
    with zipfile.ZipFile(target) as files:
        return Path(files.extract('web.tar.gz', directory))


def unpack(archive, version):
    """Releases hold no secrets. Root owns them, so the running site cannot change its own code."""
    target = RELEASES / version
    if target.exists():
        return
    if shutil.disk_usage(RELEASES).free < 2 << 30:
        raise SystemExit('Less than 2 GB of free disk space')
    with tempfile.TemporaryDirectory(dir=RELEASES, prefix='.new-') as directory:
        with tarfile.open(archive) as files:
            files.extractall(directory, filter='data')
        if Path(directory, 'REVISION').read_text().strip() != version or not Path(directory, 'server.js').is_file():
            raise SystemExit('Not a dashboard release of ' + version)
        run('chmod', '-R', 'u=rwX,go=rX', directory)
        os.rename(directory, target)
        os.mkdir(directory)  # Leave the context manager something to remove.


# --- Two slots ---

def record():
    """What visitors get, read from what Caddy reads, so that an interruption cannot split the two."""
    slot = 1 if MARK.exists() else 2 if (STATE / 'slot-2').is_symlink() else None
    version = (STATE / f'slot-{slot}').readlink().name if slot else None
    saved = json.loads(RECORD.read_text()) if RECORD.exists() else {'previous': None, 'failed': None}
    return {'slot': slot, 'version': version} | saved


def get(port, path, timeout=30):
    request = urllib.request.Request(f'http://127.0.0.1:{port}{path}', headers={'Host': SITE, 'X-Forwarded-Proto': 'https'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode()


def healthy(slot):
    """The site answers and reads the database. Then fill the cached pages, which the build leaves empty."""
    port, unit, deadline = 3100 + slot, f'immo-web@{slot}', time.monotonic() + 90
    while True:
        try:
            get(port, '/api/destinations')
            json.loads(get(port, '/api/listings/top?limit=1', 60))
            break
        except (OSError, ValueError) as error:
            if time.monotonic() > deadline:
                raise SystemExit(f'{unit} did not become healthy: {error}') from None
            time.sleep(1)
    for path in ('/dashboard', '/dashboard/map'):
        for _ in range(10):
            try:
                if 'loadedAt' in get(port, path, 60):
                    break
            except OSError:
                pass
            time.sleep(1)
        else:
            print(f'Note: {path} has no homes yet. It tries again on the next visit.')


def place(source, target):
    """Visitors may be reading the target. Never rewrite it, and let a new file appear complete."""
    if os.path.exists(target):
        os.utime(target)
    else:
        shutil.copyfile(source, target + '.new')
        os.replace(target + '.new', target)


def publish(*versions):
    """Scripts and styles have unique names. Keep them for a month after their release was last live."""
    for version in versions:
        shutil.copytree(RELEASES / version / '.next/static', STATIC, dirs_exist_ok=True, copy_function=place)
    for path in STATIC.rglob('*'):
        if path.is_file() and path.stat().st_mtime < time.time() - 30 * 86400:
            path.unlink()


def switch(version, failed=None):
    """Start the release beside the running one. Visitors move only once it is healthy."""
    now = record()
    previous = now['version']
    if version == previous:  # A restart with other settings.
        previous, failed = now['previous'], now['failed']
    old, slot = now['slot'], 2 if now['slot'] == 1 else 1
    step(f'Starting {version[:8]} in slot {slot}')
    subprocess.run(['systemctl', 'stop', f'immo-web-drain-{slot}.timer'], stderr=subprocess.DEVNULL)
    publish(*filter(None, {now['version'], version}))
    link = STATE / f'slot-{slot}'
    temporary = STATE / f'.slot-{slot}'
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(RELEASES / version)
    temporary.replace(link)
    try:
        run('systemctl', 'restart', f'immo-web@{slot}')
        healthy(slot)
    except (SystemExit, subprocess.SubprocessError):
        subprocess.run(['systemctl', 'stop', f'immo-web@{slot}'])
        if version != now['version']:
            replace(RECORD, json.dumps({'previous': now['previous'], 'failed': version}))
        raise
    run('systemctl', 'enable', '--quiet', f'immo-web@{slot}')
    replace(RECORD, json.dumps({'previous': previous, 'failed': failed}))
    if slot == 1:
        MARK.touch()
    else:
        MARK.unlink()
    if old:
        run('systemctl', 'disable', '--quiet', f'immo-web@{old}')
        run('systemd-run', '--quiet', '--collect', f'--unit=immo-web-drain-{old}', f'--on-active={DRAIN}',
            'systemctl', 'stop', f'immo-web@{old}')
    for path in RELEASES.iterdir():
        if path.name not in (version, previous):
            shutil.rmtree(path)
    step(f'Live: {version} in slot {slot}')


def update():
    now, build = record(), newest()
    if not build or build['head_sha'] in (now['version'], now['failed']):
        return
    version = build['head_sha']
    if now['version'] and api(f"compare/{now['version']}...{version}")['status'] != 'ahead':
        return  # A rerun of an older build.
    with tempfile.TemporaryDirectory(dir=STATE) as directory:
        unpack(download(build, directory), version)
    switch(version)


def rollback():
    now = record()
    if not now['previous']:
        raise SystemExit('No previous release on this machine')
    # The timer must not bring the same release back. The next one on main goes live as usual.
    switch(now['previous'], failed=now['version'])


# --- HTTPS and the shared port 443 ---

def front():
    """Start Caddy only when the domain points here. Earlier attempts would use up the certificate limits."""
    if active('immo-caddy'):
        return True
    answer = subprocess.run(['dig', '+short', '+time=3', '+tries=2', '@' + NAMESERVER, SITE, 'A'],
                            text=True, capture_output=True, timeout=30).stdout.split()
    if answer != [ADDRESS]:
        step(f'Ready. Waiting for the DNS record: {SITE} must point to {ADDRESS} only, now {" ".join(answer) or "no answer"}')
        return False
    run('systemctl', 'enable', '--quiet', '--now', 'immo-caddy')
    step(f'{SITE} points here. Caddy is getting its certificate.')
    return True


def certificate(name=None):
    """Whatever certificate the public port shows, without trusting it. None when the handshake ends early."""
    context = ssl._create_unverified_context()
    try:
        with socket.create_connection((ADDRESS, 443), 10) as raw, context.wrap_socket(raw, server_hostname=name) as secure:
            return secure.getpeercert(binary_form=True)
    except OSError:
        return None


def gateway():
    """Let the database gateway share port 443. Go back by itself if the database route does not return."""
    new = (HERE / 'haproxy.cfg').read_text()
    saved = GATEWAY.with_suffix('.cfg.database-only')
    database = certificate()
    if GATEWAY.read_text() == new:
        if database and certificate(SITE) != database:
            return
        old = saved.read_text()  # An earlier run stopped halfway. Finish it.
    else:
        old = GATEWAY.read_text()
        if hashlib.sha256(old.encode()).hexdigest() != OLD_GATEWAY_SHA256:
            raise SystemExit(f'{GATEWAY} differs from the reviewed configuration. Nothing changed.')
        if not database:
            raise SystemExit('The database gateway does not answer. Nothing changed.')
        replace(saved, old)
    step('Sharing port 443 between the site and the database')
    replace(GATEWAY, new)
    try:
        run('systemctl', 'restart', 'immo-db-tls')
        for _ in range(20):
            answer = certificate()
            if answer and answer == (database or answer) and certificate(SITE) != answer:
                return
            time.sleep(0.5)
        raise SystemExit('The database route did not come back')
    except (SystemExit, subprocess.SubprocessError):
        replace(GATEWAY, old)
        run('systemctl', 'restart', 'immo-db-tls')
        print('Restored the database-only gateway.', file=sys.stderr)
        raise


def uninstall():
    old = GATEWAY.with_suffix('.cfg.database-only')
    if old.exists():
        replace(GATEWAY, old.read_text())
        run('systemctl', 'restart', 'immo-db-tls')
        old.unlink()
    run('systemctl', 'disable', '--now', 'immo-web-update.timer', 'immo-caddy', 'immo-web@1', 'immo-web@2')
    step('Stopped. Settings and certificates stay in /etc/immo-web and /var/lib/private/immo-caddy.')


# --- Installation ---

def install(archive=None, version=None, caddy=None):
    if not run('/usr/bin/node', '--version', capture_output=True).stdout.startswith('v22.'):
        raise SystemExit('Expected Node.js 22 at /usr/bin/node')
    for path, mode in ((OPT, 0o755), (ETC, 0o755), (STATE, 0o755), (RELEASES, 0o755)):
        path.mkdir(mode=mode, parents=True, exist_ok=True)
    if 'MONGODB_URI' not in settings():
        save({'MONGODB_URI': Path('/etc/immo-mongod/MONGODB_URI').read_text()})
    missing = [key for key in ('SITE_OPERATOR_NAME', 'SITE_OPERATOR_ADDRESS') if key not in settings()]
    if missing and sys.stdin.isatty():
        print('The legal notice shows your name and address. Austrian law requires it.')
        save(ask(missing))
    if not (OPT / 'caddy').exists():
        with tempfile.TemporaryDirectory() as directory:
            source = Path(caddy or Path(directory, 'caddy.tar.gz'))
            if not caddy:
                urllib.request.urlretrieve(CADDY_URL, source)
            if hashlib.sha256(source.read_bytes()).hexdigest() != CADDY_SHA256:
                raise SystemExit('The Caddy download does not match its checksum')
            with tarfile.open(source) as files:
                files.extract('caddy', directory, filter='data')
            shutil.copy(Path(directory, 'caddy'), OPT / 'caddy.new')
            (OPT / 'caddy.new').chmod(0o755)
            (OPT / 'caddy.new').replace(OPT / 'caddy')
    replace(OPT / 'web.py', Path(__file__).read_text())
    for name in ('Caddyfile', 'acme.caddy'):
        replace(ETC / name, (HERE / name).read_text())
    for name in ('immo-web@.service', 'immo-caddy.service', 'immo-web-update.service', 'immo-web-update.timer'):
        replace(UNITS / name, (HERE / name).read_text())
    run('systemctl', 'daemon-reload')
    if archive:
        unpack(archive, version)
        switch(version)
    elif version := record()['version']:
        switch(version)  # Installed before. Use the new unit and settings.
        run('systemctl', 'try-restart', 'immo-caddy')
    else:
        update()
    if not record()['version']:
        raise SystemExit(f'No release to start. Run the {WORKFLOW} workflow on main first.')
    gateway()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('install', 'update', 'rollback', 'uninstall'):
        commands.add_parser(name)
    commands.add_parser('set', help='Ask for settings and restart the site with them').add_argument('key', nargs='+')
    options = parser.parse_args()
    if os.geteuid():
        raise SystemExit('Run as root')
    os.umask(0o022)
    with open('/run/immo-web.lock', 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | (fcntl.LOCK_NB if options.command == 'update' else 0))
        except BlockingIOError:
            return
        if options.command == 'install':
            install()
            # Only the live install follows GitHub releases and requests public certificates.
            run('systemctl', 'enable', '--quiet', '--now', 'immo-web-update.timer')
            front()
        elif options.command == 'update':
            front()
            update()
        elif options.command == 'rollback':
            rollback()
        elif options.command == 'uninstall':
            uninstall()
        elif changes := ask(options.key):
            save(changes)
            switch(record()['version'])


if __name__ == '__main__':
    main()
