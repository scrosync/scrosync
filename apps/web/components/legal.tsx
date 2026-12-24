import { SiteFooter, SiteHeader } from './site';

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto max-w-[760px] px-5 py-16 sm:px-8 sm:py-24">
        <h1 className="text-4xl font-extrabold tracking-tight sm:text-6xl">{title}</h1>
        <p className="mt-5 text-muted">Last updated {updated}</p>
        <div className="mt-12 space-y-5 text-lg leading-8 text-[#c9c9cf] [&_h2]:pt-8 [&_h2]:text-2xl [&_h2]:font-extrabold [&_h2]:tracking-tight [&_h2]:text-text [&_li]:pl-1 [&_strong]:text-text [&_ul]:list-disc [&_ul]:space-y-3 [&_ul]:pl-5">
          {children}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
