# ImmoAgent audit, 18 December 2026

**What this repo does**

ImmoAgent collects Vienna flats, checks and scores the ads, and stores them in MongoDB. Its dashboard and MCP service let buyers search those records. Separate jobs deliver reports, co-op alerts and outreach.

This review assumes one purchase job at a time, hundreds of ads per run, a separate daily withdrawal check, and concurrent searches and deliveries. File and line references describe the original code at `6937799`. “Fixed” refers to the changes in this branch.

## Must fix

1. **One blocked site kept the reports from running. Fixed.** `Project/Application/main.py:802–820`, `.github/workflows/scrapeJob.yml:44–66`
   - **Role** — The job checks each site's stored ads before starting the Top 5 reports.
   - **Problem** — In [run 50282419412](https://github.com/vladbrincoveanu/ImmoAgent/actions/runs/50282419412), derStandard returned HTTP 403 while Willhaben and Dibeo delivered ads. The whole job failed. The recovery guard then repeated expensive work.
   - **Fix** — The full job names derStandard as its only exception. It warns if derStandard explicitly blocks access, returns no eligible ads and at least two other sites pass. Missing writes, empty search pages, parser errors and any other site outage still fail. The hourly job requires all seven sites. Manual checks stay strict by default.
   - **Consequence** — Without this exception, one publisher can stop reports across Vienna. With it, read the warning before treating coverage as complete.

2. **Atlas connections accepted invalid certificates. Fixed.** `Project/Integration/mongodb_handler.py:239–261`
   - **Role** — The MongoDB client checks the database server's identity.
   - **Problem** — For a host containing `mongodb.net`, the code disabled certificate checks both in the connection string and in client options.
   - **Fix** — Keep [PyMongo’s certificate verification defaults](https://www.mongodb.com/docs/languages/python/pymongo-driver/current/security/tls/) and pass the supplied URI unchanged. A regression test checks both arguments.
   - **Consequence** — Without verification, a client could accept an impostor. A private certificate authority needs a trusted root on the runner.

3. **The same ad could be written before and after scoring. Fixed.** `Project/Application/scraping/willhaben_scraper.py:1810`, `immo_kurier_scraper.py:1270`, `derstandard_scraper.py:1972`, `Project/Application/main.py:633–653`
   - **Role** — The writer preserves price changes, withdrawals, source and delivery history.
   - **Problem** — Each search loop called its own insert path before the final writer ran. An interruption could leave an unscored row that qualifies for the next day's cache.
   - **Fix** — Return observations from the scrapers. Validate and score them centrally, and reuse the database handler's collection. Let storage errors fail the run.
   - **Consequence** — Two writers can disagree about history, freshness and scores. The new path keeps incomplete ads in the separate retry collection.

4. **Scraping ran integration probes with side effects. Fixed.** `Project/Application/main.py:180–264`
   - **Role** — Startup checked the database, a model and Telegram before fetching ads.
   - **Problem** — It wrote a dummy listing and deleted by a shared marker. It also checked chat connections even when delivery was off.
   - **Fix** — Use the existing MongoDB ping and the actual write checks. The purchase steps receive only the database secret. The report job retains its delivery credentials.
   - **Consequence** — A stopped or overlapping probe could leave a row or delete another probe's row. Frequent polling would repeat that risk.

## Should fix

5. **Discovery repeated work for every ad. Fixed.** `Project/Integration/mongodb_handler.py:869`, `Project/Application/scraping/purchase_scan.py:10–25`
   - **Role** — Complete, active ads get a 24-hour break between detail checks.
   - **Problem** — A page of 25 known URLs needed up to 25 database lookups. The same code was repeated across three scrapers.
   - **Fix** — Read the required fields in one indexed lookup per page. Share the criteria, pacing, cooldown and retry rules. Back off after a block or repeated connection failures. The daily sweep also stops visiting a blocked host.
   - **Consequence** — More publishers would multiply database trips and repeated requests for pages already checked.

6. **The quick command and instructions disagreed. Fixed.** `Project/Application/main.py:823–1017,1188`, `README.md:136–138`
   - **Role** — Operators choose sources and scan depth on the command line.
   - **Problem** — The outer argument parser rejected documented options before the internal argument checks could use them.
   - **Fix** — Parse once. Give the quick path one page per publisher and omit backlog, cleanup, images and reports. Keep deep runs separate so the guard can detect a missed full refresh.
   - **Consequence** — Without a bounded path, frequent discovery pays the cost of the full job.

7. **Buyers could lose their preferred publisher's copy. Fixed.** `dashboard/lib/purchase-quality.ts:66`, `dashboard/app/api/listings/top/route.ts:85–121`
   - **Role** — The dashboard groups exact reposts before counting results.
   - **Problem** — When a second site publishes a newer copy, grouping first hides the older source. A source filter applied afterwards cannot recover it.
   - **Fix** — Match selected publishers first on the list, map and insights. Keep the district price comparison across all sites. Preserve the selection in saved and shared searches.
   - **Consequence** — Applying the filter after grouping or paging would omit valid results and give misleading counts.

8. **Missing fields triggered fallback ratings. Fixed.** `Project/Application/rating_calculator.py:76,244`
   - **Role** — Ratings describe the property's condition and floor.
   - **Problem** — Observed inputs included a missing condition and a floor written as `2. Stock`. Text operations and integer conversion raised exceptions.
   - **Fix** — Handle missing text and parse numbered floors. Keep the existing default for an undisclosed floor.
   - **Consequence** — Published values would be lost and repeated exceptions would fill the logs.

9. **Daily revalidation can outgrow its time budget. Open.** `Project/Application/cleanup.py:338–401`, `Project/Integration/mongodb_handler.py:606–614`
   - **Role** — The withdrawal job checks every active ad, including older ones.
   - **Problem** — At 36,001 URLs the half-second waits alone consume the five-hour timeout, before network time. The query also loads the entire list into memory.
   - **Fix** — Track count and elapsed time. If a day approaches the budget, page by ID and save the last completed page so the next run can resume.
   - **Consequence** — A timed-out job starting at the same place can repeatedly miss the last ads. No production inventory count was assumed.

10. **Manual image maintenance uses a different database target. Open.** `Project/Application/main.py:266–278,336`
    - **Role** — This optional command copies remote photos into MinIO.
    - **Problem** — It defaults to localhost and imports lowercase `integration`. The package on case-sensitive runners is `Integration`.
    - **Fix** — Scheduled scans use the ad's photo URL and skip this optional step. Before enabling manual mirroring, use the configured handler, correct the import and verify against a test bucket.
    - **Consequence** — Manual mirroring can fail or look at the wrong database. The live dashboard test used publisher images.

## Nice to have

11. **Two launchers give different results. Open.** `main.py:29–45`, `Project/run.py:11`
    - **Role** — The repository root and the Project folder each contain a launcher.
    - **Problem** — The root launcher passes `max_listings` to methods taking a search URL and `max_pages`.
    - **Fix** — Route the legacy launcher to the supported entry point after checking external callers. Use `python Project/run.py` today.
    - **Consequence** — Starting the root script can fail before the first search.

12. **Unused scraper helpers obscured the active code. Fixed.** `Project/Application/scraping/willhaben_scraper.py:1657`, `derstandard_scraper.py:1615`
    - **Role** — These helpers estimated travel times or mortgage payments independently of the current scoring path.
    - **Problem** — A repository-wide reference check found no callers. Dibeo also parsed scripts on each detail page and discarded the result.
    - **Fix** — Remove unused code, unused service initialization and the discarded parse. Keep the dedicated scoring and travel logic.
    - **Consequence** — A maintainer can change the wrong calculation and see no difference.

## Evidence and frequency

The last 24 main-branch purchase runs sampled through 11:06 UTC on 18 December all ended in failure. Four were scheduled and 20 were dispatched. Their median elapsed time was 22 minutes 29 seconds. The shortest took 9 minutes 29 seconds and the longest 45 minutes 59 seconds. The latest run established the block in finding 1. The other failures were counted by conclusion, without attributing them all to one cause.

Live HTTP checks used a separate local MongoDB instance, with no production writes or messages. The first page of seven sites yielded 135 new records in 37 seconds. An immediate repeat took 25 seconds and added 21 records. A subsequent two-page pass added 168 in 60 seconds. These figures exclude runner startup and dependency installation. Promoted ads rotate, so newly discovered ads can already have been on the market for some time.

The cumulative local sample held 408 source records. Grouping exact reposts left 386 results. Four lacked usable photo URLs, leaving **382 distinct listings with photos** before buyer preferences. The map limits results per request. Each of the seven individual site filters returned matching ads and photos in Chromium. A purchase ad needs a verified detail page, price and area to qualify. A map pin supplied by a publisher may be approximate.

The final hourly command, with all seven sites required, took 39 seconds against an empty local database. It stored 134 validated source records with financing estimates and profile scores. Of those, 132 had photo URLs and 86 had verified heating-demand classes. Grouping exact reposts produced 121 results before the photo requirement. The list and map agreed for all seven sites. Each returned 119 distinct ads with photos, or 115 with the default exclusions for leased land and indefinite tenancies.

A repeat with the cache in place took 24 seconds and stored 35 more records. Both views then showed 148 homes by default, or 153 with both exclusions off. One newly seen ad was over the configured €20,000 per square metre limit and stayed out of inventory.

Start with the [hourly schedule](../.github/workflows/purchase-quick.yml) for the seven verified sites. Keep the [full schedule](../.github/workflows/scrapeJob.yml) for older pages and reports. The hourly path skips cached details and unpriced newspaper cards. A run can still encounter new ads on every page. Review HTTP 403 and 429 responses, time per run and the number of new distinct homes before increasing any site's frequency. The measured runtime establishes capacity on this machine. It does not establish a publisher's permitted request rate.

Willhaben was checked through existing run evidence and fixtures. derStandard returned a challenge. Immowelt exposed search results but challenged detail requests. ImmoScout24 and Immobilien.net did not provide verifiable access in this environment. No challenges were bypassed. A publisher feed or approved access is the next step for those sites.

**Verdict** — Seven websites delivered verified ads locally. Watch the first hosted runs for access blocks and track how long the withdrawal job takes.

**Lean** — The purchase scraper directory shrank by 599 lines including the six new publishers. No runtime dependencies were added.

**Not checked** — The review followed the main purchase, database, dashboard, scheduling and notification paths. It sampled access checks, billing webhooks, co-op delivery and outreach. It did not inspect every legacy script, generated data file, marketing page or dependency. No live Atlas, payment, Telegram, SMTP or MinIO operation was performed. No claim is made about every Vienna portal or continuous availability.
