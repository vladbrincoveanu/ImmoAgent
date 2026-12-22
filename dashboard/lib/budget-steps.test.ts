import { homesWithin, priceSteps } from './budget-steps';

const counts = { 1010: [0, 1], 1220: [2, 0, 3], '': [1] };

test('a budget includes every cheaper step in one district or across the city', () => {
  expect(homesWithin(counts, 100_000)).toBe(3);
  expect(homesWithin(counts, 125_000)).toBe(4);
  expect(homesWithin(counts, 1_000_000)).toBe(7);
  expect(homesWithin(counts, 125_000, '1220')).toBe(2);
  expect(homesWithin(counts, 1_000_000, '1230')).toBe(0);
  expect(priceSteps(counts).slice(0, 3)).toEqual([3, 1, 3]);
  expect(priceSteps(counts)).toHaveLength(37);
});
