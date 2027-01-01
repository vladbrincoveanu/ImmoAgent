# Vienna market history

Open **Market** in the listings navigation. A district selected on Listings or Map carries over. To sign in, follow **Already have Pro? Sign in** to [Your Pro access](https://immo-wien.xyz/mcp/account#market) and enter your Pro management key or a valid Immo-Wien MCP key. A management key uses the same device session as alerts. A subscriber or operator MCP key opens only the Market dashboard and report for up to seven days on each of the last five signed-in devices. Access ends when the key is replaced or revoked or the subscription expires. Report requests with an MCP session share the key’s rate limit. Signing out of Market or Alerts ends both sessions on this device. Other history routes still require a paid Pro session.

In a connected assistant, ask for `market_insights` to see the same monthly measures and timing signals. [MCP setup and filters](mcp-launch.md#connect-a-client)

The dashboard shows when each report was calculated in Vienna time. Each district and floor area combination has its own report. After a minute, the next visit starts a background refresh. Readers can use a report from the same Vienna day for up to four hours. The [scheduled job](../.github/workflows/warm-dashboard.yml) refreshes the all-Vienna report every two hours. Refreshing the default purchase listings or confirming a withdrawal clears these reports. Each request still checks access.

## Temporary Market access

If the operator gave you a seven-day Market key, paste it into the same field on [Your Pro access](https://immo-wien.xyz/mcp/account#market). It opens the dashboard and its report only. The other history endpoints, alerts, billing and MCP remain separate. The key expires seven days after issue, including on devices already signed in.

Operators can run `node dashboard/scripts/market-pass.mjs --stdout` with `MONGODB_URI` set for the intended installation. Pipe the output directly to a private secret store. Each run creates a new key. Keep it out of logs, URLs and version control.

The database holds the key digest and up to five device digests in `market_passes`. Each sign-in creates one device session with the original expiry. Two HttpOnly cookies carry it on the Market page and report API paths. The server checks the expiry on every request. MongoDB removes expired records asynchronously. Issuing a pass leaves the subscription and operator MCP records untouched.

On Vercel, the existing abuse limiter allows 20 Market or MCP key sign-in attempts on Market per network address per hour. This limit applies to sign-in. It does not count dashboard views or filter changes.

## How to compare places and months

Choose a district and floor area before comparing prices. One expensive development can change the mix of advertised homes. The map uses the selected size across all 23 districts and summarizes the last 12 complete Vienna calendar months. Districts with fewer than five timed removals stay neutral.

Market includes purchase ads for homes on leased land or with indefinite tenancies. Listings and Map hide those homes by default, so a district search can show fewer homes than Market tracks.

Select a month in the chart or month menu. Full months have a previous-month and a year-earlier reference. The striped bar represents the month in progress and has no full-month comparison. The report reads 25 months of events to cover these references. The stored history has no age cutoff.

- **New ads** counts first discoveries. A return starts a new interval and counts separately as a relisting.
- **Opening €/m²** is the median of each new ad’s opening ask divided by its floor area. Active inventory uses the latest observed asks.
- **Time online** is the median elapsed time from discovery or a return to observed removal. A missing or estimated start contributes no duration. An ad still online has no known end. Time offline between two intervals never counts.
- **Time to sold** includes only intervals with dates and an explicit publisher sold status. A sale, an expiry and a withdrawal can all make a listing disappear. A portal’s sold status does not establish a registered closing date or price.
- **Price cuts** measures the share of ended intervals with a final ask below their opening ask, among intervals with both prices. A temporary discount reversed before removal does not qualify.
- **Portals and agencies** compare ads by source or by explicitly disclosed business name. One home can have several ads. Unknown businesses stay out of the agency table. A new URL with no named agency cannot inherit a different URL’s named seller. Company names on older ads may be unavailable.
- **Buyer timing** shows the months with the most new listings, the lowest median opening ask, the longest median time online and the highest price-cut share. Each signal needs at least three eligible full months with 30 observations apiece and some variation. These are historical comparisons. They do not predict a best future purchase date.

Counts describe recorded observations. A gap in coverage can look like zero activity. The details show up to ten recent removals per selectable month. The database retains the other records. The dashboard covers ordinary Vienna apartment sales with plausible prices and floor areas. Co-op rentals, private transfers and auctions have different pricing and stay outside this comparison.

## Availability and retention

The scheduled sweep starts at 01:43, 05:43, 09:43, 13:43, 17:43 and 21:43 UTC. Recent visible listings are eligible on each run. Older and hidden ads are normally due daily. The 3-hour and 23-hour minimum intervals let an ad move earlier in the next run without skipping a whole cycle. The worker prioritizes the oldest attempts, reserves one in four slots for the backlog when both queues have work, and runs up to four hosts in parallel with serial requests on each host. It saves results every 50 checks and at the end of each host’s work. A host with more ads returns to the back of the queue after each batch, so smaller portals also get a turn. A block stops that host. For Willhaben, the sweep first reads the Vienna sale results, 200 ads a page. An ad that a page lists with the status active counts as checked. Reserved ads, ads without a status and ads missing from the results still get a check of their own page, and only that page can record a withdrawal. A visible ad that the results confirm also gets a check of its own page once its last one is 44 hours old, oldest first, in the time left after the other checks. So a reservation that the results don't show is usually found within about two days, or later if the other checks fill the runs. A check that fails is repeated in the next run, after the other overdue ads. If `STALE_REREADS_PER_RUN` is set (off by default, at most 1200), the sweep uses the time left after Willhaben's checks to read up to that many Willhaben sale ads again whose last full read is over five days old, one every 10 seconds and each at most once a day. These are full reads, so they renew the seven-day window and can bring a home back to the site. Start low and watch the ranking job as the number of homes grows. Delayed jobs, blocks and the time budget can extend the observed interval. The dashboard shows check coverage and the last attempt.

Purchase discovery is separate from availability. The [hourly scan](../.github/workflows/purchase-quick.yml) checks the first page on eight sites from 05:47 through 20:47 UTC each day. The [full job](../.github/workflows/scrapeJob.yml) covers the enabled publishers, excluding derStandard. The [inventory report](buyer-rollout.md) tracks freshness and missing fields by source. A reachable page cannot refresh a price. Active purchases need a price observation within seven days. Private co-op transfers use their dedicated rent and status check at 04:17 UTC.

The [daily price job](../.github/workflows/daily-prices.yml) checks active apartment sale ads across all nine publishers at 22:17 UTC. At 08:37 and 14:37 UTC it retries ads without a confirmed price since the overnight run and ads imported or refreshed after their last check. Each run that saves changes rereads the active listings once after the first pass, checks only outstanding ads within the original time budget and links copies of each home across publishers. A publisher challenge stops requests to that site for the rest of the run. A price check updates `price_checked_at` without advancing the full scrape time. A confirmed change keeps the previous ask or explicit enquiry in `price_history`. Repeated observations of the same ask leave that history intact.

After each run, MongoDB stores one summary in `sale_price_days` keyed by the UTC start of the overnight window. Retries update that window and leave previous days intact. Each source reports active, verified, pending and unsupported ads, explicit enquiries and detected withdrawals. A block, exhausted time budget or unresolved property link conflict fails the run. The final step reads the stored ads and saves coverage even after a partial run when MongoDB is available. Any pending individual ad fails that step, even if another website confirmed the same home. Search and category links without individual ad IDs count separately as unsupported.

An old Dibeo link with inconsistent details needs a permanent redirect to the same ad, a separately checked current listing and two matching reads before the job can reconcile it. A changed ask also requires a matching photo. The job preserves the old room count and floor area if neither the title nor a photo matches. When a Wohnnet ad redirects to a district page, two matching complete sale catalogues can confirm a withdrawal or corroborate an unchanged ask. The job leaves an ambiguous price untouched.

A home counts as verified when at least one linked ad was checked. District medians use one unreserved representative per home, chosen by full scrape date and publisher. Pending checks, enquiries and implausible or missing prices or areas do not enter the medians. Each district records its sample size alongside the median ask and median asking price per square metre. These summaries start with the first scheduled write. They cannot reconstruct missing days.

A direct HTTP 404 or 410 or a recognized publisher removal closes an interval. Manual and scheduled checks use the response time as the detected withdrawal date. The last price timestamp guards against a newer scrape. A reservation hides the purchase while checks continue. Willhaben distinguishes [reservations and sales](https://hilfe.willhaben.at/hc/de/articles/360021495720-Wie-markiere-ich-meine-Anzeige-als-reserviert-verkauft). An ambiguous status flag, unrelated redirect, timeout or blocked request cannot establish a withdrawal.

Cleanup hides bad data. It preserves the first observation, opening ask, price history and withdrawal history. On a confirmed return the old withdrawal moves into a relisting event. Partial purchase retries carry their first discovery into the saved record before the completed retry can expire. Previously deleted records and unobserved historical dates cannot be reconstructed.

## Recovering history from Actions logs

The offline [recovery script](../scripts/recover_actions_listings.py) reads historical scraper logs. It needs Python 3.11 and no database connection. Save the original ZIPs privately while GitHub still has them. Include failed runs, which can contain complete observations before the failure.

With `gh` authenticated, run this from the repository root for each available run ID. Use a fresh directory for each recovery.

```sh
umask 077
dir=scratchpad/actions-recovery
mkdir -p "$dir/zips"
gh api "repos/{owner}/{repo}/actions/runs/$RUN_ID/logs" > "$dir/zips/$RUN_ID.zip.part" &&
  mv -n "$dir/zips/$RUN_ID.zip.part" "$dir/zips/$RUN_ID.zip"
```

Once the downloads finish, write two separate JSON Lines files.

```sh
python3 scripts/recover_actions_listings.py "$dir/zips" "$dir/observations.jsonl"
python3 scripts/recover_actions_listings.py "$dir/zips" "$dir/references.jsonl" --references-only
```

- ZIP names are `<run_id>.zip` or `<run_id>-<attempt>.zip`. Only numbered top-level `*_scrape.txt` job logs are read. Per-step logs repeat them. A corrupt ZIP or invalid UTF-8 in a scraper log stops the export. Choose a destination that supports hard links. Existing outputs are never replaced.
- Use `run_id`, `job` and the one-based `line` to verify a row. `logged_at` is the UTC log time. `summary` comes from a listing block with a printed link. `match` uses Dibeo's page, score and ordered detail messages. Parallel jobs and URL-only messages cannot supply prices. Matching reprints are folded together, with the original detail location in `match_line`. Repeated scrapes can still yield several rows per URL.
- Co-op links use the path plus `tx_mhimmo_pi1[erpId]` for ÖSW or `objektnummer` for GESIBA. The other eight supported co-op sites used paths alone in the archived logs. The exporter drops all other query parameters. Check for new identifiers before processing a different URL format.
- Exclude null URLs, explicit co-ops (`genossenschaft`) and incomplete prices from purchase statistics. Willhaben summaries omitted the separate co-op flag. Verify the listing type independently before counting a Willhaben amount as a purchase ask, even for an ad in the ownership category.
- A single URL can represent several homes. Check for changes in area, district or rooms before comparing rounded asks. URL references record matches, saves or existing records only.
- The oldest visible log can be much newer than the ad. Neither a missing row nor a final logged price establishes a withdrawal, sale, opening price or time online. Review the evidence before using it for a backfill. The script never writes to the app.

Logs can include sensitive output. Keep ZIPs and exports out of commits, CI artifacts and public reports. Treat listing text as untrusted when importing it into a spreadsheet.

## Research behind the measures

[Statistics Austria’s district prices](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise) provide a local reference using purchase contracts and dwelling sizes. We may reuse them commercially with attribution, but they omit sale counts and ranges, so [ADR-0005](adr/0005-transaction-prices.md) keeps them out of the comparison. The [house price index](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/haeuserpreisindex-und-ooh-pi) tracks changes in transaction prices. Both answer different questions from an advertising feed.

[Realtor.com’s data definitions](https://www.realtor.com/research/data/) distinguish active inventory, new listings, asking prices, price reductions and days on market. Its [buyer timing analysis](https://www.realtor.com/research/best-time-to-buy-oct-2018/) illustrates why supply, discounts and pace are useful together. The dashboard calculates each measure from local observations. No US seasonal date or external market figure enters the calculation.
