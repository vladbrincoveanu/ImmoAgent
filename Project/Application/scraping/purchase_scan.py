"""Bound the work of one purchase scan while walking the full search over time."""
import logging
from dataclasses import dataclass, field
from itertools import chain


@dataclass
class DetailChecks:
    cached: int = 0
    attempted: set[str] = field(default_factory=set)

    def on_cooldown(self, mongo, url: str) -> bool:
        if mongo and mongo.recently_scraped(url):
            self.cached += 1
            return True
        self.attempted.add(url)
        return False

    @property
    def fully_cached(self) -> bool:
        return self.cached > 0 and not self.attempted


def search_pages(scraper, source, max_pages, fetch):
    """Always refresh pages 1–2. Resume the rest per source on scheduled runs.

    Advance only after the caller has consumed a page. An empty page or a
    redirect back to the same ads ends this pass, not a transient failure.
    """
    rotating = getattr(scraper, 'rotate_pages', False) is True and max_pages > 2
    first = scraper.mongo.purchase_page(source) if rotating else 3
    seen = set()
    scraper.source_available = True
    scraper.detail_checks = DetailChecks()
    for page in chain(range(1, min(2, max_pages) + 1), range(first, first + max_pages - 2)):
        try:
            urls = fetch(page)
        except Exception as exc:
            if rotating and page > 2 and getattr(getattr(exc, 'response', None), 'status_code', None) in (404, 410):
                scraper.mongo.set_purchase_page(source, 3)
                scraper.source_available = True
                break
            scraper.source_available = False
            logging.error("Error extracting URLs from %s search page %s (%s)", source, page, type(exc).__name__)
            break
        new = [url for url in dict.fromkeys(urls) if url not in seen]
        if new:
            seen.update(new)
            yield page, new
            if not scraper.source_available:
                break
        elif page == 1:
            scraper.source_available = False
            logging.error("No detail links on the first %s search page", source)
            break
        if rotating and (page > 2 or not new):
            scraper.mongo.set_purchase_page(source, page + 1 if new else 3)
        if not new:
            break
