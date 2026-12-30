import base64
import json
import os
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch
from smtplib import SMTPAuthenticationError
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application import waitlist_mail as mail


def sealed_seat():
    key = os.urandom(32)
    iv = os.urandom(12)
    message = {"to": "buyer@example.org", "subject": "Your Immo-Wien Pro MCP key",
               "text": "test-key", "html": "<p>test-key</p>"}
    sealed = mail.AESGCM(key).encrypt(iv, json.dumps(message).encode(), b"immoscouter/mcp-mail/v1/hold/digest")
    return key.hex(), {"_id": 7, "reservation": "hold", "key_hash": "digest",
                       "key_mail": {"attempts": 1, "payload": base64.b64encode(iv + sealed).decode()}}


def test_key_mail_requires_active_seat_and_removes_ciphertext_after_smtp(monkeypatch):
    key, seat = sealed_seat()
    monkeypatch.setenv("MCP_MAIL_QUEUE_KEY", key)
    requests = MagicMock()
    seats = requests.database["mcp_seats"]
    seats.find_one_and_update.side_effect = [seat, None]
    with patch.object(mail, "deliver_one", return_value=False), patch.object(mail, "send") as send:
        mail.drain(requests)
        send.assert_called_once()
        message = mail.build_message(*send.call_args.args, "sender@example.org")
        assert str(message["To"]) == "buyer@example.org"
        assert "test-key" in message.get_body(("plain",)).get_content()
        assert "test-key" in message.get_body(("html",)).get_content()
        assert "test-key" not in str(message["Message-ID"])
    match, lease = seats.find_one_and_update.call_args_list[0].args
    assert match["state"] == "active" and match["paid_until"]["$gt"] == match["key_mail.due"]["$lte"]
    claim, update = seats.update_one.call_args.args
    assert claim["key_mail.lease"] == lease["$set"]["key_mail.lease"]
    assert update["$set"]["key_mail"]["status"] == "sent"
    assert "payload" not in update["$set"]["key_mail"]


def test_bad_queue_configuration_leaves_keys_unclaimed_and_other_mail_running(monkeypatch, caplog):
    requests = MagicMock()
    seats = requests.database["mcp_seats"]
    seats.find_one_and_update.return_value = None
    with patch.object(mail, "deliver_one", return_value=False) as other_mail:
        for value in ("not-hex-" * 8, "ab" * 16, "ab" * 24, "ab" * 33, "ab " * 32):
            monkeypatch.setenv("MCP_MAIL_QUEUE_KEY", value)
            mail.drain(requests)
            assert value not in caplog.text
        seats.find_one_and_update.assert_not_called()
        seats.update_one.assert_not_called()
        assert other_mail.call_count == 10
        assert "MCP_MAIL_QUEUE_KEY" in caplog.text


def test_invalid_or_revoked_key_mail_never_sends(caplog):
    now = datetime.now(timezone.utc)
    key, seat = sealed_seat()
    seats = MagicMock()
    seats.find_one_and_update.return_value = seat
    with patch.object(mail, "send") as send:
        seat["reservation"] = "another-seat"
        assert mail.deliver_key(seats, now, key)
        assert "InvalidTag" in caplog.text
        seat["reservation"] = "hold"
        seat["key_hash"] = "replacement"
        assert mail.deliver_key(seats, now, key)
        seats.find_one.assert_not_called()
        seat["key_hash"] = "digest"
        seats.find_one.return_value = None
        assert mail.deliver_key(seats, now, key)
        send.assert_not_called()
        assert seats.find_one.call_args.args[0]["key_hash"] == "digest"
        seats.find_one.return_value = {"_id": 7}
        send.side_effect = SMTPAuthenticationError(535, b"buyer@example.org test-key")
        assert mail.deliver_key(seats, now, key)
        retry = seats.update_one.call_args.args[1]
        assert retry["$set"] == {"key_mail.due": now + timedelta(minutes=2)}
        assert "buyer@example.org" not in caplog.text and "test-key" not in caplog.text


