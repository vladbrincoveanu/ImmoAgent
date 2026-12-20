#!/usr/bin/env python3
"""
Listing validation utilities
Common logic for validating property listings across the application
"""

import logging
import hashlib
import re
import unicodedata
import requests
from typing import Dict, Any, Optional
from urllib.parse import urlsplit
from Application.buyer_profiles import GLOBAL_VALIDATION
from Application.coop_units import provider_key
from Application.scraping.purchase_quality import removed_redirect
from Application.scraping.willhaben_private_coop import transfer_ad_id


SOFT_404_PATTERNS = [
    'nicht gefunden', 'seite nicht', '404',
    'anzeige wurde entfernt', 'nicht mehr verfügbar',
    'inserat nicht', 'keine ergebnisse',
    'page not found', 'this page is no longer',
    'listing not found', 'nicht vorhanden',
    'objekt nicht mehr', 'ist nicht mehr aktiv',
]


def same_detail_page(url: str, final_url: str) -> bool:
    requested, target = urlsplit(url), urlsplit(final_url)
    return (target.scheme in (requested.scheme, 'https')
            and target.hostname == requested.hostname
            and target.path.rstrip('/') == requested.path.rstrip('/')
            and not removed_redirect(final_url))


def validated_detail_url(url: str, soup, *, final_url: Optional[str] = None, status_code: int = 200) -> Optional[str]:
    """Validate a detail page already loaded successfully by a scraper."""
    parsed = urlsplit(url)
    if status_code != 200 or parsed.scheme not in ('http', 'https') or not parsed.hostname:
        return None
    if not same_detail_page(url, final_url or url):
        return None
    # Broad soft-404 markers (notably "404") can also occur in scripts and asset hashes.
    headings = ' '.join(tag.get_text(' ', strip=True) for tag in soup.select('title, h1')).lower()
    if not headings or any(marker in headings for marker in SOFT_404_PATTERNS if marker != '404'):
        return None
    # Dibeo includes the asking price (e.g. 404.000,€) in the page title.
    if re.search(r'\b404\b(?!\.\d{3},?\s*€)', headings):
        return None
    # A withdrawn ad can keep its original title above a removal notice.
    text = ' '.join(soup.stripped_strings).lower()
    if any(phrase in text for phrase in ('anzeige wurde entfernt', 'inserat nicht mehr verfügbar',
                                        'objekt nicht mehr verfügbar', 'listing not found',
                                        'this page is no longer')):
        return None
    return url


def validate_url(url: Optional[str], timeout: int = 10) -> bool:
    """
    Validate that a URL is accessible, returns 200, and is not a soft-404.
    Uses GET with streaming to limit download to ~50KB for performance.
    """
    if not url or not isinstance(url, str):
        return False

    try:
        resp = requests.get(url, allow_redirects=True, timeout=timeout, stream=True)
        chunk = b''
        for c in resp.iter_content(8192):
            chunk += c
            if len(chunk) > 51200:
                break
        body = chunk.decode('utf-8', errors='ignore').lower()
        is_soft_404 = any(p in body for p in SOFT_404_PATTERNS)
        is_valid = resp.status_code == 200 and not is_soft_404 and not removed_redirect(resp.url)
        if not is_valid:
            logging.debug(f"URL rejected: {url} (HTTP {resp.status_code}, soft_404={is_soft_404})")
        return is_valid
    except requests.exceptions.Timeout:
        logging.debug(f"URL timeout: {url}")
        return False
    except Exception as e:
        logging.debug(f"URL error ({type(e).__name__}): {url}")
        return False


