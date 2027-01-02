"""Public Vienna apartment search pages with labelled detail fields."""
import json
import logging
import re
import time
from urllib.parse import urljoin

import requests
from bs4 import BeautifulSoup

from Application.helpers.listing_validator import validated_detail_url
from Application.helpers.utils import smart_sleep
from Application.scraping.ad_photos import ad_photos, secure
from Application.scraping.energy_certificate import certificate_hwb_values, described_hwb, verified_certificate
from Application.scraping.field_extractors import apply_bank_score, extract_maklerprovision_pct
from Application.scraping.purchase_quality import (
    NEWSPAPERS, PORTALS, advertised_agency, auction_ad, detail_link, set_advertised_walk,
)
from Application.scraping.purchase_scan import PurchaseScraper, search_pages
from Domain.brand import AGENT, SITE
from Domain.listing import Listing
from Domain.location import Coordinates
from Domain.sources import Source


def text(node):
    return ' '.join(node.get_text(' ', strip=True).split()).replace('\xad', '') if node else ''


def number(value):
    # Reject ranges and unlabelled extra amounts rather than joining their digits.
    if re.fullmatch(r'\d+\.\d{1,2}', value):  # FindMyHome also prints "3.0" rooms.
        return float(value)
    match = re.fullmatch(r'(?:€\s*)?(\d+(?:[. ]\d{3})*(?:,\d+)?)(?:\s*(?:€|m²|m 2|EUR))?', value)
    if match:
        return float(match[1].replace(' ', '').replace('.', '').replace(',', '.'))


