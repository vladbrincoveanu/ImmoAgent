## Vienna property entrances

Datenquelle: Stadt Wien – data.wien.gv.at. [Adressen Standorte Wien](https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41) is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The 2026-12-13 snapshot in `vienna-addresses.json.gz` contains existing and under-construction sites. The build converts the city’s property access points (`ZUG_X`, `ZUG_Y`) from EPSG:31256 to WGS84. It groups by postcode and normalized street and keeps a number only when it maps to one entrance. Each street also has a rounded median point for approximate display.

From the repository root run `uv run scripts/build_vienna_addresses.py` to refresh the snapshot. Commit the compressed index and its generated `vienna-index.json` manifest together. Imports and production builds check the SHA-256 of the uncompressed data. On a read or validation failure, purchase and co-op jobs retry both files after one second and then two seconds. If all three attempts fail, the job stops before writing listings. If a running dashboard server cannot read the index it logs the failure, serves approximate locations and retries on the first lookup after one minute.

The manifest includes the extent of the city access points with roughly 4 km of padding for approximate publisher and landmark pins. Both Python and the dashboard use these bounds to reject implausible coordinates. A pin inside these bounds still needs a matching advertised address to qualify as a verified entrance. No visitor queries are sent to a geocoder. Rechecking on read corrects historic map pins without changing observation times in MongoDB.

A matched entrance locates the advertised property access point. It gives no guarantee of a particular unit, GPS accuracy or walking route. Unmatched listings use a clearly labelled approximate location or no pin.

The importer and dashboard check the same examples in `tests/vienna-addresses.json`. They accept unambiguous spellings such as `oe` for `ö` and strip staircase and unit details from pin labels. Both `153–155` and `2 A–C` need a unique registry entry for the full range to qualify as an entrance. If only the two endpoints are registered, their midpoint is a street estimate.

A project address in a headline can complete a matching street. If the street is also missing, the headline must include the same Vienna postcode or the address field must explicitly name the matching district and district number, as in `Wien, 17. Bezirk, Hernals`. The same district label can follow a property address. References to an office, nearby amenity, competing numbered street or conflicting district do not establish an entrance. If only the headline supplies the number, a valid publisher pin more than 250 m away vetoes the match. The threshold is a consistency check. Proximity never supplies an address.

The ad body is read only when the address field and headline name no street. It must name exactly one numbered street, registered in the advertised postcode. A second numbered Vienna street, a different postcode beside the street, or an introduction as an office, school, stop or nearby place leaves the listing unresolved. A trustee's company address is skipped. A count such as `5 Minuten` or `3 Zimmer` is not a house number, and a headline repeated in the body keeps the headline rules. The importer stores the result in the address field, so later reads treat it as an advertised address. Beside a valid publisher pin it must be a registered entrance within 250 m. A headline that names a different door is not overruled. Willhaben stores only its headline as description, so its scraper reads the body during the scrape.

A title like `Wohnung in der Florianigasse` can refine a district to a street estimate. District-only pins use the median latitude and longitude of distinct registered entrances in the postcode, rounded to four decimal places. The build stores these points in `vienna-index.json` and the dashboard test checks all 23 against the map’s district boundaries. Neither a street estimate nor a district fallback unlocks door-to-door directions.

**City map** carries the listing ID and search filters to the main map. The map groups reposts before prioritizing that ID within its 200 results. The dot below a price marks the registered entrance. Approximate pins show their precision on the marker and card.

**Map & nearby** opens the embedded map in the listing’s Area section. The full listing page shows the same map. It selects the nearest bus, tram or U-Bahn platform by straight-line distance. Selecting a category or marker changes the destination. Walking directions open Google Maps with the verified entrance or the explicitly labelled approximate publisher pin as the starting point. Only verified entrances support door-to-door commute estimates. Street midpoints show estimates without directions. A district or landmark shows an overview without a home marker or distances.

## Nighttime road noise

