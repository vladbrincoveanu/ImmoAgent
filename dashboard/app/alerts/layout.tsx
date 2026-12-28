import { pageInfo, proName } from '@/lib/site';

export const metadata = pageInfo('/alerts', 'Vienna co-op and home sale alerts', `Get free daily emails for new homes for sale or set an alert for co-op rentals and private transfers. ${proName} adds Telegram and more searches.`);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
