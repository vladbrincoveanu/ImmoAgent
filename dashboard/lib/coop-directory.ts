import { districts } from './district-names';

export const directory = '/de/genossenschaftswohnungen';
export const withoutFunds = directory + '/ohne-eigenmittel';
export const districtPages = districts.map((name, i) => {
  const postcode = String(1010 + i * 10);
  return { name, postcode, path: directory + '/' + postcode + '-wien' };
});

export type Rental = {
  id: string;
  postcode: string;
  provider: string;
  street: string;
  transfer: boolean;
  rooms: number;
  area: number;
  rent: number;
  funds: number | null;
  estimatedFunds?: string | null;
};

// Keep sparse searches available to people following a saved link. Only
// promote district pages when there's a choice of homes to compare.
export function populatedDistricts(homes: Rental[]) {
  const counts = new Map<string, number>();
  for (const { postcode } of homes) counts.set(postcode, (counts.get(postcode) ?? 0) + 1);
  return districtPages.map(d => ({ ...d, count: counts.get(d.postcode) ?? 0 }))
    .filter(d => d.count >= 3);
}

const format = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 });
const euro = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
export const quantity = (n: number) => format.format(n);
export const euros = (n: number) => euro.format(n);
export const rentalPath = (home: Rental) => '/dashboard/listings/' + home.id;
