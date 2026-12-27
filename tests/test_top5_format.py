"""The home a Telegram message describes."""
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Integration.telegram_bot import TelegramBot

HOME = {
    'url': 'https://example.com/flat', 'address': 'Neubaugasse 12, 1070 Wien', 'bezirk': '1070',
    'price_total': 450000, 'area_m2': 85.0, 'price_per_m2': 5294.12, 'rooms': 3, 'year_built': 1980,
    'condition': 'saniert', 'energy_class': 'B', 'ubahn_walk_minutes': 8, 'school_walk_minutes': 12,
    'betriebskosten': 300, 'monthly_payment': {'loan_payment': 1200, 'betriebskosten': 300, 'total_monthly': 1500},
}


def message(home, **options):
    return TelegramBot('dummy_token', 'dummy_chat_id')._format_property_message(home, **options)


def test_message_states_the_facts_of_a_home():
    text = message(HOME)

    for fact in ('Neubaugasse 12, 1070 Wien', '€450,000', '85.0m²', '3 Rooms', '🚇 Subway: 8 min', '🏫 School: 12 min',
                 'Total Monthly:'):
        assert fact in text


def test_link_is_opt_in():
    assert HOME['url'] not in message(HOME)
    assert f"🔗 <a href='{HOME['url']}'>" in message(HOME, include_url=True)


def test_missing_facts_are_left_out():
    text = message({**HOME, **dict.fromkeys((
        'year_built', 'condition', 'energy_class', 'ubahn_walk_minutes', 'school_walk_minutes'))})

    assert '€450,000' in text
    assert 'None' not in text
