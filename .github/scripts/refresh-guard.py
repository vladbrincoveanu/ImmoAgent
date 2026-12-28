"""Use the independent co-op trigger to recover missed purchase schedules."""
import json
import os
import subprocess
from datetime import datetime, timedelta, timezone

WORKFLOWS = {'scrapeJob.yml': 12, 'daily-revalidation.yml': 6}
QUEUE_STATES = {'queued', 'pending', 'requested', 'waiting'}
RETRY_DELAY = timedelta(hours=2)


def age(run, now):
    return now - datetime.fromisoformat(run['createdAt'].replace('Z', '+00:00'))


def overdue(runs, hours, now):
    # A queue entry is not a successful refresh or evidence of a working runner.
    for run in runs:
        if run['status'] in QUEUE_STATES:
            continue
        failed = run['status'] == 'completed' and run['conclusion'] != 'success'
        if age(run, now) < (RETRY_DELAY if failed else timedelta(hours=hours)):
            return False
    return True


def check(repository, branch, *, dry_run=False):
    for workflow, hours in WORKFLOWS.items():
        # A schedule handed off to the VPS still has old runs on GitHub.
        state = ['gh', 'api', f'repos/{repository}/actions/workflows/{workflow}', '--jq', '.state']
        if subprocess.check_output(state, timeout=30).strip() == b'disabled_manually':
            continue
        listing = ['gh', 'run', 'list', '--repo', repository, '--branch', branch,
                   '--workflow', workflow, '--limit', '30', '--json', 'status,conclusion,createdAt']
        runs = json.loads(subprocess.check_output(listing, timeout=30))
        now = datetime.now(timezone.utc)
        if not overdue(runs, hours, now):
            continue
        # Report overdue work immediately. Allow an already queued run a
        # short grace period before requesting another serialized dispatch.
        if any(run['status'] in QUEUE_STATES and age(run, now) < RETRY_DELAY for run in runs):
            print(f'::warning::{workflow} overdue after {hours}h, waiting up to 2h for the queued run to start')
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
