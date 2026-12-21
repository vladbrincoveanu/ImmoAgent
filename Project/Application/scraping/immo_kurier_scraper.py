import requests
import json
import time
import re
from typing import Dict, List, Optional, Any
from bs4 import BeautifulSoup
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import urljoin

from Domain.listing import Listing
from Application.helpers.vienna_addresses import match_address
from Application.helpers.listing_validator import validated_detail_url
from Application.scraping.ad_photos import ad_photos
from Application.scraping.portal_scraper import number, text
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_scan import PurchaseScraper, search_pages
from Application.scraping.purchase_quality import advertised_agency, set_advertised_details, auction_ad, removed_redirect
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler
from Application.scraping.energy_certificate import advertised_energy
from Application.scraping.field_extractors import apply_bank_score
import logging
from Application.helpers.utils import get_walking_times, estimate_betriebskosten, load_config

DIBEO_BASE_URL = "https://www.dibeo.at"


def purchase_label(soup):
    labels = [node.find_next_sibling() for node in soup.select('.attribute-value span:first-child')
              if node.get_text(strip=True).rstrip(':') == 'Kaufpreis']
    if len(labels) == 1 and labels[0]:
        return ' '.join(labels[0].get_text(' ', strip=True).split())
    return ''


def on_request(label):
    return bool(re.fullmatch(r'(?:Preis )?auf Anfrage', label, re.I))


def summary_fields(soup):
    return [text(node) for node in soup.select('.article-params.stylized span.param')]


def dibeo_price(soup, url):
    """Match the unit's own EUR offer, never a project, fee or recommended ad."""
    key = advert_id('immo_kurier', url)
    if not key:
        return None
    label = purchase_label(soup)
    summary = summary_fields(soup)
    headline = summary[-1] if summary else ''
    if on_request(label):
        return (None, True) if not number(headline) else None

    amounts = set()
    for data in ImmoKurierScraper._json_ld_objects(soup):
        offer = data.get('offers')
        if not isinstance(offer, dict) or offer.get('priceCurrency') != 'EUR' or not offer.get('url'):
            continue
        if advert_id('immo_kurier', urljoin(url, offer['url'])) == key:
            amounts.add(number(str(offer.get('price'))))
    if len(amounts) != 1:
        return None
    amount = amounts.pop()
    if on_request(headline):
        # The cost section can contain only Nebenkosten and no Kaufpreis row.
        return (None, True) if not label and amount == 0 else None
    shown = number(label)
    if not shown or not amount or (headline.startswith('€') and number(headline) != shown):
        return None
    # Dibeo prints whole euros in both visible fields, but keeps cents in JSON-LD.
    if amount == shown or (headline == label and Decimal(str(amount)).quantize(1, ROUND_HALF_UP) == shown):
        return amount, False


def summary_area(soup):
    return next((number(field) for field in summary_fields(soup) if re.search(r'm\s*[²2]$', field)), None)


@dataclass
class Amenity:
    name: str
    distance_m: float
    type: str


