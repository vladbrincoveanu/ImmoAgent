'use client';

import { useEffect, useState } from 'react';
import { districts } from '@/lib/district-names';

export function districtName(id: string) {
  return districts[(Number(id) - 1010) / 10] ?? 'Vienna';
}

// Interior label positions on the city's simplified district boundaries. Geometric
// centroids fall outside several of the narrow inner districts.
const labels = [
  [470,432], [610,456], [538,490], [478,500], [436,522], [420,490], [412,458], [422,424],
  [446,384], [558,688], [674,612], [350,590], [130,548], [108,372], [370,480], [306,412],
  [256,340], [402,360], [394,246], [498,318], [578,170], [768,356], [310,682],
];
type Path = { id: string; d: string };
type Boundary = { properties: { bezirk: string }; geometry: { coordinates: [number, number][][] } };

export function useDistrictPaths(selected: string) {
  const [paths, setPaths] = useState<Path[]>();
  useEffect(() => {
    const controller = new AbortController();
    fetch('/vienna-districts.geojson', { signal: controller.signal }).then(r => r.json()).then(geo => {
      setPaths(geo.features.map(({ properties, geometry }: Boundary) => ({
        id: properties.bezirk,
        d: 'M' + geometry.coordinates[0].map(([lon, lat]) =>
          Math.round((lon - 16.1818) * 2527) + ',' + Math.round((48.3227 - lat) * 3792)).join('L') + 'Z',
      })));
    }).catch(() => { if (!controller.signal.aborted) setPaths([]); });
    return () => controller.abort();
  }, []);

  // Draw the highlighted boundary last so its outline stays visible.
  return paths?.slice().sort((a, b) => Number(a.id === selected) - Number(b.id === selected));
}

export function districtLabel(id: string) {
  const number = (Number(id) - 1000) / 10;
  const [x, y] = labels[number - 1];
  return { number, x, y };
}
