import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { atEntrance, requireWalks } from './purchase-walks';

test('every entrance reads the same as a full parse of the index', () => {
  const file = join(process.cwd(), 'data/vienna-walks.json.gz');
  const { entrances, names, kinds, date } = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  const keys = Object.keys(entrances);
  expect(keys.length).toBeGreaterThan(100_000);
  const wrong = keys.filter(key => {
    const [id, green, ...routes] = entrances[key];
    const walk = atEntrance(key) as Record<string, any>;
    return walk.id !== id || walk.date !== date || walk.green !== (green < 0 ? null : green / 100) ||
      JSON.stringify(kinds.map((kind: string) => walk.routes[kind].map((route: any) => [route.site, route.name, route.minutes, route.stepFree]))) !==
      JSON.stringify(routes.map((sites: any[], i: number) => sites.map(([site, seconds, accessible = true]) => [site, names[site], seconds / 60,
        ['kindergarten', 'playground'].includes(kinds[i]) ? accessible || null : undefined])));
  });
  expect(wrong).toEqual([]);
  expect(requireWalks).not.toThrow();
});

test('an unknown entrance has no walks', () => {
  for (const key of ['', '0', '48.200000,16.300000', '48.000000,16.000000', '49.000000,17.000000', 'toString', ':', '"', '['])
    expect(atEntrance(key)).toEqual({});
});
