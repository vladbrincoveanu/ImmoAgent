#!/usr/bin/env python3
"""
Per-profile scoring for dashboard precalculation.

Scores one listing against all buyer profiles and returns a dict
mapping profile key -> normalized score (0-100).
"""
import logging
from datetime import datetime, timezone
from typing import Any

from Application.buyer_profiles import BUYER_PROFILES
from Application.feasibility import derive_profile_fields
from Application.helpers.utils import get_walking_times
from Application.scoring import score_apartment_simple

logger = logging.getLogger(__name__)

# Version 2 revises renovation, accessibility and postcode criteria.
SCORES_VERSION = 2


def normalize_profile_inputs(listing: dict[str, Any]) -> dict[str, Any]:
    """Use the same price and location evidence for new observations and repairs."""
    if listing.get('price_on_request'):
        listing['price_per_m2'] = None
    elif not listing.get('price_per_m2'):
        price, area = listing.get('price_total'), listing.get('area_m2')
        if isinstance(price, (float, int)) and isinstance(area, (float, int)) and price > 0 and area > 0:
            listing['price_per_m2'] = price / area
    if not listing.get('is_genossenschaft') and listing.get('ubahn_walk_source') != 'listing':
        listing['ubahn_walk_minutes'] = None
    if listing.get('bezirk') and not listing.get('school_walk_minutes'):
        _, listing['school_walk_minutes'] = get_walking_times(str(listing['bezirk']))
    return derive_profile_fields(listing)


def valid_score(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 100


def profile_score_fields(listing: dict[str, Any]) -> dict[str, Any]:
    """Only mark a complete set as current, even if an individual scorer failed."""
    scores = score_all_profiles(listing)
    invalid = [key for key in BUYER_PROFILES if not valid_score(scores.get(key))]
    if invalid:
        raise ValueError(f"Missing or invalid buyer scores: {', '.join(invalid)}")
    return dict(scores=scores, scores_version=SCORES_VERSION,
                scores_updated_at=datetime.now(timezone.utc))


def score_profile(listing: dict[str, Any], key: str) -> float:
    score = score_apartment_simple(listing, weights=BUYER_PROFILES[key]['weights'])
    if not valid_score(score):
        raise ValueError(f"Invalid buyer score: {key}")
    return round(float(score), 2)


def score_all_profiles(listing_dict: dict[str, Any]) -> dict[str, float]:
    """Score a single listing against every buyer profile.

    Skips profiles whose scoring raises; logs a warning.
    Returns dict with all profile keys (missing ones omitted on failure).
    """
    scores: dict[str, float] = {}
    for profile_key in BUYER_PROFILES:
        try:
            scores[profile_key] = score_profile(listing_dict, profile_key)
        except Exception as e:
            logger.warning(
                "profile_scoring: failed to score profile=%s listing=%s err=%s",
                profile_key,
                listing_dict.get('_id', '<no-id>'),
                e,
            )
    return scores
