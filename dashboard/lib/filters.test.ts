import { expect, test } from '@jest/globals';
import { filtersFromParams, paramsFromFilters, setHomeRequirements } from './filters';

test('purchase requirements travel together across saved links, list and map requests', () => {
  const query = 'min_rooms=3&min_area=70&min_year=2005&commission_free=true&min_energy_class=B';
  const filters = filtersFromParams(new URLSearchParams(query + '&ltv=100'));
  expect(filters).toMatchObject({ commissionFree: true, minEnergyClass: 'B' });
  const request = new URLSearchParams();
  setHomeRequirements(request, filters);
  expect(request.toString()).toBe(query);
  expect(paramsFromFilters(filters).toString()).toBe(query + '&ltv=100');
  expect(paramsFromFilters({ ...filters, commissionFree: false, minEnergyClass: '' }).toString())
    .toBe('min_rooms=3&min_area=70&min_year=2005&ltv=100');
});

test.each(['A+', 'A++'])('a minimum grade of %s survives both encoded and hand-typed links', grade => {
  const filters = filtersFromParams(new URLSearchParams('min_energy_class=' + grade));
  expect(filters.minEnergyClass).toBe(grade);
  const saved = paramsFromFilters(filters).toString();
  expect(saved).toBe('min_energy_class=' + encodeURIComponent(grade));
  expect(filtersFromParams(new URLSearchParams(saved))).toEqual(filters);
});

test('reset and invalid links leave the commission and energy filters off', () => {
  for (const query of ['', 'commission_free=false&min_energy_class=A+++', 'commission_free=1&min_energy_class=unknown']) {
    const state = filtersFromParams(new URLSearchParams(query));
    expect(state).toMatchObject({ commissionFree: false, minEnergyClass: '' });
    expect(paramsFromFilters(state).toString()).toBe('');
  }
});

test('switching to the co-op map clears purchase-only preferences', () => {
  const query = 'min_rooms=2&commission_free=true&min_energy_class=B&include_leasehold=true&include_indefinitely_rented=true';
  const filters = filtersFromParams(new URLSearchParams(query));
  expect(paramsFromFilters({ ...filters, genossenschaft: true }).toString()).toBe('min_rooms=2&genossenschaft=true');
  expect(filtersFromParams(new URLSearchParams(query + '&genossenschaft=true')))
    .toMatchObject({ commissionFree: false, minEnergyClass: '', minRooms: '2',
      includeIndefinitelyRented: false, includeLeasehold: false });
});

test('website choices are allowlisted, deduplicated and cleared when switching to co-ops', () => {
  const filters = filtersFromParams(new URLSearchParams('sources=wohnnet,not-a-portal,willhaben,wohnnet,__proto__'));
  expect(filters.sources).toBe('willhaben,wohnnet');
  expect(paramsFromFilters(filters).get('sources')).toBe('willhaben,wohnnet');
  expect(paramsFromFilters({ ...filters, genossenschaft: true }).has('sources')).toBe(false);
  expect(filtersFromParams(new URLSearchParams('sources=findmyhome&genossenschaft=true')).sources).toBe('');
});

test('homes without a listed price stay hidden unless a link opts in', () => {
  expect(filtersFromParams(new URLSearchParams('')).includePriceOnRequest).toBe(false);
  const filters = filtersFromParams(new URLSearchParams('include_price_on_request=true'));
  expect(filters.includePriceOnRequest).toBe(true);
  expect(paramsFromFilters(filters).toString()).toBe('include_price_on_request=true');
  expect(filtersFromParams(new URLSearchParams('include_price_on_request=true&genossenschaft=true'))
    .includePriceOnRequest).toBe(false);
});
