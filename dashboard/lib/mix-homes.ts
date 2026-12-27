import type { SortOption } from './filters';
import type { ListingBase } from './types';
import type { House } from './vienna-houses';

type Card = { listing: ListingBase; house?: undefined } | { house: House; listing?: undefined };

// Homes without a known full price come last in both price orders.
const price = (home: ListingBase) => home.package_eur === undefined ? home.price_total : home.package_eur;

const comesFirst: Partial<Record<SortOption, (house: House, home: ListingBase) => boolean>> = {
  date_desc: (house, home) => (house.first_scraped_at ?? 0) > Number(home.first_scraped_at ?? 0),
  price_asc: (house, home) => house.price_total < (price(home) ?? Infinity),
  price_desc: (house, home) => house.price_total > (price(home) ?? 0),
  area_desc: (house, home) => house.area_m2 > (home.area_m2 ?? 0),
};

/** One list of apartments and houses, both already in the chosen order. Houses have no score, so the score
 * order shows one after every two apartments. `more` keeps back the houses that belong after unloaded apartments. */
export function mixHomes<T extends ListingBase>(apartments: T[], houses: House[], sort: SortOption, more: boolean) {
  const first = comesFirst[sort];
  const cards: (Card & { listing?: T })[] = [];
  let next = 0;
  apartments.forEach((listing, i) => {
    while (first && next < houses.length && first(houses[next], listing)) cards.push({ house: houses[next++] });
    cards.push({ listing });
    if (!first && i % 2 && next < houses.length) cards.push({ house: houses[next++] });
  });
  if (!more || !apartments.length) for (const house of houses.slice(next)) cards.push({ house });
  return cards;
}
