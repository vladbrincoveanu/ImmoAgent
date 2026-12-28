import type { ReactElement } from 'react';
import CoopPage from '../app/coop/page';
import PrivateCoopPage from '../app/coop/private/page';
import { CoopResults, type CoopRow } from '../components/CoopResults';

const collection = { aggregate: jest.fn(), distinct: async () => [] };
jest.mock('../app/coop/coop.css', () => ({}));
jest.mock('../components/CoopResults', () => ({ CoopResults: () => null }));
jest.mock('./mongodb', () => ({ getDb: () => ({ collection: () => collection }) }));

type Offer = Record<string, unknown>;
const day = 86400;
const now = Math.floor(Date.now() / 1000);

const everyField: Offer = {
  _id: 'offer', url: 'https://www.oevw.at/offer', title: 'Three rooms', address: 'Praterstraße 30', bezirk: '1020',
  rooms: 3, area_m2: 70, bautraeger: 'OEVW', builder_url: 'https://www.oevw.at/unit', special_features: ['Balkon'],
  image_url: 'https://cdn.example/flat.jpg', minio_image_path: 'https://cdn.example/copy.jpg',
  coordinates: { lat: 48.2169, lon: 16.3806 }, coordinate_source: 'publisher',
  price_total: 900, monthly_rent_eur: 700, deposit_eur: 2100, deposit_months: 3, abloese_eur: 4000,
  own_funds: 9000, contribution_estimate_eur: { min: 8000, max: 9500 }, original_contribution_eur: 7000,
  comparable_contribution: { amount_eur: 8500, sample_size: 4 },
  provider_checked_at: now - 2 * day, provider_terms_checked_at: now - 9 * day,
  transfer_checked_at: now - 16 * day, processed_at: now - 23 * day - 3600,
};

function offers(coop_kind: string): Offer[] {
  const full = { ...everyField, coop_kind, description: 'Full ad text', structured_analysis: {} };
  const only = (...hidden: string[]) => ({ ...full, ...Object.fromEntries(hidden.map(field => [field, null])) });
  return [
    full,
    // Many fields only count once another one is missing.
    ...Object.keys(everyField).filter(field => field !== '_id').map(field => only(field)),
    only('own_funds', 'contribution_estimate_eur', 'original_contribution_eur'),
    only('address', 'title'),
    only('address', 'image_url', 'minio_image_path'),
  ];
}

describe.each([
  ['/coop', CoopPage, 'mygewo', ['newest', 'rent', 'capital', 'size']],
  ['/coop/private', PrivateCoopPage, 'private_transfer', ['newest', 'rent', 'size']],
] as const)('%s', (_path, page, kind, sorts) => {
  const searches = sorts.flatMap(sort => [{ sort }, { sort, capital_max: '20000' }]);

  it.each(searches)('shows the same rows without downloading whole ads: %o', async search => {
    const docs = offers(kind);
    const unlisted = new Set<string>();

    async function rows(projected: boolean): Promise<CoopRow[]> {
      collection.aggregate.mockImplementation((stages: Record<string, Offer>[]) => {
        const last = stages[stages.length - 1];
        if (last.$group) return { toArray: async () => [] };
        const fields = ['_id', ...Object.keys(last.$project)];
        expect(fields).not.toContain('description');
        return { toArray: async () => docs.map(doc => !projected ? doc : new Proxy(
          Object.fromEntries(fields.filter(field => field in doc).map(field => [field, doc[field]])),
          { get(offer, field: string) {
            if (!fields.includes(field)) unlisted.add(field);
            return offer[field];
          } })) };
      });
      const { props } = await page({ searchParams: Promise.resolve(search) }) as ReactElement<{ children: ReactElement[] }>;
      return (props.children.find(child => child.type === CoopResults) as ReactElement<{ rows: CoopRow[] }>).props.rows;
    }

    const full = await rows(false);
    expect(full).toHaveLength(docs.length);
    expect(await rows(true)).toEqual(full);
    expect([...unlisted]).toEqual([]);
  });
});
