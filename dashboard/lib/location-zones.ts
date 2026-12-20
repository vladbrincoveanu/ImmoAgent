import { assess, height, profileKeys, total, width, type Zone } from './location-score';
import { readAddressIndex } from './vienna-index';

// Next runs this at build time. Keep the entrance register on the server.
export function buildZones(): Zone[] {
  const { streets } = readAddressIndex();
  const cells = new Map<string, { lat: number; lon: number; code: string; distance: number }>();
  for (const [street, houses] of Object.entries(streets)) {
    for (const [number, coords] of Object.entries(houses as Record<string, [number, number]>)) {
      if (!number) continue; // Street median
      const [lat, lon] = coords;
      const y = lat / height, x = lon / width;
      // The closest centre is in one of the two rows bracketing the entrance.
      const candidate = (row: number) => {
        const shift = (row % 2) / 2;
        const col = Math.round(x - shift) + shift;
        return { row, col, distance: (x - col) ** 2 + 0.75 * (y - row) ** 2 };
      };
      const a = candidate(Math.floor(y)), b = candidate(Math.ceil(y));
      const { row, col, distance } = a.distance < b.distance ? a : b;
      const id = row + '/' + col;
      // Label boundary cells with the postcode of the most central entrance.
      if ((cells.get(id)?.distance ?? Infinity) > distance) {
        cells.set(id, { lat: +(row * height).toFixed(6), lon: +(col * width).toFixed(6), code: street.slice(0, 4), distance });
      }
    }
  }
  return Array.from(cells.values(), cell => {
    const { scores } = assess(cell);
    return [cell.lat, cell.lon, cell.code, ...profileKeys.map(p => total(scores, p))];
  });
}
