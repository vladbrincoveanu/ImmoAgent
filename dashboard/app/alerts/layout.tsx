import { pageInfo, proName } from '@/lib/site';

export const metadata = pageInfo('/alerts', 'Vienna co-op apartment alerts', `Get a free email alert for Vienna co-op rentals or private transfers. ${proName} adds Telegram and more searches.`);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
