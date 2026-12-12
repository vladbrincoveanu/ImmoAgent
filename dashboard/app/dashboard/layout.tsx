import { pageInfo } from '@/lib/site';

export const metadata = pageInfo('/dashboard', 'Vienna apartments for sale', 'Search apartments for sale in Vienna by budget, district, commute and estimated equity.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
