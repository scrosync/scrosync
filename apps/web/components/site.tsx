import { Menu } from './menu';
import { ButtonLink } from './ui';
import { CONTACT_EMAIL, DOCS_URL, GITHUB_URL, SPONSORS_URL, TRIAL_URL } from '@/lib/site';

const NAV = [
  ['Services', '/#services'],
  ['Sync', '/#sync'],
  ['Privacy', '/#privacy'],
  ['Pricing', '/pricing'],
  ['Self-host', '/#self-host'],
  ['Docs', DOCS_URL],
] as const;

function Logo() {
  return (
    <a href="/" className="flex items-center gap-2.5 rounded-lg text-xl font-extrabold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icon.svg" alt="" width={32} height={32} />
      ScroSync
    </a>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-bg/95 backdrop-blur">
      <div className="mx-auto flex h-[72px] max-w-[1240px] items-center justify-between gap-4 px-5 sm:px-8">
        <Logo />
        <nav aria-label="Main" className="hidden gap-8 text-base font-medium text-muted lg:flex">
          {NAV.map(([label, href]) => (
            <a key={label} href={href} className="py-2 transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-accent">
              {label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <ButtonLink href={TRIAL_URL} size="sm" className="max-sm:hidden">
            Start free trial
          </ButtonLink>
          <Menu links={NAV} />
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  const links: [string, string | null][] = [
    ['Pricing', '/pricing'],
    ['Docs', DOCS_URL],
    ['GitHub', GITHUB_URL],
    ['Sponsor', SPONSORS_URL],
    ['Privacy policy', '/privacy'],
    ['Terms', '/terms'],
    ['Contact', CONTACT_EMAIL ? `mailto:${CONTACT_EMAIL}` : null],
  ];
  return (
    <footer className="border-t border-border">
      <div className="mx-auto max-w-[1240px] px-5 py-12 sm:px-8">
        <div className="flex flex-col gap-8 lg:flex-row lg:items-center lg:justify-between">
          <Logo />
          <ul className="flex flex-wrap gap-x-7 gap-y-1 text-base text-muted">
            {links.map(([label, href]) =>
              href ? (
                <li key={label}>
                  <a href={href} className="inline-block py-2 hover:text-text focus-visible:outline-2 focus-visible:outline-accent">
                    {label}
                  </a>
                </li>
              ) : null,
            )}
          </ul>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/tmdb-logo.png" alt="TMDB" width={154} height={20} loading="lazy" className="mt-10" />
        <p className="mt-4 max-w-[92ch] text-sm leading-6 text-muted">
          Screenshots show a sample library. ScroSync is not affiliated with the services, apps and trackers named on this site. Their names belong to their
          owners. This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. TV data from TVmaze and
          summaries from Wikipedia are licensed under CC BY-SA 4.0.
        </p>
      </div>
    </footer>
  );
}
