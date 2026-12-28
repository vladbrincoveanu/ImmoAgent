"""Build offline pedestrian journeys. Usage and source licences in dashboard/data/README.md."""
# /// script
# requires-python = ">=3.11"
# dependencies = ["osmium>=4", "scipy", "shapely>=2", "requests", "python-dotenv"]
# ///
import gzip
import heapq
import json
import math
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

import numpy as np
import osmium
import requests
import shapely as geo
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'dashboard/data'
sys.path.insert(0, str(ROOT / 'Project'))
from Application.helpers.vienna_addresses import match_address  # noqa: E402

WFS = 'https://data.wien.gv.at/daten/geo?service=WFS&request=GetFeature&version=1.1.0&srsName=EPSG:4326&outputFormat=json&typeName=ogdwien:'
SOURCES = {
    'Wien.osm.pbf': 'https://download.bbbike.org/osm/bbbike/Wien/Wien.osm.pbf',
    'areas.json': 'https://raw.githubusercontent.com/apa-newsroom/austrian-neighbourhood-maps/main/vienna/zg2022/graetzl_2022-09-08.json',
    'blocks.json': WFS + 'BAUBLOCKOGD',
    'trees.json': WFS + 'BAUMKATOGD&propertyName=SHAPE,KRONENDURCHMESSER',
    'pharmacies.json': WFS + 'APOTHEKEOGD',
    'schools.json': WFS + 'SCHULEOGD',
    'kindergartens.json': WFS + 'KINDERGARTENOGD',
}
KINDS = ('metro', 'school', 'kindergarten', 'supermarket', 'transit', 'park', 'playground', 'pharmacy')
WALKABLE = {'footway', 'pedestrian', 'steps', 'path', 'living_street', 'residential',
            'unclassified', 'service', 'tertiary', 'secondary', 'primary', 'track'}
BLOCKED = {'private', 'no', 'use_sidepath', 'military', 'construction'}


def features(name):
    data = json.loads((cache / f'{name}.json').read_bytes())
    assert len(data['features']) == data.get('numberMatched', len(data['features']))
    return data['features']


def area_data(homes):
    points = geo.points(np.array(homes)[:, ::-1])
    areas = features('areas')
    names = {p['Graetzl_ID']: p['Graetzl_Name'] for p in (a['properties'] for a in areas)}
    assert len(names) == 137
    (DATA / 'graetzl.json').write_text(json.dumps(names, ensure_ascii=False, indent=2) + '\n')
    shapes = geo.STRtree([geo.geometry.shape(a['geometry']) for a in areas])
    ids, polys = shapes.query(points, predicate='within')
    matched = np.zeros(len(homes), dtype=int)
    matched[ids] = [areas[p]['properties']['Graetzl_ID'] for p in polys]
    matched[np.bincount(ids, minlength=len(homes)) != 1] = 0

    # Public trees only. Sum conservative crown areas per city block. No census
    # coverage is not evidence that private courtyards are bare.
    blocks = features('blocks')
    shapes = geo.STRtree([geo.geometry.shape(b['geometry']) for b in blocks])
    trees = features('trees')
    crowns = [t['properties']['KRONENDURCHMESSER'] for t in trees]
    pos = geo.points([t['geometry']['coordinates'] for t in trees])
    tree, block = shapes.query(pos, predicate='within')
    square_metres = np.array([math.pi * (1.5 * (c - 1))**2 if c and 1 < c <= 7 else 0 for c in crowns])
    cover = np.bincount(block, weights=square_metres[tree], minlength=len(blocks))
    sizes = np.array([b['properties']['FLAECHE'] for b in blocks])
    green = np.full(len(homes), -1, dtype=int)
    i, b = shapes.query(points, predicate='within')
    known = (cover[b] > 0) & (sizes[b] > 0)
    green[i[known]] = np.minimum(100, np.round(500 * cover[b[known]] / sizes[b[known]]))
    return matched, green


def xy(lat, lon):
    return (lon - 16.37) * 74300, (lat - 48.21) * 111200


def station_key(name):
    """Match a station by its full name, with or without the city prefix."""
    return name.casefold().removeprefix('wien ')


