from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch
from smtplib import SMTPAuthenticationError
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application import waitlist_mail as mail


def signup(attempt=1):
    return {"_id": "test-key", "email": "subscriber@example.org", "interest": "private text",
            "mail": {"receipt": {"attempts": attempt}, "owner": {"attempts": attempt}}}


def test_mail_goes_to_correct_people_without_forwarding_free_text(monkeypatch):
    monkeypatch.delenv("WAITLIST_OWNER_EMAIL", raising=False)
    row = signup()
    receipt = mail.build_message(row, "receipt", "sender@example.org")
    notice = mail.build_message(row, "owner", "sender@example.org")
    assert str(receipt["To"]) == row["email"]
    assert str(receipt["Reply-To"]) == mail.CONTACT
    assert "haven't been charged" in receipt.get_content()
    assert str(notice["To"]) == mail.CONTACT
    assert "/admin/demand" in notice.get_content()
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
    assert "Warteliste" in message["Subject"]
    assert "kein Abo" in message.get_content()
    assert "/de#compare" in message.get_content()
    assert row["interest"] not in message.get_content()