Datenquelle: [www.laerminfo.at](https://www.laerminfo.at/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We combined the 2022 Lnight road zones with the Vienna entrance register above to generate `vienna-road-night.json`. See [the sampling method and five address checks](../../docs/adr/0006-night-road-noise.md) for coverage and uncertainty. Only the server uses this index. Listing views make no requests to the noise service.

After updating the entrance register, run `uv run --python 3.11 scripts/build_road_noise.py scratchpad/road-noise-2022` from the repository root. Use an empty cache directory for a fresh download. The December 2026 build read 79,713 zones across 798 pages in EPSG:31256. Shapely repaired 120 invalid geometries before sampling. Commit only the generated index. Keys are entrance latitude and longitude to six decimals, and values are the lowest and highest sampled band limits in dB.

## Migrating location filters

Willhaben and co-op map pins previously labelled `exact` now use `coordinate_source: "publisher"` unless the address matches a registered entrance. For an entrance-only filter keep using `exact`. For a map that also shows the advertiser’s approximate pin, include `publisher`. The detail API leaves its radius unset. MCP identifies these listings with `precision: "publisher"` and withholds their coordinates.

The scraper and dashboard prefer a verified entrance, then a valid publisher pin, then a street midpoint, then a nearby station. The dashboard can fall back to a district centre. A street name alone never replaces a usable publisher pin.

## Walk times and search results

The list and map used to apply walking limits to approximate pins, including district centres. They now calculate a walk time only for a matched entrance. With a walk limit active, select **Include homes with unknown walk times** to see approximate locations alongside verified homes within the limit. The map’s **Verified entrances only** layer takes precedence.

The detail API reports the match type in `coordinate_source` and keeps the legacy `coordinate_precision_m` estimates for registered entrances (10) and landmarks (200). The field `coordinate_precision_basis` marks these as `source_estimate`. They are category defaults and give no measured distance or accuracy guarantee. Other match types have no radius. A street match leaves the doorway unknown. MCP returns `precision: "street"` without coordinates for these homes. Use `verified_only: true` to require an entrance.

For Willhaben, use property location attributes, location blocks and explicitly labelled property addresses. Unlabelled text can refer to a broker’s office or a nearby amenity. A named U-Bahn station in the same district can provide a landmark pin when the home has no usable address or publisher pin. This fallback uses the local station list.

## Public transport distances

[Wiener Linien open data](https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Run `uv run scripts/build_vienna_transit.py` from the repository root to refresh the bundled `vienna-transit.json`. Its date is the operator’s feed date. The script joins route patterns to platform positions, station names and service types, then groups line numbers at each stop. Each row contains latitude, longitude, station name and lines. Only scheduled city bus, U-Bahn and tram categories are included. Night buses, on-demand buses and regional rail are excluded.

The server measures straight-line distances to the closest platform in each category, including across district boundaries. The feed describes stops, not departures or service disruptions. An entrance, street midpoint or advertiser pin can be the origin. A district centre or nearby landmark cannot. Advertised walking times remain separate and continue to drive legacy walk-time filters and scores. The purchase ranking below uses pedestrian routes.

## Neighborhood access

Datenquelle: Stadt Wien – [data.wien.gv.at](https://www.wien.gv.at/stadtplanung/geoportal) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Run `uv run scripts/build_vienna_neighbourhoods.py` from the repository root to regenerate `vienna-places.json` from the city's public WFS. The date records the download. The snapshot keeps only latitude, longitude and display name. It covers mapped parks (PARKINFOOGD), pharmacies (APOTHEKEOGD), public primary schools (SCHULEOGD), kindergartens (KINDERGARTENOGD) and children's playgrounds (SPIELPLATZPUNKTOGD). Kindergarten points use street addresses for sites offering kindergarten or mixed-age family groups. Sports courts without a children's play area are excluded.

The same command builds [the separate supermarket extract](../public/vienna-supermarkets.json) from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). It keeps named or branded `shop=supermarket` features in Vienna, excludes private or prohibited access and uses bounding box centers for ways and relations. The embedded map adds supermarkets and kindergartens on detail requests only. Those map pins are separate from the routed destinations in purchase search.

The dashboard and MCP searches measure straight-line distances to the nearest mapped points using the same origin as transit. Approximate pins remain estimates. A district or landmark alone yields no assessment. City points do not identify park gates, guarantee admissions or describe a walking route. Sites over the city boundary can be missing.

The default daily view checks park, pharmacy and access to at least one transit mode. The transit view checks each mode separately. With kids checks school, playground and park. All three checks must pass for the strongest verdict. See `lib/neighbourhood.ts` for the cutoffs. The buyer profile selects the opening view. Switching views does not affect a home's score, ranking or filters.

## Location score

The page is hidden while `showLocation` in `lib/site.ts` is `false`. Set it to `true`, then open **Location** at `/dashboard/location` to compare Vienna zones, independent of listings, prices, saved searches and buyer scores. The example is a real registered entrance at Karlsplatz 13.

Enter a street and house number in either order. The search accepts Vienna postcodes, German and English city names, short street names, apartment details and the city's special identifiers such as `Burgring vor 3`. It checks the complete registered number before removing unit suffixes. A server action searches locally and keeps the address out of URLs. No third-party geocoder receives the query.

Choose among matching postcodes or confirm a suggested spelling, house range or other district. Only a selected registered entrance enables Uber pickup. Searching for a street, named area, district or postcode alone gives a labelled estimate at its median point. An unrecognised address never silently changes the selected location.

Run `uv run scripts/build_vienna_search.py` after refreshing the address index. The 2026-12-20 supplement in `vienna-search.json.gz` uses the same Stadt Wien source and licence as the entrance register above. It adds the official spelling of each street, points for additional unambiguous addresses and median coordinates for named sites without numbers. The Location search covers 147,632 numbered or otherwise identified entries and 7,950 street and area records by postcode. The supplement is separate from listing verification.

Next builds a 300 m hexagonal grid from registered entrances. A coloured cell contains at least one such entrance. Its label uses the postcode of the entrance closest to its centre. It has no administrative significance. The heat map rates the centre and the address report rates the entrance itself, using the same functions in [location-score.ts](../lib/location-score.ts). Uncoloured areas are unrated. The neighbourhood measurements use straight-line distances, including across railways or water. They give no walking times.

Each place category uses its closest point. At distance *d* from a place with reference distance *r*, the category gets 100 ÷ (1 + (d ÷ r)²). The interface lists each *r* under **How the score works & sources**. We use the existing neighbourhood thresholds where available. Categories within a group have equal weight. We round group scores, then round the weighted mean to an integer out of 100. These profile weights reflect product preferences.

| Profile | Transport | Shops & health | Parks & pools | Schools & play | Study | Air quality |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Everyday | 25% | 25% | 15% | 10% | 10% | 15% |
| Family | 15% | 15% | 15% | 35% | 0% | 20% |
| Student | 30% | 15% | 10% | 0% | 35% | 10% |
| Commuter | 50% | 20% | 10% | 5% | 0% | 15% |

Run `uv run scripts/build_vienna_life.py` from the repository root to regenerate `vienna-life.json`. The WFS data comes from Stadt Wien – [data.wien.gv.at](https://data.wien.gv.at/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The extract adds public Mittelschulen and AHS sites (SCHULEOGD), university sites (UNIVERSITAETOGD), libraries (BUECHEREIOGD), pools (SCHWIMMBADOGD), GP practice locations (ARZTOGD) and representative points on taxi ranks (TAXIOGD). The other layers use the transit, city and separate OSM supermarket snapshots above. The score uses taxi ranks as one transport category. The optional [Uber link](https://developer.uber.com/docs/riders/ride-requests/tutorials/deep-links/introduction) passes pickup coordinates only after a click. Vehicle positions, wait times and prices are unknown.

For long-term context the script joins monitoring sites (LUFTGUETENETZOGD) by station code to the 2025 annual means in Vienna’s Luftgütebericht, tables [23 for NO₂](https://www.wien.gv.at/spezial/luftguetebericht/ergebnisse-kontinuierlicher-messungen/stickstoffdioxid-no2/), [20 for PM2.5](https://www.wien.gv.at/spezial/luftguetebericht/ergebnisse-kontinuierlicher-messungen/feinstaub-pm25/) and [18 for PM10](https://www.wien.gv.at/spezial/luftguetebericht/ergebnisse-kontinuierlicher-messungen/feinstaub-pm10/). We omit invalid annual means and flag the reduced PM10 coverage at Stadlau. When a new report appears, check the station codes and data coverage, update the annual values, city means and year labels together, then regenerate the file.

The report shows the nearest NO₂ station and the nearest station reporting both particle sizes, each with its own distance. Air is the mean of the NO₂ and PM2.5 scores. Each starts at 50 for the city mean (16 and 10 µg/m³ respectively). The adjustment is 50 × (1 − station mean ÷ city mean) × max(0, 1 − distance in metres ÷ 3000). We fade the signal to neutral at 3 km to limit the influence of distant monitors. PM10 is context only. Station values cannot establish exposure at a particular home or current conditions.

## Location-led purchase search

The default dashboard purchase list requests `ranking=location`. The unpersonalised first page has its own cache key. Private address corrections go in a POST body and bypass the shared cache. Signed-in buyers can save them to their account. Guest changes apply to the current view. An address correction uses the listing ID and must resolve to one registered entrance in that district. Shared listings, maps and the market reference keep the published address.

The list uses 15 points for area preference, 26 for pedestrian routes, 4 for surroundings and 30 for comparable asking prices. On the website every district counts 8, and area choices saved before the control was removed are ignored. For the default Top 5, a Grätzl override replaces the district points, including a zero. The other categories contribute a fixed 12.5 of 25, so the current maximum is 87.5. Missing evidence remains pending. Search uses the points actually counted for sorting and minimum-score checks.

The default Top 5 accepts area preferences in `top5.location_preferences`, a JSON object with `districts` keyed by Vienna postcode and `graetzl` keyed by the [APA identifiers](graetzl.json). Allowed values are 0, 4, 8, 12 and 15. Never commit personal settings. It runs the same calculator with Node.js 20 or newer. An optional `top5.max_price` or `top5.max_monthly` sets a hard euro limit. The bank-loan-ready report applies its own active profile.

### Rebuilding the pedestrian index

From the repository root run `uv run scripts/build_purchase_walks.py scratchpad/purchase-walks`. Use a fresh cache directory to refresh the upstream extracts. Rebuild after changing the address or transit index. The scraper and dashboard need no network access to look up a walk.

- [APA neighbourhoods](https://github.com/apa-newsroom/austrian-neighbourhood-maps/tree/main/vienna/zg2022) and Datenquelle: Stadt Wien – [data.wien.gv.at](https://www.wien.gv.at/stadtplanung/geoportal), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The index intersects registered entrances with 137 Grätzl. Boundaries or ambiguous intersections do not establish an exception. Public Volksschulen, kindergartens and pharmacies use registered site addresses. The daytime stop list comes from [Wiener Linien](https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95).
- [Vienna extract from BBBike](https://download.bbbike.org/osm/bbbike/Wien/), © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). The [derived pedestrian database](vienna-walks.json.gz) is available under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Keep attribution with redistributions. The public data contains no listings or buyer information.
- Underground tram stops can also have `railway=subway_entrance`. A U-Bahn entrance must share an OSM stop area with a stop or platform on a scheduled subway line. Walks end at the entrance and show the line and station.
- Map matching attaches registered endpoints to public pedestrian network nodes within 16 m, rejecting links crossing mapped barriers. Reverse multi-source Dijkstra selects distinct sites by travel time. The model uses 1.25 m/s on ordinary edges, 0.65 m/s on steps and a 20-second signal wait. It favours stair-free paths to kindergartens and playgrounds. Step-free means no mapped stairs or marked inaccessible edges. It cannot certify kerb heights, closures, lift service or wheelchair access.
- Coverage is incomplete. Only mapped access points and recognised addresses participate. The result is the fastest known walk in the snapshot. No radius, advertised minutes, platform centroid or missing route can substitute for a journey. Listings on disconnected or unmapped paths retain pending points.

### Evidence and comparison inputs

Block greenery uses the city's building blocks and tree register. The estimate sums lower-bound crown areas as a share of the block, saturating at 20%. Private planting can be absent, crowns can overlap and a block without measured crowns stays pending. The estimate does not change park access.

A listing may carry dated `environmental_evidence` observations. Each supplies a verified `entrance` key (latitude,longitude at six decimals), `source`, `date`, `kind` (traffic, nightlife, air, industry, flood or rain), and `level` (clear, moderate, high or severe). Only confirmed observations qualify. Forecasts and extreme-event-only exposure are warnings. Persistent effects require `recurring`, severe air pollution requires `corroborated`, and verified bedroom exposure takes precedence over outdoor traffic evidence. Mark modelled observations. With no suitable local observations, quiet nights and air quality stay pending. No new citywide noise or air measurement feed is assumed.

Use matched current offers within 15% of floor area, with the same room count and compatible known characteristics. Local evidence needs eight homes and four developments. Each development has equal total weight for both quantiles. The district fallback needs 15 matched homes. Actual sale prices and price-cut history do not enter the benchmark. Only documented `required_work_eur` and `compulsory_parking_eur` can adjust a comparison with homes already meeting those terms. Unresolved costs prevent the exceptional-value label.

### Verified living areas

Purchase search and Top 5 apply the same [measurement rules](living-area-rules.json) after selecting the current ad and before checking size, price per m² and comparable homes. They keep the publisher's observation for identity, history and price checks.

An ad must disclose a single smaller living area. The reported weighted size must match either an explicit weighted figure or that living area plus 25% or 50% of a separately disclosed outdoor area, allowing rounding to 0.01 m². Willhaben also supplies structured usable and outdoor sizes. The importer keeps a corroborated pair in `purchase_area` because the stored description can be just the headline. A balcony alone cannot supply a missing living area. Ranges, conflicting living areas and unsupported differences leave the ad unchanged.

For incomplete ads, [verified living areas](verified-living-areas.json) records the unit source, date and both sizes. A verified measurement takes priority only for the matching property ID or publisher URL while the ad still reports that weighted size. LUMA's developer pages give the unit sizes directly. Tops 24 and 28 use the publisher's unit details and the matching balcony breakdown.

### Property address sources

Willhaben exposes a property location attribute, a scoped location block and labelled property addresses. ImmoKurier can supply only a postcode in structured data even when the property block includes the number. DerStandard supplies a structured apartment address or a property-specific HTML block. The additional portals use the exposed address field (newspaper group and FindMyHome), listing breadcrumb (Wohnnet) or listing header (ohne-makler). Keep a missing number, inconsistent blocks or a failed registry match unresolved. An agent's contact card, a related ad or a title alone cannot supply an entrance to the purchase score. An address recovered from the ad body under the rule above can.

## Railway stations around Vienna

`umland-stations.json` holds stations and halts with passenger trains from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Run `uv run scripts/build_umland_stations.py` from the repository root to refresh it. Museum railways, U-Bahn stations and Badner Bahn stops are left out. `praterstern` lists the lines that reach Praterstern from a station without a change, read from the stop order of OpenStreetMap routes. Until the end of October 2027 it holds only lines from the north, because [ÖBB closed the line to Hauptbahnhof](https://www.oebb.at/de/fahrplan/baustelleninformation/bauarbeiten-stammstrecke). Update the rule in the script when it reopens. The Umland scan measures a straight line from the ad's map pin to the closest station.
