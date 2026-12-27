#!/usr/bin/env python3
"""
Test script for listing coordinate fields
"""

import sys
import os

# Add the Project directory to the path
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Domain.listing import Listing
from Domain.sources import Source


def test_listing_coordinate_fields_default_to_none():
    """New coordinate fields should default to None."""
    url = "https://example.com"
    listing = Listing(url=url, source=Source.WILLHABEN)
    assert listing.coordinates is None
    assert listing.coordinate_source is None
    assert listing.landmark_hint is None
