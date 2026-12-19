"""Small synthetic samples of the two historical scraper log formats."""

import json
from pathlib import Path
import runpy
from zipfile import ZipFile

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "recover_actions_listings.py"
recover = runpy.run_path(str(SCRIPT))["recover"]


URL = "https://www.dibeo.at/expose/1234"
MATCH = [
    f"🔍 Scraping listing 1/25: {URL}",
    "📊 Score: 0.0/100",
    "🔍 Scraping listing (depth 0): https://immobilien.derstandard.at/detail/987",
    "✅ MATCHES CRITERIA: Flat",
    "   💰 Price: €210,000",
    "   📐 Area: 55.5m²",
    "   🏠 Rooms: 2.0",
    "   📍 District: 1200",
]
SUMMARY = [
    "📊 Calculated ratings for Flat: Growth=3, Renovation=2, Balcony=True, Floor=1",
    "📊 Listing score (25.5): Flat",
    "🏠 [immo_kurier] 1200 (Brigittenau) - €210,000",
    "   📍 Example 12",
    "   📐 55.5m² - €3,784/m²",
    "📸 Image download failed",
    "   🏗️  Built: 2005",
    f"   🔗 {URL}?tracking=discard",
]


def run(tmp_path, lines, extra=None):
    def log(lines):
        return "".join(f"2026-10-01T10:00:00.1234567Z {s}\n" for s in lines)

    with ZipFile(tmp_path / "123.zip", "w") as archive:
        archive.writestr("0_scrape.txt", log(lines))
        archive.writestr("scrape/3_Run.txt", log(lines))
        archive.writestr("1_test.txt", log(lines))
        if extra:
            archive.writestr("2_scrape.txt", log(extra))
    out = tmp_path / "out.jsonl"
    recover(tmp_path, out)
    return [json.loads(s) for s in out.read_text().splitlines()]


def test_folds_repeated_prints_only_with_matching_evidence(tmp_path):
    [row] = run(tmp_path, MATCH + SUMMARY)
    assert row["url"] == URL
    assert row["price_eur"] == 210000 and row["rooms"] == 2
    assert row["address"] == "Example 12" and row["area_m2"] == 55.5
    assert row["title"] == "Flat" and row["built"] == 2005
    assert row["run_id"] == "123" and row["job"] == "0_scrape.txt"
    assert row["line"] == 11 and row["match_line"] == 4
    assert row["logged_at"] == "2026-10-01T10:00:00.1234567Z"
    with pytest.raises(FileExistsError):
        recover(tmp_path, tmp_path / "out.jsonl")


def test_recovers_match_without_summary_despite_other_portal(tmp_path):
    [row] = run(tmp_path, MATCH + MATCH[3:])
    assert row["url"] == URL and row["district"] == "1200"
    assert row["evidence"] == "match" and row["url_line"] == 1


def test_no_cross_job_or_ambiguous_match(tmp_path):
    der = MATCH[:4] + ["📊 Score: 14.0/100 - below threshold"] + MATCH[4:]
    assert run(tmp_path, der + MATCH[:5], MATCH[5:] + MATCH[3:]) == []


def test_derstandard_details_pending_before_dibeo_score(tmp_path):
    der = ["✅ MATCHES CRITERIA: Other", "📊 Score: 14.0/100 - below threshold"]
    details = ["💰 Price: €350,000", *MATCH[5:]]
    overlap = MATCH[:1] + der + MATCH[1:4] + details + MATCH[4:]
    [row] = run(tmp_path, overlap + MATCH)
    assert row["price_eur"] == 210000 and row["url_line"] == len(overlap) + 1


def test_truncated_summary_search_page_and_wrong_host_are_unlinked(tmp_path):
    rows = run(
        tmp_path,
        SUMMARY[:-1]
        + [
            "🏠 [willhaben] None (Unknown) - N/A",
            "📐 Nonem² - N/A/m²",
            "🔗 https://www.willhaben.at/iad/immobilien/eigentumswohnung/?alertId=secret",
        ]
        + SUMMARY[2:-1]
        + ["🔗 https://www.dibeo.at.example.org/expose/1234"],
    )
    assert len(rows) == 2 and all(r["url"] is None for r in rows)
    assert rows[0]["price_eur"] is None and rows[0]["area_m2"] is None
    assert not any(r.get("title") for r in rows)
    assert "secret" not in str(rows)


def test_preserves_distinct_asks_and_strips_tracking(tmp_path):
    rows = run(tmp_path, MATCH + [s.replace("210,000", "209,000") for s in MATCH])
    assert [r["price_eur"] for r in rows] == [210000, 209000]


def test_long_parallel_output_cannot_replace_title_or_price(tmp_path):
    interrupt = (
        "✅ MATCHES CRITERIA: https://www.willhaben.at/iad/immobilien/d/flat-321"
    )
    [row] = run(tmp_path, MATCH[:6] + [interrupt] * 48 + MATCH[6:])
    assert row["title"] == "Flat" and row["price_eur"] == 210000


def test_repeated_scrapes_each_pair_with_one_summary(tmp_path):
    rows = run(tmp_path, MATCH * 2 + SUMMARY * 2)
    assert len(rows) == 2 and [r["match_line"] for r in rows] == [4, 12]


def test_coop_keeps_only_the_object_key_and_missing_price(tmp_path):
    [row] = run(
        tmp_path,
        [
            "🏠 [genossenschaft] 1100 (Favoriten) - N/A",
            "📐 65.0m² - N/A/m²",
            "🔗 https://www.gesiba.at/immobilien/haus/?objektnummer=123&token=discard",
        ],
    )
    assert row["url"] == "https://www.gesiba.at/immobilien/haus/?objektnummer=123"
    assert row["price_eur"] is None


def test_bad_archive_cannot_publish_partial_output(tmp_path):
    from zipfile import BadZipFile

    (tmp_path / "999.zip").write_bytes(b"gone")
    with pytest.raises(BadZipFile):
        run(tmp_path, SUMMARY)
    assert {p.name for p in tmp_path.iterdir()} == {"123.zip", "999.zip"}


def test_references_are_opt_in_and_skip_searches_and_failed_requests(tmp_path):
    url = "https://www.willhaben.at/iad/immobilien/d/wohnung-123/"
    rows = run(
        tmp_path,
        [
            f"2026-10-01 10:00:00,123 - INFO - ✅ MATCHES CRITERIA: {url}?alertId=secret",
            f"💾 Saved to MongoDB: {url}",
            f"❌ Failed to scrape: {url}",
            "✅ MATCHES CRITERIA: https://www.willhaben.at/iad/searchagent/alert?alertId=secret",
        ],
    )
    assert not rows
    out = tmp_path / "references.jsonl"
    recover(tmp_path, out, references_only=True)
    records = [json.loads(s) for s in out.read_text().splitlines()]
    assert [r["evidence"] for r in records] == ["matched", "saved"]
    assert all(r["url"] == url and "price_eur" not in r for r in records)


def test_overlapping_titles_cannot_claim_the_same_fields(tmp_path):
    assert run(tmp_path, MATCH[:4] + ["✅ MATCHES CRITERIA: Other"] + MATCH[4:]) == []


def test_attempt_suffix_does_not_change_github_run_id(tmp_path):
    run(tmp_path, SUMMARY)
    (tmp_path / "123.zip").rename(tmp_path / "123-2.zip")
    out = tmp_path / "attempt.jsonl"
    recover(tmp_path, out)
    record = json.loads(out.read_text())
    assert record["run_id"] == "123" and record["attempt"] == 2