class ImmoKurierScraper(PurchaseScraper):
    def __init__(self, config: Optional[Dict] = None, criteria_path: str = "criteria.json", telegram_config: Optional[Dict] = None, mongo_uri: Optional[str] = None):
        self.config = config if config is not None else load_config()
        self.base_url = self.config.get('immo_kurier', {}).get('base_url', DIBEO_BASE_URL)
        self.session = requests.Session()
        self.headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
        self.session.headers.update(self.headers)
        
        self.criteria = self.config.get('criteria', {}) if self.config else self.load_criteria(criteria_path)
        self.mongo = MongoDBHandler(uri=(self.config or {}).get('mongodb_uri') or mongo_uri or 'mongodb://localhost:27017/', maintain_indexes=False)

    def load_criteria(self, criteria_path: str) -> Dict:
        """Load criteria from JSON file"""
        try:
            with open(criteria_path, 'r') as f:
                return json.load(f)
        except Exception as e:
            print(f"Error loading criteria: {e}")
            return {}

    def extract_listing_urls(self, soup: BeautifulSoup) -> List[str]:
        """Restrict detail requests to the configured legacy site and Dibeo."""
        urls = []
        legacy = getattr(self, 'base_url', DIBEO_BASE_URL).rstrip('/')
        for link in soup.select('a[href], a[data-href], .stretched-link[href], .ci-search-result__link[href]'):
            href = link.get('href') or link.get('data-href')
            if not isinstance(href, str):
                continue
            base = DIBEO_BASE_URL if '/expose/' in href else legacy
            try:
                url = urljoin(base, href)
            except ValueError:
                continue
            if url.startswith((DIBEO_BASE_URL + '/expose/', legacy + '/immobilien/')):
                urls.append(url)
        return list(dict.fromkeys(urls))

    @staticmethod
    def _json_ld_objects(soup: BeautifulSoup):
        """Yield structured-data objects, including objects nested in @graph."""
        for script in soup.find_all('script', type='application/ld+json'):
            raw = script.string or script.get_text()
            if not raw:
                continue
            try:
                parsed = json.loads(raw)
            except (TypeError, json.JSONDecodeError):
                continue

            values = parsed if isinstance(parsed, list) else [parsed]
            for value in values:
                if not isinstance(value, dict):
                    continue
                yield value
                graph = value.get('@graph')
                if isinstance(graph, list):
                    yield from (item for item in graph if isinstance(item, dict))

    @staticmethod
    def _parse_amount(value: Any) -> Optional[float]:
        """Parse numeric prices from JSON-LD or German-formatted text."""
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return float(value)
        if not isinstance(value, str):
            return None

        match = re.search(r"-?[\d\s.,]+", value)
        if not match:
            return None
        number = match.group(0).replace('\xa0', '').replace(' ', '')
        if ',' in number and '.' in number:
            if number.rfind(',') > number.rfind('.'):
                number = number.replace('.', '').replace(',', '.')
            else:
                number = number.replace(',', '')
        elif ',' in number:
            number = number.replace(',', '.')
        elif number.count('.') > 1:
            number = number.replace('.', '')
        elif '.' in number and len(number.rsplit('.', 1)[1]) == 3:
            number = number.replace('.', '')

        try:
            return float(number)
        except ValueError:
            return None

    @staticmethod
    def _parse_measurement(value: str) -> Optional[float]:
        """Parse a decimal measurement without treating dots as thousands separators."""
        number = value.replace('\xa0', '').replace(' ', '')
        if ',' in number and '.' in number:
            if number.rfind(',') > number.rfind('.'):
                number = number.replace('.', '').replace(',', '.')
            else:
                number = number.replace(',', '')
        else:
            number = number.replace(',', '.')
        try:
            return float(number)
        except ValueError:
            return None

    @classmethod
    def _structured_address(cls, soup: BeautifulSoup) -> Optional[Dict[str, str]]:
        for data in cls._json_ld_objects(soup):
            if data.get('@type') not in ('PostalAddress', 'Apartment', 'Residence', 'Place', 'Product', 'RealEstateListing'):
                continue
            address = data if data.get('@type') == 'PostalAddress' else data.get('address')
            if not isinstance(address, dict):
                continue
            postal_code = address.get('postalCode')
            locality = address.get('addressLocality')
            if not postal_code or not locality:
                continue
            city = str(locality).split(',', 1)[0].strip()
            street = str(address.get('streetAddress') or '').strip()
            value = f"{street}, {postal_code} {city}" if street else f"{postal_code} {city}"
            return {
                'postal_code': str(postal_code),
                'city': city,
                'value': value,
            }
        return None

    def scrape_single_listing(self, url: str) -> Optional[Listing]:
        """Scrape a single listing and return a Listing object"""
        try:
            if auction_ad(url, None):
                return None
            response = self.session.get(url, headers=self.headers, timeout=20)
            if response.status_code in (403, 429):
                self.blocked = True
                self.source_available = False
                return None
            response.raise_for_status()
            if removed_redirect(response.url):
                return None
            soup = BeautifulSoup(response.content, 'html.parser')

            # Create a Listing object
            certificate = advertised_energy(soup)
            if url.startswith(DIBEO_BASE_URL + '/expose/'):
                price, enquiry = dibeo_price(soup, url) or (None, False)
            else:
                enquiry = on_request(purchase_label(soup))
                price = None if enquiry else self.extract_price(soup)
            listing = Listing(
                url=url,
                source=Source.IMMO_KURIER,
                title=self.extract_title(soup),
                bezirk=self.extract_bezirk(soup),
                address=self.extract_address(soup),
                price_total=price,
                price_on_request=enquiry,
                area_m2=self.extract_area(soup),
                rooms=self.extract_rooms(soup),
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
                image_url=self.extract_image_url(soup),
                image_urls=ad_photos('immo_kurier', soup, url),
                processed_at=time.time(),
                source_enum=Source.IMMO_KURIER
            )

            if auction_ad(url, listing.title):
                return None
            listing.validated_url = validated_detail_url(
                url, soup, final_url=response.url, status_code=response.status_code)
            if not listing.validated_url:
                return None

            # Calculate price per m2
            if listing.price_total and listing.area_m2:
                listing.price_per_m2 = listing.price_total / listing.area_m2

            listing.agency_name = advertised_agency(soup)
            set_advertised_details(listing, soup)
            if listing.bezirk:
                _, listing.school_walk_minutes = get_walking_times(listing.bezirk)

            # New fields for prime_new_build profile
            listing.street_view = self.extract_street_view(soup)
            listing.orientation = self.extract_orientation(soup)
            listing.floor_level = self.extract_floor_level(soup)
            listing.balcony_terrace = self.extract_balcony_terrace(soup)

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

            apply_bank_score(listing, soup.get_text())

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

    def extract_title(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract title from listing page"""
        selectors = [
            'h1',
            '.property-title',
            '.listing-title',
            '[data-testid*="title"]',
            '.expose-title'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        return None

    def extract_price(self, soup: BeautifulSoup) -> Optional[float]:
        """Legacy Kurier pages without an individual Dibeo URL."""
        if on_request(purchase_label(soup)) or any(map(on_request, summary_fields(soup))):
            return None
        for data in self._json_ld_objects(soup):
            offers = data.get('offers')
            if isinstance(offers, list):
                offers = next((item for item in offers if isinstance(item, dict)), None)
            if isinstance(offers, dict):
                price = self._parse_amount(offers.get('price'))
                if price is not None and price > 0:
                    return price
            price = self._parse_amount(data.get('price'))
            if price is not None and price > 0:
                return price

        selectors = [
            '.eps-item-price',
            '.property-price',
            '.listing-price',
            '[data-testid*="price"]',
            '.price',
            '.featured-listings__item__price strong',
            '.expose-price',
            '.price-value',
            '.kaufpreis',
            '.preis'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                # Filter out "Preis auf Anfrage" (Price on request)
                if 'anfrage' in text.lower() or 'auf anfrage' in text.lower():
                    continue
                price = self._parse_amount(text)
                if price is not None and price > 0:
                    return price
        
        # Fallback: search in all text for price patterns
        all_text = soup.get_text()
        price_patterns = [
            r'€\s*([\d\.,]+)',
            r'EUR\s*([\d\.,]+)',
            r'Kaufpreis[:\s]*([\d\.,]+)',
            r'Preis[:\s]*([\d\.,]+)'
        ]
        
        for pattern in price_patterns:
            price_match = re.search(pattern, all_text, re.IGNORECASE)
            if price_match:
                try:
                    price_text = price_match.group(1)
                    price = self._parse_amount(price_text)
                    if price is not None and price > 0:
                        return price
                except AttributeError:
                    continue
        
        return None

    def extract_area(self, soup: BeautifulSoup) -> Optional[float]:
        """Read the isolated field before any free text or related ads."""
        if soup.select_one('.article-params.stylized'):
            return summary_area(soup)
        selectors = [
            '.eps-item-area',
            '.property-area',
            '.listing-area',
            '[data-testid*="area"]',
            '.featured-listings__item__space strong',
            '.expose-area',
            '.area-value',
            '.wohnflaeche',
            '.flaeche'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                # Dibeo renders the unit as either m² or m<sup>2</sup>.
                match = re.search(r'(\d+(?:[.,]\d+)?)\s*m\s*(?:²|2)\b', text, re.IGNORECASE)
                if match:
                    area = self._parse_measurement(match.group(1))
                    if area is not None:
                        return area
        
        # Fallback: search in all text for area patterns
        all_text = soup.get_text()
        area_patterns = [
            r'(\d+(?:[.,]\d+)?)\s*m\s*(?:²|2)\b',
            r'Wohnfläche[:\s]*(\d+(?:[.,]\d+)?)',
            r'Fläche[:\s]*(\d+(?:[.,]\d+)?)',
            r'Größe[:\s]*(\d+(?:[.,]\d+)?)'
        ]
        
        for pattern in area_patterns:
            area_match = re.search(pattern, all_text, re.IGNORECASE)
            if area_match:
                area = self._parse_measurement(area_match.group(1))
                if area is not None:
                    return area
        
        return None

    def extract_rooms(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract room count from listing page"""
        for field in summary_fields(soup):
            if field.endswith(' Zimmer'):
                return number(field.removesuffix(' Zimmer'))
        selectors = [
            '.eps-item-rooms',
            '.property-rooms',
            '.listing-rooms',
            '[data-testid*="rooms"]',
            '.featured-listings__item__rooms strong',
            '.expose-rooms',
            '.rooms-value',
            '.zimmer',
            '.room-count'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                # Look for patterns like "4 Zimmer"
                match = re.search(r'(\d+(?:[.,]\d+)?)', text)
                if match:
                    room_str = match.group(1).replace(',', '.')
                    try:
                        return float(room_str)
                    except ValueError:
                        continue
        
        # Fallback: search in all text for room patterns
        all_text = soup.get_text()
        room_patterns = [
            r'(\d+(?:[.,]\d+)?)\s*Zimmer',
            r'Zimmer[:\s]*(\d+(?:[.,]\d+)?)',
            r'Räume[:\s]*(\d+(?:[.,]\d+)?)'
        ]
        
        for pattern in room_patterns:
            room_match = re.search(pattern, all_text, re.IGNORECASE)
            if room_match:
                try:
                    room_str = room_match.group(1).replace(',', '.')
                    return float(room_str)
                except ValueError:
                    continue
        
        return None

    def extract_bezirk(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract district from listing page"""
        structured_address = self._structured_address(soup)
        if structured_address and structured_address['city'].lower() == 'wien':
            return structured_address['postal_code']

        selectors = [
            '.property-address',
            '.listing-address',
            '[data-testid="property-address"]',
            '.expose-address',
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(' ', strip=True)
                # Look for patterns like "1010 Wien" or "1140 Wien"
                match = re.search(r'(\d{4})\s*Wien', text)
                if match:
                    return match.group(1)

        # Fallback: search in all text for district patterns
        all_text = soup.get_text()
        district_patterns = [
            r'(\d{4})\s*Wien',
            r'(\d{1,2})\.\s*Bezirk',
            r'Bezirk[:\s]*(\d{1,2})'
        ]
        
        for pattern in district_patterns:
            district_match = re.search(pattern, all_text)
            if district_match:
                district = district_match.group(1)
                # Convert 2-digit to 4-digit format if needed
                if len(district) == 1 or len(district) == 2:
                    district_map = {
                        '1': '1010', '2': '1020', '3': '1030', '4': '1040', '5': '1050',
                        '6': '1060', '7': '1070', '8': '1080', '9': '1090', '10': '1100',
                        '11': '1110', '12': '1120', '13': '1130', '14': '1140', '15': '1150',
                        '16': '1160', '17': '1170', '18': '1180', '19': '1190', '20': '1200',
                        '21': '1210', '22': '1220', '23': '1230'
                    }
                    return district_map.get(district, district)
                return district
        
        return None

    def extract_address(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract full address from listing page"""
        structured_address = self._structured_address(soup)
        selectors = '.property-address, .listing-address, [data-testid="property-address"], .expose-address'
        blocks = {elem.get_text(' ', strip=True) for elem in soup.select(selectors)}
        addresses = {text for text in blocks if text and ('Wien' in text or re.search(r'\d{4}', text))}
        if structured_address:
            code = structured_address['postal_code']
            locality = f"{code} {structured_address['city']}"
            value = structured_address['value']
            full = {text for text in addresses | {value} if text != locality}
            if len(full) > 1:
                door = match_address(value, code)
                if door and door[0] == 'exact' and all(match_address(text, code) == door for text in full):
                    return value
            if len(full) == 1:
                candidate = next(iter(full))
                if set(re.findall(r'\b\d{4}\b', candidate)) == {code}:
                    return candidate
            return locality
        if len(addresses) == 1:
            return addresses.pop()

        # Page-wide street matches can belong to a broker or another property.
        district = self.extract_bezirk(soup)
        return f"{district} Wien" if district else None

    def extract_year_built(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract year built from listing page with enhanced patterns"""
        selectors = [
            '.property-year',
            '.listing-year',
            '[data-testid*="year"]',
            '.expose-year',
            '.year-value',
            '.baujahr',
            '.construction-year',
            '.building-year',
            '[class*="year"]',
            '[class*="baujahr"]',
            '[class*="construction"]',
            '[class*="bauzeit"]',
            '[class*="erbaut"]',
            '.baujahr-value',
            '.year-built'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                year = self._extract_year_from_text(text)
                if year:
                    return year
        
        # Fallback: search in all text for year patterns
        all_text = soup.get_text()
        year = self._extract_year_from_text(all_text)
        if year:
            return year
        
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
        """Extract floor information from listing page"""
        selectors = [
            '.property-floor',
            '.listing-floor',
            '[data-testid*="floor"]',
            '.expose-floor',
            '.floor-value',
            '.stockwerk'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for floor patterns
        all_text = soup.get_text()
        floor_patterns = [
            r'Stock[:\s]*(\d+)',
            r'Etage[:\s]*(\d+)',
            r'(\d+)\.\s*Stock'
        ]
        
        for pattern in floor_patterns:
            floor_match = re.search(pattern, all_text, re.IGNORECASE)
            if floor_match:
                return f"{floor_match.group(1)}. Stock"
        
        return None

    def extract_condition(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract condition from listing page"""
        selectors = [
            '.property-condition',
            '.listing-condition',
            '[data-testid*="condition"]',
            '.expose-condition',
            '.condition-value',
            '.zustand'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for condition patterns
        all_text = soup.get_text()
        condition_patterns = [
            r'Zustand[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Condition[:\s]*([A-Za-zäöüßÄÖÜ\s]+)'
        ]
        
        for pattern in condition_patterns:
            condition_match = re.search(pattern, all_text, re.IGNORECASE)
            if condition_match:
                return condition_match.group(1).strip()
        
        return None

    def extract_heating(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract heating information from listing page"""
        selectors = [
            '.property-heating',
            '.listing-heating',
            '[data-testid*="heating"]',
            '.expose-heating',
            '.heating-value',
            '.heizung'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for heating patterns
        all_text = soup.get_text()
        heating_patterns = [
            r'Heizung[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Heating[:\s]*([A-Za-zäöüßÄÖÜ\s]+)'
        ]
        
        for pattern in heating_patterns:
            heating_match = re.search(pattern, all_text, re.IGNORECASE)
            if heating_match:
                return heating_match.group(1).strip()
        
        return None

    def extract_parking(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract parking information from listing page"""
        selectors = [
            '.property-parking',
            '.listing-parking',
            '[data-testid*="parking"]',
            '.expose-parking',
            '.parking-value',
            '.garage'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for parking patterns
        all_text = soup.get_text()
        parking_patterns = [
            r'Parken[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Parking[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Garage[:\s]*([A-Za-zäöüßÄÖÜ\s]+)'
        ]
        
        for pattern in parking_patterns:
            parking_match = re.search(pattern, all_text, re.IGNORECASE)
            if parking_match:
                return parking_match.group(1).strip()
        
        return None

    def extract_betriebskosten(self, soup: BeautifulSoup) -> Optional[float]:
        """Extract Betriebskosten from listing page"""
        selectors = [
            '.property-betriebskosten',
            '.listing-betriebskosten',
            '[data-testid*="betriebskosten"]',
            '.expose-betriebskosten',
            '.betriebskosten-value',
            '.nebenkosten'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                match = re.search(r'([\d\.,]+)', text)
                if match:
                    try:
                        return float(match.group(1).replace('.', '').replace(',', '.'))
                    except ValueError:
                        continue
        
        # Fallback: search in all text for Betriebskosten patterns
        all_text = soup.get_text()
        betriebskosten_patterns = [
            r'Betriebskosten[:\s]*([\d\.,]+)',
            r'Nebenkosten[:\s]*([\d\.,]+)',
            r'Operating costs[:\s]*([\d\.,]+)'
        ]
        
        for pattern in betriebskosten_patterns:
            betriebskosten_match = re.search(pattern, all_text, re.IGNORECASE)
            if betriebskosten_match:
                try:
                    return float(betriebskosten_match.group(1).replace('.', '').replace(',', '.'))
                except ValueError:
                    continue

        return None

    def extract_energy_class(self, soup: BeautifulSoup) -> Optional[str]:
        return advertised_energy(soup).energy_class

    def extract_hwb_value(self, soup: BeautifulSoup) -> Optional[float]:
        return advertised_energy(soup).hwb_value

    def extract_fgee_value(self, soup: BeautifulSoup) -> Optional[float]:
        return advertised_energy(soup).fgee_value

    def extract_heating_type(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract heating type from listing page"""
        selectors = [
            '.property-heating-type',
            '.listing-heating-type',
            '[data-testid*="heating-type"]',
            '.expose-heating-type',
            '.heating-type-value'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for heating type patterns
        all_text = soup.get_text()
        heating_type_patterns = [
            r'Heizungstyp[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Heating type[:\s]*([A-Za-zäöüßÄÖÜ\s]+)'
        ]
        
        for pattern in heating_type_patterns:
            heating_type_match = re.search(pattern, all_text, re.IGNORECASE)
            if heating_type_match:
                return heating_type_match.group(1).strip()
        
        return None

    def extract_energy_carrier(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract energy carrier from listing page"""
        selectors = [
            '.property-energy-carrier',
            '.listing-energy-carrier',
            '[data-testid*="energy-carrier"]',
            '.expose-energy-carrier',
            '.energy-carrier-value'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for energy carrier patterns
        all_text = soup.get_text()
        energy_carrier_patterns = [
            r'Energieträger[:\s]*([A-Za-zäöüßÄÖÜ\s]+)',
            r'Energy carrier[:\s]*([A-Za-zäöüßÄÖÜ\s]+)'
        ]
        
        for pattern in energy_carrier_patterns:
            energy_carrier_match = re.search(pattern, all_text, re.IGNORECASE)
            if energy_carrier_match:
                return energy_carrier_match.group(1).strip()
        
        return None

    def extract_available_from(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract available from date from listing page"""
        selectors = [
            '.property-available-from',
            '.listing-available-from',
            '[data-testid*="available"]',
            '.expose-available-from',
            '.available-from-value'
        ]
        
        for selector in selectors:
            elem = soup.select_one(selector)
            if elem:
                text = elem.get_text(strip=True)
                if text:
                    return text
        
        # Fallback: search in all text for available from patterns
        all_text = soup.get_text()
        available_patterns = [
            r'Verfügbar ab[:\s]*([\d\.]+)',
            r'Available from[:\s]*([\d\.]+)'
        ]
        
        for pattern in available_patterns:
            available_match = re.search(pattern, all_text, re.IGNORECASE)
            if available_match:
                return available_match.group(1)
        
        return None

    def extract_street_view(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract street view: 1 = main street, 0 = quiet/inner court"""
        try:
            all_text = soup.get_text()
            address_text = ''
            address_selectors = ['.property-address', '.listing-address', '.address', '[data-testid*="address"]']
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
            logging.error(f"Error extracting street view: {e}")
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
            logging.error(f"Error extracting orientation: {e}")
            return None

    def extract_floor_level(self, soup: BeautifulSoup) -> Optional[int]:
        """Extract floor level as integer: 0=ground, 1+=floors"""
        try:
            all_text = soup.get_text()
            floor_patterns = [
                (r'hochparterre', 0),
                (r'erdgeschoss|ground\s*floor', 0),
                (r'dachgeschoss|attic', 4),
                (r'(\d+)\.\s*[Ss]tock|(\d+)\.\s*[Ee]tage|(\d+)\s*[Ss]tock', None),
            ]
            for pattern, level in floor_patterns:
                match = re.search(pattern, all_text, re.IGNORECASE)
                if match:
                    if level is not None:
                        return level
                    for group in match.groups():
                        if group:
                            return int(group)
            return None
        except Exception as e:
            logging.error(f"Error extracting floor level: {e}")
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
            logging.error(f"Error extracting balcony/terrace: {e}")
            return None

    def extract_image_url(self, soup: BeautifulSoup) -> Optional[str]:
        """Extract main image URL from listing page"""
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
            image_selectors = [
                '[data-testid*="main-image"]',
                '[data-testid*="gallery"] img',
                '.gallery img',
                '.main-image img',
                '.property-image img',
                '.listing-image img',
                '.expose-image img',
                '.image-gallery img',
                'img[alt*="Hauptbild"]',
                'img[alt*="main"]',
                'img[alt*="property"]',
                '.carousel img',
                '.slider img'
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
                    else:
                        # If no size info, assume it's a main image if it has a reasonable URL
                        return src
            
            return None
            
        except Exception as e:
            print(f"Error extracting image URL: {e}")
            return None

    def estimate_down_payment(self, purchase_price: float) -> float:
        """Estimate down payment (typically 20% in Austria)"""
        return purchase_price * 0.2

    def calculate_total_monthly_cost(self, monthly_rate: Optional[float], betriebskosten: Optional[float]) -> Optional[float]:
        """Calculate total monthly cost including mortgage and Betriebskosten"""
        if monthly_rate is None and betriebskosten is None:
            return None
        
        total = 0
        if monthly_rate:
            total += monthly_rate
        if betriebskosten:
            total += betriebskosten
        
        return round(total, 2)

    def listing_pages(self, search_url, max_pages):
        def fetch(page):
            separator = '&' if '?' in search_url else '?'
            response = self.session.get(f"{search_url}{separator}page={page}", headers=self.headers, timeout=20)
            response.raise_for_status()
            return self.extract_listing_urls(BeautifulSoup(response.content, 'html.parser'))

        return search_pages(self, 'immo_kurier', max_pages, fetch)

    def close(self):
        """Close the session"""
        if hasattr(self, 'session'):
            self.session.close()

    def __del__(self):
        """Cleanup when object is destroyed"""
        self.close()
