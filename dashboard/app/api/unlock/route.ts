import { error } from '@/lib/mcp/access';

// Legacy shared passwords no longer represent a paid subscription.
export function POST() {
  return error(410, 'Open /alerts and sign in with your Pro management key.');
}
