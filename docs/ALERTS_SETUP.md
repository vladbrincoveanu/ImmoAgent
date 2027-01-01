# Alert Setup

Alerts use the `coop-fast-poll` GitHub Actions workflow. cron-job.org is the
primary trigger; the workflow's GitHub schedule is only a fallback. A
`repository_dispatch` run performs one poll through
`.github/scripts/coop-poll-window.sh`. Scheduled runs also perform one poll;
only `workflow_dispatch` retains its operator-selected polling window.

All triggers use the shared `coop-fast-poll` non-cancelling concurrency group.
GitHub keeps one run active and one run pending, so the next minute waits
instead of cancelling an active poll. If another event arrives while the
pending slot is occupied, GitHub keeps the newest pending event; the queue is
bounded rather than accumulating one runner per minute. Automated runs are
one poll, while a manual run may intentionally hold its configured window.

## 1. Configure the GitHub PAT

Create a fine-grained personal access token under GitHub Settings → Developer
settings → Personal access tokens.

- Repository access: **only** `vladbrincoveanu/ImmoAgent`
- Repository permission: **Contents: Read and write**
- Store the token only in cron-job.org's `Authorization` header. Do not put it
  in the URL, request body, repository, or documentation.

GitHub shows the token once. Set an expiry that can be rotated safely.

## 2. Configure cron-job.org

Create an active job that runs **every minute** in the `Europe/Vienna` time
zone. Configure local active hours in cron-job.org if alerts should be limited
to a daytime window; it handles Vienna DST. The GitHub schedule must not be used
as the primary cadence because GitHub can drop frequent scheduled ticks.

Use this exact request:

- Method: `POST`
- URL: `https://api.github.com/repos/vladbrincoveanu/ImmoAgent/dispatches`
- Headers:
  - `Accept: application/vnd.github+json`
  - `Authorization: Bearer <fine-grained PAT>`
  - `Content-Type: application/json`
  - `X-GitHub-Api-Version: 2022-11-28`
- Raw JSON body: `{"event_type":"coop-poll"}`

A healthy request returns **204 No Content**. The corresponding run appears in
GitHub Actions as `coop-fast-poll`.

## Weekly email

People who sign in can ask for a weekly email, with a box next to **Continue with Google** or later under **Weekly email** at `/account`. The box starts empty, because this kind of email needs the recipient's consent (§ 174 TKG 2021). `weekly.start` in `web_accounts` records when it was given.

`dashboard/lib/weekly-homes.ts` runs in the "Warm dashboard tabs" workflow after the sale alerts. On Thursdays from 07:00 in Vienna it queues one email with up to three homes for sale (`maxHomes`). It picks from saved searches, or else homes like the watched ones, or else the preferred areas. It never repeats a home, never reads the listing history and sends nothing when no new home fits. `Application/waitlist_mail.py` delivers it. The layout in `dashboard/lib/weekly-mail.ts` comes from PostHog's weekly digest (MIT licence).

## 3. Configure alert channels

Creating alerts requires a transaction-capable MongoDB deployment (Atlas, a replica set, or a sharded cluster). For local browser tests, use a single-node replica set on port 27017. The new alert and its queued confirmation become visible only when the membership check commits. If transactions are unavailable, creation returns 503 and sends no mail.

One co-op alert by email is free for each confirmed address. Visitors create it on a co-op page or `/alerts`. Confirming a new one replaces the old one, and every email has a link that deletes the alert. Free alerts are rows with `free: true` in `alert_subscriptions`.

Telegram alerts, other kinds of search and more than one search require an active [Immo-Wien Pro subscription](mcp-launch.md). The web app and poller must use the same MongoDB database. After checkout, claim the keys at `/mcp/account`. Open `/alerts` on that device, or use the management key to sign in on another device. Only hashes of the last five device sessions are kept. Sessions expire after 30 days. Signing out ends the current device session and leaves notifications running.

Each Pro alert belongs to one paid reservation. The poller checks membership for new matches, queued retries and shared channel rules. Legacy alerts remain stored and inactive. Recreate them under a paid reservation, including any rules used for shared channels. Joining the waitlist or holding an operator MCP key does not enable alerts.

