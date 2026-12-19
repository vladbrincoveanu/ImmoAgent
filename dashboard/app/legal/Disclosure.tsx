'use client';

import { useActionState, type ReactElement } from 'react';

export function Disclosure({ action, label, permalink }: {
  action: () => Promise<ReactElement | null>;
  label: string;
  permalink: string;
}) {
  const [details, submit, pending] = useActionState<ReactElement | null>(action, null, permalink);
  return <div aria-live="polite">
    {details ?? <form action={submit}><button disabled={pending}>{label}</button></form>}
  </div>;
}
