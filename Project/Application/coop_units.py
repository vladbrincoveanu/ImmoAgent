"""Provider identity for developer offers. Mirrors dashboard/lib/coop-units.ts."""
import re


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
