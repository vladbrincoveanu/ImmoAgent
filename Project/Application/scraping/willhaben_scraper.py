import requests
import json
import time
import re
from urllib.parse import urlparse, urlencode, parse_qs, urlunparse
from datetime import datetime
from typing import Dict, List, Optional, Any, Tuple
from bs4 import BeautifulSoup
from dataclasses import dataclass

from Domain.listing import ComparableContribution, ContributionEstimate, Listing, OriginalContribution
from Application.coop_contributions import estimate_contribution, provider_name
from Application.helpers.listing_validator import validated_detail_url
from Application.rating_calculator import calculate_balcony_terrace, calculate_floor_level
from Application.scraping.purchase_scan import PurchaseScraper, search_pages
from Application.scraping.willhaben_rate import paced_session, WillhabenPaused
from Application.scraping.living_area import willhaben_area
from Application.scraping.ad_photos import ad_photos
from Application.scraping.willhaben_private_coop import MAX_DETAIL_FETCHES_PER_POLL
from Application.scraping.purchase_quality import AVAILABLE_DATE, advertised_agency, set_advertised_walk, willhaben_advert_details
from Domain.location import Coordinates
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler
from Application.helpers.mortgage import MortgageCalculator
import logging
from Application.helpers.utils import get_walking_times, estimate_betriebskosten, smart_sleep
from Application.helpers.vienna_addresses import described_address, headline_building
from Application.scraping.energy_certificate import advertised_energy
from Application.scraping.purchase_quality import willhaben_purchase_body
from Application.scraping.field_extractors import (
    apply_bank_score,
    extract_lift_present, extract_facade_renovated,
    extract_parifizierung_complete, extract_roof_renovated,
    extract_kitchen_included, extract_window_type,
    extract_ruecklage_eur_month, extract_sonderumlage_risk,
    extract_doppelmakler, extract_maklerprovision_pct,
    extract_document_urls, extract_is_genossenschaft, extract_bautraeger,
    extract_is_private_coop_transfer, extract_seller_type,
)

logger = logging.getLogger(__name__)


_RECURRING = r'(?:\w*(?:jährlich|jaehrlich|monatlich|wöchentlich|woechentlich|quartalsweise)|mtl\.?|p\.\s*[am]\.)'
_EURO_AMOUNT = r'[0-9](?:[0-9., ]{0,18}[0-9])?(?:\s*k\b)?(?=euro?\b|(?!\w|[.,][0-9]))'
_EURO_SUFFIX = r' *(?:,[-–])? *(?:€|euro?\b)?'
_ESTIMATE = r'(?:ca\.?|circa|rund|etwa|voraussichtlich|ungefähr|geschätzt)'
_HISTORICAL = r'\b(?:ursprünglich\w*|damals|damalig\w*|ehemalig\w*|bei (?:meinem|unserem) einzug)\b'
_ORIGINAL_SHARE = re.compile(
    rf'^ *(?:genossenschaftsanteil|finanzierungsbeitrag) *: *ursprünglich +({_EURO_AMOUNT}) *(?:€|euro?) *$', re.M)
_CONTRIBUTION_LABEL = r'\b(?:finanzierungsbeitrag|genossenschafts?[ -]?(?:anteil|beitrag)|eigenmittel(?:anteil)?)\b'
_UNKNOWN_CONTRIBUTION = (r'auf anfrage|(?:(?:ist|sind) )?(?:noch )?(?:nicht bekannt|unbekannt)'
                         r'|(?:wird|werden) (?:noch )?bekannt ?gegeben')
_TRANSFER_CONTRIBUTION = re.compile(
    rf'(?P<period>\b{_RECURRING}(?:e[mnrs]?)? +)?'
    rf'(?P<prefix>\b{_ESTIMATE}(?:e[mnrs]?)? +)?'
    rf'{_CONTRIBUTION_LABEL}'
    r'\s*:?\s*(?:beträgt\s+|in höhe von\s+|von\s+)?(?:aktuell\s+)?'
    rf'(?P<estimate>{_ESTIMATE})?\s*'
    rf'(?:€|euro?)?\s*(?P<amount>{_EURO_AMOUNT}){_EURO_SUFFIX}'
    rf'(?:\s*(?:[-–—]|bis)\s*(?:€|euro?)?\s*(?P<upper>{_EURO_AMOUNT}){_EURO_SUFFIX})?'
    rf'(?P<suffix> *\(? *{_ESTIMATE}(?!\w)\)?)?'
)


def _is_blocked_page(content: str) -> Tuple[bool, str]:
    """Advertising scripts and metadata can name a CDN on healthy pages."""
    soup = BeautifulSoup(content, 'html.parser')
    if soup.select_one('#challenge-form, #challenge-container, #cf-challenge-running, iframe[src*="captcha"]'):
        return True, 'challenge'
    visible = soup.get_text(' ', strip=True).lower()
    for marker in ('access denied', 'captcha', 'seite gesperrt', '403 forbidden',
                   'verify you are human', 'just a moment...', 'bestätigen sie, dass sie ein mensch'):
        if marker in visible:
            return True, marker
    return False, ''


def _check_for_block(response) -> None:
    if response.status_code in (403, 429):
        raise WillhabenPaused(f"Willhaben unavailable (HTTP {response.status_code})")
    blocked, reason = _is_blocked_page(response.text)
    if blocked:
        raise WillhabenPaused(f"Willhaben returned a challenge page ({reason})")


def _strip_html_to_text(val: str) -> str:
    return BeautifulSoup(val, 'html.parser').get_text(' ', strip=True).lower() if val else ''

@dataclass
class Amenity:
    name: str
    distance_m: float
    type: str