def subway_stations(metro):
    """Join entrances to a scheduled U-Bahn line via its stop or platform."""
    # Vienna's underground tram stops also have railway=subway_entrance.
    # Match OSM member identities, never a nearby station name or position.
    lines = {line for *_, refs in metro for line in refs.split(', ')}
    stops = defaultdict(set)
    areas = []
    for relation in osmium.FileProcessor(cache / 'Wien.osm.pbf', osmium.osm.RELATION):
        tags = relation.tags
        if tags.get('route') == 'subway' and tags.get('ref') in lines:
            for member in relation.members:
                if member.role.startswith(('stop', 'platform')):
                    stops[member.type, member.ref].add(tags['ref'])
        elif tags.get('public_transport') == 'stop_area':
            areas.append((tags.get('name', ''), [(m.type, m.ref) for m in relation.members]))

    stations = defaultdict(set)
    for name, members in areas:
        labels = {f"{line} {name.removesuffix(' ' + line)}".strip()
                  for key in members for line in stops.get(key, ())}
        if labels:
            for kind, ref in members:
                if kind == 'n':
                    stations[ref].update(labels)
    return {node: ' / '.join(sorted(names)) for node, names in stations.items()}


def network(metro_only=False):
    # Keep nodes by OSM identity. Grade-separated ways must never join at
    # their geometric intersection. Traverse reverse edges from public access.
    coords, edges, barriers = {}, defaultdict(list), []
    doors, blocked, signals = set(), set(), set()
    sites = {kind: defaultdict(set) for kind in KINDS}
    transit = json.loads((DATA / 'vienna-transit.json').read_bytes())
    stations = subway_stations(transit['metro'])
    scheduled = {name for mode in ('bus', 'tram') for _, _, name, _ in transit[mode]}
    for obj in osmium.FileProcessor(cache / 'Wien.osm.pbf').with_locations():
        t = obj.tags
        closed = t.get('foot', t.get('access')) in BLOCKED
        name = t.get('name') or t.get('brand')
        # A shop POI alone cannot supply walking access. Require either its
        # mapped public door or one unambiguous registered street entrance.
        shop_match = False
        if not closed and name and t.get('shop') == 'supermarket':
            street, number, zip_code = (t.get('addr:' + k) for k in ('street', 'housenumber', 'postcode'))
            if street and number and zip_code:
                door = match_address(street + ' ' + number, zip_code)
                if door and door[0] == 'exact':
                    sites['supermarket'][tuple(door[1]), name].add(xy(*door[1]))
                    shop_match = True
        if obj.is_node():
            x, y = xy(obj.location.lat, obj.location.lon)
            if abs(x) > 20000 or abs(y) > 16000:
                continue
            if closed or t.get('barrier') in ('wall', 'fence', 'stile', 'retaining_wall'):
                blocked.add(obj.id)
                continue
            if t.get('highway') == 'traffic_signals' or t.get('crossing') == 'traffic_signals':
                signals.add(obj.id)
            if t.get('entrance') in ('yes', 'main', 'shop') or t.get('barrier') == 'gate':
                doors.add(obj.id)
            if t.get('railway') == 'subway_entrance' and t.get('entrance') != 'exit' and obj.id in stations:
                station = stations[obj.id]
                label = f'{station} · {name}' if name and name not in station else station
                sites['metro'][obj.id, label].add((x, y))
            elif name in scheduled and (t.get('highway') == 'bus_stop' or t.get('public_transport') == 'platform'):
                sites['transit'][obj.id, name].add((x, y))
            elif obj.id in doors and name and not shop_match:
                if t.get('shop') == 'supermarket':
                    sites['supermarket'][obj.id, name].add((x, y))
                if t.get('amenity') == 'pharmacy':
                    sites['pharmacy'][obj.id, name].add((x, y))
            continue
        if not obj.is_way() or not obj.nodes:
            continue
        first = obj.nodes[0]
        if not first.location.valid() or abs(first.lat-48.21) > .16 or abs(first.lon-16.37) > .29:
            continue
        road = t.get('highway')
        obstruction = (t.get('barrier') in ('wall', 'fence', 'retaining_wall', 'hedge')
                       or t.get('waterway') in ('river', 'canal') or t.get('railway') == 'rail'
                       or road in ('motorway', 'trunk'))
        if obstruction and not t.get('tunnel') and not t.get('bridge') and len(obj.nodes) >= 2:
            barriers.append(geo.LineString([xy(n.lat, n.lon) for n in obj.nodes]))
        if closed:
            continue
        kind = t.get('shop') or t.get('amenity') or t.get('leisure')
        if kind in ('supermarket', 'pharmacy', 'park', 'playground') and not shop_match:
            public = kind in ('park', 'playground')
            if public and t.get('access') not in ('yes', 'public', 'permissive') and not name:
                continue
            for n in obj.nodes:
                if n.ref in doors:
                    sites[kind][obj.id, name or kind.title()].add(xy(n.lat, n.lon))
            if public:
                # A path crossing the boundary can be encountered later in the file.
                sites[kind][obj.id, name or kind.title()].update(n.ref for n in obj.nodes)
        if t.get('public_transport') == 'platform' and name in scheduled:
            sites['transit'][obj.id, name].update(n.ref for n in obj.nodes)
        if road not in WALKABLE and not (road == 'cycleway' and t.get('foot') in ('yes', 'designated')):
            continue
        if t.get('area') == 'yes':
            continue
        if road in ('primary', 'secondary', 'tertiary') and t.get('sidewalk') not in ('both', 'left', 'right', 'yes'):
            continue
        if t.get('sidewalk') in ('separate', 'no') or t.get('construction') or t.get('indoor') == 'yes':
            continue
        stairs = road == 'steps' or t.get('wheelchair') == 'no'
        last = None
        for n in obj.nodes:
            node = n.ref
            if node in blocked:
                last = None
                continue
            coords[node] = xy(n.lat, n.lon)
            if last is not None:
                seconds = math.dist(coords[node], coords[last]) / (0.65 if stairs else 1.25)
                if node in signals:
                    seconds += 20
                if t.get('oneway:foot') != '-1':
                    edges[node].append((last, seconds, stairs))
                if t.get('oneway:foot') != 'yes':
                    edges[last].append((node, seconds, stairs))
            last = node

    # When OSM has no linked public entrance, route to the scheduled
    # station centre. Never add a future station to the scoring network.
    centres = defaultdict(set)
    for lat, lon, name, lines in transit['metro']:
        centres[name].add((lat, lon, lines))
    known = {station_key(part.split(' ', 1)[-1]) for _, label in sites['metro']
             for part in label.split(' · ')[0].split(' / ')}
    for name, points in sorted(centres.items()):
        if station_key(name) in known:
            continue
        lines = sorted({line for _, _, refs in points for line in refs.split(', ')})
        centre = xy(*(sum(p[i] for p in points) / len(points) for i in (0, 1)))
        sites['metro'][name, f"{'/'.join(lines)} {name} · station centre"].add(centre)

    if metro_only:
        return coords, edges, geo.STRtree(barriers), sites
    for kind in ('school', 'kindergarten', 'pharmacy'):
        for feature in features('pharmacies' if kind == 'pharmacy' else kind + 's'):
            p = feature['properties']
            if kind == 'school' and p['ART_TXT'] != 'Volksschule (öffentlich)':
                continue
            if kind == 'kindergarten' and not any(g in (p['TYP_TXT'] or '') for g in ('Kindergartengruppe', 'Familiengruppe')):
                continue
            district, _, street = p['ADRESSE'].partition('., ')
            if district.isdigit():
                door = match_address(street, str(1000 + int(district)*10))
                if door and door[0] == 'exact':
                    sites[kind][tuple(door[1]), p.get('NAME') or p.get('BEZEICHNUNG') + ' ' + street].add(xy(*door[1]))
    return coords, edges, geo.STRtree(barriers), sites


