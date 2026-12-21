import {
  ArrowUpRight,
  Check,
  ChevronDown,
  CreditCard,
  Download,
  Heart,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { ButtonLink, Eyebrow, Pill } from '@/components/ui';
import { APP_URL, DOCS_URL, GITHUB_URL, SELF_HOSTED_DOCS_URL, SPONSORS_URL } from '@/lib/site';

export const metadata = {
  title: 'Pricing — ScroSync',
  description:
    'One ScroSync plan. 7-day free trial, annual or monthly on the web, or monthly on iOS and Android. Self-host for free.',
};

const hostedFeatures = [
  'Private Hybrid + Strict E2EE modes',
  'All streaming-service adapters on-device',
  'Server connectors: Jellyfin, Emby, Plex',
  'Trackers: Trakt, SIMKL, AniList',
  'Stremio addon, webhooks & Scrobble API',
  'Encrypted credential sync (OpenBao Transit)',
  'One library across iOS, Android and web',
  'Import / export, backup and account deletion',
];

const faqs = [
  {
    q: 'Is there a free hosted tier?',
    a: 'No. Hosted ScroSync has a 7-day free trial only. Self-hosting is free forever.',
  },
  {
    q: 'Can I subscribe on mobile?',
    a: 'Yes. Mobile pricing is shown only inside the iOS and Android apps and is billed by Apple / Google. Web uses Dodo Payments in USD or INR.',
  },
  {
    q: 'Is it one plan?',
    a: 'Yes. Every paid option gives the same ScroSync Hosted features. Only the billing channel and cadence differ.',
  },
  {
    q: 'What happens after the trial?',
    a: 'Choose a plan before the trial ends to keep hosted sync and connectors running. Without a plan, hosted data access stops; account deletion, export and billing stay available. Cancel anytime from the app store subscription settings or the web billing portal. Cancellation stops the next renewal; hosted access continues until the end of the paid period.',
  },
  {
    q: 'What is the refund policy?',
    a: 'All payments are non-refundable, including monthly, annual and lifetime purchases. Cancelling stops billing for the next cycle; it does not refund the current period. Mobile billing and refunds follow Apple / Google policies.',
  },
  {
    q: 'How does lifetime work?',
    a: '$59 / ₹4,999 one-time on the web via Dodo Payments. It unlocks ScroSync Hosted for the lifetime of the account under fair use; no recurring fee. Mobile lifetime is shown in the app.',
  },
  {
    q: 'Can I self-host for free?',
    a: 'Yes. Run the Docker Compose stack with Postgres, OpenBao and the GraalVM native server on your own machine or VPS.',
  },
  {
    q: 'Is self-hosted different?',
    a: 'No feature gate. Self-hosted includes connectors, Stremio, webhooks and Scrobble API; you run the infrastructure.',
  },
];

export default function Pricing() {
  return (
    <main className="overflow-x-clip">
      <header className="sticky top-0 z-50 border-b border-border bg-bg/85 backdrop-blur-xl">
        <nav className="mx-auto flex h-[76px] max-w-[1440px] items-center justify-between px-6 lg:px-24">
          <a href="/" className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-accent text-onaccent">
              <RefreshCw aria-hidden className="size-5" strokeWidth={2.6} />
            </span>
            <span className="text-2xl font-extrabold tracking-tight">ScroSync</span>
          </a>
          <div className="hidden items-center gap-8 text-[15px] font-semibold text-muted lg:flex">
            <a href="/#features" className="transition-colors hover:text-text">
              Features
            </a>
            <a href="/#how" className="transition-colors hover:text-text">
              How it works
            </a>
            <a href="/#integrations" className="transition-colors hover:text-text">
              Integrations
            </a>
            <a href="/pricing" className="text-text">
              Pricing
            </a>
            <a href={DOCS_URL} className="transition-colors hover:text-text">
              Docs
            </a>
          </div>
          <div className="flex items-center gap-5">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="hidden text-[15px] font-semibold text-text transition-colors hover:text-accent sm:block"
            >
              GitHub
            </a>
            <ButtonLink href={APP_URL} icon={Download} className="h-11 px-5 text-sm">
              Start trial
            </ButtonLink>
          </div>
        </nav>
      </header>

      <section className="relative isolate">
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-0 -z-10 size-[720px] -translate-x-1/2 -translate-y-1/3 rounded-full bg-accent/[0.08] blur-3xl"
        />
        <div className="mx-auto max-w-[1248px] px-6 pb-16 pt-16 text-center sm:pt-20">
          <Eyebrow center>Pricing</Eyebrow>
          <h1 className="mx-auto mt-6 max-w-[760px] text-4xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
            One plan. <span className="text-accent">All features.</span>
          </h1>
          <p className="mx-auto mt-5 max-w-[620px] text-lg leading-8 text-muted">
            Start with a 7-day free trial. No free hosted tier. Self-host for free, forever.
          </p>

          <div className="mt-16 grid gap-6 text-left lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <article className="rounded-[28px] border border-border bg-surface p-6 shadow-[0_24px_70px_rgba(0,0,0,0.25)] sm:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-accent/15 px-3 py-1 text-[11px] font-bold tracking-[0.12em] text-accent uppercase">
                      Hosted
                    </span>
                    <span className="rounded-full bg-good/15 px-3 py-1 text-[11px] font-bold tracking-[0.12em] text-good uppercase">
                      7-day free trial
                    </span>
                  </div>
                  <h2 className="mt-4 text-3xl font-extrabold tracking-tight">ScroSync Hosted</h2>
                  <p className="mt-2 max-w-[520px] text-sm leading-6 text-muted">
                    We run the server, Postgres, OpenBao KMS and updates. You just sign in and watch.
                  </p>
                </div>
                <Pill icon={ShieldCheck} className="hidden sm:inline-flex">
                  Cancel anytime
                </Pill>
              </div>

              <div className="mt-8 grid gap-3 md:grid-cols-2">
                <div className="relative flex flex-col rounded-2xl border-[1.5px] border-accent bg-surface2 p-5">
                  <span className="absolute -top-3 left-4 rounded-full bg-accent px-2.5 py-1 text-[10px] font-extrabold tracking-wide text-onaccent uppercase">
                    Best value
                  </span>
                  <p className="text-[11px] font-bold tracking-[0.12em] text-accent uppercase">Web · Annual</p>
                  <p className="mt-4 text-4xl font-extrabold tracking-tight">
                    $10<span className="text-base font-semibold text-muted">/year</span>
                  </p>
                  <p className="mt-1 text-sm font-semibold text-text">₹899/year</p>
                  <p className="mt-2 text-xs text-muted">~$0.83/month · billed yearly by Dodo Payments</p>
                  <ButtonLink href={APP_URL} icon={Sparkles} className="mt-6 w-full">
                    Start 7-day trial
                  </ButtonLink>
                </div>

                <div className="flex flex-col rounded-2xl border border-border bg-surface p-5">
                  <p className="text-[11px] font-bold tracking-[0.12em] text-muted uppercase">Web · Monthly</p>
                  <p className="mt-4 text-4xl font-extrabold tracking-tight">
                    $1.50<span className="text-base font-semibold text-muted">/month</span>
                  </p>
                  <p className="mt-1 text-sm font-semibold text-text">₹149/month</p>
                  <p className="mt-2 text-xs text-muted">Flexible monthly · billed by Dodo Payments</p>
                  <ButtonLink href={APP_URL} variant="outline" className="mt-6 w-full">
                    Start 7-day trial
                  </ButtonLink>
                </div>
              </div>

              <div className="mt-3 flex flex-col gap-4 rounded-2xl border border-accent/35 bg-accent/[0.06] p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-[11px] font-bold tracking-[0.12em] text-accent uppercase">Lifetime · one-time</p>
                  <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-4xl font-extrabold tracking-tight">$59</span>
                    <span className="text-sm font-semibold text-muted">one-time · ₹4,999 one-time</span>
                  </p>
                  <p className="mt-1.5 text-xs leading-5 text-muted">
                    Pay once, keep hosted access. Same features and fair use. Mobile pricing is shown only in the app.
                  </p>
                </div>
                <div className="shrink-0 sm:w-[190px]">
                  <ButtonLink href={APP_URL} icon={Sparkles} className="w-full">
                    Get lifetime
                  </ButtonLink>
                  <p className="mt-2 text-center text-[11px] text-muted">Web via Dodo Payments</p>
                </div>
              </div>

              <div className="mt-8 grid gap-x-8 gap-y-3 border-t border-border pt-7 sm:grid-cols-2">
                {hostedFeatures.map((feature) => (
                  <div key={feature} className="flex items-start gap-2.5 text-sm text-text">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-good" strokeWidth={2.6} />
                    <span>{feature}</span>
                  </div>
                ))}
              </div>

              <p className="mt-7 text-xs leading-5 text-muted">
                One plan, all features. Fair use for personal accounts. Cancel anytime; no refunds. Cancellation stops
                the next renewal and access continues until the end of the paid period. Prices shown in USD/INR; app stores
                set local currency and tax-inclusive prices. Mobile subscriptions must be managed through the App Store or Google Play.
              </p>
            </article>

            <article className="flex flex-col rounded-[28px] border border-border bg-surface p-6 sm:p-8">
              <div className="flex items-center justify-between gap-3">
                <span className="rounded-full bg-surface2 px-3 py-1 text-[11px] font-bold tracking-[0.12em] text-muted uppercase">
                  Self-hosted
                </span>
                <span className="flex size-11 items-center justify-center rounded-2xl bg-accent/15 text-accent">
                  <Server aria-hidden className="size-5" strokeWidth={2.2} />
                </span>
              </div>
              <h2 className="mt-5 text-3xl font-extrabold tracking-tight">Your server, your rules</h2>
              <p className="mt-3 text-sm leading-6 text-muted">
                Free forever. Run the GraalVM native server with Postgres and OpenBao Transit on your own machine or VPS.
              </p>
              <p className="mt-8 flex items-end gap-2">
                <span className="text-5xl font-extrabold tracking-tight">$0</span>
                <span className="pb-1.5 text-sm font-semibold text-muted">forever</span>
              </p>
              <ul className="mt-7 space-y-3 text-sm">
                {[
                  'All connectors, webhooks, Stremio and Scrobble API',
                  'OpenBao Transit KMS included in the stack',
                  'Any reverse proxy or bundled Caddy',
                  'No vendor account, no subscription',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-good" strokeWidth={2.6} />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-auto grid gap-3 pt-9">
                <ButtonLink href={SELF_HOSTED_DOCS_URL} icon={ArrowUpRight} className="w-full">
                  Self-host guide
                </ButtonLink>
                <a
                  href={SPONSORS_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-accent/40 bg-accent/10 px-5 text-[15px] font-bold text-accent transition-colors hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Heart aria-hidden className="size-[18px]" strokeWidth={2.2} />
                  Sponsor on GitHub
                </a>
                <p className="text-center text-xs text-muted">Self-hosting is free. Sponsorship keeps the project alive.</p>
              </div>
            </article>
          </div>
        </div>
      </section>

      <section className="border-t border-border bg-surface/40">
        <div className="mx-auto grid max-w-[1248px] gap-10 px-6 py-16 lg:grid-cols-[0.8fr_1.2fr] lg:px-0">
          <div>
            <Eyebrow>Questions</Eyebrow>
            <h2 className="mt-5 text-3xl font-extrabold tracking-tight sm:text-4xl">Simple answers.</h2>
            <p className="mt-4 max-w-[380px] text-[15px] leading-7 text-muted">
              Need installation details or integration docs? Everything is in the docs.
            </p>
            <a
              href={DOCS_URL}
              className="mt-6 inline-flex items-center gap-1.5 text-sm font-bold text-accent hover:text-[#ffc95a]"
            >
              Read the docs <ArrowUpRight aria-hidden className="size-4" strokeWidth={2.2} />
            </a>
          </div>
          <div className="divide-y divide-border rounded-3xl border border-border bg-surface">
            {faqs.map((faq) => (
              <details key={faq.q} className="group px-5 py-4 sm:px-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] font-bold [&::-webkit-details-marker]:hidden">
                  {faq.q}
                  <ChevronDown
                    aria-hidden
                    className="size-5 shrink-0 text-muted transition-transform group-open:rotate-180"
                    strokeWidth={2.2}
                  />
                </summary>
                <p className="mt-3 pr-8 text-sm leading-6 text-muted">{faq.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-[1440px] flex-col items-center justify-between gap-6 px-6 py-10 text-center sm:flex-row sm:text-left lg:px-24">
          <div>
            <div className="flex items-center justify-center gap-3 sm:justify-start">
              <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-onaccent">
                <RefreshCw aria-hidden className="size-4" strokeWidth={2.6} />
              </span>
              <span className="text-xl font-extrabold">ScroSync</span>
            </div>
            <p className="mt-3 text-sm text-muted">One watch history. Every screen.</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-sm font-semibold text-muted">
            <a href="/" className="hover:text-text">
              Home
            </a>
            <a href={DOCS_URL} className="hover:text-text">
              Docs
            </a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-text">
              GitHub
            </a>
            <a
              href={SPONSORS_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-accent hover:text-[#ffc95a]"
            >
              <Heart aria-hidden className="size-4" strokeWidth={2.2} /> Sponsor
            </a>
          </div>
        </div>
        <div className="mx-auto flex max-w-[1440px] items-center gap-2 border-t border-border px-6 py-5 text-xs text-muted lg:px-24">
          © 2026 ScroSync · Self-hosted watch sync · <CreditCard aria-hidden className="size-3" /> Web via Dodo
          Payments · Mobile via App Store / Google Play
        </div>
      </footer>
    </main>
  );
}