def filter_valid_urls(listings: list, mongo=None) -> list:
    """
    Filter out listings with broken or invalid URLs.
    Optionally marks broken URLs in MongoDB so future runs skip them.
    """
    valid_listings = []
    broken = []

    for listing in listings:
        url = listing.get('url')
        if validate_url(url):
            valid_listings.append(listing)
        else:
            broken.append(listing)
            listing_id = listing.get('_id', 'unknown')
            source = listing.get('source', 'unknown')
            logging.warning(f"🚫 Filtered out listing {listing_id} from {source} - broken URL: {url}")

    if broken:
        logging.info(f"🔍 URL validation: {len(broken)} listing(s) filtered out due to broken URLs")
        if mongo:
            for listing in broken:
                url = listing.get('url')
                if url:
                    try:
                        mongo.mark_url_invalid(url)
                    except Exception as e:
                        logging.warning(f"Failed to mark URL invalid in MongoDB: {e}")

    return valid_listings


def _norm(s: str) -> str:
    """Lowercase, fold umlauts/ß, collapse whitespace, strip non-alnum runs to single space."""
    s = s.lower().strip()
    s = s.replace("ß", "ss")
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def transfer_fingerprint(kind, url) -> Optional[str]:
    """Two handovers can share the same address, builder, dimensions and title."""
    ad_id = transfer_ad_id(url) if kind == 'private_transfer' else None
    return f'willhaben:{ad_id}' if ad_id else None


def compute_xsrc_fingerprint(listing) -> "str | None":
    """Identify a private ad by ID and a builder unit by provider, address, area and rooms."""
    transfer = transfer_fingerprint(getattr(listing, 'coop_kind', None), getattr(listing, 'url', None))
    if transfer:
        return transfer
    unit = provider_key(getattr(listing, "builder_url", None), getattr(listing, "url", None))
    if unit:
        return unit
    if not getattr(listing, "bautraeger", None) or not getattr(listing, "address", None):
        return None
    area = listing.area_m2
    area_key = str(int(round(area))) if area else ""
    rooms_key = str(listing.rooms) if listing.rooms is not None else ""
    raw = f"{_norm(listing.bautraeger)}|{_norm(listing.address)}|{area_key}|{rooms_key}"
    return hashlib.md5(raw.encode("utf-8")).hexdigest()


def compute_unit_fingerprint(listing) -> "str | None":
    """Cross-source fingerprint for 'same physical unit', extending the co-op
    xsrc pattern to all verticals. Key = md5(coord_key|area|rooms|bezirk).

    Coord key uses round(lat,4)/round(lon,4) (~11m) - NOT round(...,3) (~111m,
    too coarse to distinguish adjacent units in the same building).

    Merge guard: only usable across sources when coordinate_source == 'exact'
    for at least one side. Two 'landmark'-precision docs must not collapse on
    coordinates alone (false-positive risk), so this returns None for
    landmark-only listings with no address fallback - callers should not treat
    None as "no unit", just "no safe cross-source key available".

    Falls back to bezirk+normalized-street when no exact-precision coords
    exist at all but an address string is present. Returns None when neither
    a safe coordinate key nor an address is available (weak key -> don't
    collapse, matches compute_xsrc_fingerprint's convention).
    """
    area = listing.area_m2
    rooms = listing.rooms
    bezirk = listing.bezirk
    if area is None or rooms is None or not bezirk:
        return None

    area_key = str(int(round(area)))
    rooms_key = str(rooms)

    coord_source = getattr(listing, "coordinate_source", None)
    coords = getattr(listing, "coordinates", None)
    if coord_source == "exact" and coords is not None:
        coord_key = f"{round(coords.lat, 4)}:{round(coords.lon, 4)}"
        raw = f"{coord_key}|{area_key}|{rooms_key}|{bezirk}"
        return hashlib.md5(raw.encode("utf-8")).hexdigest()

    address = getattr(listing, "address", None)
    if address:
        raw = f"{_norm(address)}|{area_key}|{rooms_key}|{bezirk}"
        return hashlib.md5(raw.encode("utf-8")).hexdigest()

    return None