def parse_ad(source, url, soup, *, umland=False, houses=False):
    """Read one ad for a Vienna flat, a Vienna house, or a house or flat in the towns around Vienna."""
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
        kind = fields.get('Immobilientyp', '')
        if not re.search('Haus' if houses else 'Haus|Wohnung' if umland else 'Wohnung', kind):
            return None
        if houses and 'Rendite' in kind:  # A whole rental building.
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
            if fields.get('Immobilienart') not in (('Haus - Eigentum',) if houses else ('Wohnung - Eigentum', 'Eigentum')):
                return None
            location = fields.get('Anschrift', '')
            area = fields.get('Fläche', '')
            slide = soup.select_one('#objektdetailContainer img.sliderGal[src]')
            if slide:
                photo = secure(urljoin(url, slide['src']))
        else:
            if fields.get('Objektart') != 'Wohnung':
                return None
            location = text(soup.h1.parent.find('a'))
            for label in soup.find_all('span', string=['Wohnfläche', 'Zimmer']):
                fields[text(label)] = text(label.find_previous_sibling())
            area = fields.get('Wohnfläche', '')

    district = re.search(r'\b([23]\d{3})(?= \D)' if umland else r'\b(1(?:0[1-9]|1\d|2[0-3])0)\b', location)
    if not district or 'Kaufpreis' not in fields:
        return None
    description = text(soup.select_one('#description-text, #show_1_desc, #eac-data-descriptions, #beschreibung'))
    fee = fields.get('Provision', fields.get('Provision für Käufer', ''))
    year = fields.get('Baujahr', '')
    hwb_values = [re.sub(r'\s*kWh/\(?m\s*[²2]\s*a\)?$', '', fields[key], flags=re.I)
                  for key in ('Heizwärmebedarf', 'HWB') if key in fields]
    if source == 'findmyhome':
        energy = text(soup.select_one('#energieausweis2, #energy_certif'))
        hwb_values += certificate_hwb_values(energy)
    if source in ('findmyhome', 'immo_sn'):
        # "1.200" could be a thousands separator.
        usable_hwb = [value for value in hwb_values if not re.match(r'\s*\d\.\d{3}(?!\d)', value)
                      and verified_certificate([], [value], []).hwb_value]
        # Conflicting structured readings stay unknown. The description must not pick one of them.
        described = None if usable_hwb else described_hwb(description)
        # A placeholder such as "0" does not contradict a valid reading.
        hwb_values = usable_hwb or ([described or 'unclear'] if described or hwb_values else [])
    running_costs = number(fields.get('Betriebskosten', ''))
    vat = number(fields.get('MWSt.', '')) if source == 'wohnnet' else None
    if running_costs and vat and vat >= running_costs * .1 - .01:
        # Wohnnet lists these costs without VAT. Its VAT can also cover heating, so add the 10 percent for running costs.
        running_costs = round(running_costs * 1.1, 2)
    certificate = verified_certificate(
        [fields[key] for key in ('Klasse Heizwärmebedarf', 'HWB-Energieeffizienzklasse') if key in fields],
        hwb_values,
        [fields[key] for key in ('Gesamtenergieeffizienz-Faktor', 'fGEE') if key in fields],
    )
    listing = Listing(
        url=url, source=Source(source), title=title, bezirk=district[1], address=location,
        agency_name=advertised_agency(soup),
        coordinates=pin, coordinate_source='publisher' if pin else None,
        price_total=number(fields['Kaufpreis']), area_m2=number(area), rooms=number(fields.get('Zimmer', '')),
        price_on_request=bool(re.fullmatch(r'(?:Preis )?auf Anfrage', fields['Kaufpreis'], re.I)),
        year_built=int(year) if re.fullmatch(r'(?:1[5-9]|20)\d{2}', year) else None,
        condition=fields.get('Zustand'),
        image_url=photo if photo and photo.startswith('https://') else None,
        image_urls=ad_photos(source, soup, url),
        description=description, processed_at=time.time(),
        available_from=fields.get('Beziehbar ab') or fields.get('Verfügbar ab (Freitext)') or fields.get('Verfügbarkeit (Freitext)'),
        floor=fields.get('Stock') or fields.get('Etage') or fields.get('Stockwerk'),
        lift_present={'ja': True, 'nein': False}.get(fields.get('Lift', '').lower()),
        heating=fields.get('Heizung') or fields.get('Heizungsart'),
        betriebskosten=running_costs,
        ruecklage_eur_month=number(fields.get('Rücklage', '')),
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


class ListingRemoved(Exception):
    """The publisher explicitly withdrew this exact detail URL."""


class PortalScraper(PurchaseScraper):
    def __init__(self, source, mongo, criteria, *, umland=False, houses=False):
        self.source = source
        self.umland = umland
        self.houses = houses
        self.mongo = mongo
        self.criteria = criteria
        self.session = requests.Session()
        self.session.headers['User-Agent'] = f'{AGENT} (+{SITE})'

    def _get(self, url, **kwargs):
        try:
            return self.session.get(url, timeout=15, allow_redirects=False, **kwargs)
        except requests.Timeout:
            if self.source != 'findmyhome':
                raise
            logging.warning("FindMyHome request timed out. Retrying once in 5 seconds.")
            time.sleep(5)
            return self.session.get(url, timeout=30, allow_redirects=False, **kwargs)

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
            response = self._get(search_url, params=params)
            if self.source == 'wohnnet' and page > 1 and response.is_redirect:  # Past the last page, back to page 1.
                return []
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

    def scrape_single_listing(self, url, *, report_removal=False):
        if detail_link(self.source, url) != url:
            return None
        response = self._get(url)
        if response.status_code in (403, 429) or response.status_code >= 500:
            self.blocked = response.status_code in (403, 429)
            self.source_available = False
        if response.status_code != 200:
            if report_removal and self.source == 'findmyhome' and response.status_code == 404 and response.url == url:
                heading = text(BeautifulSoup(response.content, 'html.parser').h1)
                if re.fullmatch(r'404\s*[-–—]\s*Die gesuchte Immobilie ist leider weg\.', heading):
                    raise ListingRemoved(url)
            return None
        soup = BeautifulSoup(response.content, 'html.parser')
        if not validated_detail_url(url, soup, final_url=response.url):
            return None
        listing = parse_ad(self.source, url, soup, umland=self.umland, houses=self.houses)
        if listing:
            listing.validated_url = url
        return listing
