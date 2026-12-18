"""Turn Apollo Organization Lookup pages into a private ImmoScouter referral CSV."""

import argparse
import csv
import hashlib
import json
import re
import sys
from pathlib import Path

import idna

SITE = "https://immo-wien.xyz"


def partner_domains(path: Path) -> set[str]:
    page = json.loads(path.read_text(encoding="utf-8"))
    rows = page.get("organizations") if isinstance(page, dict) else None
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError(
            "expected an Apollo lookup with an organizations array of objects"
        )

    domains = set()
    for row in rows:
        value = row.get("domain")
        if not isinstance(value, str):
            continue
        try:
            # Keep ß distinct from ss while matching Unicode names to their DNS form.
            host = idna.encode(value.strip(), uts46=True).decode("ascii")
        except idna.IDNAError:
            continue
        domain = host.removeprefix("www.").removesuffix(".")
        if re.search(r"\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$", domain):
            domains.add(domain)
    return domains


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--placement", required=True, help="Public label, e.g. guide or workshop"
    )
    parser.add_argument(
        "pages", type=Path, nargs="+", help="Organization Lookup JSON files"
    )
    args = parser.parse_args(argv)
    # Keep the entire source within dashboard/lib/campaign.ts's 48-character limit.
    if not re.fullmatch(r"[a-z0-9_-]{1,28}", args.placement):
        parser.error(
            "use 1–28 lowercase letters, digits, hyphens or underscores for --placement"
        )

    domains = set()
    for path in args.pages:
        try:
            domains.update(partner_domains(path))
        except (OSError, ValueError) as error:
            parser.error(f"{path}: {error}")

    writer = csv.writer(sys.stdout)
    writer.writerow(["domain", "utm_source", "en", "de"])
    for domain in sorted(domains):
        # Stable across re-runs without putting a name or Apollo record ID in shared URLs.
        tag = hashlib.sha256(domain.encode()).hexdigest()[:12]
        source = f"apollo_{args.placement}_{tag}"
        query = f"?utm_source={source}#compare"
        writer.writerow([domain, source, f"{SITE}/{query}", f"{SITE}/de{query}"])


if __name__ == "__main__":
    main()