def compute_content_fingerprint(listing: Dict[str, Any]) -> str:
    """
    Compute a content fingerprint hash for dedup based on key property fields.
    Used to detect duplicate listings that have different URLs (same agent, same property).
    """
    transfer = transfer_fingerprint(listing.get('coop_kind'), listing.get('url'))
    if transfer:
        return transfer
    if listing.get("is_genossenschaft"):
        unit = provider_key(listing.get("builder_url"), listing.get("url"))
        if unit:
            return unit
    key_fields = (
        f"{listing.get('title', '')}"
        f"{listing.get('area_m2', '')}"
        f"{listing.get('rooms', '')}"
        f"{listing.get('bezirk', '')}"
        f"{listing.get('source_enum', listing.get('source', ''))}"
    )
    return hashlib.md5(key_fields.encode('utf-8')).hexdigest()


def compute_content_fingerprint_v2(listing: Dict[str, Any]) -> str:
    """
    Cross-source-stable content fingerprint. Prefers address (survives ad-text
    edits, matches the same unit across sources); falls back to the title-based
    key only when address is missing (degraded case — different sources' title
    text for the same unit rarely matches, so this fallback stays per-source-ish).
    """
    address = listing.get('address')
    bezirk = listing.get('bezirk', '')
    area = listing.get('area_m2')
    area_key = str(int(round(area))) if area else ''
    rooms_key = str(listing.get('rooms', '')) if listing.get('rooms') is not None else ''
    source_key = str(listing.get('source_enum', listing.get('source', '')))

    if address:
        raw = f"{_norm(address)}|{bezirk}|{area_key}|{rooms_key}"
    else:
        raw = f"{listing.get('title', '')}{area_key}{rooms_key}{bezirk}{source_key}"

    return hashlib.md5(raw.encode('utf-8')).hexdigest()

