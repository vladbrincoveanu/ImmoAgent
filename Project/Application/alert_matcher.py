"""Match newly seen listings against user-created alerts.

Users create these on /alerts: a handful of free-text keys, optional size, room
and price gates, plus at least one channel (Telegram chat id, confirmed email,
or both). The poller tests every newly seen ad against every active alert and
returns the pairs to deliver.

Four rules carry the design.

A `mygewo` alert is source-scoped: it means builder-direct units and therefore
must never widen to an unclassified or Willhaben listing.

A `coop_private` alert is rubric-gated first. That kind means "a co-op flat being
passed on by its tenant", which is an AND of two markers and therefore not
expressible in OR-ed keys; the scraper's per-ad `coop_kind` verdict supplies it.

Keys are OR, not AND. They are how a user lists synonyms for one thing —
"Ablöse, Weitergabe, Nachmieter" — so requiring all of them would let a single
absent word silently disable the alert.

Missing measurements normally leave a match flagged `unverified`. An exact
budget carried over from co-op search requires each capped amount to be
disclosed, just as it was in the search results.

Matching is substring, case-insensitive, across title + address + district + the
ad body. The body is the important part: "Nachmieter gesucht" and the district
are usually buried in the description, so a title-only match would miss most of
the feed.
"""
import logging
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

# The numeric gates, kept as data so adding one is a single line and cannot
# forget the null rule. Each entry is (alert filter key, Listing attribute).
_MIN_GATES = (
    ("min_area", "area_m2"),
    ("min_rooms", "rooms"),
)
_MAX_GATES = (
    ("max_area", "area_m2"),
    ("max_rooms", "rooms"),
    ("max_price", "price_total"),
    ("max_contribution", "own_funds"),
)


def searchable_text(listing) -> str:
    """The text an alert keyword is tested against, lowercased."""
    parts = [
        getattr(listing, "title", None),
        getattr(listing, "address", None),
        getattr(listing, "bezirk", None),
        getattr(listing, "description", None),
    ]
    return " ".join(p for p in parts if p).lower()


def alert_keywords(alert: Dict) -> List[str]:
    """The alert's keys, lowercased and stripped, empties dropped.

    Falls back to the legacy scalar `keyword` when `keywords` is absent, so
    alerts created before multi-key support keep working with no migration."""
    raw = alert.get("keywords")
    if not raw:
        legacy = alert.get("keyword")
        raw = [legacy] if legacy else []
    return [k.strip().lower() for k in raw if k and k.strip()]


def keyword_hit(alert: Dict, listing) -> bool:
    """True when ANY of the alert's keys appears in the ad.

    No keys at all means "everything on this feed" — deliberate, so a user can
    watch the whole stream without inventing a term."""
    keys = alert_keywords(alert)
    if not keys:
        return True
    haystack = searchable_text(listing)
    return any(k in haystack for k in keys)


def rubric_hit(alert: Dict, listing) -> bool:
    """Apply the source/rubric boundary required by the alert kind.

    `mygewo` is source-scoped to builder-direct units, so missing source metadata
    fails closed rather than widening the alert to the mixed feed.

    For `coop_private`, keys are OR-ed and cannot express "a co-op AND a private
    handover" — a list containing "Ablöse" matches every kitchen buyout on the
    feed. The scraper already answers that question per ad
    (`extract_is_private_coop_transfer` requires both a co-op marker and a
    transfer marker, and run_coop stamps `coop_kind`), so the alert reuses that
    verdict as an AND term in front of its keys.

    Any other kind passes: the general feed is what 'keyword' and 'listings' are
    for."""
    if alert.get("kind") == "mygewo":
        return getattr(listing, "coop_source", None) == "bautraeger_direct"
    if alert.get("kind") != "coop_private":
        return True
    return getattr(listing, "coop_kind", None) == "private_transfer"


