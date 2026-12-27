import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { atEntrance } from './purchase-walks';

test('every entrance reads the same as a full parse of the index', () => {
  const file = join(process.cwd(), 'data/vienna-walks.json.gz');
  const { entrances, names, kinds } = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
  let wrong = 0;
  for (const [key, row] of Object.entries<any[]>(entrances)) {
    const walk = atEntrance(key) as any;
    const same = walk.id === row[0]
      && walk.green === (row[1] < 0 ? null : row[1] / 100)
      && kinds.every((kind: string, i: number) => walk.routes[kind].length === row[i + 2].length
        && walk.routes[kind].every((route: any, j: number) =>
          route.site === row[i + 2][j][0] && route.name === names[row[i + 2][j][0]]
          && route.minutes === row[i + 2][j][1] / 60));
    if (!same) wrong++;
  }
  expect(Object.keys(entrances).length).toBeGreaterThan(100_000);
  expect(wrong).toBe(0);
});

test('an unknown entrance has no walks', () => {
  expect(atEntrance('0,0')).toEqual({});
  expect(atEntrance('toString')).toEqual({});
});
