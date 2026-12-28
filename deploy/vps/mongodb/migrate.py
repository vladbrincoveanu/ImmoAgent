"""One-time setup and offline migration of immo. Never read the live worker config."""
import argparse
import fcntl
from getpass import getpass
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

from pymongo import MongoClient
from pymongo.errors import PyMongoError

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'Project'))
from Integration.mongodb_handler import migration_manifest

CONFIG = Path('/etc/immo-mongod')
LOCAL = '127.0.0.1:27018'
OPTIONS = 'replicaSet=immo&directConnection=true&w=majority&retryWrites=true&tls=false'


def initialize():
    """Only a fresh, keyfile-protected local server grants the localhost exception."""
    admin, app, backup = (secrets.token_hex(32) for _ in range(3))
    with MongoClient(LOCAL, directConnection=True, serverSelectionTimeoutMS=10000) as client:
        client.admin.command('replSetInitiate', {
            '_id': 'immo', 'members': [{'_id': 0, 'host': 'localhost:27018'}]
        })
        deadline = time.monotonic() + 60
        while not client.admin.command('hello')['isWritablePrimary']:
            if time.monotonic() >= deadline:
                raise SystemExit('No primary elected')
            time.sleep(0.5)
        # Save credentials before creating users. Never replace a previous installation.
        with (CONFIG / 'admin-uri').open('x') as out:
            out.write(f'mongodb://operator:{admin}@{LOCAL}/admin?{OPTIONS}')
        client.admin.command('createUser', 'operator', pwd=admin, roles=['root'])
    with MongoClient((CONFIG / 'admin-uri').read_text()) as client:
        with (CONFIG / 'MONGODB_URI').open('x') as out:
            out.write(f'mongodb://immoagent:{app}@{LOCAL}/immo?{OPTIONS}')
        client.immo.command('createUser', 'immoagent', pwd=app, roles=['readWrite'])
        with (CONFIG / 'backup.json').open('x') as out:
            json.dump({'uri': f'mongodb://backup:{backup}@{LOCAL}/?authSource=admin&{OPTIONS}'}, out)
        client.admin.command('createUser', 'backup', pwd=backup, roles=['backup'])
    print('Local database initialized. Worker and dashboard settings are unchanged.')


def run_tool(name, uri, archive, *options):
    # The tools accept JSON as YAML. Their error output can include URIs and failed rows.
    result = subprocess.run([name, '--config=/dev/stdin', '--gzip', f'--archive={archive}', *options],
                            input=json.dumps({'uri': uri}), text=True,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise SystemExit(f'{name} failed ({result.returncode}). Do not switch clients.')


def verify(source, target):
    expected = migration_manifest(source)
    if not expected.get('listings', {}).get('count'):
        raise SystemExit('No source listings. Check the source database.')
    actual = migration_manifest(target)
    changed = [name for name in expected.keys() | actual.keys() if expected.get(name) != actual.get(name)]
    if changed:
        raise SystemExit('Verification failed. Do not switch clients. Check collections: ' + ', '.join(sorted(changed)))
    print(f"Verified {len(expected)} collections and {sum(c['count'] for c in expected.values())} documents, "
          "including collection options and indexes.")


def migrate(source_uri, copy):
    if not source_uri.startswith(('mongodb://', 'mongodb+srv://')):
        raise SystemExit('Expected the source MongoDB URI on stdin')
    local_uri = (CONFIG / 'MONGODB_URI').read_text().strip()
    if not local_uri.endswith(f'@{LOCAL}/immo?{OPTIONS}'):
        raise SystemExit('Expected the generated local application URI')
    with MongoClient(source_uri, readPreference='primary', serverSelectionTimeoutMS=15000) as source, \
            MongoClient(local_uri, serverSelectionTimeoutMS=10000) as target:
        hello = target.admin.command('hello')
        if hello.get('setName') != 'immo' or not hello['isWritablePrimary']:
            raise SystemExit('Expected the local immo replica set primary')
        if copy:
            if Path('/etc/immoagent/live').exists():
                raise SystemExit('Stop the VPS workers first')
            if target.immo.list_collection_names():
                raise SystemExit('Refusing to restore into a nonempty immo database')
            if 'listings' not in source.immo.list_collection_names():
                raise SystemExit('Missing immo.listings on source')
            # Keep the original archive even on restore failure. Never drop or merge collections.
            folder = Path('/var/backups') / f'immo-{time.time_ns()}'
            folder.mkdir(mode=0o700)
            partial = folder / 'partial.gz'
            archive = folder / 'immo.archive.gz'
            run_tool('mongodump', source_uri, partial, '--db=immo', '--readPreference=primary')
            partial.rename(archive)
            print(f'Backup saved in {archive}', flush=True)
            run_tool('mongorestore', local_uri, archive, '--nsInclude=immo.*', '--stopOnError')
        verify(source.immo, target.immo)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['init', 'copy', 'verify'])
    parser.add_argument('--writers-stopped', action='store_true')
    args = parser.parse_args()
    if args.action == 'copy' and not args.writers_stopped:
        parser.error('Pause and drain all writers first, then pass --writers-stopped')
    os.umask(0o077)
    try:
        with (CONFIG / 'migration.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if args.action == 'init':
                initialize()
            else:
                uri = getpass('Source MongoDB URI: ') if sys.stdin.isatty() else sys.stdin.readline().strip()
                migrate(uri, args.action == 'copy')
    except (OSError, PyMongoError, ValueError) as error:
        raise SystemExit(f'{args.action} failed ({type(error).__name__}). Do not switch clients.') from None
