# ImmoScouter Pro beta

Browsing, maps and saved searches stay free. A €19 monthly subscription covers email and Telegram co-op alerts, seven read-only MCP tools and a private feedback inbox. At most 50 members can hold spots at once. The limit includes pending checkouts.

## Start with the waitlist

Deploy the dashboard with `MONGODB_URI` and a strong `ADMIN_PASSWORD`. Keep the Stripe variables empty to collect interest without charging anyone. The public page is [Pro alerts and MCP](https://immo-agent-vienna.vercel.app/mcp). Contact goes to [ImmoScouter](mailto:contact@vladbrincoveanu.xyz) via Cloudflare Email Routing.

### Vienna housing groups

Use where the group permits commercial posts. The site is in English.

> Ich habe ImmoScouter für die Wohnungssuche in Wien gebaut. Du kannst Genossenschaftswohnungen und private Weitergaben kostenlos durchsuchen. Bei den Angeboten siehst du die Monatsmiete und den Finanzierungsbeitrag getrennt, sofern die Beträge angegeben sind.
>
> Mit Pro bekommst du neue Treffer für deine Bezirke und dein Budget per E-Mail oder Telegram. Die Beta kostet 19 € im Monat und ist auf 50 Plätze begrenzt. Der Eintrag auf der Warteliste ist kostenlos und reserviert keinen Platz.
>
> [Wohnungen ansehen und auf die Warteliste setzen](https://immo-agent-vienna.vercel.app/?utm_source=wien_wohnen)

### People moving to Vienna

> A Vienna co-op can fit your monthly budget and still need a large upfront contribution. I built ImmoScouter so you can check both figures when the provider lists them. Browse developer offers and private transfers for free.
>
> Pro sends new matches by email or Telegram. You can also ask your AI assistant to compare costs through MCP. The beta has 50 paid spots at €19/month. [See a sample alert and join the waitlist](https://immo-agent-vienna.vercel.app/?utm_source=vienna_moving). Joining is free and doesn’t reserve a spot.

### AI assistant users

> “Find a Vienna co-op under €900 a month with a contribution below €10,000. Show me the listing links.”
>
> I built ImmoScouter Pro to answer searches like this through MCP. You can search developer offers and private transfers separately. A budget filter skips listings where that amount is unknown. The same plan includes email and Telegram alerts.
>
> [Try the preview and check client requirements](https://immo-agent-vienna.vercel.app/mcp?utm_source=mcp_vienna). The beta has 50 paid spots at €19/month. Joining the waitlist is free.

### Measure interest

Keep the campaign links distinct. Use letters, digits, underscores or hyphens in `utm_source`. Keep names and emails out of URLs. Switch the waitlist wording to subscription terms when checkout opens.

Open the [private demand report](https://immo-agent-vienna.vercel.app/admin/demand) using the admin password. Counts are cumulative. Compare weekly changes by source.

- Offer views count page loads where the price was visible, including repeat visits.
- Waitlist signups count distinct normalized emails. The first source and optional use case are retained. The report shows the latest 100 requests. Each new signup queues one confirmation and one owner notification. The private report shows their independent statuses. A sent status means the SMTP provider accepted the message.
- Checkout starts count new Stripe sessions. Some visitors will abandon payment.
- Paid spots count active subscriptions within their paid period. Connected members have made at least one authenticated MCP request. Use Stripe for receipts, refunds and revenue.
- To gauge intent, compare requests per 100 views across campaigns with similar traffic. Follow up with people who requested beta updates when checkout opens. Then check which campaigns produce paying members who connect and renew.

Record a baseline before sharing each link. Compare the next seven days with that baseline. A person visiting both the homepage and pricing page can generate two offer views. Treat signups per 100 views as a directional measure. Once billing opens, use paid subscriptions and renewals to judge willingness to pay.

## Waitlist mail

The co-op polling workflow processes pending messages using the repository’s MongoDB connection. Set the GitHub Actions secrets `WAITLIST_SMTP_USER` and `WAITLIST_SMTP_PASSWORD` to the sending Gmail address and its Google app password. Recipients see the sender account in the From header. Missing credentials pause delivery without consuming retries. Listing alerts have separate credentials.

The owner receives a link to the private report. Set `WAITLIST_OWNER_EMAIL` to deliver directly to the owner's inbox when the sending account is also the destination of the forwarding rule. Otherwise the worker uses the public contact address. Signup details stay inside the report. Replies to the receipt go to the public contact address.

Repeated signups leave both deliveries untouched. If a provider rejects a send, the worker retries after 2, 10, 30 and 120 minutes. Check the **Deliver queued MCP waitlist emails** step in GitHub Actions for the error category and the demand report for failed jobs. Historical records without a mail queue are skipped.

## Open Stripe Checkout

1. Use a separate database for test deployments. In Stripe test mode, create a fixed monthly recurring EUR price of €19 for one member. Use a licensed price with quantity one. Enable cards and the Stripe customer portal with subscription cancellation. Disable plan switching and quantity changes for this beta.
2. In [Stripe Webhooks](https://docs.stripe.com/billing/subscriptions/webhooks), register `https://YOUR-DEPLOYMENT/api/beta/webhook` using the Stripe SDK’s API version. Select `checkout.session.completed`, `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated` and `customer.subscription.deleted`. The destination must be reachable by Stripe.
3. Set server-only `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `STRIPE_WEBHOOK_SECRET` together. Use Stripe test credentials outside production. Production requires a live secret key. Keep all secrets out of client code, logs, URLs and version control.
4. Test payment, cancellation, a failed renewal, and key replacement in a Stripe sandbox. Verify the dashboard shows a paid member only after Stripe confirms payment. Repeat the product, portal and webhook setup in live mode when ready. Set the production values and redeploy. The live webhook path is `https://immo-agent-vienna.vercel.app/api/beta/webhook`.
5. Check failed webhook deliveries in Stripe and resend after resolving errors. An expired session releases its pending spot through the webhook. A canceled subscription releases its spot. Past-due access is suspended. If issuing a refund that should end access, also cancel the subscription in Stripe.

The 35-minute checkout hold is tied to a random reservation and a browser-only cookie. After payment, visit `/mcp/account` in the checkout browser within 24 hours. Claim both keys once. Only hashes are stored. Claiming the keys activates alerts on this device. The management key opens the Stripe portal, restores access at `/alerts` and replaces the MCP key. Never give the management key to an AI client. Lost credentials require manual support and billing ownership verification.

## Private operator access

The site operator can provision one MCP key without a Stripe subscription. It has the same eight tools and request limit as a subscriber key. It lives in a separate collection and leaves all 50 customer spots available. It cannot unlock alerts, manage a subscription or open the private demand report.

Run the following command from the repository root with `MONGODB_URI` set for the intended installation. Replace `your-secret-store-command` with a command that accepts a secret on standard input. For production on Vercel, prefix the Node command with `vercel env run -e production --`.

```sh
node dashboard/scripts/mcp-owner-key.mjs create --stdout | your-secret-store-command
```

The command refuses to print the key to a terminal. The server stores only its SHA-256 digest. A second `create` leaves the existing key intact. Use `rotate --stdout` with the same secure pipeline to replace a lost key and update each client. Run `node dashboard/scripts/mcp-owner-key.mjs revoke` to disable operator access. The old key stops working immediately after either operation.

## Connect a client

Add a remote Streamable HTTP server pointing to `https://immo-agent-vienna.vercel.app/api/mcp`. Use a client with custom headers. Set `Authorization` to `Bearer YOUR_MCP_KEY` using the client's secret store. The endpoint accepts POST requests with up to 16 KiB per body and 60 authenticated requests per minute per key.

| Tool | Example |
| --- | --- |
| `search_listings` | Find photographed apartments for sale under €500,000 with a verified entrance. Set `verified_only` to true or pass one dashboard `listing_id`. |
| `compare_districts` | Contrast the median price per m², estimated equity and yield in 1020 and 1030 under €500,000. |
| `benchmark_apartment` | Compare €390,000 for 65 m² in 1020 with similarly sized homes. |
| `price_cuts` | Find the largest asking-price reductions within a ten-minute walk of the U-Bahn. |
| `search_coops` | Find matching co-op listings with links. Choose `builder` or `private_transfer` and set `max_monthly_rent_eur` or `max_contribution_eur`. A contribution limit requires a disclosed amount. |
| `compare_coops` | Compare monthly rent and upfront funds for builder-direct co-ops, then repeat for private transfers. |
| `district_history` | Track final asking prices and time on market for ads marked taken in 1120 over the last six months. |
| `send_feedback` | Send ImmoScouter a correction about a listing, report a bug or suggest a feature. |

For purchase searches, comparisons and price cuts, the optional `financing` object accepts `ltv_pct` (0–100), `fees_pct` (default 11), `annual_rate_pct` (default 3.8) and `max_cash_eur`. The scenario assumes a 30-year loan and valuation equal to the advertised price. Upfront cash includes the down payment and all estimated purchase costs. Loan approval and actual fees depend on the buyer and lender.

For example, to find photographed homes with a matched entrance, 100% financing and at most €45,000 available for fees, call `search_listings` with `{"verified_only":true,"financing":{"ltv_pct":100,"max_cash_eur":45000}}`.

Only send feedback at the user's request. The tool accepts `message` (1–1,500 characters), optional `category` (`data`, `bug`, `feature` or `other`) and an optional `email` for replies. The latest 100 messages appear in the private [demand report](https://immo-agent-vienna.vercel.app/admin/demand). It stores feedback in MongoDB without sending email. An identical submission from the same key within the same UTC hour creates one entry. Each key can send up to five new messages per hour. The other tools cannot read the inbox.

Results use advertised figures. A removed ad does not establish a completed sale. Check the sample sizes before interpreting comparisons. The public preview is cached for 15 minutes and uses photographed listings. MCP analysis includes eligible market observations even when a photo is missing.

## Search visibility

Set `GOOGLE_SITE_VERIFICATION` to the content value of the Google verification meta tag and redeploy. Verify the canonical URL-prefix property in [Search Console](https://search.google.com/search-console), submit the [sitemap](https://immo-agent-vienna.vercel.app/sitemap.xml), and inspect the homepage and `/mcp`. Check indexing and search impressions there. [Google’s recrawl guide](https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl) explains the request process.

The sitemap contains the public product pages and up to 45,000 current photographed purchase listings. Private report and account pages have noindex metadata. Change the canonical origin in `dashboard/lib/site.ts` if the site moves to a custom domain.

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
