import { INVALIDATION_HEADER, observePurchaseInvalidation, recallAnswer, rememberAnswer, searchDelay } from './dashboard-snapshot';

const at = (time: number, more = {}) => ({ headers: new Headers({ Date: new Date(time).toUTCString(), ...more }) }) as Response;

describe('recent answers', () => {
  const start = Date.UTC(2026, 0, 1);

  it('are kept for a minute', () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    rememberAnswer('/minute', 1, at(start));
    clock.mockReturnValue(59_000);
    expect(recallAnswer('/minute')).toBe(1);
    clock.mockReturnValue(60_000);
    expect(recallAnswer('/minute')).toBeUndefined();
    clock.mockRestore();
  });

  it('keep the 20 newest', () => {
    for (let i = 0; i <= 20; i++) rememberAnswer('/' + i, i, at(start));
    expect(recallAnswer('/0')).toBeUndefined();
    expect(recallAnswer('/1')).toBe(1);
  });

  it('are dropped once a home was withdrawn, or without a server time', async () => {
    rememberAnswer('/old', 1, at(start));
    rememberAnswer('/untimed', 1, { headers: new Headers() } as Response);
    expect(recallAnswer('/untimed')).toBeUndefined();
    await observePurchaseInvalidation(at(start, { [INVALIDATION_HEADER]: String(start + 500) }));
    expect(recallAnswer('/old')).toBeUndefined();
    rememberAnswer('/new', 2, at(start + 1000));
    expect(recallAnswer('/new')).toBe(2);
  });
});

test('only typed filters wait for more input', () => {
  expect(searchDelay('ltv=auto&sort=score_desc', 'district=1100&ltv=auto&sort=price_asc')).toBe(0);
  expect(searchDelay('max_price=3', 'max_price=30')).toBe(300);
  expect(searchDelay('max_price=3&sort=score_desc', 'district=1100&sort=score_desc')).toBe(300);
  expect(searchDelay(null, '')).toBe(300);
});
