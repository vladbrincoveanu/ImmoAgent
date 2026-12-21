import { districts } from './district-names';

export const directory = { de: '/de/genossenschaftswohnungen', en: '/coop/vienna' };
export type Language = keyof typeof directory;
export const withoutFunds = {
  de: directory.de + '/ohne-eigenmittel',
  en: directory.en + '/no-upfront-contribution',
};
export const districtPages = districts.map((name, i) => {
  const postcode = String(1010 + i * 10);
  const paths = { de: directory.de + '/' + postcode + '-wien', en: directory.en + '/' + postcode };
  return { name, postcode, paths };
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
  originalFunds?: string | null;
  comparableFunds?: import('./contribution').ComparableLabel | null;
  extraCosts?: string | null;
  checked?: string | null;
};

// Keep sparse searches available to people following a saved link. Only
// promote district pages when there's a choice of homes to compare.
export function populatedDistricts(homes: Rental[]) {
  const counts = new Map<string, number>();
  for (const { postcode } of homes) counts.set(postcode, (counts.get(postcode) ?? 0) + 1);
  return districtPages.map(d => ({ ...d, count: counts.get(d.postcode) ?? 0 }))
    .filter(d => d.count >= 3);
}

function formats(locale: string) {
  return {
    quantity: new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }),
    euros: new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }),
  };
}
const numbers = { de: formats('de-AT'), en: formats('en-GB') };
export const quantity = (n: number, language: Language = 'de') => numbers[language].quantity.format(n);
export const euros = (n: number, language: Language = 'de') => numbers[language].euros.format(n);
export const rentalPath = (home: Rental) => '/dashboard/listings/' + home.id;
