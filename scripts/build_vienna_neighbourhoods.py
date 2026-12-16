"""Rebuild nearby places with uv run scripts/build_vienna_neighbourhoods.py.

Datenquelle: Stadt Wien – data.wien.gv.at (CC BY 4.0).
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
import json
from datetime import date
from pathlib import Path

import requests

TARGET = Path(__file__).resolve().parents[1] / "dashboard/data/vienna-places.json"
BASE = "https://data.wien.gv.at/daten/geo"
# Feature layer, display name field and a floor to catch truncated exports.
LAYERS = {
    "park": ("PARKINFOOGD", "ANL_NAME", 900),
    "pharmacy": ("APOTHEKEOGD", "BEZEICHNUNG", 300),
    "primary_school": ("SCHULEOGD", "NAME", 200),
    "playground": ("SPIELPLATZPUNKTOGD", "ANL_NAME", 500),
}


def fetch(layer):
    response = requests.get(BASE, params={
        "service": "WFS", "request": "GetFeature", "version": "1.1.0",
        "typeName": f"ogdwien:{layer}", "srsName": "EPSG:4326", "outputFormat": "json",
    }, timeout=45)
    response.raise_for_status()
    return response.json()["features"]


def places(kind, features, field):
    points = set()
    for feature in features:
        props = feature["properties"]
        if kind == "primary_school" and props["ART_TXT"] != "Volksschule (öffentlich)":
            continue
        if kind == "playground" and not {"Spielplatz", "Kleinkinderspielplatz"}.intersection(
            (props["TYP_DETAIL"] or "").split(", ")
        ):
            continue
        geometry = feature["geometry"]
        lon, lat = geometry["coordinates"]
        name = props[field].strip()
        if geometry["type"] != "Point" or not name or not (48 < lat < 48.4 and 16 < lon < 16.8):
            raise ValueError(f"Invalid {kind} point")
        points.add((round(lat, 6), round(lon, 6), name))
    return sorted(points)


def build():
    snapshot = {"date": date.today().isoformat()}
    for kind, (layer, field, minimum) in LAYERS.items():
        rows = places(kind, fetch(layer), field)
        if len(rows) < minimum:
            raise ValueError(f"Incomplete {kind} export ({len(rows)} points)")
        snapshot[kind] = rows
    return snapshot


if __name__ == "__main__":
    data = build()
    TARGET.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(data["date"], {kind: len(data[kind]) for kind in LAYERS})
