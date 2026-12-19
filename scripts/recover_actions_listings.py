"""Recover listing evidence from local GitHub Actions ZIPs, without database access."""

import argparse
from collections import defaultdict, deque
from contextlib import contextmanager
from io import TextIOWrapper
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from typing import NamedTuple
from urllib.parse import parse_qs, urlencode, urlsplit
from zipfile import ZipFile


STAMP = re.compile(
    r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) "
    r"(?:\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d+ - (?:INFO|WARNING|ERROR) - )?"
)
HEADER = re.compile(r"🏠 \[(\w+)\] (\d*|None) \(.*?\) - (N/A|€\d+(?:,\d{3})*)$")
PORTALS = {
    "www.dibeo.at": ("immo_kurier", r"/expose/[^\s]+"),
    "immobilien.derstandard.at": ("derstandard", r"/detail/\d+/?"),
    "www.willhaben.at": ("willhaben", r"/iad/immobilien/d/[^\s]+-\d+/?"),
}
COOPS = {
    "mygewo.at",
    "www.oevw.at",
    "familienwohnbau.at",
    "www.oesw.at",
    "www.wohnen.at",
    "www.gesiba.at",
    "www.lebenswert-wohnen.at",
    "www.arwag.at",
    "www.heimbau.at",
    "www.siedlungsunion.at",
}


class Line(NamedTuple):
    number: int
    time: str
    text: str


def messages(stream):
    for number, line in enumerate(stream, 1):
        if stamp := STAMP.match(line):
            yield Line(number, stamp[1], line[stamp.end() :].strip())


def listing_url(raw, source):
    """Exclude search results and discard tracking, credentials and alert parameters."""
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    if parts.scheme != "https" or not parts.path or any(c.isspace() for c in raw):
        return None
    host = parts.netloc
    query = ""
    if source == "genossenschaft" and host in COOPS:
        key = {
            "www.oesw.at": "tx_mhimmo_pi1[erpId]",
            "www.gesiba.at": "objektnummer",
        }.get(host)
        if key:
            values = parse_qs(parts.query).get(key, [])
            if len(values) != 1 or not re.fullmatch(r"[a-fA-F0-9-]+", values[0]):
                return None
            query = "?" + urlencode({key: values[0]})
    elif (
        host not in PORTALS
        or PORTALS[host][0] != source
        or not re.fullmatch(PORTALS[host][1], parts.path)
    ):
        return None
    return f"https://{host}{parts.path}{query}"


def number(text):
    if text in ("N/A", "None", ""):
        return None
    return float(text.removeprefix("€").replace(",", ""))


def summaries(lines):
    # The historical main.py printed ratings, scores and summaries in three
    # passes over all_listings. Only borrow titles if both title lists agree.
    ratings, scores, rows = [], [], []
    headers = 0
    row = None
    for line in lines:
        text = line.text
        if text.startswith("📊 Calculated ratings for "):
            title = text.removeprefix("📊 Calculated ratings for ").rsplit(
                ": Growth=", 1
            )[0]
            ratings.append((line.number, title))
        elif text.startswith("📊 Listing score ("):
            scores.append(text.partition("): ")[2])
        elif text.startswith("🏠 ["):
            headers += 1
            row = None
            if header := HEADER.fullmatch(text):
                source, district, price = header.groups()
                row = dict(
                    evidence="summary",
                    source=source,
                    price_eur=number(price),
                    district=None if district in ("", "None") else district,
                    line=line.number,
                    logged_at=line.time,
                )
        elif row is not None:
            if area := re.fullmatch(
                r"📐 (None|\d+(?:\.\d+)?)m² - (N/A|€\d+(?:,\d{3})*)/m²", text
            ):
                row.update(area_m2=number(area[1]), eur_m2=number(area[2]))
            elif text.startswith("📍 ") and not text.startswith("📍 District:"):
                row["address"] = text[2:] if text[2:] not in ("None", "N/A") else None
            elif walk := re.fullmatch(r"(🚇 U-Bahn|🏫 School): (\d+) min", text):
                row["metro_minutes" if walk[1] == "🚇 U-Bahn" else "school_minutes"] = (
                    int(walk[2])
                )
            elif built := re.fullmatch(r"🏗️\s+Built: (\d{4})", text):
                row["built"] = int(built[1])
            elif energy := re.fullmatch(r"⚡ Energy: ([A-G]\+{0,2})", text):
                row["energy"] = energy[1]
            elif condition := re.fullmatch(r"🛠️\s+Condition: ([\w -]{1,60})", text):
                if condition[1] != "None":
                    row["condition"] = condition[1]
            elif text.startswith("🔗 "):
                if "area_m2" in row:
                    row.update(
                        url=listing_url(text[2:], row["source"]), url_line=line.number
                    )
                    rows.append(row)
                row = None

    if (
        headers == len(rows) == len(scores)
        and [title for _, title in ratings] == scores
    ):
        for row, (position, title) in zip(rows, ratings):
            row.update(title=title, title_line=position)
    return rows


# Bound stale matches while allowing other portals to log between fields.
# The longest verified spans to the district were 71 lines from the page
# and 51 from the match title.
MAX_PAGE_SPAN = 200
MAX_MATCH_SPAN = 100
# Both portals emitted this order. A mismatch can indicate overlapping listings.
DETAILS = [
    re.compile(r"💰 Price: (N/A|€\d+(?:,\d{3})*)"),
    re.compile(r"📐 Area: (N/A|\d+(?:\.\d+)?m²)"),
    re.compile(r"🏠 Rooms: (N/A|\d+(?:\.\d+)?)"),
    re.compile(r"📍 District: (N/A|\d+)"),
]


