'use client';

import { useTheme } from 'next-themes';
import { useEffect } from 'react';

export function ThemeToggle({ german }: { german: boolean }) {
  const { resolvedTheme, setTheme } = useTheme();
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolvedTheme === 'dark' ? '#000000' : '#ffffff');
  }, [resolvedTheme]);

  // CSS picks the icon and label before hydration, including on a saved theme.
  return (
    <button className="theme-toggle" type="button" onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}>
      <span className="dark:hidden">
        <span className="sr-only">{german ? 'Schwarzen Modus einschalten' : 'Switch to black mode'}</span>
        <svg width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
        </svg>
      </span>
      <span className="hidden dark:block">
        <span className="sr-only">{german ? 'Hellen Modus einschalten' : 'Switch to light mode'}</span>
        <svg width="20" height="20" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeWidth="1.8" d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
        </svg>
      </span>
    </button>
  );
}
