"""Deliver waitlist mail, paid MCP credentials, alert confirmations and tests, and news about watched homes and favourites."""
import base64
import hashlib
import json
import logging
import os
import re
import smtplib
import ssl
import time
from datetime import datetime, timedelta, timezone
from email.errors import MessageError
from email.message import EmailMessage
from email.headerregistry import Address
from email.policy import default as mail_policy
from pathlib import Path
from uuid import uuid4

import certifi
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pymongo import MongoClient, ReturnDocument
from pymongo.uri_parser import parse_uri

from Application.helpers.listing_validator import validate_url
from Domain.brand import BRAND, SITE
from Integration.mongodb_handler import FavouriteQueue, KeyMailQueue, WatchQueue, observation_seconds
from Integration.mongo_tls import mongo_tls

CONTACT = json.loads(
    (Path(__file__).resolve().parents[2] / "dashboard/lib/contact.json").read_text(encoding="utf-8")
)["email"]
RETRY_MINUTES = (2, 10, 30, 120)
logger = logging.getLogger("waitlist_mail")


def build_message(signup, channel, sender):
    # Python encodes a link that doesn't fit a header line, and mail apps can't read it then. 998 is the limit in RFC 5322.
    message = EmailMessage(policy=mail_policy.clone(max_line_length=998) if signup.get("unsubscribe") else None)
    message["From"] = Address(display_name=BRAND, addr_spec=sender)
    message["Reply-To"] = CONTACT
    message["Message-ID"] = f"<waitlist-{signup['_id']}-{channel}@immo-wien.xyz>"
    if channel in ("mcp", "watch"):
        message["To"] = Address(addr_spec=signup["to"])
        message["Subject"] = signup["subject"]
        message.set_content(signup["text"])
        if signup.get("html"):
            message.add_alternative(signup["html"], subtype="html")
        if signup.get("unsubscribe"):
            # Lets mail apps show their own Unsubscribe button (RFC 8058).
            message["List-Unsubscribe"] = f"<{signup['unsubscribe']}>"
            message["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    elif channel in ("confirmation", "probe"):
        message["To"] = Address(addr_spec=signup["email"])
        if channel == "confirmation" and signup.get("language") == "de":
            message["Subject"] = f"Bestätige deinen {BRAND} Wohnungsalarm"
            message.set_content(
                "Mit diesem Link startest du deinen kostenlosen Wohnungsalarm per E-Mail.\n\n"
                f"{SITE}/api/saved-searches/confirm?token={signup['confirm_token']}&lang=de\n\n"
                "Ein bestehender kostenloser Alarm für diese Adresse wird dabei ersetzt.\n\n"
                "Falls du das nicht angefordert hast, ignoriere diese E-Mail."
            )
        elif channel == "confirmation":
            message["Subject"] = f"Confirm your {BRAND} co-op alert"
            message.set_content(
                "Follow this link to activate your Vienna co-op email alert.\n\n"
                f"{SITE}/api/saved-searches/confirm?token={signup['confirm_token']}\n\n"
                + ("This replaces any free alert already set for this address.\n\n" if signup.get("free") else "")
                + "If you did not request this, ignore this email."
            )
        else:
            message["Subject"] = f"Your {BRAND} alert test"
            message.set_content(f"Your email alert is set up. Manage it at {SITE}/alerts")
    elif channel == "receipt":
        message["To"] = Address(addr_spec=signup["email"])
        if signup.get("language") == "de":
            message["Subject"] = f"Du stehst auf der Warteliste für {BRAND} Pro"
            message.set_content(
                f"Wir melden uns, sobald du {BRAND} Pro abonnieren kannst. Du hast kein Abo "
                "abgeschlossen und keinen Platz reserviert.\n\n"
                f"Miete und Finanzierungsbeitrag kannst du kostenlos vergleichen.\n{SITE}/de#compare\n\n"
                "Falls du dich nicht angemeldet hast oder von der Warteliste möchtest, "
                "antworte auf diese E-Mail.\n"
            )
        else:
            message["Subject"] = f"You're on the {BRAND} Pro waitlist"
            message.set_content(
                f"Thanks for joining the {BRAND} Pro waitlist.\n\n"
                "We'll let you know when a paid spot opens. You haven't been charged "
                "or subscribed to a paid plan. Pro includes Telegram alerts, multiple co-op searches and MCP access. "
                "Browsing and one co-op alert by email stay free.\n\n"
                f"Compare monthly rent and upfront contributions for free.\n{SITE}/#compare\n\n"
                "If you didn't sign up or want to leave the waitlist, reply to this email.\n"
            )
    else:
        # Keep subscriber addresses and free text inside the private report.
        # A mailbox that sends to its own forwarding alias may see only
        # the Sent copy. Allow direct delivery to the owner's inbox.
        owner = os.getenv("WAITLIST_OWNER_EMAIL", "").strip() or CONTACT
        message["To"] = Address(addr_spec=owner)
        message["Subject"] = f"New {BRAND} Pro waitlist signup"
        message.set_content(
            f"Someone joined the {BRAND} Pro waitlist.\n\n"
            f"View their request in the private demand report.\n{SITE}/admin/demand\n"
        )
    return message


def authenticate(smtp, host, user, password):
    if host != "smtp.gmail.com":
        smtp.login(user, password)
        return
    # Google displays app passwords in groups. Submit once over TLS and
    # preserve the first status instead of retrying another AUTH mechanism
    # on a connection that Gmail may have already closed.
    password = "".join(password.split())
    if not user or not password:
        raise ValueError("Missing SMTP credentials")
    smtp.ehlo_or_helo_if_needed()
    smtp.auth("PLAIN", lambda challenge=None: f"\0{user}\0{password}")


def send(signup, channel):
    user, password = os.environ["SMTP_USER"].strip(), os.environ["SMTP_PASSWORD"]
    message = build_message(signup, channel, user)
    host = os.getenv("SMTP_HOST", "smtp.gmail.com")
    port = int(os.getenv("SMTP_PORT", "465"))
    context = ssl.create_default_context(cafile=certifi.where())
    stage = "connect"
    try:
        # Gmail accepts both implicit TLS and STARTTLS. Only submit once,
        # since a disconnect after DATA can mean delivery already occurred.
        connection = (smtplib.SMTP_SSL(host, port, timeout=10, context=context)
                      if port == 465 else smtplib.SMTP(host, port, timeout=10))
        with connection as smtp:
            if port != 465:
                stage = "starttls"
                smtp.starttls(context=context)
            stage = "authentication"
            authenticate(smtp, host, user, password)
            stage = "submission"
            smtp.send_message(message)
            stage = "quit"
    except OSError as exc:
        logger.warning("SMTP %s on port %d: %s (%s)", stage, port,
                       type(exc).__name__, getattr(exc, "smtp_code", "no status"))
        if stage != "quit":
            raise


def deliver_one(requests, channel, now, reservations=None):
    """Claim atomically. Expired claims recover if a scheduled job is interrupted."""
    field = f"mail.{channel}"
    lease = uuid4().hex
    match = {"reason": "mcp_beta"}
    projection = {"email": 1, field: 1}
    if channel == "receipt":
        projection["language"] = 1
    if channel in ("confirmation", "probe"):
        match = {"pro_reservation": {"$in": reservations or []}, "confirmed": channel == "probe"}
        projection["pro_reservation"] = 1
        if channel == "confirmation":
            match["confirm_token"] = {"$regex": "^[a-f0-9]{48}$"}
            projection.update(confirm_token=1, free=1, language=1)
            # One confirmed email search is free, so it needs no membership.
            match["$or"] = [{"pro_reservation": match.pop("pro_reservation")}, {"free": True}]
    signup = requests.find_one_and_update(
        {**match, f"{field}.status": {"$in": ["pending", "retrying", "sending"]},
         f"{field}.due": {"$lte": now}},
        {"$set": {f"{field}.lease": lease, f"{field}.status": "sending",
                  f"{field}.due": now + timedelta(minutes=5)},
         "$inc": {f"{field}.attempts": 1}},
        projection=projection, sort=[("created_at", 1)],
        return_document=ReturnDocument.AFTER,
    )
    if signup is None:
        return False

    claim = {"_id": signup["_id"], f"{field}.lease": lease}
    if channel in ("confirmation", "probe") and signup.get("free") is not True:
        # A seat can expire or be reassigned while earlier messages are sent.
        # Verify only the claimed recipient and release without spending a retry.
        active = requests.database["mcp_seats"].find_one({
            "reservation": signup["pro_reservation"], "state": "active",
            "paid_until": {"$gt": datetime.now(timezone.utc)},
        }, {"_id": 1})
        if not active:
            requests.update_one(claim, {
                "$set": {f"{field}.status": "pending"},
                "$inc": {f"{field}.attempts": -1},
                "$unset": {f"{field}.lease": ""},
            })
            return True

    attempt = signup["mail"][channel]["attempts"]
    try:
        send(signup, channel)
    except (OSError, smtplib.SMTPException, MessageError, ValueError, KeyError) as exc:
        # SMTP errors can contain recipient addresses and server responses.
        # Record the category only, including in the public Actions logs.
        category = type(exc).__name__
        logger.warning("Mail %s failed (%s), attempt %d", channel, category, attempt)
        result = {"status": "failed", "error": category}
        if attempt <= len(RETRY_MINUTES):
            result.update(status="retrying", due=now + timedelta(minutes=RETRY_MINUTES[attempt-1]))
    else:
        result = {"status": "sent", "sent_at": now}
        logger.info("Mail %s accepted by mail server", channel)
    result["attempts"] = attempt
    requests.update_one(claim, {"$set": {field: result}})
    return True


def deliver_key(seats, now, queue_key):
    """Lease one sealed message. A terminated worker leaves the encrypted mail retryable."""
    # Match the dashboard's AES-256 requirement before taking a lease or spending a retry.
    if not re.fullmatch(r"[a-fA-F0-9]{64}", queue_key):
        logger.error("MCP email paused. MCP_MAIL_QUEUE_KEY must be 64 hex characters.")
        return False
    cipher = AESGCM(bytes.fromhex(queue_key))
    lease = uuid4().hex
    queue = KeyMailQueue(seats)
    seat = queue.claim(now, lease)
    if seat is None:
        return False
    claim = {"_id": seat["_id"], "key_mail.lease": lease}
    attempt = seat["key_mail"]["attempts"]
    try:
        data = base64.b64decode(seat["key_mail"]["payload"], validate=True)
        aad = f"immoscouter/mcp-mail/v1/{seat['reservation']}/{seat['key_hash']}".encode()
        message = json.loads(cipher.decrypt(data[:12], data[12:], aad))
        # A browser rotation removes the lease. A failed renewal suspends the seat.
        if not queue.active(claim, seat["key_hash"]):
            return True
        send({**message, "_id": seat["key_hash"][:24]}, "mcp")
    except (InvalidTag, OSError, smtplib.SMTPException, ValueError, KeyError, TypeError) as exc:
        # Retain only ciphertext for retry. SMTP error text can contain customer data.
        logger.warning("MCP email failed (%s), attempt %d", type(exc).__name__, attempt)
        delay = RETRY_MINUTES[min(attempt, len(RETRY_MINUTES)) - 1]
        queue.retry(claim, now + timedelta(minutes=delay))
    else:
        queue.sent(claim, datetime.now(timezone.utc))
        logger.info("MCP email accepted by mail server")
    return True


def deliver_buyer_mail(collection, field, now):
    """Claim the embedded message and leave the ledger intact on retry."""
    lease = uuid4().hex
    item = collection.find_one_and_update(
        {f"{field}.status": {"$in": ["pending", "sending"]}, f"{field}.due": {"$lte": now}},
        {"$set": {f"{field}.status": "sending", f"{field}.lease": lease,
                  f"{field}.due": now + timedelta(minutes=5)}, "$inc": {f"{field}.attempts": 1}},
        projection={field: 1}, return_document=ReturnDocument.AFTER)
    if not item:
        return False
    mail = item
    for part in field.split("."):
        mail = mail[part]
    claim = {"_id": item["_id"], f"{field}.lease": lease}
    try:
        send({**mail, "_id": mail["id"]}, "watch")
    except (OSError, smtplib.SMTPException, MessageError, ValueError, KeyError) as exc:
        attempt = mail["attempts"]
        logger.error("Buyer mail failed (%s), attempt %d", type(exc).__name__, attempt)
        delay = RETRY_MINUTES[min(attempt, len(RETRY_MINUTES)) - 1]
        collection.update_one(claim, {"$set": {f"{field}.status": "pending",
                                               f"{field}.due": now + timedelta(minutes=delay)}})
    else:
        collection.update_one(claim, {"$unset": {field: ""}, "$set": {field + "_sent": now}})
    return True


def drain_buyer_mail(db):
    end = time.monotonic() + 40
    for _ in range(20):
        worked = False
        for collection, field in (("withdrawals", "receipt"), ("withdrawals", "operator"),
                                  ("saved_searches", "sale.mail"), ("web_accounts", "weekly.mail"),
                                  ("mcp_seats", "withdrawal_notice")):
            if time.monotonic() > end:
                return
            if deliver_buyer_mail(db[collection], field, datetime.now(timezone.utc)):
                worked = True
        if not worked:
            return


def drain(requests, alerts=None):
    # Bound the runtime so a mail backlog cannot stall the property poll.
    end = time.monotonic() + 35
    queue_key = os.getenv("MCP_MAIL_QUEUE_KEY", "").strip()
    # Candidate list for this run only. A claim still needs a live membership.
    reservations = [] if alerts is None else alerts.database["mcp_seats"].distinct("reservation", {
        "state": "active", "paid_until": {"$gt": datetime.now(timezone.utc)},
        "reservation": {"$type": "string", "$ne": ""},
    })
    alert_mail = alerts is not None
    for _ in range(10):
        worked = False
        if queue_key and time.monotonic() < end:
            worked = deliver_key(requests.database["mcp_seats"], datetime.now(timezone.utc), queue_key)
            if not worked:
                queue_key = ""
        for channel in ("receipt", "owner"):
            if time.monotonic() >= end:
                return
            if deliver_one(requests, channel, datetime.now(timezone.utc)):
                worked = True
        if alert_mail:
            alert_work = False
            for channel in ("confirmation", "probe"):
                if time.monotonic() >= end:
                    return
                if deliver_one(alerts, channel, datetime.now(timezone.utc), reservations):
                    alert_work = True
            alert_mail = alert_work
            worked = worked or alert_work
        if not worked:
            return


def watch_message(account, watch, row, event, favourite=False):
    # A publisher's headline can contain line breaks, which a mail subject must not.
    title = " ".join(str(row.get("title") or f"Apartment in {row.get('bezirk') or 'Vienna'}").split())[:100]
    if event in ("drop", "rise"):
        # Our page hides reserved ads and those no scan has found for a week. The daily price check still follows both.
        # Houses and homes outside Vienna have no page here.
        fresh = (not watch["id"].startswith("https://") and not row.get("purchase_reserved")
                 and (observation_seconds(row.get("processed_at")) or 0) > time.time() - 6 * 86400)
        links = ([f"Price history and costs: {SITE}/dashboard/listings/{watch['id']}"] if fresh else [])
        if validate_url(row["url"]):
            links.append(f"Original ad: {row['url']}")
        if not links and not favourite:  # That mail always links to the favourites page.
            raise ValueError("No working link")
        subject = f"Price {'drop' if event == 'drop' else 'increase'}: {title}"
        home, stop = (("one of your favourites", f"To stop these emails, or only those for this home, go to {SITE}/dashboard/favourites") if favourite
                      else ("a home you're watching", f"We'll keep watching it. To stop, go to {SITE}/account#watching"))
        text = (f"The asking price of {home} went from €{watch['price']:,.0f} to €{row['price_total']:,.0f}.\n\n"
                + "\n".join([title, *links]) + f"\n\n{stop}\n")
    else:
        subject = f"No longer advertised: {title}"
        text = ("The ad for a home you're watching " + ("is marked as sold." if row.get("offline_reason") == "sold" else
                "was taken down. The home may be sold or reserved, or it may be advertised again.")
                + f"\n\n{title}\n\nWe've stopped watching it, so you can pick another home.\n{SITE}/dashboard\n")
    key = f"{account['_id']}/{watch['id']}/{watch['since']}/{event}/{len(row.get('price_history') or [])}" + "/favourite" * favourite
    return {"_id": hashlib.sha256(key.encode()).hexdigest()[:24], "to": account["email"], "subject": subject, "text": text}


def deliver_watches(queue, seconds=30):
    end = time.monotonic() + seconds
    for account, watch, row, event in queue.changes():
        if time.monotonic() >= end:
            return
        now = datetime.now(timezone.utc)
        if event != "rebase":
            if not queue.claim(account, watch, now):
                continue
            attempt = watch.get("attempts", 0) + 1
            try:
                send(watch_message(account, watch, row, event, isinstance(queue, FavouriteQueue)), "watch")
            except (OSError, smtplib.SMTPException, MessageError, ValueError, KeyError) as exc:
                logger.warning("Mail watch failed (%s), attempt %d", type(exc).__name__, attempt)
                if attempt <= len(RETRY_MINUTES):
                    queue.retry(account, watch, now + timedelta(minutes=RETRY_MINUTES[attempt - 1]))
                    continue
            else:
                logger.info("Mail watch accepted by mail server")
                queue.sent(account, watch, row, event)
        queue.settle(account, watch, row, event)


def mail_client(uri):
    # Supplying a CA file forces TLS even for the VPS loopback listener.
    ca = certifi.where()
    if uri.startswith("mongodb://"):
        parsed = parse_uri(uri)
        if parsed["options"].get("tls") is False and all(host == "127.0.0.1" for host, _ in parsed["nodelist"]):
            ca = None
    with mongo_tls() as tls:
        tls.setdefault("tlsCAFile", ca)
        return MongoClient(uri, serverSelectionTimeoutMS=8000, **tls)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    with mail_client(os.environ["MONGODB_URI"]) as client:
        drain_buyer_mail(client["immo"])
        drain(client["immo"]["upgrade_requests"], client["immo"]["alert_subscriptions"])
        deliver_watches(WatchQueue(client["immo"]))
        # This job already runs on a schedule, so favourites need their own switch. The website reads the same one.
        # The scheduler stops the job after two minutes, and the steps above can take 105 seconds.
        if os.getenv("FAVOURITE_MAIL") == "1":
            deliver_watches(FavouriteQueue(client["immo"]), seconds=10)
