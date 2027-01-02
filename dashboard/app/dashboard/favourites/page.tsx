import type { Metadata } from 'next';
import Homes from './Homes';

export const metadata: Metadata = {
  title: 'Favourite homes for sale',
  robots: { index: false, follow: false },
  referrer: 'same-origin',
};

export default function FavouritesPage() {
  return <Homes />;
}
