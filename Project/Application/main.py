import argparse
from collections import Counter
from functools import partial, wraps
import math
import os
import time
import requests
import pymongo
from itertools import chain
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple
from dataclasses import asdict

from Application.scraping.willhaben_rate import WillhabenPaused
from Application.scraping.willhaben_scraper import WillhabenScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.genossenschaft_scraper import scrape_all as scrape_all_genossenschaft
from Integration.mongodb_handler import MongoDBHandler, is_valid_listing_data
from Integration.mongo_tls import mongo_tls
from Integration.telegram_bot import TelegramBot
from Application.helpers.utils import (
    DEFAULT_IMMO_KURIER_SEARCH_URL,
    format_currency,
    load_config,
    smart_sleep,
)
from Application.scraping.portal_scraper import PortalScraper
from Application.scraping.purchase_quality import (
    PORTALS, PURCHASE_SOURCES, auction_ad, observation_seconds, purchase_key, purchase_tenure_fields,
    retry_detail_url, timestamp_seconds, verified_return,
)
from Application.helpers.listing_validator import compute_content_fingerprint, compute_content_fingerprint_v2, compute_xsrc_fingerprint, validate_url
from Application.coop_units import distinct_units
from Application.helpers.geocoding import compute_coordinate_precision_m as compute_coordinate_precision_m, geocode_listing
from Application.helpers.vienna_addresses import load_address_index
from Application.profile_scoring import normalize_profile_inputs
from Application.coop_format import format_coop_message
from Application.cleanup import deep_cleanup_database, comprehensive_cleanup_all_listings, clean_stale_or_broken_listings, check_and_alert_rejection_rate, mark_taken_listings
from Application.telegram_delivery import (
    COOP_CHANNEL,
    send_coop_listing,
    send_vienna_listings,
)
from Domain.listing import Listing
import logging
import logging.handlers
from bson import ObjectId

# Try to import PIL for image optimization
try:
    from PIL import Image
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False


# Ensure log directory exists
log_dir = 'log'
if not os.path.exists(log_dir):
    os.makedirs(log_dir)

os.makedirs(log_dir, exist_ok=True)

rotating = logging.handlers.RotatingFileHandler(
    'log/immo-scouter.log',
    maxBytes=10 * 1024 * 1024,  # 10 MB
    backupCount=5,
    encoding='utf-8'
)
rotating.setFormatter(logging.Formatter(
    '%(asctime)s - %(levelname)s - %(name)s - %(message)s'
))

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        rotating,
        logging.StreamHandler()
    ]
)


def resolve_vienna_telegram_bot(config):
    telegram_config = config.get('telegram', {})
    vienna_config = telegram_config.get('telegram_vienna', {})
    vienna_token = os.getenv('TELEGRAM_BOT_VIENNA_TOKEN') or vienna_config.get('bot_token')
    vienna_chat_id = os.getenv('TELEGRAM_BOT_VIENNA_CHAT_ID') or vienna_config.get('chat_id')

    if vienna_token and vienna_chat_id:
        return TelegramBot(vienna_token, vienna_chat_id)
    return None


def was_listing_sent_recently(mongo, url, days=7) -> bool:
    try:
        document = mongo.get_listing(url)
    except Exception as exc:
        logging.warning(f"Could not check recent Telegram delivery for {url}: {exc}")
        return False

    if not document:
        logging.warning(f"No stored listing found while checking recent Telegram delivery: {url}")
        return False
    if not isinstance(document, dict):
        logging.warning(f"Invalid stored listing while checking recent Telegram delivery: {url}")
        return False

    sent_at = document.get('sent_to_telegram_at')
    try:
        finite_timestamp = math.isfinite(sent_at)
    except (TypeError, ValueError, OverflowError):
        finite_timestamp = False
    if (
        isinstance(sent_at, bool)
        or not isinstance(sent_at, (int, float))
        or not finite_timestamp
    ):
        logging.warning(f"Invalid Telegram delivery timestamp for {url}: {sent_at!r}")
        return False

    try:
        now = time.time()
        cutoff = now - (days * 86400)
    except (TypeError, ValueError, OverflowError) as exc:
        logging.warning(f"Invalid recent-delivery window for {url}: {exc}")
        return False

    return cutoff <= sent_at <= now


def calculate_listing_score(listing, telegram_bot):
    listing_data = listing.__dict__ if hasattr(listing, '__dict__') else listing
    if telegram_bot is not None:
        return telegram_bot.calculate_listing_score(listing_data)

    from Application.scoring import score_apartment_simple
    return score_apartment_simple(listing_data)


def new_coop_candidates(mongo, listings):
    candidates = []
    seen_urls = set()
    for listing in listings:
        if (
            not getattr(listing, "is_genossenschaft", False)
            or getattr(listing, "coop_source", None) == "willhaben"
            or not getattr(listing, "url", None)
            or listing.url in seen_urls
        ):
            continue
        seen_urls.add(listing.url)
        candidates.append(listing)

    if not candidates:
        return []
    existing = mongo.get_listings_by_urls([listing.url for listing in candidates])
    if existing is None:
        logging.error("Could not determine new co-op listings; skipping source delivery")
        return []
    return [listing for listing in candidates if listing.url not in existing]


def json_serializable(obj):
    """Convert MongoDB ObjectId to string for JSON serialization"""
    try:
        if isinstance(obj, ObjectId):
            return str(obj)
    except ImportError:
        pass  # bson not available, skip ObjectId conversion
    
    if isinstance(obj, dict):
        return {key: json_serializable(value) for key, value in obj.items()}
    elif isinstance(obj, list):
        return [json_serializable(item) for item in obj]
    else:
        return obj

