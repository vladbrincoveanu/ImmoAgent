## Vienna property entrances

Datenquelle: Stadt Wien – data.wien.gv.at. [Adressen Standorte Wien](https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41) is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The 2026-12-13 snapshot in `vienna-addresses.json.gz` contains existing and under-construction sites. The build converts the city’s property access points (`ZUG_X`, `ZUG_Y`) from EPSG:31256 to WGS84. It groups by postcode and normalized street and keeps a number only when it maps to one entrance. Each street also has a rounded median point for approximate display.

From the repository root run `uv run scripts/build_vienna_addresses.py` to refresh the snapshot. Commit the compressed index and its generated `vienna-index.json` manifest together. Imports and production builds check the SHA-256 of the uncompressed data. On a read or validation failure, purchase and co-op jobs retry both files after one second and then two seconds. If all three attempts fail, the job stops before writing listings. If a running dashboard server cannot read the index it logs the failure, serves approximate locations and retries on the first lookup after one minute.

The manifest includes the extent of the city access points with roughly 4 km of padding for approximate publisher and landmark pins. Both Python and the dashboard use these bounds to reject implausible coordinates. A pin inside these bounds still needs a matching advertised address to qualify as a verified entrance. No visitor queries are sent to a geocoder. Rechecking on read corrects historic map pins without changing observation times in MongoDB.

A matched entrance locates the advertised property access point. It gives no guarantee of a particular unit, GPS accuracy or walking route. Unmatched listings use a clearly labelled approximate location or no pin.

The importer and dashboard check the same examples in `tests/vienna-addresses.json`. They accept unambiguous spellings such as `oe` for `ö` and strip staircase and unit details from pin labels. Both `153–155` and `2 A–C` need a unique registry entry for the full range to qualify as an entrance. If only the two endpoints are registered, their midpoint is a street estimate.

A project address in a headline can complete a matching street. If the street is also missing, the headline must include the same Vienna postcode or the address field must explicitly name the matching district and district number, as in `Wien, 17. Bezirk, Hernals`. The same district label can follow a property address. References to an office, nearby amenity, competing numbered street or conflicting district do not establish an entrance. If only the headline supplies the number, a valid publisher pin more than 250 m away vetoes the match. The threshold is a consistency check. Proximity never supplies an address.

A title like `Wohnung in der Florianigasse` can refine a district to a street estimate. District-only pins use the median latitude and longitude of distinct registered entrances in the postcode, rounded to four decimal places. The build stores these points in `vienna-index.json` and the dashboard test checks all 23 against the map’s district boundaries. Neither a street estimate nor a district fallback unlocks door-to-door directions.

**City map** carries the listing ID and search filters to the main map. The map groups reposts before prioritizing that ID within its 200 results. The dot below a price marks the registered entrance. Approximate pins show their precision on the marker and card.

**Map & nearby** opens the embedded map in the listing’s Area section. The full listing page shows the same map. It selects the nearest bus, tram or U-Bahn platform by straight-line distance. Selecting a category or marker changes the destination. Walking directions open Google Maps with the verified entrance or the explicitly labelled approximate publisher pin as the starting point. Only verified entrances support door-to-door commute estimates. Street midpoints show estimates without directions. A district or landmark shows an overview without a home marker or distances.

## Migrating location filters

Willhaben and co-op map pins previously labelled `exact` now use `coordinate_source: "publisher"` unless the address matches a registered entrance. For an entrance-only filter keep using `exact`. For a map that also shows the advertiser’s approximate pin, include `publisher`. The detail API leaves its radius unset. MCP identifies these listings with `precision: "publisher"` and withholds their coordinates.

The scraper and dashboard prefer a verified entrance, then a valid publisher pin, then a street midpoint, then a nearby station. The dashboard can fall back to a district centre. A street name alone never replaces a usable publisher pin.

## Walk times and search results

The list and map used to apply walking limits to approximate pins, including district centres. They now calculate a walk time only for a matched entrance. With a walk limit active, select **Include homes with unknown walk times** to see approximate locations alongside verified homes within the limit. The map’s **Verified entrances only** layer takes precedence.

The detail API reports the match type in `coordinate_source` and keeps the legacy `coordinate_precision_m` estimates for registered entrances (10) and landmarks (200). The field `coordinate_precision_basis` marks these as `source_estimate`. They are category defaults and give no measured distance or accuracy guarantee. Other match types have no radius. A street match leaves the doorway unknown. MCP returns `precision: "street"` without coordinates for these homes. Use `verified_only: true` to require an entrance.

For Willhaben, use property location attributes, location blocks and explicitly labelled property addresses. Unlabelled text can refer to a broker’s office or a nearby amenity. A named U-Bahn station in the same district can provide a landmark pin when the home has no usable address or publisher pin. This fallback uses the local station list.

## Public transport distances

[Wiener Linien open data](https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Run `uv run scripts/build_vienna_transit.py` from the repository root to refresh the bundled `vienna-transit.json`. Its date is the operator’s feed date. The script joins route patterns to platform positions, station names and service types, then groups line numbers at each stop. Each row contains latitude, longitude, station name and lines. Only scheduled city bus, U-Bahn and tram categories are included. Night buses, on-demand buses and regional rail are excluded.

The server measures straight-line distances to the closest platform in each category, including across district boundaries. The feed describes stops, not departures or service disruptions. An entrance, street midpoint or advertiser pin can be the origin. A district centre or nearby landmark cannot. Advertised walking times remain separate and continue to drive walk-time filters and scores.

## Neighborhood access

Datenquelle: Stadt Wien – [data.wien.gv.at](https://www.wien.gv.at/stadtplanung/geoportal) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Run `uv run scripts/build_vienna_neighbourhoods.py` from the repository root to regenerate `vienna-places.json` from the city's public WFS. The date records the download. The snapshot keeps only latitude, longitude and display name. It covers mapped parks (PARKINFOOGD), pharmacies (APOTHEKEOGD), public primary schools (SCHULEOGD), kindergartens (KINDERGARTENOGD) and children's playgrounds (SPIELPLATZPUNKTOGD). Kindergarten points use street addresses for sites offering kindergarten or mixed-age family groups. Sports courts without a children's play area are excluded.

The same command builds [the separate supermarket extract](../public/vienna-supermarkets.json) from [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). It keeps named or branded `shop=supermarket` features in Vienna, excludes private or prohibited access and uses bounding box centers for ways and relations. The embedded map adds supermarkets and kindergartens on detail requests only. They do not change scores or search results.

The dashboard and MCP searches measure straight-line distances to the nearest mapped points using the same origin as transit. Approximate pins remain estimates. A district or landmark alone yields no assessment. City points do not identify park gates, guarantee admissions or describe a walking route. Sites over the city boundary can be missing.

The default daily view checks park, pharmacy and access to at least one transit mode. The transit view checks each mode separately. With kids checks school, playground and park. All three checks must pass for the strongest verdict. See `lib/neighbourhood.ts` for the cutoffs. The buyer profile selects the opening view. Switching views does not affect a home's score, ranking or filters.
