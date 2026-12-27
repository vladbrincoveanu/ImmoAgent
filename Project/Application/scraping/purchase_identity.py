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


def door(row):
    """Return the house, the staircase, the numbered unit and the unit in the headline."""
    house, *unit = re.split(r',|\b1\d{2}0\b', row.get('address') or '')[0].split('/')
    title = row.get('title') or ''
    stair = re.search(r'\b(?:stiege|stg\.?|trakt|flügel)\s*[:.-]?\s*(\d+[a-z]?|[a-z])\b', title, re.I)
    # "Top 3-Zimmer" and "Top 15 + 16" do not number one unit.
    headline = re.search(r'\btop\s*(\d+\w?)\b(?!\s*(?:[-+&/,.]|zi))', title, re.I)
    return (normalized(house), normalized(' '.join(unit[:-1])) or normalized(stair and stair[1]),
            normalized(unit[-1] if unit else row.get('unit_number')), normalized(headline and headline[1]))


def same_door(rows):
    """One of these ads may leave out the unit number, or give only the district. All must name the same staircase."""
    doors = [door(row) for row in rows if address(row)]
    houses, stairs, units, _ = map(set, zip(*doors))
    return (len({row.get('price_total') for row in rows if address(row)}) == 1
            and len(houses) == len(stairs) == len(units - {''}) == 1 and any(map(str.isdigit, houses.pop())))


def repeated_ads(latest):
    """Pair one publisher's ads for the same numbered unit at the same price. Never infer a unit from its size."""
    groups = defaultdict(list)
    for key, row in latest.items():
        house, _, unit, headline = door(row)
        facts = [row.get(k) for k in ('bezirk', 'area_m2', 'rooms', 'price_total')]
        if all(facts) and address(row) and (unit or headline):
            groups[(key.split(':')[0], house, unit or headline, *facts)].append(key)
    return {key: min(keys) for keys in groups.values()
            if len(keys) > 1 and same_door([latest[k] for k in keys]) and not conflicts([latest[k] for k in keys])
            for key in keys}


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
            or len({door(d)[1] for d in rows} - {''}) > 1
            or len(set(map(address, rows)) - {''}) > 1 and not same_door(rows))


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

    # Let one of the repeated ads stand for the home when matching other publishers.
    repeated = repeated_ads({key: row for key, row in latest.items() if active(row)})
    candidates = {evidence: sorted({repeated.get(key, key) for key in keys}) for evidence, keys in candidates.items()}
    ads_for = defaultdict(list)
    for key, row in latest.items():
        ads_for[repeated.get(key, key)].append(row)
    grouped = {}
    members = {}
    # Two distinct live ads from one publisher make that match ambiguous.
    for evidence, keys in sorted(candidates.items(), key=lambda item: item[0][0] != 'unit'):
        if len(keys) < 2 or any(key in grouped for key in keys):
            continue
        if len({key.split(':')[0] for key in keys}) != len(keys):
            continue
        if compatible([row for key in keys for row in ads_for[key]], evidence[0]):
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
    grouped.update({key: grouped.get(kept, kept) for key, kept in repeated.items()})
    return {row['_id']: grouped.get(key, key) for key, ads in aliases.items()
            if key in grouped or len(ads) > 1 for row in ads}