def download_images_for_listings(mongo_uri: str = "mongodb://localhost:27017/", db_name: str = "immo", collection_name: str = "listings"):
    """Download images for listings that have image_url but no minio_image_path"""
    logging.info("📸 Starting image download process...")
    
    # MongoDB connection
    with mongo_tls() as tls:
        client = pymongo.MongoClient(mongo_uri, **tls)
    db = client[db_name]
    collection = db[collection_name]
    
    # Initialize MinIO handler
    try:
        from integration.minio_handler import MinIOHandler
        minio_handler = MinIOHandler()
        logging.info("✅ MinIO handler initialized")
    except Exception as e:
        logging.error(f"❌ Failed to initialize MinIO handler: {e}")
        return 0
    
    # Find listings with image_url but no minio_image_path
    listings_with_images = collection.find({
        "image_url": {"$exists": True, "$ne": None},
        "$or": [
            {"minio_image_path": {"$exists": False}},
            {"minio_image_path": None}
        ]
    })
    
    downloaded_count = 0
    error_count = 0
    
    for doc in listings_with_images:
        image_url = doc["image_url"]
        property_id = str(doc["_id"])
        
        # Skip if already uploaded to MinIO
        if doc.get("minio_image_path"):
            continue
        
        try:
            logging.info(f"📥 Downloading and uploading {image_url} to MinIO")
            
            # Upload image to MinIO
            object_name = minio_handler.upload_image_from_url(image_url, f"{property_id}.jpg")
            
            if object_name:
                # Save MinIO path in MongoDB
                collection.update_one({"_id": doc["_id"]}, {"$set": {"minio_image_path": object_name}})
                downloaded_count += 1
                logging.info(f"✅ Uploaded to MinIO: {object_name}")
            else:
                error_count += 1
                logging.error(f"❌ Failed to upload {image_url} to MinIO")
            
        except Exception as e:
            error_count += 1
            logging.error(f"❌ Failed to process {image_url}: {e}")
            continue
    
    client.close()
    
    logging.info(f"📸 Image download complete: {downloaded_count} uploaded to MinIO, {error_count} errors")
    return downloaded_count

def optimize_images(max_size: tuple = (800, 600), quality: int = 85):
    """Optimize all images in MinIO"""
    if not PIL_AVAILABLE:
        logging.warning("⚠️ PIL/Pillow not available. Install with: pip install Pillow")
        return 0
    
    try:
        from integration.minio_handler import MinIOHandler
        minio_handler = MinIOHandler()
        logging.info("✅ MinIO handler initialized for optimization")
    except Exception as e:
        logging.error(f"❌ Failed to initialize MinIO handler: {e}")
        return 0
    
    # List all images in MinIO
    image_objects = minio_handler.list_images()
    
    if not image_objects:
        logging.info("📭 No images found in MinIO to optimize")
        return 0
    
    logging.info(f"🔧 Optimizing {len(image_objects)} images in MinIO...")
    
    optimized_count = 0
    total_savings = 0
    
    for object_name in image_objects:
        try:
            # Download image from MinIO
            temp_path = f"/tmp/{object_name}"
            if minio_handler.download_image(object_name, temp_path):
                with Image.open(temp_path) as img:
                    # Convert to RGB if necessary
                    if img.mode in ('RGBA', 'LA', 'P'):
                        img = img.convert('RGB')
                    
                    # Resize if larger than max_size
                    if img.size[0] > max_size[0] or img.size[1] > max_size[1]:
                        img.thumbnail(max_size, Image.Resampling.LANCZOS)
                    
                    # Get original file size
                    original_size = os.path.getsize(temp_path)
                    
                    # Save optimized image
                    img.save(temp_path, 'JPEG', quality=quality, optimize=True)
                    
                    # Get optimized file size
                    optimized_size = os.path.getsize(temp_path)
                    savings = ((original_size - optimized_size) / original_size) * 100
                    total_savings += savings
                    
                    # Upload optimized image back to MinIO
                    if minio_handler.upload_image_from_file(temp_path, object_name):
                        logging.info(f"✅ {object_name}: {original_size/1024:.1f}KB → {optimized_size/1024:.1f}KB ({savings:.1f}% smaller)")
                        optimized_count += 1
                    
                    # Clean up temp file
                    os.remove(temp_path)
                
        except Exception as e:
            logging.error(f"❌ Error optimizing {object_name}: {e}")
            # Clean up temp file if it exists
            if os.path.exists(temp_path):
                os.remove(temp_path)
    
    if optimized_count > 0:
        avg_savings = total_savings / optimized_count
        logging.info(f"🔧 Optimization complete: {optimized_count}/{len(image_objects)} images optimized (avg {avg_savings:.1f}% smaller)")
    
    return optimized_count

def print_listing_summary(listing):
    """Print a formatted summary of a listing"""
    source = listing.get('source', 'Unknown')
    if hasattr(source, 'value'):
        source = source.value

    price = format_currency(listing.get('price_total'))
    area = listing.get('area_m2', 'N/A')
    price_per_m2 = format_currency(listing.get('price_per_m2'))
    
    # Handle walking times with proper None handling
    ubahn_minutes = listing.get('ubahn_walk_minutes')
    school_minutes = listing.get('school_walk_minutes')
    ubahn_time = f"{ubahn_minutes} min" if ubahn_minutes is not None else 'N/A'
    school_time = f"{school_minutes} min" if school_minutes is not None else 'N/A'
    
    year_built = listing.get('year_built', 'N/A')
    condition = listing.get('condition', 'N/A')
    energy_class = listing.get('energy_class', 'N/A')
    
    print(f"\n🏠 [{source}] {price}")
    print(f"   📐 {area}m² - {price_per_m2}/m²")
    print(f"   🚇 U-Bahn: {ubahn_time}")
    print(f"   🏫 School: {school_time}")
    print(f"   🏗️  Built: {year_built}")
    print(f"   🛠️  Condition: {condition}")
    print(f"   ⚡ Energy: {energy_class}")
    print(f"   🔗 {listing['url']}")


def should_run_cleanup(cleanup_enabled: bool, explicitly_requested: bool, now: Optional[datetime] = None) -> bool:
    """Keep the expensive cleanup sweep out of every scheduled scrape."""
    if explicitly_requested:
        return True
    if not cleanup_enabled:
        return False
    current_time = now or datetime.utcnow()
    return current_time.hour < 7


def cleanup_url_verification_enabled(cleanup_config: Dict, explicitly_requested: bool) -> bool:
    """Only opt into thousands of URL probes when configured or requested."""
    return bool(explicitly_requested or cleanup_config.get('verify_urls', False))


def read_again(scraper, source: str, url: str) -> Optional[Listing]:
    """Read a saved ad's own page. Return it only if it is still this exact, complete sale."""
    try:
        ad = scraper.scrape_single_listing(url)
    except requests.RequestException as exc:
        logging.warning("Detail request failed for %s (%s), queued for retry", source, type(exc).__name__)
        return None
    # Use a single checked detail page for both fields. Never splice in a stale price.
    if not ad or ad.url != url or ad.validated_url != url or ad.is_genossenschaft or auction_ad(url, ad.title):
        return None
    if is_valid_listing_data(vars(ad), require_purchase_fields=True)[0] and scraper.meets_criteria(ad):
        return ad
    return None