def gate_result(alert: Dict, listing) -> Tuple[bool, bool]:
    """(passes, unverified) for one alert's numeric filters.

    `unverified` is True only when a gate IS set and the field it reads is None.
    An alert with no gates has nothing it failed to check, so flagging it would
    put a warning on every single message."""
    filters = alert.get("filters") or {}
    unverified = False
    district = filters.get("district")
    if district:
        postcode = getattr(listing, "bezirk", None)
        if not postcode:
            unverified = True
        elif str(postcode) != district:
            return False, False

    query = filters.get("q")
    if query:
        fields = ("title", "address", "description" if alert.get("kind") == "coop_private" else "bautraeger")
        if not any(query.casefold() in (getattr(listing, field, None) or "").casefold() for field in fields):
            return False, False
    if filters.get("bautraeger") and filters["bautraeger"] != getattr(listing, "bautraeger", None):
        return False, False
    features = filters.get("feature")
    if features and not set(features).intersection(getattr(listing, "special_features", None) or []):
        return False, False
    # The dashboard compiles each selection from the same bounds it queries.
    # Multiple choices widen one group, while different groups intersect.
    for attr, ranges in (filters.get("ranges") or {}).items():
        value = getattr(listing, attr, None)
        if value is None:
            unverified = True
        elif not any(r.get("min", value) <= value <= r.get("max", value) for r in ranges):
            return False, False

    for key, attr in _MIN_GATES:
        limit = filters.get(key)
        if limit is None:
            continue
        value = getattr(listing, attr, None)
        if value is None:
            unverified = True
        elif value < limit - (0.5 if attr == "rooms" and filters.get("rounded_rooms") else 0):
            return False, False

    for key, attr in _MAX_GATES:
        limit = filters.get(key)
        if limit is None:
            continue
        # Neither an estimate nor a previous tenant's share establishes today's price.
        if key == 'max_contribution' and (getattr(listing, 'contribution_estimate_eur', None) is not None
                                          or getattr(listing, 'comparable_contribution', None) is not None
                                          or getattr(listing, 'original_contribution_eur', None) is not None):
            return False, False
        value = getattr(listing, attr, None)
        if filters.get("strict_budget") and attr in ("price_total", "own_funds"):
            if value is None or value < 0 or (attr == "price_total" and value == 0):
                return False, False
        if value is None:
            unverified = True
        elif value > limit + (0.49 if attr == "rooms" and filters.get("rounded_rooms") else 0):
            return False, False

    return True, unverified


def alert_matches(alert: Dict, listing) -> bool:
    """True when this alert wants this listing, ignoring the unverified flag.

    Retained for callers that only need a boolean."""
    return (rubric_hit(alert, listing)
            and keyword_hit(alert, listing)
            and gate_result(alert, listing)[0])


def channels_for(alert: Dict) -> Tuple[Optional[str], Optional[str]]:
    """(telegram_chat_id, email) for one alert, each None when unusable.

    Email is only returned when confirmed — `get_active_alerts` already filters
    on that, but an alert may carry an unconfirmed address alongside a confirmed
    Telegram id, and mailing it would be delivery to an unverified third party."""
    chat_id = alert.get("telegram_chat_id") or None
    email = alert.get("email") if alert.get("confirmed") else None
    return chat_id, email or None


def match(listings: List, alerts: List[Dict]) -> List[Tuple[Dict, object, bool]]:
    """Every (alert, listing, unverified) triple that should be delivered.

    Order is alert-major so one noisy listing cannot starve later alerts if the
    caller truncates."""
    out: List[Tuple[Dict, object, bool]] = []
    for alert in alerts:
        chat_id, email = channels_for(alert)
        if not chat_id and not email:
            # An alert with no reachable channel is a record of nothing. Say so:
            # silently skipping it looks identical to "no matches" to the user.
            logger.warning(
                f"alert {alert.get('_id')} has no usable channel — skipping")
            continue
        for listing in listings:
            if not rubric_hit(alert, listing):
                continue
            if not keyword_hit(alert, listing):
                continue
            passes, unverified = gate_result(alert, listing)
            if passes:
                out.append((alert, listing, unverified))
    return out
