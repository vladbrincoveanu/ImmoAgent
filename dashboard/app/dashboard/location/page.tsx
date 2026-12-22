import { redirect } from 'next/navigation';
import { pageInfo, showLocation } from '@/lib/site';
import { buildZones } from '@/lib/location-zones';
import { searchLocations } from '@/lib/location-search';
import { LocationExplorer } from './LocationExplorer';

export const metadata = pageInfo('/dashboard/location', 'Vienna location score',
  'Rate a Vienna address for everyday life, family, study or commuting. Explore nearby services and air quality on a city heat map.');

export default function LocationPage() {
  if (!showLocation) redirect('/dashboard/map');
  const [example] = searchLocations('Karlsplatz 13, 1040 Wien').matches;
  return <LocationExplorer zones={buildZones()} example={example} />;
}