Pro has 50 seats. Each subscription can keep 50 alert rules, including those awaiting email confirmation. Deleting a rule frees a slot. Free saved searches have no such limit.

The poller refreshes the active list before each delivery query. The mail worker loads eligible reservations once per run and rechecks the individual subscription before sending a confirmation or test. If the subscription has lapsed, the worker releases the job without using a retry.

Choose developer offers or private transfers. District, rent, upfront contribution, room and area limits are separate from keywords. Any keyword can match. The upfront limit accepts €0 to €1,000,000, the same range as MCP search. At least one destination is required.

A known postcode outside your chosen district rules out the listing. If the provider omits the postcode or another filtered detail, personal alerts mark a potential match as unverified. Shared channels exclude these matches. This keeps incomplete listings visible to subscribers who can check the missing details themselves.

- **Email-only:** enter a valid email address and leave Telegram empty. Click
  the confirmation link sent to that address. An unconfirmed email is not an
  active delivery channel.
- **Telegram:** optionally enter a numeric Telegram chat ID. Telegram does not
  require email confirmation for private alert delivery. A client-supplied chat
  ID is not proof of ownership for a shared channel feed.
- **Both:** configure both destinations; Telegram delivery starts immediately,
  while email delivery starts after email confirmation.

Use the row's **Test notification** button after creating the alert. An
email-only test works after confirmation and does not need a Telegram token or
chat ID. The dashboard reports the channel that succeeded and any provider
error.

The Telegram bot token identifies the sender. Set `TELEGRAM_COOP_CHANNEL_ID`
and `TELEGRAM_PRIVATE_COOP_CHANNEL_ID` to the signed numeric chat IDs for the
two feeds. Both feeds can use the same ID if they share a destination. For a
direct chat, start the bot in Telegram first. For a broadcast channel, add the
bot as an administrator with **Post Messages** enabled. GitHub polls can also
use a group where the bot is an administrator. The VPS preflight supports
direct chats and broadcast channels.

The shared channel feed is governed only by owner-verified alerts whose identity
matches the `COOP_CHANNEL_ALERT_OWNERS` repository secret. Set it to one or more
comma-separated email addresses and/or Telegram chat IDs. An alert must have a
confirmed email; a Telegram-only row is never owner-verified because this system
does not perform a Telegram possession check. A Telegram ID may match when it is
attached to an alert whose email has been confirmed. Unset or unconfirmed owners
fail closed, while per-user alerts remain unaffected.

For the GitHub Actions poll job, configure repository secrets without putting
their values in this repository:

- `MONGODB_URI` — database connection used by the poll.
- `WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` — the mailbox that sends
  confirmations and matching listings by email.
- `COOP_CHANNEL_ALERT_OWNERS` — email address(es) and/or Telegram chat ID(s) on
  email-confirmed alerts whose filters define the shared co-op channel feed.
- Telegram secrets remain optional for Telegram delivery and the co-op channel
  feeds: `TELEGRAM_MAIN_BOT_TOKEN`, `TELEGRAM_COOP_CHANNEL_ID`, and
  `TELEGRAM_PRIVATE_COOP_CHANNEL_ID`. The bot token alone cannot send to a
  channel without its chat ID.

The Python email sender defaults to `smtp.gmail.com:587`. A missing or failing
SMTP configuration leaves the email channel pending so a later poll can retry
it. The production dashboard sends confirmation and test emails directly when both `SMTP_USER` and `SMTP_PASSWORD` are configured on Vercel. Otherwise, it queues them for the scheduled mail worker using the existing `WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` GitHub secrets. This fallback only applies to missing configuration. A direct SMTP failure is reported without a second send. Local and preview deployments never enqueue these messages. The worker checks active reservations before claiming them. A free alert needs no reservation. Only confirmed addresses can receive tests and listing notifications.

## 4. What each poll delivers

Each poll collects new mygewo units and newly crawled Willhaben listings. New
mygewo URLs are checked in one batch; Willhaben candidates come from the newest
feed. The poll matches both active `coop_private` and `keyword` alerts before
the listing detail/upsert loop, then records each `(alert, listing)` delivery
in the Mongo ledger.

