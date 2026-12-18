"""Public Vienna apartment search pages with labelled detail fields."""
import json
import re
import time
from urllib.parse import urljoin, urlsplit

import requests
from bs4 import BeautifulSoup

from Application.helpers.listing_validator import validated_detail_url
from Application.helpers.utils import smart_sleep
from Application.scraping.energy_certificate import verified_certificate
from Application.scraping.field_extractors import apply_bank_score, extract_maklerprovision_pct
from Application.scraping.purchase_quality import auction_ad, set_advertised_walk
from Application.scraping.purchase_scan import PurchaseScraper, search_pages
from Domain.listing import Listing
from Domain.location import Coordinates
from Domain.sources import Source

# Only individual ads on the publisher's own host, including on backlog retries.
NEWSPAPERS = {
    'nachrichten': 'immobilien.nachrichten.at',
    'immo_sn': 'immo.sn.at',
    'tips': 'immobilien.tips.at',
}
PORTALS = {
    'wohnnet': ('https://www.wohnnet.at/immobilien/wohnungen-kaufen/wien/',
                r'/immobilien/[\w-]+-kauf-[\w-]+-\d+'),
    'findmyhome': ('https://www.findmyhome.at/immo/wohnung-kaufen/wien', r'/\d{6,}'),
    **{source: (f'https://{host}/kaufen/wohnung/wien', r'/immobilien/[\w-]+-[A-Z0-9]{6,}')
       for source, host in NEWSPAPERS.items()},
    'ohne_makler': ('https://www.ohne-makler.at/immobilien/wohnung-kaufen/wien/', r'/immobilie/\d+/'),
}


def detail_link(source, href):
    base, path = PORTALS[source]
    try:
        link = urlsplit(urljoin(base, href))
    except ValueError:
        return None
    if link.scheme == 'https' and link.netloc == urlsplit(base).netloc and re.fullmatch(path, link.path):
        return link._replace(query='', fragment='').geturl()


def text(node):
    return ' '.join(node.get_text(' ', strip=True).split()).replace('\xad', '') if node else ''


def number(value):
    # Reject ranges and unlabelled extra amounts rather than joining their digits.
    if re.fullmatch(r'\d+\.\d{1,2}', value):  # FindMyHome also prints "3.0" rooms.
        return float(value)
    match = re.fullmatch(r'(?:€\s*)?(\d+(?:[. ]\d{3})*(?:,\d+)?)(?:\s*(?:€|m²|m 2|EUR))?', value)
    if match:
        return float(match[1].replace(' ', '').replace('.', '').replace(',', '.'))


