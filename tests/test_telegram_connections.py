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
from Application.main import load_config  # noqa: E402
from Integration.telegram_bot import TelegramBot, TelegramLogHandler  # noqa: E402


def test_telegram_config():
    config = load_config()
    assert config, "Config could not be loaded!"
    telegram_config = config.get('telegram', {})
    main_config = telegram_config.get('telegram_main', {})
    vienna_config = telegram_config.get('telegram_vienna', {})
    dev_config = telegram_config.get('telegram_dev', {})

    main_token = main_config.get('bot_token')
    main_chat_id = main_config.get('chat_id')
    dev_token = dev_config.get('bot_token')
    dev_chat_id = dev_config.get('chat_id')

    assert main_token and main_chat_id, "Main Telegram bot config missing!"
    assert vienna_config.get('bot_token') and vienna_config.get('chat_id'), "Vienna Telegram bot config missing!"
    if dev_token and dev_chat_id:
        assert (main_token != dev_token or main_chat_id != dev_chat_id), "Main and dev Telegram credentials must be different!"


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
