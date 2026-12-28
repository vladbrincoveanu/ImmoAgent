"""Provider identity for developer offers. Mirrors dashboard/lib/coop-units.ts."""
import hashlib
import re
from urllib.parse import urlsplit


def gesiba_url(number):
    return re.compile(
        r"^https?://(?:www\.)?gesiba\.at/[^?#]*(?:"
        rf"\?(?:[^#]*&)?objektnummer=({number})(?:[&#]|$)"
        rf"|-({number})/?(?:[?#]|$))", re.IGNORECASE)


_GESIBA = gesiba_url(r"[0-9]{15}")


def provider_key(builder_url, url):
    for value in (builder_url, url):
        hit = _GESIBA.match(value) if isinstance(value, str) else None
        if hit:
            return "gesiba:" + (hit[1] or hit[2])
    return None


def unit_link(row):
    """The builder's own link to one flat, or None when the source has no such link.

    A mygewo flat changes its URL when it leaves the first results page. The
    builder link stays the same, so it identifies the flat in both forms."""
    get = row.get if isinstance(row, dict) else lambda name: getattr(row, name, None)
    if get("coop_source") != "bautraeger_direct":
        return None
    provider = provider_key(get("builder_url"), get("url"))
    if provider:
        return provider
    link = get("builder_url") or get("url")
    try:
        parts = urlsplit(link) if isinstance(link, str) else None
        host = (parts and parts.hostname or "").removeprefix("www.")
    except ValueError:
        return None
    if not host or host == "mygewo.at" or host.endswith(".mygewo.at"):
        return None
    return host + parts.path.rstrip("/") + (f"?{parts.query}" if parts.query else "")


def unit_key(group, link):
    """Identify one flat inside a group that shares builder, address, area and rooms.
    Provider and transfer keys already name a single flat."""
    if not group or not link or ":" in group:
        return group
    return hashlib.md5(f"{group}|{link}".encode()).hexdigest()


def same_unit(row, listing):
    """Compare two members of one group. A missing link cannot prove they differ."""
    first, second = unit_link(row), unit_link(listing)
    return not first or not second or first == second


def distinct_units(listings, group_of):
    """Drop repeats of a flat. Builder offers replace a Willhaben copy of their group."""
    groups = {}
    for listing in listings:
        group = groups.setdefault(group_of(listing) or listing.url, {})
        group.setdefault(unit_link(listing), listing)
    return [listing for group in groups.values() for link, listing in group.items()
            if link or len(group) == 1]


def has_street(address):
    return bool(address and re.search(r"[a-zäöüß]", address, re.I)
                and not re.fullmatch(r"\s*(?:1\d{3}\s*)?Wien\s*", address, re.I))


def preferred_units(listings, existing_by_url=()):
    """Choose one row per unit, optionally excluding units with a known URL."""
    known = set()
    units = {}
    for listing in listings:
        key = provider_key(listing.builder_url, listing.url) or listing.url
        if listing.url in existing_by_url:
            known.add(key)
        elif key not in units or (has_street(listing.address) and not has_street(units[key].address)):
            units[key] = listing
    return [unit for key, unit in units.items() if key not in known]
