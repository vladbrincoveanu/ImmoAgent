"""Worker entry points. Run from a writable state directory with python -I."""
import fcntl
import json
import os
from pathlib import Path
import runpy
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'Project'))

# Both schedules use the enabled purchase publishers. DerStandard is opt-in
# and co-ops have their own alert workers.
SCHEDULED_SOURCES = 'willhaben,immo_kurier,wohnnet,findmyhome,nachrichten,immo_sn,tips,ohne_makler'
JOBS = {
    'mygewo': ('coop_worker', 'mygewo'),
    'willhaben': ('coop_worker', 'willhaben'),
    'sweep': ('coop_worker', 'sweep'),
    'mail': ('Application.waitlist_mail',),
    'rent': ('refresh_transfer_rents', '--apply'),
    'houses': ('Application.scraping.vienna_houses',),
    'umland': ('Application.scraping.umland',),
}


def credentials(directory):
    for path in directory.iterdir():
        value = path.read_text().rstrip('\r\n')
        if not value or '\n' in value or '\r' in value:
            raise SystemExit(f'Invalid credential file {path.name}')
        os.environ[path.name] = value
    if not os.environ.get('MONGODB_URI'):
        raise SystemExit('Missing MONGODB_URI')


def purchases(job):
    from Application.main import main, parse_args

    with open('purchase.lock', 'a') as lock:
        try:
            # One running scan, no backlog of obsolete discovery ticks. A full
            # scan may wait for a quick scan, never the other way round.
            fcntl.flock(lock, fcntl.LOCK_EX | (0 if job == 'deep' else fcntl.LOCK_NB))
        except BlockingIOError:
            print(f'Skipped {job}, purchase scan already active')
            return
        stamp = Path('last-full-scan')
        if job == 'quick':
            main(parse_args(['--purchase-refresh', '--quick-scan', '--sources', SCHEDULED_SOURCES]))
            return
        if job == 'recovery':
            # Mirrors refresh-guard.py without giving this host an Actions token.
            if stamp.exists() and time.time() - stamp.stat().st_mtime < 12 * 3600:
                return
            main(parse_args(['--purchase-refresh']))
        else:
            main(parse_args(['--require-fresh-purchases', '--skip-images',
                             '--sources', SCHEDULED_SOURCES]))
        stamp.touch()


def revalidate(job):
    with open('availability.lock', 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        stamp = Path('last-availability')
        if job == 'availability-recovery' and stamp.exists() and time.time() - stamp.stat().st_mtime < 6 * 3600:
            return
        availability()
        stamp.touch()


def availability():
    from Application.cleanup import scheduled_revalidation
    from Integration.mongodb_handler import MongoDBHandler

    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if db.collection is None:
            raise SystemExit('MongoDB unavailable')
        stats = scheduled_revalidation(db)
        print(dict(stats))
        if stats['due'] and not stats['saved']:
            raise SystemExit('No availability checkpoints written')
        if stats['checked'] < stats['due'] or stats['blocked'] or stats['unknown']:
            print('Incomplete coverage. Outstanding listings rotate into the next run.')
    finally:
        db.close()


def check_providers(*, reports=True):
    """Verify access before handing off. Never send a message or log provider URLs."""
    import smtplib
    import ssl

    import requests
    from Application.waitlist_mail import authenticate

    host = 'smtp.gmail.com'
    try:
        with smtplib.SMTP(host, 587, timeout=10) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            authenticate(smtp, host, os.environ['SMTP_USER'].strip(), os.environ['SMTP_PASSWORD'])
    except Exception:
        raise SystemExit('SMTP authentication failed') from None

    base = 'https://api.telegram.org/bot' + os.environ['TELEGRAM_MAIN_BOT_TOKEN']

    def telegram(method, key=None, **data):
        if key:
            data['chat_id'] = os.environ[key]
        try:
            response = requests.post(f'{base}/{method}', timeout=10, allow_redirects=False,
                                     data=data)
            if response.status_code != 200 or response.json().get('ok') is not True:
                raise ValueError
            return response.json()['result']
        except Exception:
            raise SystemExit(f"Telegram check failed for {key or 'bot'}") from None

    bot = telegram('getMe')
    destinations = ['TELEGRAM_COOP_CHANNEL_ID', 'TELEGRAM_PRIVATE_COOP_CHANNEL_ID']
    if reports and telegram('getChat', 'TELEGRAM_MAIN_CHAT_ID')['type'] == 'channel':
        destinations.insert(0, 'TELEGRAM_MAIN_CHAT_ID')
    for key in destinations:
        member = telegram('getChatMember', key, user_id=bot['id'])
        # A direct chat has no administrators. Membership alone is insufficient in a channel.
        if member.get('status') == 'member' and telegram('getChat', key).get('type') == 'private':
            continue
        if member.get('status') != 'administrator' or member.get('can_post_messages') is not True:
            raise SystemExit(f'Telegram bot cannot post to {key}')


def check(online, *, providers=True, reports=True):
    import coop_worker
    from Application import waitlist_mail
    from Application.helpers.vienna_addresses import load_address_index
    from Integration.mongodb_handler import MongoDBHandler

    load_address_index()
    if reports:
        import subprocess
        import run_top5
        import refresh_transfer_rents
        from Application import main
        from Application.scraping import umland, vienna_houses

        subprocess.run(['node', 'scripts/score-purchases.cjs'], cwd=ROOT / 'dashboard',
                       input=json.dumps({'market': [], 'preferences': {}}), text=True, check=True)
    if online:
        db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
        try:
            if db.collection is None:
                raise SystemExit('MongoDB unavailable')
            db.check_worker_permissions()
            # Exercise read access with a sentinel URL. Do not initialize
            # indexes, save a test listing or send a test notification.
            if db.get_listings_by_urls(['https://example.invalid/preflight']) is None:
                raise SystemExit('Cannot read immo.listings')
            if not providers:
                # Check the image's browser for opt-in scans without loading any ads.
                from Application.scraping.derstandard_scraper import DerStandardScraper
                browser = DerStandardScraper(config={}, mongo=db)
                if not browser.driver:
                    raise SystemExit('Cannot launch the deep scan browser')
                browser.driver.quit()
                browser.driver = None
        finally:
            db.close()
        if providers:
            check_providers(reports=reports)
    print('Worker checks passed' if online else 'Offline worker checks passed')


def main(job):
    if job == 'offline':
        check(False)
        return
    credentials(Path(os.environ['CREDENTIALS_DIRECTORY']))
    if job == 'check':
        check(True)
    elif job == 'coopcheck':
        check(True, reports=False)
    elif job == 'dbcheck':
        import socket
        # K3s has no CoreDNS. Verify the worker can resolve a real scan source.
        socket.getaddrinfo('www.willhaben.at', 443)
        check(True, providers=False)
    elif job in ('quick', 'deep', 'recovery'):
        purchases(job)
        if job == 'deep' and os.environ.get('IMMO_REPORT_TRIGGER') == '1':
            # Only the host dispatcher has GitHub access. Never replay a send.
            Path('top5.pending').touch(exist_ok=False)
    elif job in ('availability', 'availability-recovery'):
        revalidate(job)
    elif job == 'reports':
        from run_top5 import main as report
        if not report([]) or not report(['--buyer-profile=bank_loan_ready']):
            raise SystemExit('Top 5 report failed')
    else:
        module, *args = JOBS[job]
        sys.argv = [module, *args]
        runpy.run_module(module, run_name='__main__')


if __name__ == '__main__':
    main(sys.argv[1])
