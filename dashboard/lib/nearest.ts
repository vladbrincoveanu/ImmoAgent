const radians = Math.PI / 180;
const radius = 6_371_000;

// On the unit sphere, the shortest chord also has the shortest surface arc.
// Prepare the stop positions once, then convert just the nearest distance.
export function position(lat: number, lon: number) {
  const scale = Math.cos(lat * radians);
  return { x: scale * Math.cos(lon * radians), y: scale * Math.sin(lon * radians), z: Math.sin(lat * radians) };
}

type Position = ReturnType<typeof position>;

export function nearest<T extends Position & { name: string }>(home: Position, points: T[]) {
  if (!points.length) throw new Error('Empty Vienna point index');
  let closest = points[0];
  let best = Infinity;
  for (const stop of points) {
    const squared = (home.x - stop.x) ** 2 + (home.y - stop.y) ** 2 + (home.z - stop.z) ** 2;
    if (squared < best) {
      closest = stop;
      best = squared;
    }
  }
  const metres = 2 * radius * Math.asin(Math.sqrt(best) / 2);
  return { point: closest, distance_m: Math.round(metres) };
}
