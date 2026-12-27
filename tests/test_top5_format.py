"""The Top-5 message states the total monthly cost."""
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Integration.telegram_bot import TelegramBot


def test_message_format():
    sample_listing = {
        'address': 'Teststraße 123, 1120 Wien',
        'price_total': 315000,
        'bezirk': '1120',
        'area_m2': 84.19,
        'price_per_m2': 3740,
        'rooms': 3,
        'year_built': 1990,
        'condition': 'Gut',
        'energy_class': 'B',
        'ubahn_walk_minutes': 8,
        'school_walk_minutes': 12,
        'url': 'https://example.com',
        'score': 44.2,
        'monthly_payment': {
            'loan_payment': 1200,
            'betriebskosten': 300,
            'total_monthly': 1500
        },
        'betriebskosten': 300
    }

    message = TelegramBot("dummy_token", "dummy_chat_id")._format_property_message(sample_listing, include_url=True)

    assert "Total Monthly:" in message
