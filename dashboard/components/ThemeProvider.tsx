'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';

// next-themes sets the root class before first paint. Create the browser bar
// colour here so Next won't restore a static viewport colour at hydration.
const initialBarColor = `{
  const bar = document.createElement('meta');
  bar.name = 'theme-color';
  bar.content = document.documentElement.classList.contains('dark') ? '#000000' : '#ffffff';
  document.head.appendChild(bar);
}`;

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" disableTransitionOnChange>
      <script dangerouslySetInnerHTML={{ __html: initialBarColor }} />
      {children}
    </NextThemesProvider>
  );
}