def attachments(coords, barriers, locations):
    # Map match only the endpoints, never candidate destinations. Reject
    # off-network and obstructed matches instead of bridging a barrier.
    nodes = np.array(list(coords))
    points = np.array(list(coords.values()))
    distance, index = cKDTree(points).query(locations, distance_upper_bound=16)
    valid = np.isfinite(distance)
    ids = np.where(valid)[0]
    links = geo.linestrings(np.stack((np.array(locations)[ids], points[index[ids]]), axis=1))
    crosses, _ = barriers.query(links, predicate='crosses')
    valid[ids[crosses]] = False
    return np.where(valid, nodes[np.minimum(index, len(nodes)-1)], 0)


def journeys(edges, starts, count, step_free):
    """Multi-source Dijkstra. Settle at most count different sites per vertex."""
    queue = [(0, site, node) for node, site in starts]
    heapq.heapify(queue)
    reached = defaultdict(dict)
    while queue:
        seconds, site, node = heapq.heappop(queue)
        if len(reached[node]) == count or site in reached[node]:
            continue
        reached[node][site] = max(1, round(seconds))
        for other, cost, stairs in edges.get(node, ()):
            if not (stairs and step_free) and len(reached[other]) < count and site not in reached[other]:
                heapq.heappush(queue, (seconds + cost, site, other))
    return reached


