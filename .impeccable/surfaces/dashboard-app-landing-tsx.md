---
version: 1
slug: "dashboard-app-landing-tsx"
primary_target: "dashboard/app/Landing.tsx"
related_targets: ["dashboard/app/home.css","dashboard/components/BudgetMap.tsx","dashboard/components/ListingProof.tsx","dashboard/lib/landing-budget.ts"]
---

# Landing page for Vienna apartment buyers

Mode: Persuade. Someone planning to buy a Vienna flat to live in sets a budget, sees where it works, and opens real homes. The owner chose buyers over renters on 19 December 2026 and picked this opening on 21 December 2026. Co-op rentals keep a section and their own search further down. English and German stay equal.

Proof is live data only: homes per district inside a budget, one listed flat with its price history, and distances from its entrance. There are no customer quotes or sales results to use. When the counts are missing, the map still links to each district and the page claims no numbers.

## Direction contract

THESIS: The visitor's own budget is the page. One number in the headline drives a map of Vienna. It refuses the property portal opening of a skyline photo with a filter bar laid over it.

OWN-WORLD: A full-bleed field of Immo-Wien red. The 23 districts run from dark red through pink to white as more homes fit. White Outfit at display size. Below it the page returns to white or black with warm rules, tabular figures and the teal used for price cuts.

STORY: Set a budget, see where it reaches, open a district. Then read one real ad against its price history, full cash, loan payment and surroundings. Then see which tools are free and which need Pro.

FIRST VIEWPORT: The headline holds the live budget at up to 92px, top left. The map fills the right and runs taller than the text. A ruler from €100,000 to €1 million spans the full width along the bottom, with the district choice and a white button at its end. On phones the ruler and button come straight after the headline, then the map.

FORM: Budget map, third on the ordered list of structures and dealt as the lead. seed:7610facde50fab79. Signature interaction: dragging the ruler lights the districts and rewrites the headline, count and button together. Built in code.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Image sources

`dashboard/public/immo-wien-en.png` and `immo-wien-de.png` are screenshots of this page's own opening, taken at €400,000 with the homes per district that the public search returned on 21 December 2026. The closing facade photo was already on the page and keeps its credit there.
