"""Rebuild the offline index with 'uv run scripts/build_vienna_addresses.py'.

Datenquelle: Stadt Wien – data.wien.gv.at, Adressen Standorte Wien, CC BY 4.0
https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj==3.7.2", "requests>=2.32"]
# ///
import csv
import gzip
import io
import json
import re
from collections import defaultdict
from pathlib import Path
from statistics import median

import requests
from pyproj import Transformer

TARGET = Path(__file__).resolve().parents[1] / "dashboard/data/vienna-addresses.json.gz"


def fetch(district):
    # The city limits WFS responses to 150,000 rows. Fetch each district separately.
    response = requests.get("https://data.wien.gv.at/daten/geo", params={
        "service": "WFS", "request": "GetFeature", "version": "1.1.0", "typeName": "ogdwien:ADRESSENOGD",
        "outputFormat": "csv", "propertyName": "NAME_STR,NAME_ONR,PLZ,ZUG_X,ZUG_Y,GEB_STATUS,ABLAUFDATUM",
        "CQL_FILTER": f"GEB_BEZIRK='{district:02}'",
    }, timeout=90)
    response.raise_for_status()
    return response.content.decode("utf-8-sig")


def build(load=fetch):
    # Access points (ZUG) identify the property entrance, even for complexes
    # with multiple building points (SHAPE). Austria GK East -> WGS84.
    transform = Transformer.from_crs(31256, 4326, always_xy=True)
    streets = defaultdict(lambda: defaultdict(set))
    codes = {str(1000 + n * 10) for n in range(1, 24)}
    for district in range(1, 24):
        rows = list(csv.DictReader(io.StringIO(load(district))))
        if not 1000 < len(rows) < 150000:
            raise ValueError(f"Incomplete WFS response for district {district}")
        for row in rows:
            # Existing and under-construction buildings, excluding planned or expired entries.
            if row["GEB_STATUS"] not in ("d", "i") or row["ABLAUFDATUM"] or row["PLZ"] not in codes:
                continue
            street = re.sub(r"[\s.\-]", "", row["NAME_STR"].casefold())
            number = row["NAME_ONR"].strip().lower()
            if not street or not number or not row["ZUG_X"] or not row["ZUG_Y"]:
                continue
            lon, lat = transform.transform(float(row["ZUG_X"]), float(row["ZUG_Y"]))
            if 48.11 < lat < 48.33 and 16.17 < lon < 16.59:
                streets[row["PLZ"] + street][number].add((round(lat, 6), round(lon, 6)))

    index = {}
    for street, houses in streets.items():
        # No guessing which entrance when a number maps to distinct points.
        entries = {number: next(iter(points)) for number, points in houses.items() if len(points) == 1}
        points = set().union(*houses.values())
        entries[""] = [round(median(axis), 4) for axis in zip(*points)]
        index[street] = entries
    if {key[:4] for key in index} != codes:
        raise ValueError("Missing postcode")
    payload = json.dumps(index, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    TARGET.write_bytes(gzip.compress(payload, mtime=0))
    print(f"{len(index)} streets by postcode, {sum(len(s) - 1 for s in index.values())} entrances")


if __name__ == "__main__":
    build()