def build():
    streets = json.loads(gzip.decompress((DATA / 'vienna-addresses.json.gz').read_bytes()))
    homes = sorted({tuple(p) for houses in streets.values() for key, p in houses.items() if key})
    areas, green = area_data(homes)
    coords, edges, barriers, sites = network()
    names, locations = [], [xy(*home) for home in homes]
    offsets = defaultdict(list)
    for kind, entries in sites.items():
        for (_, name), points in entries.items():
            if not any(not isinstance(p, int) or p in coords for p in points):
                continue
            for point in sorted(points, key=str):
                if isinstance(point, int):
                    if point not in coords:
                        continue
                    point = coords[point]
                offsets[kind].append((len(locations), len(names)))
                locations.append(point)
            names.append(name)
    nodes = attachments(coords, barriers, locations)
    rows = [[int(a), int(g)] for a, g in zip(areas, green)]
    for kind in KINDS:
        # A duplicated point and polygon, or two doors snapped to the
        # same access node, must not supply a second supermarket option.
        starts = {}
        for i, site in offsets[kind]:
            if nodes[i]:
                starts.setdefault(int(nodes[i]), site)
        starts = list(starts.items())
        count = 2 if kind in ('school', 'kindergarten', 'supermarket') else 1
        print(kind, len({site for _, site in starts}), 'sites', flush=True)
        assert len(starts) > 5
        step_free = kind in ('playground', 'kindergarten')
        routes = journeys(edges, starts, count, step_free)
        for node, row in zip(nodes, rows):
            row.append(list(routes.get(node, {}).items()))
        del routes
        if step_free:
            # When the stair-free network cannot reach any destination,
            # retain a routed walk but explicitly flag its access as unknown.
            ordinary = journeys(edges, starts, count, False)
            for node, row in zip(nodes, rows):
                if not row[-1]:
                    row[-1] = [(site, seconds, False) for site, seconds in ordinary.get(node, {}).items()]
            del ordinary
    data = dict(date=str(date.today()), names=names, kinds=KINDS,
                entrances={f'{lat:.6f},{lon:.6f}': row for (lat, lon), row in zip(homes, rows)})
    payload = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode()
    (DATA / 'vienna-walks.json.gz').write_bytes(gzip.compress(payload, mtime=0))


def update_metro():
    """Rebuild only the subway journeys, retaining other dated city extracts."""
    path = DATA / 'vienna-walks.json.gz'
    data = json.loads(gzip.decompress(path.read_bytes()))
    coords, edges, barriers, sites = network(metro_only=True)
    homes = [xy(*map(float, key.split(','))) for key in data['entrances']]
    stops = [(label, point) for (_, label), ps in sites['metro'].items() for point in sorted(ps)]
    nodes = attachments(coords, barriers, homes + [p for _, p in stops])
    starts = []
    for node, (name, _) in zip(nodes[len(homes):], stops):
        if not node:
            continue
        if name not in data['names']:
            data['names'].append(name)
        starts.append((int(node), data['names'].index(name)))
    assert len(starts) > 100
    routes = journeys(edges, starts, 1, False)
    for node, row in zip(nodes, data['entrances'].values()):
        row[2] = list(routes.get(node, {}).items())
    data['metroDate'] = str(date.today())
    path.write_bytes(gzip.compress(json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0))


if __name__ == '__main__':
    cache = Path(sys.argv[1])
    cache.mkdir(exist_ok=True, parents=True)
    for name, url in SOURCES.items():
        if '--metro-only' in sys.argv and name != 'Wien.osm.pbf':
            continue
        if not (cache / name).exists():
            response = requests.get(url, timeout=180)
            response.raise_for_status()
            (cache / name).write_bytes(response.content)
    if '--metro-only' in sys.argv:
        update_metro()
    else:
        build()
