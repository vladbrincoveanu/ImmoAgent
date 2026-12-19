"""Reconcile publisher aliases and syndicated sale ads without deleting source records."""
import html
import re
from collections import defaultdict

from Application.scraping.energy_certificate import PURCHASE_DETAIL
from Application.scraping.purchase_quality import NEWSPAPERS, PORTALS, detail_link, timestamp_seconds


def advert_id(source, url):
    """Only allow individual sale URLs on the source's HTTPS host."""
    if source in PURCHASE_DETAIL:
        match = re.fullmatch(PURCHASE_DETAIL[source], url or '')
        if match:
            return f'{source}:{match[1]}'
    elif source in PORTALS and (link := detail_link(source, url, absolute=True)):
        if source in NEWSPAPERS:
            return 'newspaper:' + link.rsplit('-', 1)[1]
        return source + ':' + link.rstrip('/').rsplit('/', 1)[1].rsplit('-', 1)[-1]


def normalized(value):
    return ' '.join(re.findall(r'[^\W_]+', html.unescape(str(value or '')).casefold()))


def address(row):
    # A postcode or "Wien, 06. Bezirk, Mariahilf" identifies no street.
    street = re.split(r',|\b1\d{2}0\b', row.get('address') or '')[0]
    name = normalized(street)
    return name if name and name != 'wien' else ''


def match_keys(row):
    title = normalized(row.get('title'))
    if row['source_enum'] == 'findmyhome':
        # FindMyHome appends its own ad number to the broker's headline.
        title = re.sub(r'(?: zu kaufen in 1\d{2}0 wien)? objektnr \d+$', '', title)
    area, rooms, district = row.get('area_m2'), row.get('rooms'), row.get('bezirk')
    if not (area and rooms and district):
        return
    facts = (district, area, rooms)
    unit, street = normalized(row.get('unit_number')), address(row)
    if unit and street and re.search(r'\d', street):
        yield ('unit', street, unit, *facts)
    # A building name alone is often shared by several apartments.
    if len(title) >= 24 and len(title.split()) >= 4:
        yield ('title', title, *facts)


def conflicts(rows):
    return (any(len({normalized(d.get(k)) for d in rows} - {''}) > 1 for k in ('unit_number', 'floor'))
            or len(set(map(address, rows)) - {''}) > 1)


def compatible(rows, kind):
    if conflicts(rows):
        return False
    # A precise, numbered unit can be advertised under different titles.
    if kind == 'unit':
        return True
    if (len({d.get('price_total') for d in rows}) == 1 and rows[0].get('price_total')
            or rows[0].get('property_id') and len({d.get('property_id') for d in rows}) == 1):
        return True
    # Different asking prices need corroboration beyond a rounded floor area.
    return (all(address(d) for d in rows) or
            (rows[0]['area_m2'] % 1 != 0 and len(normalized(rows[0]['title'])) >= 40))


def property_groups(rows):
    """Map listing IDs to a common key. Never join through a chain of weak matches."""
    def active(row):
        return row.get('listing_status') != 'taken' and row.get('url_is_valid') is not False

    aliases = defaultdict(list)
    for row in rows:
        key = advert_id(row.get('source_enum'), row.get('url'))
        if key:
            aliases[key].append(row)
    candidates = defaultdict(list)
    latest = {}
    for key, ads in aliases.items():
        latest[key] = max(ads, key=lambda d: (active(d), timestamp_seconds(d.get('processed_at')) or 0, str(d['_id'])))
        if active(latest[key]):
            for evidence in match_keys(latest[key]):
                candidates[evidence].append(key)

    grouped = {}
    members = {}
    # Two distinct live ads from one publisher make that match ambiguous.
    for evidence, keys in sorted(candidates.items(), key=lambda item: item[0][0] != 'unit'):
        if len(keys) < 2 or any(key in grouped for key in keys):
            continue
        if len({key.split(':')[0] for key in keys}) != len(keys):
            continue
        if compatible([latest[key] for key in keys], evidence[0]):
            members[min(keys)] = keys
            grouped.update(dict.fromkeys(keys, min(keys)))

    # Only attach a withdrawn ad when all its matching live ads point to one home.
    attachments = defaultdict(list)
    for key, row in latest.items():
        if active(row):
            continue
        matches = {grouped.get(k, k): evidence[0] for evidence in match_keys(row) for k in candidates.get(evidence, [])}
        if len(matches) == 1:
            anchor, kind = next(iter(matches.items()))
            if compatible([row, *(latest[k] for k in members.get(anchor, [anchor]))], kind):
                attachments[anchor].append(key)
    for anchor, keys in attachments.items():
        if not conflicts([latest[k] for k in keys]):
            grouped.update(dict.fromkeys([anchor, *keys], anchor))
    return {row['_id']: grouped.get(key, key) for key, ads in aliases.items()
            if key in grouped or len(ads) > 1 for row in ads}
