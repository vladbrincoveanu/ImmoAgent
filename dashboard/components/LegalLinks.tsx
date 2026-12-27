'use client';

import { usePathname } from 'next/navigation';

export function LegalLinks({ de = false }: { de?: boolean }) {
  const path = de ? '/legal?lang=de' : '/legal';
  return <>
    <a href="/withdraw" lang="de">Vertrag widerrufen</a>
    <a href={path + '#privacy'}>{de ? 'Datenschutz & Cookies' : 'Privacy & cookies'}</a>
    <a href={path + '#terms'}>{de ? 'Nutzungsbedingungen' : 'Terms of use'}</a>
    <a href={path + '#imprint'}>{de ? 'Impressum' : 'Legal notice'}</a>
  </>;
}

export function LegalFooter() {
  const path = usePathname();
  if (path === '/' || path === '/de' || path === '/dashboard/map') return null;
  const de = path.startsWith('/de/');
  return <footer className="legal-footer" lang={de ? 'de-AT' : 'en'}>
    <div className="wrap">
      <p>{de ? 'Bitte prüfe Preise und Verfügbarkeit beim Anbieter.' : 'Check prices and availability with the advertiser. Estimates are for guidance only.'}</p>
      <LegalLinks de={de} />
    </div>
  </footer>;
}
