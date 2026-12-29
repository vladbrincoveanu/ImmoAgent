# Show outdoor road noise only around verified entrances

**Accepted for [#261](https://github.com/vladbrincoveanu/ImmoAgent/issues/261) · 2026-12-28**

Show a range on the listing page and in the property dialog only when the advertised address resolves to one registered entrance and every sample has a bounded noise band. Otherwise offer the [official nighttime map](https://maps.laerminfo.at/#/cstrasse22_nacht/bgrau/a-/) alone. The link carries no listing coordinates. Ranking and alerts ignore these estimates. We infer no address-level air quality.

## Data and permitted use

Datenquelle: [www.laerminfo.at](https://www.laerminfo.at/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The [reuse instructions](https://www.laerminfo.at/laermkarten/methoden/inspire.html) allow commercial use with linked credit. The [metadata](https://geoportal.inspire.gv.at/metadatensuche/inspire/api/records/7cce395d-fdb0-4ff4-a076-f6b27ef7c7be) identify BMLUK, BMIMI and the federal states as rights holders. We adapted the road noise polygons into ranges around registered entrances. For the entrance points, Datenquelle: Stadt Wien – [data.wien.gv.at](https://data.wien.gv.at/) · CC BY 4.0.

The [2022 road traffic map](https://www.laerminfo.at/laermkarten/strassenverkehr.html) models all streets in Vienna. Lnight describes average outdoor sound in decibels over the year's nights (22:00–06:00) at 4 m above ground. The [Vienna modelling report](https://www.laerminfo.at/dam/jcr%3Ac72c3cd4-976c-4f97-92b8-88a1cf95450b/Modellierungsbericht_Wien_AlleQuellen_2022.pdf) describes 2021 street traffic inputs, first-order reflections and a 5 m grid (§§3.2 and 4.3–4.4). Rail, aircraft and industry have separate layers.

## What the range means

We sample the [2022 Lnight polygons](https://www.data.gv.at/datasets/7cce395d-fdb0-4ff4-a076-f6b27ef7c7be) on a 5 m grid centred at each entrance in EPSG:31256. A radius of 20 m covers the 17 m shift reported in the audit. It defines the sample area. It cannot establish the accuracy of a pin or cover every façade. A bedroom may face a courtyard or a busy road, and floor, windows and insulation affect indoor levels.

Each of the 49 points must belong to exactly one bounded 5 dB band. We report the bottom of the lowest band and the top of the highest band. We withhold incomplete or ambiguous sets, including the open-ended highest band. A blank can mean the point lies inside a building or outside the mapped bands. It gives no evidence of quiet. Street, district, landmark and publisher pins never qualify, even if they coincide with a mapped entrance.

Of 147,624 distinct entrance points, 46,342 had exactly one band at the door, 2,329 had coverage at all samples and 2,236 had a finite range. These counts describe the [offline register](../../dashboard/data/README.md#nighttime-road-noise), independent of current listings.

## Checks against the public map

We checked the [official map service](https://inspire.lfrz.gv.at/000804/wms?service=WMS&request=GetCapabilities) with GetFeatureInfo for layer `2022_STRASSE_NACHT_ZONEN_OE` on 28 December. The pairs below give offsets in metres east and north from the registered entrance. Bands are in dB. Blank means no returned polygon.

| Address | Entrance | Nearby samples | Result |
| --- | --- | --- | --- |
| Laxenburger Straße 4, 1100 | 60–64 | (−5, −10) 45–49 and (+5, −5) 65–69 | Show 45–69 |
| Nordbahnstraße 39, 1020 | 55–59 | (−20, 0) 65–69 and (+20, 0) 50–54 | Show 50–69 |
| Schottengasse 6–8, 1010 | 55–59 | (0, +5) blank | Withhold |
| Hausfeldstraße 116, 1220 | Blank | (−5, 0) 60–64 | Withhold |
| Stephansplatz 1, 1010 | Blank | (−20, 0) blank | Withhold |

At Laxenburger Straße the lowest and highest sampled bands start 20 dB apart over about 11 m. The WMS may include a neighbouring band when querying with a wide pixel tolerance. The checks use a 1.01 m square centred on each point with a 101 × 101 pixel request at the centre pixel. This tests polygon membership at the chosen point. The model still has a 5 m resolution.