def signup(attempt=1):
    return {"_id": "test-key", "email": "subscriber@example.org", "interest": "private text",
            "mail": {"receipt": {"attempts": attempt}, "owner": {"attempts": attempt}}}


def test_mail_goes_to_correct_people_without_forwarding_free_text(monkeypatch):
    monkeypatch.delenv("WAITLIST_OWNER_EMAIL", raising=False)
    row = signup()
    receipt = mail.build_message(row, "receipt", "sender@example.org")
    notice = mail.build_message(row, "owner", "sender@example.org")
    assert receipt["From"].addresses[0].display_name == "Immo-Wien"
    assert receipt["Subject"] == "You're on the Immo-Wien Pro waitlist"
    assert "Immo-Wien Pro" in receipt.get_content()
    assert str(receipt["To"]) == row["email"]
    assert str(receipt["Reply-To"]) == mail.CONTACT
    assert "haven't been charged" in receipt.get_content()
    for message in (receipt, notice):
        assert "beta" not in message.get_content().lower()
    assert str(notice["To"]) == mail.CONTACT
    assert "https://immo-wien.xyz/admin/demand" in notice.get_content()
    assert row["email"] not in notice.as_string()
    assert row["interest"] not in notice.as_string()
    assert receipt["Message-ID"] != notice["Message-ID"]


def test_direct_owner_delivery_keeps_public_reply_address(monkeypatch):
    monkeypatch.setenv("WAITLIST_OWNER_EMAIL", " owner@example.org ")
    notice = mail.build_message(signup(), "owner", "owner@example.org")
    receipt = mail.build_message(signup(), "receipt", "owner@example.org")
    assert str(notice["To"]) == "owner@example.org"
    assert str(receipt["To"]) == "subscriber@example.org"
    assert str(receipt["Reply-To"]) == mail.CONTACT


def test_independent_claims_and_retries():
    now = datetime.now(timezone.utc)
    collection = MagicMock()
    collection.find_one_and_update.return_value = signup()
    with patch.object(mail, "send", side_effect=[SMTPAuthenticationError(535, b"private"), None]):
        assert mail.deliver_one(collection, "receipt", now)
        args = collection.find_one_and_update.call_args.args
        assert args[0]["reason"] == "mcp_beta"
        assert collection.find_one_and_update.call_args.kwargs["projection"]["language"] == 1
        assert args[0]["mail.receipt.due"] == {"$lte": now}
        assert collection.update_one.call_args.args[0]["mail.receipt.lease"] == args[1]["$set"]["mail.receipt.lease"]
        result = collection.update_one.call_args.args[1]["$set"]["mail.receipt"]
        assert result["status"] == "retrying"
        assert result["due"] > now
        assert "private" not in str(result)
        assert mail.deliver_one(collection, "owner", now)
        result = collection.update_one.call_args.args[1]["$set"]["mail.owner"]
        assert result["status"] == "sent"
        assert "due" not in result


def test_empty_queue_and_exhausted_retries():
    collection = MagicMock()
    collection.find_one_and_update.return_value = None
    with patch.object(mail, "send") as send:
        mail.drain(collection)
        send.assert_not_called()
        collection.find_one_and_update.return_value = signup(len(mail.RETRY_MINUTES) + 1)
        send.side_effect = TimeoutError()
        mail.deliver_one(collection, "receipt", datetime.now(timezone.utc) + timedelta(days=1))
        result = collection.update_one.call_args.args[1]["$set"]["mail.receipt"]
        assert result["status"] == "failed"
        assert "due" not in result


def test_waitlist_backlog_does_not_repeat_the_paid_seat_scan():
    alerts = MagicMock()
    seats = alerts.database["mcp_seats"]
    with patch.object(mail, "deliver_one", side_effect=lambda _, channel, *args: channel == "receipt"):
        mail.drain(MagicMock(), alerts)
    seats.distinct.assert_called_once()