class WillhabenScraper(PurchaseScraper):
    contribution_references = ()

    def __init__(self, config: Optional[Dict] = None, criteria_path: str = "criteria.json",
                 telegram_config: Optional[Dict] = None, mongo_uri: Optional[str] = None,
                 *, mongo: Optional[MongoDBHandler] = None):
        self.mongo = mongo if mongo is not None else MongoDBHandler(
            uri=(config or {}).get('mongodb_uri') or mongo_uri, maintain_indexes=False)
        self._owns_mongo = mongo is None
        full_scan = bool(config and config.get('rotate_pages') and not config.get('quick_scan'))
        self.session = paced_session(self.mongo, full_scan=full_scan)
        self.headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
        self.session.headers.update(self.headers)
        self.mortgage_calc = MortgageCalculator()
        
        self.criteria = config.get('criteria', {}) if config else self.load_criteria(criteria_path)

    def load_criteria(self, criteria_path: str) -> Dict:
        """Load criteria from JSON file"""
        try:
            with open(criteria_path, 'r') as f:
                return json.load(f)
        except Exception as e:
            print(f"Error loading criteria: {e}")
            return {}

    def extract_listing_urls(self, soup: BeautifulSoup) -> List[str]:
        """The page renders only a few links. The public search data contains the full page."""
        urls = []
        script = soup.find('script', id='__NEXT_DATA__')
        if script and script.string:
            try:
                result = json.loads(script.string)['props']['pageProps']['searchResult']
                for ad in result['advertSummaryList']['advertSummary']:
                    for field in ad['attributes']['attribute']:
                        if field.get('name') == 'SEO_URL' and field.get('values'):
                            urls.append('/iad/' + field['values'][0].lstrip('/'))
            except (ValueError, KeyError, TypeError, AttributeError):
                logging.debug("Willhaben search data missing or malformed, using detail links")
        urls.extend(a['href'] for a in soup.select('a[href*="/iad/immobilien/d/"]'))
        base = 'https://www.willhaben.at'
        return list(dict.fromkeys(
            base + path for url in urls
            if (path := url.removeprefix(base)).startswith('/iad/immobilien/d/')
        ))

    def is_project_url(self, url: str) -> bool:
        """Return True if the URL is a Neubauprojekt project page (not an individual unit)."""
        return '/d/neubauprojekt/' in url

    def expand_project_to_units(self, url: str) -> List[str]:
        """Fetch a Neubauprojekt page and return individual unit listing URLs."""
        response = self._fetch_with_retry(url)
        if response is None or response.status_code != 200:
            logging.warning(f"⚠️  Failed to expand project page: {url}")
            return []
        soup = BeautifulSoup(response.content, 'html.parser')
        all_urls = self.extract_listing_urls(soup)
        return [u for u in all_urls if '/d/neubauprojekt/' not in u]

    get_advert_details = staticmethod(willhaben_advert_details)

    @classmethod
    def extract_attributes_dict(cls, soup: BeautifulSoup) -> Dict[str, List[str]]:
        """Parse __NEXT_DATA__ attributes array into a flat {name: [values]} dict."""
        advert_details = cls.get_advert_details(soup)
        attrs = advert_details.get('attributes', {}).get('attribute', [])
        return {a['name']: a.get('values', []) for a in attrs if 'name' in a}

    def extract_listing_description(self, soup: BeautifulSoup) -> str:
        """Return the complete normalized advert body used by alert search."""
        advert = self.get_advert_details(soup)
        attrs = self.extract_attributes_dict(soup)
        raw = advert.get('description') or (attrs.get('DESCRIPTION') or [''])[0]
        return _strip_html_to_text(raw)

    # Street name (one- or two-word, e.g. "Aichholzgasse" / "Mariahilfer Straße")
    # immediately followed by a house number. Used to recover the address from the
    # listing title/description when LOCATION/ADDRESS_2 has no house number.
    _STREET_HOUSENO_RE = re.compile(
        r'\b('
        r'[A-ZÄÖÜ][A-Za-zäöüßÄÖÜ.\-]*(?:gasse|straße|strasse|weg|platz|allee|ring|gang|zeile|steig|promenade|markt|hof)'
        r'|[A-ZÄÖÜ][A-Za-zäöüßÄÖÜ.\-]+\s(?:Straße|Strasse|Gasse|Weg|Platz|Allee|Ring|Zeile|Steig|Promenade)'
        r')\s+(\d{1,4}\s*[a-zA-Z]?)\b'
    )

    def extract_street_from_description(self, soup: BeautifulSoup) -> Optional[str]:
        """Recover a full street address (street + house number) from the listing
        title/description text.

        Some listings — notably Neubauprojekt entries like "Aichholzgasse 35 -
        Neubauprojekt ..." — carry no LOCATION/ADDRESS_2 attribute and no COORDINATES,
        so the house number lives only in the free-text title. We scan the advert
        description and the 'Lage' text (NOT the agent contact fields, which hold the
        broker's own office address) for a "<Street> <number>" match and pair it with
        the postcode when present in the same text.
        """
        attrs = self.extract_attributes_dict(soup)
        advert = self.get_advert_details(soup)
        text_parts = [
            advert.get('description') or '',
            (attrs.get('DESCRIPTION') or [''])[0],
            (attrs.get('GENERAL_TEXT_ADVERT/Lage') or [''])[0],
        ]
        text = ' '.join(p for p in text_parts if p)
        if not text:
            return None
        m = self._STREET_HOUSENO_RE.search(text)
        if not m:
            return None
        street = re.sub(r'\s+', ' ', m.group(1)).strip()
        house_no = re.sub(r'\s+', '', m.group(2)).strip()
        street_addr = f"{street} {house_no}"
        postcode_match = re.search(r'\b(\d{4})\s*Wien', text)
        if postcode_match:
            return f"{street_addr}, {postcode_match.group(1)} Wien"
        return street_addr

    def extract_coordinates(self, soup: BeautifulSoup) -> Optional[Coordinates]:
        """Publisher map pins may be approximate, including district centres."""
        try:
            attrs = self.extract_attributes_dict(soup)
            raw = (attrs.get('COORDINATES') or [None])[0]
            if not raw or ',' not in str(raw):
                return None
            lat_str, lon_str = str(raw).split(',', 1)
            # Coordinates.__post_init__ raises ValueError on out-of-range values.
            return Coordinates(lat=float(lat_str.strip()), lon=float(lon_str.strip()))
        except (ValueError, TypeError):
            return None

    def extract_special_features(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract special features"""
        try:
            # Look for special features in the listing
            feature_selectors = [
                '[data-testid*="feature"]',
                '.feature-list',
                '.amenities'
            ]
            
            for selector in feature_selectors:
                elements = soup.select(selector)
                if elements:
                    features = []
                    for element in elements:
                        text = element.get_text(strip=True)
                        if text:
                            features.append(text)
                    if features:
                        return ', '.join(features)
            
            return None
        except Exception as e:
            print(f"Error extracting special features: {e}")
            return None

    def extract_from_json_data(self, soup: BeautifulSoup) -> Dict[str, Any]:
        """Extract data from the JSON structure in the HTML"""
        try:
            # Find the __NEXT_DATA__ script tag
            script_tag = soup.find('script', {'id': '__NEXT_DATA__'})
            if script_tag and script_tag.string:  # type: ignore
                # Parse the JSON data
                json_data = json.loads(str(script_tag.string))
            else:
                return {}
            
            # Navigate to the attributes
            attributes = json_data.get('props', {}).get('pageProps', {}).get('advertDetails', {}).get('attributes', {}).get('attribute', [])
            
            extracted_data = {}
            
            # Extract address from LOCATION/ADDRESS_2 and year built from any relevant attribute
            for attr in attributes:
                name = attr.get('name', '')
                values = attr.get('values', [])
                if values:
                    value = values[0]
                    # Address
                    if name == 'LOCATION/ADDRESS_2':
                        extracted_data['address'] = value
                    # Heating type
                    elif 'Heizungsart:' in value:
                        heating_match = re.search(r'Heizungsart:\s*([^<\n]+)', value)
                        if heating_match:
                            extracted_data['heating_type'] = heating_match.group(1).strip()
                    # Energy carrier
                    elif 'Wesentliche Energieträger:' in value:
                        carrier_match = re.search(r'Wesentliche Energieträger:\s*([^<\n]+)', value)
                        if carrier_match:
                            extracted_data['energy_carrier'] = carrier_match.group(1).strip()
                    # Available from
                    elif 'Verfügbar ab:' in value:
                        available_match = re.search(r'Verfügbar ab:\s*([^<\n]+)', value)
                        if available_match:
                            extracted_data['available_from'] = available_match.group(1).strip()
                    # Year built (Baujahr, Bautyp, Bauzeit, etc.)
                    if any(key in name.lower() for key in ['baujahr', 'bautyp', 'bauzeit']) or any(key in value.lower() for key in ['baujahr', 'bautyp', 'bauzeit']):
                        year_match = re.search(r'(\d{4})', value)
                        if year_match:
                            year = int(year_match.group(1))
                            # Improved validation: reject future years and very old years
                            if 1960 <= year <= datetime.now().year:
                                extracted_data['year_built'] = year
            return extracted_data
            
        except Exception as e:
            print(f"Error extracting from JSON data: {e}")
            return {}

    def _fetch_with_retry(self, url: str, max_retries: int = 3, base_delay: float = 2.0) -> Optional[requests.Response]:
        """Retry transient errors only. A block stops this pass immediately."""
        if getattr(self, 'quick_scan', False) is True:
            max_retries = 1  # Retries would break the hourly visit's request cap and 10-minute limit.
        for attempt in range(max_retries):
            try:
                response = self.session.get(url, headers=self.headers, timeout=30)
                # Search pagination needs the terminal status. Detail and project
                # callers require HTTP 200 before inspecting any page content.
                if response.status_code in (404, 410):
                    return response
                _check_for_block(response)
                response.raise_for_status()
                return response
                
            except WillhabenPaused as exc:
                logger.warning("Willhaben paused: %s", exc)
                self.blocked = True
                self.source_available = False
                raise
            except requests.exceptions.Timeout:
                if attempt < max_retries - 1:
                    delay = base_delay * (2 ** attempt)
                    logging.warning(f"⏱️  Timeout for {url}, retrying in {delay:.1f}s (attempt {attempt + 1}/{max_retries})...")
                    smart_sleep(delay)
                    continue
                else:
                    logging.error(f"❌ Timeout for {url} after {max_retries} attempts")
                    return None
                    
            except requests.exceptions.RequestException as e:
                if attempt < max_retries - 1:
                    delay = base_delay * (2 ** attempt)
                    logging.warning(f"⚠️  Request error for {url}: {e}, retrying in {delay:.1f}s (attempt {attempt + 1}/{max_retries})...")
                    smart_sleep(delay)
                    continue
                else:
                    logging.error(f"❌ Request error for {url} after {max_retries} attempts: {e}")
                    return None
        
        return None

    def scrape_single_listing(self, url: str) -> Optional[Listing]:
        """Scrape a single listing and return a Listing object"""
        try:
            response = self._fetch_with_retry(url)
            if response is None or response.status_code != 200:
                return None

            # Skip Neubauprojekt aggregate pages — these show project-level data, not unit data
            if '/neubauprojekt/' in url:
                logger.info(f"⏭️  Skipping Neubauprojekt aggregate page: {url}")
                return None

            soup = BeautifulSoup(response.content, 'html.parser')

            # Willhaben embeds property attributes in __NEXT_DATA__.
            json_data = self.extract_from_json_data(soup)

            advert = self.get_advert_details(soup)
            if advert.get('disposed') or (advert.get('advertStatus') or {}).get('id') not in (None, 'active'):
                return None
            heading = soup.find('h1')
            rental = '/mietwohnungen/' in urlparse(url).path
            certificate = advertised_energy(soup, advert)
            price, on_request = (self.extract_monthly_rent(soup, advert), False) if rental else self._purchase_price(soup)
            listing = Listing(
                url=url,
                source=Source.WILLHABEN,
                title=(heading.get_text(' ', strip=True) if heading else None) or json_data.get('name'),
                bezirk=self.extract_bezirk(soup),
                address=self.extract_address(soup),
                price_total=price,
                price_on_request=on_request,
                area_m2=self.extract_area(soup) or json_data.get('floorSize', {}).get('value'),
                rooms=self.extract_rooms(soup) or json_data.get('numberOfRooms'),
                year_built=self.extract_year_built(soup),
                floor=self.extract_floor(soup),
                condition=self.extract_condition(soup),
                heating=self.extract_heating(soup),
                parking=self.extract_parking(soup),
                betriebskosten=self.extract_betriebskosten(soup),
                energy_class=certificate.energy_class,
                hwb_class_verified=certificate.energy_class is not None,
                hwb_value=certificate.hwb_value,
                fgee_value=certificate.fgee_value,
                heating_type=self.extract_heating_type(soup),
                energy_carrier=self.extract_energy_carrier(soup),
                available_from=self.extract_available_from(soup),
                image_url=self.extract_image_url(soup) or json_data.get('image'),
                image_urls=ad_photos('willhaben', advert, url),
                processed_at=time.time(),
                source_enum=Source.WILLHABEN
            )

            if rental:
                listing.monthly_rent_eur = listing.price_total

            # Calculate price per m2
            if listing.price_total and listing.area_m2:
                listing.price_per_m2 = listing.price_total / listing.area_m2

            wh_coords = self.extract_coordinates(soup)
            if wh_coords:
                listing.coordinates = wh_coords
                listing.coordinate_source = 'publisher'

            # The location block often gives only the district while the body names the door.
            # The stored description is the headline, so the body has to be read here.
            # Include the headline the importer later sees as description, so a door named
            # only there still competes with the body's.
            attrs = self.extract_attributes_dict(soup)
            body = BeautifulSoup(f"{advert.get('description') or ''} | "
                                 + (attrs.get('DESCRIPTION') or [''])[0],
                                 'html.parser').get_text(' ', strip=True)
            if not rental:
                listing.purchase_description = willhaben_purchase_body(attrs)
                gross = (attrs.get('ESTATE_PRICE/MONTHCOSTS_GROSS') or [''])[0]
                if re.fullmatch(r'\d+(?:,\d{1,2})?', str(gross)):
                    # A complete bill replaces both running costs and reserve. Zero cannot confirm that.
                    amount = float(str(gross).replace(',', '.'))
                    if amount > 0:
                        listing.monthly_charges_eur = amount
                listing.purchase_area = willhaben_area(listing.area_m2, f"{listing.title or ''} | {body}", attrs)
            listing.address = described_address(
                listing.address, listing.bezirk, listing.title, body,
                {'lat': wh_coords.lat, 'lon': wh_coords.lon} if wh_coords else None) or listing.address

            listing.validated_url = validated_detail_url(
                url, soup, final_url=response.url, status_code=response.status_code)
            if not listing.validated_url:
                return None
            listing.agency_name = advertised_agency(soup, advert)
            set_advertised_walk(listing, f"{listing.title or ''} {listing.purchase_description or self.extract_listing_description(soup)}")
            if listing.bezirk:
                _, listing.school_walk_minutes = get_walking_times(listing.bezirk)
            
            # New fields for prime_new_build profile
            listing.street_view = self.extract_street_view(soup)
            listing.orientation = self.extract_orientation(soup)
            listing.floor_level = calculate_floor_level(vars(listing))

            # New fields for bank_loan_ready profile
            _full_text = soup.get_text(' ', strip=True).lower()
            listing.lift_present = extract_lift_present(_full_text)
            listing.facade_renovated = extract_facade_renovated(_full_text)
            listing.parifizierung_complete = extract_parifizierung_complete(_full_text)
            listing.roof_renovated = extract_roof_renovated(_full_text)

            # Stored so /coop/private can search the ad body, not just the title:
            # "Nachmieter gesucht" is usually buried three paragraphs down.
            _advert = self.get_advert_details(soup)
            _desc = (_advert.get('description')
                     or (self.extract_attributes_dict(soup).get('DESCRIPTION') or [''])[0])
            if _desc:
                listing.description = self.extract_listing_description(soup)

            # A sitting tenant passing on their co-op flat is a different animal
            # from a Bauträger listing one: no waiting list, first-come-first-served,
            # and gone within hours. Tag it off the same single fetch so the fast
            # poll can route it to its own channel.
            if rental and extract_is_private_coop_transfer(_full_text):
                listing.coop_kind = "private_transfer"
                listing.is_genossenschaft = True
                listing.coop_source = "willhaben"
                listing.allocation_model = "first_come"

            # Tag as co-op (Genossenschaft) if detected
            is_coop = extract_is_genossenschaft(_full_text, rental=rental)
            if is_coop:
                listing.is_genossenschaft = True
                listing.coop_source = "willhaben"
                listing.allocation_model = "first_come"
                # Only set for the known pilot Bauträger — without it the
                # cross-source fingerprint has no key to collapse on (weak
                # match on unknown builders isn't worth the false-positive risk).
                listing.bautraeger = extract_bautraeger(_full_text)

            _advert = self.get_advert_details(soup)
            _attrs = {a['name']: a.get('values', []) for a in _advert.get('attributes', {}).get('attribute', []) if 'name' in a}

            _ausstattung = _strip_html_to_text((_attrs.get('GENERAL_TEXT_ADVERT/Ausstattung') or [''])[0])
            _preis_detail = _strip_html_to_text((_attrs.get('GENERAL_TEXT_ADVERT/Preis - Detailinformation') or [''])[0])
            _zusatz = _strip_html_to_text((_attrs.get('GENERAL_TEXT_ADVERT/Zusatzinformationen') or [''])[0])
            _combined = ' '.join([_ausstattung, _zusatz, _preis_detail])

            if rental or listing.is_genossenschaft:
                listing.balcony_terrace = self.extract_balcony_terrace(soup)
            else:
                # The rest of the page includes other units from the same project.
                features = [v for k, values in _attrs.items() if str(k).startswith('FREE_AREA/') for v in (values or [])]
                listing.balcony_terrace = calculate_balcony_terrace(
                    {**vars(listing), 'special_features': [_ausstattung, *features]})

            listing.building_condition = (_attrs.get('BUILDING_CONDITION') or [None])[0]
            listing.floor_surface = (_attrs.get('FLOOR_SURFACE') or [None])[0]
            listing.unit_number = (_attrs.get('UNIT_NUMBER') or [None])[0]
            _raw_area = (_attrs.get('FREE_AREA/FREE_AREA_AREA') or [None])[0]
            if _raw_area:
                try:
                    listing.free_area_m2 = float(str(_raw_area).replace(',', '.'))
                except (ValueError, TypeError):
                    pass

            listing.kitchen_included = extract_kitchen_included(_ausstattung)
            listing.window_type = extract_window_type(_ausstattung)
            listing.ruecklage_eur_month = extract_ruecklage_eur_month(_preis_detail)
            listing.sonderumlage_risk = extract_sonderumlage_risk(_combined)
            listing.doppelmakler = extract_doppelmakler(_combined)
            listing.maklerprovision_pct = extract_maklerprovision_pct(_combined)
            from Application.outreach.contact_extractor import classify_seller
            listing.seller_type = classify_seller(_combined, doppelmakler=listing.doppelmakler)
            if listing.seller_type == 'unknown':
                listing.seller_type = extract_seller_type(
                    _combined,
                    is_genossenschaft=listing.is_genossenschaft,
                )

            _doc_urls = extract_document_urls(soup)
            listing.document_urls = _doc_urls if _doc_urls else None
            listing.parent_project_id = _advert.get('parentAdId')

            # Monatsrate and other financial details
            listing.monatsrate = self.extract_monatsrate(soup)
            if listing.coop_kind == 'private_transfer':
                listing.abloese_eur = self.extract_abloese(advert)
                contribution = self.extract_transfer_contribution(
                    advert, soup=soup, rent=listing.monthly_rent_eur, references=self.contribution_references)
                if isinstance(contribution, ComparableContribution):
                    listing.comparable_contribution = contribution
                elif isinstance(contribution, ContributionEstimate):
                    listing.contribution_estimate_eur = contribution
                elif isinstance(contribution, OriginalContribution):
                    listing.original_contribution_eur = contribution.amount
                else:
                    listing.own_funds = contribution
            elif not rental:
                listing.own_funds = self.extract_own_funds(soup)
            
            # Handle Betriebskosten - extract if available, estimate if not
            extracted_betriebskosten = self.extract_betriebskosten(soup)
            if extracted_betriebskosten:
                listing.betriebskosten = extracted_betriebskosten
                listing.betriebskosten_estimated = False
            elif listing.area_m2:
                # Estimate Betriebskosten if not found
                betriebskosten_breakdown = estimate_betriebskosten(listing.area_m2)
                listing.betriebskosten = betriebskosten_breakdown['total_incl_vat']
                listing.betriebskosten_breakdown = betriebskosten_breakdown
                listing.betriebskosten_estimated = True

            # Bank scoring — Belehnungswert estimate stored at scrape time
            apply_bank_score(listing)

            # Ensure source fields are strings, not Enum objects
            if hasattr(listing.source, 'value'):
                listing.source = listing.source.value
            if hasattr(listing.source_enum, 'value'):
                listing.source_enum = listing.source_enum.value

            return listing

        except requests.exceptions.RequestException as e:
            logging.error(f"Error fetching {url}: {e}")
            return None
        except Exception as e:
            logging.error(f"Error scraping {url}: {e}")
            return None

    def calculate_manual_monthly_rate(self, purchase_price: float, down_payment: Optional[float], soup: BeautifulSoup) -> Optional[float]:
        """
        Calculate monthly mortgage rate manually using financial formulas
        Based on the calculator shown in the image
        """
        try:
            # Default values if not provided
            if down_payment is None:
                down_payment = self.estimate_down_payment(purchase_price, soup)
            
            # Extract or estimate loan terms
            loan_years = self.extract_loan_years(soup) or 35  # Default 35 years as shown in image
            interest_rate = self.extract_interest_rate(soup) or self.mortgage_calc.estimate_interest_rate()
            
            # Calculate loan amount
            loan_amount = self.mortgage_calc.calculate_loan_amount(purchase_price, down_payment)
            
            if loan_amount <= 0:
                return None
            
            # Calculate monthly payment with Austrian fees included
            monthly_payment = self.mortgage_calc.calculate_monthly_payment(
                loan_amount, interest_rate, loan_years, include_fees=True
            )
            
            # Get detailed breakdown
            breakdown = self.mortgage_calc.get_payment_breakdown(loan_amount, interest_rate, loan_years)
            
            print(f"💰 MORTGAGE CALCULATION:")
            print(f"  Purchase Price: €{purchase_price:,}")
            print(f"  Down Payment: €{down_payment:,}")
            print(f"  Loan Amount: €{loan_amount:,}")
            print(f"  Interest Rate: {interest_rate}%")
            print(f"  Loan Term: {loan_years} years")
            print(f"  📋 PAYMENT BREAKDOWN:")
            print(f"    Base Payment: €{breakdown['base_payment']:,}")
            print(f"    Life Insurance: €{breakdown['life_insurance']:,}")
            print(f"    Property Insurance: €{breakdown['property_insurance']:,}")
            print(f"    Admin Fees: €{breakdown['admin_fees']:,}")
            print(f"  💳 Total Monthly: €{monthly_payment:,}")
            
            return monthly_payment
            
        except Exception as e:
            print(f"Error calculating monthly rate: {e}")
            return None

    def estimate_down_payment(self, purchase_price: float, soup: BeautifulSoup) -> float:
        """Estimate down payment if not provided"""
        # Try to extract from financing calculator
        down_payment = self.extract_down_payment_from_calculator(soup)
        if down_payment:
            return down_payment
        
        # Default to 20% down payment (standard in Austria)
        return purchase_price * 0.20

    def extract_down_payment_from_calculator(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract down payment from mortgage calculator"""
        selectors = [
            '[data-testid*="eigenkapital"]',
            '[data-testid*="downPayment"]',
            '[data-testid*="ownFunds"]',
            'input[placeholder*="Eigenkapital"]'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                value = elem.get('value') or elem.get_text()
                if value and isinstance(value, str):
                    match = re.search(r'([\d.,]+)', value)
                    if match:
                        try:
                            return float(match.group(1).replace('.', '').replace(',', '.'))
                        except (ValueError, IndexError):
                            continue
        return None

    def extract_loan_years(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract loan term in years from calculator"""
        selectors = [
            '[data-testid*="laufzeit"]',
            '[data-testid*="years"]',
            '[data-testid*="term"]'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text()
                match = re.search(r'(\d+)', text)
                if match:
                    return int(match.group(1))
        return None

    def extract_interest_rate(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract interest rate from calculator"""
        selectors = [
            '[data-testid*="zinssatz"]',
            '[data-testid*="interest"]',
            '[data-testid*="rate"]'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text()
                match = re.search(r'(\d+[.,]\d+)%', text)
                if match:
                    return float(match.group(1).replace(',', '.'))
        return None

    def extract_betriebskosten(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract Betriebskosten (operating costs)"""
        try:
            all_text = soup.get_text(' ', strip=True)
            
            # Multiple patterns for operating costs
            operating_cost_patterns = [
                r'[Bb]etriebskosten[:\s]*EUR\s*([\d.,]+)',  # "Betriebskosten: EUR 162,86"
                r'[Bb]etriebskosten[:\s]*€\s*([\d.,]+)',   # "Betriebskosten: €162,86"
                r'[Bb]etriebskosten[:\s]*([\d.,]+)\s*EUR', # "Betriebskosten 162,86 EUR"
                r'[Bb]etriebskosten[:\s]*([\d.,]+)\s*€',   # "Betriebskosten 162,86 €"
                r'[Nn]ebenkosten[:\s]*EUR\s*([\d.,]+)',    # "Nebenkosten: EUR 162,86"
                r'[Nn]ebenkosten[:\s]*€\s*([\d.,]+)',      # "Nebenkosten: €162,86"
                r'[Nn]ebenkosten[:\s]*([\d.,]+)\s*EUR',    # "Nebenkosten 162,86 EUR"
                r'[Nn]ebenkosten[:\s]*([\d.,]+)\s*€',      # "Nebenkosten 162,86 €"
                r'[Oo]perating\s+costs[:\s]*EUR\s*([\d.,]+)',
                r'[Oo]perating\s+costs[:\s]*€\s*([\d.,]+)',
                r'[Mm]aintenance[:\s]*EUR\s*([\d.,]+)',
                r'[Mm]aintenance[:\s]*€\s*([\d.,]+)'
            ]
            
            for pattern in operating_cost_patterns:
                match = re.search(pattern, all_text, re.IGNORECASE)
                if match:
                    cost_str = match.group(1).replace('.', '').replace(',', '.')
                    try:
                        cost = float(cost_str)
                        if 10 <= cost <= 1000:  # Reasonable range for monthly operating costs
                            return cost
                    except ValueError:
                        continue
            
            # Try selectors as fallback
            selectors = [
                '[data-testid*="betriebskosten"]',
                '[data-testid*="operating"]',
                '[data-testid*="maintenance"]',
                '.betriebskosten',
                '.operating-costs',
                '.maintenance-costs'
            ]
            
            for selector in selectors:
                elements = soup.select(selector)
                if elements:
                    for element in elements:
                        text = element.get_text(strip=True)
                        cost_match = re.search(r'([\d.,]+)', text)
                        if cost_match:
                            cost_str = cost_match.group(1).replace('.', '').replace(',', '.')
                            try:
                                cost = float(cost_str)
                                if 10 <= cost <= 1000:
                                    return cost
                            except ValueError:
                                continue
            
            return None
        except Exception as e:
            print(f"Error extracting Betriebskosten: {e}")
            return None

    def calculate_total_monthly_cost(self, monthly_rate: Optional[float], betriebskosten: Optional[float]) -> Optional[float]:
        """Calculate total monthly cost (mortgage + operating costs)"""
        try:
            total = 0
            
            if monthly_rate:
                total += monthly_rate
            
            if betriebskosten:
                total += betriebskosten
            
            return round(total, 2) if total > 0 else None
            
        except Exception as e:
            print(f"Error calculating total monthly cost: {e}")
            return None

    @staticmethod
    def _advertised_locations(soup: BeautifulSoup):
        # A standalone .address-line may be the agent's office. Keep the
        # fallback scoped to the property, even if an earlier node is empty.
        for selector in ('[data-testid="object-location-address"]', '.object-location .address-line',
                         '.location-address', '.property-address', '[data-testid="property-address"]',
                         '.object-location'):
            for node in soup.select(selector):
                if text := node.get_text(" ", strip=True):
                    yield text

    # Text can span adjacent HTML nodes. Accept an explicit property label,
    # not an unqualified address in the agent's footer or nearby amenities.
    _PROPERTY_ADDRESS = re.compile(
        r'\b(?:Objektadresse|Liegenschaftsadresse|Adresse der Immobilie|Adresse des Objekts) *:? *'
        r'([A-Za-zÄÖÜäöüß .-]{2,90} \d{1,3}[a-z]?(?:[-–]\d{1,3}[a-z]?)?)'
        r'(?:, *| )(1\d{3}) Wien\b', re.IGNORECASE)

    @classmethod
    def _labelled_property_address(cls, soup: BeautifulSoup) -> Optional[Tuple[str, str]]:
        from Application.helpers.vienna_addresses import match_address

        text = ' '.join(soup.get_text(' ', strip=True).split())
        addresses = set(cls._PROPERTY_ADDRESS.findall(text))
        if len(addresses) != 1:
            return None
        street, code = addresses.pop()
        match = match_address(street, code)
        if match and match[0] == 'exact':
            return street, code
        return None

    @classmethod
    def extract_bezirk(cls, soup: BeautifulSoup) -> Optional[str]:
        """Recover the postcode even when the location block is not rendered."""
        attrs = cls.extract_attributes_dict(soup)
        codes = set()
        for name in ('LOCATION/POSTCODE', 'LOCATION/ZIP', 'LOCATION/ADDRESS_1', 'LOCATION/ADDRESS_2'):
            for value in attrs.get(name) or []:
                # ADDRESS_2 is normally a street string, not an address object.
                codes.update(re.findall(r'\b(1\d{3})(?=\s+Wien\b|$)', str(value).strip(), re.I))
        for text in cls._advertised_locations(soup):
            codes.update(re.findall(r'\b(1\d{3})\s+Wien\b', text, re.I))
        if not codes and (address := cls._labelled_property_address(soup)):
            return address[1]
        return codes.pop() if len(codes) == 1 else None

    @staticmethod
    def _advertised_amount(text: str, *, rental: bool = False) -> Optional[float]:
        """Parse one standalone price, including Austrian thousands separators."""
        m = re.fullmatch(r'€?\s*([0-9][0-9., \xa0\u202f]{0,20})\s*([kKmM]?)\s*€?', text.strip())
        if not m:
            return None
        raw, suffix = m[1].strip(), m[2]
        if re.fullmatch(r'[0-9]{1,3}(?:[ \xa0\u202f][0-9]{3})+(?:[,.][0-9]{1,2})?', raw):
            raw = ''.join(raw.split())
        elif re.fullmatch(r'[0-9]{1,3}(?:\.[0-9]{3})+(?:,[0-9]{1,2})?', raw):
            raw = raw.replace('.', '')
        elif re.fullmatch(r'[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?', raw):
            raw = raw.replace(',', '')
        if not re.fullmatch(r'[0-9]+(?:[.,][0-9]{1,2})?', raw):
            return None
        price = float(raw.replace(',', '.')) * {'': 1, 'k': 1000, 'm': 1000000}[suffix.lower()]
        return price if price > (0 if rental else 1000) else None

    @classmethod
    def extract_abloese(cls, advert: Dict) -> Optional[float]:
        """Willhaben's own Ablöse field. Amounts in the free text can cover just part of the furniture."""
        for field in advert.get('attributes', {}).get('attribute', []):
            values = field.get('values')
            if field.get('name') == 'RENTAL_PRICE/FURNITURE_COST' and isinstance(values, list) and len(values) == 1:
                return cls._advertised_amount(str(values[0]), rental=True)
        return None

    @classmethod
    def extract_transfer_contribution(cls, advert: Dict, *, soup=None, rent=None, references=()
                                      ) -> Optional[float | ContributionEstimate | OriginalContribution | ComparableContribution]:
        """Prefer the ad's own disclosure. Keep all estimates out of price caps."""
        headline = advert.get('description')
        texts = [(headline, False)]
        for field in advert.get('attributes', {}).get('attribute', []):
            deposit = field.get('name') == 'ADDITIONAL_COST/DEPOSIT'
            if field.get('name') in {
                'DESCRIPTION', 'RENTAL_PRICE/PRICE_DESCRIPTION', 'GENERAL_TEXT_ADVERT/Sonstiges',
                'GENERAL_TEXT_ADVERT/Preis - Detailinformation', 'GENERAL_TEXT_ADVERT/Zusatzinformationen',
                'ADDITIONAL_COST/DEPOSIT',
            } and isinstance(field.get('values'), list):
                texts.extend((value, deposit) for value in field['values'])

        amounts = set()
        fallbacks = set()
        description = []
        separate_share = isinstance(headline, str) and re.search(
            r'\bmit\s+abl(?:ö|oe)se\s*\+\s*firmenanteil\b', headline, re.I)
        estimated = False
        for raw, deposit in texts:
            if not isinstance(raw, str):
                continue
            # Keep unrelated lines separate. A parenthesis just below the price
            # continues it, e.g. "18.000 €<br>(geschätzt)".
            raw = re.sub(r'</(?:li|p|div)>|<br\s*/?>', r'\g<0>\n', raw, flags=re.I)
            text = BeautifulSoup(raw, 'html.parser').get_text(' ').lower()
            text = re.sub(r'[^\S\n]+', ' ', text).strip()
            text = re.sub(r'\n\s*(?=\()', ' ', text)
            description.append(text)
            # Only use a complete, explicitly historical line if there is no current quote.
            if not deposit:
                for original in _ORIGINAL_SHARE.finditer(text):
                    if amount := cls._advertised_amount(original[1], rental=True):
                        fallbacks.add(OriginalContribution(amount))
            elif separate_share:
                # The headline names a share separately from the Ablöse. A bare
                # number or a Kaution in this field is still just a deposit.
                share = re.fullmatch(rf'genossenschaft *[-–] *({_EURO_AMOUNT}) *(?:€|euro?)', text)
                if share and (amount := cls._advertised_amount(share[1], rental=True)):
                    fallbacks.add(ContributionEstimate(amount, amount))
            # A tenant may put "Genossenschaft Anteil ca.8000" in the free-text
            # deposit box. Require the entire field to name a contribution.
            if deposit and (not text.startswith(('genossenschaft', 'finanzierungsbeitrag'))
                            or not _TRANSFER_CONTRIBUTION.fullmatch(text)):
                continue
            for match in _TRANSFER_CONTRIBUTION.finditer(text):
                tail = text[match.end():].partition('\n')[0]
                if (re.search(rf'{_HISTORICAL}[^.!?;,\n]{{0,50}}$', text[:match.start()])
                        or re.match(rf' *{_HISTORICAL}', tail)
                        or re.match(rf' *\([^()]*{_HISTORICAL}', (match['suffix'] or '') + tail)):
                    continue
                value = match['amount']
                # Reject rates, instalments and incomplete ranges.
                if match['period'] or re.match(
                        rf'\s*\(?\s*(?:{_RECURRING}|[-–—/%]|bis\b|pro\b|je\b|(?:im )?(?:monat|jahr|quartal)|jähr|wöch|'
                        r'm²|bmm\b|tsd\b|mio\b)', tail):
                    return None
                amount = 0.0 if re.fullmatch(r'0(?:[.,]0{1,2})?', value) else cls._advertised_amount(value, rental=True)
                if amount is None:
                    return None
                upper = amount
                if match['upper']:
                    upper = cls._advertised_amount(match['upper'], rental=True)
                    if upper is None or upper <= amount or value.endswith('k') != match['upper'].endswith('k'):
                        return None
                amounts.add((amount, upper))
                # Identical disclosures agree on the amount. Keep the less certain label.
                estimated |= deposit or any(match[k] for k in ('prefix', 'estimate', 'suffix', 'upper'))
        if not amounts and len(fallbacks) == 1:
            return fallbacks.pop()
        if not amounts and not fallbacks and rent and soup is not None:
            text = '\n'.join(description)
            provider = provider_name(text)
            unknown_line = rf' *:? *(?:{_UNKNOWN_CONTRIBUTION})[.!]? *(?:\n|$)'
            if not provider or re.search(rf'{_CONTRIBUTION_LABEL}(?!{unknown_line})|\bfirmenanteil\b', text):
                return None  # Do not obscure an ambiguous or conflicting disclosure.
            # Use the same property fields on intake and recheck, including
            # visible-only locations. Never count the target's own building.
            postcode = cls.extract_bezirk(soup)
            code = (advert.get('advertAddressDetails') or {}).get('postCode')
            if postcode and code and postcode != str(code):
                return None
            postcode = postcode or str(code or '')
            if not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', postcode):
                return None  # The headline parser needs a valid Vienna district.
            address = cls.extract_address(soup)
            heading = soup.find('h1')
            title = heading.get_text(' ', strip=True) if heading else headline
            address = described_address(address, postcode, title, text) or address
            return estimate_contribution(
                references, provider, postcode, cls.extract_rooms(soup), cls.extract_area(soup, labelled_only=True),
                rent, exclude=(address, headline_building(headline, postcode), headline_building(title, postcode)))
        if len(amounts) != 1:
            return None
        low, high = amounts.pop()
        return ContributionEstimate(low, high) if estimated else low

    @classmethod
    def extract_monthly_rent(cls, soup: BeautifulSoup, advert: Optional[Dict] = None) -> Optional[float]:
        """Only accept the advertised rent. Other amounts may be deposits or Ablöse."""
        # A typical box mixes monthly rent, €/m², Gesamtbelastung and Kaution.
        # Only read this ad's two explicit monthly fields. Never search the full
        # page JSON, which also includes other properties.
        if advert is None:
            advert = cls.get_advert_details(soup)
        ad_id = str(advert.get('id', ''))
        if not ad_id.isdecimal():
            ad_id = 'unknown'
        amounts = set()
        has_monthly_field = False
        for field in advert.get('attributes', {}).get('attribute', []):
            if field.get('name') not in ('RENTAL_PRICE/PER_MONTH', 'RENTAL_PRICE/PER_MONTH_FOR_DISPLAY'):
                continue
            has_monthly_field = True
            values = field.get('values')
            if values is None:
                continue
            if not isinstance(values, list):
                logger.warning("Unexpected monthly rent format on Willhaben ad %s", ad_id)
                return None
            for value in values:
                # The optional companion field can be blank. An explicit
                # 'auf Anfrage' or a conflicting price still vetoes publication.
                if value is None or not str(value).strip():
                    continue
                amount = cls._advertised_amount(str(value), rental=True)
                if amount is None:
                    logger.warning("Invalid monthly rent field on Willhaben ad %s", ad_id)
                    return None
                amounts.add(amount)
        if len(amounts) > 1:
            logger.warning("Conflicting monthly rents on Willhaben ad %s", ad_id)
            return None
        if amounts:
            return amounts.pop()
        if has_monthly_field:
            return None

        box = soup.select_one('[data-testid="contact-box-price-box"]')
        primary = box is not None
        if not primary:
            box = soup.select_one('.price-box')
        if box is None:
            return None
        text = ' '.join(box.stripped_strings)
        if len(text) > 1024:
            return None
        label = r'(?:(?:Gesamt|Brutto)?miete|Gesamtbelastung)\b(?:\s*\(inkl\.?\s*MwSt\.?\))?'
        # Split label-first rows only. A second unlabelled price or conflicting
        # rent must never turn a deposit into the monthly amount.
        field = rf'(?:{label}|(?:Kaution|Ablöse|Finanzierungsbeitrag|Provision)\b)'
        labelled = bool(re.match(field, text, re.I))
        if labelled:
            parts = re.split(rf'\s+(?={field})', text, flags=re.I)
            rents = [part for part in parts if re.match(label, part, re.I)]
            if len(rents) != 1:
                return None
            text = re.sub(rf'^{label}\s*:?\s*', '', rents[0], flags=re.I).rstrip(' ,;')
        if text.count('€') != 1:
            return None
        text = re.sub(r'\s+inkl(?:\.|usive)?\s+[^\d€]+$', '', text, flags=re.I)
        text = re.sub(r'\s*(?:monatlich|(?:pro|/)\s*Monat)$', '', text, flags=re.I)
        if not labelled:
            # Only the main price box may advertise an amount without a rent label.
            text, suffix = re.subn(rf'\s*{label}$', '', text, flags=re.I)
            if not (suffix or primary):
                return None
        return cls._advertised_amount(text, rental=True)

    def _purchase_price(self, soup: BeautifulSoup) -> tuple[Optional[float], bool]:
        """Only this unit can disclose an asking price. A project teaser can list other units."""
        attrs = self.extract_attributes_dict(soup)
        enquiry = str((attrs.get('ESTATE_PRICE/ONENQUIRY') or [''])[0]).strip().lower()
        fields = [str((attrs.get(key) or [''])[0]) for key in ('PRICE', 'PRICE_FOR_DISPLAY')]
        primary = soup.select('[data-testid="contact-box-price-box"]', limit=2)
        boxes = primary or soup.select('.price-box', limit=2)
        if len(boxes) == 1:
            # Legacy boxes can split the Kaufpreis label and amount across spans.
            value, labelled = re.subn(r'\bKaufpreis\b\s*:?', '', boxes[0].get_text(' ', strip=True), flags=re.I)
            if primary or labelled:
                fields.append(value)
        if enquiry in ('1', 'true', 'preis auf anfrage') or any('auf anfrage' in field.lower() for field in fields):
            return None, True
        for field in fields:
            if amount := self._advertised_amount(field):
                return amount, False
        return None, False

    def extract_price(self, soup: BeautifulSoup | str) -> Optional[float]:
        """Read the purchase price from the ad or its standalone price field."""
        if isinstance(soup, str):
            return self._advertised_amount(soup)
        return self._purchase_price(soup)[0]

    @classmethod
    def extract_area(cls, soup: BeautifulSoup, *, labelled_only=False) -> Optional[float]:
        """Prefer the unit's living or usable area over the first visible m² value."""
        try:
            attrs = cls.extract_attributes_dict(soup)
            visible = {}
            for row in soup.select('[data-testid="attribute-item"]'):
                match = re.fullmatch(r'(Wohnfläche|Nutzfläche)\s*:?\s*(\d+(?:[.,]\d+)?)\s*m²',
                                     row.get_text(' ', strip=True))
                if match:
                    visible[match[1]] = match[2]
            for name, label in (('ESTATE_SIZE/LIVING_AREA', 'Wohnfläche'), ('ESTATE_SIZE/USEABLE_AREA', 'Nutzfläche')):
                for value in ((attrs.get(name) or [''])[0], visible.get(label)):
                    raw = str(value).strip().replace(',', '.')
                    if re.fullmatch(r'\d+(?:\.\d+)?', raw) and float(raw) > 10:
                        return float(raw)
            # The plot can also be the ad's generic ESTATE_SIZE and first visible area.
            if labelled_only or attrs.get('PLOT/AREA'):
                return None

            # Try multiple selectors that actually work on Willhaben
            area_selectors = [
                '[data-testid*="attribute"]',
                '.teaser-attribute',
                '.attribute-item',
                '.property-detail'
            ]
            
            for selector in area_selectors:
                elements = soup.select(selector)
                if elements:
                    for element in elements:
                        text = element.get_text(strip=True)
                        # Look for area patterns in the text
                        area_match = re.search(r'(\d+(?:[.,]\d+)?)\s*m²', text)
                        if area_match:
                            area_str = area_match.group(1).replace(',', '.')
                            try:
                                area = float(area_str)
                                if area > 10:  # Reasonable minimum area
                                    return area
                            except ValueError:
                                continue
            
            # Fallback: search for any text containing area pattern
            area_texts = soup.find_all(string=re.compile(r'\d+\s*m²'))
            for text in area_texts:
                area_match = re.search(r'(\d+(?:[.,]\d+)?)\s*m²', text)
                if area_match:
                    area_str = area_match.group(1).replace(',', '.')
                    try:
                        area = float(area_str)
                        if area > 10:  # Reasonable minimum area
                            return area
                    except ValueError:
                        continue
                        
            return None
        except Exception as e:
            print(f"Error extracting area: {e}")
            return None

    @classmethod
    def extract_rooms(cls, soup: BeautifulSoup) -> Optional[float]:
        """Use the advertised fractional room count before parsing visible text."""
        attrs = cls.extract_attributes_dict(soup)
        raw = (attrs.get('NO_OF_ROOMS') or attrs.get('NUMBER_OF_ROOMS') or [''])[0]
        if re.fullmatch(r'\d+(?:[.,]\d+)?', str(raw)):
            return float(str(raw).replace(',', '.'))
        for el in soup.select('[data-testid*="attribute"], .teaser-attribute, .attribute-item, .property-detail, h1'):
            match = re.search(r'(\d+(?:[.,]\d+)?)\s*[- ]?Zimmer', el.get_text(' ', strip=True), re.I)
            if match:
                return float(match[1].replace(',', '.'))
        return None

    def extract_year_built(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract construction year with enhanced patterns and validation"""
        try:
            year = (self.extract_attributes_dict(soup).get('CONSTRUCTION_YEAR') or [''])[0]
            if re.fullmatch(r'\d{4}', str(year)):
                return int(year)
            selectors = [
                '[data-testid="attribute-year-built"]',
                '.year-built',
                '.construction-year',
                '[data-testid*="year"]',
                '[data-testid*="baujahr"]',
                '.property-year',
                '.listing-year',
                '.expose-year',
                '.year-value',
                '.baujahr-value',
                '.construction-year',
                '.building-year',
                '[class*="year"]',
                '[class*="baujahr"]',
                '[class*="construction"]',
                '[class*="bauzeit"]',
                '[class*="erbaut"]'
            ]
            
            for selector in selectors:
                elem = soup.select_one(selector)
                if elem:
                    text = elem.get_text()
                    year = self._extract_year_from_text(text)
                    if year:
                        return year
            
            # Try pattern matching in full text
            all_text = soup.get_text()
            year = self._extract_year_from_text(all_text)
            if year:
                return year
            
            return None
        except Exception as e:
            print(f"Error extracting year built: {e}")
            return None
    
    def _extract_year_from_text(self, text: str) -> Optional[int]:
        """Extract year from text with enhanced patterns"""
        if not text:
            return None
        
        # Enhanced year patterns for Austrian real estate
        year_patterns = [
            r'Baujahr[:\s]*(\d{4})',
            r'Bauzeit[:\s]*(\d{4})',
            r'erbaut[:\s]*(\d{4})',
            r'Jahr[:\s]*(\d{4})',
            r'(\d{4})\s*(?:erbaut|gebaut|Baujahr|Bauzeit)',
            r'Baujahr\s+(\d{4})',
            r'(\d{4})\s*erbaut',
            r'Jahr\s+(\d{4})',
            r'Bauzeit\s+(\d{4})',
            r'(\d{4})\s*Jahr',
            r'Baujahr[:\s]*(\d{2})',  # Handle 2-digit years like "95" for 1995
            r'(\d{2})\s*Jahr',  # Handle 2-digit years
            r'Baujahr[:\s]*(\d{4})',  # Standard 4-digit year
            r'(\d{4})\s*erbaut',  # Year followed by "erbaut"
            r'erbaut\s*(\d{4})',  # "erbaut" followed by year
        ]
        
        for pattern in year_patterns:
            match = re.search(pattern, text, re.IGNORECASE)
            if match:
                try:
                    year_str = match.group(1)
                    year = int(year_str)
                    
                    # Handle 2-digit years (assume 19xx for years < 50, 20xx for years >= 50)
                    if len(year_str) == 2:
                        if year < 50:
                            year += 1900
                        else:
                            year += 2000
                    
                    # Validate year range
                    if 1900 <= year <= 2024:
                        return year
                except ValueError:
                    continue
        
        # Fallback: find any 4-digit year that looks like a year
        year_match = re.search(r'(\d{4})', text)
        if year_match:
            try:
                year = int(year_match.group(1))
                if 1900 <= year <= 2024:
                    return year
            except ValueError:
                pass
        
        return None

    def extract_floor(self, soup: BeautifulSoup) -> Optional[str]:
        """Read the unit's own floor. Page text can join Zimmer 3 to Stockwerk(e) 1."""
        values = self.extract_attributes_dict(soup).get('FLOOR')
        raw = values[0] if isinstance(values, list) and len(values) == 1 else None
        if raw is None or not str(raw).strip():
            value = None
            for row in soup.select('[data-testid="attribute-item"]'):
                title = row.select_one('[data-testid="attribute-title"]')
                if title and title.get_text(strip=True) in ('Stockwerk(e)', 'Stockwerk', 'Etage'):
                    value = row.select_one('[data-testid="attribute-value"]')
                    break
            if value is None:
                value = soup.select_one('[data-testid="attribute-floor"], .floor-value, .floor-info')
            if value is None:
                return None
            raw = value.get_text(' ', strip=True)

        text = str(raw).strip()
        number = re.fullmatch(r'(\d{1,2})\.?\s*(?:Stock(?:werk)?|Etage|OG)?', text, re.I)
        if number:
            level = int(number[1])
            return f'{level}. Stock' if level else 'Erdgeschoss'
        if re.fullmatch(r'EG|DG|(?:Erd|Dach)gescho(?:ss|ß)|(?:Hoch)?parterre|Souterrain', text, re.I):
            return text
        return None

    def extract_condition(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract property condition with more specific patterns"""
        condition_patterns = [
            (r"Zustand: (\w+)", None),
            (r"Zustand:\s*([\w\s-]+)", None),
            (r"Sanierungsbedürftig", "Sanierungsbedürftig"),
            (r"Neuwertig", "Neuwertig"),
            (r"Erstbezug", "Erstbezug")
        ]
        text_content = soup.get_text()
        for pattern, value in condition_patterns:
            match = re.search(pattern, text_content, re.IGNORECASE)
            if match:
                return value if value else match.group(1).strip()
        return None

    def extract_heating(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract heating type with more specific patterns"""
        heating = self.extract_attributes_dict(soup).get('HEATING')
        if heating:
            return ', '.join(heating)
        heating_patterns = [
            (r"Heizung: (\w+)", None),
            (r"Heizungsart:\s*([\w\s-]+)", None),
            (r"Etagenheizung", "Etagenheizung"),
            (r"Fußbodenheizung", "Fußbodenheizung"),
            (r"Fernwärme", "Fernwärme"),
            (r"Gasheizung", "Gas")
        ]
        text_content = soup.get_text()
        for pattern, value in heating_patterns:
            match = re.search(pattern, text_content, re.IGNORECASE)
            if match:
                return value if value else match.group(1).strip()
        return None

    def extract_parking(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract parking information"""
        selectors = [
            '[data-testid="attribute-parking"]',
            '.parking-value'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                return elem.get_text().strip()
        
        return None

    @classmethod
    def extract_address(cls, soup: BeautifulSoup) -> Optional[str]:
        """Only the advertised location may identify a property entrance."""
        attrs = cls.extract_attributes_dict(soup)
        street = (attrs.get('LOCATION/ADDRESS_2') or [None])[0]
        if isinstance(street, str) and street.strip():
            return street.strip()
        scoped = next(cls._advertised_locations(soup), None)
        if scoped and not re.fullmatch(r'1\d{3}\s+Wien', scoped, re.I):
            return scoped
        if address := cls._labelled_property_address(soup):
            street, code = address
            return f'{street}, {code} Wien'
        return scoped

    def extract_monatsrate(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract monthly rate"""
        selectors = [
            '[data-testid="mortgageCalculatorForm"]',
            '.mortgage-calculator',
            '.monthly-rate'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text()
                match = re.search(r'Monatsrate[:\s]*€\s*([\d\.,]+)', text)
                if match:
                    try:
                        return float(match.group(1).replace(',', '.'))
                    except (ValueError, IndexError):
                        continue
        
        return None

    def extract_own_funds(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract required own funds"""
        selectors = [
            '[data-testid="ownFunds-input"]',
            '.own-funds',
            '.eigenkapital'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text()
                match = re.search(r'([\d\.,]+)', text)
                if match:
                    try:
                        return float(match.group(1).replace(',', '.'))
                    except (ValueError, IndexError):
                        continue
        
        return None

    def extract_energy_class(self, soup: BeautifulSoup) -> Optional[str]:
        return advertised_energy(soup, self.get_advert_details(soup)).energy_class

    def extract_hwb_value(self, soup: BeautifulSoup) -> Optional[float]:
        return advertised_energy(soup, self.get_advert_details(soup)).hwb_value

    def extract_fgee_value(self, soup: BeautifulSoup) -> Optional[float]:
        return advertised_energy(soup, self.get_advert_details(soup)).fgee_value

    def calculate_energy_class(self, hwb_value: Optional[float], fgee_value: Optional[float]) -> Optional[str]:
        """
        Calculate energy class based on HWB and fGEE values
        Returns the most restrictive class (worse of the two)
        """
        try:
            hwb_class = None
            fgee_class = None
            
            # Calculate HWB-based class
            if hwb_value is not None:
                if hwb_value <= 10:
                    hwb_class = 'A++'
                elif hwb_value <= 15:
                    hwb_class = 'A+'
                elif hwb_value <= 25:
                    hwb_class = 'A'
                elif hwb_value <= 50:
                    hwb_class = 'B'
                elif hwb_value <= 100:
                    hwb_class = 'C'
                elif hwb_value <= 150:
                    hwb_class = 'D'
                elif hwb_value <= 200:
                    hwb_class = 'E'
                elif hwb_value <= 250:
                    hwb_class = 'F'
                else:
                    hwb_class = 'G'
            
            # Calculate fGEE-based class
            if fgee_value is not None:
                if fgee_value < 0.55:
                    fgee_class = 'A++'
                elif fgee_value <= 0.7:
                    fgee_class = 'A+'
                elif fgee_value <= 0.85:
                    fgee_class = 'A'
                elif fgee_value <= 1.0:
                    fgee_class = 'B'
                elif fgee_value <= 1.25:
                    fgee_class = 'C'
                elif fgee_value <= 1.5:
                    fgee_class = 'D'
                elif fgee_value <= 1.75:
                    fgee_class = 'E'
                elif fgee_value <= 2.0:
                    fgee_class = 'F'
                else:
                    fgee_class = 'G'
            
            # Return the worse (higher letter) of the two classes
            if hwb_class and fgee_class:
                # Convert classes to numbers for comparison (A++=0, A+=1, A=2, B=3, etc.)
                class_order = ['A++', 'A+', 'A', 'B', 'C', 'D', 'E', 'F', 'G']
                hwb_index = class_order.index(hwb_class)
                fgee_index = class_order.index(fgee_class)
                return class_order[max(hwb_index, fgee_index)]
            elif hwb_class:
                return hwb_class
            elif fgee_class:
                return fgee_class
            
            return None
            
        except Exception as e:
            print(f"Error calculating energy class: {e}")
            return None

    def extract_heating_type(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract detailed heating type information"""
        try:
            all_text = soup.get_text()
            
            # Enhanced heating patterns with better boundaries and more comprehensive matching
            heating_patterns = [
                r'[Hh]eizungsart[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Heizungsart: Gasheizung"
                r'[Hh]eizung[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Heizung: Etagenheizung"
                r'[Hh]eating\s+type[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Heating type: Gas"
                r'\b[Gg]asheizung\b',  # "Gasheizung"
                r'\b[Gg]as\s*[Hh]eizung\b',  # "Gas Heizung"
                r'\b[Ee]tagenheizung\b',  # "Etagenheizung"
                r'\b[Zz]entralheizung\b',  # "Zentralheizung"
                r'\b[Ff]ernwärme\b',  # "Fernwärme"
                r'\b[Oo]lheizung\b',  # "Ölheizung"
                r'\b[Ww]ärmepumpe\b',  # "Wärmepumpe"
                r'\b[Ff]ußbodenheizung\b',  # "Fußbodenheizung"
                r'\b[Gg]as\b',  # "Gas" (fallback)
            ]
            
            for pattern in heating_patterns:
                match = re.search(pattern, all_text, re.IGNORECASE)
                if match:
                    heating_type = match.group(1).strip() if match.groups() else match.group(0)
                    # Clean up the heating type
                    heating_type = re.sub(r'[:\s]+$', '', heating_type)
                    if heating_type and len(heating_type) > 2 and len(heating_type) < 50:  # Reasonable length
                        # Normalize common variations
                        heating_type_lower = heating_type.lower()
                        if 'gas' in heating_type_lower:
                            return "Gas"
                        elif 'etagen' in heating_type_lower:
                            return "Etagenheizung"
                        elif 'zentral' in heating_type_lower:
                            return "Zentralheizung"
                        elif 'fernwärme' in heating_type_lower:
                            return "Fernwärme"
                        else:
                            return heating_type
            
            return None
        except Exception as e:
            print(f"Error extracting heating type: {e}")
            return None

    def extract_energy_carrier(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract energy carrier (e.g., Gas, Oil, Electricity)"""
        try:
            all_text = soup.get_text()
            
            # Patterns for energy carrier with better boundaries and more comprehensive matching
            carrier_patterns = [
                r'[Ww]esentliche\s+Energieträger[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Wesentliche Energieträger: Gas"
                r'[Ee]nergieträger[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Energieträger: Gas"
                r'[Ee]nergy\s+carrier[:\s]*([^,\n\r]+?)(?=\s*[,\n\r]|$)',  # "Energy carrier: Gas"
                r'\b[Gg]as\b',  # "Gas"
                r'\b[Oo]l\b',  # "Öl"
                r'\b[Ee]lektrizität\b',  # "Elektrizität"
                r'\b[Ee]lectricity\b',  # "Electricity"
                r'\b[Ff]ernwärme\b',  # "Fernwärme"
                r'\b[Dd]istrict\s+heating\b',  # "District heating"
                r'\b[Ww]ärmepumpe\b',  # "Wärmepumpe"
            ]
            
            for pattern in carrier_patterns:
                match = re.search(pattern, all_text, re.IGNORECASE)
                if match:
                    carrier = match.group(1).strip() if match.groups() else match.group(0)
                    # Clean up the carrier
                    carrier = re.sub(r'[:\s]+$', '', carrier)
                    if carrier and len(carrier) > 1 and len(carrier) < 30:  # Reasonable length
                        # Normalize common variations
                        carrier_lower = carrier.lower()
                        if 'gas' in carrier_lower:
                            return "Gas"
                        elif 'öl' in carrier_lower or 'oil' in carrier_lower:
                            return "Öl"
                        elif 'elektrizität' in carrier_lower or 'electricity' in carrier_lower:
                            return "Elektrizität"
                        elif 'fernwärme' in carrier_lower:
                            return "Fernwärme"
                        else:
                            return carrier
            
            return None
        except Exception as e:
            print(f"Error extracting energy carrier: {e}")
            return None

    def extract_available_from(self, soup: BeautifulSoup) -> Optional[str]:
        """Read the whole availability value (including the year of a quarter)."""
        attrs = self.extract_attributes_dict(soup)
        for key in ('AVAILABLE_DATE_FREETEXT', 'AVAILABLE_NOW', 'AVAILABLE_DATE'):
            if attrs.get(key):
                return attrs[key][0]
        available_patterns = [
            (rf"Verfügbar ab: ({AVAILABLE_DATE}|\w+)", None),
            (r"Verfügbar ab sofort", "sofort"),
            (rf"Beziehbar ab: ({AVAILABLE_DATE}|\w+)", None)
        ]
        text_content = soup.get_text(' ', strip=True)
        for pattern, value in available_patterns:
            match = re.search(pattern, text_content, re.IGNORECASE)
            if match:
                return value if value else (match.group(1).strip() if len(match.groups()) > 0 else "sofort")
        return None

    def extract_street_view(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract street view: 1 = main street, 0 = quiet/inner court"""
        try:
            all_text = soup.get_text()
            address_text = ''
            address_selectors = ['[data-testid="object-location-address"]', '.address-line', '.location-address']
            for selector in address_selectors:
                elem = soup.select_one(selector)
                if elem:
                    address_text = elem.get_text()
                    break
            if not address_text:
                address_text = all_text

            main_street_patterns = [r'Straße', r'gasse', r'platz', r'weg', r'allee', r'ring']
            quiet_patterns = [r'Hof', r'Ruhelage', r'innenliegend']

            has_main_street = any(re.search(p, address_text, re.IGNORECASE) for p in main_street_patterns)
            has_quiet = any(re.search(p, address_text, re.IGNORECASE) for p in quiet_patterns)

            if has_quiet:
                return 0
            if has_main_street:
                return 1
            return None
        except Exception as e:
            print(f"Error extracting street view: {e}")
            return None

    def extract_orientation(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract orientation as ordinal: N=0, NE/NW=30, E/W=50, SE/SW=70, S=100"""
        try:
            all_text = soup.get_text()
            orientation_patterns = [
                (r'Südosten|SO| southeast', 70),
                (r'Südwesten|SW|southwest', 70),
                (r'Nordosten|NO|northeast', 30),
                (r'Nordwesten|NW|northwest', 30),
                (r'\bSüd\b|\bS\b.*\bseite\b|south', 100),
                (r'\bNord\b|\bN\b.*\bseite\b|north', 0),
                (r'\bOst\b|\bO\b.*\bseite\b|east', 50),
                (r'\bWest\b|\bW\b.*\bseite\b|west', 50),
            ]
            for pattern, score in orientation_patterns:
                if re.search(pattern, all_text, re.IGNORECASE):
                    return score
            return None
        except Exception as e:
            print(f"Error extracting orientation: {e}")
            return None

    def extract_balcony_terrace(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract balcony/terrace presence: 1 = has outdoor space, 0 = none"""
        try:
            all_text = soup.get_text()
            outdoor_patterns = [r'Balkon', r'Terrasse', r'Loggia']
            for pattern in outdoor_patterns:
                if re.search(pattern, all_text, re.IGNORECASE):
                    return 1
            return 0
        except Exception as e:
            print(f"Error extracting balcony/terrace: {e}")
            return None

    def extract_image_url(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract main image URL from listing"""
        try:
            # Try to find image in meta tags first (most reliable)
            meta_img = soup.find('meta', property='og:image')
            if meta_img and meta_img.get('content'):
                return meta_img['content']
            
            # Try other meta tags
            meta_img = soup.find('meta', {'name': 'twitter:image'})
            if meta_img and meta_img.get('content'):
                return meta_img['content']
            
            # Try to find image in structured data
            script_tags = soup.find_all('script', type='application/ld+json')
            for script in script_tags:
                try:
                    data = json.loads(script.string)
                    if isinstance(data, dict):
                        # Check for image in various structured data formats
                        image = data.get('image') or data.get('photo') or data.get('thumbnail')
                        if image:
                            if isinstance(image, str):
                                return image
                            elif isinstance(image, list) and len(image) > 0:
                                return image[0]
                            elif isinstance(image, dict) and 'url' in image:
                                return image['url']
                except (json.JSONDecodeError, AttributeError):
                    continue
            
            # Try to find main image in gallery or main content
            # Look for images with specific classes or IDs that indicate main property image
            image_selectors = [
                '[data-testid*="main-image"]',
                '[data-testid*="gallery"] img',
                '.gallery img',
                '.main-image img',
                '.property-image img',
                '.listing-image img',
                'img[alt*="Hauptbild"]',
                'img[alt*="main"]',
                'img[alt*="property"]'
            ]
            
            for selector in image_selectors:
                img_elem = soup.select_one(selector)
                if img_elem and img_elem.get('src'):
                    src = img_elem['src']
                    # Ensure it's a valid image URL
                    if src.startswith('http') and any(ext in src.lower() for ext in ['.jpg', '.jpeg', '.png', '.webp']):
                        return src
            
            # Fallback: find first image that looks like a property image
            for img in soup.find_all('img'):
                src = img.get('src', '')
                alt = img.get('alt', '').lower()
                
                # Skip small images, icons, and non-property images
                if (src.startswith('http') and 
                    any(ext in src.lower() for ext in ['.jpg', '.jpeg', '.png', '.webp']) and
                    not any(skip in alt for skip in ['icon', 'logo', 'avatar', 'profile']) and
                    not any(skip in src.lower() for skip in ['icon', 'logo', 'avatar', 'profile', 'placeholder'])):
                    
                    # Check if image size suggests it's a main image (not too small)
                    width = img.get('width')
                    height = img.get('height')
                    if width and height:
                        try:
                            w, h = int(width), int(height)
                            if w >= 300 and h >= 200:  # Reasonable size for property image
                                return src
                        except ValueError:
                            pass
                    # If no size info, only accept if URL doesn't look like a thumbnail/icon
                    skip_patterns = ['icon', 'logo', 'avatar', 'profile', 'placeholder', 'thumb', 'small', 'tiny']
                    if not any(p in src.lower() for p in skip_patterns):
                        return src
            
            return None
            
        except Exception as e:
            print(f"Error extracting image URL: {e}")
            return None

    def calculate_ubahn_distance(self, bezirk: str, address: str) -> Optional[int]:
        """Calculate U-Bahn walking distance"""
        if not bezirk:
            return None
            
        # District-based fallback times
        district_times = {
            '1010': 5, '1020': 8, '1030': 10, '1040': 7, '1050': 9,
            '1060': 6, '1070': 5, '1080': 8, '1090': 7, '1100': 12,
            '1120': 10, '1130': 15, '1140': 12, '1150': 8, '1160': 10,
            '1190': 15, '1210': 12, '1220': 18
        }
        
        return district_times.get(bezirk, 15)

    def scrape_search_agent_page(self, alert_url: str, max_pages: int = 3) -> List[Listing]:
        return self.scrape_search_results(alert_url, max_pages)

    def listing_pages(self, alert_url, max_pages):
        def fetch(page):
            parsed = urlparse(alert_url)
            query = parse_qs(parsed.query, keep_blank_values=True)
            query['page'] = [str(page)]
            if getattr(self, 'rotate_pages', False) is True:
                # Scheduled passes ask for the newest ads, 90 per request instead of 30.
                query.update(rows=['90'], sort=['1'])
            url = urlunparse(parsed._replace(query=urlencode(query, doseq=True)))
            response = self._fetch_with_retry(url)
            if response is None:
                raise RuntimeError("Search page unavailable")
            response.raise_for_status()
            soup = BeautifulSoup(response.content, 'html.parser')
            return [link for link in self.extract_listing_urls(soup)
                    if '/d/eigentumswohnung/wien/' in link or '/d/neubauprojekt/wien/' in link]

        hourly = getattr(self, 'quick_scan', False) is True
        for page, links in search_pages(self, 'willhaben', max_pages, fetch):
            units, expansions, left = [], 0, 0
            for link in links:
                found = [link]
                if self.is_project_url(link):
                    if hourly and expansions + len(units) >= MAX_DETAIL_FETCHES_PER_POLL:
                        left += 1
                        continue
                    expansions += 1
                    try:
                        found = self.expand_project_to_units(link)
                    except WillhabenPaused as exc:
                        logger.warning("Stopping project expansion: %s", exc)
                        return
                found = [url for url in found if '/d/eigentumswohnung/wien/' in url and url not in units]
                if hourly:
                    # shortcut: unsaved ads are fetched again each visit, record seen URLs if they crowd out new ads
                    unseen = [url for url in found if not self.mongo.listing_exists(url)]
                    # Ads we already hold prove the search works even when nothing is new.
                    self.detail_checks.cached += len(found) - len(unseen)
                    found = unseen
                units.extend(found)
            if hourly:
                # shortcut: 25 requests per visit after the search, raise it if ads are left over every hour
                room = MAX_DETAIL_FETCHES_PER_POLL - expansions
                left += len(units[room:])
                units = units[:room]
                if left:
                    logger.info("Willhaben hourly visit: %d listings left for a later visit (limit %d requests)",
                                left, MAX_DETAIL_FETCHES_PER_POLL)
            yield page, units

    def _ensure_serializable(self, data):
        """Ensure all data is JSON serializable for MongoDB"""
        if isinstance(data, Coordinates):
            return {'lat': data.lat, 'lon': data.lon}
        if isinstance(data, dict):
            return {key: self._ensure_serializable(value) for key, value in data.items()}
        elif isinstance(data, list):
            return [self._ensure_serializable(item) for item in data]
        elif hasattr(data, '__dict__'):
            # Convert objects to dictionaries
            return self._ensure_serializable(data.__dict__)
        elif isinstance(data, (str, int, float, bool, type(None))):
            return data
        else:
            # Convert anything else to string
            return str(data)

    def close(self):
        """The caller still needs its shared client for saves and coverage checks."""
        if getattr(self, '_owns_mongo', False):
            self._owns_mongo = False
            self.mongo.close()
        if hasattr(self, 'session'):
            self.session.close()

    def __del__(self):
        """Destructor to ensure connections are closed"""
        self.close()
