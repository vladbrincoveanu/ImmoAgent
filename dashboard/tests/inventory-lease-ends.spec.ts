import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomBytes } from 'node:crypto';
import { auditInventory } from '../lib/inventory-audit';

// The audit reads every listing, so this test gets its own database.
test('missing lease ends are counted among fixed-term tenancies only', async () => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db(`inventory_lease_ends_${randomBytes(6).toString('hex')}`);
  const fixed = (advertised_lease_end?: unknown) => ({ availability_status: 'rented_befristet', advertised_lease_end });
  const groups: Record<string, Record<string, unknown>[]> = {
    'willhaben active': [
      fixed('30.06.2028'), { availability_status: 'rented_befristet' }, { availability_status: 'vacant' },
      { availability_status: 'rented_unbefristet' }, { availability_status: 'rented' }, {},
    ],
    'willhaben inactive': Array.from({ length: 5 }, () => ({ availability_status: 'vacant' })),
    // Forms the tenancy reader emits, and a stored date.
    'dibeo active': ['Ende März 2028', 'Q1–Q2 2028', '2028-06', '06/2028', '30.6.28', '29.02.2028', '2028', new Date('2028-06-30'), new Date('2100-01-01')].map(fixed),
    'dibeo inactive': [null, '', '  ', 'unknown', 'k.A.', '-', '0000-00-00', '00.00.00', new Date(0),
      'unknown (2028)', '20280', '2028-00-00', '2028-13', '31.02.2028', '31. Juni 2028'].map(fixed),
    // An end date cannot turn an unknown term into a fixed one.
    'derstandard active': [null, '', 'unknown', 'construction', 'rented'].map(availability_status =>
      ({ availability_status, advertised_lease_end: '30.06.2028' })),
  };
  try {
    await db.collection('listings').insertMany(Object.entries(groups).flatMap(([group, rows]) => {
      const [source_enum, state] = group.split(' ');
      return rows.map(row => ({ title: 'Private title', source_enum, url_is_valid: state === 'active', ...row }));
    }));
    const report: Record<string, unknown>[] = await auditInventory(db);
    const counts = Object.fromEntries(report.map(row => [`${row.source} ${row.inactive ? 'inactive' : 'active'}`,
      [row.ads, row.fixedTerm, row.fixedTermMissingEnd, row.endInapplicable, row.termUnknown]]));
    expect(counts).toEqual({
      'willhaben active': [6, 2, 1, 2, 2],
      'willhaben inactive': [5, 0, 0, 5, 0],
      'dibeo active': [9, 9, 0, 0, 0],
      'dibeo inactive': [15, 15, 15, 0, 0],
      'derstandard active': [5, 0, 0, 0, 5],
    });
    // Counts only: no listing text or stored value reaches the report.
    for (const { source, inactive, ...rest } of report) {
      expect(Object.values(rest).every(value => typeof value === 'number')).toBe(true);
    }
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});
