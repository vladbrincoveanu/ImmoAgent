# Use pedestrian routes for walking access

**Accepted for the purchase scoring redesign · 2026-12-19**

A railway, canal or fenced site can make the closest destination on a map a long walk away. Use pedestrian routes to select destinations and measure walking access, even when that leaves some homes without a known walking time. Never substitute a straight-line distance, a radius, a district default or an advertiser’s claim for a route.

## Consequences

- A supermarket reached in five minutes over a footbridge beats one reached in twelve minutes by walking around a fence.
- Start at the [verified property entrance](../../GLOSSARY.md) and route to an accessible destination. A pin at a street midpoint, a station platform behind a barrier or the centre of a shop building cannot establish a walk to an entrance.
- If an entrance or route is missing, show the walk as unknown, reduce confidence and withhold the highest confidence level. A successfully routed long walk is a separate outcome.
- The [earlier proposal for a 15-minute circle](../superpowers/specs/2026-06-09-gratzl-micro-locations-15min-design.md) cannot establish walking access.
