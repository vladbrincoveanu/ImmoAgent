'use client';

import { useActionState, type ReactElement } from 'react';

export function Disclosure({ action, label, de }: {
  action: () => Promise<ReactElement | null>;
  label: string;
  de: boolean;
}) {
  const permalink = de ? '/legal?lang=de#imprint' : '/legal#imprint';
  // Keep the original server action for native form posts. Catch transport failures in the browser.
  const reveal = typeof window === 'undefined' ? action : () => action().catch(() => null);
  const [details, submit, pending] = useActionState<ReactElement | null | undefined>(reveal, undefined, permalink);
  return <div aria-live="polite">
    {details ?? <form action={submit}><button disabled={pending}>{label}</button></form>}
    {details === null && !pending && <p role="alert">{de
      ? 'Laden fehlgeschlagen. Bitte erneut versuchen.'
      : 'Could not load these details. Please try again.'}</p>}
  </div>;
}
