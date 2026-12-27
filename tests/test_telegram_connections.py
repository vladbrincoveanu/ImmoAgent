#!/usr/bin/env python3
"""Telegram config, connection check and dev-handler security. Nothing here may send."""
import os
import sys
from unittest.mock import patch

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT_DIR = os.path.join(REPO_ROOT, 'Project')
if PROJECT_DIR not in sys.path:
    sys.path.insert(0, PROJECT_DIR)
from Integration.telegram_bot import TelegramBot, TelegramLogHandler  # noqa: E402


@pytest.mark.parametrize("ok", [True, False])
def test_telegram_connection(ok):
    """The check asks Telegram who the bot is. It never sends a message."""
    with patch("Integration.telegram_bot.requests") as http:
        http.get.return_value.status_code = 200
        http.get.return_value.json.return_value = {"ok": ok, "result": {"username": "bot"}}

        assert TelegramBot("token", "chat").test_connection() is ok

    http.get.assert_called_once_with("https://api.telegram.org/bottoken/getMe", timeout=10)
    http.post.assert_not_called()


def test_dev_handler_security():
    config = {"telegram": {"telegram_main": {"bot_token": "main-token", "chat_id": "main-chat"}}}
    with patch("Application.main.load_config", return_value=config):
        TelegramLogHandler(TelegramBot("dev-token", "dev-chat"), is_dev_channel=True)
        with pytest.raises(RuntimeError, match="Refusing to attach"):
            TelegramLogHandler(TelegramBot("main-token", "main-chat"), is_dev_channel=True)
