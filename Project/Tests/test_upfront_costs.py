import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from Application.scraping.upfront_costs import upfront_costs
from Application.scraping.willhaben_scraper import WillhabenScraper


def costs(deposit=None, months=None, abloese=None):
    return {'deposit_eur': deposit, 'deposit_months': months, 'abloese_eur': abloese}


# Wording from the providers' live ads on 21 December 2026.
@pytest.mark.parametrize('page,rent,expected', [
    ('<b>€ 671,35</b> Miete brutto € 1.645,30 Eigenmittel <b>€ 4.028,10</b> Kaution Unbefristet Details Miete brutto '
     '€ 671,35 Eigenmittel gesamt € 1.645,30 Kaution <b>€ 4.028,10</b> Befristung Unbefristet', 671.35, costs(4028.10)),
    ('Finanzierungsbeitrag 1.065,82 € Kaution keine Miete 1.388,09 € inkl. Heizung nein '
     'Investitionsablöse 1.000,00 € Nutzungszeitraum', 1388.09, costs(0, abloese=1000)),
    ('Finanzierungsbeitrag 5.592,67 € Kaution keine Miete 820,67 € Investitionsablöse keine', 820.67, costs(0, abloese=0)),
    ('Gesamtmiete: 1.696,95 € Provision: provisionsfrei Kaution: 10.181,70 € Energieeffizienz', 1696.95, costs(10181.70)),
    ('Gesamtbelastung brutto € 1.012,40 Kaution 3 Bruttomonatsmieten Max. Mietdauer 5 Jahre', 1012.40, costs(months=3)),
    ('Kosten pro Monat: € 788,68 Finanzierungsbeitrag € 4.399,71', 788.68, costs()),
    ('Miete 700,00 € Kaution: keine Angabe', 700, costs()),
    ('Miete 700,00 € Kaution € 2.100,- bis Einzug', 700, costs(2100)),
    # A project page with several flats cannot say which deposit is ours.
    ('Top 1 € 700,00 Kaution € 2.100,00 Top 2 € 800,00 Kaution € 2.400,00', 700, costs()),
    # Another flat, a changed rent or a landing page.
    ('Miete 1.671,35 € Kaution € 4.028,10', 671.35, None),
    ('Angebote suchen', 671.35, None),
    ('<script>rent = "671,35"</script> Kaution € 4.028,10', 671.35, None),
    ('Miete 671,35 € Kaution € 4.028,10', None, None),
])
def test_reads_only_costs_stated_for_this_flat(page, rent, expected):
    assert upfront_costs(page, rent) == expected


@pytest.mark.parametrize('values,expected', [(['25000'], 25000), (['11.200'], 11200), (['VB'], None), ([], None), (None, None)])
def test_transfer_payment_comes_from_its_own_field(values, expected):
    advert = {'attributes': {'attribute': [
        {'name': 'ADDITIONAL_COST/DEPOSIT', 'values': ['3000']}, {'name': 'RENTAL_PRICE/FURNITURE_COST', 'values': values}]}}
    assert WillhabenScraper.extract_abloese(advert) == expected


@pytest.mark.integration
def test_recheck_saves_costs_and_the_next_poll_keeps_them():
    from Application.cleanup import scheduled_revalidation
    from Integration.mongodb_handler import MongoDBHandler
    from pymongo import MongoClient

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['costs_' + uuid4().hex]
        url = 'https://mygewo.at/angebot/1'
        provider = 'https://www.oevw.at/suche/5654'
        flat = dict(url=url, builder_url=provider, is_genossenschaft=True, coop_source='bautraeger_direct',
                    coop_kind='mygewo', price_total=671.35, own_funds=1645.30, area_m2=80.11)
        pages = {provider: 'Miete brutto € 671,35 Kaution € 4.028,10 Befristung'}

        def get(link, **_):
            return MagicMock(status_code=200, url=link, iter_content=lambda size: [pages[link].encode()])
        session = SimpleNamespace(get=MagicMock(side_effect=get),
                                  head=lambda link, **_: SimpleNamespace(status_code=200, url=link))
        paced = MagicMock()
        paced.return_value.__enter__.return_value = session
        try:
            rows.insert_one(dict(flat))
            sale = 'https://test.invalid/sale'
            rows.insert_one(dict(url=sale, price_total=300000, processed_at=time.time()))
            rows.insert_one(dict(url='https://www.willhaben.at/iad/1', is_genossenschaft=True, price_total=700))
            assert 'price_total' not in next(r for r in handler.active_listing_snapshots() if r['url'] == sale)
            with patch('Application.cleanup.paced_session', paced):
                assert scheduled_revalidation(handler, delay=0)['costs'] == 1
            session.get.assert_called_once()  # The sale and the portal rental still get just a HEAD request.
            saved = rows.find_one({'url': url})
            assert saved['deposit_eur'] == 4028.10 and saved['abloese_eur'] is None and saved['provider_checked_at']

            poll = dict(flat, own_funds=1700, abloese_eur=None)
            assert handler._replace_preserving_state(saved, poll)
            polled = rows.find_one({'url': url})
            assert polled['own_funds'] == 1700
            assert (polled['deposit_eur'], polled['provider_checked_at']) == (4028.10, saved['provider_checked_at'])

            # A page that no longer shows our rent proves nothing, so the older check keeps its date.
            rows.update_one({'url': url}, {'$set': {'availability_checked_at': None}})
            pages[provider] = 'Seite in Arbeit'
            with patch('Application.cleanup.paced_session', paced):
                assert scheduled_revalidation(handler, delay=0)['costs'] == 0
            assert rows.find_one({'url': url})['provider_checked_at'] == saved['provider_checked_at']
            # The rent changed after we read the page.
            assert handler.record_provider_costs(dict(saved, price_total=600), costs(1)) == 0
            assert handler._replace_preserving_state(rows.find_one({'url': url}), dict(poll, price_total=700))
            repriced = rows.find_one({'url': url})
            assert repriced['price_total'] == 700
            assert not repriced.get('deposit_eur') and not repriced.get('provider_checked_at')
        finally:
            rows.drop()
