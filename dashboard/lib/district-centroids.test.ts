import { readFileSync } from 'node:fs';
import type { FeatureCollection, Polygon } from 'geojson';
import { describe, it, expect } from '@jest/globals';
import { DISTRICT_CENTROIDS, getDistrictCentroid } from './district-centroids';

describe('getDistrictCentroid', () => {
  it('returns the centroid for every known Vienna district', () => {
    for (const bezirk of Object.keys(DISTRICT_CENTROIDS)) {
      expect(getDistrictCentroid(bezirk)).toEqual(DISTRICT_CENTROIDS[bezirk]);
    }
  });

  it('covers all 23 districts', () => {
    expect(Object.keys(DISTRICT_CENTROIDS)).toHaveLength(23);
  });

  it('returns null for unknown or empty input', () => {
    expect(getDistrictCentroid('9999')).toBeNull();
    expect(getDistrictCentroid('02')).toBeNull(); // shorthand must be normalised first
    expect(getDistrictCentroid('')).toBeNull();
    expect(getDistrictCentroid(null)).toBeNull();
    expect(getDistrictCentroid(undefined)).toBeNull();
  });

  it('places every centroid inside Vienna\'s bounding box', () => {
    for (const [bezirk, { lat, lon }] of Object.entries(DISTRICT_CENTROIDS)) {
      expect(lat).toBeGreaterThan(48.1);
      expect(lat).toBeLessThan(48.35);
      expect(lon).toBeGreaterThan(16.15);
      expect(lon).toBeLessThan(16.6);
      expect(bezirk).toMatch(/^1\d{2}0$/);
    }
  });
});

it('keeps every district-only pin inside its own map boundary', () => {
  const { features } = JSON.parse(readFileSync('public/vienna-districts.geojson', 'utf8')) as FeatureCollection<Polygon>;
  expect(features).toHaveLength(23);
  for (const { properties, geometry } of features) {
    const code = properties!.bezirk;
    const { lat, lon } = DISTRICT_CENTROIDS[code];
    // Count edge crossings along a ray to the east, including interior rings.
    let inside = false;
    for (const ring of geometry.coordinates) {
      for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1];
        const [x2, y2] = ring[i];
        if ((y1 > lat) !== (y2 > lat) && lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) inside = !inside;
      }
    }
    expect({ code, inside }).toEqual({ code, inside: true });
  }
});
