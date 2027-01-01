import { describe, expect, it } from '@jest/globals';
import { currentPurchase, sourceAvailable } from './purchase-quality';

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

it('matches only a publisher expiration for the requested Willhaben ad', () => {
  const ad = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/1020/post-123/';
  const url = 'https://www.willhaben.at/iad/search?fromExpiredAdId=123';
  expect(sourceAvailable({ status: 200, url }, ad)).toBe(false);
  expect(sourceAvailable({ status: 200, url: url + '4' }, ad)).toBeNull();
  expect(sourceAvailable({ status: 200, url: url.replace('willhaben.at', 'example.org') }, ad)).toBeNull();
  expect(sourceAvailable({ status: 404, url: 'https://example.org/broken' }, ad)).toBeNull();
});

it('leaves out homes whose headline says that they are reserved or sold', () => {
  const taken = currentPurchase().title.$not;
  for (const title of ['RESERVIERT! Leistbar kaufen', '*** Verkauft *** Altbau', 'VERKAUFT! - Objektnr. 5711262', 'SOLD - bright flat']) expect(title).toMatch(taken);
  for (const title of ['Verkauft wird eine helle Wohnung', 'Sonnige Wohnung, Nachbarwohnung bereits verkauft', 'Solde Wohnung']) expect(title).not.toMatch(taken);
});
