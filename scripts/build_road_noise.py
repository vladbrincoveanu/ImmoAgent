"""Build Vienna entrance ranges from the 2022 road traffic Lnight polygons.

Datenquelle: https://www.laerminfo.at/ (CC BY 4.0, adapted).
Usage and coverage in dashboard/data/README.md.
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pyproj==3.7.2", "requests", "shapely>=2.1"]
# ///
import gzip
import json
import sys
from pathlib import Path

import numpy as np
import requests
import shapely
from pyproj import Transformer
from shapely.geometry import shape

DATA = Path(__file__).resolve().parents[1] / "dashboard/data"
LAYER = "https://gis.lfrz.gv.at/api/geodata/i000804/ogc/features/v1/collections/i000804:laerm_2022_strasse_lnight/items"
# Lower bounds of 5 dB bands. The highest zone has no finite upper limit.
BANDS = {"Lnight4549": 45, "Lnight5054": 50, "Lnight5559": 55, "Lnight6064": 60,
         "Lnight6569": 65, "LnightGreaterThan70": None}


def zones(cache):
    cache.mkdir(parents=True, exist_ok=True)
    total = None
    seen = set()
    while total is None or len(seen) < total:
        path = cache / f"{len(seen)}.json"
        if path.exists():
            page = json.loads(path.read_bytes())
        else:
            response = requests.get(LAYER, params={
                "bbox": "16.18,48.11,16.58,48.33", "startIndex": len(seen), "limit": 100,
                "crs": "http://www.opengis.net/def/crs/EPSG/0/31256", "f": "application/geo+json",
            }, timeout=90)
            response.raise_for_status()
            page = response.json()
            path.write_bytes(response.content)
        if total is None:
            total = page["numberMatched"]
        if (not page["features"] or total != page["numberMatched"]
                or page["crs"]["properties"]["name"] != "urn:ogc:def:crs:EPSG::31256"):
            raise ValueError(f"Incomplete or inconsistent map page {path}")
        for feature in page["features"]:
            props = feature["properties"]
            if (feature["id"] in seen or not feature["id"].startswith("laerm_2022_strasse_lnight.")
                    or props["source"] != "majorRoadsIncludingAgglomeration"):
                raise ValueError(f"Unexpected road zone in {path}")
            seen.add(feature["id"])
            yield BANDS[props["category"]], shape(feature["geometry"])
    if len(seen) != total:
        raise ValueError("Unexpected number of road zones")


def ranges(homes, cache):
    bands, polygons = zip(*zones(cache))
    lower = np.asarray(bands, dtype=float)
    polygons = np.asarray(polygons)
    invalid = ~shapely.is_valid(polygons)
    polygons[invalid] = shapely.make_valid(polygons[invalid])
    shapely.prepare(polygons)
    tree = shapely.STRtree(polygons)
    lat, lon = zip(*homes)
    xy = np.column_stack(Transformer.from_crs(4326, 31256, always_xy=True).transform(lon, lat))

    # Visit the entrance first, then sample every 5 m in a 20 m radius.
    # Drop a home as soon as any point lacks one unambiguous bounded band.
    offsets = [(x, y) for x in range(-20, 21, 5) for y in range(-20, 21, 5) if x*x + y*y <= 20**2]
    active = np.arange(len(homes))
    low, high = np.full(len(homes), np.inf), np.full(len(homes), -np.inf)
    for offset in sorted(offsets, key=lambda p: p[0]**2 + p[1]**2):
        points = shapely.points(xy[active] + offset)
        point, zone = tree.query(points)
        hit = shapely.intersects(polygons[zone], points[point])
        point, zone = point[hit], zone[hit]
        unique = np.bincount(point, minlength=len(points)) == 1
        keep = unique[point] & np.isfinite(lower[zone])
        active = active[point[keep]]
        band = lower[zone[keep]]
        low[active] = np.minimum(low[active], band)
        high[active] = np.maximum(high[active], band + 4)
    return {f"{homes[i][0]:.6f},{homes[i][1]:.6f}": [int(low[i]), int(high[i])] for i in sorted(active)}


if __name__ == "__main__":
    with gzip.open(DATA / "vienna-addresses.json.gz") as source:
        homes = sorted({tuple(p) for street in json.load(source).values() for n, p in street.items() if n})
    result = ranges(homes, Path(sys.argv[1]))
    if not result:
        raise ValueError("No complete noise ranges")
    (DATA / "vienna-road-night.json").write_text(json.dumps(result, separators=(",", ":")) + "\n")
    print(f"Built {len(result)} ranges for {len(homes)} distinct entrances")
