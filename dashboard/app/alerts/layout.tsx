import { pageInfo, proName } from '@/lib/site';

export const metadata = pageInfo('/alerts', 'Vienna co-op apartment alerts', `Get email or Telegram alerts for Vienna co-op rentals and private transfers with ${proName}.`);

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
