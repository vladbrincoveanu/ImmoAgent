"""Every buyer profile scores a normal home."""
import contextvars
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.scoring import set_buyer_profile, score_apartment
from Application.rating_calculator import calculate_all_ratings


def score_every_profile():
    home = {
        'title': 'Mixed Property Example', 'price_per_m2': 4000, 'hwb_value': 80, 'year_built': 1985,
        'ubahn_walk_minutes': 8, 'school_walk_minutes': 12, 'rooms': 3, 'area_m2': 75, 'bezirk': '1120',
        'energy_class': 'C', 'condition': 'Gut', 'heating_type': 'Gas', 'special_features': ['Balkon'], 'floor': 2,
    }
    home.update(calculate_all_ratings(home))
    for profile in ('default', 'growing_family', 'urban_professional', 'eco_conscious', 'diy_renovator',
                    'retiree', 'budget_buyer'):
        set_buyer_profile(profile)
        score, breakdown = score_apartment(home)
        assert isinstance(score, (int, float)) and 0 <= score <= 100, (profile, score)
        assert breakdown, profile


def test_profile_comparison():
    # The active profile is a context variable, so a copied context leaves the caller's untouched.
    contextvars.copy_context().run(score_every_profile)
