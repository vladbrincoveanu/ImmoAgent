# Which links bring Vienna home seekers to an original ad?

Use [Demand](https://immo-wien.xyz/admin/demand) for the site's own estimates. Select **Campaigns**, then **Last 7 complete days** or **Previous 7 complete days**. Compare visits, visits with a provider click and their ratio. Multiple clicks in the same visit count once. The first landing gets the credit, even when the visitor switches languages or opens another listing. The **Campaign links** table starts when this change is deployed. Older visits remain in the page totals.

Use separate links for each post, language and round. Example pairs for the first German round follow.

| Question | Link |
|---|---|
| Which sellers reduced their asking price? | `/de/preissenkungen?district=1100&utm_source=x_kauf_01` |
| How much does a co-op need upfront? | `/de/genossenschaftswohnungen?utm_source=x_miete_01` |
| What does a tenant handover cost? | `/coop/private?utm_source=ig_transfer_01` (English) |

Use a different round number next week. Keep the language and format comparable. A profile link shared by several videos can only measure visits to the shared link. Never put personal information into a tag. **Audience** describes the landing page. The directory can include both co-op and transfer ads.

## Optional PostHog EU setup

1. Use a dedicated [PostHog EU](https://eu.posthog.com/) project. Set the project timezone to Europe/Vienna. The [free plan](https://posthog.com/pricing) includes one million product analytics events per month and one year of retention. Leave billing without a payment method for a hard free-tier stop. Check actual event volume in Billing.
2. After owner approval, set `POSTHOG_PROJECT_TOKEN` to the EU project token beginning with `phc_` in Vercel **Production** and deploy. This goes on the server. Never use a personal API key. Production needs the variable at both build and runtime. To disable, remove it and redeploy. Previews and local builds stay off.
3. Use a fresh non-admin browser. With no choice or after **Decline**, check that no new Immo-Wien events arrive. Allow optional analytics, follow a tagged link in a new visit, open a listing and click its provider twice. Check for one start, public page views and one provider click in PostHog. Withdraw at [Privacy](https://immo-wien.xyz/legal#analytics) and confirm that subsequent pages send nothing. Do Not Track and Global Privacy Control take precedence.

The site stores the permission choice for 180 days. A [server-side batch](https://posthog.com/docs/api/capture) uses a new random ID per consenting visit, without person profiles, replay, autocapture or browser calls to PostHog. We never forward browser IPs, browser headers, raw URLs, query strings, listing IDs, contact details or checkout identifiers. The first-party visit expires at Vienna midnight or after 30 minutes idle. Sharing an address and browser type can merge visits.

PostHog starts at the first qualifying page after permission. If someone opts in on a later page, their original campaign can appear as `unknown`. Each outcome counts once per visit. If the first provider click happened before permission, later clicks in the same visit do not generate a PostHog event. Delivery is best effort. Use Demand for the original campaign, first-party click totals and verified first payments.

## Build the Immo-Wien dashboard

Save these [insights to one dashboard](https://posthog.com/docs/product-analytics/dashboards). Use **event totals** for counts. Distinct IDs here represent estimated visits. They cannot measure returning people.

| Insight | Events and breakdown |
|---|---|
| Acquisition | Daily `visit_started` by `channel`, then `placement`. Compare complete weeks. |
| Original ad visits | [Funnel](https://posthog.com/docs/product-analytics/funnels) from `visit_started` to `provider_clicked`, ordered within one day, by `audience` or `landing_page`. |
| Listing discovery | `page_viewed` by `page`. Filter to the grouped sale, rental or transfer detail path to see which listing types get opened. |
| Pro interest | Separate funnels from `visit_started` to `waitlist_joined` and to `checkout_started`, by `landing_language`. Neither is a payment. |

Only approved tag shapes are sent as `placement`. Use a network prefix (`x`, `ig`, `instagram`, `tt`, `tiktok`, `reddit`, `linkedin`), a topic (`kauf`, `miete`, `transfer`, `cuts`, `liste`) and two digits, separated by underscores. Profiles can use `ig_bio` or e.g. `tt_bio_miete`. Other tags collapse to `campaign` in PostHog. Known untagged social referrals use the network name.

### Compare like-for-like visits

In the [SQL editor](https://posthog.com/docs/data-warehouse/sql), save this table alongside the funnels. Group by visit first so a missing start cannot inflate the rate. The two windows exclude today's partial data and use the project's Europe/Vienna timezone.

```sql
SELECT
    if(age_days <= 7, 'Last 7 days', 'Previous 7 days') AS period,
    audience, placement,
    count() AS visits,
    sum(clicked) AS visits_with_click,
    round(100.0 * sum(clicked) / count(), 1) AS click_rate_pct
FROM (
    SELECT
        distinct_id,
        properties.audience AS audience,
        properties.placement AS placement,
        dateDiff('day', min(timestamp), now()) AS age_days,
        max(if(event = 'provider_clicked', 1, 0)) AS clicked
    FROM events
    WHERE event IN ('visit_started', 'provider_clicked')
        AND timestamp >= now() - INTERVAL 16 DAY
    GROUP BY distinct_id, audience, placement
    HAVING countIf(event = 'visit_started') > 0
)
WHERE age_days BETWEEN 1 AND 14
GROUP BY period, audience, placement
ORDER BY placement, audience, period
```

Look at the underlying counts before comparing rates. If reach grows but visits stay low, check the link and the invitation to use it. If people visit but seldom click a provider, check the inventory and the fit between the post and the page. A provider click shows intent. It does not confirm contact or a viewing.
