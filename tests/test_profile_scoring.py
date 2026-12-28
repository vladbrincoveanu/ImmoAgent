"""Unit tests for profile_scoring.score_all_profiles()."""
import pytest

from Application.profile_scoring import profile_score_fields, score_all_profiles
from Application.buyer_profiles import BUYER_PROFILES


SAMPLE_LISTING = {
    '_id': 'test-1',
    'price_per_m2': 5000,
    'hwb_value': 60,
    'year_built': 1985,
    'ubahn_walk_minutes': 5,
    'school_walk_minutes': 10,
    'rooms': 3.0,
    'area_m2': 80,
    'balcony_terrace': 1,
    'floor_level': 2,
    'potential_growth_rating': 3,
    'renovation_needed_rating': 2,
}


@pytest.mark.parametrize('name', BUYER_PROFILES)
def test_profile_weights_sum_to_one(name):
    assert sum(BUYER_PROFILES[name]['weights'].values()) == pytest.approx(1.0, abs=0.001)


def test_returns_dict_with_all_profiles():
    scores = score_all_profiles(SAMPLE_LISTING)
    assert isinstance(scores, dict)
    assert set(scores.keys()) == set(BUYER_PROFILES.keys())
    assert len(scores) == 10


def test_all_scores_are_floats_in_range():
    scores = score_all_profiles(SAMPLE_LISTING)
    for profile_key, score in scores.items():
        assert isinstance(score, float), f"{profile_key} not float"
        assert 0.0 <= score <= 100.0, f"{profile_key} out of range: {score}"


def test_missing_field_does_not_break_scoring():
    listing = {k: v for k, v in SAMPLE_LISTING.items() if k != 'hwb_value'}
    scores = score_all_profiles(listing)
    assert len(scores) == 10
    full_scores = score_all_profiles(SAMPLE_LISTING)
    assert scores['eco_conscious'] < full_scores['eco_conscious']


def test_different_profiles_yield_different_scores():
    scores = score_all_profiles(SAMPLE_LISTING)
    unique_scores = set(scores.values())
    assert len(unique_scores) >= 5, f"Expected diverse scores, got {scores}"


def test_empty_listing_returns_zero_scores():
    scores = score_all_profiles({'_id': 'empty'})
    assert len(scores) == 10
    for s in scores.values():
        assert s == 0.0


def test_renovation_need_helps_only_the_renovator():
    project = score_all_profiles({**SAMPLE_LISTING, 'renovation_needed_rating': 5})
    finished = score_all_profiles({**SAMPLE_LISTING, 'renovation_needed_rating': 1})
    assert project['diy_renovator'] > finished['diy_renovator']
    assert project['owner_occupier'] < finished['owner_occupier']
    assert score_all_profiles({'renovation_needed_rating': None})['diy_renovator'] == 0


def test_retiree_rewards_ground_floor_or_lift_instead_of_height():
    def retiree(floor, lift):
        return score_all_profiles({'floor_level': floor, 'lift_present': lift})['retiree']

    assert retiree(0, False) == retiree(5, True) > retiree(5, False)
    assert retiree(None, None) == 0


def test_vienna_postcodes_count_the_same_as_district_numbers():
    from Application.feasibility import derive_profile_fields

    def bank(district):
        return score_all_profiles(derive_profile_fields({'bezirk': district}))['bank_loan_ready']
    assert bank('1010') == bank('1') > bank('1120') == bank('12') > bank('1230')
    assert bank('1101') == bank(None) == 0


@pytest.mark.parametrize('bad_score', [None, float('nan'), float('inf'), -1, 101, True])
def test_incomplete_or_invalid_scores_cannot_be_stamped_current(monkeypatch, bad_score):
    scores = score_all_profiles(SAMPLE_LISTING)
    if bad_score is None:
        del scores['retiree']
    else:
        scores['retiree'] = bad_score
    monkeypatch.setattr('Application.profile_scoring.score_all_profiles', lambda _: scores)
    with pytest.raises(ValueError, match='retiree'):
        profile_score_fields(SAMPLE_LISTING)
