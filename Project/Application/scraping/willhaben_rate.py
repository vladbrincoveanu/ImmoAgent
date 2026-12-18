"""Share one Willhaben request schedule across discovery and availability jobs."""
import logging
from email.utils import parsedate_to_datetime
from time import sleep

import requests
from pymongo import ReturnDocument


INTERVAL_MS = 4000
MAX_WAITS = 5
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


class WillhabenAdapter(requests.adapters.HTTPAdapter):
    def __init__(self, mongo):
        super().__init__()
        self.mongo = mongo

    def send(self, request, **kwargs):
        meta = self.mongo.source_meta_collection
        for attempt in range(MAX_WAITS + 1):
            # One server clock for every runner, including after a slow connection.
            # An early caller leaves the deadline unchanged and checks again after sleeping.
            state = meta.find_one_and_update(KEY, [
                {'$set': {'wait_ms': {'$max': [0, {'$subtract': ['$until', '$$NOW']}]}}},
                {'$set': {'until': {'$cond': ['$wait_ms', '$until', {'$add': ['$$NOW', INTERVAL_MS]}]}}},
            ], upsert=True, return_document=ReturnDocument.AFTER)
            wait = state['wait_ms']
            if not wait:
                break
            if wait > INTERVAL_MS:
                raise WillhabenPaused(f'Willhaben cooldown active for {wait / 1000:.0f}s')
            if attempt == MAX_WAITS:
                raise WillhabenPaused('Willhaben request slots are busy. Deferring this check.')
            sleep(wait / 1000)
        response = super().send(request, **kwargs)
        if response.status_code == 429:
            deadline = retry_deadline(response.headers.get('Retry-After'))
            meta.update_one(KEY, [{'$set': {'until': {'$max': ['$until', deadline]}}}])
            logging.warning('Willhaben returned HTTP 429. Shared cooldown recorded.')
        return response


def paced_session(mongo):
    session = requests.Session()
    adapter = WillhabenAdapter(mongo)
    for host in ('www.willhaben.at', 'willhaben.at'):
        session.mount(f'https://{host}/', adapter)
    return session
