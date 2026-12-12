import { pageInfo } from '@/lib/site';

export const metadata = pageInfo('/dashboard/taken', 'Vienna property listing activity', 'Review Vienna listings marked taken and average listing durations by district.');

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
