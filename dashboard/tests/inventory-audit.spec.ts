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
    missingTenancy: ads, missingEnd: ads, missingHandover: ads, missingLand: ads, headlineOnly: 0,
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
  // One millisecond either side of each boundary.
  const dates = [5, 7, 9].flatMap(days => [ago(days, -1), ago(days), ago(days, 1)]);
  const report = await audit(Object.entries(formats).flatMap(([source_enum, format]) =>
    dates.map(date => ({ source_enum, processed_at: format(date) }))));
  expect(report.map(row => row.source)).toEqual(['date', 'iso', 'milliseconds', 'seconds']);
  for (const row of report) {
    expect(row, row.source).toMatchObject({
      ads: 9, unknown: 0,
      stale: 4, // 7 days + 1 ms, and all three around 9 days
      expiredLast48h: 3, // 7 days + 1 ms, 9 days, 9 days - 1 ms
      expiring48h: 3, // 5 days + 1 ms, 7 days, 7 days - 1 ms
    });
  }
});
