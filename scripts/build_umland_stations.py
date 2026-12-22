"""Rebuild the railway stations around Vienna, and their direct lines to Praterstern, with uv run scripts/build_umland_stations.py.

© OpenStreetMap contributors (ODbL).
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
import json
from datetime import date
from pathlib import Path

import requests

TARGET = Path(__file__).resolve().parents[1] / 'dashboard/data/umland-stations.json'
QUERY = '[out:json][timeout:40];node["railway"~"^(station|halt)$"](47.75,15.7,48.67,17.05);out;'
# Praterstern is a stop on every line that can take you to the Prater without a change.
ROUTES = '[out:json][timeout:60];rel[route=train][ref~"^(S|REX)[0-9]"](48.215,16.388,48.222,16.396);out body;node(r);out;'
# ÖBB closed the line between Praterstern and Hauptbahnhof until the end of October 2027 and diverts REX1.
# Only trains from the north reach Praterstern. Then count both directions and S7, and drop DIVERTED.
# https://www.oebb.at/de/fahrplan/baustelleninformation/bauarbeiten-stammstrecke
DIVERTED = {'REX1'}
OPERATORS = ('ÖBB', 'GySEV', 'NSB')
# A museum railway and the car loading ramp have no regular passenger trains.
EXCLUDED = {'Stetten Fossilienwelt', 'Wien Hauptbahnhof Autoreisezug'}


def stations(elements):
    found = set()
    for node in elements:
        tags = node['tags']
        name = ' '.join(tags.get('name', '').split())
        operator = tags.get('operator', '')
        if (not name or name in EXCLUDED or tags.get('railway:preserved') == 'yes'
                or tags.get('station') in ('subway', 'light_rail', 'miniature')):
            continue
        if operator.startswith(OPERATORS) or (not operator and tags.get('public_transport') == 'station'):
            found.add((round(node['lat'], 5), round(node['lon'], 5), name))
    return sorted(found)


def praterstern_lines(elements, names):
    """The lines that run from each station to Praterstern through Floridsdorf, without a change."""
    stops = {e['id']: ' '.join(e.get('tags', {}).get('name', '').split()) for e in elements if e['type'] == 'node'}
    lines = {}
    for route in elements:
        if route['type'] != 'relation' or route['tags']['ref'] in DIVERTED:
            continue
        calls = [stops[m['ref']] for m in route['members'] if m['type'] == 'node']
        if 'Wien Praterstern' not in calls:
            continue
        inbound = calls[:calls.index('Wien Praterstern')]
        if 'Wien Floridsdorf' in inbound:
            for name in inbound:
                if name in names:
                    lines.setdefault(name, set()).add(route['tags']['ref'])
    return {name: sorted(refs, key=lambda ref: (ref.startswith('REX'), ref)) for name, refs in sorted(lines.items())}


def overpass(query):
    response = requests.get('https://overpass-api.de/api/interpreter', params={'data': query},
                            headers={'User-Agent': 'station data import'}, timeout=90)
    response.raise_for_status()
    return response.json()['elements']


def main():
    rows = stations(overpass(QUERY))
    if len(rows) < 200:
        raise ValueError(f'Only {len(rows)} stations, the export looks truncated')
    lines = praterstern_lines(overpass(ROUTES), {name for _, _, name in rows})
    if {ref for refs in lines.values() for ref in refs} != {'S1', 'S2', 'S3', 'S4', 'REX2', 'REX3'}:
        raise ValueError(f'Unexpected lines to Praterstern: {lines}')
    TARGET.write_text(json.dumps({'date': date.today().isoformat(), 'stations': rows, 'praterstern': lines},
                                 ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'{len(rows)} stations, {len(lines)} with a direct train to Praterstern')


if __name__ == '__main__':
    main()
