import os
import sys
import json
from datetime import date
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from bs4 import BeautifulSoup

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from Application.scraping.willhaben_scraper import WillhabenScraper
from Domain.listing import ComparableContribution, ContributionEstimate, OriginalContribution

URL = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1110-simmering/wohnung-12345/'


def detail(status='active', advert_id='12345', rent='873', display='€ 873', fields=None, headline='', postcode=None):
    advert = {
        'description': headline,
        'advertAddressDetails': {'postCode': postcode},
        'id': advert_id, 'advertStatus': {'id': status}, 'disposed': 5 if status == 'reserved' else 0,
        'attributes': {'attribute': [
            *({'name': key, 'values': [value]} for key, value in (fields or {}).items()),
            {'name': 'RENTAL_PRICE/PER_MONTH', 'values': [rent]},
            {'name': 'RENTAL_PRICE/PER_MONTH_FOR_DISPLAY', 'values': [display]},
            {'name': 'RENTAL_PRICE/FURNITURE_COST', 'values': ['19000']},
            {'name': 'RENTAL_PRICE/TOTAL_ENCUMBRANCE', 'values': ['1373']},
        ]},
    }
    data = json.dumps({'props': {'pageProps': {'advertDetails': advert}}})
    return (f'<meta charset="utf-8"><h1>Genossenschaftswohnung</h1><script id="__NEXT_DATA__">{data}</script>'
            '<p>Nachmieter gesucht</p><div class="own-funds">45000</div>'
            '<div data-testid="contact-box-price-box">€ 873 € 9,33/m² € 1.373 Gesamtbelastung 2 BMM Kaution</div>')


@pytest.mark.parametrize('rent, display, expected', [
    ('873', '€ 873', 873), ('731,71', '€ 731,71', 731.71), ('1025', '€ 1.025', 1025),
    ('0', '€ 0', None), ('873', '€ 1.373', None), ('on request', '€ 873', None),
    ('873', '', 873), ('873', '   ', 873), ('873', 'auf Anfrage', None),
])
def test_monthly_amount_in_mixed_price_box(rent, display, expected):
    soup = BeautifulSoup(detail(rent=rent, display=display), 'html.parser')
    assert WillhabenScraper.extract_monthly_rent(soup) == expected


def test_price_disagreement_warns_without_picking_a_rent(caplog):
    soup = BeautifulSoup(detail(display='€ 1.373'), 'html.parser')
    assert WillhabenScraper.extract_monthly_rent(soup) is None
    assert 'Conflicting monthly rents' in caplog.text and '12345' in caplog.text


def session_for(body='', code=200, location=''):
    session = Mock()
    session.get.return_value = SimpleNamespace(
        status_code=code, content=body.encode(), url=URL, headers={'Location': location})
    return session


