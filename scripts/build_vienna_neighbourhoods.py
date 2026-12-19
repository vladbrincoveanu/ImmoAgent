"""Rebuild nearby places with uv run scripts/build_vienna_neighbourhoods.py.

Datenquelle: Stadt Wien – data.wien.gv.at (CC BY 4.0).
Supermarkets: © OpenStreetMap contributors (ODbL), kept in a separate public file.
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
MARKETS = TARGET.parents[1] / "public/vienna-supermarkets.json"
BASE = "https://data.wien.gv.at/daten/geo"
# Feature layer, display name field and a floor to catch truncated exports.
LAYERS = {
    "park": ("PARKINFOOGD", "ANL_NAME", 900),
    "pharmacy": ("APOTHEKEOGD", "BEZEICHNUNG", 300),
    "primary_school": ("SCHULEOGD", "NAME", 200),
    "playground": ("SPIELPLATZPUNKTOGD", "ANL_NAME", 500),
    "kindergarten": ("KINDERGARTENOGD", "ADRESSE", 900),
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
        # This layer also contains childminders, nurseries and after-school care.
        if kind == "kindergarten" and not any(
            group in (props["TYP_TXT"] or "") for group in ("Kindergartengruppe", "Familiengruppe")
        ):
            continue
        if kind == "playground" and not {"Spielplatz", "Kleinkinderspielplatz"}.intersection(
            (props["TYP_DETAIL"] or "").split(", ")
        ):
            continue
        geometry = feature["geometry"]
        lon, lat = geometry["coordinates"]
        name = props[field].strip()
        if kind == "kindergarten":
            name = name.split("., ")[-1]  # Street and number distinguish generic "Kindergarten" names.
        if geometry["type"] != "Point" or not name or not (48 < lat < 48.4 and 16 < lon < 16.8):
            raise ValueError(f"Invalid {kind} point")
        points.add((round(lat, 6), round(lon, 6), name))
    return sorted(points)


def supermarkets():
    response = requests.get("https://overpass-api.de/api/interpreter", params={
        "data": '[out:json][timeout:40];area["ISO3166-2"="AT-9"]["boundary"="administrative"]->.wien;'
                'nwr["shop"="supermarket"](area.wien);out center;',
    }, headers={"User-Agent": "Immo-Wien data import (https://github.com/vladbrincoveanu/ImmoAgent)"}, timeout=90)
    response.raise_for_status()
    data = response.json()
    points = set()
    for shop in data["elements"]:
        tags = shop["tags"]
        name = (tags.get("name") or tags.get("brand") or "").strip()
        if not name or tags.get("access") in ("private", "no"):
            continue
        point = shop.get("center", shop)
        lat, lon = point["lat"], point["lon"]
        if not (48 < lat < 48.4 and 16 < lon < 16.8):
            raise ValueError("Invalid supermarket point")
        points.add((round(lat, 6), round(lon, 6), name))
    if "remark" in data or len(points) < 900:
        raise ValueError("Incomplete supermarket export")
    return {"date": data["osm3s"]["timestamp_osm_base"][:10],
            "source": "© OpenStreetMap contributors · ODbL · https://www.openstreetmap.org/copyright",
            "supermarket": sorted(points)}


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
    markets = supermarkets()
    for path, snapshot in [(TARGET, data), (MARKETS, markets)]:
        path.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(data["date"], {kind: len(data[kind]) for kind in LAYERS})
    print(markets["date"], len(markets["supermarket"]), "supermarkets")
