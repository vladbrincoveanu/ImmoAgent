"""Refresh the standalone Location search with uv run scripts/build_vienna_search.py.

Datenquelle: Stadt Wien – data.wien.gv.at, Adressen Standorte Wien, CC BY 4.0
"""
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyproj==3.7.2", "requests>=2.32"]
# ///
import gzip
import json
from collections import defaultdict
from statistics import median

from build_vienna_addresses import TARGET, fetch, sites


def build(load=fetch):
    # Keep search-only additions separate from the verified listing pins.
    base = json.loads(gzip.decompress(TARGET.read_bytes()))
    names = {}
    missing = defaultdict(lambda: defaultdict(set))
    for code, street, name, number, point in sites(load, numbered_only=False):
        if not (code.isdigit() and len(code) == 4 and 101 <= int(code[:3]) <= 123):
            continue
        key = code + street
        names[key] = name
        if key not in base:
            missing[key][""].add(point)
        if number and number not in base.get(key, {}):
            missing[key][number].add(point)

    if not base.keys() <= names.keys():
        raise ValueError("Missing street labels. Check the export and refresh the address index first.")
    extra = {}
    for key, houses in missing.items():
        # A site with multiple distinct points has no single verified entrance.
        entries = {n: next(iter(points)) for n, points in houses.items() if n and len(points) == 1}
        if "" in houses:
            entries[""] = [round(median(axis), 4) for axis in zip(*houses[""])]
        if entries:
            extra[key] = entries

    data = json.dumps(dict(names=names, extra=extra), ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    TARGET.with_name("vienna-search.json.gz").write_bytes(gzip.compress(data.encode(), mtime=0))
    print(f"{len(names)} streets by postcode, {len(names) - len(base)} additional streets")


if __name__ == "__main__":
    build()
