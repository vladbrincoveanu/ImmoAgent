"""Generate reviewable systemd units for the worker release."""
import argparse
from pathlib import Path

SCHEDULES = {
    # Two discovery slots per hour, both offset from the deeper :17 pass.
    'quick': ('*-*-* 05..20:07,37:00 UTC',),
    'deep': ('Mon..Fri *-*-* 06,11,15,18:17:00 UTC', 'Sat *-*-* 09:17:00 UTC'),
    'recovery': ('*-*-* 00/2:54:00 UTC',),
    'availability': ('*-*-* 01,05,09,13,17,21:43:00 UTC',),
    'rent': ('*-*-* 04:17:00 UTC',),
    'umland': ('*-*-* 04,15:27:00 UTC',),
    'houses': ('*-*-* 04,15:27:00 UTC',),
    'mail': ('*-*-* *:*:15 UTC',),
    'sweep': ('*-*-* *:00:00 UTC', 'Mon..Sat *-*-* 06..20:30:00 UTC'),
}
LIMITS = {'quick': 10, 'deep': 310, 'recovery': 300, 'availability': 220, 'availability-recovery': 220,
          'rent': 30, 'umland': 60, 'houses': 60, 'mail': 2, 'sweep': 20,
          'reports': 60, 'check': 2}
FEEDS = ('mygewo', 'willhaben')
SMTP = ('SMTP_USER', 'SMTP_PASSWORD')
TELEGRAM = ('TELEGRAM_MAIN_BOT_TOKEN',)
ALERTS = SMTP + TELEGRAM + ('TELEGRAM_COOP_CHANNEL_ID', 'TELEGRAM_PRIVATE_COOP_CHANNEL_ID',
                            'COOP_CHANNEL_ALERT_OWNERS')
EXTRA = {**{name: ALERTS for name in (*FEEDS, 'sweep')},
         'reports': TELEGRAM + ('TELEGRAM_MAIN_CHAT_ID',),
         'check': SMTP + TELEGRAM + ('TELEGRAM_MAIN_CHAT_ID', 'TELEGRAM_COOP_CHANNEL_ID',
                                    'TELEGRAM_PRIVATE_COOP_CHANNEL_ID'),
         'mail': SMTP + ('MCP_MAIL_QUEUE_KEY', 'WAITLIST_OWNER_EMAIL')}
# All of these are in use on the production workflows being retired.
CREDENTIALS = {'MONGODB_URI', *(key for keys in EXTRA.values() for key in keys)}


def service(job, root, config):
    continuous = job in FEEDS
    attached = job != 'check'
    fast = continuous or job in ('mail', 'sweep')
    settings = ['[Unit]', 'Description=ImmoAgent ' + job, 'After=network-online.target']
    if attached:
        settings.extend(['PartOf=immoagent.target', f'ConditionPathExists={config}/live'])
    if job == 'deep':
        settings.append('OnSuccess=immoagent-reports.service')
    if job == 'recovery':
        settings.append('Wants=immoagent-availability-recovery.service')
    settings.extend(['', '[Service]', 'User=immoagent', 'Group=immoagent',
                     'StateDirectory=immoagent', 'StateDirectoryMode=0700',
                     'WorkingDirectory=/var/lib/immoagent', 'UMask=0077',
                     'Environment=TZ=UTC',
                     'NoNewPrivileges=yes', 'PrivateTmp=yes', 'PrivateDevices=yes',
                     'ProtectHome=yes', 'ProtectSystem=strict', 'ProtectKernelTunables=yes',
                     'ProtectControlGroups=yes', 'ProtectKernelModules=yes', 'CapabilityBoundingSet=',
                     'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6', 'LimitCORE=0',
                     'TimeoutStopSec=150', 'TasksMax=128',
                     'Slice=immoagent-fast.slice' if fast else 'Slice=immoagent-batch.slice'])
    if 'SMTP_USER' in EXTRA.get(job, ()):
        settings.append('Environment=SMTP_PORT=587')
    for key in ('MONGODB_URI', *EXTRA.get(job, ())):
        settings.append(f'LoadCredential={key}:{config}/{key}')
    settings.append(f'ExecStart={root}/venv/bin/python -I -B -u {root}/deploy/vps/job.py {job}')
    if continuous:
        settings.extend(['Type=notify', 'TimeoutStartSec=5min', 'Restart=always', 'RestartSec=15s'])
    else:
        settings.extend(['Type=oneshot', f'TimeoutStartSec={LIMITS[job]}min'])
    return '\n'.join(settings) + '\n'


def render(dest, root, config):
    dest.mkdir(parents=True, exist_ok=True)
    enabled = ['immoagent-' + job + '.service' for job in FEEDS]
    for job in (*FEEDS, *LIMITS):
        (dest / f'immoagent-{job}.service').write_text(service(job, root, config))
    for job, times in SCHEDULES.items():
        name = f'immoagent-{job}.timer'
        enabled.append(name)
        calendar = '\n'.join(f'OnCalendar={when}' for when in times)
        persist = 'no' if job in ('quick', 'sweep', 'mail', 'recovery') else 'yes'
        (dest / name).write_text(f"""[Unit]
Description=ImmoAgent {job} schedule
PartOf=immoagent.target
ConditionPathExists={config}/live

[Timer]
{calendar}
Persistent={persist}
AccuracySec=1s
""")
    for group, cpu, memory, weight in [('fast', 125, '1500M', 200), ('batch', 150, '2500M', 50)]:
        (dest / f'immoagent-{group}.slice').write_text(f"""[Slice]
CPUQuota={cpu}%
CPUWeight={weight}
MemoryMax={memory}
""")
    (dest / 'immoagent.target').write_text(f"""[Unit]
Description=ImmoAgent production workers
ConditionPathExists={config}/live
Wants=network-online.target {' '.join(enabled)}
After=network-online.target

[Install]
WantedBy=multi-user.target
""")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dest', type=Path)
    parser.add_argument('--root', type=Path, default=Path('/opt/immoagent/current'))
    parser.add_argument('--config', type=Path, default=Path('/etc/immoagent'))
    args = parser.parse_args()
    render(args.dest, args.root, args.config)
