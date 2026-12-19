"""Recheck the two Goldener Phönix units that inherited the project's minimum price."""
import argparse

from Application.profile_scoring import score_all_profiles
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler


BASE = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1030-landstrasse/goldener-phoenix-'
UNITS = [
    BASE + 'luxus-penthouse-mit-dachterrasse-und-pool-blick-auf-donaukanal-1090643949/',
    BASE + 'ein-penthouse-der-extraklasse-skyline-pool-ueber-100-m-freiflaechen-930982931/',
]
PROJECT = 1927267038
MINIMUM = 391828


def repair(mongo: MongoDBHandler, *, apply=False) -> int:
    rows = mongo.get_listings_by_urls(UNITS)
    if rows is None:
        raise RuntimeError('Could not read the known units')
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
    count = 0
    for url, row in rows.items():
        if row.get('parent_project_id') != PROJECT or row.get('source_enum') != 'willhaben':
            continue
        # A regular refresh may have moved the guessed price into history already.
        history = row.get('price_history') or []
        if row.get('price_total') != MINIMUM and not (
            row.get('price_on_request') and row.get('price_total') is None
            and (row.get('price_at_scrape') == MINIMUM or any(h.get('price_total') == MINIMUM for h in history))
        ):
            continue
        ad = scraper.scrape_single_listing(url)
        if not ad or ad.validated_url != url or ad.parent_project_id != PROJECT:
            raise RuntimeError(f'Could not verify unit {url}')
        if not ad.price_on_request or ad.price_total is not None:
            print(f'Skipped unit without confirmed enquiry: {url}')
            continue
        fields = dict(price_on_request=True, price_total=None, price_per_m2=None, estimated_equity_eur=None,
                      estimated_down_pct=None, estimated_down_pct_kimv=None,
                      price_history=[h for h in history if h.get('price_total') != MINIMUM])
        if row.get('price_at_scrape') == MINIMUM:
            fields['price_at_scrape'] = None
        scores = score_all_profiles({**row, **fields})
        fields.update(score=scores['default'], scores=scores)
        if apply and not mongo.correct_purchase_price(row, fields):
            raise RuntimeError(f'Unit changed during verification: {url}')
        print(f'{"Corrected" if apply else "Would correct"} €391,828 to price on request for {url}')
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
