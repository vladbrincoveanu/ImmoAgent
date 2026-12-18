"""Bound the work of one purchase scan while walking the full search over time."""
import logging
from dataclasses import dataclass, field
from itertools import chain

import requests

from Application.helpers.utils import smart_sleep


@dataclass
class DetailChecks:
    cached: int = 0
    attempted: set[str] = field(default_factory=set)

    def pending(self, mongo, urls):
        urls = [url for url in dict.fromkeys(urls) if url not in self.attempted]
        cached = mongo.recently_scraped_urls(urls) if mongo and urls else set()
        self.cached += len(cached)
        for url in urls:
            if url not in cached:
                self.attempted.add(url)
                yield url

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
    scraper.blocked = False
    scraper.detail_checks = DetailChecks()
    for page in chain(range(1, min(2, max_pages) + 1), range(first, first + max_pages - 2)):
        try:
            urls = fetch(page)
        except Exception as exc:
            status = getattr(getattr(exc, 'response', None), 'status_code', None)
            if status in (403, 429):
                scraper.blocked = True
            if rotating and page > 2 and status in (404, 410):
                scraper.mongo.set_purchase_page(source, 3)
                scraper.source_available = True
                break
            scraper.source_available = False
            logging.error("Error extracting URLs from %s search page %s (%s)", source, page, type(exc).__name__)
            break
        new = [url for url in dict.fromkeys(urls) if url not in seen]
        logging.info("Purchase search %s page %d: %d distinct links first seen this pass", source, page, len(new))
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


class PurchaseScraper:
    """Publishers provide search pages and one detail parser. Only the pipeline writes inventory."""

    def meets_criteria(self, listing):
        rules = self.criteria
        districts = rules.get('bezirk', rules.get('districts'))
        if districts is not None and listing.bezirk and listing.bezirk not in districts:
            return False
        for key, value in (('price', listing.price_total), ('area_m2', listing.area_m2),
                           ('rooms', listing.rooms), ('year_built', listing.year_built),
                           ('price_per_m2', listing.price_per_m2)):
            if value is None:
                continue
            low, high = rules.get(key + '_min'), rules.get(key + '_max')
            if (low is not None and value < low) or (high is not None and value > high):
                return False
        return True

    def scrape_search_results(self, search_url, max_pages=3):
        listings = []
        timeouts = 0
        for page, urls in self.listing_pages(search_url, max_pages):
            try:
                for url in self.detail_checks.pending(self.mongo, urls):
                    smart_sleep(1)
                    try:
                        listing = self.scrape_single_listing(url)
                    except (requests.Timeout, requests.ConnectionError):
                        timeouts += 1
                        if timeouts >= 2:
                            raise
                        logging.warning("%s detail timed out, skipping ad", type(self).__name__)
                        continue
                    timeouts = 0
                    if listing and self.meets_criteria(listing):
                        if listing.url == url or not self.mongo.recently_scraped(listing.url):
                            listings.append(listing)
                    if not self.source_available:
                        break
            except Exception as exc:
                self.source_available = False
                logging.error("%s page %s failed (%s)", type(self).__name__, page, type(exc).__name__)
                break
        return listings
