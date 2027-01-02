import { brand, site } from '@/lib/site';
import type { Metadata } from 'next';
import '@fontsource-variable/outfit';
import './globals.css';
import { LegalFooter } from '@/components/LegalLinks';
import { AccountStatus } from '@/components/AccountStatus';
import { ThemeProvider } from '@/components/ThemeProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { WebAnalytics } from '@/components/WebAnalytics';
import { posthogEnabled } from '@/lib/posthog';
import { restoreScript } from '@/lib/filter-memory';

export const metadata: Metadata = {
  metadataBase: new URL(site),
  referrer: 'strict-origin',
  verification: { google: process.env.GOOGLE_SITE_VERIFICATION },
  title: { default: `${brand} · Apartments in Vienna`, template: `%s · ${brand}` },
  applicationName: brand,
  description: 'Search for apartments to buy and co-op flats to rent across all 23 districts of Vienna.',
  openGraph: {
    siteName: brand,
    title: `${brand} · Apartments in Vienna`,
    description: 'Compare purchase prices and co-op rents by district in Vienna.',
    images: ['/vienna.webp'],
    type: 'website',
  },
  twitter: { card: 'summary_large_image' },
  other: { 'page-type': 'software', 'site-kind': 'software' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html suppressHydrationWarning lang="en" data-type="software" data-radius="soft">
      <body>
        <script dangerouslySetInnerHTML={{ __html: restoreScript }} />
        <ThemeProvider>
          <AccountStatus>
            <SiteHeader />
            <WebAnalytics optional={posthogEnabled()} />
            {children}
            <LegalFooter />
          </AccountStatus>
        </ThemeProvider>
      </body>
    </html>
  );
}
