import type { PriceCut } from '../price-cuts';
import { districts } from '../district-names';

export type Comparison = {
  mode: 'flat'; price: number; date: string;
  list: { no: number; id: string; area: number; rooms: number; source: string }[];
};
export type Story = Comparison | { mode: 'ride'; minutes: number; days: number; extra: 'Ein Zimmer mehr' };

// Preserve the report's ranking. Skip repeat districts and comparisons
// whose displayed areas are identical. Never fall back to last week's data.
export function comparison(cuts: PriceCut[], loadedAt: number): Comparison | null {
  const groups = new Map<number, Comparison['list']>();
  for (const { id, price, postcode, area, rooms, source } of cuts) {
    const no = (Number(postcode) - 1000) / 10;
    if (!districts[no - 1] || !source || !Number.isSafeInteger(price) || price <= 0 ||
        !Number.isFinite(area) || area <= 0 || !Number.isFinite(rooms) || rooms <= 0) continue;
    const list = groups.get(price) ?? [];
    const size = Math.round(area * 100) / 100;
    if (list.some(home => home.no === no || home.area === size)) continue;
    list.push({ id, no, area: size, rooms, source });
    if (list.length === 3) {
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(loadedAt);
      return { mode: 'flat', price, date, list: list.sort((a, b) => a.area - b.area) };
    }
    groups.set(price, list);
  }
  return null;
}

const n = (value: number) => value.toLocaleString('de-DE', { maximumFractionDigits: 2 });

export function caption(story: Story) {
  if (story.mode === 'ride') {
    const { minutes, days, extra } = story;
    const total = minutes * 2 * days;
    const hours = Math.floor(total / 60);
    const duration = [hours && hours + ' Std.', total % 60 && total % 60 + ' Min.'].filter(Boolean).join(' ');
    return extra + '. Dafür jede Woche ' + duration + ' länger unterwegs. Würdest du umziehen?\n\n' +
      'Rechenbeispiel für Wien\n' + minutes + ' Min. mehr pro Strecke × 2 Fahrten × ' +
      days + (days === 1 ? ' Bürotag' : ' Bürotage') + ' = ' + total + ' Min. pro Woche.\n\n#Wien #Pendeln #Wohnungssuche';
  }
  const { price, date, list } = story;
  const homes = list.map(h => h.no + '. ' + districts[h.no - 1] + ' · ' + n(h.area) + ' m² · ' + n(h.rooms) + ' Zimmer');
  const sources = [...new Set(list.map(h => h.source))].join(', ');
  return n(list[2].area - list[0].area) + ' m² Unterschied bei gleichem Preis. Wo würdest du einziehen?\n\n' +
    'Drei Wiener Wohnungen waren um je ' + n(price) + ' € inseriert.\n\n' + homes.join('\n') +
    '\n\nEinzelne Angebotspreise, Stand ' + date.split('-').reverse().join('.') + '. Quellen · ' + sources +
    '.\n\n#WohnungskaufWien #WienerBezirke #Wien';
}
