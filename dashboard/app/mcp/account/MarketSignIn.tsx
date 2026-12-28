'use client';

import { MemberSignIn } from '@/components/AlertAccess';

export function MarketSignIn({ district }: { district: string }) {
  return <MemberSignIn market label="Open market dashboard"
    onAccess={() => window.location.assign('/dashboard/taken' + (district && '?district=' + district))} />;
}
