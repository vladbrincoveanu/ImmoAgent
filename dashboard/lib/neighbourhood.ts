import type { Places, Transit } from './types';

export const priorities = { daily: 'Daily life', transit: 'Transit', kids: 'With kids' };
export type Priority = keyof typeof priorities;

export function initialPriority(profile?: string | null): Priority {
  if (profile === 'growing_family') return 'kids';
  if (profile === 'urban_professional' || profile === 'eco_conscious') return 'transit';
  return 'daily';
}

// Product defaults in straight-line metres. These are proximity checks, not
// walking routes, service frequency or official city standards.
export const limits = {
  park: 500, pharmacy: 600, primary_school: 800, playground: 500,
  bus: 350, metro: 800, tram: 400,
};

const access = {
  daily: ['Good daily access', 'Mixed daily access', 'Longer trips for daily needs'],
  transit: ['Good transit access', 'Some transit options nearby', 'Transit stops are farther out'],
  kids: ['School and play areas close by', 'Mixed access for school and play', 'Longer trips for school and play'],
};

const nextStep = {
  daily: 'Walk the route at rush hour to check crossings and traffic noise.',
  transit: 'Check the timetable for your usual trip home.',
  kids: 'Try the school route at drop-off time and check enrollment separately.',
};

function list(items: string[]) {
  return items.length < 3 ? items.join(' & ') : items[0] + ', ' + items.slice(1).join(' & ');
}

export function neighbourhoodFit(places: Places, transit: Transit, priority: Priority) {
  const metro = transit.metro.distance_m <= limits.metro;
  const tram = transit.tram.distance_m <= limits.tram;
  const bus = transit.bus.distance_m <= limits.bus;
  const park = places.park.distance_m <= limits.park;
  const mode = metro ? 'U-Bahn' : tram ? 'tram' : bus ? 'bus' : 'transit';
  const checks = {
    daily: [
      [mode, metro || tram || bus], ['park', park], ['pharmacy', places.pharmacy.distance_m <= limits.pharmacy],
    ],
    transit: [['U-Bahn', metro], ['tram', tram], ['bus', bus]],
    kids: [
      ['primary school', places.primary_school.distance_m <= limits.primary_school],
      ['playground', places.playground.distance_m <= limits.playground], ['park', park],
    ],
  } as const;
  const near: string[] = [];
  const farther: string[] = [];
  for (const [label, close] of checks[priority]) (close ? near : farther).push(label);

  // A nearby bus is useful, but a long first leg to the U-Bahn matters even
  // when the park and pharmacy checks pass. Flag it without guessing a route.
  const verdict = access[priority][farther.length === 0 ? 0 : near.length ? 1 : 2];
  const positives = near.length ? list(near) + ' nearby' : '';
  const gaps = farther.length ? list(farther) + ' farther out'
    : priority === 'daily' && !metro ? 'U-Bahn farther out' : '';
  const line = [positives, gaps].filter(Boolean).join(' · ');
  return {
    verdict,
    summary: line.charAt(0).toUpperCase() + line.slice(1),
    tip: priority === 'daily' && !metro && (tram || bus)
      ? 'Check whether ' + (tram ? 'tram ' + transit.tram.lines : 'bus ' + transit.bus.lines) + ' works for your commute.'
      : nextStep[priority],
  };
}
