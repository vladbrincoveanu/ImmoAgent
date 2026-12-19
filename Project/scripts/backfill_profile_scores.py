#!/usr/bin/env python3
"""Repair missing and outdated purchase scores. From Project/ run
python -m scripts.backfill_profile_scores [--dry-run] [--batch 500] [--profile owner_occupier]
"""
import argparse
import logging
from itertools import islice

from Application.buyer_profiles import BUYER_PROFILES
from Application.feasibility import derive_profile_fields
from Application.helpers.utils import get_walking_times
from Application.profile_scoring import SCORES_VERSION, profile_score_fields
from Application.scraping.purchase_quality import timestamp_seconds
from Integration.mongodb_handler import MongoDBHandler

logger = logging.getLogger(__name__)

# These are the scores hidden by dashboard/lib/profile.ts on legacy rows.
REVISED_PROFILES = {'diy_renovator', 'retiree', 'bank_loan_ready'}
HWB_PROFILES = {key for key, profile in BUYER_PROFILES.items() if profile['weights'].get('hwb_value')}


def valid_score(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 100


def repair_fields(row, only_profile=None):
    existing = row['scores'] if isinstance(row.get('scores'), dict) else {}
    legacy = row.get('scores_version') != SCORES_VERSION
    needed = {key for key in BUYER_PROFILES if not valid_score(existing.get(key))}
    if legacy:
        needed.update(REVISED_PROFILES)
    checked = timestamp_seconds(row.get('hwb_checked_at')) or 0
    scored = timestamp_seconds(row.get('scores_updated_at')) or 0
    if row.get('hwb_class_verified') and row.get('hwb_value') and checked > scored:
        needed.update(HWB_PROFILES)
    if only_profile:
        needed.intersection_update({only_profile})
    if not needed:
        return None

    # Old snapshots often store zero for a Vienna postcode. Derive inputs on a
    # copy so the write guard still compares against the original observation.
    listing = derive_profile_fields({**row, 'bezirk_score': None})
    if listing.get('ubahn_walk_source') != 'listing':
        listing['ubahn_walk_minutes'] = None
    if listing.get('bezirk') and not listing.get('school_walk_minutes'):
        _, listing['school_walk_minutes'] = get_walking_times(str(listing['bezirk']))
    if not listing.get('price_per_m2') and not listing.get('price_on_request'):
        price, area = listing.get('price_total'), listing.get('area_m2')
        if isinstance(price, (float, int)) and isinstance(area, (float, int)) and price > 0 and area > 0:
            listing['price_per_m2'] = price / area

    fields = profile_score_fields(listing)
    if any(not valid_score(fields['scores'].get(key)) for key in needed):
        raise ValueError(f"Incomplete scores for listing {row['_id']}")
    changed = {k: fields['scores'][k] for k in needed
               if not valid_score(existing.get(k)) or existing[k] != fields['scores'][k]}
    if not changed and (only_profile or not legacy):
        return None
    # A single repair cannot certify the revision or freshness of other profiles.
    fields['scores'] = {**existing, **changed}
    return {'scores': fields['scores']} if only_profile else fields


def run_backfill(dry_run: bool = False, batch: int = 500, only_profile: str | None = None) -> dict:
    if batch < 1:
        raise ValueError('Batch size must be positive')
    mongo = MongoDBHandler(maintain_indexes=False)
    if mongo.collection is None:
        raise RuntimeError('MongoDB unavailable')
    scanned = skipped = updated = 0
    try:
        with mongo.profile_score_rows(batch) as cursor:
            while rows := list(islice(cursor, batch)):
                updates = [(row, fields) for row in rows if (fields := repair_fields(row, only_profile))]
                scanned += len(rows)
                skipped += len(rows) - len(updates)
                if updates:
                    updated += len(updates) if dry_run else mongo.backfill_profile_scores(updates)
    finally:
        mongo.close()
    return dict(processed=scanned, skipped=skipped, updated=updated, conflicts=scanned - skipped - updated)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--batch', type=int, default=500)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--profile', choices=BUYER_PROFILES,
                        help='Repair only this score. Run without --profile to upgrade legacy revisions.')
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    stats = run_backfill(args.dry_run, args.batch, args.profile)
    logger.info('%s: %s', 'Dry run (would update)' if args.dry_run else 'Applied', stats)
    if not args.dry_run:
        remaining = run_backfill(True, args.batch, args.profile)
        logger.info('Verification (would update): %s', remaining)
        if remaining['updated']:
            raise SystemExit('Some scores are still missing or obsolete. Rerun to retry changed rows.')


if __name__ == '__main__':
    main()