def parse_ad(source, url, soup):
    title = text(soup.h1)
    if not title or auction_ad(url, title):
        return None
    image = soup.select_one('meta[property="og:image"]')
    photo = image.get('content') if image else None
    fields = {}
    pin = None
    if source == 'wohnnet':
        for row in soup.select('section[id^="attributes-"] .row'):
            for label in row.select('.text-nowrap'):
                fields[text(label)] = text(label.find_next_sibling('div'))
        location = text(soup.select_one('.breadcrumb li:nth-last-child(2)'))
        area = fields.get('Wohnen', '')
    elif source in NEWSPAPERS:
        fields = {text(label): text(label.find_next_sibling(class_='col-value'))
                  for label in soup.select('.col-expose-details .col-label')}
        if 'Wohnung' not in fields.get('Immobilientyp', ''):
            return None
        location = fields.get('Adresse', '')
        marker = soup.select_one('.js-map-single[data-center]')
        if marker:
            try:
                center = json.loads(marker['data-center'])
                pin = Coordinates(float(center['lat']), float(center['lon']))
            except (ValueError, KeyError, TypeError):
                pass
        area = fields.get('Wohnfläche', '')
    else:
        for row in soup.select('#objektdetailContainer tr' if source == 'findmyhome' else 'table tr'):
            cells = row.find_all('td', recursive=False)
            if len(cells) == 2:
                fields[text(cells[0]).rstrip(':')] = text(cells[1])
        if source == 'findmyhome':
            if fields.get('Immobilienart') not in ('Wohnung - Eigentum', 'Eigentum'):
                return None
            location = fields.get('Anschrift', '')
            area = fields.get('Fläche', '')
            slide = soup.select_one('#objektdetailContainer img.sliderGal[src]')
            if slide:
                photo = urljoin(url, slide['src'])
        else:
            if fields.get('Objektart') != 'Wohnung':
                return None
            location = text(soup.h1.parent.find('a'))
            for label in soup.find_all('span', string=['Wohnfläche', 'Zimmer']):
                fields[text(label)] = text(label.find_previous_sibling())
            area = fields.get('Wohnfläche', '')

    district = re.search(r'\b(1(?:0[1-9]|1\d|2[0-3])0)\b', location)
    if not district or 'Kaufpreis' not in fields:
        return None
    description = text(soup.select_one('#description-text, #show_1_beschreibung, #eac-data-descriptions, #beschreibung'))
    fee = fields.get('Provision', fields.get('Provision für Käufer', ''))
    year = fields.get('Baujahr', '')
    certificate = verified_certificate(
        [fields[key] for key in ('Klasse Heizwärmebedarf', 'HWB-Energieeffizienzklasse') if key in fields],
        [re.sub(r'\s*kWh/\(?m\s*[²2]\s*a\)?$', '', fields[key], flags=re.I)
         for key in ('Heizwärmebedarf', 'HWB') if key in fields],
        [fields[key] for key in ('Gesamtenergieeffizienz-Faktor', 'fGEE') if key in fields],
    )
    listing = Listing(
        url=url, source=Source(source), title=title, bezirk=district[1], address=location,
        coordinates=pin, coordinate_source='publisher' if pin else None,
        price_total=number(fields['Kaufpreis']), area_m2=number(area), rooms=number(fields.get('Zimmer', '')),
        year_built=int(year) if re.fullmatch(r'(?:1[5-9]|20)\d{2}', year) else None,
        condition=fields.get('Zustand'),
        image_url=photo if photo and photo.startswith('https://') else None,
        description=description[:4000], processed_at=time.time(),
        maklerprovision_pct=extract_maklerprovision_pct((f'provision: {fee}' if fee else description).lower()),
        energy_class=certificate.energy_class, hwb_class_verified=certificate.energy_class is not None,
        hwb_value=certificate.hwb_value, fgee_value=certificate.fgee_value,
    )
    if listing.price_total and listing.area_m2:
        listing.price_per_m2 = listing.price_total / listing.area_m2
    ad = title + ' ' + description
    set_advertised_walk(listing, ad)
    apply_bank_score(listing, ad)
    return listing


class PortalScraper(PurchaseScraper):
    def __init__(self, source, mongo, criteria):
        self.source = source
        self.mongo = mongo
        self.criteria = criteria
        self.session = requests.Session()
        self.session.headers['User-Agent'] = 'ImmoAgent/1.0 (+https://github.com/vladbrincoveanu/ImmoAgent)'

    def listing_pages(self, search_url, max_pages):
        def fetch(page):
            params = {}
            if page > 1:
                if self.source == 'ohne_makler':  # Single public results page.
                    return []
                smart_sleep(1)
                if self.source == 'findmyhome':
                    params = {'entry': (page - 1) * 20}
                else:
                    params = {'seite' if self.source == 'wohnnet' else 'page': page}
            response = self.session.get(search_url, params=params, timeout=15, allow_redirects=False)
            response.raise_for_status()
            if response.status_code != 200:
                raise ValueError('Unexpected search response')
            soup = BeautifulSoup(response.content, 'html.parser')
            if self.source in NEWSPAPERS:
                # The same cards would otherwise be retried on every warm scan.
                for label in soup.find_all(string=re.compile(r'^\s*Preis auf Anfrage\s*$', re.I)):
                    card = label.find_parent(class_='card')
                    if card:
                        card.decompose()
            return [link for a in soup.select('a[href]') if (link := detail_link(self.source, a['href']))]

        return search_pages(self, self.source, max_pages, fetch)

    def scrape_single_listing(self, url):
        if detail_link(self.source, url) != url:
            return None
        response = self.session.get(url, timeout=15, allow_redirects=False)
        if response.status_code in (403, 429) or response.status_code >= 500:
            self.blocked = response.status_code in (403, 429)
            self.source_available = False
        if response.status_code != 200:
            return None
        soup = BeautifulSoup(response.content, 'html.parser')
        if not validated_detail_url(url, soup, final_url=response.url):
            return None
        listing = parse_ad(self.source, url, soup)
        if listing:
            listing.validated_url = url
        return listing
