'use client';

import { usePathname } from 'next/navigation';

export function LegalLinks({ de = false }: { de?: boolean }) {
  const path = de ? '/legal?lang=de' : '/legal';
  return <>
    <a href={path + '#privacy'}>{de ? 'Datenschutz & Cookies' : 'Privacy & cookies'}</a>
    <a href={path + '#terms'}>{de ? 'Nutzungsbedingungen' : 'Terms of use'}</a>
    <a href={path + '#imprint'}>{de ? 'Impressum' : 'Legal notice'}</a>
  </>;
}

export function LegalFooter() {
  const path = usePathname();
  if (path === '/' || path === '/de' || path === '/dashboard/map') return null;
  return <footer className="legal-footer">
    <div className="wrap">
      <p>Check prices and availability with the advertiser. Estimates are for guidance only.</p>
      <LegalLinks />
    </div>
  </footer>;
}