def refresh_stale_willhaben(mongo, deadline: float, *, limit: int, batch_size: int = 25) -> Counter:
    """Read ads again before (or after) they pass the seven-day cutoff, until the monotonic deadline.

    Purchase scans only have time for about 100 of these. A claimed ad isn't tried again for a day,
    so this can overlap with a scan. Uses the slow pace of a full scan: one request every 10 seconds.
    """
    load_address_index()
    scraper = WillhabenScraper(config={'criteria': {}, 'rotate_pages': True}, mongo=mongo)
    scraper.source_available = True
    stats = Counter()
    batch = []

    def save():
        if batch:
            score_listings(batch)
            save_listings_to_mongodb(batch, raise_on_error=True)
            stats['refreshed'] += scan_run['updated']
            batch.clear()

    urls = mongo.stale_purchase_urls('willhaben', set(), limit=limit)
    try:
        while time.monotonic() < deadline and scraper.source_available and (url := next(urls, None)):
            stats['reread'] += 1
            if (target := retry_detail_url('willhaben', url)) and (ad := read_again(scraper, 'willhaben', target)):
                batch.append(ad)
            if len(batch) >= batch_size:
                save()
    except WillhabenPaused as exc:
        logging.warning("%s. Leaving the remaining stale ads for the next run.", exc)
    finally:
        save()  # Keep what was read before a pause or an error.
    return stats


def score_listings(listings: List[Listing], telegram_bot=None) -> None:
    from Application.rating_calculator import calculate_all_ratings

    for listing in listings:
        ratings = calculate_all_ratings(vars(listing))
        for field in ('potential_growth_rating', 'renovation_needed_rating', 'balcony_terrace', 'floor_level'):
            setattr(listing, field, ratings[field])
        listing.score = calculate_listing_score(listing, telegram_bot)


def retry_partial_purchases(scraper, source: str, listings: List[Listing]) -> None:
    """Revisit saved detail URLs even if they have left the source's search results."""
    try:
        seen = [ad.url for ad in listings]
        checks = getattr(scraper, 'detail_checks', None)
        if checks:
            seen.extend(checks.attempted)
        pending = scraper.mongo.claim_partial_purchases(source, seen)
        attempted = set(seen)
        stale = scraper.mongo.stale_purchase_urls(source, attempted) if getattr(scraper, "rotate_pages", False) is True else ()
        for url in chain(pending, stale):
            if getattr(scraper, 'source_available', True) is False:
                break
            url = retry_detail_url(source, url)
            if not url or url in attempted:
                continue
            attempted.add(url)
            smart_sleep(1)
            if ad := read_again(scraper, source, url):
                listings.append(ad)
    except Exception as exc:
        # An optional retry must not lose the results of a successful search.
        logging.warning("Purchase detail refresh failed for %s (%s)", source, type(exc).__name__)


def _finish_search(scraper, source, listings):
    # A successful network call alone does not mean search discovery is healthy.
    # Record the outcome before appending any known URLs from the backlog.
    reachable = getattr(scraper, 'source_available', True)
    checks = getattr(scraper, 'detail_checks', None)
    available = reachable and bool(listings or (checks and checks.fully_cached is True))
    if reachable and getattr(scraper, 'quick_scan', False) is not True:
        retry_partial_purchases(scraper, source, listings)
    available = bool(available and getattr(scraper, 'source_available', True))
    return listings, source, available, getattr(scraper, 'blocked', False) is True


def scrape_willhaben(config: Dict, max_pages: int, *, mongo=None) -> Tuple[List[Listing], str, bool, bool]:
    scraper = WillhabenScraper(config=config, mongo=mongo)
    scraper.rotate_pages = config.get('rotate_pages', False)
    scraper.quick_scan = config.get('quick_scan', False)
    settings = config.get('willhaben', {})
    url = settings.get('search_url', 'https://www.willhaben.at/iad/immobilien/eigentumswohnung/wien')
    # Scheduled passes read the two newest pages. Two pages never touch the page cursor.
    pages = 2 if scraper.rotate_pages is True else min(max_pages, 8)
    listings = scraper.scrape_search_agent_page(url, max_pages=settings.get('max_pages', pages))
    return _finish_search(scraper, 'willhaben', listings)


def scrape_immo_kurier(config: Dict, max_pages: int) -> Tuple[List[Listing], str, bool, bool]:
    scraper = ImmoKurierScraper(config=config)
    scraper.rotate_pages = config.get('rotate_pages', False)
    scraper.quick_scan = config.get('quick_scan', False)
    settings = config.get('immo_kurier', {})
    url = settings.get('search_url', DEFAULT_IMMO_KURIER_SEARCH_URL)
    listings = scraper.scrape_search_results(url, max_pages=settings.get('max_pages', max_pages))
    return _finish_search(scraper, 'immo_kurier', listings)


def scrape_derstandard(config: Dict, max_pages: int) -> Tuple[List[Listing], str, bool, bool]:
    """Scrape derStandard listings"""
    logging.info("🔍 Starting derStandard scraping...")
    try:
        scraper = DerStandardScraper(config=config, use_selenium=True)
        scraper.rotate_pages = config.get('rotate_pages', False)
        scraper.quick_scan = config.get('quick_scan', False)
        
        # Get max_pages from config or use default
        derstandard_config = config.get('derstandard', {})
        max_pages = derstandard_config.get('max_pages', max_pages)
        search_url = derstandard_config.get('search_url', scraper.search_url)
        
        listings = scraper.scrape_search_results(search_url, max_pages=max_pages)
        source_available = getattr(scraper, 'source_available', True)
        if not source_available:
            reason = getattr(scraper, 'source_unavailable_reason', 'unknown error')
            logging.warning(f"⚠️ derStandard source unavailable ({reason})")

        if source_available or listings:
            logging.info(f"✅ derStandard: {len(listings)} listings found")
        return _finish_search(scraper, "derstandard", listings)
    except Exception as e:
        logging.error(f"❌ derStandard scraping failed: {e}")
        return [], "derstandard", False, False


