"""Rebuild the offline platform index with uv run scripts/build_vienna_transit.py.

Wiener Linien, Open Government Data, CC BY 4.0
https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
import csv
import io
import json
from collections import defaultdict
from datetime import datetime
from pathlib import Path

import requests

TARGET = Path(__file__).resolve().parents[1] / "dashboard/data/vienna-transit.json"
BASE = "https://www.wienerlinien.at/ogd_realtime/doku/ogd/wienerlinien-ogd-"
MODES = {"ptBusCity": "bus", "ptMetro": "metro", "ptTram": "tram"}


def fetch(name):
    response = requests.get(f"{BASE}{name}.csv", timeout=45)
    response.raise_for_status()
    return csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"), newline=""), delimiter=";")


def build(load=fetch):
    version = next(load("version"))["VersionDate"]
    lines = {row["LineID"]: (MODES[row["MeansOfTransport"]], row["LineText"].strip())
             for row in load("linien") if row["MeansOfTransport"] in MODES}
    stations = {row["DIVA"]: row["PlatformText"].strip() for row in load("haltestellen")}
    stops = {}
    for row in load("haltepunkte"):
        name = stations.get(row["DIVA"])
        # The route file includes garage movements and layovers as well as stops.
        if not name or not row["Municipality"] or row["StopText"].startswith("Abstellplatz"):
            continue
        lat, lon = float(row["Latitude"]), float(row["Longitude"])
        if 48 < lat < 48.4 and 16 < lon < 16.8:
            stops[row["StopID"]] = (round(lat, 6), round(lon, 6), name)

    routes = {mode: defaultdict(set) for mode in MODES.values()}
    for row in load("fahrwegverlaeufe"):
        stop = stops.get(row["StopID"])
        line = lines.get(row["LineID"])
        if stop and line:
            mode, number = line
            routes[mode][stop].add(number)

    if next(load("version"))["VersionDate"] != version:
        raise ValueError("Transit feed changed while downloading. Rebuild with one version.")
    data = {"date": datetime.fromisoformat(version).date().isoformat()}
    for mode, minimum in (("bus", 2000), ("metro", 150), ("tram", 750)):
        if len(routes[mode]) < minimum:
            raise ValueError(f"Incomplete {mode} stop data")
        data[mode] = [[*point, ", ".join(sorted(numbers))] for point, numbers in sorted(routes[mode].items())]
    return data


if __name__ == "__main__":
    snapshot = build()
    TARGET.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(snapshot["date"], {mode: len(snapshot[mode]) for mode in MODES.values()})
