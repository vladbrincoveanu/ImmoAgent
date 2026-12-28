# Keep completed sales out of the asking-price comparison

**Accepted for [#260](https://github.com/vladbrincoveanu/ImmoAgent/issues/260) · 2026-12-28**

Keep the comparison based on advertised asking prices. Link to [Statistics Austria’s residential prices](https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise) for context. Neither free table reports how many sales support each figure or how widely prices vary. We cannot show a buyer a reliable premium or discount against completed sales.

## Written reuse terms

We checked the [publisher’s notice](https://www.statistik.at/ueber-uns/aufgaben-und-grundsaetze/rechtsgrundlagen/impressum) and [section 10 of its terms](https://www.statistik.at/ueber-uns/aufgaben-und-grundsaetze/rechtsgrundlagen/allgemeine-geschaeftsbedingungen) on 28 December 2026. They permit accurate reproduction, redistribution and publication for commercial and non-commercial use. Credit **STATISTIK AUSTRIA** and identify excerpts or changes as edited. Do not pass on paid download links or files. This decision covers the free tables on the publisher’s site.

## What buyers can learn

Both tables cover private household purchases in all 23 Vienna districts. The 2025 edition appeared on 28 May 2026, nearly five months after year end. The next annual release is scheduled for 28 May 2027.

- The [apartment table](https://www.statistik.at/fileadmin/pages/222/Wohnungspreise2025.ods) gives geometric means per m² for 2021–2025. A regression adjusts earlier transactions to 2025 prices. It groups homes by construction period, floor area (under 54, 54–77 or over 77 m²) and presence of a balcony, terrace or garden. The [user notes](https://www.statistik.at/fileadmin/pages/222/ImmobiliendurchschnittspreiseAnwenderhinweise2025.pdf) include a loggia in floor area. Condition, floor and tenancy are unavailable.
- The [annual district medians](https://www.statistik.at/fileadmin/pages/222/SonderauswertungImmobilienDurchschnittspreise.ods) cover 2015–2025. They mix ages, sizes and outdoor space. The publisher leaves cells blank below ten transactions and revises prior years annually.

## Manual check

We matched all 46 Vienna rows in the apartment sheet against the [PDF edition](https://www.statistik.at/fileadmin/pages/222/ImmobilienDurchschnittspreisePDF.zip). For Donaustadt (1220), the middle size band of 54–77 m² gives these figures in €/m².

| Outdoor space | Built through 1960 | 1961–1990 | 1991 onward |
| --- | ---: | ---: | ---: |
| Without | 3,653 | 3,904 | 5,214 |
| With | 4,860 | 4,223 | 5,598 |

The 2025 median for all apartments in Donaustadt was €5,714/m² (district 922). It exceeds every figure above. The period, statistic and mix of homes differ, so that gap cannot establish a bargain.

All 414 Vienna cells are populated. In Innere Stadt, footnote 3 explains that sparse sales prevented a size breakdown. Each figure repeats across all three sizes. Footnote 4 flags a substitution from the 1961–1990 group for newer apartments, yet the printed age columns differ. We cannot tell how the substitution was applied, so the newest group cannot support an age-matched comparison.

The annual table leaves the 2025 value for Rust (district 102) blank. Treat it as unavailable.

*Edited excerpts from STATISTIK AUSTRIA, Immobilien-Durchschnittspreise 2025, 28 May 2026.*

## When to reconsider

Require published counts and ranges for comparable sales, written reuse rights, the source and period, and a separate label for completed sales. Apply any stricter source threshold and [#250’s rule](https://github.com/vladbrincoveanu/ImmoAgent/issues/250) to omit percentages below ten comparable homes. A district-wide minimum of ten does not establish ten sales for a particular size, age and outdoor space.
