"""Use the independent co-op trigger to recover missed purchase schedules."""
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone

WORKFLOWS = {'scrapeJob.yml': 12, 'daily-revalidation.yml': 26}


def overdue(runs, hours, now):
    # gh returns newest first. Failed attempts get a cooldown, but only
    # successful runs restart the normal freshness interval.
    for run in runs:
        started = datetime.fromisoformat(run['createdAt'].replace('Z', '+00:00'))
        # A stale runner must not block recovery indefinitely. The workflow
        # concurrency group serializes a replacement with any remaining work.
        failed = run['status'] == 'completed' and run['conclusion'] != 'success'
        interval = 2 if failed else hours
        if now - started < timedelta(hours=interval):
            return False
    return True


def check(repository, branch, *, dry_run=False):
    for workflow, hours in WORKFLOWS.items():
        listing = ['gh', 'run', 'list', '--repo', repository, '--branch', branch,
                   '--workflow', workflow, '--limit', '30', '--json', 'status,conclusion,createdAt']
        runs = json.loads(subprocess.check_output(listing, timeout=30))
        if not overdue(runs, hours, datetime.now(timezone.utc)):
            continue
        print(f'{workflow} missed its schedule for {hours}h, recovery due')
        if dry_run:
            continue
        dispatch = ['gh', 'workflow', 'run', workflow, '--repo', repository, '--ref', branch]
        if workflow == 'scrapeJob.yml':
            dispatch.extend(['-f', 'recovery=true'])
        subprocess.run(dispatch, check=True, timeout=30)


if __name__ == '__main__':
    check(os.environ['GITHUB_REPOSITORY'], 'main', dry_run=os.getenv('DRY_RUN') == '1')
