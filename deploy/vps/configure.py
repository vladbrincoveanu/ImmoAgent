"""Write worker credentials as individual 0600 files. Never accept values in argv."""
from getpass import getpass
import json
import os
from pathlib import Path
import re
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from units import CREDENTIALS

CONFIG = Path('/etc/immoagent')


def validate(values):
    missing = {key for key in CREDENTIALS if not values.get(key, '').strip()}
    if missing:
        raise SystemExit('Missing required settings: ' + ', '.join(sorted(missing)))
    if not values['MONGODB_URI'].startswith(('mongodb://', 'mongodb+srv://')):
        raise SystemExit('Expected a MongoDB URI')
    if not re.fullmatch('[a-fA-F0-9]{64}', values['MCP_MAIL_QUEUE_KEY']):
        raise SystemExit('MCP_MAIL_QUEUE_KEY must match the dashboard’s existing 64 hex digits')
    if not any(item.strip() for item in values['COOP_CHANNEL_ALERT_OWNERS'].split(',')):
        raise SystemExit('Broadcast channels require COOP_CHANNEL_ALERT_OWNERS')


def configure(dest, changes, check=False):
    if not set(changes) <= CREDENTIALS:
        raise SystemExit('Unknown credential name')
    for key, value in changes.items():
        if not isinstance(value, str) or not value.strip() or any(c in value for c in '\r\n\0'):
            raise SystemExit(f'Invalid value for {key}')
    for key, value in changes.items():
        with tempfile.NamedTemporaryFile('w', dir=dest, delete=False) as f:
            f.write(value)
        os.replace(f.name, dest / key)
    if check:
        validate({key: (dest / key).read_text().rstrip('\r\n')
                  for key in CREDENTIALS if (dest / key).is_file()})


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('Run as administrator')
    os.umask(0o077)
    CONFIG.mkdir(exist_ok=True, mode=0o700)
    if (CONFIG / 'live').exists():
        raise SystemExit('Stop the workers before changing credentials')
    if sys.argv[1:] == ['--stdin']:
        configure(CONFIG, json.load(sys.stdin))
    elif sys.argv[1:] == ['--check']:
        configure(CONFIG, {}, check=True)
    elif not sys.argv[1:] and sys.stdin.isatty():
        changes = {}
        for key in sorted(CREDENTIALS):
            note = 'keep existing' if (CONFIG / key).exists() else 'required'
            value = getpass(f'{key} ({note}): ')
            if value:
                changes[key] = value
        configure(CONFIG, changes, check=True)
    else:
        raise SystemExit('Run interactively or supply --stdin or --check')
