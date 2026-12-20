"""Recheck legacy Willhaben purchases against Vienna's price-on-request ads."""
import argparse
import json
import math
import re

from bs4 import BeautifulSoup

from Application.helpers.listing_validator import validated_detail_url
from Application.feasibility import derive_profile_fields
from Application.profile_scoring import profile_score_fields
from Application.scraping.energy_certificate import PURCHASE_DETAIL
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler


SEARCH = 'https://www.willhaben.at/iad/immobilien/eigentumswohnung/wien?rows=200&sort=3&page='


def catalogue_page(scraper, page):
    response = scraper._fetch_with_retry(SEARCH + str(page))
    if response is None or response.status_code != 200:
        raise RuntimeError(f'Could not load Willhaben results page {page}')
    script = BeautifulSoup(response.content, 'html.parser').find('script', id='__NEXT_DATA__')
    result = json.loads(script.string)['props']['pageProps']['searchResult']
    if result['pageRequested'] != page or not result['advertSummaryList']['advertSummary']:
        raise RuntimeError(f'Unexpected Willhaben results page {page}')
    return result


def enquiry_urls(scraper):
    """Ascending prices put projects and unpriced ads last. Don't fetch every priced detail."""
    first = catalogue_page(scraper, 1)
    last = math.ceil(first['rowsFound'] / first['rowsRequested'])
    urls = {}
    for page in range(last, 0, -1):
        result = first if page == 1 else catalogue_page(scraper, page)
        priced_only = True
        for ad in result['advertSummaryList']['advertSummary']:
            attrs = {f['name']: f['values'][0] for f in ad['attributes']['attribute'] if f.get('values')}
            if ad['adTypeId'] != 1:
                priced_only = False
                continue
            display = str(attrs.get('PRICE_FOR_DISPLAY', '')).lower()
            if 'auf anfrage' in display or not scraper._advertised_amount(str(attrs.get('PRICE', ''))):
                priced_only = False
                url = 'https://www.willhaben.at/iad/' + attrs['SEO_URL'].lstrip('/')
                match = re.fullmatch(PURCHASE_DETAIL['willhaben'], url)
                if match and match[1] == str(ad['id']):
                    urls[match[1]] = url
        if priced_only:
            break
    return urls


def verified_unit(scraper, row, url):
    return parse_unit(scraper, row, url, scraper._fetch_with_retry(url))


def parse_unit(scraper, row, url, response):
    if response is None or response.status_code != 200:
        raise RuntimeError(f'Could not fetch unit {url}')
    soup = BeautifulSoup(response.content, 'html.parser')
    ad = scraper.get_advert_details(soup)
    if (not validated_detail_url(url, soup, final_url=response.url)
            or str(ad.get('id')) != re.fullmatch(PURCHASE_DETAIL['willhaben'], url)[1]
            or ad.get('disposed') or (ad.get('advertStatus') or {}).get('id') != 'active'
            or (row.get('parent_project_id') is not None and ad.get('parentAdId') != row['parent_project_id'])):
        raise RuntimeError(f'Could not verify unit {url}')
    return soup, ad


def correction(scraper, row, url):
    soup, ad = verified_unit(scraper, row, url)
    if scraper._purchase_price(soup) != (None, True):
        return None

    # A live project minimum alone cannot invalidate a past price. For history-only
    # repairs we have independent evidence from the original two-unit investigation.
    attrs = scraper.extract_attributes_dict(soup)
    minimum = scraper._advertised_amount(str((attrs.get('PROJECT/UNIT_PRICE_FROM') or [''])[0]))
    history = row.get('price_history') or []
    previous = {row.get('price_at_scrape'), *(h.get('price_total') for h in history)} - {None}
    fields = {}
    fallback = minimum if row.get('price_total') == minimum else None
    if row.get('price_total') is None and ad.get('parentAdId') == 1927267038 and str(ad['id']) in ('1090643949', '930982931'):
        fallback = 391828
    if fallback in previous:
        if row.get('price_at_scrape') == fallback:
            fields['price_at_scrape'] = None
        if history:
            fields['price_history'] = [h for h in history if h.get('price_total') != fallback]
    elif previous:
        print(f'Unverified prior prices {previous} retained for {url}')
    if not fields and row.get('price_on_request') and row.get('price_total') is None:
        return None
    fields.update(price_on_request=True, price_total=None, price_per_m2=None, estimated_equity_eur=None,
                  estimated_down_pct=None, estimated_down_pct_kimv=None)
    # Older snapshots can contain a zero district score for a Vienna postcode.
    corrected = derive_profile_fields({**row, **fields, 'bezirk_score': None})
    fields.update(profile_score_fields(corrected), bezirk_score=corrected['bezirk_score'])
    fields['score'] = fields['scores']['default']
    return fields


def repair(mongo: MongoDBHandler, *, apply=False) -> int:
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
    # Titles and slugs change. Match the ad ID but fetch only the current catalogue URL.
    live = enquiry_urls(scraper)
    candidates = {}
    for item in mongo.active_listing_snapshots(['willhaben']):
        match = re.fullmatch(PURCHASE_DETAIL['willhaben'], item.get('url') or '')
        if match and match[1] in live:
            candidates[item['url']] = live[match[1]]
    rows = mongo.get_listings_by_urls(list(candidates))
    if rows is None:
        raise RuntimeError('Could not read Willhaben purchases')
    count = 0
    for url, row in rows.items():
        if (row.get('source_enum') != 'willhaben' or row.get('price_on_request') is False
                or row.get('is_genossenschaft') or row.get('coop_kind') == 'private_transfer'
                or row.get('listing_status') == 'taken' or row.get('url_is_valid') is False):
            continue
        if row.get('price_on_request') and not any(row.get(k) for k in ('price_total', 'price_history', 'price_at_scrape')):
            continue
        fields = correction(scraper, row, candidates[url])
        if not fields:
            continue
        if apply and not mongo.correct_purchase_price(row, fields):
            raise RuntimeError(f'Unit changed during verification: {url}')
        print(f'{"Corrected" if apply else "Would correct"} to price on request for {url}')
        count += 1
    return count


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save the verified corrections (default is dry run)')
    args = parser.parse_args()
    handler = MongoDBHandler(maintain_indexes=False)
    try:
        print('Verified corrections:', repair(handler, apply=args.apply))
    finally:
        handler.close()