@pytest.mark.parametrize('fields, expected', [
    ({'DESCRIPTION': '<p>Miete € 818</p><p>Genossenschaftsbeitrag: 22&nbsp;828€</p>'}, 22828),
    ({'GENERAL_TEXT_ADVERT/Sonstiges': 'Der Genossenschaftsanteil beträgt ca. 13 200€'}, (13200, 13200)),
    ({'ADDITIONAL_COST/DEPOSIT': 'Genossenschaft Anteil ca.8000'}, (8000, 8000)),
    ({'DESCRIPTION': 'Genossenschaftsbeitrag: 8.000 €', 'ADDITIONAL_COST/DEPOSIT': 'Genossenschaft Anteil ca.8000'},
     (8000, 8000)),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000 € (geschätzt)'}, (18000, 18000)),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000 €<br>(geschätzt)'}, (18000, 18000)),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000 € (geschätzt, bei meinem Einzug)'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000 €<br>(geschätzt, bei meinem Einzug)'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000 €\nCa. 5 Minuten zur U-Bahn'}, 18000),
    ({'ADDITIONAL_COST/DEPOSIT': 'Kaution 8000,00'}, None),
    ({'ADDITIONAL_COST/DEPOSIT': 'GENOSSENSCHAFT - 8000 Euro'}, None),
    ({'GENERAL_TEXT_ADVERT/Sonstiges': 'Genossenschaftsbeitrag: 15.360 ,- EUR'}, 15360),
    ({'RENTAL_PRICE/PRICE_DESCRIPTION': 'Genossenschaft Anteil 35000€'}, 35000),
    ({'DESCRIPTION': 'Der Genossenschaftsbeitrag beträgt aktuell 15.450€'}, 15450),
    ({'DESCRIPTION': 'Einmaliger Finanzierungsbeitrag: EUR 42.184,64',
      'GENERAL_TEXT_ADVERT/Preis - Detailinformation': 'Kaution: 3000 Finanzierungsbeitrag: 42184,64 Eur'}, 42184.64),
    ({'DESCRIPTION': 'Eigenmittelanteil: € 0,00'}, 0),
    ({'DESCRIPTION': 'Genossenschaftsanteil: 15k €'}, 15000),
    ({'DESCRIPTION': 'Genossenschaftsanteil: 500 € jährlich'}, None),
    ({'DESCRIPTION': 'Jährlicher Genossenschaftsbeitrag: 500 €'}, None),
    ({'DESCRIPTION': 'Genossenschaftsbeitrag: 500 € halbjährlich'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 500,- EUR (jährlich)'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 500,- EUR\n(jährlich)'}, None),
    ({'DESCRIPTION': 'Kaution 2.877 EUR, Ablöse 19.000 EUR', 'ADDITIONAL_COST/DEPOSIT': '2877'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag auf Anfrage. Miete: 873 €'}, None),
    ({'DESCRIPTION': '<li>Miete 600 € monatlich</li><li>Genossenschaftsbeitrag: voraussichtlich 18.000–20.000 €</li>'},
     (18000, 20000)),
    ({'DESCRIPTION': 'Genossenschaftsanteil 18.000 bis 20.000 €'}, (18000, 20000)),
    ({'DESCRIPTION': 'Genossenschaftsanteil 20.000–18.000 €'}, None),
    ({'DESCRIPTION': 'Genossenschaftsanteil 100 bis 200 € monatlich'}, None),
    ({'GENERAL_TEXT_ADVERT/Sonstiges': '<li><strong>Genossenschaftsanteil:</strong> ursprünglich 19.000 €</li>'
      '<li>Ablöse: 10.000 € für Einrichtungsgegenstände</li>'}, OriginalContribution(19000)),
    ({'DESCRIPTION': 'Genossenschaftsanteil: ursprünglich 19.000 €\nFinanzierungsbeitrag: 15.000 €'}, 15000),
    ({'DESCRIPTION': 'Finanzierungsbeitrag: 18.000–20.000 € bei meinem Einzug'}, None),
    ({'DESCRIPTION': 'Ursprünglicher Genossenschaftsanteil: 19.000 €'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag 250 €/m²'}, None),
    ({'DESCRIPTION': 'Finanzierungsbeitrag 100 € monatlich'}, None),
    ({'DESCRIPTION': 'Genossenschaftsanteil 12.000 €', 'RENTAL_PRICE/PRICE_DESCRIPTION': 'Eigenmittel: € 18.000'}, None),
])
def test_transfer_costs_on_entry_and_recheck(fields, expected):
    from refresh_transfer_rents import inspect_transfer
    session = session_for(detail(fields=fields))
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = session.get
    listing = scraper.scrape_single_listing(URL)
    assert listing.coop_kind == 'private_transfer'
    assert listing.monthly_rent_eur == 873
    if isinstance(expected, tuple):
        expected = ContributionEstimate(*expected)
        assert listing.own_funds is None
        assert listing.contribution_estimate_eur == expected
    elif isinstance(expected, OriginalContribution):
        assert listing.own_funds is None and listing.contribution_estimate_eur is None
        assert listing.original_contribution_eur == expected.amount
    else:
        assert listing.own_funds == expected
        assert listing.contribution_estimate_eur is None
        assert listing.original_contribution_eur is None
    assert inspect_transfer(session, URL) == ('active', 873, expected)


@pytest.mark.parametrize('label, expected', [
    ('GENOSSENSCHAFT - 8000 Euro', ContributionEstimate(8000, 8000)),
    ('Kaution 8000 Euro', None),
    ('GENOSSENSCHAFT - 8000 Euro Kaution', None),
])
def test_share_in_headline_requires_a_labelled_amount_on_scrape_and_recheck(label, expected):
    from refresh_transfer_rents import inspect_transfer
    session = session_for(detail(headline='Genossenschaftswohnung mit Ablöse + Firmenanteil',
                                 fields={'ADDITIONAL_COST/DEPOSIT': label}))
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = session.get
    listing = scraper.scrape_single_listing(URL)
    assert listing.own_funds is None
    assert listing.contribution_estimate_eur == expected
    assert inspect_transfer(session, URL) == ('active', 873, expected)


@pytest.mark.parametrize('text', [
    'Mietkauf – keine klassische Mietwohnung. Ablöse € 0. Monatliche Kaufpreisabzahlung.',
    'Gesetzlich gefordert. Eine Weitergabe personenbezogener Daten erfolgt nur bei Bedarf.',
    'Ablöse möglich. Gefordertes Mindestnettoeinkommen EUR 2500.',
])
def test_non_transfers_rejected_on_entry_and_recheck(text):
    from refresh_transfer_rents import inspect_transfer
    body = detail().replace('Genossenschaftswohnung', 'Wohnung').replace('Nachmieter gesucht', text)
    session = session_for(body)
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = session.get
    listing = scraper.scrape_single_listing(URL)
    assert listing.coop_kind != 'private_transfer'
    assert not listing.is_genossenschaft
    assert inspect_transfer(session, URL)[0] == 'not_transfer'


@pytest.mark.parametrize('fields, label', [
    ({'comparable_contribution': ComparableContribution(4500, 2)}, '2 Vergleichsangeboten (unsicher): ca. 4.500 €'),
    ({'contribution_estimate_eur': ContributionEstimate(18000, 20000)}, 'ca. 18.000–20.000 €'),
    ({'original_contribution_eur': 19000}, 'Ursprünglicher Finanzierungsbeitrag: 19.000 €'),
])
def test_non_current_transfer_amount_in_uncapped_alerts_only(fields, label):
    from Application.alert_dispatcher import build_message
    from Application.alert_email import build_alert_email
    from Application.alert_matcher import gate_result
    listing = SimpleNamespace(own_funds=None, url=URL, coop_kind='private_transfer', **fields)
    assert gate_result({}, listing) == (True, False)
    assert gate_result({'filters': {'max_contribution': 25000}}, listing)[0] is False
    for msg in (build_message(listing, False), build_alert_email(listing)[1]):
        assert label in msg


def test_missing_transfer_uses_comparable_buildings_on_entry_and_recheck(monkeypatch):
    from Application import coop_contributions
    from Integration.mongodb_handler import MongoDBHandler
    from refresh_transfer_rents import inspect_transfer, refresh

    clock = Mock()
    clock.today.return_value = date(2026, 12, 20)
    monkeypatch.setattr(coop_contributions, 'date', clock)
    fields = {'DESCRIPTION': 'Nur für Sozialbau-Mitglieder!<br>Ablöse: 25.000 €',
              'ESTATE_SIZE/LIVING_AREA': '83', 'NO_OF_ROOMS': '3', 'ADDITIONAL_COST/DEPOSIT': '3000'}

    def ad(**changes):
        return session_for(detail(postcode='1210', rent='960', display='€ 960', fields={**fields, **changes}))

    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = ad().get
    listing = scraper.scrape_single_listing(URL)
    assert listing.own_funds is None and listing.contribution_estimate_eur is None
    assert listing.comparable_contribution == ComparableContribution(4500, 2)
    assert inspect_transfer(ad(), URL) == ('active', 960, listing.comparable_contribution)
    for unknown in ('Finanzierungsbeitrag auf Anfrage', 'Finanzierungsbeitrag noch nicht bekannt', 'Eigenmittel werden noch bekanntgegeben'):
        assert inspect_transfer(ad(DESCRIPTION='Sozialbau. ' + unknown), URL)[2] == listing.comparable_contribution
    assert inspect_transfer(ad(**{'LOCATION/ADDRESS_2': '1210 Wien, Thayagasse 1a/2'}), URL)[2] is None
    for title in ('1210 Wien, Thayagasse 1a', '1210 Wien, Thayagasse 1a | 3 Zimmer'):
        same = detail(postcode='1210', rent='960', display='€ 960', headline=title, fields=fields)
        assert inspect_transfer(session_for(same), URL)[2] is None
    for postcode in (None, 'Wien'):
        missing = session_for(detail(postcode=postcode, headline='Thayagasse 1a | 21. Bezirk', fields=fields))
        assert inspect_transfer(missing, URL) == ('active', 873, None)
        scraper._fetch_with_retry = missing.get
        retained = scraper.scrape_single_listing(URL)
        assert retained.monthly_rent_eur == 873 and retained.comparable_contribution is None
    terrace = detail(postcode='1210', rent='960', display='€ 960', fields={**fields, 'ESTATE_SIZE/LIVING_AREA': ''})
    assert inspect_transfer(session_for(terrace + '<p>83 m² Terrasse</p>'), URL)[2] is None
    assert inspect_transfer(ad(DESCRIPTION='Sozialbau. Finanzierungsbeitrag noch nicht bekannt (laut Vormieter ca. 8.000 €)'), URL)[2] is None
    assert inspect_transfer(ad(DESCRIPTION='Keine Sozialbau-Wohnung'), URL)[2] is None
    for text, expected in [('Finanzierungsbeitrag 0 €', 0), ('Genossenschaftsanteil ca. 8000 €', ContributionEstimate(8000, 8000)),
                           ('Genossenschaftsanteil: ursprünglich 19.000 €', OriginalContribution(19000)),
                           ('Eigenmittel 5000 € oder Eigenmittel 8000 €', None), ('GESIBA', None)]:
        assert inspect_transfer(ad(DESCRIPTION=fields['DESCRIPTION'] + '<br>' + text), URL)[2] == expected

    handler = MongoDBHandler.__new__(MongoDBHandler)
    handler.collection = Mock()
    handler.collection.find.return_value = []
    row = {'_id': 42, 'url': URL, 'own_funds': 25000}
    handler.transfer_snapshots = lambda: [row]
    stats = refresh(handler, ad(), apply=True)
    assert stats['active_with_comparable'] == 1 and 'active_with_contribution' not in stats
    row.update(handler.collection.update_one.call_args.args[1]['$set'])
    assert row['comparable_contribution'] == {'amount_eur': 4500, 'sample_size': 2} and row['own_funds'] is None
    refresh(handler, session_for(code=503), apply=True)
    handler.collection.update_one.assert_called_once()
    refresh(handler, ad(DESCRIPTION='Sozialbau. Finanzierungsbeitrag 7100 €'), apply=True)
    query, change = handler.collection.update_one.call_args.args
    assert query['comparable_contribution'] == row['comparable_contribution']
    assert change['$set']['comparable_contribution'] is None and change['$set']['own_funds'] == 7100
    clock.today.return_value = date(2027, 7, 15)
    refresh(handler, ad(), apply=True)
    assert handler.collection.update_one.call_args.args[1]['$set']['comparable_contribution'] is None


def test_future_transfers_need_agreeing_direct_rentals_in_two_similar_buildings():
    from Application.coop_contributions import provider_references
    from refresh_transfer_rents import inspect_transfer

    session = session_for(detail(headline='GESIBA', fields={
        'ESTATE_SIZE/USEABLE_AREA': '72,5', 'NUMBER_OF_ROOMS': '2', 'LOCATION/POSTCODE': '1110'}))
    first = dict(bautraeger='Gesiba', bezirk='1110', area_m2=70, rooms=2, price_total=900, own_funds=10300,
                 address='Allee 2/1/10, 1110 Wien', coop_kind='mygewo', coop_source='bautraeger_direct', buyable=False)
    second = dict(first, address='Hauptstraße 15, 1110 Wien', own_funds=10800)

    def result(**change):
        refs = provider_references([first, dict(first), dict(second, **change)])
        return inspect_transfer(session, URL, references=refs)[2]

    assert result() == ComparableContribution(10500, 2)
    for change in (dict(address='Allee 2/3'), dict(address='1110 Wien'), dict(bezirk='1120'), dict(rooms=3),
                   dict(bautraeger='Sozialbau'), dict(area_m2=120), dict(price_total=1700), dict(own_funds=30000),
                   dict(own_funds=None), dict(own_funds=0), dict(availability_result='reserved'), dict(buyable=True),
                   dict(listing_status='taken'), dict(url_is_valid=False), dict(coop_kind='private_transfer'),
                   dict(comparable_contribution={'amount_eur': 10500}), dict(contribution_estimate_eur={'min': 10800}),
                   dict(original_contribution_eur=10800)):
        assert result(**change) is None, change


def test_purchase_ad_with_transfer_words_cannot_supply_a_transfer_contribution():
    url = URL.replace('mietwohnungen', 'eigentumswohnung')
    session = session_for(detail(fields={'DESCRIPTION': 'Finanzierungsbeitrag: € 12.500'}))
    session.get.return_value.url = url
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = session.get
    listing = scraper.scrape_single_listing(url)
    assert listing.coop_kind != 'private_transfer'
    assert listing.own_funds == 45000  # purchase calculator only


def test_recheck_writes_disclosed_contribution_using_the_observed_version():
    from refresh_transfer_rents import refresh
    from Integration.mongodb_handler import MongoDBHandler
    handler = MongoDBHandler.__new__(MongoDBHandler)
    handler.collection = Mock()
    handler.collection.find.return_value = []
    row = {'_id': 42, 'url': URL, 'own_funds': None}
    handler.transfer_snapshots = lambda: [row]
    handler.collection.update_one.return_value.modified_count = 1
    stats = refresh(handler, session_for(detail(fields={'DESCRIPTION': 'Finanzierungsbeitrag: € 12.500'})), apply=True)
    assert stats['active_with_contribution'] == stats['updated'] == 1
    query, change = handler.collection.update_one.call_args.args
    assert query['own_funds'] is None
    assert change['$set']['own_funds'] == 12500
    assert change['$set']['monthly_rent_eur'] == 873
    row['own_funds'] = 12500
    refresh(handler, session_for(detail(fields={'DESCRIPTION': 'Finanzierungsbeitrag auf Anfrage'})), apply=True)
    query, change = handler.collection.update_one.call_args.args
    assert query['own_funds'] == 12500 and change['$set']['own_funds'] is None
    refresh(handler, session_for(detail(fields={'DESCRIPTION': 'Genossenschaftsanteil 18.000–20.000 €'})), apply=True)
    query, change = handler.collection.update_one.call_args.args
    assert change['$set']['own_funds'] is None
    assert change['$set']['contribution_estimate_eur'] == {'min': 18000, 'max': 20000}
    row.update(change['$set'])
    stats = refresh(handler, session_for(detail(fields={'DESCRIPTION': 'Genossenschaftsanteil: ursprünglich 19.000 €'})), apply=True)
    query, change = handler.collection.update_one.call_args.args
    assert stats['active_with_original_contribution'] == 1 and 'active_with_contribution' not in stats
    assert change['$set']['original_contribution_eur'] == 19000
    assert change['$set']['contribution_estimate_eur'] is None
    row.update(change['$set'])
    refresh(handler, session_for(detail(fields={'DESCRIPTION': 'Finanzierungsbeitrag 19.500 €'})), apply=True)
    query, change = handler.collection.update_one.call_args.args
    assert query['original_contribution_eur'] == 19000
    assert change['$set']['own_funds'] == 19500 and change['$set']['original_contribution_eur'] is None


@pytest.mark.parametrize('status', ['active', 'reserved', 'sold'])
def test_only_same_ad_may_supply_a_rent(status):
    from refresh_transfer_rents import inspect_transfer
    session = session_for(detail(status))
    assert inspect_transfer(session, URL) == (status, 873, None)
    session.get.assert_called_once_with(URL, allow_redirects=False, timeout=15)
    assert inspect_transfer(session_for(detail(status, '999')), URL) == ('unrecognized', None, None)


def test_require_matching_expiry_and_reject_unrelated_redirects():
    from refresh_transfer_rents import inspect_transfer
    target = 'https://www.willhaben.at/iad/immobilien/mietwohnungen/wien/?fromExpiredAdId=12345'
    assert inspect_transfer(session_for(code=308, location=target), URL) == ('expired', None, None)
    generic = 'https://www.willhaben.at/iad/kaufen-und-verkaufen/?fromExpiredAdId=12345'
    assert inspect_transfer(session_for(code=308, location=generic), URL) == ('expired', None, None)
    assert inspect_transfer(session_for(code=308, location=generic + '6'), URL) == ('redirect', None, None)
    assert inspect_transfer(session_for(code=308, location='/iad/immobilien/?fromExpiredAdId=12345'), URL) == ('expired', None, None)
    for bad in (target + '6', target.split('?')[0], target.replace('www.willhaben.at', 'other.test')):
        assert inspect_transfer(session_for(code=308, location=bad), URL) == ('redirect', None, None)
    session = session_for()
    for bad in (URL.replace('.at/', '.at.other.test/'), URL.replace('mietwohnungen', 'eigentumswohnung')):
        assert inspect_transfer(session, bad) == ('unsupported', None, None)
    session.get.assert_not_called()


def test_one_canonical_redirect_requires_the_same_id_in_path_and_page():
    from refresh_transfer_rents import inspect_transfer
    canonical = URL.replace('wohnung-', 'renamed-')
    for location in (canonical, canonical.removeprefix('https://www.willhaben.at')):
        first = session_for(code=301, location=location).get.return_value
        for code, advert_id, expected in [(200, '12345', 'active'), (200, '999', 'unrecognized'),
                                           (404, '12345', 'redirect'), (302, '12345', 'redirect')]:
            second = session_for(detail(advert_id=advert_id), code).get.return_value
            second.url = canonical
            session = Mock()
            session.get.side_effect = [first, second]
            assert inspect_transfer(session, URL)[0] == expected
            assert session.get.call_args.args[0] == canonical
            assert session.get.call_count == 2
    for location in (canonical.replace('12345', '999'), canonical.replace('www.willhaben.at', 'other.test'),
                     canonical.replace('https:', 'http:'), URL):
        session = session_for(code=302, location=location)
        assert inspect_transfer(session, URL) == ('redirect', None, None)
        session.get.assert_called_once()


def test_rate_limit_retries_once_per_run_at_the_requested_time(monkeypatch):
    import refresh_transfer_rents as verifier
    clock = Mock()
    monkeypatch.setattr(verifier, 'time', clock)
    handler = Mock()
    handler.transfer_snapshots.return_value = [{'url': URL}] * 3
    limited = session_for(code=429).get.return_value
    limited.headers['Retry-After'] = '12'
    ok = session_for(detail()).get.return_value
    session = Mock()
    session.get.side_effect = [limited, ok, ok, limited]
    stats = verifier.refresh(handler, session, apply=True)
    assert stats['updated'] == 2 and stats['blocked'] == 1
    assert [c.args[0] for c in clock.sleep.call_args_list] == [12, 1, 1]
    for wait in ('1200', 'invalid'):
        limited.headers['Retry-After'] = wait
        session.get.side_effect = [limited]
        assert verifier.refresh(handler, session)['blocked'] == 1


@pytest.mark.parametrize('code, expected', [(404, 'expired'), (410, 'expired'), (503, 'unavailable')])
def test_direct_removal_vs_temporary_failure(code, expected):
    from refresh_transfer_rents import inspect_transfer
    assert inspect_transfer(session_for(code=code), URL) == (expected, None, None)


def test_preview_is_read_only_and_block_stops_the_pass():
    from refresh_transfer_rents import refresh
    handler = Mock()
    handler.transfer_snapshots.return_value = [{'url': URL}]
    assert refresh(handler, session_for(detail()))['active_with_rent'] == 1
    handler.record_transfer_check.assert_not_called()
    handler.transfer_snapshots.return_value *= 3
    stats = refresh(handler, session_for(code=429), apply=True)
    assert stats['checked'] == stats['blocked'] == 1
    handler.record_transfer_check.assert_not_called()


def test_refresh_reports_conflict_without_overwriting_newer_data(capsys):
    from refresh_transfer_rents import refresh
    handler = Mock()
    handler.transfer_snapshots.return_value = [{'url': URL}]
    handler.record_transfer_check.return_value = False
    result = refresh(handler, session_for(detail()), apply=True)
    assert result['changed_since_read'] == 1 and not result.get('updated')
    assert '::warning::1 transfer' in capsys.readouterr().out
    handler.record_transfer_check.assert_called_once()


@pytest.mark.parametrize('codes, checked, saved, fails', [
    ([], 0, 0, False),
    ([200, 503, 200], 3, 2, False),
    ([503, 503] + [200] * 18, 20, 18, False),
    ([503, 503] + [200] * 17, 19, 17, True),
    ([503], 1, 0, True),
    ([200, 403, 200], 2, 1, True),
    ([200, 429, 200], 2, 1, True),
    ([200] + [503] * 5 + [200], 6, 1, True),
])
def test_daily_refresh_exit_status(monkeypatch, capsys, codes, checked, saved, fails):
    import runpy
    from pathlib import Path
    from unittest.mock import patch
    monkeypatch.setenv('MONGODB_URI', 'mongodb://localhost:27017/immo_ci')
    monkeypatch.setattr(sys, 'argv', ['refresh_transfer_rents.py', '--apply'])
    script = Path(__file__).resolve().parents[1] / 'refresh_transfer_rents.py'
    with patch('Integration.mongodb_handler.MongoDBHandler') as handler, \
            patch('requests.Session') as requests_session, patch('time.sleep'):
        db = handler.return_value
        db.transfer_snapshots.return_value = [{'url': URL, '_id': i} for i in range(len(codes))]
        get = requests_session.return_value.__enter__.return_value.get
        get.side_effect = [session_for(detail(), code).get.return_value for code in codes]
        if fails:
            with pytest.raises(SystemExit, match='source checks failed'):
                runpy.run_path(str(script), run_name='__main__')
        else:
            runpy.run_path(str(script), run_name='__main__')
        assert get.call_count == checked
        assert db.record_transfer_check.call_count == saved
        assert [c.args[0]['_id'] for c in db.record_transfer_check.call_args_list] == [
            i for i, code in enumerate(codes[:checked]) if code == 200]
        db.close.assert_called_once()
        if saved < checked and not fails:
            assert '::warning::' in capsys.readouterr().out


def test_guarded_update_preserves_ledger_and_never_turns_a_fee_into_rent():
    from Integration.mongodb_handler import MongoDBHandler
    handler = MongoDBHandler.__new__(MongoDBHandler)
    handler.collection = Mock()
    handler.collection.update_one.return_value.modified_count = 1
    row = {'_id': 42, 'url': URL, 'processed_at': 123, 'price_total': 19000}
    assert handler.record_transfer_check(row, 'active', 873)
    query, change = handler.collection.update_one.call_args.args
    assert query['processed_at'] == 123 and query['monthly_rent_eur'] is None
    assert query['coop_kind'] == 'private_transfer' and query['listing_status'] == {'$ne': 'taken'}
    assert set(change['$set']) == {'transfer_checked_at', 'transfer_status', 'monthly_rent_eur', 'rent_verified_at'}
    assert change['$set']['monthly_rent_eur'] == 873
    assert handler.record_transfer_check(row, 'sold', 873)
    assert handler.collection.update_one.call_args.args[1]['$set']['listing_status'] == 'taken'
    assert handler.record_transfer_check(row, 'expired', None)
    fields = handler.collection.update_one.call_args.args[1]['$set']
    assert fields['listing_status'] == 'taken' and 'monthly_rent_eur' not in fields


def test_sweep_finds_only_unseen_transfers(monkeypatch):
    from Application.scraping import willhaben_private_coop as feed
    clock = Mock()
    clock.monotonic.return_value = 10
    monkeypatch.setattr(feed, 'time', clock)
    scraper = Mock(source_available=True)
    scraper._fetch_with_retry.return_value.text = '<html/>'
    seen, stored, ordinary, transfer = [URL.replace('12345', str(i)) for i in range(4)]
    scraper.extract_listing_urls.return_value = [seen, stored, ordinary, transfer]
    scraper.scrape_single_listing.side_effect = lambda url: SimpleNamespace(
        url=url, coop_kind='private_transfer' if url == transfer else None)
    result = feed.missed_transfers(scraper, [SimpleNamespace(url=seen)], lambda url: url != stored)
    assert [r.url for r in result] == [transfer]
    assert [c.args[0] for c in scraper.scrape_single_listing.call_args_list] == [ordinary, transfer]
    clock.sleep.assert_called_once_with(1)

    # A slow request already spaced the calls apart.
    clock.sleep.reset_mock()
    def slow_detail(url):
        clock.monotonic.return_value += 2
        return None
    scraper.scrape_single_listing.side_effect = slow_detail
    feed.missed_transfers(scraper, [], lambda u: True)
    clock.sleep.assert_not_called()
