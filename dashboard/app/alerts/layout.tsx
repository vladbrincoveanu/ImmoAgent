import { pageInfo } from '@/lib/site';

export const metadata = pageInfo('/alerts', 'Vienna co-op apartment alerts', 'Set free alerts for new Vienna co-op flats, direct rentals and private transfers.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
