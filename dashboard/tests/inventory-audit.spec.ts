import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomBytes } from 'node:crypto';
import { auditInventory } from '../lib/inventory-audit';

const NOW = Date.UTC(2026, 5, 15, 12);
const DAY = 86400000;
const ago = (days: number, ms = 0) => new Date(NOW - days * DAY + ms);

// The audit reads every listing, so each run gets its own database.
async function audit(rows: Record<string, unknown>[]) {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db(`inventory_audit_${randomBytes(6).toString('hex')}`);
  try {
    await db.collection('listings').insertMany(rows.map((row, i) => ({
      url: `https://fixture.invalid/${i}`, title: `Private title ${i}`, source_enum: 'willhaben', ...row,
    })));
    return await auditInventory(db, NOW);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
}

test('unknown observation dates are counted apart from stale ads', async () => {
  const report = await audit([
    { processed_at: null }, { processed_at: 'not a date' },
    { processed_at: ago(8) }, { processed_at: ago(6) }, { processed_at: ago(3) },
    // A second group: absent, empty and unconvertible numeric dates.
    { url_is_valid: false }, { url_is_valid: false, processed_at: '' },
    { url_is_valid: false, processed_at: NaN }, { url_is_valid: false, processed_at: 1e300 },
    { url_is_valid: false, processed_at: ago(20) },
    { source_enum: 'derstandard', processed_at: ago(1) },
  ]);
  // Exact rows: the report must hold aggregate data only.
  const missing = (ads: number) => ({
    missingTenancy: ads, fixedTerm: 0, fixedTermMissingEnd: 0, endInapplicable: 0, termUnknown: ads,
    missingHandover: ads, missingLand: ads, headlineOnly: 0,
  });
  expect(report).toEqual([
    { source: 'derstandard', inactive: false, ads: 1, unknown: 0, stale: 0, expiredLast48h: 0, expiring48h: 0, ...missing(1) },
    { source: 'willhaben', inactive: false, ads: 5, unknown: 2, stale: 1, expiredLast48h: 1, expiring48h: 1, ...missing(5) },
    { source: 'willhaben', inactive: true, ads: 5, unknown: 4, stale: 1, expiredLast48h: 0, expiring48h: 0, ...missing(5) },
  ]);
});

test('the 5, 7 and 9 day boundaries hold for every stored date format', async () => {
  const formats: Record<string, (date: Date) => unknown> = {
    date: date => date,
    iso: date => date.toISOString(),
    milliseconds: date => date.getTime(),
    seconds: date => date.getTime() / 1000,
  };
  // One millisecond either side of each boundary: [observed, stale, expiredLast48h, expiring48h].
  const cases: [Date, number, number, number][] = [
    [ago(5, 1), 0, 0, 0], [ago(5), 0, 0, 0], [ago(5, -1), 0, 0, 1],
    [ago(7, 1), 0, 0, 1], [ago(7), 0, 0, 1], [ago(7, -1), 1, 1, 0],
    [ago(9, 1), 1, 1, 0], [ago(9), 1, 1, 0], [ago(9, -1), 1, 0, 0],
  ];
  // Each case gets its own group, so errors at two boundaries cannot cancel out.
  const name = (format: string, date: Date) => `${format} ${date.toISOString()}`;
  const report = await audit(Object.entries(formats).flatMap(([format, store]) =>
    cases.map(([date]) => ({ source_enum: name(format, date), processed_at: store(date) }))));
  const counts = Object.fromEntries(report.map((row: Record<string, unknown>) =>
    [row.source, [row.ads, row.unknown, row.stale, row.expiredLast48h, row.expiring48h]]));
  expect(counts).toEqual(Object.fromEntries(Object.keys(formats).flatMap(format =>
    cases.map(([date, ...expected]) => [name(format, date), [1, 0, ...expected]]))));
});
