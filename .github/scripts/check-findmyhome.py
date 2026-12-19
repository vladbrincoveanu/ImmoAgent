"""Ask Actions for a fresh runner only when the publisher's TCP connection times out."""
import os
import socket
from urllib.parse import urlsplit

from Application.scraping.purchase_quality import PORTALS


def main():
    sources = os.getenv("SOURCES", "")
    if sources and "findmyhome" not in (name.strip() for name in sources.split(",")):
        return

    # No HTTP request here. The scraper handles HTTP errors and publisher limits.
    host = urlsplit(PORTALS["findmyhome"][0]).hostname
    try:
        with socket.create_connection((host, 443), timeout=4):
            print("FindMyHome connection established")
    except TimeoutError:
        print("FindMyHome connection timed out. Moving the scan to a fresh runner.")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("retry=true", file=output)
    except OSError as exc:
        print(f"FindMyHome connection check returned {type(exc).__name__}. Proceeding with the normal scan.")


if __name__ == "__main__":
    main()
