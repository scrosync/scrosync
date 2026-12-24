import type { Metadata } from 'next';
import { Manrope } from 'next/font/google';
import { SITE_URL } from '@/lib/site';
import './globals.css';

const manrope = Manrope({
  subsets: ['latin'],
  variable: '--font-manrope',
});

const title = 'ScroSync: one watch history for every screen';
const description =
  'See what you watched on Netflix, Prime Video, JioHotstar, Apple TV+, Crunchyroll and YouTube in one library. In sync with Plex, Jellyfin, Emby, Stremio and Trakt. 7 days free, or self-host it.';

export const metadata: Metadata = {
  metadataBase: SITE_URL ? new URL(SITE_URL) : undefined,
  title: { default: title, template: '%s | ScroSync' },
  description,
  openGraph: { type: 'website', siteName: 'ScroSync', title, description },
  twitter: { card: 'summary_large_image' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={manrope.variable}>
      <body className="min-h-screen bg-bg font-sans text-text antialiased">{children}</body>
    </html>
  );
}
