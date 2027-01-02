"""Price emails for favourites. Delivery is mocked: no test opens a connection to a mail server."""
import os
import re
import smtplib
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import pytest
from bson import ObjectId
from pymongo import MongoClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application import waitlist_mail as mail
from Integration.mongodb_handler import FavouriteQueue, MongoDBHandler, WatchQueue

HOUSE = 'https://www.findmyhome.at/100001'


@pytest.fixture
def db():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        name = 'favourites_' + uuid4().hex
        try:
            yield client[name]
        finally:
            client.drop_database(name)


@pytest.fixture
def outbox():
    sent = []
    with patch.object(mail, 'send', side_effect=lambda message, channel: sent.append(message)), \
         patch.object(mail, 'validate_url', return_value=True), \
         patch.object(smtplib, 'SMTP', side_effect=AssertionError('no real mail')), \
         patch.object(smtplib, 'SMTP_SSL', side_effect=AssertionError('no real mail')):
        yield sent


def flat(db, price, *old, **extra):
    _id = ObjectId()
    db.listings.insert_one({'_id': _id, 'url': f'https://www.willhaben.at/{_id}', 'title': 'Altbau\nmit Balkon', 'area_m2': 60,
                            'price_total': price, 'processed_at': time.time(),
                            'price_history': [{'price_total': ask, 'recorded_at': time.time()} for ask in old], **extra})
    return str(_id)


def home(_id, price, **extra):
    return {'id': _id, 'price': price, 'since': datetime.now(timezone.utc), **extra}


def owner(db, *favourites, emails=True, **extra):
    db.web_accounts.replace_one({'_id': 'acct'}, {
        '_id': 'acct', 'email': 'buyer@example.org', 'favourites': list(favourites),
        **({'favourite_emails': datetime.now(timezone.utc)} if emails else {}), **extra}, upsert=True)


def deliver(db):
    mail.deliver_watches(FavouriteQueue(db))
    return db.web_accounts.find_one({'_id': 'acct'})['favourites']


def test_a_favourite_sends_one_email_for_a_drop_and_one_for_a_rise(db, outbox):
    _id = flat(db, 380000, 400000)
    owner(db, home(_id, 400000))
    saved, = deliver(db)
    assert saved['price'] == 380000 and 'due' not in saved and 'attempts' not in saved
    drop, = outbox
    assert drop['to'] == 'buyer@example.org' and drop['subject'] == 'Price drop: Altbau mit Balkon'
    assert 'one of your favourites went from €400,000 to €380,000' in drop['text']
    assert f'/dashboard/listings/{_id}' in drop['text'] and '/dashboard/favourites' in drop['text']
    deliver(db)
    assert len(outbox) == 1  # Nothing changed since, so the next runs stay silent.

    db.listings.update_one({}, {'$set': {'price_total': 410000}, '$push': {'price_history': {'price_total': 380000}}})
    assert deliver(db)[0]['price'] == 410000
    assert outbox[1]['subject'].startswith('Price increase: ') and outbox[1]['_id'] != drop['_id']
    message = mail.build_message(outbox[1], 'watch', 'sender@example.org')
    assert message['To'] == 'buyer@example.org' and 'from €380,000 to €410,000' in message.get_content()


@pytest.mark.parametrize('price,seen,old', [
    (200000, 400000, [400000]),  # A corrected typing error.
    (400000, 200000, [200000]),
    (360000, 300000, [300000]),  # The same price with and without 20% VAT.
    (380000, 400000, []),  # We had misread the old price, so the ad never changed.
    (380000, None, [400000]),  # The emails were only just turned on, or this home unmuted.
])
def test_a_correction_or_a_change_from_before_moves_the_price_on_without_mail(db, outbox, price, seen, old):
    owner(db, home(flat(db, price, *old), seen))
    assert deliver(db)[0]['price'] == price
    assert outbox == []


def test_nobody_gets_mail_without_asking_and_a_removed_ad_stays_a_favourite(db, outbox):
    _id = flat(db, 380000, 400000)
    owner(db, home(_id, 400000), emails=False)
    deliver(db)
    owner(db, home(_id, 400000, muted=True))
    deliver(db)
    owner(db, home(flat(db, 380000, 400000, listing_status='taken'), 400000), home(str(ObjectId()), 1))
    assert len(deliver(db)) == 2
    assert outbox == []


