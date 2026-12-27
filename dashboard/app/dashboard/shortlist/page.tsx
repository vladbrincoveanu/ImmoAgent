import type { Metadata } from 'next';
import Homes from './Homes';

export const metadata: Metadata = {
  title: 'Shortlist of homes for sale',
  robots: { index: false, follow: false },
  referrer: 'same-origin',
};

export default function ShortlistPage() {
  return <Homes />;
}