def is_valid_listing(listing: Dict[str, Any], skip_rental_filter: bool = False) -> bool:
    """
    Validate if a listing has realistic prices and data

    Args:
        listing: Listing dictionary
        skip_rental_filter: If True, skip the "unbefristet vermietete" rental filter (for owner-occupier profiles)

    Returns:
        bool: True if listing is valid, False if garbage
    """
    try:
        price_total = listing.get('price_total')
        area_m2 = listing.get('area_m2')

        # Allow missing price/area to pass (lenient - some listings have price on request)
        if price_total is None or area_m2 is None or area_m2 <= 0:
            return True

        # Calculate price per m²
        price_per_m2 = price_total / area_m2

        # Vienna price validation rules using GLOBAL_VALIDATION thresholds
        if price_per_m2 < GLOBAL_VALIDATION['min_price_per_m2']:
            logging.info(f"🚫 Filtered out garbage: €{price_total:,} for {area_m2}m² = €{price_per_m2:.0f}/m² (below min {GLOBAL_VALIDATION['min_price_per_m2']})")
            return False

        if price_per_m2 > GLOBAL_VALIDATION['max_price_per_m2']:
            logging.info(f"🚫 Filtered out garbage: €{price_total:,} for {area_m2}m² = €{price_per_m2:.0f}/m² (above max {GLOBAL_VALIDATION['max_price_per_m2']})")
            return False

        # Check monthly payment filter (below €2,500)
        monthly_payment = listing.get('monthly_payment', {})
        if monthly_payment and isinstance(monthly_payment, dict):
            total_monthly = monthly_payment.get('total_monthly', 0)
            if total_monthly > 2500:  # More than €2,500 monthly payment
                logging.info(f"🚫 Filtered out expensive: €{total_monthly:,.0f} monthly payment (above €2,500)")
                return False

        # Extract text fields needed for both rental and price-on-request filters
        title = (listing.get('title') or '').lower()
        description = (listing.get('description') or '').lower()
        special_features = listing.get('special_features', []) or []

        # Filter out "unbefristet vermietete" (indefinitely rented) properties
        if not skip_rental_filter:
            rental_keywords = [
                'unbefristet vermietet', 'unbefristet vermietete', 'unbefristet zum', 'unbefristet an',
                'vermietet', 'vermietete', 'vermietung', 'vermietungs', 'vermietbar',
                'bereits vermietet', 'aktuell vermietet', 'ist vermietet', 'wird vermietet',
                'miete', 'mieter', 'mietzins', 'mietvertrag', 'mietobjekt', 'mietwohnung',
                'mieteinnahmen', 'mietertrag', 'mietrendite',
                'rented', 'rental', 'tenant', 'tenancy', 'lease', 'leasing',
                'kat.a mietzins', 'kategorie a mietzins', 'kategorie-a mietzins',
                'mietzins kat.a', 'mietzins kategorie a', 'mietzins kategorie-a',
                'zum mietzins', 'an mietzins', 'mit mietzins', 'bei mietzins',
                'unbefristet', 'befristet', 'mietdauer', 'mietzeitraum'
            ]

            # Check title and description
            for keyword in rental_keywords:
                if keyword in title or keyword in description:
                    logging.info(f"🚫 Filtered out rental property: '{keyword}' found in title/description")
                    return False

            # Check special features
            if special_features:
                for feature in special_features:
                    feature_lower = str(feature).lower()
                    for keyword in rental_keywords:
                        if keyword in feature_lower:
                            logging.info(f"🚫 Filtered out rental property: '{keyword}' found in special features")
                            return False

        # Filter out "Preis auf Anfrage" (price on request) properties
        price_on_request_keywords = [
            'preis auf anfrage', 'price on request', 'auf anfrage', 'on request',
            'preis nach vereinbarung', 'price by arrangement', 'nach vereinbarung',
            'preis n.v.', 'price n.v.', 'n.v.', 'n/a', 'na', 'tba', 'to be announced',
            'preis wird bekanntgegeben', 'price to be announced', 'wird bekanntgegeben'
        ]

        # Check title and description for price on request indicators
        for keyword in price_on_request_keywords:
            if keyword in title or keyword in description:
                logging.info(f"🚫 Filtered out price on request property: '{keyword}' found in title/description")
                return False

        # Check special features for price on request indicators
        if special_features:
            for feature in special_features:
                feature_lower = str(feature).lower()
                for keyword in price_on_request_keywords:
                    if keyword in feature_lower:
                        logging.info(f"🚫 Filtered out price on request property: '{keyword}' found in special features")
                        return False

        # Stricter scoring requirements for properties above 400k
        if price_total > 400000:
            score = listing.get('score')
            if score is None:
                score = 0
            if score < 40:  # Properties above 400k need a score of at least 40
                logging.info(f"🚫 Filtered out expensive property with low score: €{price_total:,} with score {score} (needs 40+)")
                return False

        return True
        
    except Exception as e:
        logging.error(f"🚫 Error validating listing: {e}")
        return False

def filter_valid_listings(listings: list, limit: int = None, skip_rental_filter: bool = False) -> list:
    """
    Filter a list of listings to only include valid ones

    Args:
        listings: List of listing dictionaries
        limit: Maximum number of listings to return (None for all)
        skip_rental_filter: If True, skip the rental filter (for owner-occupier profiles)

    Returns:
        list: Filtered list of valid listings
    """
    valid_listings = []
    for listing in listings:
        if is_valid_listing(listing, skip_rental_filter=skip_rental_filter):
            valid_listings.append(listing)
            if limit and len(valid_listings) >= limit:
                break

    return valid_listings

def get_validation_stats(listings: list) -> Dict[str, Any]:
    """
    Get statistics about listing validation
    
    Args:
        listings: List of listing dictionaries
        
    Returns:
        dict: Statistics about validation results
    """
    total = len(listings)
    valid = 0
    invalid = 0
    
    for listing in listings:
        if is_valid_listing(listing):
            valid += 1
        else:
            invalid += 1
    
    return {
        'total': total,
        'valid': valid,
        'invalid': invalid,
        'valid_percentage': (valid / total * 100) if total > 0 else 0
    }
