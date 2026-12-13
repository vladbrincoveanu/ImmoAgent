## Vienna property entrances

Datenquelle: Stadt Wien – data.wien.gv.at. [Adressen Standorte Wien](https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41) is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The 2026-12-13 snapshot in `vienna-addresses.json.gz` contains existing and under-construction sites. The build converts the city’s property access points (`ZUG_X`, `ZUG_Y`) from EPSG:31256 to WGS84. It groups by postcode and normalized street and keeps a number only when it maps to one entrance. Each street also has a rounded median point for approximate display.

From the repository root run `uv run scripts/build_vienna_addresses.py` to refresh the snapshot. Commit the regenerated file with any fixture changes. Python and the dashboard use the same local file. No visitor queries are sent to a geocoder. Rechecking on read corrects historic map pins without changing observation times in MongoDB.

A matched entrance locates the advertised property access point. It gives no guarantee of a particular unit, GPS accuracy or walking route. Unmatched listings use a clearly labelled approximate location or no pin.

## Walk times and search results

The list and map used to apply walking limits to approximate pins, including district centres. They now calculate a walk time only for a matched entrance. With a walk limit active, select **Include homes with unknown walk times** to see approximate locations alongside verified homes within the limit. The map’s **Verified entrances only** layer takes precedence.

The API reports the match type in `coordinate_source`. The old 10 m and 200 m radii were assumptions, so `coordinate_precision_m` stays empty. A street match leaves the doorway unknown. MCP returns `precision: "street"` without coordinates for these homes. Use `verified_only: true` to require an entrance.

For Willhaben, use property location attributes and location blocks. A page-wide search can return a broker’s office or a nearby amenity. When the property address is withheld, leave it unknown.