def scrape_portal(source, mongo, config, max_pages):
    scraper = PortalScraper(source, mongo, config.get('criteria', {}))
    scraper.rotate_pages = config.get('rotate_pages', False)
    scraper.quick_scan = config.get('quick_scan', False)
    with scraper.session:
        pages = config.get(source, {}).get('max_pages', min(max_pages, 6))
        listings = scraper.scrape_search_results(PORTALS[source][0], pages)
        return _finish_search(scraper, source, listings)


def revalidate_scraped_source(
    mongo,
    source: str,
    source_available: bool = True,
) -> None:
    """Revalidate listings only when the source responded successfully."""
    if not source_available:
        logging.warning(f"⏭️ Skipping revalidation for unavailable {source} source")
        return

    rev_stats = mark_taken_listings(mongo, source_filter=[source])
    logging.info(
        f"   🔍 Revalidation: {rev_stats['newly_taken']} newly taken, "
        f"{rev_stats['already_taken']} already marked"
    )

def scrape_genossenschaft(config: Dict, max_pages: int) -> Tuple[List[Listing], str]:
    """Scrape Genossenschaft (co-op Bauträger) listings"""
    try:
        logging.info("🔍 Starting Genossenschaft scraping...")
        listings = scrape_all_genossenschaft()
        logging.info(f"✅ Genossenschaft scraping complete: {len(listings)} listings found")
        return listings, "genossenschaft"
    except Exception as e:
        logging.error(f"❌ Genossenschaft scraping failed: {e}")
        return [], "genossenschaft"

def normalize_listing_schema(listing: Listing) -> Listing:
    """Ensure the listing has all required fields and unified schema for MongoDB/Telegram/UI."""
    normalize_profile_inputs(vars(listing))
    return listing

def can_reactivate(existing: Dict, listing: Listing) -> bool:
    return verified_return(existing, url=listing.url, validated_url=listing.validated_url,
                           processed_at=listing.processed_at)


def ready_for_inventory(listing: Listing, mongo: MongoDBHandler) -> bool:
    """Keep incomplete purchases out of scoring, alerts and the last good observation."""
    if listing.is_genossenschaft:
        return True
    if auction_ad(listing.url, listing.title):
        return False
    valid, reason = is_valid_listing_data(vars(listing), require_purchase_fields=True)
    if not valid:
        # Save partials durably outside the public feed. Pending records have no expiry.
        # Each source retries the saved URLs independently of search discovery.
        if listing.price_total is None or listing.area_m2 is None or reason == 'invalid processed_at':
            mongo.save_partial_purchase(vars(listing), reason)
        logging.warning("Skipped invalid %s purchase (%s)", listing.source, reason)
    return valid


# What main() and the save step learn about the current run, for its scan record.
scan_run = {}


