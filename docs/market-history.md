# Vienna market history

Open **Market** in the listings navigation. A district selected on Listings or Map carries over. Sign in with your Pro management key or a valid ImmoScouter MCP key. A management key uses the same device session as alerts. A subscriber or operator MCP key opens only the Market dashboard and report for up to seven days on each of the last five signed-in devices. Access ends when the key is replaced or revoked or the subscription expires. Report requests with an MCP session share the key’s rate limit. Signing out of Market or Alerts ends both sessions on this device. Other history routes still require a paid Pro session.

In a connected assistant, ask for `market_insights` to see the same monthly measures and timing signals. [MCP setup and filters](mcp-launch.md#connect-a-client)

## Temporary Market access

If the operator gave you a seven-day Market key, paste it into the same field on [Market](https://immo-wien.xyz/dashboard/taken). It opens the dashboard and its report only. The other history endpoints, alerts, billing and MCP remain separate. The key expires seven days after issue, including on devices already signed in.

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
- **Buyer timing** shows the months with the most new listings, the lowest median opening ask, the longest median time online and the highest price-cut share. Each signal needs at least three eligible full months with five observations apiece and some variation. These are historical comparisons. They do not predict a best future purchase date.

Counts describe recorded observations. A gap in coverage can look like zero activity. The details show up to ten recent removals per selectable month. The database retains the other records. The dashboard covers ordinary Vienna apartment sales with plausible prices and floor areas. Co-op rentals, private transfers and auctions have different pricing and stay outside this comparison.

## Availability and retention

The scheduled sweep starts at 01:43, 05:43, 09:43, 13:43, 17:43 and 21:43 UTC. Recent visible listings are eligible on each run. Older and hidden ads are normally due daily. The 3-hour and 23-hour minimum intervals let an ad move earlier in the next run without skipping a whole cycle. The worker prioritizes the oldest attempts, reserves one in four slots for the backlog when both queues have work, and runs up to four hosts in parallel with serial requests on each host. It saves results every 50 checks and at the end of each host’s work. A host with more ads returns to the back of the queue after each batch, so smaller portals also get a turn. A block stops that host. Delayed jobs, blocks and the time budget can extend the observed interval. The dashboard shows check coverage and the last attempt.

Purchase discovery is separate from availability. The [hourly scan](../.github/workflows/purchase-quick.yml) checks the first page on seven sites from 05:47 through 20:47 UTC each day. The [full job](../.github/workflows/scrapeJob.yml) covers all nine sites, including Willhaben and derStandard. A reachable page cannot refresh a price. Active purchases need a price observation within seven days. Private co-op transfers use their dedicated rent and status check at 04:17 UTC.

A direct HTTP 404 or 410 or a recognized publisher removal closes an interval. Manual and scheduled checks use the response time as the detected withdrawal date. The last price timestamp guards against a newer scrape. A reservation hides the purchase while checks continue. Willhaben distinguishes [reservations and sales](https://hilfe.willhaben.at/hc/de/articles/360021495720-Wie-markiere-ich-meine-Anzeige-als-reserviert-verkauft). An ambiguous status flag, unrelated redirect, timeout or blocked request cannot establish a withdrawal.

Cleanup hides bad data. It preserves the first observation, opening ask, price history and withdrawal history. On a confirmed return the old withdrawal moves into a relisting event. Partial purchase retries carry their first discovery into the saved record before the completed retry can expire. Previously deleted records and unobserved historical dates cannot be reconstructed.

## Research behind the measures

[Statistics Austria’s district prices](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise) provide a local reference using purchase contracts and dwelling sizes. The [house price index](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/haeuserpreisindex-und-ooh-pi) tracks changes in transaction prices. Both answer different questions from an advertising feed.

[Realtor.com’s data definitions](https://www.realtor.com/research/data/) distinguish active inventory, new listings, asking prices, price reductions and days on market. Its [buyer timing analysis](https://www.realtor.com/research/best-time-to-buy-oct-2018/) illustrates why supply, discounts and pace are useful together. The dashboard calculates each measure from local observations. No US seasonal date or external market figure enters the calculation.
