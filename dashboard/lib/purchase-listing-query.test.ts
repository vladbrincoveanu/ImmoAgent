import { purchasePricePerSqmConditions } from './purchase-listing-query';

describe('purchase listing price validation', () => {
  it('uses shared GLOBAL_VALIDATION thresholds', () => {
    const rate = { $cond: [{ $and: [
      { $isNumber: '$price_total' }, { $isNumber: '$area_m2' }, { $gt: ['$area_m2', 0] },
    ] }, { $divide: ['$price_total', '$area_m2'] }, null] };
    expect(purchasePricePerSqmConditions()).toEqual([
      { is_genossenschaft: { $ne: true } },
      { $expr: { $gte: [rate, 1000] } },
      { $expr: { $lte: [rate, 20000] } },
    ]);
  });
});