def save_listings_to_mongodb(listings: List[Listing], mongo_uri: Optional[str] = None,
                            db_name: str = "immo", collection_name: str = "listings", *,
                            raise_on_error: bool = False, deferred_urls: Optional[set[str]] = None) -> int:
    """Return new inserts. Report deferred ads separately so only published homes can trigger alerts."""
    if not listings:
        return 0

    load_address_index()  # Direct callers must also fail before the first write.
    mongodb_handler = None
    saved_count = 0
    updated_count = 0
    written = Counter()  # per publisher, for the scan record
    try:
        # Keep the save target aligned with cleanup and CI's configured database.
        mongo_uri = mongo_uri or load_config().get('mongodb_uri') or "mongodb://localhost:27017/"
        from Integration.mongodb_handler import (
            MongoDBHandler, attach_purchase_scores, find_coop_unit, handle_fingerprint_match, history_fields,
            normalize_source, observation_filter, refreshed_listing, start_history,
        )
        from types import SimpleNamespace
        mongodb_handler = MongoDBHandler(uri=mongo_uri, db_name=db_name, collection_name=collection_name)

        collection = mongodb_handler.collection

        for listing in listings:
            # Direct save callers can bypass the pre-scoring check in main().
            if not ready_for_inventory(listing, mongodb_handler):
                continue
            listing = normalize_listing_schema(listing)
            listing_dict = asdict(listing)
            listing_dict.pop('validated_url', None)
            listing_dict.pop('image_urls', None)
            # Store an array, but merge refreshes from the original observation
            # so an omitted list remains distinct from an explicitly empty one.
            listing_dict['special_features'] = listing_dict.get('special_features') or []
            normalize_source(listing_dict)
            publisher = listing_dict['source_enum']
            if not listing_dict.get('is_genossenschaft'):
                # Invalid supplied times have already been staged for a retry.
                supplied = listing_dict.get('processed_at')
                listing_dict['processed_at'] = time.time() if supplied is None else timestamp_seconds(supplied)
            start_history(listing_dict)
            geocode_listing(listing_dict)

            # Co-op listings get their own validation gate + cross-source dedup
            # (mongodb_handler.insert_listing() isn't used by this save path, so
            # replicate its co-op branch here instead of skipping it).
            if listing_dict.get('is_genossenschaft'):
                valid, reason = is_valid_listing_data(listing_dict)
                if not valid:
                    logging.info(f"🚫 Skipping co-op save: validation failed — {reason}")
                    continue
                xfp = compute_xsrc_fingerprint(SimpleNamespace(**listing_dict))
                if xfp:
                    listing_dict['content_fingerprint_xsrc'] = xfp
                    existing_xsrc = find_coop_unit(collection, xfp, listing_dict)
                    if existing_xsrc and existing_xsrc.get('url') != listing_dict.get('url'):
                        if (listing_dict.get('coop_source') == 'bautraeger_direct'
                                and existing_xsrc.get('coop_source') == 'willhaben'):
                            listing_dict['content_fingerprint'] = compute_content_fingerprint(listing_dict)
                            listing_dict['_id'] = existing_xsrc['_id']
                            listing_dict = refreshed_listing(existing_xsrc, listing_dict)
                            if collection.replace_one(observation_filter(existing_xsrc), listing_dict).matched_count:
                                updated_count += 1
                                written[publisher] += 1
                                logging.info("Migrated cross-source co-op to bautraeger_direct: %s", xfp)
                            else:
                                logging.info("Skipped co-op migration after a concurrent update")
                        else:
                            logging.info("Skipping cross-source co-op duplicate: %s", xfp)
                        continue
            elif not attach_purchase_scores(listing_dict, mongodb_handler):
                if deferred_urls is not None:
                    deferred_urls.add(listing.url)
                continue

            fingerprint = compute_content_fingerprint_v2(listing_dict)
            listing_dict['content_fingerprint'] = fingerprint
            source_enum = listing_dict.get('source_enum', listing_dict.get('source', ''))

            existing_by_url = collection.find_one({"url": listing.url})

            if existing_by_url:
                if (not listing_dict.get('is_genossenschaft')
                        and (timestamp_seconds(existing_by_url.get('price_checked_at')) or 0) > listing_dict['processed_at']):
                    # A queued scrape can predate today's already verified price.
                    continue
                listing_dict['_id'] = existing_by_url['_id']
                withdrawn = (existing_by_url.get('listing_status') == 'taken'
                             or existing_by_url.get('url_is_valid') is False)
                reactivate = (withdrawn and listing_dict.get('coop_kind') != 'private_transfer'
                              and can_reactivate(existing_by_url, listing))
                if existing_by_url.get('listing_status') == 'taken' and not reactivate:
                    taken = timestamp_seconds(existing_by_url.get('taken_at'))
                    observed = observation_seconds(listing_dict.get('processed_at'))
                    if not observed or not taken or observed <= taken:
                        continue
                if not listing_dict.get('is_genossenschaft'):
                    listing_dict.update(purchase_tenure_fields(existing_by_url, vars(listing)))
                listing_dict = refreshed_listing(existing_by_url, listing_dict, reactivate=reactivate)
                if not collection.replace_one(observation_filter(existing_by_url), listing_dict).matched_count:
                    logging.info("Skipped listing replacement after a concurrent update")
                    continue
                updated_count += 1
                written[publisher] += 1
                logging.debug(f"🔄 Updated existing listing: {listing.title}")
            else:
                existing_by_fingerprint = collection.find_one(
                    {"content_fingerprint": fingerprint, "source_enum": source_enum}
                )
                if existing_by_fingerprint and bool(existing_by_fingerprint.get('is_genossenschaft')) != bool(
                        listing_dict.get('is_genossenschaft')):
                    existing_by_fingerprint = None
                # Keep concurrent portal ads separately. A repost can reuse a closed
                # history only when both the unit and the disclosed seller agree.
                if existing_by_fingerprint and not listing_dict.get('is_genossenschaft'):
                    prior_agency = existing_by_fingerprint.get('agency_name')
                    new_agency = listing_dict.get('agency_name')
                    if (existing_by_fingerprint.get('listing_status') != 'taken'
                            or purchase_key(existing_by_fingerprint) != purchase_key(listing_dict)
                            or prior_agency != new_agency):
                        existing_by_fingerprint = None
                if existing_by_fingerprint:
                    purchase = not listing_dict.get('is_genossenschaft')
                    if purchase or existing_by_fingerprint.get('listing_status') == 'taken':
                        if (listing_dict.get('coop_kind') == 'private_transfer'
                                or not can_reactivate(existing_by_fingerprint, listing)):
                            continue
                    update_payload = handle_fingerprint_match(existing_by_fingerprint, listing_dict,
                                                              reactivate=True)
                    if purchase:
                        update_payload.update(history_fields(existing_by_fingerprint, listing_dict))
                        if listing_dict.get('agency_name'):
                            update_payload['agency_name'] = listing_dict['agency_name']
                        # Historical terms belong to the withdrawal event. Only the
                        # new ad can establish current fees or a certificate.
                        disclosures = ('is_provisionsfrei', 'maklerprovision_pct', 'energy_class',
                                       'hwb_class_verified', 'hwb_value', 'fgee_value')
                        if update_payload.get('relist_events'):
                            update_payload['relist_events'][-1]['prior_disclosures'] = {
                                field: existing_by_fingerprint[field] for field in disclosures
                                if existing_by_fingerprint.get(field) is not None
                            }
                        update_payload.update(purchase_tenure_fields(existing_by_fingerprint, vars(listing)))
                        for field in ('processed_at', 'title', 'description', 'purchase_area', *disclosures,
                                      'scores', 'scores_version', 'scores_updated_at', 'score', 'price_per_m2', 'year_built',
                                      'floor_level', 'lift_present', 'condition', 'building_condition',
                                      'heating', 'heating_type', 'energy_carrier',
                                      'renovation_needed_rating', 'potential_growth_rating', 'balcony_terrace',
                                      'street_view', 'orientation', 'school_walk_minutes', 'bezirk_score',
                                      'facade_renovated', 'roof_renovated', 'parifizierung_complete',
                                      'ubahn_walk_minutes', 'ubahn_walk_source',
                                      'address', 'bezirk', 'coordinates', 'coordinate_source',
                                      'coordinate_precision_m', 'coordinate_precision_basis', 'landmark_hint'):
                            update_payload[field] = listing_dict.get(field)
                        # A repost may be the only working link to the same property.
                        update_payload.update(url=listing.url, url_is_valid=True)
                    if update_payload:
                        result = collection.update_one(observation_filter(existing_by_fingerprint),
                                                       {"$set": update_payload})
                        if result.matched_count:
                            updated_count += 1
                            written[publisher] += 1
                        else:
                            logging.info("Skipped repost after a concurrent update")
                    continue
                try:
                    result = collection.insert_one(listing_dict)
                except pymongo.errors.DuplicateKeyError:
                    # Only a competing insert of this URL is safe to skip.
                    if not collection.find_one({"url": listing.url}, {"_id": 1}):
                        raise
                    continue
                listing_dict['_id'] = result.inserted_id
                saved_count += 1
                written[publisher] += 1
                logging.debug(f"💾 Saved new listing: {listing.title}")

        mongodb_handler.save_photos({listing.url: listing.image_urls for listing in listings})
        logging.info(f"💾 MongoDB save complete: {saved_count} new, {updated_count} updated")
        return saved_count

    except Exception as exc:
        logging.error("Error saving to MongoDB (%s)", type(exc).__name__)
        if raise_on_error:
            raise RuntimeError("Could not save listings to MongoDB") from None
        return 0
    finally:
        # Writes made before a failure still count in the scan record.
        scan_run.update(new=saved_count, updated=updated_count, saved=written)
        if mongodb_handler is not None:
            mongodb_handler.close()