def test_a_failed_mail_is_retried_later_and_turning_emails_off_cancels_it(db, outbox):
    owner(db, home(flat(db, 380000, 400000), 400000))
    with patch.object(mail, 'send', side_effect=smtplib.SMTPServerDisconnected()):
        failed, = deliver(db)
    assert failed['attempts'] == 1 and failed['price'] == 400000 and failed['due'] > datetime.now()
    deliver(db)
    assert outbox == []  # Not due yet.

    db.web_accounts.update_one({}, {'$set': {'favourites.0.due': datetime.now(timezone.utc) - timedelta(seconds=1)}})
    queue = FavouriteQueue(db)
    waiting = list(queue.changes())
    for change in ({'$set': {'favourites.0.muted': True}}, {'$unset': {'favourite_emails': '', 'favourites.0.muted': ''}}):
        db.web_accounts.update_one({}, change)
        assert not any(queue.claim(account, saved, datetime.now(timezone.utc)) for account, saved, *_ in waiting)
    db.web_accounts.update_one({}, {'$set': {'favourite_emails': datetime.now(timezone.utc)}})
    assert deliver(db)[0]['price'] == 380000
    assert len(outbox) == 1


def test_a_watched_favourite_sends_one_email_per_drop_and_the_watch_still_works(db, outbox):
    _id = flat(db, 380000, 400000)
    other = flat(db, 380000, 400000)
    # The watch of the second home began at the new price, so only the favourite has news.
    owner(db, home(_id, 400000), home(other, 400000), watching=[home(_id, 400000), home(other, 380000)])
    with patch.object(mail, 'send', side_effect=smtplib.SMTPServerDisconnected()):
        mail.deliver_watches(WatchQueue(db))
    deliver(db)  # The watch waits for its retry, so the favourite leaves that drop to it.
    assert [re.search('[0-9a-f]{24}', m['text'])[0] for m in outbox] == [other]
    db.web_accounts.update_one({}, {'$unset': {'watching.0.due': ''}})
    mail.deliver_watches(WatchQueue(db))
    deliver(db)
    assert [("watching" in m['text'], re.search('[0-9a-f]{24}', m['text'])[0]) for m in outbox] == [(False, other), (True, _id)]
    account = db.web_accounts.find_one()
    assert [saved['price'] for saved in account['favourites'] + account['watching']] == [380000] * 4

    # When the watch gives up after its last retry, the favourite still sends the news.
    db.listings.update_one({'_id': ObjectId(_id)}, {'$set': {'price_total': 370000}, '$push': {'price_history': {'price_total': 380000}}})
    db.web_accounts.update_one({}, {'$set': {'watching.0.attempts': len(mail.RETRY_MINUTES)}})
    with patch.object(mail, 'send', side_effect=smtplib.SMTPServerDisconnected()):
        mail.deliver_watches(WatchQueue(db))
    assert [saved['price'] for saved in db.web_accounts.find_one()['watching']] == [370000, 380000]
    deliver(db)
    assert len(outbox) == 3 and 'one of your favourites went from €380,000 to €370,000' in outbox[2]['text']

    db.listings.update_many({}, {'$set': {'listing_status': 'taken'}})
    mail.deliver_watches(WatchQueue(db))
    assert db.web_accounts.find_one()['watching'] == [] and len(db.web_accounts.find_one()['favourites']) == 2


@pytest.mark.parametrize('collection', ['vienna_houses', 'umland_homes'])
def test_a_house_records_its_price_changes_and_sends_them_with_a_link_to_the_ad(db, outbox, collection):
    handler = object.__new__(MongoDBHandler)
    handler.db = db
    now = time.time()

    def scan(price, at):
        handler.save_homes(collection, [dict(url=HOUSE, title='$Haus', price_total=price, area_m2=95, processed_at=at)])
        return db[collection].find_one()

    assert 'price_history' not in scan(400000, now - 300)
    assert 'price_history' not in scan(400000, now - 200)
    owner(db, home(HOUSE, 400000))
    assert scan(390000, now - 100)['price_history'] == [{'price_total': 400000, 'recorded_at': now - 100}]
    assert deliver(db)[0]['price'] == 390000
    message, = outbox
    assert 'Original ad: ' + HOUSE in message['text'] and '/dashboard/listings/' not in message['text']
    assert [old['price_total'] for old in scan(395000, now)['price_history']] == [400000, 390000]
    with patch.object(mail, 'validate_url', return_value=False):
        deliver(db)
    assert outbox[1]['subject'] == 'Price increase: $Haus'
    assert HOUSE not in outbox[1]['text'] and '/dashboard/favourites' in outbox[1]['text']  # No link we could not check.
