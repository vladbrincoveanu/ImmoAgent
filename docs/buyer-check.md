# Vienna apartment buyer check

[Check an apartment](https://immo-wien.xyz/buyer-check) or open **Check costs and documents** in a purchase listing. All calculations are free. The human review is an interest test at €99 per flat. Nobody buys anything through this page or through a tool call.

## Connect an assistant

Add `https://immo-wien.xyz/api/mcp/buyer` as a remote MCP server with no sign-in. Follow the [Claude connector guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) or [ChatGPT custom MCP guide](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) for eligible plans and workspace permissions. Pro users can use the same tools with their existing key. The public endpoint ignores credentials and excludes restricted sources.

The [buyer trial](mcp-launch.md#free-buyer-trial) includes 20 data queries per network address across the browser trial and both free MCP URLs. Searches, pages, individual listing lookups, district comparisons, benchmarks, price cuts and market reports use one query each. Check `trial.remaining` before the next request. Connecting and using the two manual calculators stay free. After 20 queries, [subscribe to Pro](https://immo-wien.xyz/mcp#access) and connect to `https://immo-wien.xyz/api/mcp` with your Pro key to continue. Calls and retries never start checkout.

Try asking your assistant to do the following.

> Find three-room apartments in 1220 under €300,000 including compulsory parking. Assume 80% financing with an 11% allowance for upfront charges. Show the headline and package separately. Flag tenancies, missing handover evidence and prices you cannot reconcile.

* `search_listings` returns the latest eligible ad for each grouped listing. Homes with any disclosed tenancy and disclosed leased land are excluded by default. Homes where full-time residence is prohibited never appear. To inspect these ads set `include_indefinitely_rented` and/or `include_leasehold` explicitly. A silent or incomplete ad never proves vacancy.
* A price cap applies before fees and includes detected mandatory parking. Headline-only results can still omit costs. The automatic screen recognizes a limited set of German expressions in the title and description. It can miss text, investor terms, multi-unit pricing or an old description. Unresolved packages have no loan estimate and cannot pass a cap. Always check the publisher's price breakdown. Never infer a bargain from an asking-price comparison.
* Use a `listing_id` for up to 20 recorded asks on that ad. A missing date, price or previous observation is unknown. A removal does not prove a sale. The website can watch five ads per tab, refreshing the stored terms every five minutes while the buyer page is visible. This does not trigger a new scrape.
* For `screen_purchase`, transcribe the source, section, date, headline and extra items in whole euros. Use `required_extra` only for an additional mandatory amount. Keep included and optional items separate. A conflicting total, unclear item, duplicate label or missing required price blocks the calculation.
* For `compare_monthly_charges`, give two anonymous flat codes, accounting months, gross totals in cents and document/page references. Set `same_inclusions` only after checking VAT, parking, heat, loans and reserve coverage. A building fund balance, operating-cost component or special payment cannot stand in for the monthly bill.

The checks compare supplied figures. They cannot authenticate papers, inspect a property, value it or establish legal rights. Never upload original documents, names, private links or account numbers. The browser computes locally. Assistant providers may retain tool inputs.

## Run the €99 test

1. Open **Admin → Demand → Pre-offer review enquiries**. Verify the opt-in buyer viewed a specific resale apartment in Vienna, intends to live there, has an exposé and a cost statement or building record, and may make an offer in the next two weeks. Log the number screened and why anyone was ineligible. A signup records interest only.
2. Before accepting files or money, confirm the business setup, service scope, permitted sources, privacy process, redaction, retention and secure handoff. No uploads, transaction feed, payment or automated outreach are enabled here.
3. With permission, compare five redacted cases against the buyer's usual process. Aim for three material improvements confirmed by the buyer and zero unsupported claims. If papers are missing, provide the free request first.
4. When ready, offer the review to ten consecutive eligible households. Confirm coverage before charging. Resolve duplicate listings to the same household and flat. One €99 payment covers that unit, questions and one agent-reply check for 30 days across devices and assistants. Resolve uncertain identity manually. Refund failed delivery.
5. Produce one page with the unit code and period, itemised price and fees, monthly bill including VAT and exclusions, reserve balance and contribution separately, approved works, extraordinary amounts due and dates. Cite the document and page for each figure. Show conflicts and the exact missing evidence. Distinguish proposed work from approved payments.
6. Count only paid, delivered and unrefunded reviews after follow-up. Aim for three of ten, zero material errors and median total review time at most 30 minutes. Stop at zero. At one or two, change one assumption for the next group. Leave the €29 automated product and metered API for separate tests.
