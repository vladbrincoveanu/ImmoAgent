import { pageInfo } from '@/lib/site';

export const metadata = pageInfo('/dashboard/map', 'Vienna apartment map', 'View Vienna apartments, co-op flats, transit and schools on an interactive map.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