def matches(lines):
    # Dibeo printed its URL before scoring and its details afterwards.
    # Other publishers ran concurrently. derStandard printed its own score
    # *inside* the detail block, so never associate that block with Dibeo.
    page = start = None
    scored = False
    derstandard_pending = False
    for line in lines:
        text = line.text
        if re.match(r"📊 Score: [\d.]+/100 - ", text):
            # Its title can precede even the Dibeo page or score. Both
            # publishers use the same field labels through the district.
            derstandard_pending = True
            start = None
        elif derstandard_pending and text.startswith("📍 District:"):
            derstandard_pending = False
        elif page_match := re.fullmatch(
            r"🔍 Scraping listing \d+/\d+: (https://www\.dibeo\.at/.*)", text
        ):
            page = line
            url = listing_url(page_match[1], "immo_kurier")
            start, scored = None, False
        elif page and (
            line.number - page.number > MAX_PAGE_SPAN
            or text.startswith(
                ("❌ Failed to scrape listing", "❌ Does not meet criteria:")
            )
        ):
            page = start = None
        elif page and re.fullmatch(r"📊 Score: [\d.]+/100", text):
            scored = True
        elif page and scored and text.startswith("✅ MATCHES CRITERIA: "):
            candidate = text.removeprefix("✅ MATCHES CRITERIA: ")
            if not candidate.startswith(("http://", "https://")):
                # Two overlapping titles cannot both own the next price.
                if start or derstandard_pending:
                    page = start = None
                else:
                    title, start, fields = candidate, line, []
        elif start and text.startswith(
            ("💰 Price:", "📐 Area:", "🏠 Rooms:", "📍 District:", "📊 Score:")
        ):
            field = DETAILS[len(fields)].fullmatch(text)
            if not field or line.number - start.number > MAX_MATCH_SPAN:
                start = None
                continue
            fields.append(field[1].removesuffix("m²"))
            if len(fields) == len(DETAILS):
                price, area, rooms, district = fields
                if url:
                    yield dict(
                        evidence="match",
                        source="immo_kurier",
                        url=url,
                        url_line=page.number,
                        line=start.number,
                        logged_at=start.time,
                        title=title,
                        price_eur=number(price),
                        area_m2=number(area),
                        rooms=number(rooms),
                        district=None if district == "N/A" else district,
                    )
                page = start = None


def observations(stream):
    rows = summaries(messages(stream))
    by_key = defaultdict(deque)

    def key(row):
        return tuple(
            row.get(field) for field in ("url", "price_eur", "area_m2", "district")
        )

    for row in rows:
        if row["source"] == "immo_kurier":
            by_key[key(row)].append(row)
    # Replay the ZIP entry for the second pass without retaining every log line.
    stream.seek(0)
    for detail in matches(messages(stream)):
        candidates = by_key.get(key(detail))
        if (
            candidates
            and candidates[0].get("title", detail["title"]) == detail["title"]
        ):
            candidates.popleft().update(
                rooms=detail["rooms"],
                title=detail["title"],
                match_line=detail["line"],
                match_at=detail["logged_at"],
            )
        else:
            rows.append(detail)
    return rows


def references(lines):
    """Keep URL-only messages separate. A save is neither a price nor a new ad."""
    labels = {
        "✅ MATCHES CRITERIA:": "matched",
        "💾 Saved to MongoDB:": "saved",
        "⚠️  Already exists in MongoDB:": "already_exists",
    }
    for line in lines:
        label, separator, raw = line.text.partition(" https://")
        if not separator or label not in labels:
            continue
        host = raw.partition("/")[0]
        if host not in PORTALS:
            continue
        source = PORTALS[host][0]
        if url := listing_url("https://" + raw, source):
            yield dict(
                evidence=labels[label],
                source=source,
                url=url,
                line=line.number,
                logged_at=line.time,
            )


@contextmanager
def new_export(output):
    """Close the file before linking it, and never replace a concurrent export."""
    if output.exists():
        raise FileExistsError(output)
    out = NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=output.parent, delete=False
    )
    try:
        with out:
            yield out
        os.link(out.name, output)
    finally:
        os.unlink(out.name)


def recover(directory, output, *, references_only=False):
    paths = sorted(
        p for p in directory.glob("*.zip") if re.fullmatch(r"\d+(?:-\d+)?", p.stem)
    )
    if not paths:
        raise ValueError("Expected Actions logs named <run_id>.zip")
    with new_export(output) as out:
        for path in paths:
            run_id, _, attempt = path.stem.partition("-")
            with ZipFile(path) as archive:
                for job in archive.namelist():
                    # Nested step logs repeat the consolidated job output.
                    if not re.fullmatch(r"\d+_scrape\.txt", job):
                        continue
                    with (
                        archive.open(job) as raw,
                        TextIOWrapper(raw, "utf-8-sig") as stream,
                    ):
                        records = (
                            references(messages(stream))
                            if references_only
                            else observations(stream)
                        )
                        for row in records:
                            record = dict(run_id=run_id, job=job, **row)
                            if attempt:
                                record["attempt"] = int(attempt)
                            out.write(
                                json.dumps(record, ensure_ascii=False, allow_nan=False)
                                + "\n"
                            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--references-only",
        action="store_true",
        help="Export URL-only matches and database messages separately",
    )
    args = parser.parse_args()
    recover(args.directory, args.output, references_only=args.references_only)
