import json
import math
import os
import time
import html
import requests
import pymongo
import glob
import threading
from itertools import chain
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from dataclasses import asdict

from Application.scraping.willhaben_scraper import WillhabenScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.genossenschaft_scraper import scrape_all as scrape_all_genossenschaft
from Application.analyzer import StructuredAnalyzer
from Integration.mongodb_handler import MongoDBHandler, is_valid_listing_data
from Integration.telegram_bot import TelegramBot
from Application.helpers.utils import (
    DEFAULT_IMMO_KURIER_SEARCH_URL,
    format_currency,
    format_walking_time,
    ViennaDistrictHelper,
    load_config,
    get_walking_times,
    smart_sleep,
)
from Application.scraping.purchase_quality import auction_ad, observation_seconds, purchase_key, timestamp_seconds
from Application.helpers.listing_validator import filter_valid_listings, get_validation_stats, compute_content_fingerprint, compute_content_fingerprint_v2, compute_xsrc_fingerprint, validate_url
from Application.helpers.geocoding import geocode_listing, ViennaGeocoder
from Domain.location import Coordinates
from Application.feasibility import derive_profile_fields
from Application.coop_format import format_coop_message
from Application.cleanup import deep_cleanup_database, comprehensive_cleanup_all_listings, clean_stale_or_broken_listings, check_and_alert_rejection_rate, mark_taken_listings
from Application.telegram_delivery import (
    COOP_CHANNEL,
    preserve_delivery_state,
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


def compute_coordinate_precision_m(coordinate_source):
    """Confidence radius in meters for a given coordinate_source tier."""
    return {"exact": 10, "landmark": 200}.get(coordinate_source)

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

def test_system_components(config):
    """Test all system components before running main job"""
    logging.info("🧪 Testing system components...")
    
    # Test MongoDB connection
    try:
        mongo = MongoDBHandler(uri=config.get('mongodb_uri'))
        test_doc = {"test": "connection", "timestamp": time.time()}
        mongo.collection.insert_one(test_doc)
        found = mongo.collection.find_one({"test": "connection"})
        mongo.collection.delete_one({"test": "connection"})
        if found:
            logging.info("✅ MongoDB connection successful!")
            mongo_ok = True
        else:
            logging.error("❌ MongoDB test document not found!")
            mongo_ok = False
    except Exception as e:
        logging.error(f"❌ MongoDB connection failed: {e}")
        mongo_ok = False
    
    # Test Structured Analyzer
    try:
        analyzer = StructuredAnalyzer(
            api_key=config.get('openai_api_key'),
            model=config.get('openai_model', 'gpt-4o-mini')
        )
        analyzer_ok = analyzer.is_available()
        if analyzer_ok:
            logging.info("✅ Structured Analyzer available!")
        else:
            logging.warning("⚠️  Structured Analyzer not available - will use fallback")
    except Exception as e:
        logging.error(f"❌ Structured Analyzer error: {e}")
        analyzer_ok = False
    
    # Test Telegram Bots
    telegram_ok = False
    telegram_config = config.get('telegram', {})
    
    # Test main Telegram bot
    if os.getenv('TELEGRAM_MAIN_BOT_TOKEN') and os.getenv('TELEGRAM_MAIN_CHAT_ID'):
        bot_token = os.getenv('TELEGRAM_MAIN_BOT_TOKEN')
        bot_chat_id = os.getenv('TELEGRAM_MAIN_CHAT_ID')
        bot = TelegramBot(bot_token, bot_chat_id)
        telegram_ok = bot.test_connection()
    elif telegram_config.get('telegram_main', {}).get('bot_token') and telegram_config.get('telegram_main', {}).get('chat_id'):
        try:
            main_config = telegram_config['telegram_main']
            bot = TelegramBot(main_config['bot_token'], main_config['chat_id'])
            telegram_ok = bot.test_connection()
            if telegram_ok:
                logging.info("✅ Telegram main bot connection successful!")
            else:
                logging.warning("⚠️  Telegram main bot connection failed")
        except Exception as e:
            logging.error(f"❌ Telegram main bot error: {e}")
    else:
        logging.warning("⚠️  Telegram main bot not configured")
    
    # Test dev Telegram bot
    if os.getenv('TELEGRAM_DEV_BOT_TOKEN') and os.getenv('TELEGRAM_DEV_CHAT_ID'):
        bot_token = os.getenv('TELEGRAM_DEV_BOT_TOKEN')
        bot_chat_id = os.getenv('TELEGRAM_DEV_CHAT_ID')
        dev_bot = TelegramBot(bot_token, bot_chat_id)
        dev_ok = dev_bot.test_connection()
    elif telegram_config.get('telegram_dev', {}).get('bot_token') and telegram_config.get('telegram_dev', {}).get('chat_id'):
        try:
            dev_config = telegram_config['telegram_dev']
            dev_bot = TelegramBot(dev_config['bot_token'], dev_config['chat_id'])
            dev_ok = dev_bot.test_connection()
            if dev_ok:
                logging.info("✅ Telegram dev bot connection successful!")
            else:
                logging.warning("⚠️  Telegram dev bot connection failed")
        except Exception as e:
            logging.error(f"❌ Telegram dev bot error: {e}")
    else:
        logging.warning("⚠️  Telegram dev bot not configured")
    
    return {
        'mongodb': mongo_ok,
        'analyzer': analyzer_ok,
        'telegram': telegram_ok
    }

def download_images_for_listings(mongo_uri: str = "mongodb://localhost:27017/", db_name: str = "immo", collection_name: str = "listings"):
    """Download images for listings that have image_url but no minio_image_path"""
    logging.info("📸 Starting image download process...")
    
    # MongoDB connection
    client = pymongo.MongoClient(mongo_uri)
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

    district = listing.get('bezirk', 'Unknown')
    district_name = ViennaDistrictHelper.get_district_name(district)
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
    
    print(f"\n🏠 [{source}] {district} ({district_name}) - {price}")
    print(f"   📍 {listing.get('address', 'N/A')}")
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


_DETAIL_PREFIXES = {
    'willhaben': ('https://www.willhaben.at/iad/immobilien/d/',),
    'immo_kurier': ('https://www.dibeo.at/expose/',),
    'derstandard': ('https://immobilien.derstandard.at/detail/',
                    'https://immobilien.derstandard.at/immobiliendetail/',
                    'https://immobilien.derstandard.at/immobiliensuche/neubau/detail/'),
}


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
            if not isinstance(url, str) or not url.startswith(_DETAIL_PREFIXES[source]) or auction_ad(url, None):
                continue
            if url in attempted:
                continue
            attempted.add(url)
            smart_sleep(1)
            try:
                ad = scraper.scrape_single_listing(url)
            except requests.RequestException as exc:
                logging.warning("Detail request failed for %s (%s), queued for retry", source, type(exc).__name__)
                continue
            # Use a single checked detail page for both fields. Never splice in a stale price.
            if not ad or ad.url != url or ad.validated_url != url or ad.is_genossenschaft or auction_ad(url, ad.title):
                continue
            if is_valid_listing_data(vars(ad), require_purchase_fields=True)[0] and scraper.meets_criteria(ad):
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
    if reachable:
        retry_partial_purchases(scraper, source, listings)
    return listings, source, bool(available and getattr(scraper, 'source_available', True))


def scrape_willhaben(config: Dict, max_pages: int) -> Tuple[List[Listing], str, bool]:
    scraper = WillhabenScraper(config=config)
    scraper.rotate_pages = config.get('rotate_pages', False)
    settings = config.get('willhaben', {})
    url = settings.get('search_url', 'https://www.willhaben.at/iad/immobilien/eigentumswohnung/wien')
    listings = scraper.scrape_search_agent_page(url, max_pages=settings.get('max_pages', max_pages))
    return _finish_search(scraper, 'willhaben', listings)


def scrape_immo_kurier(config: Dict, max_pages: int) -> Tuple[List[Listing], str, bool]:
    scraper = ImmoKurierScraper(config=config)
    scraper.rotate_pages = config.get('rotate_pages', False)
    settings = config.get('immo_kurier', {})
    url = settings.get('search_url', DEFAULT_IMMO_KURIER_SEARCH_URL)
    listings = scraper.scrape_search_results(url, max_pages=settings.get('max_pages', max_pages))
    return _finish_search(scraper, 'immo_kurier', listings)


def scrape_derstandard(config: Dict, max_pages: int) -> Tuple[List[Listing], str, bool]:
    """Scrape derStandard listings"""
    logging.info("🔍 Starting derStandard scraping...")
    try:
        scraper = DerStandardScraper(config=config, use_selenium=True)
        scraper.rotate_pages = config.get('rotate_pages', False)
        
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
        return [], "derstandard", False


def revalidate_scraped_source(
    mongo,
    source: str,
    source_available: bool = True,
) -> None:
    """Revalidate listings only when the source responded successfully."""
    if not source_available:
        logging.warning(f"⏭️ Skipping revalidation for unavailable {source} source")
        return

    source_enum_map = {
        'willhaben': 'willhaben',
        'immo_kurier': 'immo_kurier',
        'derstandard': 'derstandard',
    }
    source_enum = source_enum_map.get(source, source)
    rev_stats = mark_taken_listings(mongo, source_filter=[source_enum])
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
    # Calculate price per m² if both price and area are available
    if listing.price_total and listing.area_m2 and not listing.price_per_m2:
        listing.price_per_m2 = listing.price_total / listing.area_m2
    
    if not listing.is_genossenschaft and listing.ubahn_walk_source != 'listing':
        listing.ubahn_walk_minutes = None
    if listing.bezirk and not listing.school_walk_minutes:
        _, listing.school_walk_minutes = get_walking_times(listing.bezirk)

    return listing

def _persist_profile_scores(mongodb_handler, listing_dict: dict) -> None:
    """Compute and persist per-profile scores for a listing.

    Best-effort: a single failing profile must not block the scrape.
    """
    try:
        from Application.profile_scoring import score_all_profiles
        all_scores = score_all_profiles(listing_dict)
        if all_scores and listing_dict.get('_id') is not None:
            mongodb_handler.update_profile_scores(listing_dict['_id'], all_scores)
    except Exception as e:
        logging.warning(f"_persist_profile_scores failed for {listing_dict.get('url', '<no-url>')}: {e}")


def can_reactivate(existing: Dict, listing: Listing) -> bool:
    """Only reuse the scraper's validation of this exact URL and a newer observation."""
    if not listing.url or listing.validated_url != listing.url:
        return False
    observed = observation_seconds(listing.processed_at)
    if observed is None:
        return False
    if existing.get('taken_at') is not None:
        taken = timestamp_seconds(existing['taken_at'])
        if taken is None or taken >= observed:
            return False
    return True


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


def save_listings_to_mongodb(listings: List[Listing], mongo_uri: Optional[str] = None,
                            db_name: str = "immo", collection_name: str = "listings") -> int:
    """Save listings to MongoDB with deduplication"""
    if not listings:
        return 0

    try:
        # Keep the save target aligned with cleanup and CI's configured database.
        mongo_uri = mongo_uri or load_config().get('mongodb_uri') or "mongodb://localhost:27017/"
        from Integration.mongodb_handler import MongoDBHandler, handle_fingerprint_match
        from types import SimpleNamespace
        mongodb_handler = MongoDBHandler(uri=mongo_uri, db_name=db_name, collection_name=collection_name)

        client = pymongo.MongoClient(mongo_uri)
        db = client[db_name]
        collection = db[collection_name]

        collection.create_index([("content_fingerprint", 1), ("source_enum", 1)])

        saved_count = 0
        duplicate_count = 0

        for listing in listings:
            # Direct save callers can bypass the pre-scoring check in main().
            if not ready_for_inventory(listing, mongodb_handler):
                continue
            listing = normalize_listing_schema(listing)
            listing_dict = asdict(listing)
            listing_dict.pop('validated_url', None)
            # `asdict` keeps Enum instances intact. MongoDB cannot encode the
            # source Enum, and a missing source_enum makes downstream dedup and
            # dashboard filters disagree about the document's source.
            for field in ('source', 'source_enum'):
                value = listing_dict.get(field)
                if hasattr(value, 'value'):
                    listing_dict[field] = value.value
            if not listing_dict.get('source_enum'):
                listing_dict['source_enum'] = listing_dict.get('source')
            if not listing_dict.get('is_genossenschaft'):
                # Invalid supplied times have already been staged for a retry.
                supplied = listing_dict.get('processed_at')
                listing_dict['processed_at'] = time.time() if supplied is None else timestamp_seconds(supplied)
                listing_dict['first_scraped_at'] = listing_dict['processed_at']
            listing_dict = derive_profile_fields(listing_dict)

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
                    existing_xsrc = collection.find_one({"content_fingerprint_xsrc": xfp})
                    if existing_xsrc:
                        if (listing_dict.get('coop_source') == 'bautraeger_direct'
                                and existing_xsrc.get('coop_source') == 'willhaben'):
                            listing_dict['content_fingerprint'] = compute_content_fingerprint(listing_dict)
                            listing_dict['_id'] = existing_xsrc['_id']
                            listing_dict = preserve_delivery_state(existing_xsrc, listing_dict)
                            collection.replace_one({"_id": existing_xsrc['_id']}, listing_dict)
                        logging.info(f"🚫 Skipping cross-source co-op duplicate: {xfp}")
                        duplicate_count += 1
                        continue

            fingerprint = compute_content_fingerprint_v2(listing_dict)
            listing_dict['content_fingerprint'] = fingerprint
            source_enum = listing_dict.get('source_enum', listing_dict.get('source', ''))

            existing_by_url = collection.find_one({"url": listing.url})

            if existing_by_url:
                listing_dict['_id'] = existing_by_url['_id']
                listing_dict['listing_status'] = existing_by_url.get('listing_status', 'active')
                listing_dict['taken_at'] = existing_by_url.get('taken_at')

                old_price = existing_by_url.get('price_total')
                new_price = listing_dict.get('price_total')
                price_history = list(existing_by_url.get('price_history', []))
                if new_price is not None and old_price is not None and new_price != old_price:
                    from datetime import datetime
                    price_history.append({'price_total': old_price, 'recorded_at': datetime.utcnow()})
                listing_dict['price_history'] = price_history
                if not listing_dict.get('is_genossenschaft'):
                    listing_dict['first_scraped_at'] = (existing_by_url.get('first_scraped_at')
                                                        or existing_by_url.get('processed_at')
                                                        or listing_dict['processed_at'])
                    if not listing_dict.get('coordinates') and existing_by_url.get('coordinates'):
                        for field in ('coordinates', 'coordinate_source', 'coordinate_precision_m', 'landmark_hint'):
                            listing_dict[field] = existing_by_url.get(field)

                listing_dict = preserve_delivery_state(existing_by_url, listing_dict)
                selector = {"_id": existing_by_url['_id']}
                if not listing_dict.get('is_genossenschaft'):
                    # Do not overwrite a withdrawal racing the read/replace pair.
                    for field in ('listing_status', 'url_is_valid', 'taken_at', 'processed_at'):
                        selector[field] = existing_by_url.get(field)
                    if listing_dict['listing_status'] == 'taken' or listing_dict.get('url_is_valid') is False:
                        if can_reactivate(existing_by_url, listing):
                            listing_dict.update(listing_status='active', taken_at=None, url_is_valid=True)
                if not collection.replace_one(selector, listing_dict).matched_count:
                    continue
                duplicate_count += 1
                logging.debug(f"🔄 Updated existing listing: {listing.title}")
                _persist_profile_scores(mongodb_handler, listing_dict)
            else:
                existing_by_fingerprint = collection.find_one(
                    {"content_fingerprint": fingerprint, "source_enum": source_enum}
                )
                # A rounded-area fingerprint can match a different flat in the same building.
                if (existing_by_fingerprint and not listing_dict.get('is_genossenschaft')
                        and purchase_key(existing_by_fingerprint) != purchase_key(listing_dict)):
                    existing_by_fingerprint = None
                if existing_by_fingerprint:
                    logging.info(f"🚫 Skipping duplicate by content fingerprint: {listing.title} (URL: {listing.url})")
                    duplicate_count += 1
                    prior_precision = compute_coordinate_precision_m(listing_dict.get('coordinate_source'))
                    geocoded = geocode_listing(listing_dict)
                    if geocoded.get('coordinate_source') != 'none' and not existing_by_fingerprint.get('coordinates'):
                        new_precision = compute_coordinate_precision_m(geocoded.get('coordinate_source'))
                        listing_dict['coordinate_precision_m'] = new_precision
                        mongodb_handler.update_listing_coordinates(listing_dict['url'], geocoded)
                        if new_precision is not None and (prior_precision is None or new_precision < prior_precision):
                            # Precision improved (e.g. landmark -> exact): recompute
                            # walk-distance calcs that were based on the coarser fix.
                            coords_dict = geocoded.get('coordinates')
                            if coords_dict:
                                coords = Coordinates(coords_dict['lat'], coords_dict['lon'])
                                geocoding_handler = ViennaGeocoder()
                                listing_dict['school_walk_minutes'] = geocoding_handler.get_school_walk_minutes(coords)

                    purchase = not listing_dict.get('is_genossenschaft')
                    if purchase and not can_reactivate(existing_by_fingerprint, listing):
                        continue
                    update_payload = handle_fingerprint_match(existing_by_fingerprint, listing_dict)
                    if purchase:
                        update_payload['first_scraped_at'] = (existing_by_fingerprint.get('first_scraped_at')
                                                              or existing_by_fingerprint.get('processed_at')
                                                              or listing_dict['processed_at'])
                        for field in ('processed_at', 'ubahn_walk_minutes', 'ubahn_walk_source'):
                            update_payload[field] = listing_dict.get(field)
                        # A repost may be the only working link to the same property.
                        update_payload.update(url=listing.url, url_is_valid=True)
                    if update_payload:
                        collection.update_one({"_id": existing_by_fingerprint["_id"],
                                               "taken_at": existing_by_fingerprint.get('taken_at')},
                                              {"$set": update_payload})
                    continue
                result = collection.insert_one(listing_dict)
                listing_dict['_id'] = result.inserted_id
                saved_count += 1
                logging.debug(f"💾 Saved new listing: {listing.title}")
                _persist_profile_scores(mongodb_handler, listing_dict)

                prior_precision = compute_coordinate_precision_m(listing_dict.get('coordinate_source'))
                geocoded = geocode_listing(listing_dict)
                if geocoded.get('coordinate_source') != 'none':
                    new_precision = compute_coordinate_precision_m(geocoded.get('coordinate_source'))
                    listing_dict['coordinate_precision_m'] = new_precision
                    mongodb_handler.update_listing_coordinates(listing_dict['url'], geocoded)
                    if new_precision is not None and (prior_precision is None or new_precision < prior_precision):
                        # Precision improved (e.g. landmark -> exact): recompute
                        # walk-distance calcs that were based on the coarser fix.
                        coords_dict = geocoded.get('coordinates')
                        if coords_dict:
                            coords = Coordinates(coords_dict['lat'], coords_dict['lon'])
                            geocoding_handler = ViennaGeocoder()
                            listing_dict['school_walk_minutes'] = geocoding_handler.get_school_walk_minutes(coords)

        mongodb_handler.close()
        client.close()
        
        logging.info(f"💾 MongoDB save complete: {saved_count} new, {duplicate_count} updated")
        return saved_count
        
    except Exception as e:
        logging.error(f"❌ Error saving to MongoDB: {e}")
        if 'mongodb_handler' in dir():
            mongodb_handler.close()
        return 0


def check_purchase_coverage(mongo, results, started):
    """Report partial outages even when another portal saved fresh homes."""
    missing = []
    for source, result in results.items():
        if source not in _DETAIL_PREFIXES:
            continue
        urls = [ad.url for ad in result['listings'] if not ad.is_genossenschaft
                and not auction_ad(ad.url, ad.title)
                and is_valid_listing_data(vars(ad), require_purchase_fields=True)[0]]
        # An entirely cached search is healthy only during the daily detail cooldown.
        healthy = result['source_available'] and (bool(urls) or not result['listings'])
        if healthy:
            healthy = mongo.has_purchase_observation(
                started if urls else started - 86400, urls or None, source=source)
        logging.info("Purchase coverage %s: %d observations, healthy=%s", source, len(urls), healthy)
        if not healthy:
            missing.append(source)
    if missing:
        raise RuntimeError("Incomplete purchase coverage: " + ", ".join(sorted(missing)))


def main():
    """Main function to run the integrated property scraper"""
    logging.info("🚀 Starting Integrated Immo-Scouter Main Job")
    logging.info("=" * 60)
    
    import sys
    recovery = "--purchase-refresh" in sys.argv
    require_inventory = "--require-fresh-purchases" in sys.argv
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

    # Test system components
    # Recovery runs use the real database operation below as their health check.
    # Avoid the normal integration self-test that writes a sentinel and sends chat pings.
    component_status = None if recovery else test_system_components(config)
    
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
    
    # Check MongoDB status
    if component_status is not None and not component_status['mongodb']:
        if require_inventory:
            raise RuntimeError("Purchase scrape could not connect to MongoDB")
        logging.error("❌ MongoDB is required but not working. Please fix the connection.")
        return
    
    # Initialize MongoDB handler
    mongo = MongoDBHandler(uri=config.get('mongodb_uri'))
    
    skip_images = "--skip-images" in sys.argv
    willhaben_only = "--willhaben-only" in sys.argv
    immo_kurier_only = "--immo-kurier-only" in sys.argv
    derstandard_only = "--derstandard-only" in sys.argv
    genossenschaft_only = "--genossenschaft-only" in sys.argv
    send_to_telegram = "--send-to-telegram" in sys.argv
    deep_scan = "--deep-scan" in sys.argv
    quick_scan = "--quick-scan" in sys.argv
    run_cleanup = "--cleanup" in sys.argv
    
    # Parse buyer profile from command line arguments
    buyer_profile = "owner_occupier"  # Default to Owner Occupier profile
    for i, arg in enumerate(sys.argv):
        if arg == "--buyer-profile" and i + 1 < len(sys.argv):
            buyer_profile = sys.argv[i + 1]
        elif arg.startswith("--buyer-profile="):
            buyer_profile = arg.split("=", 1)[1]
    
    # Set the buyer profile for scoring
    from Application.scoring import set_buyer_profile
    set_buyer_profile(buyer_profile)

    # Clean up stale/broken listings before scraping to avoid dead links. The
    # comprehensive URL sweep is deliberately limited to the morning run (or
    # an explicit --cleanup) so it cannot rate-limit a source before scraping.
    cleanup_config = config.get('cleanup', {})
    cleanup_enabled = cleanup_config.get('enabled', True)
    should_cleanup = not recovery and should_run_cleanup(cleanup_enabled, run_cleanup)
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

    # CLI override for crawl depth
    cli_max_pages = None
    for i, arg in enumerate(sys.argv):
        if arg in ("--max-pages", "--max_pages") and i + 1 < len(sys.argv):
            try:
                cli_max_pages = int(sys.argv[i + 1])
            except ValueError:
                logging.warning(f"⚠️ Invalid --max-pages value: {sys.argv[i + 1]}")
        elif arg.startswith("--max-pages="):
            try:
                cli_max_pages = int(arg.split("=", 1)[1])
            except ValueError:
                logging.warning(f"⚠️ Invalid --max-pages value: {arg}")

    max_pages = cli_max_pages or config.get('max_pages', 24)

    scan_depth_config = config.get('scan_depth', {})
    if quick_scan:
        quick_pages = scan_depth_config.get('quick_max_pages', max(2, max_pages // 2))
        max_pages = min(max_pages, quick_pages)
        logging.info(f"⏩ Quick scan enabled: limiting sources to {max_pages} pages each")
    elif deep_scan:
        deep_pages = scan_depth_config.get('deep_max_pages', max_pages * 2)
        if deep_pages > max_pages:
            max_pages = deep_pages
        logging.info(f"🔎 Deep scan enabled: crawling up to {max_pages} pages per source")
    if cli_max_pages or quick_scan or deep_scan:
        for source in _DETAIL_PREFIXES:
            config[source] = {**config.get(source, {}), 'max_pages': max_pages}
    logging.info(f"📋 Max pages per source: {max_pages}")
    
    # Log scraping configuration
    scraping_config = config.get('scraping', {})
    logging.info(f"📋 Scraping configuration:")
    logging.info(f"   Timeout: {scraping_config.get('timeout', 30)}s")
    logging.info(f"   Delay between requests: {scraping_config.get('delay_between_requests', 1)}s")
    logging.info(f"   Selenium wait time: {scraping_config.get('selenium_wait_time', 10)}s")
    
    criteria = config.get('criteria', {})
    logging.info(f"📋 Using {len(criteria)} criteria:")
    for key, value in criteria.items():
        logging.info(f"   {key}: {value}")
    
    scrapers_to_run = []
    if willhaben_only:
        scrapers_to_run.append(('willhaben', scrape_willhaben))
    elif immo_kurier_only:
        scrapers_to_run.append(('immo_kurier', scrape_immo_kurier))
    elif derstandard_only:
        scrapers_to_run.append(('derstandard', scrape_derstandard))
    elif genossenschaft_only:
        scrapers_to_run.append(('genossenschaft', scrape_genossenschaft))
    else:
        scrapers_to_run.extend([
            ('willhaben', scrape_willhaben),
            ('immo_kurier', scrape_immo_kurier),
            ('derstandard', scrape_derstandard),
        ])
        if not recovery:
            scrapers_to_run.append(('genossenschaft', scrape_genossenschaft))
    
    all_listings: List[Listing] = []
    scraping_results = {}
    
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
                    if not recovery and not require_inventory:
                        revalidate_scraped_source(mongo, source, source_available)
                except Exception as rev_e:
                    logging.warning(f"   ⚠️ Revalidation failed for {source}: {rev_e}")
            except Exception as e:
                logging.error(f"❌ {scraper_name} failed: {e}")
                scraping_results[scraper_name] = {
                    'listings': [],
                    'count': 0,
                    'source_available': False,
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
            
            logging.info(f"📊 Calculated ratings for {listing.title}: Growth={ratings['potential_growth_rating']}, Renovation={ratings['renovation_needed_rating']}, Balcony={ratings['balcony_terrace']}, Floor={ratings['floor_level']}")
        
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
            else:
                # If no Telegram bot, still calculate score for UI display and MongoDB storage
                logging.info(f"📊 Listing score ({score:.1f}): {listing.title}")
        
        # Save all listings to MongoDB (regardless of score)
        saved_count = save_listings_to_mongodb(all_listings)

        # Broadcast new co-op units to the dedicated Genossenschaft channel,
        # independent of the main channel's score threshold.
        if coop_bot and coop_broadcast_candidates:
            # Collapse same-run cross-source duplicates (Willhaben + Bauträger-direct
            # for the same physical unit) before broadcasting — the xsrc dedup inside
            # save_listings_to_mongodb() only prevents duplicate DB rows, it doesn't
            # stop this loop from sending two Telegram messages for one unit.
            deduped = {}
            for listing in coop_broadcast_candidates:
                key = compute_xsrc_fingerprint(listing) or listing.url
                current = deduped.get(key)
                if current is None or (listing.coop_source == 'bautraeger_direct' and current.coop_source == 'willhaben'):
                    deduped[key] = listing
            coop_broadcast_candidates = list(deduped.values())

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
        
        logging.info("\n📋 INTEGRATED LISTINGS SUMMARY:")
        logging.info("=" * 60)
        
        for i, listing in enumerate(all_listings, 1):
            logging.info(f"\n[{i}/{len(all_listings)}]")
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
    
    if require_inventory and not mongo.has_purchase_observation(refresh_started - 86400):
        raise RuntimeError("No current purchase observations in the last day")
    if recovery and not mongo.has_purchase_observation(refresh_started, [ad.url for ad in all_listings]):
        raise RuntimeError("No current purchase observations after refresh")

    if recovery or require_inventory:
        check_purchase_coverage(mongo, scraping_results, refresh_started)

    logging.info("\n✅ Integrated Immo-Scouter Main Job Completed")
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
    import argparse
    
    parser = argparse.ArgumentParser(description="Integrated Immo-Scouter: Vienna Real Estate Scraper with Parallel Processing")
    parser.add_argument("--require-fresh-purchases", action="store_true", help="Fail a scheduled run if no purchases were observed in the last day")
    parser.add_argument("--purchase-refresh", action="store_true", help="Recover a missed purchase scrape without cleanup or reports")
    parser.add_argument("--skip-images", action="store_true", help="Skip image downloading and optimization")
    parser.add_argument("--download-only", action="store_true", help="Only download images (skip scraping)")
    parser.add_argument("--optimize-only", action="store_true", help="Only optimize existing images (skip scraping)")
    parser.add_argument("--max-pages", type=int, help="Override the search page budget for every purchase source")
    parser.add_argument("--willhaben-only", action="store_true", help="Only scrape Willhaben")
    parser.add_argument("--immo-kurier-only", action="store_true", help="Only scrape Immo Kurier")
    parser.add_argument("--derstandard-only", action="store_true", help="Only scrape derStandard")
    parser.add_argument("--send-to-telegram", action="store_true", help="Send property notifications to Telegram (disabled by default)")
    
    args = parser.parse_args()
    
    if args.download_only:
        logging.info("📸 Running image download only...")
        download_images_for_listings()
        optimize_images()
    elif args.optimize_only:
        logging.info("🔧 Running image optimization only...")
        optimize_images()
    else:
        main()
