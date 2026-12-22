"""Rebuild the railway stations around Vienna with uv run scripts/build_umland_stations.py.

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


def main():
    response = requests.get('https://overpass-api.de/api/interpreter', params={'data': QUERY},
                            headers={'User-Agent': 'Immo-Wien data import'}, timeout=90)
    response.raise_for_status()
    rows = stations(response.json()['elements'])
    if len(rows) < 200:
        raise ValueError(f'Only {len(rows)} stations, the export looks truncated')
    TARGET.write_text(json.dumps({'date': date.today().isoformat(), 'stations': rows},
                                 ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'{len(rows)} stations')


if __name__ == '__main__':
    main()
