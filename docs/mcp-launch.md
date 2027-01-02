# Immo-Wien Pro

[Try 20 buyer queries](#free-buyer-trial) for Vienna apartments for sale. See the [buyer check](buyer-check.md) for the free price and document calculators.

## First customers in Vienna

For r/ImmoWien, use the [bilingual welcome post and first comparison](marketing/reddit.md). The comparison links directly to the housing providers.

Start with buyers comparing apartments across districts. Show how to search within a purchase budget, check compulsory parking and compare asking prices with similar properties. The Pro subscription includes ongoing MCP access and co-op alerts for €19 a month.

### First post for a Vienna housing group

Use this in one group that allows founders to share paid tools. Keep the date in the post. Share the link on its own with the automatic German preview. The older graphics below describe different flats.

> 34,84 € weniger Miete im Monat, aber 10.227,09 € mehr Finanzierungsbeitrag. Das ist mir bei zwei Wiener Genossenschaftswohnungen mit je zwei Zimmern aufgefallen.
>
> Favoriten, 56 m² · 595,34 € Miete · 16.890 € Beitrag
>
> Donaustadt, 42,54 m² · 630,18 € Miete · 6.662,91 € Beitrag
>
> Mit 700 € Mietbudget wären beide drin gewesen. Mit höchstens 10.000 € für den Beitrag nur die in der Donaustadt. Beide Inserate habe ich am 18. Dezember 2026 verglichen.
>
> Ich habe Immo-Wien gebaut, damit du beides kostenlos vergleichen kannst. Wenn du nicht jeden Tag nachschauen willst, schickt dir Pro neue Angebote per E-Mail oder Telegram. Du legst beide Grenzen selbst fest. Das Abo kostet 19 € im Monat und ist monatlich kündbar.
>
> [Wiener Genossenschaftswohnungen kostenlos vergleichen](https://immo-wien.xyz/de?utm_source=wien_zwei#compare)

On 18 December 2026, the provider feed and the detail pages showed [Favoriten](https://immo-wien.xyz/dashboard/listings/6b24a10caba53236ae27b3cc) and [Donaustadt](https://immo-wien.xyz/dashboard/listings/6b20c9c312743a15fcfe64e5) at these figures. The difference is between the listed contributions alone. Availability and eligibility can change. The free comparison rotates through current ads.

### When someone asks for help

> Welche Bezirke kommen für dich infrage? Wenn du magst, schick mir privat deine Obergrenzen für Miete und Finanzierungsbeitrag. Ich schaue einmal kostenlos nach und schicke dir die Links, falls ich etwas finde.

Run `search_coops` with `source=builder` and their limits. Check the original ads, remove duplicates and send up to two matches with both amounts and the provider links. If there are none, say so. Ask which constraint they would change before widening the search. Keep personal budgets out of public replies.

If they ask to hear about the next listing, offer the paid alert.

> Du kannst die Suche kostenlos selbst wiederholen. Wenn du lieber eine Nachricht bekommst, sobald neue Angebote dazukommen, kannst du für 19 € im Monat einen Suchauftrag einrichten. Du wählst E-Mail oder Telegram. Fehlt im Inserat eine Angabe, siehst du das im Alarm.
>
> [Suchauftrag mit Pro einrichten](https://immo-wien.xyz/de?utm_source=wien_antwort#access)

### English editorial pitch

[The International](https://theinternational.at/about-us) covers Vienna housing for English-speaking residents. Its [contact page](https://theinternational.at/contact) invites a one-sentence pitch. Keep the two source links for a requested follow-up.

**Subject** Why a Vienna co-op with lower rent can require more cash upfront

> I run Immo-Wien, a paid housing alert service, and can show readers how to check the Finanzierungsbeitrag using two Vienna co-op listings where €34.84 less in monthly rent meant €10,227.09 more upfront.

### Find Vienna referral partners with Apollo

Look for teams that already help people budget for a long-term home. A relocation adviser can use the free comparison during a search. An editor can use the two dated ads above to explain the upfront contribution.

Run two **Organization Lookup** searches in the connected Apollo tool. Use `organization_locations: ["Vienna, Austria"]` for both. Save each result's `organizations` array inside a JSON object in the ignored `scratchpad/` directory, for example `{"organizations":[{"domain":"example.at"}]}`.

| File | `q_organization_keyword_tags` |
| --- | --- |
| `relocation.json` | `["relocation services", "employee relocation", "expat services", "home search"]` |
| `community.json` | `["expat community", "expat support", "living in vienna", "expats in vienna", "international families", "newcomers", "international community", "expatriate services"]` |

From the repository root, use the [project Python environment](../README.md#installation) to build a private review sheet. Pass additional pages as extra files.

```sh
python3 scripts/apollo_partners.py --placement guide01 \
  scratchpad/relocation.json scratchpad/community.json > scratchpad/partners.csv
```

The [script](../scripts/apollo_partners.py) runs offline. It skips missing or invalid domains and combines repeats, including `www.` variants. Each domain gets English and German links to the free comparison with one shared `utm_source`. Use a different placement label for a second feature or workshop. Labels are public, so keep them generic. Use 1–28 lowercase letters, digits, hyphens or underscores.

Check each organization's own site for Vienna housing guidance or a relevant editorial brief. Skip freight movers and visa-only services. Keep the evidence, contact route and CSV private. An Apollo match alone gives no permission to contact anyone. For an introduction where the adviser has asked for an example, try this question.

> When you help someone compare Vienna co-ops, do you ask for a maximum rent and a separate limit for the Finanzierungsbeitrag? I built Immo-Wien to check both. Would the free comparison be useful in your next housing session?

Share only the relevant language link for an agreed placement. Match its source to the [first-week report](#first-week). A reader can see the comparison without scrolling to the Pro offer, so an offer view measures something different from a link click.

## Other launch posts

Use one tagged link per placement. Use **Immo-Wien** for the service and **Immo-Wien Pro** for the subscription on LinkedIn, X and other channels. Link to `immo-wien.xyz` for English or `immo-wien.xyz/de` for German. Run `node scripts/build-share-cards.mjs` from `dashboard/` to rebuild both languages from the [brand settings](../dashboard/lib/brand.json). The co-op directory is available in both languages. Provider tools and listing details are in English.

### Vienna housing groups

Attach the [German comparison graphic](marketing/vienna-de.png) to a feed post. The German landing page also has a [landscape preview](../dashboard/public/immo-wien-de.png) for link shares. The co-op directory is available in both languages. Provider tools and listing details are in English.

Suggested alt text in German

> Zwei Wiener Genossenschaftswohnungen im Dezember 2026. Für die kleinere in Simmering waren 18.037,50 € Finanzierungsbeitrag angegeben, für die größere in Favoriten 9.569,12 €. Die Monatsmieten lagen 66,03 € auseinander.

Post

> Bei zwei Wiener Genossenschaftswohnungen lagen die Monatsmieten nur 66,03 € auseinander. Beim Finanzierungsbeitrag waren es 8.468,38 €.
>
> Für die kleinere Wohnung brauchte man mehr Eigenmittel. Das stand im Dezember 2026 in den Inseraten.
>
> Favoriten · 3 Zimmer · 67,56 m² · 878,03 € Miete · 9.569,12 € Beitrag
>
> Simmering · 2 Zimmer · 52,55 m² · 944,06 € Miete · 18.037,50 € Beitrag
>
> Ich habe Immo-Wien gebaut, damit du beide Beträge vor der Besichtigung vergleichen kannst. Die Suche ist kostenlos. Fehlt der Beitrag im Inserat, frag beim Bauträger nach.
>
> Mit Pro bekommst du neue Angebote und private Weitergaben per E-Mail oder Telegram. Du legst fest, wie viel Miete und wie viel Eigenmittel für dich infrage kommen. Pro kostet 19 € im Monat und ist monatlich kündbar.
>
> [Wiener Wohnungen kostenlos vergleichen](https://immo-wien.xyz/de?utm_source=wien_gruppe)

### People moving to Vienna

Attach the [English comparison graphic](marketing/vienna-en.png) or share the link with its [landscape preview](../dashboard/public/immo-wien-en.png).

Suggested alt text in English

> Two Vienna co-ops in December 2026. The smaller flat in Simmering listed an €18,037.50 contribution and the larger flat in Favoriten listed €9,569.12. The monthly rents differed by €66.03.

Post

> I checked two Vienna co-ops under €950 a month. The smaller flat needed €8,468.38 more upfront.
>
> If you’re new to Vienna, look for “Finanzierungsbeitrag” in co-op listings. That’s the contribution you’ll need upfront. In December 2026, a 67.56 m² flat in Favoriten listed €9,569.12. A 52.55 m² flat in Simmering listed €18,037.50. Their monthly rents were just €66.03 apart.
>
> I built Immo-Wien so you can compare both figures for free. With Pro, you can set a limit for each and get new matches by email or Telegram. Pro costs €19 a month. You can cancel in your account.
>
> [Compare Vienna co-ops for free](https://immo-wien.xyz/?utm_source=vienna_moving)

### MCP users

> “Find apartments for sale in Vienna with at least three rooms for up to €400,000 including mandatory parking. Show the links, price per square metre and any disclosed tenancy.”
>
> Search current sale listings from your assistant. Check a flat’s asking-price history, compare districts and look for price cuts. You get 20 free data queries per network address. Each page, lookup or report uses one. Continue with Pro for €19/month if you want more.
>
> [Try a free MCP search](https://immo-wien.xyz/mcp?utm_source=mcp_vienna#connect)

### Short German follow-up for an alert demo

Use this as a second post where repeat promotion is welcome. Keep the example label.

> Wie sieht ein Wohnungsalarm mit 950 € Mietlimit und höchstens 10.000 € Eigenmitteln aus?
>
> Beispiel aus einem Inserat vom Dezember 2026 · Favoriten · 3 Zimmer · 67,56 m² · 878,03 € Miete · 9.569,12 € Finanzierungsbeitrag
>
> Mit Immo-Wien Pro bekommst du neue Treffer per E-Mail oder Telegram. Das Abo kostet 19 € pro Monat und ist monatlich kündbar.
>
> [Wohnungsalarm ansehen](https://immo-wien.xyz/de?utm_source=wien_alarm)

### Evidence for the posts

The provider feed on 13 December 2026 showed [Favoriten](https://immo-wien.xyz/dashboard/listings/6b1d28e4811a93ed97de1424) at €878.03 a month with a €9,569.12 contribution and [Simmering](https://immo-wien.xyz/dashboard/listings/6b1d290d811a93ed97de1431) at €944.06 with an €18,037.50 contribution. The difference covers the contribution alone. Keep the claim specific to these two listings. The homepage selects current examples independently.

The MCP example used `search_coops` with `source=builder`, `max_monthly_rent_eur=950` and `max_contribution_eur=10000`. It returned [Donaustadt](https://immo-wien.xyz/dashboard/listings/6b1d28fb811a93ed97de142a) and Favoriten. Recheck the figures and the date if you refresh the example.

## First week

1. **Day 1.** Record the starting counts by source in the [private demand report](https://immo-wien.xyz/admin/demand). Ask for introductions to people actively searching and share the first post in one permitted group. Give each placement its own `utm_source` using up to 48 letters, digits, hyphens or underscores. Keep personal details out of tags.
2. **Days 2 to 5.** Aim for ten conversations with people who ask for help. Find out what they last checked by hand. Run the free search above. Keep the €19 offer the same. For the first subscriber, offer to help set up one alert and check whether it delivered a useful listing. Never ask for a key or password.
3. **Day 7.** For each source record new offer views, new checkout starts and the change in active paid subscriptions. Check successful first payments in Stripe. The initial target is one paying customer with a useful alert, then three active subscribers. These are goals. Waitlist requests and abandoned checkouts bring in no revenue.
4. **Next test.** With few views, try another permitted channel. With views and no starts, show a sample alert and ask what a searcher would need to see before paying. With starts and no purchases, check the payment flow. With payments and no useful alerts, check coverage and setup before spending on promotion.

Offer views include repeat visits and can miss people who go straight to the comparison. The paid count is a snapshot of active subscriptions within their paid period. The connected count tracks authenticated MCP usage. Ask members about alert usefulness separately. Exclude internal checks from the campaign results.

## Waitlist fallback

When checkout is unavailable or all 50 seats are taken, the offer collects interest. Pending checkouts count toward capacity. Joining the waitlist is free and reserves no seat. Use `MONGODB_URI` and a strong `ADMIN_PASSWORD` for the demand report. The report shows the latest 100 requests, optional use cases and separate mail statuses for the subscriber and owner. A sent status means the SMTP provider accepted the message. The [Immo-Wien contact address](https://immo-wien.xyz/legal#contact) uses Cloudflare Email Routing.

## Measuring the €19 offer

Open [Pro demand](https://immo-wien.xyz/admin/demand) and choose today, the last seven days or the last 30 days. Use **Subscribe to Pro** for paid intent. The German “Abo starten” button goes into the same row. **Explore Pro** on the alerts page and **Join waitlist** are separate. A click can happen even if Stripe never opens or the waitlist form is incomplete.

The price must be at least half visible in a visible tab for one continuous second. An immediate click counts as a view too. Each row counts a visitor once per Vienna day. The overall row removes repeats across actions for that day. Click rate is daily clickers divided by daily viewers, summed over the chosen period before division. Visitors on a shared network and browser version may merge. Changing networks or returning another day can count someone again.

These counts start with the release of offer tracking. The all-time campaign table includes older, repeated displays. Keep it separate from the daily visitor estimates. Signed-in admins, deployment previews, common bots and links tagged `utm_source=analytics_check` are excluded from the offer counts. Test payment and waitlist flows locally to avoid real checkouts or emails.

### Search conversions

Open [Pro demand](https://immo-wien.xyz/admin/demand) and use **Search conversions** to compare [search topics in German and English](seo-policy.md#which-searches-convert). Start with organic search and switch sources to inspect other traffic. Language describes the first page. It does not infer a visitor’s nationality. The date is the start of the visit in Vienna. The paired 7-day and 28-day periods exclude today. Select **Campaigns** to see visits and provider clicks by [campaign link and audience](posthog.md), with optional PostHog reporting.

- The first observed public page wins for 30 minutes of inactivity or until Vienna midnight. Navigation and language changes keep that attribution. Recognised Google, Bing and other search referrers count as organic unless campaign parameters are present. `utm_source=chatgpt.com` alone counts as an assistant referral and maps to `chatgpt` for the campaign table. Missing referrers stay unknown. Common bots, preview deployments, operator tags and signed-in admins are filtered.
- Each outcome counts once per visit. An ad click opens a provider or original listing link. Each page keeps a random code only in memory. The visit retains digests for the latest 120 pages to exclude clicks from expired tabs. Waitlist requires a newly inserted address. Checkout requires a new Stripe session. Paid requires Stripe to verify a positive first subscription invoice for a matching seat within 24 hours of checkout. This counts acquisition even if the subscriber later cancels. Renewals and webhook retries add nothing. These are independent outcomes, so a paid visit need not include a provider click.
- The [first-party counter](../dashboard/lib/search-conversions.ts) uses its own daily rotating key and a short-lived network and browser code. Shared networks can merge visitors and network changes can split them. Blocked requests, Do Not Track, Global Privacy Control and late payments can cause undercounting. Expiring checkout receipts in `mcp_limits` connect a reservation digest to one payment credit. Daily counts in `search_days` include the public landing page, source category and, for tagged campaigns, the link tag. Keep personal details out of tags. Each new visit also adds one to its post’s tag, or its social network, in the all-time campaign table (`mcp_funnel`). The conversion counts group listing pages and exclude search terms, budgets, addresses, listing IDs and contact details.
- Test against a local Mongo replica set with `npx playwright test tests/search-conversions.spec.ts` from the dashboard directory. The test uses a local provider fixture and simulated Stripe responses. Do not send live traffic or create a real subscription for testing.

### Google search queries

1. Enable the [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) in the Google Cloud project that owns the existing web sign-in client. In Google Auth Platform, include the [read-only Search Console scope](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing) (`https://www.googleapis.com/auth/webmasters.readonly`) and allow the operator’s account if the app is in testing. The integration reuses `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and the registered `https://immo-wien.xyz/api/auth/google` callback. Ordinary sign-in keeps its existing permissions.
2. Check that the selected Google account can see Performance for [the verified site](#search-visibility). The report requests `https://immo-wien.xyz/` first. If access is denied, it tries `sc-domain:immo-wien.xyz` with a page filter for the canonical HTTPS host.
3. Sign in with an [admin profile](#admin-access), open [Pro demand](https://immo-wien.xyz/admin/demand), choose **Google** and **Last 28 complete days**, then click **Connect Search Console**. The report password alone cannot connect a Google account. Select **View Google queries** on a row or choose **Landing page** to inspect a page with no measured visits. **All listing details** groups all listing types because the canonical URLs do not encode the type.
4. Check a known page against Google’s Performance report for the same dates and **Web** search type. The [Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) returns the top 100 visible queries by clicks here. Tick **Only searches with 8 or more words** to find specific questions that a page could answer. A new site may have none, because Google hides rare queries. It also supplies impressions, click-through rate and average position. The filters use the same calendar dates as the visit report. Google starts each day in Pacific time, visits start in Vienna time and recent Google figures can change. If the Vienna day has yet to begin in California, the report stops at the last available date.

The admin grants read-only access for the current session. A verification cookie expires after ten minutes. The encrypted HTTP-only access cookie expires with the Google token or after one hour, whichever comes first. **Disconnect** removes it from this browser. To withdraw Google’s permission, manage the app in [Google Account connections](https://myaccount.google.com/connections). The app requests no offline access, saves no query history and never attaches queries to a visitor or payment. The conversion report remains available when Google is unavailable.

## Waitlist mail

The co-op polling workflow processes pending messages using the repository’s MongoDB connection. Set the GitHub Actions secrets `WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` to the sending Gmail address and its Google app password. Recipients see the sender account in the From header. Missing credentials pause delivery without consuming retries.

The owner receives a link to the private report. Set `WAITLIST_OWNER_EMAIL` to deliver directly to the owner's inbox when the sending account is also the destination of the forwarding rule. Otherwise the worker uses the public contact address. Signup details stay inside the report. Replies to the receipt go to the public contact address.

Repeated signups leave both deliveries untouched. If a provider rejects a send, the worker retries after 2, 10, 30 and 120 minutes. Check the **Deliver queued MCP keys and waitlist emails** step in GitHub Actions for the error category and the demand report for failed jobs. Historical records without a mail queue are skipped.

## Open Stripe Checkout

1. Use a separate database for test deployments. In Stripe test mode, use **Immo-Wien Pro** as the product name and create a fixed monthly recurring EUR price of €19 for one member. Use a licensed price with quantity one. Enable cards and the Stripe customer portal with subscription cancellation. Disable plan switching and quantity changes for Pro.
2. In [Stripe Webhooks](https://docs.stripe.com/billing/subscriptions/webhooks), register `https://YOUR-DEPLOYMENT/api/beta/webhook` using the Stripe SDK’s API version. Select `checkout.session.completed`, `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. The destination must be reachable by Stripe.
3. Set server-only `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `STRIPE_WEBHOOK_SECRET` together. Prefer a dedicated restricted key. The server reads prices, subscriptions, customers and invoices, creates and retrieves Checkout sessions, and creates customer portal sessions. Production accepts only live server keys (`rk_live_` or `sk_live_`). Local and preview deployments accept only test server keys (`rk_test_` or `sk_test_`). Keep all secrets out of client code, logs, URLs and version control.
4. For production worker delivery, verify the existing waitlist mailer and its schedule first. Generate a dedicated 32-byte random key as 64 hex characters. Save the same value as `MCP_MAIL_QUEUE_KEY` in GitHub Actions secrets and Vercel's sensitive production variables. Keep it separate from the key below. Drain pending mail before rotating it. For direct delivery, set `SMTP_USER` and `SMTP_PASSWORD` on the dashboard instead. Direct SMTP takes priority and also handles alert confirmations. It defaults to Gmail with STARTTLS on port 587. Use `SMTP_HOST`, `SMTP_PORT` and `SMTP_FROM` to override the defaults. Port 465 uses TLS from connection start. Use direct delivery to an isolated test mailbox in the sandbox.
5. Generate a separate `MCP_DELIVERY_SECRET` with `openssl rand -hex 32` for each environment. Keep it stable and backed up. Changing it interrupts pending deliveries and unclaimed browser keys. Checkout stays closed if any required setting is missing.
6. Test payment, cancellation, a failed renewal, and key replacement in a Stripe sandbox. Verify the email arrives at the Checkout address and can call `tools/list` before the browser claim. Repeat the product, portal and webhook setup in live mode when ready. Set the production values and redeploy. The live webhook path is `https://immo-wien.xyz/api/beta/webhook`.
7. Check failed webhook deliveries in Stripe and resend after resolving errors. An expired session releases its pending spot through the webhook. A canceled subscription releases its spot. Past-due access is suspended. If issuing a refund that should end access, also cancel the subscription in Stripe.

The 35-minute checkout hold is tied to a random reservation and a browser-only cookie. After Stripe confirms payment, the webhook addresses the MCP key to the paid invoice email, falling back to the Stripe customer email. Waitlist signups never issue keys. Failed direct delivery or queue writes return HTTP 503 so Stripe can retry with the same key.

Check `mcp_seats.key_mail.status` for pending, sending, queued or sent. Queued mail contains an AES-GCM encrypted message bound to the reservation and key digest. The co-op worker rechecks paid access before sending. Failures retry after 2, 10, 30 and then every 120 minutes while the seat remains active. Check the workflow logs if attempts keep increasing. Sent means the mail server accepted the message and the worker removed the encrypted copy. Key replacement cancels pending delivery. Renewals and replayed events leave queued and delivered mail alone.

Visit `/mcp/account` in the checkout browser within 24 hours to see the same MCP key and save the separate management key once. This activates alerts on the device. The management key opens the Stripe portal, restores access at `/alerts` and replaces the MCP key. Replacement keys appear in the browser only. Never give the management key to an AI client. Lost credentials require manual support and billing ownership verification.

## Private operator access

### Admin access

Set `MONGODB_URI` for the intended installation. Verify the existing Google profile in `web_accounts` and use its immutable `_id` with `node dashboard/scripts/profile-admin.mjs grant <account-id>`. Keep the account ID private. The next request from a signed-in session has access to **My profile → Admin tools** at `/admin`. The admin can read the demand report, waitlist and MCP feedback, and preview or apply missing bank scores in batches of up to 100.

Use `node dashboard/scripts/profile-admin.mjs revoke <account-id>` to remove that access. Deleting the profile removes the grant. Pro access and MCP keys are independent of admin access.

The demand report also accepts a configured `ADMIN_PASSWORD`. For automated bank-score updates, set a separate `ADMIN_BACKFILL_SECRET` and send it in the `X-Admin-Secret` header. Omit the setting to disable script access. Keep secrets out of URLs.

### Complimentary Google profile

An existing Google profile can use all of Pro without a Stripe subscription: every home in a search, Market history, alerts, more watched homes and a personal MCP key. The person has to sign in once first. Set `MONGODB_URI` for the intended installation, then run `node dashboard/scripts/profile-pro.mjs status <google-email>`. It changes nothing and shows the matching profile's ID, last sign-in and Pro access. Check that this is the right person, as an email can change hands. Then run the same script with `grant <account-id>`.

Each profile gets its own seat, numbered 0, -1, -2 and so on, with separate alerts and keys. Repeating the grant preserves them. These seats are excluded from customer capacity and paid demand reports. Keep account IDs and emails out of the repository, which is public.

Releases before PR 396 know seat 0 only. Before the first grant to a second profile, check that <https://immo-wien.xyz/revision.txt> shows that merge or a later commit. Before going back to an older release, run `suspend` for every profile on a seat below 0. Otherwise its key and alerts keep working, even after the person deletes the account.

Sign in at `/account` to open alerts and Market or create a key at `/mcp/account`. Signing out ends web access for that session. Alerts and connected MCP clients keep running. Use `node dashboard/scripts/profile-pro.mjs suspend <account-id>` to pause the alerts and revoke the profile's key. Granting access again restores the rules and allows a new key. Deleting the profile removes its complimentary seat and rules. The separate operator key and admin password are unaffected.

### DER STANDARD access in MCP

MCP excludes DER STANDARD for all keys, including operator and complimentary accounts with historical source permissions. The same restriction applies to website purchase results and the default scan. See the [buyer rollout guide](buyer-rollout.md) for the source checks and withdrawal notice procedure before taking payments.

### Standalone MCP key

The site operator can provision one MCP key without a Stripe subscription. It has the same eleven tools, Market report and request limit as a subscriber key. It lives in a separate collection and leaves all 50 customer spots available. It cannot unlock alerts, manage a subscription or open the private demand report.

Run the following command from the repository root with `MONGODB_URI` set for the intended installation. Replace `your-secret-store-command` with a command that accepts a secret on standard input. For production on Vercel, prefix the Node command with `vercel env run -e production --`.

```sh
node dashboard/scripts/mcp-owner-key.mjs create --stdout | your-secret-store-command
```

The command refuses to print the key to a terminal. The server stores only its SHA-256 digest. A second `create` leaves the existing key intact. Use `rotate --stdout` with the same secure pipeline to replace a lost key and update each client. Run `node dashboard/scripts/mcp-owner-key.mjs revoke` to disable operator access. The old key stops working immediately after either operation.

## Connect a client

### Free buyer trial

Run a [live search](https://immo-wien.xyz/mcp#connect) or connect `https://immo-wien.xyz/api/mcp/demo` over Streamable HTTP without credentials. This replaces the old co-op demo. Existing clients can refresh their tool list. The buyer URL `/api/mcp/buyer` uses the same server and budget.

Ask “Find Vienna apartments for sale under €400,000 including compulsory parking. Show listing links and flag tenancies.” Use `search_listings` for current offers, paging and details by ID. The trial also includes `price_cuts`, `compare_districts`, `benchmark_apartment`, `district_history` and `market_insights`, with the same source restrictions as a standard Pro account.

Each network address gets 20 successful data queries in total, shared across the two public URLs and the web trial. Searches with no matches, additional pages and lookups each count once. Setup, invalid inputs, failed data reads and the two manual calculators do not count. A hosted assistant can use a different address from your browser or share one with other users. A separate abuse limit on Vercel covers 120 public requests per address per hour, including setup.

Check `trial.remaining` before fetching another page. If you see `query_in_progress`, wait for the pending search to finish before retrying. After query 20, further data calls return an MCP tool error with `error: "payment_required"` and `trial.upgrade_url`. Visit [Pro](https://immo-wien.xyz/mcp#access) and switch to the authenticated URL below. The public endpoints ignore credentials. No tool starts a charge.

### Pro access

Add a remote Streamable HTTP server pointing to `https://immo-wien.xyz/api/mcp`. Use a client with custom headers. Set `Authorization` to `Bearer YOUR_MCP_KEY` using the client's secret store. The endpoint accepts POST requests with up to 16 KiB per body and 60 authenticated requests per minute per key. On HTTP 429, wait the number of seconds in `Retry-After` before retrying. For requests, the JSON-RPC error carries the request ID, code `-32029` and the same delay in `error.data.retry_after_seconds`. Notifications receive the HTTP status and header with an empty body.

| Tool | Example |
| --- | --- |
| `search_listings` | Find photographed apartments for sale under €500,000 with a verified entrance. Set `verified_only` to true. To check one ad, pass its `listing_id` alone. |
| `screen_purchase` | Compare an itemised purchase package with a budget before fees. |
| `compare_monthly_charges` | Compare two cited gross bills for one flat and accounting month. |
| `compare_districts` | Compare the median price per m², estimated equity and yield in 1020 and 1030 under €500,000. Omit `districts` for all Vienna. |
| `benchmark_apartment` | Compare €390,000 for 65 m² in 1020 with similarly sized homes. |
| `price_cuts` | Find the largest asking-price reductions and check how many listings have a recorded previous price. |
| `search_coops` | Find matching co-op listings with links. Choose `builder` or `private_transfer` and set `max_monthly_rent_eur` or `max_contribution_eur`. A contribution limit requires a disclosed amount. Pass `next_offset` as `offset` with the same filters until it is null. |
| `compare_coops` | Compare monthly rent and upfront funds for builder-direct co-ops, then repeat for private transfers. |
| `market_insights` | Show the Market dashboard’s monthly trends, current inventory and buyer timing signals for all Vienna, or filter by postcode and floor area. |
| `district_history` | Track final asking prices and time on market for ads marked taken in 1120 over the last six months. |
| `send_feedback` | Send Immo-Wien a correction about a listing, report a bug or suggest a feature. |

Co-op searches return 10 listings by default, up to 25 per page. For example, start with `{"source":"private_transfer","limit":25}`. If the result has `"next_offset":25`, request `{"source":"private_transfer","limit":25,"offset":25}`. Private transfers with unknown rent appear last and drop out when you set a rent limit. Builder offers require a known rent. Live offers can change between pages.

### Purchase searches

Start with `{"min_price_eur":250000,"max_price_eur":500000,"sort":"price_asc","limit":25}`. If the result includes `"next_offset":25`, send the same arguments with `"offset":25` added. Continue until `next_offset` is null. Each page contains up to 25 listings, with 10 by default. `matched_listings` counts all matches. The inventory is live, so additions and removals between calls can shift pages.

The default `precision` order groups entrances, streets and other locations, cheapest first within each group. Choose `price_asc`, `price_desc` or `area_desc` to sort across all locations. Listing ID breaks ties. Each result includes `listing_id`, a link and `eur_per_m2`. The `portal`, `score` and confirmed `first_seen` timestamp are null when unavailable. The dashboard prefers the default profile score. When only a listing score is available, `score_basis` is `listing` and the profile is unknown. Differences in the details supplied by each portal can change the score for the same home. Open the link to read the original title. MCP omits free text and unit numbers.

Use `max_ubahn_distance_m` for straight-line distance from a matched entrance, street or publisher pin. Only `max_ubahn_walk_minutes` requires walking times from the ad. Each filter excludes homes missing the corresponding measurement. In results, `commission_free` is true for an explicit buyer waiver and null otherwise. An explicit zero fee qualifies unless the ad contradicts it. A positive percentage alone can refer to the seller. Set the search filter to true to require a waiver.

Purchase searches, comparisons, benchmarks and price cuts exclude disclosed tenancies and leased land by default. Set `include_indefinitely_rented` or `include_leasehold` to include them. Check the occupancy evidence even when using the defaults.

Purchase searches, district comparisons and price cuts use the package before fees for budgets and financing. Headline prices remain the basis for €/m² and price changes. These tools accept inclusive `min_price_eur` and `max_price_eur` bounds. The optional `financing` object accepts `ltv_pct` (0–100), `fees_pct` (default 11), `annual_rate_pct` (default 3.8) and `max_cash_eur`. The scenario assumes a 30-year loan and valuation equal to the package price. Upfront cash includes the down payment and all estimated purchase costs. Loan approval and actual fees depend on the buyer and lender.

For example, to find photographed homes with a matched entrance, 100% financing and at most €45,000 available for fees, call `search_listings` with `{"verified_only":true,"financing":{"ltv_pct":100,"max_cash_eur":45000}}`.

### Reading market results

Call `market_insights` with `{}` for Vienna or `{"district":"1020","size":"medium"}` for apartments from 50 to under 80 m² in Leopoldstadt. The other sizes are `small` (under 50 m²), `large` (80 m² and up) and `all` (default). The last 12 complete Vienna calendar months feed the timing signals. The current month is marked partial. A missing signal means too few observations or no variation. The tool returns aggregates only. Use [Market](https://immo-wien.xyz/dashboard/taken) for the map and publisher comparisons. Either an operator or subscriber MCP key can open the report.

Check `yield_basis` for each district. When there are stored estimates, `estimated_yield_pct` summarises just those observations. Otherwise `district_rent_model` uses the dashboard's fixed monthly rent per m² for the district. It estimates gross annual rent as a percentage of asking price. The result includes the assumed rent and sample size. Actual rents and costs can differ.

`price_cuts` compares the latest asking price with the previous recorded price. Check `listings_with_previous_price` before interpreting the count. Both prices must pass the same price per m² checks. `district_history` returns the requested UTC months in order. A zero count means no matching removals were recorded. Gaps in tracking can also produce zeros or clusters of removals. The current month is marked `partial`. Each recorded ad removal counts in its own month, even if the ad later returns. Two portals can withdraw ads for the same home on different days. Missing or implausible closing prices reduce the price sample alone. Time online starts again with each return. Durations exclude unknown and estimated start dates. The `reported_sold` count includes only publisher labels for those removals.

Results use advertised figures. A removed ad does not establish a completed sale. Check the sample sizes before interpreting comparisons. Co-op search and comparison include eligible offers even when a photo is missing. Individual purchase searches still require a photo. Purchase market analysis also includes offers without photos.

### Feedback

Only send feedback at the user's request. The tool accepts `message` (1–1,500 characters), optional `category` (`data`, `bug`, `feature` or `other`) and an optional `email` for replies. The latest 100 messages appear in the private [demand report](https://immo-wien.xyz/admin/demand). It stores feedback in MongoDB without sending email. An identical submission from the same key within the same UTC hour creates one entry. Each key can send up to five new messages per hour. The other tools cannot read the inbox.

Apps can also post the same fields as JSON using the MCP access key. Keep credentials and chat history out of the message. Omit the email unless the user wants a reply. The category defaults to `other`.

```sh
curl https://immo-wien.xyz/api/mcp/feedback \
  -H "Authorization: Bearer $MCP_KEY" \
  -H 'Content-Type: application/json' \
  --data '{"category":"data","message":"The listing shows the wrong monthly rent."}'
```

Success returns HTTP 200 with `{"received":true}`. Both channels share the five-message allowance and the key's 60 requests per minute. For HTTP 429, wait the number of seconds in `Retry-After`. Retry a 503 with the same body. Correct invalid fields or malformed JSON (400), missing or expired keys (401), disallowed browser origins (403), bodies over 16 KiB (413), or an incorrect content type (415) before retrying. This endpoint accepts submissions only.

## Search visibility

Use the [organic search policy](seo-policy.md) to decide which pages to publish, how to handle changing inventory and how to measure visits that reach a housing provider.

Set `GOOGLE_SITE_VERIFICATION` to the content value of the Google verification meta tag and redeploy. Verify the canonical URL-prefix property in [Search Console](https://search.google.com/search-console), submit the [sitemap](https://immo-wien.xyz/sitemap.xml), and inspect the homepage and `/mcp`. Check indexing and search impressions there. [Google’s recrawl guide](https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl) explains the request process.

Submit only the static index at `/sitemap.xml`. It links to `/sitemap-pages.xml` for public pages, `/sitemap-rentals.xml` for co-ops and eligible district searches, and `/sitemap-purchases.xml` for the dashboard and one representative per qualifying home in the 14-day price cut report. Check each child file after deployment. Production prebuilds both inventory files and refreshes them on demand after five minutes. The public origin is `https://immo-wien.xyz`. Keep `dashboard/lib/site.ts`, `Project/Application/waitlist_mail.py` and `scripts/apollo_partners.py` in sync when changing it.

The [German](https://immo-wien.xyz/de/genossenschaftswohnungen) and [English](https://immo-wien.xyz/coop/vienna) directories link to districts with at least three eligible offers. Districts below this threshold remain usable via saved links and carry `noindex`. The [Eigenmittel guide](https://immo-wien.xyz/de/genossenschaftswohnungen/ohne-eigenmittel) and [English guide](https://immo-wien.xyz/coop/vienna/no-upfront-contribution) separate explicit €0 contributions from positive alternatives and unknown amounts. Budget filters stay on the device. Private reports and account pages retain `noindex`.

The directory, rental metadata and sitemap share `indexableRentals`. It checks for a recent observation or positive availability check within seven days. Private transfers require a monthly rent. GESIBA object numbers and Willhaben ad numbers group alternate source links. A listing outside this set can still be accessible from an old link.

If the purchase sitemap contains only `/dashboard`, check whether the [price cut report](https://immo-wien.xyz/price-cuts) has qualifying homes. If an inventory file returns 503, check the Vercel logs for `[sitemap]`. To support [IndexNow](https://www.indexnow.org/documentation), the production build writes the public verification file from `INDEXNOW_KEY` (prefix `indexnow-` followed by 32 lowercase hexadecimal characters). Keep the key out of source control. Submit only changed canonical URLs after checking the deployment. IndexNow does not submit the Google sitemap.

## Purchase data quality

Current purchase results require a price and area observed within the past seven days. The dashboard, sitemap and MCP exclude withdrawn listings, auction feeds and titles advertising bidding procedures. A working source URL cannot refresh a price. The district comparison's `as_of` is the latest matching observation, or null when none qualify. Historical removals are separate and do not establish that a sale closed.

Reposts count once when the title, address, district, area, rooms, floor, unit and price match. A known unit number and address allow a price change. Rows missing key details fall back to URL identity. These rules can miss reposts with edited titles. Walking times come from explicit pedestrian distances in the advertised text. Unknown times do not enter transit filters or distributions. Check the sample size `n` before comparing districts.

Scheduled scans collect purchases without a buyer's budget, room, area or age restrictions. Set those on the dashboard or in an MCP query. Each portal starts with the first two pages, then resumes from its own saved position. A normal run covers up to 24 pages per portal. The scraper also revisits up to 100 older URLs per portal from day five onward. Failed attempts leave the original price and observation time unchanged.

Each portal must return usable results and have a saved observation from the run, or a recent observation from that portal when the search is on its 24-hour cooldown. A missing source fails the job after the other sources save their results. Every fifteenth co-op poll and every fallback cron tick check the purchase and revalidation schedules. The guard checks for overdue purchases after 12 hours and overdue revalidation after 26 hours. It leaves recent running jobs alone. Failed attempts have a two-hour cooldown.

A queued job cannot establish freshness. If an overdue workflow already has a queued run, the guard warns immediately and gives that run two hours from its creation to start. After that it can request a replacement on main. Each workflow runs one job group at a time. Recovery skips cleanup and reports, and requires a newly persisted observation from the current run. Inventory may be sparse while a missed scrape recovers.

To inspect the decision without dispatching jobs, use an authenticated GitHub CLI from the repository root.

```sh
DRY_RUN=1 GITHUB_REPOSITORY=vladbrincoveanu/ImmoAgent python3 .github/scripts/refresh-guard.py
```

## Private transfer rents

Willhaben publishes the monthly amount separately from furniture payments, deposits and the total financial commitment. The scraper reads the per-month fields on the individual ad and checks agreement when both numeric and display values exist. Older generic prices can include transfer fees, so they never fill a missing monthly rent. A rent cap excludes unknown amounts.

The **Verify private co-op rents** workflow checks up to 250 saved transfers each morning, starting with the oldest checks. A scheduled run saves confirmed rents and availability together. Manual runs preview the counts by default. Select **Save verified rents and availability** to apply changes. The check never creates alerts or replaces saved listings.

Confirmed changes survive individual request failures. A completed pass warns if at least one ad was confirmed and failures total at most one ad or 10% of checks, whichever is greater. Larger failures and total outages fail the job. A 429 with a short Retry-After interval of up to 60 seconds permits one delayed retry per run. A continuing block, access denial or five consecutive failures stop requests and fail the job. The next run revisits unconfirmed records with their previous check dates.

Only available flats appear in live results. Rented ads, direct 404 or 410 responses and Willhaben expiry redirects with the original ad ID are archived. Reserved flats stay in history and return to search only after the publisher confirms availability. A renamed rental page is checked once if its URL and page both identify the original ad. Unrecognized pages and temporary failures leave listings unchanged. The co-op poll also searches for Genossenschaftswohnung ads outside the newest ten general rentals every 60th dispatch, on scheduled fallback polls and on single manual polls.