def test_implicit_tls_and_explicit_starttls(monkeypatch):
    monkeypatch.setenv("SMTP_USER", "sender@example.org")
    monkeypatch.setenv("SMTP_PASSWORD", "test-only")
    monkeypatch.delenv("SMTP_PORT", raising=False)
    monkeypatch.delenv("SMTP_HOST", raising=False)
    with patch.object(mail.smtplib, "SMTP_SSL") as tls, patch.object(mail.smtplib, "SMTP") as plain:
        mail.send(signup(), "receipt")
        assert tls.call_args.args == ("smtp.gmail.com", 465)
        tls.return_value.__enter__.return_value.send_message.assert_called_once()
        plain.assert_not_called()
        monkeypatch.setenv("SMTP_PORT", "587")
        mail.send(signup(), "owner")
        server = plain.return_value.__enter__.return_value
        server.starttls.assert_called_once()
        server.auth.assert_called_once()
        server.send_message.assert_called_once()


def test_gmail_single_auth_attempt_preserves_rejection():
    smtp = MagicMock()
    smtp.auth.side_effect = SMTPAuthenticationError(535, b"example")
    try:
        mail.authenticate(smtp, "smtp.gmail.com", "user@example.org", "abcd efgh ijkl mnop\n")
    except SMTPAuthenticationError as exc:
        assert exc.smtp_code == 535
    else:
        raise AssertionError("Expected Gmail rejection")
    mechanism, challenge = smtp.auth.call_args.args
    assert mechanism == "PLAIN"
    assert challenge() == "\x00user@example.org\x00abcdefghijklmnop"
    smtp.login.assert_not_called()
    mail.authenticate(smtp, "smtp.example.org", "other", "custom password")
    smtp.login.assert_called_once_with("other", "custom password")


def test_german_receipt_links_to_free_comparison_and_preserves_reply_address():
    row = {**signup(), "language": "de"}
    message = mail.build_message(row, "receipt", "sender@example.org")
    assert str(message["To"]) == row["email"]
    assert str(message["Reply-To"]) == mail.CONTACT
    assert "Warteliste für Immo-Wien Pro" in message["Subject"]
    assert "Immo-Wien Pro" in message.get_content()
    assert "beta" not in message.get_content().lower()
    assert "kein Abo" in message.get_content()
    assert "https://immo-wien.xyz/de#compare" in message.get_content()
    assert row["interest"] not in message.get_content()


def test_free_confirmation_needs_no_membership():
    alerts = MagicMock()
    alerts.database["mcp_seats"].distinct.return_value = []
    alerts.find_one_and_update.side_effect = [{
        "_id": "free", "free": True, "language": "de", "email": "mieter@example.at", "confirm_token": "a" * 48,
        "mail": {"confirmation": {"attempts": 1}},
    }] + [None] * 5
    requests = MagicMock()
    requests.find_one_and_update.return_value = None
    with patch.object(mail, "send") as send:
        mail.drain(requests, alerts)
    send.assert_called_once()
    alerts.database["mcp_seats"].find_one.assert_not_called()
    match = alerts.find_one_and_update.call_args_list[0].args[0]
    assert match["$or"] == [{"pro_reservation": {"$in": []}}, {"free": True}] and match["confirmed"] is False
    probe = alerts.find_one_and_update.call_args_list[1].args[0]
    assert probe["pro_reservation"] == {"$in": []} and "$or" not in probe
    text = mail.build_message(send.call_args.args[0], "confirmation", "a@example.at").get_content()
    assert "Wohnungsalarm" in text and "confirm?token=" + "a" * 48 in text