def check_purchase_coverage(mongo, results, started, deferred_urls=()):
    """Warn about each failed publisher. Fail for Willhaben without inventory, or once per outage elsewhere."""
    failed, fatal = [], []
    for source, result in results.items():
        if source not in PURCHASE_SOURCES:
            continue
        urls = [ad.url for ad in result['listings'] if not ad.is_genossenschaft
                and ad.url not in deferred_urls and not auction_ad(ad.url, ad.title)
                and is_valid_listing_data(vars(ad), require_purchase_fields=True)[0]]
        # A warm page can contain only cached homes and one ineligible ad.
        healthy = result['source_available'] and mongo.has_purchase_observation(
            started if urls else started - 86400, urls or None, source=source)
        logging.info("Purchase coverage %s: %d observations, healthy=%s", source, len(urls), healthy)
        result['healthy'] = bool(healthy)
        if healthy:
            mongo.clear_purchase_failures(source)
            continue
        failed.append(source)
        if source == 'willhaben':
            if not mongo.has_purchase_observation(started - 86400, None, source=source):
                fatal.append(source)
        elif mongo.add_purchase_failure(source) == 3:  # later misses only warn, so a red scan stays news
            fatal.append(source)
    if failed:
        problem = "Incomplete purchase coverage: " + ", ".join(sorted(failed))
        logging.warning(problem)
        if os.getenv('GITHUB_ACTIONS'):
            print('::warning::' + problem)
    if fatal:
        raise RuntimeError("Incomplete purchase coverage: " + ", ".join(sorted(fatal)))


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Vienna real estate scraper")
    parser.add_argument("--require-fresh-purchases", action="store_true", help="Check persisted inventory per publisher")
    parser.add_argument("--purchase-refresh", action="store_true", help="Refresh purchases without cleanup or reports")
    parser.add_argument("--skip-images", action="store_true")
    parser.add_argument("--download-only", action="store_true")
    parser.add_argument("--optimize-only", action="store_true")
    parser.add_argument("--send-to-telegram", action="store_true")
    parser.add_argument("--cleanup", action="store_true")
    parser.add_argument("--buyer-profile", default="owner_occupier")
    depth = parser.add_mutually_exclusive_group()
    depth.add_argument("--quick-scan", action="store_true", help="First page only, without backlog or revalidation")
    depth.add_argument("--deep-scan", action="store_true")
    depth.add_argument("--max-pages", "--max_pages", type=int)
    sources = parser.add_mutually_exclusive_group()
    sources.add_argument("--sources", help="Comma-separated publishers: " + ", ".join(PURCHASE_SOURCES))
    for source in (*PURCHASE_SOURCES, 'genossenschaft'):
        sources.add_argument('--' + source.replace('_', '-') + '-only', dest='sources', action='store_const', const=source)
    args = parser.parse_args(argv)
    if args.max_pages is not None and args.max_pages < 1:
        parser.error("--max-pages must be positive")
    if args.sources is not None:
        args.sources = list(dict.fromkeys(name.strip().replace('-', '_') for name in args.sources.split(',')))
        if any(name not in (*PURCHASE_SOURCES, 'genossenschaft') for name in args.sources):
            parser.error("Unknown publisher. Choose from " + ", ".join((*PURCHASE_SOURCES, 'genossenschaft')))
        if (args.purchase_refresh or args.require_fresh_purchases or args.quick_scan) and 'genossenschaft' in args.sources:
            parser.error("Select purchase publishers for a purchase refresh")
    return args


def recorded(scan):
    """Store one record for each run that reaches the scraping step, whatever its outcome."""
    @wraps(scan)
    def wrapper(args=None):
        scan_run.clear()
        try:
            return scan(args)
        except BaseException as exc:
            scan_run['error'] = (str(exc) or type(exc).__name__)[:300]
            raise
        finally:
            if 'results' in scan_run:
                try:
                    scan_run['mongo'].record_scan_run({
                        'started_at': datetime.fromtimestamp(scan_run['started'], timezone.utc),
                        'finished_at': datetime.now(timezone.utc),
                        'kind': scan_run['kind'],
                        'ok': 'error' not in scan_run,
                        'error': scan_run.get('error'),
                        'new': scan_run.get('new', 0),
                        'updated': scan_run.get('updated', 0),
                        'publishers': {source: {'returned': result['count'],
                                                'saved': scan_run.get('saved', {}).get(source, 0),
                                                # Without a coverage check, the scraper's own verdict, if it gave one.
                                                'healthy': result.get('healthy', result['reported_available'])}
                                       for source, result in scan_run['results'].items()},
                    })
                except Exception as exc:
                    logging.warning("Could not record the scan run (%s)", type(exc).__name__)
            # End MongoDB sessions while PyMongo can still use Python's import machinery.
            if 'mongo' in scan_run:
                try:
                    scan_run.pop('mongo').close()
                except Exception as exc:
                    logging.warning("Could not close the scan client (%s)", type(exc).__name__)
    return wrapper


