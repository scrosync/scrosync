import {
  ArrowUpRight,
  Check,
  CircleCheck,
  CloudDownload,
  Download,
  EyeOff,
  FileDown,
  FileUp,
  Globe,
  Layers,
  Lock,
  MonitorPlay,
  MonitorSmartphone,
  Plug,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { PhoneHome, PhoneItem, PhoneLibrary } from '@/components/phones';
import { Poster } from '@/components/poster';
import { ButtonLink, CodePill, Eyebrow, Pill } from '@/components/ui';
import { DOCS_URL, GITHUB_URL, SPONSORS_URL, players, services } from '@/lib/site';

const steps = [
  {
    num: '01',
    icon: Plug,
    title: 'Connect your services',
    body: 'Sign in once inside the app or a browser tab. Read-only adapters collect your own history in place; cookies never leave the device.',
  },
  {
    num: '02',
    icon: Layers,
    title: 'ScroSync does the matching',
    body: 'Plays, progress, watchlist and ratings merge into one canonical library. The same title on two services becomes one entry.',
  },
  {
    num: '03',
    icon: MonitorPlay,
    title: 'Pick up anywhere',
    body: 'Open the app on iOS, Android or web, or keep watching in Stremio, Jellyfin, Plex, Emby, Kodi and mpv. Trackers stay in step too.',
  },
];

const checks = [
  ['One continue-watching shelf', 'Progress from Netflix, Prime Video, JioHotstar and your own library, merged.'],
  ['Watchlist and lists that travel', 'Save once, find it in the app, Stremio and your media server.'],
  ['Calendar of what is next', 'New episodes for the shows you follow, without opening five apps.'],
  ['Match review you control', 'Fix a wrong match in one tap; ScroSync remembers the correction.'],
];

const continueItems = [
  ['Harbor Lights', 'S2 · E5 · The Undertow', 62, 'Netflix', 0],
  ['The Long Orbit', 'Movie · 2h 14m', 38, 'Prime Video', 1],
  ['Paper Kingdoms', 'S1 · E3 · Ink and Iron', 81, 'Jellyfin', 2],
] as const;

export default function Home() {
  return (
    <main className="overflow-x-clip">
      {/* nav */}
      <header className="sticky top-0 z-50 border-b border-border bg-bg/85 backdrop-blur-xl">
        <nav className="mx-auto flex h-[76px] max-w-[1440px] items-center justify-between px-6 lg:px-24">
          <a href="#" className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-accent text-onaccent">
              <RefreshCw aria-hidden className="size-5" strokeWidth={2.6} />
            </span>
            <span className="text-2xl font-extrabold tracking-tight">ScroSync</span>
          </a>
          <div className="hidden items-center gap-9 text-[15px] font-semibold text-muted lg:flex">
            <a href="#features" className="transition-colors hover:text-text">
              Features
            </a>
            <a href="#how" className="transition-colors hover:text-text">
              How it works
            </a>
            <a href="#integrations" className="transition-colors hover:text-text">
              Integrations
            </a>
            <a href="#privacy" className="transition-colors hover:text-text">
              Privacy
            </a>
            <a href="/pricing" className="transition-colors hover:text-text">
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
            <ButtonLink href="#get-started" icon={Download} className="h-11 px-5 text-sm">
              Self-host
            </ButtonLink>
          </div>
        </nav>
      </header>

      {/* hero */}
      <section className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-10 right-[-10%] size-[760px] rounded-full bg-accent/[0.07] blur-3xl"
        />
        <div className="mx-auto grid max-w-[1440px] gap-14 px-6 pt-16 lg:grid-cols-[minmax(0,1fr)_390px] lg:gap-10 lg:px-24 lg:pt-24 xl:gap-24">
          <div className="max-w-[760px]">
            <Eyebrow>Self-hosted · Private · Yours</Eyebrow>
            <h1 className="mt-7 text-[52px] font-extrabold leading-[1.02] tracking-tight sm:text-[64px] lg:text-[64px] xl:text-[72px]">
              One watch history.
              <span className="block text-accent">Every screen.</span>
            </h1>
            <p className="mt-8 max-w-[560px] text-lg leading-8 text-muted sm:text-xl">
              ScroSync keeps your continue-watching progress, watchlist and ratings in step across every service
              you use — self-hosted, private and yours to keep.
            </p>
            <div className="mt-10 flex flex-col gap-3 sm:flex-row">
              <ButtonLink href="#get-started" icon={Rocket}>
                Self-host in minutes
              </ButtonLink>
              <ButtonLink href={DOCS_URL} variant="outline" icon={ArrowUpRight}>
                Read the docs
              </ButtonLink>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-7 gap-y-3 text-sm font-semibold text-muted">
              <span className="flex items-center gap-2">
                <ShieldCheck aria-hidden className="size-5 text-accent" strokeWidth={2.2} /> On-device adapters
              </span>
              <span className="flex items-center gap-2">
                <Lock aria-hidden className="size-5 text-accent" strokeWidth={2.2} /> Strict E2EE option
              </span>
              <span className="flex items-center gap-2">
                <Server aria-hidden className="size-5 text-accent" strokeWidth={2.2} /> Accounts stay on-device
              </span>
            </div>
            <dl className="mt-10 flex flex-wrap gap-x-12 gap-y-6">
              {[
                ['8', 'streaming services'],
                ['9', 'players & trackers'],
                ['1', 'unified library'],
              ].map(([num, label]) => (
                <div key={label}>
                  <dt className="text-3xl font-extrabold">{num}</dt>
                  <dd className="mt-1 text-sm text-muted">{label}</dd>
                </div>
              ))}
            </dl>
          </div>

          {/* phone visual */}
          <div className="relative hidden justify-center lg:flex xl:justify-end">
            <div aria-hidden className="absolute top-20 size-[560px] rounded-full bg-accent/[0.06] blur-3xl" />
            <div className="relative">
              <PhoneHome />
              <div className="absolute -left-24 top-36 flex w-[246px] items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3.5 shadow-[0_16px_40px_rgba(0,0,0,0.4)]">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-good/15 text-good">
                  <CircleCheck aria-hidden className="size-5" strokeWidth={2.2} />
                </span>
                <div>
                  <p className="text-sm font-bold">Synced from Netflix</p>
                  <p className="text-xs text-muted">2 min ago</p>
                </div>
              </div>
              <div className="absolute -right-12 top-[392px] w-[232px] rounded-2xl border border-border bg-surface px-4 py-3.5 shadow-[0_16px_40px_rgba(0,0,0,0.4)]">
                <p className="text-[11px] font-bold tracking-wider text-accent uppercase">JioHotstar</p>
                <p className="mt-1 text-sm font-semibold">S3 · E4 · 12 min left</p>
                <div className="mt-3 h-1 overflow-hidden rounded-full bg-border">
                  <div className="h-full w-[64%] rounded-full bg-accent" />
                </div>
              </div>
              <div className="absolute -left-16 bottom-10 flex w-[230px] items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3.5 shadow-[0_16px_40px_rgba(0,0,0,0.4)]">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
                  <Lock aria-hidden className="size-5" strokeWidth={2.2} />
                </span>
                <div>
                  <p className="text-sm font-bold">Strict E2EE ready</p>
                  <p className="text-xs text-muted">Your server can&apos;t read it</p>
                </div>
              </div>
            </div>
          </div>

          {/* mobile hero visual */}
          <div className="rounded-[28px] border border-border bg-surface p-5 lg:hidden">
            <Poster seed={0} className="h-[220px]">
              <div className="absolute inset-x-4 bottom-4">
                <p className="text-[10px] font-bold tracking-[0.16em] text-accent uppercase">Continue</p>
                <p className="mt-1 text-2xl font-extrabold text-white">Harbor Lights</p>
                <p className="mt-0.5 text-sm font-semibold text-white/85">S2 · E5 · The Undertow</p>
              </div>
            </Poster>
            <div className="mt-4 flex items-center gap-3">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
                <div className="h-full w-[62%] rounded-full bg-accent" />
              </div>
              <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-[13px] font-bold text-onaccent">
                <span className="size-0 border-y-[5px] border-l-[7px] border-y-transparent border-l-current" /> Resume
              </span>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3">
              {[
                ['Netflix · synced', '2 min ago'],
                ['JioHotstar · synced', '12 min ago'],
              ].map(([label, time]) => (
                <div key={label} className="rounded-2xl bg-surface2 p-3">
                  <CircleCheck aria-hidden className="size-4 text-good" strokeWidth={2.2} />
                  <p className="mt-2 text-[11px] font-bold">{label}</p>
                  <p className="text-[10px] text-muted">{time}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* services strip */}
        <div className="mt-20 border-y border-border py-10">
          <div className="mx-auto max-w-[1440px] space-y-6 px-6 lg:px-24">
            <div className="flex flex-wrap items-center gap-3">
              <p className="mr-3 w-full text-[11px] font-bold tracking-[0.18em] text-muted uppercase sm:w-auto">
                Continue watching from
              </p>
              {services.map((name) => (
                <Pill key={name} dot="#F5B841" className="h-[42px]">
                  {name}
                </Pill>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <p className="mr-3 w-full text-[11px] font-bold tracking-[0.18em] text-muted uppercase sm:w-auto">
                And self-hosted players
              </p>
              {players.slice(0, 7).map((name) => (
                <Pill
                  key={name}
                  dot={['Stremio', 'Jellyfin', 'Plex', 'Emby'].includes(name) ? '#4ADE80' : '#F5B841'}
                  className="h-9 text-[13px]"
                >
                  {name}
                </Pill>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* how it works */}
      <section id="how" className="mx-auto max-w-[1440px] px-6 py-24 lg:px-24">
        <Eyebrow>How it works</Eyebrow>
        <h2 className="mt-5 text-3xl font-extrabold tracking-tight sm:text-[44px]">
          Three steps to one watch history.
        </h2>
        <p className="mt-4 max-w-[760px] text-[17px] leading-7 text-muted">
          We never ask for your streaming passwords. Adapters run inside your own signed-in session.
        </p>
        <div className="mt-14 grid gap-6 md:grid-cols-3">
          {steps.map((step) => {
            const Icon = step.icon;
            return (
              <article
                key={step.num}
                className="flex min-h-[420px] flex-col rounded-3xl border border-border bg-surface p-8"
              >
                <div className="flex items-start justify-between">
                  <span className="text-[13px] font-extrabold tracking-[0.16em] text-accent">{step.num}</span>
                  <span className="flex size-12 items-center justify-center rounded-2xl bg-accent/15 text-accent">
                    <Icon aria-hidden className="size-6" strokeWidth={2.2} />
                  </span>
                </div>
                <h3 className="mt-5 text-2xl font-extrabold tracking-tight">{step.title}</h3>
                <p className="mt-4 text-[15px] leading-6 text-muted">{step.body}</p>
                <div className="mt-auto pt-8">
                  {step.num === '01' ? (
                    <div className="flex flex-col items-start gap-2.5">
                      {['Netflix', 'Prime Video', 'JioHotstar'].map((n) => (
                        <Pill key={n} dot="#F5B841" className="h-8 text-xs">
                          {n}
                        </Pill>
                      ))}
                    </div>
                  ) : null}
                  {step.num === '02' ? (
                    <ul className="space-y-2 text-sm font-semibold">
                      {['Harbor Lights · S2 E5', 'The Long Orbit', 'Northbound · S1 E8'].map((n, i) => (
                        <li key={n} className="flex items-center gap-3">
                          <Poster seed={i} className="h-7 w-6 rounded-md" />
                          <span className="truncate">{n}</span>
                          <Check aria-hidden className="ml-auto size-4 text-good" strokeWidth={2.6} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {step.num === '03' ? (
                    <div className="flex flex-wrap gap-2">
                      {['Web · iOS · Android', 'Stremio addon', 'Trakt · SIMKL · AniList'].map((n) => (
                        <Pill key={n} dot="#4ADE80" className="h-8 text-xs">
                          {n}
                        </Pill>
                      ))}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* showcase */}
      <section id="features" className="border-t border-border">
        <div className="mx-auto grid max-w-[1440px] items-center gap-16 px-6 py-24 lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)] lg:px-24">
          <div>
            <Eyebrow>The app</Eyebrow>
            <h2 className="mt-5 text-3xl font-extrabold leading-tight tracking-tight sm:text-[44px]">
              Your night, picked up where you left off.
            </h2>
            <p className="mt-5 max-w-[480px] text-[17px] leading-7 text-muted">
              Continue watching, Up next and This week — one calm home screen fed by every service you connect.
            </p>
            <ul className="mt-10 space-y-7">
              {checks.map(([title, sub]) => (
                <li key={title} className="flex gap-4">
                  <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-good/15 text-good">
                    <Check aria-hidden className="size-[18px]" strokeWidth={2.6} />
                  </span>
                  <div>
                    <p className="text-[17px] font-bold">{title}</p>
                    <p className="mt-1 max-w-[420px] text-sm leading-5 text-muted">{sub}</p>
                  </div>
                </li>
              ))}
            </ul>
            <ButtonLink href={DOCS_URL} variant="outline" icon={MonitorPlay} className="mt-10 h-12 text-base">
              Explore the screens
            </ButtonLink>
          </div>
          <div className="relative hidden justify-center lg:flex">
            <div aria-hidden className="absolute inset-0 rounded-full bg-accent/[0.05] blur-3xl" />
            <PhoneItem className="relative z-10" />
            <PhoneLibrary className="relative z-20 -ml-[52px] mt-[116px]" />
          </div>
        </div>
      </section>

      {/* bento features */}
      <section id="privacy" className="border-t border-border">
        <div className="mx-auto max-w-[1440px] px-6 py-24 lg:px-24">
          <div className="text-center">
            <Eyebrow center>Everything in one place</Eyebrow>
            <h2 className="mt-5 text-3xl font-extrabold tracking-tight sm:text-[44px]">
              Built for how you actually watch.
            </h2>
          </div>

          <div className="mt-14 grid gap-6 md:grid-cols-4">
            {/* privacy */}
            <article className="flex flex-col rounded-3xl border border-border bg-surface p-8 md:col-span-2">
              <h3 className="text-2xl font-extrabold tracking-tight">Private by design</h3>
              <p className="mt-3 text-[15px] leading-6 text-muted">
                Choose Hybrid sync for server-side features, or Strict E2EE where your server can never read your
                library.
              </p>
              <div className="mt-8 grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border-[1.5px] border-accent bg-surface2 p-4">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-[17px] font-extrabold">
                      <Lock aria-hidden className="size-5 text-accent" strokeWidth={2.2} /> Hybrid
                    </span>
                    <span className="rounded-full bg-accent/15 px-2.5 py-1 text-[10px] font-bold text-accent">
                      Selected
                    </span>
                  </div>
                  <p className="mt-3 text-[13px] leading-[19px] text-muted">
                    Server keeps encrypted credentials; library stays readable for webhooks.
                  </p>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <span className="flex items-center gap-2 text-[17px] font-extrabold">
                    <EyeOff aria-hidden className="size-5 text-muted" strokeWidth={2.2} /> Strict E2EE
                  </span>
                  <p className="mt-3 text-[13px] leading-[19px] text-muted">
                    Everything is encrypted on-device. Server connectors and addons pause.
                  </p>
                </div>
              </div>
              <p className="mt-6 text-[13px] text-muted">Cookies never leave the WebView or browser tab.</p>
            </article>

            {/* matching */}
            <article className="flex flex-col rounded-3xl border border-border bg-surface p-7">
              <span className="flex size-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <Sparkles aria-hidden className="size-5" strokeWidth={2.2} />
              </span>
              <h3 className="mt-6 text-[22px] font-extrabold tracking-tight">Smart matching</h3>
              <p className="mt-3 text-sm leading-[22px] text-muted">
                Titles, episodes and progress resolve to one entry. Add your own TMDB key, or use keyless Wikidata, TVmaze and Wikipedia data.
              </p>
              <ul className="mt-auto space-y-3 pt-6 text-[13px] font-semibold">
                {[
                  ['Harbor Lights', 0],
                  ['The Long Orbit', 1],
                ].map(([title, seed]) => (
                  <li key={title as string} className="flex items-center gap-3">
                    <Poster seed={seed as number} className="h-8 w-6 rounded-md" />
                    <span className="truncate">{title as string}</span>
                    <Check aria-hidden className="ml-auto size-4 text-good" strokeWidth={2.6} />
                  </li>
                ))}
              </ul>
            </article>

            {/* everywhere */}
            <article className="flex flex-col rounded-3xl border border-border bg-surface p-7">
              <span className="flex size-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <MonitorSmartphone aria-hidden className="size-5" strokeWidth={2.2} />
              </span>
              <h3 className="mt-6 text-[22px] font-extrabold tracking-tight">Everywhere you watch</h3>
              <p className="mt-3 text-sm leading-[22px] text-muted">
                One account, native apps and integrations that meet you where you already are.
              </p>
              <div className="mt-auto grid grid-cols-2 gap-2.5 pt-6">
                {[
                  [Smartphone, 'iOS & Android'],
                  [Globe, 'Web app'],
                  [Plug, 'Stremio addon'],
                  [Server, 'Jellyfin · Plex'],
                ].map(([Icon, label]) => {
                  const I = Icon as typeof Smartphone;
                  return (
                    <span
                      key={label as string}
                      className="flex h-9 items-center gap-1.5 rounded-full bg-surface2 px-2.5 text-[11px] font-semibold"
                    >
                      <I aria-hidden className="size-3.5 shrink-0 text-accent" strokeWidth={2.2} />
                      <span className="truncate">{label as string}</span>
                    </span>
                  );
                })}
              </div>
            </article>

            {/* import */}
            <article className="flex flex-col rounded-3xl border border-border bg-surface p-7">
              <span className="flex size-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <FileDown aria-hidden className="size-5" strokeWidth={2.2} />
              </span>
              <h3 className="mt-6 text-[22px] font-extrabold tracking-tight">Import &amp; export</h3>
              <p className="mt-3 text-sm leading-[22px] text-muted">
                Bring in history from files and other trackers. Take it back out whenever you want.
              </p>
              <ul className="mt-auto space-y-3 pt-6 text-[13px] font-semibold">
                <li className="flex items-center gap-2.5">
                  <FileUp aria-hidden className="size-4 text-accent" strokeWidth={2.2} /> Export library JSON
                </li>
                <li className="flex items-center gap-2.5">
                  <CloudDownload aria-hidden className="size-4 text-accent" strokeWidth={2.2} /> Import watch history
                </li>
              </ul>
            </article>

            {/* continue */}
            <article className="rounded-3xl border border-border bg-surface p-8 md:col-span-2">
              <h3 className="text-2xl font-extrabold tracking-tight">One continue-watching shelf</h3>
              <p className="mt-3 text-[15px] text-muted">Your real progress, not a stale bookmark in one app.</p>
              <div className="mt-8 grid gap-3 sm:grid-cols-3">
                {continueItems.map(([title, sub, pct, source, seed]) => (
                  <div key={title} className="rounded-2xl bg-surface2 p-3">
                    <div className="flex gap-3">
                      <Poster seed={seed} className="h-[58px] w-[42px] shrink-0" />
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold tracking-wider text-accent uppercase">{source}</p>
                        <p className="mt-1 text-[13px] font-bold leading-tight">{title}</p>
                      </div>
                    </div>
                    <p className="mt-3 truncate text-[11px] text-muted">{sub}</p>
                    <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-border">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </article>

            {/* self-host */}
            <article className="flex flex-col rounded-3xl border border-border bg-surface p-7">
              <span className="flex size-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <Server aria-hidden className="size-5" strokeWidth={2.2} />
              </span>
              <h3 className="mt-6 text-[22px] font-extrabold tracking-tight">Self-hosted, yours</h3>
              <p className="mt-3 text-sm leading-[22px] text-muted">
                One Docker Compose stack: Postgres, the GraalVM server and Caddy. Run it on a spare box.
              </p>
              <code className="mt-auto inline-flex h-12 items-center overflow-hidden rounded-xl border border-border bg-[#0F0F12] px-3.5 font-mono text-[11px] font-semibold whitespace-nowrap text-accent">
                $ docker compose up -d --build
              </code>
            </article>
          </div>
        </div>
      </section>

      {/* integrations */}
      <section id="integrations" className="border-t border-border">
        <div className="mx-auto max-w-[1440px] px-6 py-24 lg:px-24">
          <div className="text-center">
            <Eyebrow center>Integrations</Eyebrow>
            <h2 className="mt-5 text-3xl font-extrabold tracking-tight sm:text-[44px]">
              Works with the services you already use.
            </h2>
          </div>
          <div className="mt-14 space-y-9">
            <div>
              <p className="text-[12px] font-bold tracking-[0.14em] text-accent uppercase">Streaming services</p>
              <div className="mt-4 flex flex-wrap gap-3">
                {services.map((name) => (
                  <Pill key={name} dot="#F5B841" className="h-11 px-5 text-[15px]">
                    {name}
                  </Pill>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[12px] font-bold tracking-[0.14em] text-accent uppercase">
                Players, media servers &amp; trackers
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                {players.map((name) => (
                  <Pill
                    key={name}
                    dot={['Stremio', 'Jellyfin', 'Plex', 'Emby'].includes(name) ? '#4ADE80' : '#F5B841'}
                    className="h-11 px-5 text-[15px]"
                  >
                    {name}
                  </Pill>
                ))}
              </div>
            </div>
          </div>
          <p className="mt-10 text-center text-sm text-muted">
            Read-only adapters · Passwords never stored · No header spoofing · Duplicate plays merged
          </p>
        </div>
      </section>

      {/* CTA */}
      <section id="get-started" className="mx-auto max-w-[1440px] px-6 pb-20 lg:px-24">
        <div className="relative overflow-hidden rounded-[32px] border border-border bg-surface px-6 py-16 text-center sm:py-20">
          <div aria-hidden className="absolute left-1/2 top-0 size-[460px] -translate-x-1/2 -translate-y-1/3 rounded-full bg-accent/[0.12] blur-3xl" />
          <div className="relative">
            <h2 className="text-3xl font-extrabold tracking-tight sm:text-[50px]">
              Bring your watch history home.
            </h2>
            <p className="mx-auto mt-5 max-w-[640px] text-base text-muted sm:text-lg">
              Self-host ScroSync on your own hardware and keep every service in step — on your terms.
            </p>
            <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <ButtonLink href={DOCS_URL} icon={Rocket}>
                Self-host ScroSync
              </ButtonLink>
              <ButtonLink href={DOCS_URL} variant="outline" icon={ArrowUpRight}>
                Read the docs
              </ButtonLink>
            </div>
            <div className="mt-7">
              <CodePill>$ docker compose up -d --build</CodePill>
            </div>
          </div>
        </div>
      </section>

      {/* footer */}
      <footer className="border-t border-border">
        <div className="mx-auto grid max-w-[1440px] gap-12 px-6 py-14 lg:grid-cols-[1fr_auto] lg:px-24">
          <div>
            <div className="flex items-center gap-3">
              <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-onaccent">
                <RefreshCw aria-hidden className="size-4" strokeWidth={2.6} />
              </span>
              <span className="text-xl font-extrabold">ScroSync</span>
            </div>
            <p className="mt-4 text-sm text-muted">One watch history. Every screen.</p>
          </div>
          <div className="grid grid-cols-2 gap-10 text-sm sm:grid-cols-3">
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-accent uppercase">Product</p>
              <ul className="mt-4 space-y-2.5 text-muted">
                <li>
                  <a href="#features" className="hover:text-text">
                    Features
                  </a>
                </li>
                <li>
                  <a href="#how" className="hover:text-text">
                    How it works
                  </a>
                </li>
                <li>
                  <a href="#integrations" className="hover:text-text">
                    Integrations
                  </a>
                </li>
                <li>
                  <a href="#privacy" className="hover:text-text">
                    Privacy
                  </a>
                </li>
                <li>
                  <a href="/pricing" className="hover:text-text">
                    Pricing
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-accent uppercase">Docs</p>
              <ul className="mt-4 space-y-2.5 text-muted">
                <li>
                  <a href={DOCS_URL} className="hover:text-text">
                    Getting started
                  </a>
                </li>
                <li>
                  <a href={DOCS_URL} className="hover:text-text">
                    Integrations
                  </a>
                </li>
                <li>
                  <a href={DOCS_URL} className="hover:text-text">
                    SVOD adapters
                  </a>
                </li>
                <li>
                  <a href={DOCS_URL} className="hover:text-text">
                    Mobile E2E
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-accent uppercase">Community</p>
              <ul className="mt-4 space-y-2.5 text-muted">
                <li>
                  <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-text">
                    GitHub
                  </a>
                </li>
                <li>
                  <a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer" className="hover:text-text">
                    Issues
                  </a>
                </li>
                <li>
                  <a href={`${GITHUB_URL}/releases`} target="_blank" rel="noreferrer" className="hover:text-text">
                    Releases
                  </a>
                </li>
                <li>
                  <a href={`${GITHUB_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer" className="hover:text-text">
                    License
                  </a>
                </li>
                <li>
                  <a href={SPONSORS_URL} target="_blank" rel="noreferrer" className="hover:text-accent">
                    Sponsor on GitHub
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>
        <div className="mx-auto flex max-w-[1440px] flex-col gap-3 border-t border-border px-6 py-6 text-xs text-muted lg:px-24">
          <div className="flex flex-wrap items-center gap-4">
            <img
              src="/tmdb-logo.png"
              alt="TMDB"
              width={154}
              height={20}
              loading="lazy"
            />
            <span>
              This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
            </span>
          </div>
          <p>
            TV data from{' '}
            <a href="https://www.tvmaze.com/" target="_blank" rel="noreferrer" className="underline hover:text-text">
              TVmaze
            </a>{' '}
            is licensed under{' '}
            <a
              href="https://creativecommons.org/licenses/by-sa/4.0/"
              target="_blank"
              rel="noreferrer"
              className="underline hover:text-text"
            >
              CC BY-SA 4.0
            </a>
            . Wikipedia summaries are licensed under CC BY-SA 4.0. Data from{' '}
            <a href="https://www.wikidata.org/" target="_blank" rel="noreferrer" className="underline hover:text-text">
              Wikidata
            </a>{' '}
            is CC0. Metadata and artwork are cached on-device for display only and purged within TMDB&apos;s 6-month limit.
          </p>
          © 2026 ScroSync · Watch sync, self-hosted or hosted
        </div>
      </footer>
    </main>
  );
}