def test_malformed_address_fails_alone_without_stopping_the_queue(monkeypatch):
    monkeypatch.setenv("SMTP_USER", "sender@example.org")
    monkeypatch.setenv("SMTP_PASSWORD", "test")
    alerts = MagicMock()
    alerts.find_one_and_update.return_value = {
        "_id": "free", "free": True, "email": "a@b..at", "confirm_token": "a" * 48,
        "mail": {"confirmation": {"attempts": 5}},
    }
    assert mail.deliver_one(alerts, "confirmation", datetime.now(timezone.utc), [])
    assert alerts.update_one.call_args.args[1]["$set"]["mail.confirmation"]["status"] == "failed"


def test_sale_digest_retries_same_message_and_preserves_delivery_ledger():
    now = datetime.now(timezone.utc)
    collection = MagicMock()
    message = {'id': 'stable-mail-id', 'to': 'buyer@example.org', 'subject': 'New homes', 'text': 'Test', 'attempts': 1}
    collection.find_one_and_update.return_value = {'_id': 42, 'sale': {'mail': message}}
    with patch.object(mail, 'send', side_effect=[OSError(), None]) as smtp:
        assert mail.deliver_buyer_mail(collection, 'sale.mail', now)
        query, write = collection.update_one.call_args.args
        assert write['$set']['sale.mail.status'] == 'pending'
        assert write['$set']['sale.mail.due'] > now
        assert mail.deliver_buyer_mail(collection, 'sale.mail', write['$set']['sale.mail.due'])
        retry, write = collection.update_one.call_args.args
        assert retry['sale.mail.lease'] != query['sale.mail.lease']
        assert write['$unset'] == {'sale.mail': ''}
        assert [c.args[0]['_id'] for c in smtp.call_args_list] == ['stable-mail-id'] * 2
        collection.find_one_and_update.return_value = None
        assert not mail.deliver_buyer_mail(collection, 'sale.mail', now)
        assert smtp.call_count == 2


def test_weekly_mail_is_sent_as_html_and_text_with_a_readable_unsubscribe_link(monkeypatch):
    monkeypatch.setenv("SMTP_USER", "sender@example.org")
    monkeypatch.setenv("SMTP_PASSWORD", "test")
    link = "https://immo-wien.xyz/api/weekly-email?stop=" + "aB3_-xY9z" * 4 + "abcdefg"
    weekly = {"id": "weekly-id", "to": "buyer@example.org", "subject": "3 homes for you", "text": "Größe 83 m²",
              "html": "<p>Größe 83 m²</p>" + "<b>x</b>" * 400, "unsubscribe": link, "attempts": 1}
    accounts, empty = MagicMock(), MagicMock()
    accounts.find_one_and_update.side_effect = [{"_id": "acct", "weekly": {"mail": weekly}}, None]
    empty.find_one_and_update.return_value = None
    db = MagicMock()
    db.__getitem__.side_effect = lambda name: accounts if name == "web_accounts" else empty
    with patch.object(mail.smtplib, "SMTP_SSL") as server:
        mail.drain_buyer_mail(db)
    message = server.return_value.__enter__.return_value.send_message.call_args.args[0]
    raw = message.as_bytes(policy=message.policy.clone(linesep="\r\n"))
    assert f"\r\nList-Unsubscribe: <{link}>\r\n".encode() in raw
    assert b"\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n" in raw
    assert max(map(len, raw.split(b"\r\n"))) <= 998
    assert message.get_body(("plain",)).get_content().strip() == weekly["text"]
    assert message.get_body(("html",)).get_content().strip() == weekly["html"]
    assert accounts.update_one.call_args.args[1]["$unset"] == {"weekly.mail": ""}


def test_mail_only_accepts_plaintext_when_explicitly_requested_on_loopback():
    from pymongo.errors import ConfigurationError
    import pytest

    with mail.mail_client("mongodb://127.0.0.1:27018/immo?tls=false"):
        pass
    with pytest.raises(ConfigurationError):
        mail.mail_client("mongodb://db.example.org:27018/immo?tls=false")