Telegram and email are tracked separately. If one channel succeeds and the
other fails, only the failed channel remains pending. The next poll retries
from the stored destination and rendered content; it does not need a fresh
listing lookup. A dead row becomes eligible after one minute, just beyond the
60-second per-channel lease, so this also recovers a poll that crashed during
delivery without waiting five minutes.

## Latency and fallback behavior
The honest GitHub-hosted SLA is about **2–3 minutes** from a listing appearing
to a Telegram or email notification. One minute belongs to the external
trigger; runner pickup, checkout, dependency installation, scraping, and
delivery add roughly another 60–90 seconds. GitHub Actions is the latency
floor, not a sub-minute alerting system.

The workflow keeps these non-primary paths:

- `repository_dispatch`: one poll, then exit.
- `workflow_dispatch`: manual run; `window_minutes` defaults to 55 and `0`
  means one poll.
- `schedule`: `*/30 6-20 * * 1-6` UTC, fallback only. Each delivered fallback
  run performs one poll; primary local active hours and DST remain controlled by
  cron-job.org.

The Willhaben fast path considers the ten newest feed URLs by default. Override
this with the `WILLHABEN_PRIVATE_COOP_MAX_FEED_URLS` repository variable when a
different newest-feed window is needed. Mygewo continues to page through the
full Vienna rental inventory because older units can still be new to the
database.

## Operational checks

1. cron-job.org history shows `204 No Content` responses every minute while the
   job is active.
2. `gh run list --workflow=coop-fast-poll.yml` shows dispatched runs. A normal
   dispatched or fallback run logs `window complete: 1 polls, 0 failed`; a manual
   run has more than one poll only when its configured window is nonzero.
3. Source logs include `🔍 willhaben newest: N url(s) on the feed` and
   `🏠 willhaben newest: N kept from N detail fetch(es)`. The mygewo adapter logs
   `🔍 MYGEWO: N listing(s) parsed`.
4. Once confirmed alerts match new listings, the run logs
   `🔔 user alerts: N delivery(ies) for M new listing(s) across K alert(s)`.
5. Pending recovery logs begin with
   `↻ retrying N pending alert delivery(ies)`. Successful channels log
   `✅ alert ... delivery channel succeeded`.

## Troubleshooting

### cron-job.org returns 404

Check the URL exactly and inspect the request headers. GitHub commonly returns
404 when the `Authorization: Bearer <PAT>` header is missing, malformed, or
uses a token without access to `vladbrincoveanu/ImmoAgent`. Confirm the
fine-grained token is repository-only for this repository and grants
`Contents: Read and write`. Never move the PAT into the URL or body.

### cron-job.org returns 401

The token is invalid, expired, revoked, or the Bearer value is malformed.
Create or rotate the fine-grained PAT and update the header, keeping the exact
`Authorization: Bearer <PAT>` format.

### A 204 response exists but no workflow run appears

Confirm `.github/workflows/coop-fast-poll.yml` is present on the repository's
default branch, its `repository_dispatch` event includes `coop-poll`, and
GitHub Actions is enabled. Check the Actions workflow list and the event type
before changing the cron schedule. A successful API response alone does not
prove that a workflow file on another branch was eligible to run.

### The run reports zero listings

For Willhaben, inspect `🔍 willhaben newest: 0 url(s) on the feed`. A steady zero
usually means the runner received an empty or blocked page; check this before
changing alert filters. For mygewo, inspect its parsed-count line and any
adapter error. If sources work but no user delivery appears, verify that the
email is confirmed when email delivery is desired, the alert has a usable
Telegram chat ID or email, matching keywords/filters, and a newly seen listing.

### Email or SMTP failures

Refresh **Your alerts** to see whether a queued confirmation is waiting, sending,
retrying, accepted by the mail server or failed. Check the scheduled mail worker
and its `WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` secrets if a queued
confirmation stalls. For direct delivery check Vercel's SMTP configuration.
After a final failure, check the address and recreate the alert.

Once confirmed, use **Test notification**. For listing delivery, verify the
`WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` secrets in Actions. The poll
retries pending listing emails on a later run while the alert is active and is
either free or covered by a paid membership.

Never include PATs, SMTP passwords, bot tokens, MongoDB URIs, or other secrets
in this guide, issue reports, or chat.
