"""The entry point behind --send-to-telegram imports."""
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))


def test_telegram_flag():
    from Application.main import main

    assert callable(main)
