# Immo-Wien organic search policy

**Serve German and English speakers from the first search.** Spend the next 90 days helping people find a Vienna co-op flat they can afford, whether they live here or are planning a move. Show monthly rent and the one-time contribution separately, then provide a free path to the original ad. Offer Immo-Wien Pro when the reader wants to hear about new matches.

Measure growth by counting **visits from search that lead to the original ad or provider page**. Report the two languages separately. The first commercial milestone is one paying subscriber who found us through search and confirms an alert helped them act. Measure purchases separately. Revisit priorities after two full 28-day periods of usable data.

## One inventory, two starting points

A local renter may search for *Genossenschaftswohnung Wien mit wenig Eigenmitteln*. Someone [moving to Austria](https://www.reddit.com/r/AskAustria/comments/1jj3fdc) may have a specific ad open and wonder whether a *Finanzierungsbeitrag* is a down payment. Both should be able to compare the same flats and verify costs with the provider.

- **Deutsch (Österreich)** — Lead with *Miete*, *Eigenmittel*, *Bezirk* and *Weitergabe*. Show what fits the two limits and which figures need checking. Use the postcode and district name together.
- **English** — Use plain English first. Keep the German words people will see in an ad beside their meanings. Explain co-op flat (*Genossenschaftswohnung*), contribution towards land or construction (*Finanzierungsbeitrag*), deposit (*Kaution*) and payment for items such as furniture (*Ablöse*). Distinguish room count from bedroom count. Link to the [City of Vienna’s English housing guide](https://www.wien.gv.at/en/housing/flat-types) and ask readers to verify eligibility and documents with the provider. A matching budget says nothing about eligibility.

Give the [German](https://immo-wien.xyz/de/genossenschaftswohnungen) and [English](https://immo-wien.xyz/coop/vienna) directories the same inventory, filters, source links and publication rules. Use the visitor’s chosen language even if they are abroad. Never guess nationality, residency or eligibility from language, location or search terms.

## First useful answer

On 20 December 2026 at 09:44 Vienna time, the directory showed 56 ads. Only 37 disclosed a contribution. Applying two illustrative limits to the displayed amounts gave this answer.

> **Was finde ich in Wien mit 900 € Miete und 10.000 € Eigenmitteln?**
>
> 23 Inserate nennen eine Monatsmiete bis 900 €. Bei 4 davon liegt auch der Finanzierungsbeitrag im Budget. Bei 15 liegt er über 10.000 €. Bei 4 fehlt die Angabe.
>
> **Can I rent a Vienna co-op for €900 a month with €10,000 upfront?**
>
> 23 ads list rent of €900 or less. Four also fit your contribution limit, 15 exceed it and four leave it out. Ask separately about a deposit or furniture payment.

Recalculate from the directory when the page loads and when filters change. Count ads (*Inserate*) because several ads can describe one flat. This snapshot measures our coverage. Availability and demand for these particular limits are unknown.

1. **Keep the chosen language.** Both homepages link to the matching directory and guide. The separate [homepage form](../dashboard/components/ApartmentSearch.tsx) still leads to the English builder search. Next, offer the matching city or district directory from the form while preserving access to provider-only results. Offer exact caps for rent and contribution. Preserve both ends of any existing rent range or explicitly replace that control with a maximum. A €750–999 band must never silently become “up to €999”. Label the English detail step until the critical cost and source information is available in German.
2. **Explain which constraint matters.** Apply district, rooms and rent first. The [directory filters](../dashboard/app/_rentals/RentalResults.tsx) count matches, higher contributions and ads without an exact amount in both languages when a cap is set. Label estimates and ranges. Never treat them as exact amounts, even when a range starts at zero. Next, let readers inspect each group. In the same sample, asking for at least two rooms left two matches. Holding the rooms and contribution fixed, €950 rent would have added one. Show the difference before changing a limit. Leave the choice to the visitor.
3. **Make the next action useful even at zero.** Link to the provider or original ad. For a missing amount, offer a copyable question such as *Wie hoch ist der Finanzierungsbeitrag für diese Wohnung? Fallen zusätzlich eine Kaution oder eine Ablöse an?* Explain it in English alongside the German text. *How much is the upfront contribution? Is there also a deposit or a payment for furniture?* Show an explicitly labelled alternative or a way to reset one filter. Then offer an alert for those criteria with the price and channel visible. Keep user-entered limits out of public links.

### Why start here

[GEWOSearch](https://gewosearch.at/) already offers contribution filters and alerts. [wohnfix](https://wohnfix.at/genossenschaftswohnung-wien) reports how often contributions are disclosed and what they typically cost. [Vienna renters](https://www.reddit.com/r/wien/comments/1ektcu2/) describe the work of checking offers and sorting out one-off charges. Test whether explaining **why offers dropped out and which single change would bring one back** helps a renter decide whom to contact. The same two limits translate directly into a recurring alert.

## Which page answers which question

Use one durable destination per task and language. These queries are hypotheses. Check the actual results and Search Console in each language. English queries often contain German housing terms. Keep mixed-language queries visible.

| German entry | English entry | What earns the visit |
| --- | --- | --- |
| *Wohnung in Wien suchen* → `/de` | *Apartments in Vienna* → `/` | Choose buy or co-op. Explain coverage and show a real cost comparison. Label the combined inventory or split it by type. |
| *Genossenschaftswohnungen Wien mit wenig Eigenmitteln* → `/de/genossenschaftswohnungen` | *Vienna co-op flats with low upfront costs* → `/coop/vienna` | Compare providers and private transfers using two limits. Explain missing amounts and link to districts and the €0 guide. |
| *Genossenschaftswohnung 1220 Wien* → `/de/genossenschaftswohnungen/1220-wien` | *Co-op flats in Donaustadt* → `/coop/vienna/1220` | Show the same current offers, contributions and alternatives. One URL covers the postcode and district name in each language. |
| *Genossenschaftswohnung Wien ohne Eigenmittel* → `/de/genossenschaftswohnungen/ohne-eigenmittel` | *Vienna co-op with no upfront contribution* → `/coop/vienna/no-upfront-contribution` | Count only explicit €0. Explain remaining costs and separate low positive alternatives even if nothing qualifies. |
| *Finanzierungsbeitrag oder Ablöse bei Weitergabe?* | *Is Finanzierungsbeitrag a deposit? Can I apply from abroad?* | Start with sections in each directory. Compare one provider ad with one private transfer and show whom to ask in German. Link to the relevant official guidance. |
| *Preissenkungen Eigentumswohnungen Wien* → `/de/preissenkungen` | *Vienna apartments price cut* → `/price-cuts` | Compare the previous and current asking price of homes cut in the past 14 days. Explain what the [selection rules](../dashboard/lib/price-cuts.ts) leave out. Link to each home. |
| *Wohnungsalarm Wien* → `/de#access` | *Vienna co-op alerts* → `/#access` | Show a sample alert, missing-cost behaviour, price, checkout or waitlist status, and what remains free. |

Keep `/coop` for housing providers and `/coop/private` for private transfers. Both are English tools with different inventory from the combined directory. Keep Pro setup on `/mcp`. Avoid promising [municipal Direktvergabe](https://www.wienerwohnen.at/ich-moechte/wohnung-tauschen-oder-weitergeben/wohnung-weitergeben/direktvergabe.html) through a co-op search. Skip separate pages for nationalities, countries of origin and synonyms such as *expats* or *foreigners*.

### How to choose the next page

The [homepages](../dashboard/app/Landing.tsx) currently lead with a general apartment search while their titles promise co-ops. Test *Eigentums- und Genossenschaftswohnungen in Wien* and *Apartments for sale and co-op flats in Vienna* on the homepages. Keep the directories focused on comparing rent and contributions by district. Check which queries each earns before changing the titles again.

Answer a recurring question on the closest page first. Give it a URL when queries or separate conversations show a distinct task, the current search results leave something important unresolved, and we can maintain a better answer. Record the evidence, unique data or tool, target action, incoming links, owner and review date. Keep synonyms, budgets, room counts and arbitrary combinations in the interface.

For *Eigentumswohnung 1220 Wien Preis pro m²* and *asking price per m² in Donaustadt*, improve `/dashboard` first. Protect private [Market](market-history.md) access. Public [district averages and size bands already exist](https://estateolytics.at/plz/1220/). Test whether a buyer can compare a particular asking price with similar-sized alternatives and inspect which offers qualified. Reuse the [benchmark method](../dashboard/lib/mcp/market.ts) as a starting point. For 70 m², a ±15% window spans 59.5–80.5 m². Disclose tenure, condition and location differences. A price gap alone cannot establish value. Distinguish advertised prices, removed ads and [registered transactions](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise/).

## What belongs in search

The following are release criteria. The live site still has gaps listed below. Keep all useful search and sharing features available regardless of indexing.

| Page or state | Indexing and links |
| --- | --- |
| Public directory, guide, product or comparison | Return 200, allow crawling, use a clean self-canonical URL and include it in the sitemap. A guide can stay when supply is zero if it still answers the question. |
| District in either language | Keep the existing [three eligible offers](../dashboard/lib/coop-directory.ts) threshold. Below it, keep a useful 200 page with alternatives for saved links, set `noindex, follow` and omit both URLs from the sitemap, promoted district lists and language annotations. Restore them together on recovery. Unknown slugs return 404. |
| Individual ad | Index a representative current URL only when it adds a useful check such as an itemised cost comparison, independently derived location context or relevant alternatives. Show the source and uncertainty. Keep weak, stale or duplicate records out of the sitemap. Review a sample by source before any bulk change. |
| Duplicate, expired or unavailable | Redirect permanently to a proven equivalent replacement only. Use `noindex` for a useful retained record that no longer qualifies. Return 404 or 410 for a permanently gone ad with no equivalent, with links to current alternatives. Handle temporary feed failure separately, using a labelled recent snapshot or a temporary 503. Never announce zero supply on a failed check. |
| Filters, sort, campaigns, map position, personal searches | Link publicly to stable pages. Canonicalize equivalent variants to the clean URL. Keep materially different ad hoc results out of the index and sitemap. Avoid crawlable permutations. Preserve bookmarks and Back behaviour. |
| Account, billing, member tools, admin, private Market and shortlist | Require access checks for private data. Exclude from the sitemap and use `noindex` on accessible entry screens. Keep the [local shortlist pilot](shortlist-local.md) out of public promises. Keep APIs outside discovery. |

Use the same inventory for HTML, metadata, internal links and the [rental](../dashboard/app/sitemap-rentals.xml/route.ts) and [purchase](../dashboard/app/sitemap-purchases.xml/route.ts) sitemaps.

- **[Co-ops](../dashboard/lib/indexable-listings.ts)** require an observation or positive availability check within seven days. Use the monthly rent field for transfers and group alternate links by provider ID or source URL. A missing photo alone does not disqualify a rental. The German directory tests a €900 monthly rent and €10,000 contribution on the same rows as the filters. Count missing contributions separately and never infer funding type from this amount.
- **Purchases** qualify only through the [14-day price cut report](../dashboard/lib/price-cuts.ts). It checks recency, photos, sale terms, duplicates and price history. The sitemap and [detail metadata](../dashboard/app/dashboard/listings/%5Bid%5D/page.tsx) use the same representative. The detail also checks the current terms and reduction against the cached report. Keep all other sale ads out of the index. The analysis shows asking prices and the recorded date of the change. It cannot establish a transaction price.

If the price cut report fails to load, the purchase sitemap returns 503. A current listing remains readable with `noindex` and no canonical URL until its price cut can be verified again.

Google documents how [filter combinations grow](https://developers.google.com/crawling/docs/faceted-navigation), when to [consolidate duplicates](https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls) and how to [handle removed pages](https://developers.google.com/search/docs/crawling-indexing/troubleshoot-crawling-errors). A page must remain crawlable for a crawler to see [`noindex`](https://developers.google.com/search/docs/crawling-indexing/block-indexing).

### Publication checklist

- [ ] A signed-out visitor on a phone can read the answer, date or observation period, scope and sample size, use the free comparison and reach the original source. Show what is missing. Explain how to report a correction. Give time-sensitive guidance a named reviewer and review date.
- [ ] Keep rent, Finanzierungsbeitrag, Kaution, membership share and Ablöse separate. Label estimates and exclude them from confirmed matches. Avoid inferring total move-in cost, entitlement, approval or immediate availability. Link to [AK Wien](https://wien.arbeiterkammer.at/beratung/wohnen/miete/wohnformen/Genossenschaftswohnungen.html) for definitions and to the relevant provider for terms. Attribute source facts and only reuse material we have rights to publish. Exclude personal contact details, private corrections and copied ad prose from generated content.
- [ ] The [initial HTML](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) includes a specific title, description, one descriptive H1, the answer, useful rows and normal links. Link from the relevant hub, another related page and back from details. Open the map on demand. Check mobile layout and performance after changes.
- [ ] Use `https://immo-wien.xyz` consistently. Match the document language, body and snippet. The German pages currently set `de-AT` on the main content while the document declares English. Rental details use German metadata over English controls. Align both. For each indexable pair, [link both ways](https://developers.google.com/search/docs/specialty/international/localized-versions) with `hreflang="de-AT"`, `en` and `x-default` pointing to the English fallback. Give each language its own canonical. Include a visible switch to the same district or guide. Avoid automatic redirects, filter values in shared links and language annotations for unequal pages. Keep one detail URL per ad.
- [ ] Keep [structured data](https://developers.google.com/search/docs/appearance/structured-data/sd-policies) consistent with visible facts. Check the existing breadcrumbs, item counts and Pro offer against the default view, including zero and waitlist states. Update dates only when the underlying facts change.
- [ ] Check HTTP status, rendered content, canonical, robots and sitemap together. Test missing and €0 contributions, duplicates, withdrawals, district counts moving between two and three, invalid slugs, privacy and English/German continuity. Extend [rental tests](../dashboard/tests/german-coops.spec.ts), [purchase tests](../dashboard/tests/purchase-quality.spec.ts), [marketing tests](../dashboard/tests/marketing.spec.ts) and [analytics tests](../dashboard/tests/web-analytics.spec.ts) as applicable.

### Production baseline before the English directory, 20 December 2026

The [sitemap](https://immo-wien.xyz/sitemap.xml) contained **20,010 distinct URLs**. Of these, 19,994 were listing details, including all 56 directory ads. The remaining 16 were ten fixed routes and six rental districts. All 16 plus two rental and three purchase details returned 200 with a self-canonical and no robots meta exclusion. The 1010 page correctly had `noindex`, and an invalid district and nested filter returned 404. This checks discovery signals only. Google’s actual indexing, chosen canonicals and search demand remain unverified.

Three routes need attention. Check the rendered pages and existing traffic before changing indexing. Separate the [sitemap allowlist](../dashboard/lib/site.ts) from [analytics coverage](../dashboard/components/WebAnalytics.tsx) so a change in discovery preserves measurement.

- [Listings](https://immo-wien.xyz/dashboard) had a heading with no listing links before JavaScript. Render a first set of current homes and a crawlable path to more results on the server.
- [Map](https://immo-wien.xyz/dashboard/map) showed a loading message. Give it a public district summary and a list alternative, or keep it as a tool outside search.
- [Alerts](https://immo-wien.xyz/alerts) checked membership. Keep the public explanation on the landing pages and reserve the management route for users unless it offers a useful signed-out experience of its own.

The [static sitemap index](../dashboard/app/sitemap.xml/route.ts) points to three files. Check each file's status and URL count separately. The public pages file needs no database. The rentals file includes eligible districts in both languages. The purchase file includes the dashboard and representatives from the 14-day price cut report. Both inventory files refresh on demand after five minutes. Investigate `[sitemap]` errors in Vercel if a file stops refreshing.

### Query baseline, 23 December 2026

First-page Google results for Austria, read through a search API without a personal profile. Positions move between checks. Repeat the same queries after a change has been live for two weeks.

| Query | Our result |
| --- | --- |
| *Vienna co-op email telegram alerts new listings private transfers* | About 3, homepage with its earlier co-op title |
| *private co-op transfers Vienna outgoing tenants* | About 7, homepage with its earlier co-op title |
| *Vienna co-op apartments compare rent upfront costs*, *co-op apartment Vienna rent English* | Not on the first page |
| *Genossenschaftswohnung 1210 Wien*, *1220 Wien*, *ohne Eigenmittel*, *wenig Eigenmittel*, *Weitergabe Wien privat* | Not on the first page |
| *Preissenkungen Eigentumswohnungen Wien*, *Vienna apartment price reductions* | Not on the first page |

Keep co-op flats in the English homepage title until `/coop/vienna` or `/alerts` ranks for these queries itself. German district queries go to sites with more ads. On this date we listed 11 in 1210, while mygewo.at showed 36.

## How to earn repeat visits and links

Publish a dated, reproducible example in both directories. A housing adviser should be able to link to it every month. Show the rent cap, how many ads met it, how many also fit the contribution cap, how many omitted that figure and the link to check today’s offers. State which providers and transfer sources are covered. Keep the URL stable. Add trends only after storing comparable snapshots with coverage gaps flagged.

**Next experiment for Pro** — *Wie oft gab es in den letzten vier Wochen ein passendes Angebot?* / *How often would a matching flat have appeared in the past four weeks?* Once 28 complete days of observations exist, show how many newly seen offers met both limits at first observation and on how many days. Count each offer once across daily snapshots. Separate providers and transfers, show missing amounts separately and suppress the estimate during coverage gaps. Never reconstruct this from today’s survivors or promise future alerts. If matches were rare, offer a free way to broaden the search before suggesting payment.

Offer the German example to local housing advisers and district newsletters. Offer the English version with an annotated German ad to university international offices, relocation teams and newcomer newsletters. Answer questions in communities that permit it, identify the affiliation and give the answer in the post. Use one generic campaign tag per external placement. Keep what produces useful visits or editorial citations. Skip paid ranking links, badge swaps and bulk directory submissions. [Google’s spam policies](https://developers.google.com/search/docs/essentials/spam-policies) also cover mass-produced pages with little additional value.

Make the same public facts easy for assistants to cite. Keep the date, cost definitions, sample and source links in HTML. Maintain a clear public [MCP guide](https://immo-wien.xyz/mcp) and keep credentials and private results out of discovery files. [OpenAI separates search access from training controls](https://developers.openai.com/api/docs/bots). [Google ignores `llms.txt` for Search](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide). Only test extra formats if a specific client needs them. Track assistant referrals and successful MCP use separately.

## How to decide what grows

| Signal | Measure | Decision |
| --- | --- | --- |
| Discovery | In [Search Console](https://search.google.com/search-console), check sitemap processing, indexed examples and [queries by page](https://support.google.com/webmasters/answer/17010961). Separate non-brand queries from brand and ambiguous *immo wien* searches. Split by landing language, then by Austria versus other countries. Sample German, English and mixed queries separately. | No impressions? Check indexability, selected canonical and links first. For impressions without clicks, compare the promise and result format against the actual query. |
| Reader outcome | In [Search conversions](https://immo-wien.xyz/admin/demand), select **Organic search**, then language and period. Compare the number of visits with an original ad or provider click against all observed visits to that landing page. | Clicks without provider visits? Check supply, broken links, language changes and whether filters silently exclude offers. An outbound click indicates intent. It cannot confirm contact or a tenancy. |
| Revenue and retention | Compare new waitlist entries, checkout starts and first payments for the same landing pages. Use [offer performance](mcp-launch.md#measuring-the-19-offer) to diagnose the step before checkout. Check current paid seats and cancellations separately. | Useful searches without paid interest justify testing the alert example. Payments without useful alerts call for better coverage and onboarding. |

### Which searches convert

1. Pick **Google** and **Last 28 complete days**. Start with landing pages that produced payments or provider clicks, and keep the visit counts beside the rates. Check **Previous 28 days** for repeatability. Wait a day for late payment confirmations.
2. [Connect Search Console](mcp-launch.md#google-search-queries) in the private report, then choose **View Google queries** on a landing page. Check clicks, impressions, click-through rate and average position. The language filter describes the page, so an English page can receive German queries. Google reports in Pacific time and visits use Vienna time. For example, investigate the German Donaustadt page and its English counterpart separately. Compare the mix of district names, postcodes and contribution questions. Google [omits some queries](https://support.google.com/webmasters/answer/17011364). A page can convert while its highest-volume query produces no customers. Never assign a payment to an individual keyword or join queries to customer records.
3. Diagnose different results by language. If many visits reach the €0 guide but few open an ad, check whether any qualifying homes were available before changing the copy. Look for useful clicks as well as sales. Record low supply and dates when tracking was unavailable. The report starts at release. Earlier dates have no measurement.

The [visit rules](mcp-launch.md#search-conversions) separate organic search, tagged campaigns, AI assistants, other referrals and unknown sources. The older offer and campaign tables still group untagged traffic under `direct`. Do not add these tables together. Zero results, missing costs, saves and retention need separate evidence.

## First 90 days

1. **Days 1–14, engineering.** Check [search setup](mcp-launch.md#search-visibility) and inspect both languages of the directory, one eligible district and the €0 guide, plus one rental and one sale in Search Console. Record a baseline for each language. Improve the homepage form handoff, verify provider click counts and guard against empty sitemap categories. Check whether first-observed rents and contributions are preserved before starting the 28-day experiment.
2. **Days 15–30, product.** Watch German and English speakers, including someone planning a move, use the same search. Can each identify a match, spot a missing contribution and open the right source unaided? Can a newcomer explain what to check before applying? Publish one worked example in each language and test one relevant placement per audience where permitted.
3. **Days 31–60, weekly review.** Spend an hour checking the previous week’s supply, search queries, broken source reports and recurring questions. Review each language even when the other brings more traffic. Improve one answer at a time. Log the date, URL, change, expected action and any feed outages. Sample a builder, a transfer and a purchase against their sources.
4. **Days 61–90, decide.** Compare two complete 28-day windows after measurement starts. Report counts alongside rates by language and note inventory changes. If English visitors reach a listing but rarely open its source, check language and eligibility guidance before commissioning more pages. Expand a topic when its pages earn non-brand search clicks and visits to providers across both periods. If visits are sparse, keep testing the existing page and interviewing searchers. If two pages in the same language serve the same query and task, combine their strongest material and redirect the redundant one. Pause expansion if costs or availability are unreliable.
