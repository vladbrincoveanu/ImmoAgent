import csv
import io
import json
import re
import runpy
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "apollo_partners.py"
main = runpy.run_path(str(SCRIPT))["main"]


def test_apollo_links_preserve_attribution_across_pages_and_languages(tmp_path, capsys):
    first, second = tmp_path / "a.json", tmp_path / "b.json"
    domains = [None, "a@bad.at", "bad.at/path", "=bad.at", "bad..at", "127.0.0.1"]
    rows = [{"domain": "WWW.Example.AT", "name": "=untrusted()", "id": "secret"}]
    rows.extend({"domain": value} for value in domains)
    first.write_text(json.dumps({"organizations": rows}))
    second.write_text(
        '{"organizations":[{"domain":"other.example.at"},{"domain":"example.at."}]}'
    )

    main(["--placement", "guide", str(first), str(second)])
    output = capsys.readouterr().out
    main(["--placement", "guide", str(second), str(first)])
    assert capsys.readouterr().out == output

    partners = list(csv.DictReader(io.StringIO(output)))
    assert [row["domain"] for row in partners] == ["example.at", "other.example.at"]
    assert len({row["utm_source"] for row in partners}) == 2
    for row in partners:
        source = row["utm_source"]
        assert re.fullmatch("apollo_guide_[a-f0-9]{12}", source)
        assert row == {
            "domain": row["domain"],
            "utm_source": source,
            "en": f"https://immo-wien.xyz/?utm_source={source}#compare",
            "de": f"https://immo-wien.xyz/de?utm_source={source}#compare",
        }

    main(["--placement", "x" * 28, str(first)])
    (alternate,) = csv.DictReader(io.StringIO(capsys.readouterr().out))
    assert len(alternate["utm_source"]) == 48
    assert alternate["utm_source"] != partners[0]["utm_source"]


def test_international_domains_match_their_dns_spelling(tmp_path, capsys):
    page = tmp_path / "page.json"
    names = ["WWW.Büro.at", "xn--bro-hoa.at", "straße.at", "strasse.at"]
    page.write_text(json.dumps({"organizations": [{"domain": name} for name in names]}))
    main(["--placement", "guide", str(page)])
    rows = csv.DictReader(io.StringIO(capsys.readouterr().out))
    assert [row["domain"] for row in rows] == [
        "strasse.at",
        "xn--bro-hoa.at",
        "xn--strae-oqa.at",
    ]


@pytest.mark.parametrize("value", ["", "user@example.at", "x" * 29])
def test_bad_public_placement_fails_before_reading_files(value, capsys):
    with pytest.raises(SystemExit):
        main(["--placement", value, "unused.json"])
    result = capsys.readouterr()
    assert not result.out and "for --placement" in result.err


@pytest.mark.parametrize(
    "payload", ["not json", '{"people":[]}', '{"organizations":[null]}']
)
def test_bad_lookup_page_produces_no_partial_output(tmp_path, capsys, payload):
    page, bad = tmp_path / "page.json", tmp_path / "bad.json"
    page.write_text('{"organizations":[{"domain":"example.at"}]}')
    bad.write_text(payload)
    with pytest.raises(SystemExit):
        main(["--placement", "guide", str(page), str(bad)])
    result = capsys.readouterr()
    assert not result.out and "bad.json" in result.err
