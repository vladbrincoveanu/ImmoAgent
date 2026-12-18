"""Share one Willhaben request schedule across discovery and availability jobs."""
import logging
from email.utils import parsedate_to_datetime
from time import sleep, time

import requests
from pymongo import ReturnDocument


INTERVAL_MS = 4000
KEY = {'_id': 'willhaben:requests'}


class WillhabenPaused(RuntimeError):
    """Stop the current scan on a block or a shared cooldown."""


def retry_seconds(value):
    """Honor both Retry-After formats. Without a usable value, pause for an hour."""
    if value:
        try:
            seconds = int(value) if value.isdigit() else parsedate_to_datetime(value).timestamp() - time()
            if seconds > 0:
                return seconds
        except (ValueError, OverflowError, OSError):
            pass
    return 3600


class WillhabenAdapter(requests.adapters.HTTPAdapter):
    def __init__(self, mongo):
        super().__init__()
        self.mongo = mongo

    def send(self, request, **kwargs):
        meta = self.mongo.source_meta_collection
        for _ in range(10):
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
            sleep(wait / 1000)
        else:
            raise WillhabenPaused('Willhaben request slots are busy. Deferring this check.')
        response = super().send(request, **kwargs)
        if response.status_code == 429:
            delay = retry_seconds(response.headers.get('Retry-After'))
            deadline = {'$add': ['$$NOW', int(delay * 1000)]}
            meta.update_one(KEY, [{'$set': {'until': {'$max': ['$until', deadline]}}}])
            logging.warning('Willhaben returned HTTP 429. Pausing for %.0fs.', delay)
        return response


def paced_session(mongo):
    session = requests.Session()
    adapter = WillhabenAdapter(mongo)
    for host in ('www.willhaben.at', 'willhaben.at'):
        session.mount(f'https://{host}/', adapter)
    return session
