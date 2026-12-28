"""Ratings stay on their 1-5 scale and the score stays a number."""
import math
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.rating_calculator import calculate_all_ratings
from Application.scoring import score_apartment


def test_rating_calculation():
    # Test case 1: Modern apartment in good district
    modern_apartment = {
        'title': 'Neue Wohnung mit Balkon',
        'year_built': 2020,
        'bezirk': '1020',
        'energy_class': 'A',
        'condition': 'Erstbezug',
        'ubahn_walk_minutes': 3,
        'heating_type': 'Fernwärme',
        'special_features': ['Balkon', 'Aufzug'],
        'floor': 2
    }
    
    # Test case 2: Old apartment in outer district
    old_apartment = {
        'title': 'Altbau Wohnung',
        'year_built': 1950,
        'bezirk': '1210',
        'energy_class': 'F',
        'condition': 'Sanierungsbedürftig',
        'ubahn_walk_minutes': 12,
        'heating_type': 'Ölheizung',
        'special_features': [],
        'floor': 1
    }
    
    # Test case 3: Medium apartment
    medium_apartment = {
        'title': 'Standard Wohnung',
        'year_built': 1995,
        'bezirk': '1120',
        'energy_class': 'C',
        'condition': 'Gut',
        'ubahn_walk_minutes': 8,
        'heating_type': 'Gas',
        'special_features': ['Terrasse'],
        'floor': 3
    }

    for apartment in (modern_apartment, old_apartment, medium_apartment):
        ratings = calculate_all_ratings(apartment)
        assert 1 <= ratings['potential_growth_rating'] <= 5
        assert 1 <= ratings['renovation_needed_rating'] <= 5
        apartment.update(ratings)
        apartment.update({'price_per_m2': 5000, 'hwb_value': 50, 'rooms': 3, 'area_m2': 80})

        score, _ = score_apartment(apartment)

        assert math.isfinite(score)


def test_scoring_with_ratings():
    apartment = {
        'title': 'Traumwohnung in 1020',
        'price_per_m2': 4500,
        'hwb_value': 35,
        'year_built': 2018,
        'ubahn_walk_minutes': 4,
        'school_walk_minutes': 6,
        'rooms': 3.5,
        'area_m2': 85,
        'bezirk': '1020',
        'energy_class': 'A',
        'condition': 'Erstbezug',
        'heating_type': 'Fernwärme',
        'special_features': ['Balkon', 'Aufzug', 'Keller'],
        'floor': 2
    }
    apartment.update(calculate_all_ratings(apartment))

    score, _ = score_apartment(apartment)

    assert math.isfinite(score) and 0 <= score <= 100
