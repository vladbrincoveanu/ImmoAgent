"""Refresh the Location map with uv run scripts/build_vienna_life.py.

Datenquelle: Stadt Wien – data.wien.gv.at (CC BY 4.0).
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["requests>=2.32"]
# ///
import json
from datetime import date

from build_vienna_neighbourhoods import TARGET, fetch, places

# Station codes and annual means (µg/m³) from Stadt Wien, Luftgütebericht 2025,
# tables 23 (NO2), 20 (PM2.5) and 18 (PM10). See dashboard/data/README.md.
# Omit invalid annual readings. Stadlau PM10 has reduced coverage.
AIR_2025 = {
    "STEF": (15, None, None),
    "TAB": (21, 11, 16),
    "AKC": (16, 10, 14),
    "BELG": (19, 9, 14),
    "KE": (16, 10, 16),
    "A23": (23, 10, 15),
    "GAUD": (18, 10, 15),
    "MBA": (25, None, None),
    "KEND": (15, 9, 15),
    "SCHA": (10, 9, 13),
    "ZA": (12, None, None),
    "FLO": (18, 10, 15),
    "LOB": (9, 9, 14),
    "STAD": (17, 10, 16),
    "LIES": (14, 9, 13),
}

LAYERS = {
    "secondary": ("SCHULEOGD", "NAME", 150),
    "university": ("UNIVERSITAETOGD", "NAME", 140),
    "library": ("BUECHEREIOGD", "NAME", 30),
    "pool": ("SCHWIMMBADOGD", "NAME", 40),
    "gp": ("ARZTOGD", "ADRESSE", 1400),
    "taxi": ("TAXIOGD", "ADRESSE", 300),
}


def features(kind, layer):
    for feature in fetch(layer):
        props = feature["properties"]
        if kind == "secondary" and props["ART_TXT"] not in (
            "Mittelschule (öffentlich)", "Allgemeinbildende höhere Schule (öffentlich)"
        ):
            continue
        if kind == "gp":
            if props["FACH"] not in ("Allgemeinmedizin", "Allgemein- und Familienmedizin"):
                continue
            props["ADRESSE"] = props["ADRESSE"].split("., ")[-1].split("/")[0]
        if kind == "taxi":
            # Use a representative point along the marked taxi rank.
            line = feature["geometry"]
            if line["type"] != "LineString":
                raise ValueError("Unexpected taxi rank geometry")
            vertices = line["coordinates"]
            middle = len(vertices) // 2
            start, end = vertices[middle], vertices[len(vertices) - 1 - middle]
            feature["geometry"] = {"type": "Point", "coordinates": [(a + b) / 2 for a, b in zip(start, end)]}
            if props["ZEITRAUM"]:
                props["ADRESSE"] += " · " + props["ZEITRAUM"]
        yield feature


def stations():
    result = []
    for feature in fetch("LUFTGUETENETZOGD"):
        props = feature["properties"]
        code = props["NAME_KURZ"]
        if code in AIR_2025:
            lat, lon, name = places("air", [feature], "NAME")[0]
            no2, pm25, pm10 = AIR_2025[code]
            result.append(dict(lat=lat, lon=lon, name=name, no2=no2, pm25=pm25, pm10=pm10))
    if len(result) != len(AIR_2025):
        raise ValueError("Incomplete station export")
    return sorted(result, key=lambda row: row["name"])


if __name__ == "__main__":
    data = {"date": date.today().isoformat(), "air": stations()}
    for kind, (layer, field, minimum) in LAYERS.items():
        rows = places(kind, features(kind, layer), field)
        if len(rows) < minimum:
            raise ValueError(f"Incomplete {kind} export ({len(rows)} points)")
        data[kind] = rows
        print(kind, len(rows))
    TARGET.with_name("vienna-life.json").write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
