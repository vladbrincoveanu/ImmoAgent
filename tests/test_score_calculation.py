"""The simple score is the detailed score, never below zero."""
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.scoring import score_apartment_simple, score_apartment


def test_score_calculation():
    test_listings = [
        {
            'title': 'Test Property 1 - Low Score',
            'price_per_m2': 8000,  # High price per m2 (bad)
            'hwb_value': 150,  # High HWB (bad)
            'year_built': 1900,  # Old building (bad)
            'ubahn_walk_minutes': 15,  # Far from U-Bahn (bad)
            'school_walk_minutes': 20,  # Far from school (bad)
            'rooms': 1,  # Small (bad)
            'area_m2': 50,  # Small area (bad)
            'balcony_terrace': 0,  # No balcony (bad)
            'floor_level': 0,  # Ground floor (bad)
            'potential_growth_rating': 1,  # Low potential (bad)
            'renovation_needed_rating': 5,  # Major renovation needed (bad)
        },
        {
            'title': 'Test Property 2 - High Score',
            'price_per_m2': 4000,  # Good price per m2
            'hwb_value': 25,  # Good HWB
            'year_built': 2020,  # New building
            'ubahn_walk_minutes': 3,  # Close to U-Bahn
            'school_walk_minutes': 5,  # Close to school
            'rooms': 4,  # Large
            'area_m2': 120,  # Large area
            'balcony_terrace': 1,  # Has balcony
            'floor_level': 3,  # Good floor
            'potential_growth_rating': 5,  # High potential
            'renovation_needed_rating': 1,  # No renovation needed
        },
        {
            'title': 'Test Property 3 - Medium Score',
            'price_per_m2': 6000,  # Medium price per m2
            'hwb_value': 80,  # Medium HWB
            'year_built': 1980,  # Medium age
            'ubahn_walk_minutes': 8,  # Medium distance to U-Bahn
            'school_walk_minutes': 10,  # Medium distance to school
            'rooms': 2.5,  # Medium size
            'area_m2': 75,  # Medium area
            'balcony_terrace': 0,  # No balcony
            'floor_level': 2,  # Medium floor
            'potential_growth_rating': 3,  # Medium potential
            'renovation_needed_rating': 3,  # Medium renovation needed
        }
    ]

    for listing in test_listings:
        detailed, _ = score_apartment(listing)

        assert score_apartment_simple(listing) == max(0.0, detailed)
