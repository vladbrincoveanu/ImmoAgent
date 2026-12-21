"""Every photo of one ad in the publisher's order, read from a page that was fetched anyway."""
import json
import logging
import re
from urllib.parse import parse_qs, urljoin, urlsplit

from Application.scraping.purchase_quality import NEWSPAPERS

WILLHABEN_PHOTOS = 'https://cache.willhaben.at/mmo/'


def secure(photo):
    return photo.replace('http:', 'https:', 1) if photo.startswith('http://media01.immformer.com/immformer/MediaService?') else photo


def _photos(source, page, url):
    if source == 'willhaben':  # The ad's embedded JSON
        return [image['referenceImageUrl'] for image in (page.get('advertImageList') or {}).get('advertImage') or []]
    if source == 'immo_kurier':
        return [node['srcset'].replace('/tiny-webp/', '/big-webp/')
                for node in page.select('bb-thumbnails source[type="image/webp"][srcset]')]
    if source == 'wohnnet':
        return [urljoin(url, path) for image in page.select('#imageSlideShow img[src]')
                for path in parse_qs(urlsplit(image['src']).query).get('path', [])]
    if source == 'findmyhome':
        return [secure(urljoin(url, image['src'])) for image in page.select('#objektdetailContainer img.sliderGal[src]')]
    if source == 'ohne_makler':  # The gallery links expire. These redirect to a fresh one.
        return [f'{url}picture/{n}/full.jpg' for n in range(len(page.select('a.glightbox[data-glightbox*="type: image"]')))]
    if source in NEWSPAPERS:
        gallery = page.select_one('.photo-gallery[data-items]')
        return [image['src'] for image in json.loads(gallery['data-items'])] if gallery else []
    return []


def ad_photos(source, page, url):
    """A changed gallery must never cost us the ad or its price."""
    try:
        photos = _photos(source, page, url)
        return list(dict.fromkeys(photo for photo in photos if re.match(r'https://[^/\s]+/\S+$', photo)))
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        logging.warning('Could not read the %s gallery (%s)', source, type(error).__name__)
        return []
