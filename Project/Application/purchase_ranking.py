"""Use the dashboard's offline scorer for the location-led Top 5. No delivery here."""
import json
import subprocess
from pathlib import Path

from Application.helpers.vienna_addresses import match_address

DASHBOARD = Path(__file__).resolve().parents[2] / 'dashboard'
VERIFIED_AREAS = json.loads((DASHBOARD / 'data/verified-living-areas.json').read_text(encoding='utf-8'))
FIELDS = """property_id bezirk parent_project_id source source_enum price_total area_m2 rooms property_type
    title description purchase_description special_features available_from
    floor floor_level year_built condition building_condition balcony_terrace free_area_m2 garden lift_present
    availability_status ownership leasehold required_work_eur work_required parking_included
    compulsory_parking_eur sonderumlage_risk unresolved_costs environmental_evidence""".split()


def with_verified_living_area(row):
    """Correct the selected ad for the report. Keep publisher observations intact."""
    for area in VERIFIED_AREAS:
        if row.get('area_m2') == area['weighted_m2'] and (
                row.get('property_id') == area['property_id'] or row.get('url') in area['urls']):
            price = row.get('price_total')
            rate = price / area['living_m2'] if isinstance(price, (int, float)) else None
            return dict(row, area_m2=area['living_m2'], price_per_m2=rate)
    return row


def district_code(value):
    text = str(value or '').strip()
    if text.isdigit() and len(text) <= 2 and 1 <= int(text) <= 23:
        return str(1000 + int(text) * 10)
    return text


def _evidence(row, index):
    home = {key: row[key] for key in FIELDS if row.get(key) is not None}
    home['_id'] = str(row.get('_id', index))
    # Report inputs have already been grouped. No alternate publisher can be selected.
    home.setdefault('property_id', home['_id'])
    home['bezirk'] = district_code(row.get('bezirk'))
    address = row.get('address')
    match = match_address(address, home['bezirk'])
    if match and match[0] == 'exact' and match_address(address, home['bezirk'], row.get('title')) == match:
        home['entrance'] = ','.join(f'{coord:.6f}' for coord in match[1])
    return home


def rank_purchases(rows, preferences, *, evidence_only=False):
    if not rows:
        return
    # Reports are shared. Never import an account's private address corrections.
    preferences = {key: preferences.get(key, {}) for key in ('districts', 'graetzl')}
    payload = dict(market=[_evidence(row, i) for i, row in enumerate(rows)], preferences=preferences)
    result = subprocess.run(
        ['node', 'scripts/score-purchases.cjs'], cwd=DASHBOARD, timeout=180, check=True,
        input=json.dumps(payload, default=str, allow_nan=False), text=True, stdout=subprocess.PIPE,
    )
    for row, line in zip(rows, result.stdout.splitlines(), strict=True):
        ranking = json.loads(line)
        if evidence_only:
            row['location_evidence'] = {key: ranking[key] for key in ('verification', 'surroundings', 'access')}
        else:
            row.update(score=ranking['score'], ranking=ranking)
