import { pageInfo } from '@/lib/site';

export const metadata = {
  ...pageInfo('/dashboard/taken', 'Vienna property market · Pro',
    'Compare listing times, asking prices and price reductions across Vienna’s 23 districts.'),
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
