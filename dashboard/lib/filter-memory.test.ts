import { rememberFilters, rememberedHomes, rememberedUrl, restoreScript } from './filter-memory';

const stored = new Map<string, string>();
const replaceState = jest.fn(), replace = jest.fn();
function open(url: string) {
  const { pathname, search, hash } = new URL(url, 'https://example.org');
  const location = { pathname, search, hash, replace };
  Object.assign(globalThis, { location, window: { location }, history: { replaceState },
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) } });
}
beforeEach(() => { stored.clear(); jest.clearAllMocks(); });

test('an address without filters gets the remembered ones, each page its own', () => {
  open('/dashboard');
  rememberFilters('homes', new URLSearchParams('district=1010,1020&max_price=400000&min_rooms='));
  rememberFilters('coop', new URLSearchParams('q=&bezirk=1100&feature=lift&feature=balcony'));
  const homes = '?district=1010%2C1020&max_price=400000';
  expect(rememberedUrl()).toBe('/dashboard' + homes);
  for (const [url, expected] of [
    ['/dashboard/map', '/dashboard/map' + homes], ['/dashboard?utm_source=x#top', '/dashboard?utm_source=x&' + homes.slice(1) + '#top'],
    ['/coop', '/coop?bezirk=1100&feature=lift&feature=balcony'],
    // A linked home, an open listing and a link's own filters stay as they are, and other pages have no filters.
    ['/dashboard/map?focus=1', null], ['/dashboard?listing=1', null], ['/dashboard?district=1030', null], ['/coop?q=&bezirk=', null],
    ['/coop/private', null], ['/dashboard/taken', null], ['/', null],
  ] as const) {
    open(url);
    expect(rememberedUrl()).toBe(expected);
  }
  expect(rememberedHomes()).toMatchObject({ district: '1010,1020', maxPrice: '400000' });
});

test('the script for the first paint works on its own', () => {
  stored.set('immo-filters-homes', 'district=1010');
  stored.set('immo-filters-/coop', 'bezirk=1100');
  for (const url of ['/dashboard', '/coop', '/mcp']) { open(url); (0, eval)(restoreScript); }
  expect(replaceState.mock.calls).toEqual([[null, '', '/dashboard?district=1010']]);
  expect(replace.mock.calls).toEqual([['/coop?bezirk=1100']]);
});

test('reset, a lone campaign tag and blocked storage leave the address alone', () => {
  open('/coop?utm_source=newsletter');
  rememberFilters('coop', new URLSearchParams('utm_source=newsletter'));
  expect(rememberedUrl()).toBeNull();
  stored.set('immo-filters-/coop', 'utm_source=junk');
  expect(rememberedUrl()).toBeNull();
  rememberFilters('coop', new URLSearchParams('bezirk=1100&rooms_min=2&ref=partner'));
  expect(rememberedUrl()).toBe('/coop?utm_source=newsletter&bezirk=1100&rooms_min=2');
  open('/dashboard');
  rememberFilters('homes', new URLSearchParams('lift=true'));
  rememberFilters('homes', new URLSearchParams());
  expect([rememberedUrl(), rememberedHomes()]).toEqual([null, null]);
  const blocked = () => { throw new Error('blocked'); };
  Object.assign(globalThis, { localStorage: { getItem: blocked, setItem: blocked } });
  rememberFilters('homes', new URLSearchParams('lift=true'));
  expect([rememberedUrl(), rememberedHomes()]).toEqual([null, null]);
});