@recorded
def main(args=None):
    load_address_index()
    args = args or parse_args()
    logging.info("Starting Immo-Wien")
    recovery = args.purchase_refresh
    require_inventory = args.require_fresh_purchases
    refresh_started = time.time()
    config = load_config()
    if not config:
        if recovery or require_inventory:
            raise RuntimeError("Missing refresh configuration")
        logging.error("❌ Cannot proceed without configuration")
        return
    
    if recovery or require_inventory:
        # Buyer preferences belong to the view, not the shared market inventory.
        config = {**config, 'criteria': {}, 'rotate_pages': True}

    # Simplified Telegram error logging setup
    telegram_config = config.get('telegram', {})
    dev_config = telegram_config.get('telegram_dev', {})
    bot_token = os.getenv('TELEGRAM_DEV_BOT_TOKEN') or dev_config.get('bot_token')
    bot_chat_id = os.getenv('TELEGRAM_DEV_CHAT_ID') or dev_config.get('chat_id')

    # Setup Telegram error logging if configured
    if bot_token and bot_chat_id:
        bot = TelegramBot(bot_token, bot_chat_id)
        handler = bot.setup_error_logging(is_dev_channel=True)
        try:
            if handler:
                logging.getLogger().addHandler(handler)
                logging.info("✅ Telegram error logging configured")
        except Exception as e:
            logging.warning(f"⚠️ Failed to setup Telegram error logging: {e}")
    else:
        logging.info("ℹ️ Telegram not configured, skipping error logging setup")
    
    # The handler already pings MongoDB. Do not write a dummy listing or send chat probes.
    mongo = MongoDBHandler(uri=config.get('mongodb_uri'))
    scan_run['mongo'] = mongo
    if mongo.collection is None:
        raise RuntimeError("Scrape could not connect to MongoDB")

    skip_images = args.skip_images or args.quick_scan or recovery
    send_to_telegram = args.send_to_telegram
    run_cleanup = args.cleanup
    from Application.scoring import set_buyer_profile
    set_buyer_profile(args.buyer_profile)

    # Clean up stale/broken listings before scraping to avoid dead links. The
    # comprehensive URL sweep is deliberately limited to the morning run (or
    # an explicit --cleanup) so it cannot rate-limit a source before scraping.
    cleanup_config = config.get('cleanup', {})
    cleanup_enabled = cleanup_config.get('enabled', True)
    should_cleanup = not recovery and not args.quick_scan and should_run_cleanup(cleanup_enabled, run_cleanup)
    max_age_days = cleanup_config.get('max_age_days', 180)
    if should_cleanup:
        # Run comprehensive cleanup first (checks ALL listings for broken URLs)
        comprehensive_cleanup = cleanup_config.get('comprehensive_cleanup', True)
        if comprehensive_cleanup:
            verify_urls = cleanup_url_verification_enabled(cleanup_config, run_cleanup)
            batch_size = cleanup_config.get('cleanup_batch_size', 100)
            comprehensive_cleanup_all_listings(mongo, max_age_days=max_age_days, verify_urls=verify_urls, batch_size=batch_size)

        # Then run deep cleanup (removes invalid data, recalculates scores)
        deep_cleanup = cleanup_config.get('deep_cleanup', True)
        if deep_cleanup:
            deep_cleanup_database(mongo)

        # Finally run regular cleanup (ongoing maintenance for specific sources)
        batch_limit = cleanup_config.get('batch_limit', None)  # None = check all
        aggressive = cleanup_config.get('aggressive', True)
        clean_stale_or_broken_listings(mongo, max_age_days=max_age_days, batch_limit=batch_limit, verify_urls=False, aggressive=aggressive)
    elif cleanup_enabled:
        logging.info("⏭️ Skipping cleanup (not the morning run; pass --cleanup to force)")

    max_pages = args.max_pages or config.get('max_pages', 24)
    if args.quick_scan:
        max_pages = 1
    elif args.deep_scan:
        max_pages = config.get('scan_depth', {}).get('deep_max_pages', max_pages * 2)
    config = {**config, 'quick_scan': args.quick_scan}
    if args.max_pages or args.quick_scan or args.deep_scan:
        for source in PURCHASE_SOURCES:
            config[source] = {**config.get(source, {}), 'max_pages': max_pages}

    scrapers = {
        'willhaben': partial(scrape_willhaben, mongo=mongo),
        'immo_kurier': scrape_immo_kurier,
        'derstandard': scrape_derstandard,
        **{src: partial(scrape_portal, src, mongo) for src in PORTALS},
        'genossenschaft': scrape_genossenschaft,
    }
    selected = args.sources or (PURCHASE_SOURCES if recovery or args.quick_scan else scrapers)
    if not args.sources:
        selected = [source for source in selected if source != 'derstandard']
    scrapers_to_run = [(source, scrapers[source]) for source in selected]
    logging.info("Publishers: %s, max pages: %d", ', '.join(selected), max_pages)

    all_listings: List[Listing] = []
    scraping_results = {}
    # From here the run is recorded, whatever its outcome.
    scan_run.update(results=scraping_results, started=refresh_started,
                    kind='hourly' if args.quick_scan else 'full')
    
    logging.info(f"🔍 Starting parallel scraping of {len(scrapers_to_run)} sources...")
    
    with ThreadPoolExecutor(max_workers=len(scrapers_to_run)) as executor:
        future_to_scraper = {executor.submit(scraper_func, config, max_pages): scraper_name for scraper_name, scraper_func in scrapers_to_run}
        
        for future in as_completed(future_to_scraper):
            scraper_name = future_to_scraper[future]
            try:
                result = future.result()
                listings, source = result[:2]
                source_available = result[2] if len(result) > 2 else True
                scraping_results[source] = {
                    'listings': listings,
                    'count': len(listings),
                    'source_available': source_available,
                    'reported_available': bool(result[2]) if len(result) > 2 else None,
                }
                all_listings.extend(listings)
                if source_available:
                    logging.info(f"✅ {scraper_name} completed: {len(listings)} listings")
                else:
                    logging.warning(
                        f"⚠️ {scraper_name} source unavailable; "
                        f"{len(listings)} listings returned"
                    )
                # Lightweight revalidation of source's active listings
                try:
                    # Scheduled runs rotate detailed refreshes. The daily job handles
                    # withdrawals separately, without delaying every purchase save.
                    if not recovery and not require_inventory and not args.quick_scan:
                        revalidate_scraped_source(mongo, source, source_available)
                except Exception as rev_e:
                    logging.warning(f"   ⚠️ Revalidation failed for {source}: {rev_e}")
            except Exception as e:
                logging.error(f"❌ {scraper_name} failed: {e}")
                scraping_results[scraper_name] = {
                    'listings': [],
                    'count': 0,
                    'source_available': False,
                    'reported_available': False,
                    'error': str(e),
                }
    
    # Initialize Telegram bot for notifications (main channel)
    telegram_bot = None
    coop_bot = None
    if send_to_telegram:
        telegram_config = config.get('telegram', {})
        bot_main_token = os.getenv('TELEGRAM_MAIN_BOT_TOKEN') or telegram_config.get('telegram_main', {}).get('bot_token')
        try:
            telegram_bot = resolve_vienna_telegram_bot(config)
            if telegram_bot:
                logging.info("✅ Telegram Vienna bot initialized for property notifications")
            else:
                logging.warning("⚠️ Telegram Vienna sending requested but bot not configured")
        except Exception as e:
            logging.error(f"❌ Failed to initialize Telegram Vienna bot: {e}")

        coop_channel_id = os.getenv('TELEGRAM_COOP_CHANNEL_ID')
        if bot_main_token and coop_channel_id:
            try:
                coop_bot = TelegramBot(bot_main_token, coop_channel_id)
                logging.info("✅ Telegram co-op bot initialized for Genossenschaft notifications")
            except Exception as e:
                logging.error(f"❌ Failed to initialize Telegram co-op bot: {e}")
    else:
        logging.info("📱 Telegram notifications disabled (use --send-to-telegram to enable)")

    deferred_urls = set()
    all_listings = [ad for ad in all_listings if ready_for_inventory(ad, mongo)]
    if all_listings:
        # Calculate scores for all listings and save to MongoDB
        logging.info(f"💾 Saving {len(all_listings)} listings to MongoDB...")
        
        # Calculate additional ratings for all listings before scoring
        from Application.rating_calculator import calculate_all_ratings
        
        for listing in all_listings:
            # Calculate missing ratings
            ratings = calculate_all_ratings(listing.__dict__)
            listing.potential_growth_rating = ratings['potential_growth_rating']
            listing.renovation_needed_rating = ratings['renovation_needed_rating']
            listing.balcony_terrace = ratings['balcony_terrace']
            listing.floor_level = ratings['floor_level']
            
        
        # Process each listing: save to MongoDB and collect listings scoring above the threshold.
        saved_count = 0
        telegram_sent_count = 0
        high_score_listings = []
        coop_broadcast_candidates = (
            new_coop_candidates(mongo, all_listings)
            if send_to_telegram and coop_bot
            else []
        )

        for listing in all_listings:
            # Calculate score for the listing (always needed for MongoDB storage)
            score = calculate_listing_score(listing, telegram_bot)
            listing.score = score
            if telegram_bot:
                # Co-op listings have their own dedicated channel (broadcast
                # below) and are excluded from the main buy-side channel here
                # regardless of score, so a listing never gets sent to both.
                if listing.is_genossenschaft:
                    logging.info(f"⏭️  Co-op listing ({score:.1f}): {listing.title} - main channel skipped, routed to co-op channel")
                elif score > telegram_bot.min_score_threshold:
                    high_score_listings.append(listing)
                    logging.info(f"🔥 High score listing ({score:.1f}): {listing.title}")
                else:
                    logging.info(f"⏭️  Low score listing ({score:.1f}): {listing.title} - skipping Telegram (threshold: {telegram_bot.min_score_threshold})")
        
        # Save all listings to MongoDB (regardless of score)
        saved_count = save_listings_to_mongodb(all_listings, raise_on_error=True, deferred_urls=deferred_urls)
        high_score_listings = [ad for ad in high_score_listings if ad.url not in deferred_urls]

        # Broadcast new co-op units to the dedicated Genossenschaft channel,
        # independent of the main channel's score threshold.
        if coop_bot and coop_broadcast_candidates:
            # Collapse same-run cross-source duplicates (Willhaben + Bauträger-direct
            # for the same physical unit) before broadcasting — the xsrc dedup inside
            # save_listings_to_mongodb() only prevents duplicate DB rows, it doesn't
            # stop this loop from sending two Telegram messages for one unit.
            coop_broadcast_candidates = distinct_units(coop_broadcast_candidates, compute_xsrc_fingerprint)

            coop_sent_count = 0
            for listing in coop_broadcast_candidates:
                if send_coop_listing(
                    listing,
                    coop_bot,
                    mongo,
                    COOP_CHANNEL,
                    url_validator=validate_url,
                    message_formatter=format_coop_message,
                ):
                    coop_sent_count += 1
            logging.info(f"📱 Sent {coop_sent_count}/{len(coop_broadcast_candidates)} co-op channel notifications")

        score_threshold = 40  # Default threshold
        if config and 'telegram' in config:
            score_threshold = config['telegram'].get('min_score_threshold', 40)
        
        logging.info(f"\n🎉 Found {len(all_listings)} total listings!")
        logging.info(f"💾 {saved_count} listings saved to MongoDB")
        logging.info(f"📱 {len(high_score_listings)} listings with score > {score_threshold}")
        
        # Scheduled logs only need the aggregate counts above.
        if not recovery and not require_inventory and not args.quick_scan:
            for listing in all_listings:
                print_listing_summary(asdict(listing))

        # Overall statistics
        if not skip_images:
            if download_images_for_listings() > 0:
                optimize_images()
        
        # Send filtered Vienna notifications for high-score listings only (if enabled).
        if send_to_telegram and telegram_bot and high_score_listings:
            logging.info(f"📱 Sending {len(high_score_listings)} high-score notifications to Telegram...")
            telegram_sent_count = send_vienna_listings(high_score_listings, telegram_bot, mongo)
            logging.info(f"📱 Sent {telegram_sent_count}/{len(high_score_listings)} Telegram notifications")
        elif not send_to_telegram:
            logging.info("📱 Telegram notifications skipped (use --send-to-telegram to enable)")
    
    else:
        logging.info("❌ No listings found matching your criteria.")
        logging.info("💡 Consider adjusting your criteria in config.json")
    
    if recovery or require_inventory:
        # Record each publisher's outcome before a run-wide check can end the run.
        check_purchase_coverage(mongo, scraping_results, refresh_started, deferred_urls)
        if recovery and not args.quick_scan and not mongo.has_purchase_observation(
                refresh_started, [ad.url for ad in all_listings]):
            raise RuntimeError("No current purchase observations after refresh")
        if not mongo.has_purchase_observation(refresh_started - 86400):
            raise RuntimeError("No current purchase observations in the last day")

    logging.info("\n✅ Integrated Immo-Wien Main Job Completed")
    logging.info("=" * 60)

    dev_bot_token = os.getenv('TELEGRAM_DEV_BOT_TOKEN')
    dev_bot_chat_id = os.getenv('TELEGRAM_DEV_CHAT_ID')
    if dev_bot_token and dev_bot_chat_id:
        try:
            dev_bot = TelegramBot(dev_bot_token, dev_bot_chat_id)
            check_and_alert_rejection_rate(mongo, dev_bot, threshold=10.0)
        except Exception as e:
            logging.warning(f"⚠️ Failed to send rejection rate alert: {e}")

if __name__ == "__main__":
    args = parse_args()
    if args.download_only:
        logging.info("📸 Running image download only...")
        download_images_for_listings()
        optimize_images()
    elif args.optimize_only:
        logging.info("🔧 Running image optimization only...")
        optimize_images()
    else:
        main(args)
