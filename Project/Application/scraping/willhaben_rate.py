"""Share one Willhaben request schedule across discovery and availability jobs."""
import logging
from email.utils import parsedate_to_datetime
from time import monotonic, sleep

import requests
from bson import ObjectId
from pymongo import ReturnDocument


INTERVAL_MS = 4000
# Everything else gives way to the co-op poll, which can hold the slots for
# minutes. Wait it out, up to this long per request.
MAX_WAIT_MS = 300_000
# The hourly visit starts no request this long after its first one. Waits and
# downloads both count, so its 10-minute job still has time to save. Normal
# spacing alone takes about 100 seconds.
HOURLY_SECONDS = 240
MAX_WAITERS = 5
KEY = {'_id': 'willhaben:requests'}


class WillhabenPaused(RuntimeError):
    """Stop the current scan on a block or a shared cooldown."""


def retry_deadline(value):
    """Keep HTTP dates absolute and let MongoDB time relative delays."""
    if value:
        try:
            if not value.isdigit():
                return parsedate_to_datetime(value)
            seconds = int(value)
            # Reject delays that cannot safely round-trip as a BSON date.
            if 0 < seconds < 10**11:
                return {'$add': ['$$NOW', seconds * 1000]}
        except (ValueError, OverflowError):
            pass
    return {'$add': ['$$NOW', 3_600_000]}


def claim_slot(meta, ticket, urgent=False):
    """Return zero on a grant, otherwise the time to wait in milliseconds."""
    # Keep one ticket per waiting request, in arrival order. An urgent ticket
    # goes to the front. A full queue takes no new regular tickets, but it never
    # drops one that already has a place.
    queue = {'$ifNull': ['$waiters', []]}
    first = {'$ifNull': [{'$first': queue}, ticket]}
    keep = {'$in': [ticket, queue]}
    if not urgent:
        keep = {'$or': [keep, {'$gte': [{'$size': queue}, MAX_WAITERS]}]}
    joined = {'$cond': [keep, queue, {'$concatArrays': [[ticket], queue] if urgent else [queue, [ticket]]}]}
    # Give each waiter ahead one second to claim the next slot, or a full turn if
    # it is urgent. The others then follow in order. A cancelled worker can delay
    # them only for that long, never extend the deadline.
    step = min(1000, INTERVAL_MS)
    ahead = {'$cond': [{'$in': [ticket, queue]}, {'$indexOfArray': [queue, ticket]}, {'$size': queue}]}
    grace = {'$add': [{'$multiply': [ahead, step]},
                      {'$cond': [{'$eq': [first, '$urgent']}, INTERVAL_MS - step, 0]}]}
    remaining = {'$subtract': ['$until', '$$NOW']}
    yield_turn = {'$and': [{'$lte': [remaining, 0]}, {'$ne': [first, ticket]}]}
    wait = remaining if urgent else {'$cond': [yield_turn, {'$min': [INTERVAL_MS, {'$add': [remaining, grace]}]}, remaining]}
    # Remove the head and the winner, which can differ after a cancellation.
    # An urgent winner overtakes the head, which then keeps its place.
    done = [ticket] if urgent else [ticket, first]
    rest = {'$filter': {'input': queue, 'cond': {'$not': {'$in': ['$$this', done]}}}}
    state = meta.find_one_and_update(KEY, [
        {'$set': {'wait_ms': {'$max': [0, wait]}}},
        {'$set': {
            'until': {'$cond': ['$wait_ms', '$until', {'$add': ['$$NOW', INTERVAL_MS]}]},
            'waiters': {'$cond': [
                {'$gt': ['$wait_ms', INTERVAL_MS]}, [],
                {'$cond': ['$wait_ms', joined, rest]},
            ]},
            **({'urgent': ticket} if urgent else {}),
        }},
    ], upsert=True, return_document=ReturnDocument.AFTER)
    return state['wait_ms']


class WillhabenAdapter(requests.adapters.HTTPAdapter):
    def __init__(self, mongo, *, full_scan=False, hourly=False, urgent=False):
        super().__init__()
        self.mongo = mongo
        self.interval = 10 if full_scan else 0
        self.hourly = hourly
        self.stop_at = None
        self.urgent = urgent
        self.next_request = 0

    def check_time(self):
        if self.hourly and monotonic() >= self.stop_at:
            raise WillhabenPaused('The hourly Willhaben visit is out of time. Deferring the rest.')

    def send(self, request, **kwargs):
        # A long purchase pass can hit 429 even with shared slots. Slow it
        # before joining the queue so other workers can still take a turn.
        delay = self.next_request - monotonic()
        if delay > 0:
            sleep(delay)
        meta = self.mongo.source_meta_collection
        ticket = ObjectId()
        budget = MAX_WAIT_MS
        if self.hourly and self.stop_at is None:
            self.stop_at = monotonic() + HOURLY_SECONDS
        self.check_time()
        while True:
            wait = claim_slot(meta, ticket, self.urgent)
            self.check_time()  # The claim itself can be slow.
            if self.hourly:
                budget = (self.stop_at - monotonic()) * 1000
            if not wait:
                break
            if wait > INTERVAL_MS:
                raise WillhabenPaused(f'Willhaben cooldown active for {wait / 1000:.0f}s')
            if wait > budget:
                raise WillhabenPaused('Willhaben request slots are busy. Deferring this check.')
            budget -= wait
            sleep(wait / 1000)
        self.next_request = monotonic() + self.interval
        response = super().send(request, **kwargs)
        if response.status_code == 429:
            deadline = retry_deadline(response.headers.get('Retry-After'))
            meta.update_one(KEY, [{'$set': {'until': {'$max': ['$until', deadline]}, 'waiters': []}}])
            logging.warning('Willhaben returned HTTP 429. Shared cooldown recorded.')
        return response


def paced_session(mongo, **options):
    session = requests.Session()
    adapter = WillhabenAdapter(mongo, **options)
    for host in ('www.willhaben.at', 'willhaben.at'):
        session.mount(f'https://{host}/', adapter)
    return session
