import { describe, expect, it } from '@jest/globals';
import { sourceAvailable } from './purchase-quality';

describe('manual listing checks', () => {
  const url = 'https://www.dibeo.at/expose/123';
  it('recognises the HTTP 200 advertiser redirect only on Dibeo', () => {
    expect(sourceAvailable({ status: 200, url: 'https://www.dibeo.at/a/seller?entityRemoved=1' })).toBe(false);
    expect(sourceAvailable({ status: 200, url: 'https://example.org/a?entityRemoved=1' })).toBe(true);
    expect(sourceAvailable({ status: 200, url })).toBe(true);
  });
  it('distinguishes withdrawals from rate limits, unsupported HEAD and transient outages', () => {
    for (const status of [404, 410]) expect(sourceAvailable({ status, url })).toBe(false);
    for (const status of [403, 405, 429, 503]) expect(sourceAvailable({ status, url })).toBeNull();
  });
});
